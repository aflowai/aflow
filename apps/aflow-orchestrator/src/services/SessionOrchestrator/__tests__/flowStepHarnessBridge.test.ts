/**
 * Contract: a `host.harness.run` step of the flow itself names its
 * `capabilities` in its config, so only its resolved input carries them. The
 * gate judges that input against the flow's `harnessIntegrations`. The bridge
 * is bound with the admitted surface, and the job the host receives carries
 * the step token and the surface, exactly as an agent's call does. This runs
 * the whole path: the start step through `startRun`, a later step through
 * `scheduleStep`, gate decision, bridge bind and the dispatched payload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import {
  getSessionState,
  HARNESS_BRIDGE_TTL_SECONDS,
  harnessBridgeBindingKey,
  harnessBridgeTokenMatches,
  readHarnessBridgeBinding,
  serializeRunAccessGrant,
  setRunAccessGrant,
  setSessionState,
} from '@aflow/redis';
import type {
  AgentDefinition,
  HarnessBridgeJob,
  HarnessBridgeManifest,
  HarnessIntegrationDeclaration,
  IdempotencyKey,
  PayloadRef,
  RunAccessGrant,
  SessionId,
  TenantId,
  TraceId,
} from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';
import {
  ACCOUNT_API,
  ACCOUNT_BINDING,
  capabilities,
  inputs,
  ORDERS_API,
  ORDERS_BINDING,
} from '../../harnessBridge/__tests__/fixtures.js';

const fake = vi.hoisted(() => ({
  jobs: [] as Array<Record<string, unknown>>,
  flow: null as unknown,
  bindFailure: null as Error | null,
}));

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  return {
    ...actual,
    addStepJob: (_redis: unknown, job: Record<string, unknown>) => {
      fake.jobs.push(job);
      return Promise.resolve('1-0');
    },
    bindHarnessBridge: (...args: Parameters<typeof actual.bindHarnessBridge>) =>
      fake.bindFailure !== null
        ? Promise.reject(fake.bindFailure)
        : actual.bindHarnessBridge(...args),
  };
});

// A live session: it is linked to no dry run, so the dry-run gate dispatches.
vi.mock('@aflow/database', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readDryRunSession: vi.fn(() => Promise.resolve(null)),
  readWorkflowRunDryRun: vi.fn(() => Promise.resolve(false)),
  getDatabase: vi.fn(() => ({})),
  createTenantContext: vi.fn(() => ({})),
  withTenantSchema: vi.fn((_db: unknown, _ctx: unknown, work: (tx: unknown) => unknown) =>
    Promise.resolve(work({})),
  ),
}));

// The machine's half of the folder binding answers on the machine. The
// appliance's half admits the step here.
vi.mock('../../gates/hostBindingGate.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkHostBinding: vi.fn(() => Promise.resolve({ allowed: true })),
}));

vi.mock('../../harnessBridge/loadInputs.js', () => ({
  loadBridgeSurfaceInputs: vi.fn(() => Promise.resolve(inputs())),
}));

vi.mock('../helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: () => Promise.resolve(structuredClone(fake.flow)),
}));

vi.mock('../scheduling/relayWorkflowTaskActivity.js', () => ({
  createRelayWorkflowTaskActivity: () => () => Promise.resolve(undefined),
}));

const { createStartRun } = await import('../lifecycle/startRun.js');
const { createScheduleStep } = await import('../scheduling/scheduleStep.js');
const { loadBridgeSurfaceInputs } = await import('../../harnessBridge/loadInputs.js');

const TENANT = 'a0000000-0000-4000-8000-0000000000c1' as TenantId;
const SPACE = '00000000-0000-4000-8000-0000000000c2';
const RUN = '00000000-0000-4000-8000-0000000000c3' as SessionId;
const EMPTY = 'inline:e30=' as PayloadRef;
const TARGET = { kind: 'custom-agent', agentId: '00000000-0000-4000-8000-0000000000c5' } as const;

const declared: HarnessIntegrationDeclaration[] = [
  { integrationId: ORDERS_API, bindingId: ORDERS_BINDING },
  { integrationId: ACCOUNT_API, bindingId: ACCOUNT_BINDING },
];

function harnessStep(stepId: string) {
  return {
    stepId,
    stepType: 'host',
    operation: 'host.harness.run',
    name: stepId,
    config: { bindingId: 'hb', task: 'Read the account.', capabilities: capabilities() },
    tags: [],
    optional: false,
    onSuccess: { next: [] },
    onFailure: { next: [] },
  };
}

function flow(harnessIntegrations?: HarnessIntegrationDeclaration[]): AgentDefinition {
  return {
    flowId: 'desk-harness',
    version: '1',
    startStepId: 'run_desk',
    stateVariables: [],
    steps: [harnessStep('run_desk'), harnessStep('run_desk_again')],
    metadata: { name: 'desk-harness', description: '' },
    ...(harnessIntegrations !== undefined ? { harnessIntegrations } : {}),
  } as unknown as AgentDefinition;
}

function runGrant(): RunAccessGrant {
  return {
    spaceId: SPACE,
    accessLevel: 'write',
    grantedToUserId: '00000000-0000-4000-8000-0000000000c4',
    tenantRole: 'member',
    spaceRole: 'editor',
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    capabilities: {
      allowedCapabilities: [
        { capabilityGroupId: 'host.harness', accessMode: 'write' },
        { capabilityGroupId: 'api.http', accessMode: 'write' },
      ],
      deniedCapabilities: [],
      allowedRiskModifiers: ['external_side_effect'] as never,
      deniedRiskModifiers: [],
      allowPrivileged: false,
    },
    grantReason: 'start',
    resourceScopes: [],
  };
}

function decode(ref: string): unknown {
  return JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString());
}

const payloadStore = {
  retrieve: (ref: string) => Promise.resolve(decode(ref)),
  store: (_ctx: unknown, data: unknown) =>
    Promise.resolve(`inline:${Buffer.from(JSON.stringify(data)).toString('base64')}`),
  shouldStore: () => false,
} as unknown as PayloadStore;

let redis: RedisType;
let applyResult: ReturnType<typeof vi.fn>;

function build() {
  const bindings = {
    deps: { db: {}, redis, payloadStore, consumerName: 'test' },
    relayActivity: { throttle: new Map() },
    applyResult,
  } as unknown as Parameters<typeof createStartRun>[0];
  bindings.scheduleStep = createScheduleStep(bindings);
  return { startRun: createStartRun(bindings), scheduleStep: bindings.scheduleStep };
}

async function seedSession(status: 'QUEUED' | 'RUNNING'): Promise<void> {
  await setSessionState(redis, {
    sessionId: RUN,
    tenantId: TENANT,
    target: TARGET,
    agentVersion: '1',
    status,
    createdAt: Date.now(),
    lastUpdatedAt: Date.now(),
    spaceId: SPACE,
    grantJson: serializeRunAccessGrant(runGrant()),
  } as never);
}

async function startFlow(): Promise<void> {
  await build().startRun({
    tenantId: TENANT,
    runId: RUN,
    target: TARGET,
    agentVersion: '1',
    inputRef: EMPTY,
    traceId: 'trace-start' as TraceId,
    idempotencyKey: 'start-1' as IdempotencyKey,
    spaceId: SPACE,
    trigger: 'schedule',
    activatedByPerson: false,
  } as never);
}

/** The job the host receives carries the token the bridge was bound with, and the surface. */
async function expectBridgedJob(stepId: string): Promise<void> {
  expect(applyResult).not.toHaveBeenCalled();
  expect(fake.jobs).toHaveLength(1);
  const job = fake.jobs[0] as {
    stepId: string;
    stepExecutionId: string;
    bridge?: HarnessBridgeJob;
  };
  expect(job.stepId).toBe(stepId);
  const bridge = job.bridge;
  if (bridge === undefined) throw new Error('the job reached the host without its bridge');
  expect(bridge.token).toMatch(/^hbt_/);

  const manifest = decode(bridge.surfaceRef) as HarnessBridgeManifest;
  expect(manifest.tools.map((tool) => tool.target)).toEqual([
    `api:${ORDERS_BINDING}/get_orders_order_id`,
    `api:${ORDERS_BINDING}/search_orders`,
    `api:${ACCOUNT_BINDING}/get_account`,
  ]);

  const binding = await readHarnessBridgeBinding(redis, TENANT, job.stepExecutionId);
  if (binding === null) throw new Error('no bridge was bound for the dispatched step');
  expect(harnessBridgeTokenMatches(binding, bridge.token)).toBe(true);
  expect(binding).toMatchObject({ sessionId: RUN, spaceId: SPACE, harnessStepId: stepId });
  expect(binding.surface.entries).toHaveLength(3);
}

async function scheduleFlowStep(definition: AgentDefinition): Promise<void> {
  await build().scheduleStep({
    context: {
      tenantId: TENANT,
      runId: RUN,
      spaceId: SPACE,
      traceId: 'trace-1',
      agentDefinition: definition,
    } as never,
    stepId: 'run_desk_again',
    inputRef: EMPTY,
  });
}

/**
 * The step fails through applyResult with the refusal error, so its
 * onFailure routing runs. No job is sent and no bridge stays bound.
 */
async function expectRefusedStep(stepId: string, reason: string): Promise<void> {
  expect(fake.jobs).toHaveLength(0);
  expect(applyResult).toHaveBeenCalledTimes(1);
  const refused = (applyResult.mock.calls[0]?.[0] as { result: Record<string, unknown> }).result;
  expect(refused['stepId']).toBe(stepId);
  expect(refused['status']).toBe('FAILED');
  expect(refused['error']).toMatchObject({
    code: 'GRANT_DENIED',
    classification: 'permission',
    retryable: false,
  });
  expect((refused['error'] as { message: string }).message).toContain(reason);
  expect(decode(refused['errorRef'] as string)).toEqual(refused['error']);
  const stepExecutionId = refused['stepExecutionId'] as string;
  expect(await readHarnessBridgeBinding(redis, TENANT, stepExecutionId)).toBeNull();
}

beforeEach(async () => {
  fake.jobs = [];
  fake.flow = flow(declared);
  fake.bindFailure = null;
  applyResult = vi.fn(() => Promise.resolve(undefined));
  redis = new RedisMock() as unknown as RedisType;
  await redis.flushall();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('a harness step of the flow itself, with capabilities in its config', () => {
  it('opens the flow, and its job carries the step token and the surface its flow declares', async () => {
    await seedSession('QUEUED');
    await startFlow();
    await expectBridgedJob('run_desk');
  });

  it('is scheduled by the flow, and its job carries the step token and the surface', async () => {
    await seedSession('RUNNING');
    await scheduleFlowStep(flow(declared));
    await expectBridgedJob('run_desk_again');
  });

  it('fails the start step with the gate reason when its flow declares nothing, and sends no job', async () => {
    fake.flow = flow();
    await seedSession('QUEUED');
    await startFlow();
    await expectRefusedStep('run_desk', 'declares no `harnessIntegrations`');
  });

  it('fails a scheduled step with the gate reason when its flow declares nothing, and sends no job', async () => {
    await seedSession('RUNNING');
    await scheduleFlowStep(flow());
    await expectRefusedStep('run_desk_again', 'declares no `harnessIntegrations`');
  });

  it('fails the start step when its surface could not be judged, and sends no job', async () => {
    vi.mocked(loadBridgeSurfaceInputs).mockRejectedValueOnce(new Error('bindings unreadable'));
    await seedSession('QUEUED');
    await startFlow();
    await expectRefusedStep(
      'run_desk',
      'could not be judged, so it was refused: bindings unreadable',
    );
  });

  it('fails a scheduled step when its surface could not be judged, and sends no job', async () => {
    vi.mocked(loadBridgeSurfaceInputs).mockRejectedValueOnce(new Error('bindings unreadable'));
    await seedSession('RUNNING');
    await scheduleFlowStep(flow(declared));
    await expectRefusedStep(
      'run_desk_again',
      'could not be judged, so it was refused: bindings unreadable',
    );
  });

  it('fails the start step when its bridge cannot be bound, and sends no job', async () => {
    fake.bindFailure = new Error('redis went away');
    await seedSession('QUEUED');
    await startFlow();
    await expectRefusedStep('run_desk', 'could not bind its integration bridge');
  });

  it('fails a scheduled step when its bridge cannot be bound, and sends no job', async () => {
    fake.bindFailure = new Error('redis went away');
    await seedSession('RUNNING');
    await scheduleFlowStep(flow(declared));
    await expectRefusedStep(
      'run_desk_again',
      'could not bind its integration bridge, so it was refused: redis went away',
    );
  });
});

const HARNESS_INPUT = { bindingId: 'hb', task: 'Read the account.', capabilities: capabilities() };

/**
 * A flow that runs one operation through an authored `agent.control.run_step`,
 * as the `mcp-runner` role does when a schedule starts it.
 */
function oneOperationFlow(harnessIntegrations?: HarnessIntegrationDeclaration[]): AgentDefinition {
  return {
    flowId: 'desk-one-op',
    version: '1',
    startStepId: 'run',
    stateVariables: [],
    steps: [
      {
        stepId: 'run',
        stepType: 'agent',
        operation: 'agent.control.run_step',
        name: 'Execute Operation',
        config: { operationId: 'host.harness.run', inputs: HARNESS_INPUT },
        tags: [],
        optional: false,
        onSuccess: { next: [] },
        onFailure: { next: [] },
      },
    ],
    metadata: { name: 'desk-one-op', description: '' },
    ...(harnessIntegrations !== undefined ? { harnessIntegrations } : {}),
  } as unknown as AgentDefinition;
}

/**
 * Starts the flow as a schedule does, then schedules the harness step its
 * run_step created, as routing on the run_step's success does.
 */
async function startOneOperationFlow(definition: AgentDefinition): Promise<string> {
  const harness = await startWithHeldHarness(definition);
  await dispatchHeldHarness(definition, harness);
  return harness.stepId;
}

/** Starts the flow. Its harness step exists and waits on routing, with no job sent. */
async function startWithHeldHarness(
  definition: AgentDefinition,
): Promise<AgentDefinition['steps'][number]> {
  fake.flow = definition;
  await seedSession('QUEUED');
  await startFlow();
  const state = await getSessionState(redis, TENANT, RUN);
  const dynamicSteps = JSON.parse(state?.dynamicSteps ?? '[]') as AgentDefinition['steps'];
  const harness = dynamicSteps.find((step) => step.operation === 'host.harness.run');
  if (harness === undefined) throw new Error('the run_step created no harness step');
  return harness;
}

async function dispatchHeldHarness(
  definition: AgentDefinition,
  harness: AgentDefinition['steps'][number],
): Promise<void> {
  await build().scheduleStep({
    context: {
      tenantId: TENANT,
      runId: RUN,
      spaceId: SPACE,
      traceId: 'trace-1',
      agentDefinition: { ...definition, steps: [...definition.steps, harness] },
    } as never,
    stepId: harness.stepId,
    inputRef: `inline:${Buffer.from(JSON.stringify(HARNESS_INPUT)).toString('base64')}` as never,
  });
}

describe('a schedule that starts one operation, a harness run, through run_step', () => {
  it('starts the harness with the capabilities its flow declares, with no agent turn', async () => {
    const stepId = await startOneOperationFlow(oneOperationFlow(declared));
    await expectBridgedJob(stepId);
  });

  it('is refused past the declaration, with out_of_scope naming what is missing', async () => {
    const stepId = await startOneOperationFlow(
      oneOperationFlow([{ integrationId: ORDERS_API, bindingId: ORDERS_BINDING }]),
    );
    await expectRefusedStep(
      stepId,
      `out_of_scope: its \`harnessIntegrations\` names no entry for \`${ACCOUNT_API}\` on binding \`${ACCOUNT_BINDING}\``,
    );
  });

  it('names the integration and the declaration to add when a step grants one undeclared', async () => {
    const stepId = await startOneOperationFlow(
      oneOperationFlow([{ integrationId: ORDERS_API, bindingId: ORDERS_BINDING }]),
    );
    await expectRefusedStep(
      stepId,
      `reaches \`${ACCOUNT_API}/get_account\`, which the flow cannot grant`,
    );
    const refused = (applyResult.mock.calls[0]?.[0] as { result: Record<string, unknown> }).result;
    expect((refused['error'] as { message: string }).message).toContain(
      `Add \`{"integrationId":"${ACCOUNT_API}","bindingId":"${ACCOUNT_BINDING}",` +
        `"toolNames":["get_account"]}\` to the agent definition's \`harnessIntegrations\``,
    );
  });

  it('is refused as before when its flow declares nothing', async () => {
    const stepId = await startOneOperationFlow(oneOperationFlow());
    await expectRefusedStep(
      stepId,
      'which the flow cannot grant (out_of_scope: it declares no `harnessIntegrations`). ' +
        'A harness run no agent called grants only what its flow names in ' +
        '`harnessIntegrations`. Name it there, or start the run from an agent that can reach it.',
    );
  });
});

describe("a bridge binding's lifetime", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('binds nothing while the harness step waits after the run starts, and a full lifetime at dispatch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const startedAt = Date.UTC(2026, 0, 1);
    vi.setSystemTime(startedAt);
    const definition = oneOperationFlow(declared);
    const harness = await startWithHeldHarness(definition);

    expect(fake.jobs).toHaveLength(0);
    expect(await redis.keys('aflow:harness-bridge-binding:*')).toEqual([]);

    // Held past the whole lifetime: a clock anchored at the run's start would have run out.
    vi.setSystemTime(startedAt + HARNESS_BRIDGE_TTL_SECONDS * 1000 + 60_000);
    await setRunAccessGrant(redis, TENANT, RUN, runGrant());
    await dispatchHeldHarness(definition, harness);

    await expectBridgedJob(harness.stepId);
    const job = fake.jobs[0] as { stepExecutionId: string };
    expect(await redis.ttl(harnessBridgeBindingKey(TENANT, job.stepExecutionId))).toBe(
      HARNESS_BRIDGE_TTL_SECONDS,
    );
  });
});
