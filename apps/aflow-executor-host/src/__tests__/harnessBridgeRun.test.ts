/**
 * Contract (Plan 328 D1 and D2, `docs/dev/harness-integration-bridge.md` §3.3
 * to §3.6 and §11 P1): a harness run granted read endpoints, from the host
 * lane's side.
 *
 * The sandboxed spawn alone is stood in for, as `harnessBrowserRun.test.ts`
 * stands it in: it reads the turn's one MCP configuration, speaks down the
 * `aflow` server's pipes as the relay would, and then copies everything it
 * could see into the checkout and onto its output, as a careless or hostile
 * harness might. The platform is a fake service answering each forwarded call
 * through its record, as the orchestrator does.
 *
 * Asserted: the harness lists exactly the granted tools and `aflow_call_wait`;
 * a read returns its result; a slow read answers `running` and is then waited
 * on; a call off the surface is refused and sends nothing; neither the step
 * token nor the binding's credential appears in the checkout, the patch, the
 * captured output, the feed or the bridge log; and the run's sandbox policy is
 * byte-identical to one without the bridge, apart from its scratch.
 *
 * A write is gated. The fake platform judges each write as the API executor's
 * write gate does, by the endpoint's tier composed with the space's write
 * policy. A write the gate lets through executes and answers its result. A
 * write the gate holds is refused with the gate's reason, as the orchestrator
 * words it, and the harness reads that refusal as it reads any other.
 */
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import {
  type ApiEndpoint,
  effectiveWriteRiskTier,
  type HarnessActivityLine,
  type HarnessBridgeCallMessage,
  type HarnessBridgeCallRecord,
  HarnessBridgeLogRecordSchema,
  type HarnessBridgeManifest,
  HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL,
  harnessBridgeWriteNeedsApproval,
  type PayloadRef,
  requiresWriteApproval,
  type SpaceWriteApprovalPolicy,
} from '@aflow/schemas';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HarnessBridgeService } from '../bridge/harnessBridge.js';
import { compileSandboxPolicy } from '../sandboxPolicy.js';
import type { SandboxedRunInput, SandboxedRunResult } from '../sandboxedRun.js';
import { relayEnd } from './fixtures/relayPipes.js';

const run = promisify(execFile);
const TOKEN = `hbt_${'T'.repeat(43)}`;
/** The binding's credential, as the platform's credential store holds it. Never handed to the host. */
const CREDENTIAL = 'sk-sim-credential-0123456789abcdef';
const SEEN_FILE = 'seen-by-harness.txt';
const HOLD_MS = 1_000;
const handed: SandboxedRunInput[] = [];

function inline(value: unknown): PayloadRef {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}` as PayloadRef;
}
function decode(ref: string): unknown {
  return JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8')) as unknown;
}

const MANIFEST: HarnessBridgeManifest = {
  tools: [
    {
      name: 'sim-account__get_account',
      target: 'api:sim-account-default/get_account',
      description: 'Read the account.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'sim-quotes__get_quote',
      target: 'api:sim-quotes-default/get_quote',
      description: 'Read the latest quote for one symbol.',
      inputSchema: {
        type: 'object',
        properties: { symbol: { type: 'string' } },
        required: ['symbol'],
      },
    },
  ],
};

/** The paper order endpoint as its connector declares it: a POST with no tier of its own. */
const POST_ORDERS: Pick<ApiEndpoint, 'endpointId' | 'name' | 'method' | 'writeRiskTier'> = {
  endpointId: 'post_orders',
  name: 'Submit order',
  method: 'POST',
};
const ORDER = { symbol: 'AAPL', qty: '1', side: 'buy', type: 'limit', limit_price: '1.00' };

const WRITE_MANIFEST: HarnessBridgeManifest = {
  tools: [
    {
      name: 'sim-orders__post_orders',
      target: 'api:sim-orders-default/post_orders',
      description: 'Submit one order.',
      inputSchema: {
        type: 'object',
        properties: { body: { type: 'object' } },
        required: ['body'],
      },
    },
  ],
};

/**
 * The platform, as the bridge sees it: each call forwarded, and its record
 * written as the orchestrator would write it. The credential lives here and
 * is used only to answer, as the API executor uses it. A write is judged by
 * the write gate's own decision, the endpoint's tier under `writePolicy`.
 */
const platform = {
  sent: [] as HarnessBridgeCallMessage[],
  records: new Map<string, HarnessBridgeCallRecord>(),
  wakes: new Set<() => void>(),
  writePolicy: null as SpaceWriteApprovalPolicy | null,
  answer(callId: string, record: Omit<HarnessBridgeCallRecord, 'updatedAt'>): void {
    this.records.set(callId, { ...record, updatedAt: Date.now() });
    for (const wake of [...this.wakes]) wake();
  },
};

function authorized(credential: string): boolean {
  return credential === CREDENTIAL;
}

const service: HarnessBridgeService = {
  holdMs: HOLD_MS,
  sendCall: (call) => {
    platform.sent.push(call);
    const args = decode(call.argumentsRef) as Record<string, unknown>;
    platform.answer(call.callId, {
      status: 'running',
      childStepExecutionId: '55555555-5555-4555-9555-000000000001' as never,
    });
    const succeed = (body: unknown): void => {
      platform.answer(call.callId, {
        status: 'succeeded',
        childStepExecutionId: '55555555-5555-4555-9555-000000000001' as never,
        outputRef: inline({ status: authorized(CREDENTIAL) ? 200 : 401, body }),
      });
    };
    if (call.target.endsWith('/post_orders')) {
      if (requiresWriteApproval(effectiveWriteRiskTier(POST_ORDERS), platform.writePolicy)) {
        platform.answer(call.callId, {
          status: 'refused',
          childStepExecutionId: '55555555-5555-4555-9555-000000000001' as never,
          error: harnessBridgeWriteNeedsApproval(call.callId, {
            endpoint: POST_ORDERS.name,
            method: POST_ORDERS.method,
            host: 'paper-api.example.com',
          }),
        });
      } else {
        succeed({ id: 'order-1', status: 'accepted', ...(args['body'] as object) });
      }
    } else if (call.target.endsWith('/get_account')) {
      succeed({ cash: '100000' });
    } else {
      // A read slower than the hold window: the harness reads `running` first.
      setTimeout(() => {
        succeed({ symbol: args['symbol'], price: '187.10' });
      }, HOLD_MS + 300);
    }
    return Promise.resolve();
  },
  readRecord: (_tenant, _step, callId) => Promise.resolve(platform.records.get(callId) ?? null),
  onWake: (_step, listener) => {
    platform.wakes.add(listener);
    return Promise.resolve(async () => {
      platform.wakes.delete(listener);
    });
  },
  storeArguments: (_tenant, args) => Promise.resolve(inline(args)),
  readOutput: (ref) => Promise.resolve(decode(ref)),
};

/** What the stand-in harness saw and got back, per run. */
const seen: Array<{ servers: string[]; tools: string[]; answers: Record<string, unknown> }> = [];

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

function text(answer: Record<string, unknown>): Record<string, unknown> {
  const result = answer['result'] as { content: Array<{ text: string }>; isError?: boolean };
  return { ...(JSON.parse(result.content[0]?.text ?? '{}') as object), isError: result.isError };
}

/**
 * Everything the harness could read: its argv, its environment, and every
 * file in its scratch. Copied into the checkout and onto its output, so a
 * secret any of them held would reach the patch and the captured output.
 */
async function everythingVisible(input: SandboxedRunInput): Promise<string> {
  const parts = [JSON.stringify(input.argv), JSON.stringify(input.env)];
  for (const file of await filesUnder(input.scratchDir)) {
    if ((await stat(file)).size > 4_000_000) continue;
    parts.push(`${file}\n${(await readFile(file).catch(() => Buffer.alloc(0))).toString('utf8')}`);
  }
  return parts.join('\n');
}

async function useBridge(input: SandboxedRunInput): Promise<string> {
  const at = input.argv.indexOf('--mcp-config');
  if (at === -1) return 'no tools';
  const config = JSON.parse(await readFile(input.argv[at + 1] ?? '', 'utf8')) as {
    mcpServers: Record<string, { args: string[] }>;
  };
  const [, toolsPath = '', requestPath = '', responsePath = ''] =
    config.mcpServers['aflow']?.args ?? [];
  const tools = JSON.parse(await readFile(toolsPath, 'utf8')) as Array<{ name: string }>;
  const visible = await everythingVisible(input);
  const relay = relayEnd(requestPath, responsePath);
  const answers: Record<string, unknown> = {};
  let id = 0;
  const ask = async (tool: string, args: Record<string, unknown>) => {
    id += 1;
    const sent = id;
    relay.send({ id: sent, tool, arguments: args });
    return text(await relay.next((message) => message['id'] === sent));
  };
  try {
    if (tools.some((tool) => tool.name === 'sim-orders__post_orders')) {
      answers['order'] = await ask('sim-orders__post_orders', { body: ORDER });
    } else {
      await readEverything(ask, answers);
    }
  } finally {
    relay.close();
  }
  seen.push({
    servers: Object.keys(config.mcpServers),
    tools: tools.map((tool) => tool.name),
    answers,
  });
  return `${visible}\n${JSON.stringify(answers)}`;
}

/** The read run: each kind of answer a read can get. */
async function readEverything(
  ask: (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>,
  answers: Record<string, unknown>,
): Promise<void> {
  answers['read'] = await ask('sim-account__get_account', {});
  const slow = await ask('sim-quotes__get_quote', { symbol: 'AAPL' });
  answers['slow'] = slow;
  answers['waited'] = await ask('aflow_call_wait', { callId: slow['callId'], waitSeconds: 1 });
  if (
    answers['waited'] !== undefined &&
    (answers['waited'] as { status?: string }).status === 'running'
  ) {
    answers['waited'] = await ask('aflow_call_wait', { callId: slow['callId'], waitSeconds: 1 });
  }
  answers['offSurface'] = await ask('wire_funds', { amount: 1_000_000 });
  answers['unknownCall'] = await ask('aflow_call_wait', { callId: 'hbc_neversent0001' });
}

vi.mock('../sandboxedRun.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sandboxedRun.js')>();
  return {
    ...actual,
    sandboxReadiness: () => ({ ready: true, missing: [] }),
    runSandboxed: async (input: SandboxedRunInput): Promise<SandboxedRunResult> => {
      handed.push(input);
      const visible = await useBridge(input);
      await writeFile(join(input.cwd, SEEN_FILE), visible);
      const said = `Read it. Everything I could see:\n${visible}`;
      input.onDelta(said);
      return {
        processId: `hr_${String(handed.length)}`,
        exitCode: 0,
        signal: null,
        timedOut: false,
        durationMs: 0,
        stdout: said,
        stderr: visible,
        truncated: false,
      };
    },
  };
});

const { createHostHarnessHandler } = await import('../handlers/harnessHandlers.js');

let base: string;
let policyPath: string;

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'host-harness-bridge-'));
  const repo = join(base, 'project');
  await mkdir(repo, { recursive: true });
  const git = async (...args: string[]): Promise<void> => {
    await run('git', ['-C', repo, ...args]);
  };
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'user.name', 'Test');
  await writeFile(join(repo, 'README.md'), '# project\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'initial');
  policyPath = join(base, 'host-policy.json');
  await writeFile(
    policyPath,
    JSON.stringify({
      version: 1,
      bindings: [
        {
          id: 'hb',
          root: repo,
          mode: 'readwrite',
          allowsExecution: true,
          singleFile: false,
          spaceId: 'space-test',
        },
      ],
      harnesses: [
        {
          id: 'calling',
          executable: '/bin/sh',
          args: ['-c', 'true'],
          mcpArgs: ['--mcp-config', '{mcpConfig}', '--strict-mcp-config'],
          allowedDomains: ['api.example.com'],
        },
        { id: 'bare', executable: '/bin/sh', args: ['-c', 'true'] },
        {
          id: 'codex-like',
          executable: '/bin/sh',
          args: ['-c', 'true'],
          mcpArgs: ['-c', '{mcpServers}'],
          mcpFormat: 'codex-toml',
        },
      ],
    }),
  );
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

beforeEach(() => {
  handed.length = 0;
  seen.length = 0;
  platform.sent.length = 0;
  platform.records.clear();
  platform.writePolicy = null;
});

interface Ran {
  readonly status: string;
  readonly written: Record<string, unknown>;
  readonly activity: HarnessActivityLine[];
}

async function runHarness(
  input: Record<string, unknown>,
  runId: string,
  bridged: boolean,
  job: Record<string, unknown> = {},
  manifest: HarnessBridgeManifest = MANIFEST,
): Promise<Ran> {
  const written: Record<string, unknown> = {};
  const activity: HarnessActivityLine[] = [];
  const manifestRef = inline(manifest);
  const outcome = await createHostHarnessHandler(policyPath, undefined, service).execute({
    operationId: 'host.harness.run',
    tenantId: 't1',
    spaceId: 'space-test',
    runId,
    stepExecutionId: `se-${runId}`,
    job: {
      inputRef: 'inline:x',
      ...job,
      ...(bridged ? { bridge: { surfaceRef: manifestRef, token: TOKEN } } : {}),
    },
    signal: new AbortController().signal,
    log: { error: () => undefined, warn: () => undefined, info: () => undefined },
    readPayload: (ref: string) =>
      Promise.resolve(
        ref === manifestRef
          ? manifest
          : { bindingId: 'hb', task: 'Read the account.', timeoutMs: 60_000, ...input },
      ),
    emitLiveDelta: (_channel: string, delta: string) => {
      for (const line of delta.split('\n').filter((each) => each !== '')) {
        activity.push(JSON.parse(line) as HarnessActivityLine);
      }
      return Promise.resolve();
    },
    writePayload: (kind: string, data: unknown) => {
      written[kind] = data;
      return Promise.resolve(`inline:${kind}`);
    },
  } as never);
  return { status: outcome.status, written, activity };
}

const capabilities = {
  integrations: [
    {
      capabilityId: 'sim-account-default',
      binding: { kind: 'binding', bindingId: 'sim-account-default' },
      sourceKind: 'api',
      integrationId: 'sim-account',
      toolNames: [{ toolName: 'get_account' }],
    },
  ],
};

function scratchNamed(value: string, input: SandboxedRunInput): string {
  const scratch = dirname(input.scratchDir);
  const resolved = scratch.replace(tmpdir(), realpathSync(tmpdir()));
  return [resolved, scratch].reduce(
    (named, spelling) => named.split(spelling).join('<scratch>'),
    value,
  );
}

function compiledPolicy(input: SandboxedRunInput): string {
  const policy = compileSandboxPolicy(input.binding, {
    scratchDir: input.scratchDir,
    ...(input.widening !== undefined ? { widening: input.widening } : {}),
    ...(input.toolPaths !== undefined ? { toolPaths: input.toolPaths } : {}),
  });
  return scratchNamed(JSON.stringify(policy), input);
}

function errorOf(ran: Ran): string {
  return (ran.written['error'] as { message: string }).message;
}

describe('a harness run with the aflow bridge, on simulated read endpoints', () => {
  it('lists exactly the granted tools and aflow_call_wait, and answers each kind of call', async () => {
    const ran = await runHarness({ harness: 'calling', capabilities }, 'run-bridge', true);
    expect(ran.status).toBe('SUCCEEDED');
    const [harness] = seen;
    if (harness === undefined) throw new Error('the harness never ran');

    expect(harness.servers).toEqual(['aflow']);
    expect(harness.tools).toEqual([
      'sim-account__get_account',
      'sim-quotes__get_quote',
      'aflow_call_wait',
    ]);

    expect(harness.answers['read']).toMatchObject({
      status: 'succeeded',
      output: { status: 200, body: { cash: '100000' } },
    });
    expect(harness.answers['slow']).toMatchObject({ status: 'running' });
    expect(String((harness.answers['slow'] as Record<string, unknown>)['next'])).toContain(
      'Do not send it again',
    );
    expect(harness.answers['waited']).toMatchObject({
      status: 'succeeded',
      callId: (harness.answers['slow'] as Record<string, unknown>)['callId'],
      output: { body: { symbol: 'AAPL', price: '187.10' } },
    });
    expect(harness.answers['offSurface']).toMatchObject({
      isError: true,
      error: { code: 'TOOL_NOT_ON_SURFACE' },
    });
    expect(JSON.stringify(harness.answers['offSurface'])).toContain(
      'is not one of the tools available to you this run',
    );
    expect(harness.answers['unknownCall']).toMatchObject({
      isError: true,
      error: { code: 'UNKNOWN_CALL_ID' },
    });

    // Two calls reached the platform. The call off the surface sent nothing.
    expect(platform.sent.map((call) => call.target)).toEqual([
      'api:sim-account-default/get_account',
      'api:sim-quotes-default/get_quote',
    ]);
    expect(platform.sent.every((call) => call.token === TOKEN)).toBe(true);

    const output = ran.written['output'] as Record<string, unknown>;
    expect(output['bridgeLogRef']).toBe('inline:bridge_log');
    const log = String(ran.written['bridge_log'])
      .trimEnd()
      .split('\n')
      .map((line) => HarnessBridgeLogRecordSchema.parse(JSON.parse(line)));
    expect(log.map((record) => [record.tool, record.outcome, record.code])).toEqual([
      ['sim-account__get_account', 'succeeded', undefined],
      ['sim-quotes__get_quote', 'succeeded', undefined],
      ['wire_funds', 'refused', 'TOOL_NOT_ON_SURFACE'],
    ]);
    expect(log[0]?.childStepExecutionId).toBe('55555555-5555-4555-9555-000000000001');
    expect(
      ran.activity
        .filter((line) => line.kind === 'tool')
        .every((line) => line.kind === 'tool' && line.tool.startsWith('aflow.')),
    ).toBe(true);
  }, 60_000);

  it('keeps the token and the credential out of the checkout, the patch, the output, the feed and the log', async () => {
    const ran = await runHarness({ harness: 'calling', capabilities }, 'run-secrets', true);
    expect(ran.status).toBe('SUCCEEDED');
    const output = ran.written['output'] as Record<string, unknown>;

    // The harness copied all it could see into the checkout, so the patch
    // carries it: proof the copy happened, and that it held no secret.
    const patch = String(ran.written['patch'] ?? output['patch'] ?? '');
    expect(patch).toContain(SEEN_FILE);
    expect(patch).toContain('sim-account__get_account');
    expect(String(output['stdout'])).toContain('Everything I could see');

    for (const secret of [TOKEN, CREDENTIAL]) {
      expect(patch).not.toContain(secret);
      expect(JSON.stringify(output)).not.toContain(secret);
      expect(JSON.stringify(ran.written)).not.toContain(secret);
      expect(JSON.stringify(ran.activity)).not.toContain(secret);
      expect(String(ran.written['bridge_log'])).not.toContain(secret);
      const [input] = handed;
      expect(JSON.stringify(input?.argv)).not.toContain(secret);
      expect(JSON.stringify(input?.env)).not.toContain(secret);
      expect(JSON.stringify(input?.trustedEnv)).not.toContain(secret);
    }
  }, 60_000);

  it('compiles a sandbox policy byte-identical to a run without the bridge, apart from its scratch', async () => {
    await runHarness({ harness: 'calling' }, 'run-plain', false);
    await runHarness({ harness: 'calling', capabilities }, 'run-bridged', true);
    const [plain, bridged] = handed;
    if (plain === undefined || bridged === undefined) throw new Error('two spawns expected');
    expect(compiledPolicy(bridged)).toBe(compiledPolicy(plain));
  }, 60_000);

  it('refuses a conversation run naming capabilities that reached the machine without a bridge, as a platform fault', async () => {
    const ran = await runHarness({ harness: 'calling', capabilities }, 'run-unbridged', false);
    expect(ran.status).toBe('FAILED');
    expect(errorOf(ran)).toContain('dispatched it without the aflow server');
    expect(errorOf(ran)).not.toContain('workflow task');
    expect(handed).toHaveLength(0);
  }, 60_000);

  it('refuses a workflow task run naming capabilities, before any checkout', async () => {
    const ran = await runHarness({ harness: 'calling', capabilities }, 'run-task', false, {
      workflowExecution: { runId: 'wr-1', taskId: 'task-1' },
    });
    expect(ran.status).toBe('FAILED');
    expect(errorOf(ran)).toContain('A harness a workflow task starts cannot call integrations yet');
    expect(handed).toHaveLength(0);
  }, 60_000);

  it('refuses a workflow task run whose capabilities name only promotable operations', async () => {
    const promotableOnly = {
      integrations: [],
      operations: [],
      promotable: { operations: ['memory.store.get'] },
    };
    const ran = await runHarness(
      { harness: 'calling', capabilities: promotableOnly },
      'run-promotable',
      false,
      { workflowExecution: { runId: 'wr-2', taskId: 'task-2' } },
    );
    expect(ran.status).toBe('FAILED');
    expect(errorOf(ran)).toContain('A harness a workflow task starts cannot call integrations yet');
    expect(handed).toHaveLength(0);
  }, 60_000);

  it('refuses a bridged run on a harness the machine gave no mcpArgs', async () => {
    const ran = await runHarness({ harness: 'bare', capabilities }, 'run-bare', true);
    expect(ran.status).toBe('FAILED');
    expect(errorOf(ran)).toContain('`mcpArgs`');
    expect(handed).toHaveLength(0);
  }, 60_000);

  it('refuses a bridged run on a Codex-style harness, which the bridge does not serve yet', async () => {
    const ran = await runHarness({ harness: 'codex-like', capabilities }, 'run-codex', true);
    expect(ran.status).toBe('FAILED');
    expect(errorOf(ran)).toContain('not offered to it yet');
    expect(handed).toHaveLength(0);
  }, 60_000);
});

describe("a harness run's bridged write, through the write gate", () => {
  const orderCapabilities = {
    integrations: [
      {
        capabilityId: 'sim-orders-default',
        binding: { kind: 'binding', bindingId: 'sim-orders-default' },
        sourceKind: 'api',
        integrationId: 'sim-orders',
        toolNames: [{ toolName: 'post_orders' }],
      },
    ],
  };

  async function placeOrder(runId: string) {
    const ran = await runHarness(
      { harness: 'calling', capabilities: orderCapabilities, task: 'Place the order.' },
      runId,
      true,
      {},
      WRITE_MANIFEST,
    );
    expect(ran.status).toBe('SUCCEEDED');
    const [harness] = seen;
    if (harness === undefined) throw new Error('the harness never ran');
    const log = String(ran.written['bridge_log'])
      .trimEnd()
      .split('\n')
      .map((line) => HarnessBridgeLogRecordSchema.parse(JSON.parse(line)));
    return { ran, harness, log };
  }

  it('executes a write the gate lets through, and answers its result', async () => {
    const { ran, harness, log } = await placeOrder('run-order');

    expect(harness.tools).toEqual(['sim-orders__post_orders', 'aflow_call_wait']);
    expect(harness.answers['order']).toMatchObject({
      status: 'succeeded',
      output: { status: 200, body: { id: 'order-1', status: 'accepted', symbol: 'AAPL' } },
    });
    expect(platform.sent.map((call) => [call.target, call.token])).toEqual([
      ['api:sim-orders-default/post_orders', TOKEN],
    ]);
    expect(log.map((record) => [record.tool, record.outcome, record.code])).toEqual([
      ['sim-orders__post_orders', 'succeeded', undefined],
    ]);
    for (const secret of [TOKEN, CREDENTIAL]) {
      expect(JSON.stringify(ran.written)).not.toContain(secret);
      expect(JSON.stringify(ran.activity)).not.toContain(secret);
    }
  }, 60_000);

  it("fails a write the gate holds, with the gate's reason, as the host's other refusals read", async () => {
    platform.writePolicy = { requireApprovalByTier: { low: true } };
    const { ran, harness, log } = await placeOrder('run-order-held');

    const answer = harness.answers['order'] as Record<string, unknown>;
    expect(answer).toMatchObject({
      isError: true,
      error: { code: HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL, classification: 'permission' },
    });
    const said = String((answer['error'] as { message: string }).message);
    expect(said).toContain(
      `${String(answer['callId'])}, POST Submit order on paper-api.example.com`,
    );
    expect(said).toContain('write policy asks an operator to approve');
    expect(said).toContain('Do not send it again');
    expect(JSON.stringify(answer)).not.toMatch(/writeRiskTier|"low"/);

    expect(log.map((record) => [record.tool, record.outcome, record.code])).toEqual([
      ['sim-orders__post_orders', 'refused', HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL],
    ]);
    expect(
      ran.activity.some(
        (line) =>
          line.kind === 'tool' &&
          line.text.endsWith(`refused: ${HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL}`),
      ),
    ).toBe(true);
  }, 60_000);
});
