/**
 * A harness run's `aflow` server, from the executor's side (Plan 328 D1 and
 * D2, `docs/dev/harness-integration-bridge.md` §3.3, §3.4 and §3.6).
 *
 * The run's scratch gets the relay script and the tool list its manifest
 * names, plus `aflow_call_wait`. Each turn of the harness gets a pipe pair of
 * its own. A call the relay passes down is bounded, mapped to its target and
 * forwarded on the results stream with the step token, which this module
 * holds and never writes into the sandbox. The orchestrator answers through
 * the call's record, which is read on a wake and while a call is held.
 *
 * No call is held open past the hold window, so none dies on the harness's
 * own MCP clock while the platform still runs it: a call still running is
 * answered `running`, and the harness waits on it with `aflow_call_wait`, in
 * this turn or a later one.
 */
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  BRIDGE_CALL_HOLD_MS_DEFAULT,
  BRIDGE_RECORD_POLL_MS,
  HARNESS_BRIDGE_CALL_WAIT_DESCRIPTION,
  HARNESS_BRIDGE_CALL_WAIT_TOOL,
  HARNESS_BRIDGE_FINAL_STATUSES,
  HARNESS_BRIDGE_SERVER,
  type HarnessActivityLine,
  type HarnessBridgeCallMessage,
  type HarnessBridgeCallRecord,
  harnessBridgeCallWaitInputSchema,
  type HarnessBridgeJob,
  type HarnessBridgeLogRecord,
  type HarnessBridgeManifest,
  HarnessBridgeManifestSchema,
  type HarnessBridgePendingStatus,
  type HarnessBridgeTool,
  harnessBridgeNotOnSurface,
  harnessBridgePendingNext,
  type PayloadRef,
  type TaskCapabilityGrant,
  toJsonSchemaSync,
} from '@aflow/schemas';
import { mintHarnessBridgeCallId } from '@aflow/redis';
import {
  setMcpArgsCommand,
  type HarnessMcpServer,
  type HarnessProfile,
} from '../harnessProfiles.js';
import {
  MAX_CALLS_IN_FLIGHT_PER_TURN,
  MAX_CALLS_WAITING_PER_TURN,
  MAX_REQUEST_LINE_BYTES,
  openRelayPipePair,
  readBoundedLines,
  RELAY_SOURCE,
  relayArgs as relayArgsFor,
  relayServer,
  type RelayPipePair,
} from '../relay/relayPipes.js';

/** The directory under the run's scratch that holds everything written here. */
export const HARNESS_BRIDGE_DIR = 'bridge';

const RELAY_ENDED_TEXT =
  'The aflow tools are no longer available: the harness run they belonged to has ended, or its ' +
  'executor stopped. A call already sent may still run.';

/**
 * Why a run naming `capabilities` cannot have its `aflow` server here, or
 * nothing when it can. Asked before any checkout is made.
 */
export function bridgeRefusal(
  input: { readonly capabilities?: TaskCapabilityGrant | undefined },
  job: { readonly bridge?: unknown; readonly workflowExecution?: unknown },
  served: boolean,
): string | undefined {
  const named =
    (input.capabilities?.integrations.length ?? 0) > 0 ||
    (input.capabilities?.operations.length ?? 0) > 0 ||
    (input.capabilities?.promotable?.operations.length ?? 0) > 0;
  if (!named && job.bridge === undefined) return undefined;
  if (job.bridge === undefined && job.workflowExecution !== undefined) {
    return (
      'This run names `capabilities`, and a workflow task started it. A harness a workflow ' +
      'task starts cannot call integrations yet. Run it from a conversation, or leave ' +
      '`capabilities` out and pass what the harness needs as `inputs`.'
    );
  }
  if (job.bridge === undefined) {
    return (
      'This run names `capabilities`, and the platform dispatched it without the aflow server ' +
      'it opens for them, so the harness would run without its tools. Report this as a ' +
      'platform fault. Leave `capabilities` out only if the harness can work without them.'
    );
  }
  if (!served) {
    return 'This executor serves no aflow server, so the run cannot be given its capabilities.';
  }
  return undefined;
}

/**
 * Why the harness a bridged run resolved to cannot be handed its `aflow`
 * server, or nothing when it can. A Codex profile takes its servers as inline
 * overrides, which the bridge does not write yet.
 */
export function bridgeProfileRefusal(
  profile: Pick<HarnessProfile, 'id' | 'mcpArgs' | 'mcpFormat'>,
  job: { readonly bridge?: unknown },
): string | undefined {
  if (job.bridge === undefined) return undefined;
  if (profile.mcpArgs.length === 0) {
    return (
      `Harness '${profile.id}' has no \`mcpArgs\` on this machine, so it cannot be handed ` +
      'its aflow tools. Send the task without `capabilities`, or have the operator set ' +
      `them on the machine: ${setMcpArgsCommand(profile.id)}`
    );
  }
  if (profile.mcpFormat === 'codex-toml') {
    return (
      `Harness '${profile.id}' takes its MCP servers as Codex does, and the aflow tools are ` +
      'not offered to it yet. Send the task to a harness that takes an MCP configuration ' +
      'file, such as Claude Code, or send it without `capabilities`.'
    );
  }
  return undefined;
}

/** What the executor needs of the platform. Never a credential. */
export interface HarnessBridgeService {
  /** How long one `tools/call` is held before it answers `running`. */
  readonly holdMs?: number;
  /** Forwards one call on the results stream. Throws when the platform could not be reached. */
  sendCall(call: HarnessBridgeCallMessage): Promise<void>;
  /** Reads one call's record, which only the orchestrator writes. */
  readRecord(
    tenantId: string,
    harnessStepExecutionId: string,
    callId: string,
  ): Promise<HarnessBridgeCallRecord | null>;
  /** Listens for the wake on a harness step's calls. Resolves to the way to stop listening. */
  onWake(harnessStepExecutionId: string, listener: () => void): Promise<() => Promise<void>>;
  /** Keeps a call's arguments as a payload, by reference. */
  storeArguments(tenantId: string, args: unknown): Promise<PayloadRef>;
  /** Reads a call's output, which its record names by reference. */
  readOutput(ref: PayloadRef): Promise<unknown>;
}

export interface HarnessBridgeOptions {
  readonly service: HarnessBridgeService;
  readonly manifest: HarnessBridgeManifest;
  /** The step token. Presented on each forwarded call, and written nowhere. */
  readonly token: string;
  readonly tenantId: string;
  readonly sessionId: string;
  readonly harnessStepExecutionId: string;
  /** The run's scratch directory, which its sandbox may already read and write. */
  readonly scratchDir: string;
  readonly onActivity: (line: HarnessActivityLine) => void;
  /** When the run started, for the feed's offsets. */
  readonly startedAt: number;
  readonly now?: () => number;
  readonly pollMs?: number;
}

/** One harness turn's way to the `aflow` server: a pipe pair of its own. */
export interface HarnessBridgeTurn {
  readonly turnDir: string;
  readonly relayArgs: readonly string[];
  readonly mcp: HarnessMcpServer;
  /** Closes and removes the turn's pipes. A call in flight still runs, and its record still answers. */
  close(): Promise<void>;
}

export interface HarnessBridge {
  openTurn(): Promise<HarnessBridgeTurn>;
  /** Every call so far, across every turn, as the run last saw each one. */
  records(): readonly HarnessBridgeLogRecord[];
  /** Stops listening and removes everything written here. Safe to call twice. */
  close(): Promise<void>;
}

interface McpContent {
  readonly type: 'text';
  readonly text: string;
}
export interface McpCallResult {
  readonly content: McpContent[];
  readonly isError?: boolean;
}

function textResult(value: unknown, isError = false): McpCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    ...(isError ? { isError } : {}),
  };
}

/** The tool list the relay serves: the manifest's tools, then `aflow_call_wait`. */
export function bridgeToolDefinitions(
  manifest: HarnessBridgeManifest,
  holdMs: number = BRIDGE_CALL_HOLD_MS_DEFAULT,
): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
  const { $schema: _draft, ...waitSchema } = toJsonSchemaSync(
    harnessBridgeCallWaitInputSchema(holdMs),
  ) as Record<string, unknown>;
  return [
    ...manifest.tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
    {
      name: HARNESS_BRIDGE_CALL_WAIT_TOOL,
      description: HARNESS_BRIDGE_CALL_WAIT_DESCRIPTION,
      inputSchema: waitSchema,
    },
  ];
}

type CallStatus = HarnessBridgeCallRecord['status'] | 'unknown' | 'sent';

/** What the run knows of one call: what it last read, and what its log says. */
interface Call {
  readonly callId: string;
  readonly tool: string;
  readonly target?: string;
  /** Local until the platform answers: `unknown` when the send could not be confirmed. */
  status: CallStatus;
  record?: HarnessBridgeCallRecord;
  log: HarnessBridgeLogRecord;
}

function isFinal(status: CallStatus): boolean {
  return HARNESS_BRIDGE_FINAL_STATUSES.has(status as HarnessBridgeCallRecord['status']);
}

interface RelayRequest {
  readonly id: number;
  readonly tool: string;
  readonly arguments?: unknown;
}

export async function openHarnessBridge(options: HarnessBridgeOptions): Promise<HarnessBridge> {
  const now = options.now ?? Date.now;
  const holdMs = options.service.holdMs ?? BRIDGE_CALL_HOLD_MS_DEFAULT;
  const pollMs = options.pollMs ?? BRIDGE_RECORD_POLL_MS;
  const waitInput = harnessBridgeCallWaitInputSchema(holdMs);
  const waitMaxSeconds = Math.max(1, Math.floor(holdMs / 1000));
  const toolByName = new Map<string, HarnessBridgeTool>(
    options.manifest.tools.map((tool) => [tool.name, tool]),
  );

  const dir = join(options.scratchDir, HARNESS_BRIDGE_DIR);
  const relayPath = join(dir, 'relay.mjs');
  const toolsPath = join(dir, 'tools.json');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await copyFile(RELAY_SOURCE, relayPath);
    await writeFile(toolsPath, JSON.stringify(bridgeToolDefinitions(options.manifest, holdMs)));
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }

  const calls = new Map<string, Call>();
  const order: Call[] = [];
  const wakeListeners = new Set<() => void>();
  const stopWake = await options.service
    .onWake(options.harnessStepExecutionId, () => {
      for (const listener of [...wakeListeners]) listener();
    })
    .catch(() => () => Promise.resolve());

  const turns = new Set<HarnessBridgeTurn>();
  let closing = false;
  let turnCount = 0;

  const at = (): number => Math.max(0, now() - options.startedAt);

  const logOutcome = (call: Call, outcome: HarnessBridgeLogRecord['outcome'], code?: string) => {
    const { code: _was, ...rest } = call.log;
    call.log = {
      ...rest,
      at: new Date(now()).toISOString(),
      outcome,
      ...(call.record?.childStepExecutionId !== undefined
        ? { childStepExecutionId: call.record.childStepExecutionId }
        : {}),
      ...(code !== undefined ? { code } : {}),
    };
  };

  const feed = (call: Call, said: string): void => {
    options.onActivity({
      kind: 'tool',
      at: at(),
      tool: `${HARNESS_BRIDGE_SERVER}.${call.tool}`,
      text: `${call.target ?? call.tool} — ${said}`,
    });
  };

  const track = (call: Omit<Call, 'log'>): Call => {
    const tracked: Call = {
      ...call,
      log: {
        at: new Date(now()).toISOString(),
        callId: call.callId,
        tool: call.tool,
        ...(call.target !== undefined ? { target: call.target } : {}),
        outcome: 'running',
      },
    };
    calls.set(call.callId, tracked);
    order.push(tracked);
    return tracked;
  };

  /** Takes in a record read from the platform, and says what changed in the feed. */
  const take = (call: Call, record: HarnessBridgeCallRecord): void => {
    const before = call.status;
    call.record = record;
    call.status = record.status;
    if (before === record.status) return;
    if (record.status === 'succeeded') {
      logOutcome(call, 'succeeded');
      feed(call, 'succeeded');
    } else if (record.status === 'failed' || record.status === 'refused') {
      logOutcome(call, record.status, record.error?.code);
      feed(call, `${record.status}: ${record.error?.code ?? 'error'}`);
    } else if (record.status === 'cancelled') {
      logOutcome(call, 'cancelled');
    } else {
      logOutcome(call, 'running');
    }
  };

  const refresh = async (call: Call): Promise<void> => {
    const record = await options.service
      .readRecord(options.tenantId, options.harnessStepExecutionId, call.callId)
      .catch(() => null);
    if (record !== null) take(call, record);
  };

  const pendingStatus = (call: Call): HarnessBridgePendingStatus =>
    call.status === 'unknown' ? 'unknown' : 'running';

  const pendingAnswer = (call: Call): McpCallResult => {
    const status = pendingStatus(call);
    return textResult({ status, callId: call.callId, next: harnessBridgePendingNext(status) });
  };

  const finalAnswer = async (
    call: Call,
    record: HarnessBridgeCallRecord,
  ): Promise<McpCallResult> => {
    if (record.status === 'succeeded') {
      let output: unknown;
      try {
        output =
          record.outputRef === undefined
            ? null
            : await options.service.readOutput(record.outputRef);
      } catch {
        return textResult({
          status: 'succeeded',
          callId: call.callId,
          note: 'The call succeeded, and its output could not be read back. Its step in the run holds it.',
        });
      }
      return textResult({ status: 'succeeded', callId: call.callId, output });
    }
    if (record.status === 'refused') {
      return textResult({ callId: call.callId, error: record.error }, true);
    }
    return textResult({ status: record.status, callId: call.callId, error: record.error }, true);
  };

  const wake = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        wakeListeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      wakeListeners.add(done);
    });

  /** Holds a call for at most the window, reading its record on each wake and every few seconds. */
  const settle = async (call: Call, windowMs: number): Promise<McpCallResult> => {
    const deadline = now() + windowMs;
    for (;;) {
      await refresh(call);
      const record = call.record;
      if (record !== undefined && HARNESS_BRIDGE_FINAL_STATUSES.has(record.status)) {
        return await finalAnswer(call, record);
      }
      const left = deadline - now();
      if (left <= 0 || closing) return pendingAnswer(call);
      await wake(Math.min(pollMs, left));
    }
  };

  const send = async (
    tool: HarnessBridgeTool,
    args: Record<string, unknown>,
  ): Promise<McpCallResult> => {
    const call = track({
      callId: mintHarnessBridgeCallId(),
      tool: tool.name,
      target: tool.target,
      status: 'sent',
    });
    feed(call, 'sent');
    let argumentsRef: PayloadRef;
    try {
      argumentsRef = await options.service.storeArguments(options.tenantId, args);
    } catch (error) {
      call.status = 'failed';
      logOutcome(call, 'failed', 'BRIDGE_UNAVAILABLE');
      return textResult(
        {
          callId: call.callId,
          error: {
            code: 'BRIDGE_UNAVAILABLE',
            message:
              `The call just attempted, \`${tool.name}\` (callId ${call.callId}), was not sent: ` +
              `its arguments could not be kept (${error instanceof Error ? error.message : String(error)}). ` +
              'It did not run. Every result above still stands.',
          },
        },
        true,
      );
    }
    try {
      await options.service.sendCall({
        kind: 'harness_bridge_call',
        messageVersion: 1,
        tenantId: options.tenantId as HarnessBridgeCallMessage['tenantId'],
        sessionId: options.sessionId as HarnessBridgeCallMessage['sessionId'],
        harnessStepExecutionId:
          options.harnessStepExecutionId as HarnessBridgeCallMessage['harnessStepExecutionId'],
        callId: call.callId,
        token: options.token,
        tool: tool.name,
        target: tool.target,
        argumentsRef,
        sentAtMs: now(),
      });
    } catch {
      // Whether the message landed cannot be known, so no definite failure is
      // reported: the harness waits on the callId instead of sending again.
      call.status = 'unknown';
      logOutcome(call, 'unknown');
    }
    return await settle(call, holdMs);
  };

  const callWait = async (args: Record<string, unknown>): Promise<McpCallResult> => {
    const parsed = waitInput.safeParse(args);
    if (!parsed.success) {
      return textResult(
        {
          error: {
            code: 'INVALID_TOOL_ARGUMENTS',
            message:
              `${HARNESS_BRIDGE_CALL_WAIT_TOOL} takes a callId from an earlier answer and an ` +
              `optional waitSeconds from 1 to ${String(waitMaxSeconds)}. ` +
              `${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ')}.`,
          },
        },
        true,
      );
    }
    const call = calls.get(parsed.data.callId);
    if (call?.target === undefined) {
      return textResult(
        {
          error: {
            code: 'UNKNOWN_CALL_ID',
            message:
              `No call ${parsed.data.callId} was sent in this run. Wait only on a callId an ` +
              'earlier answer gave you as running or unknown.',
          },
        },
        true,
      );
    }
    return await settle(call, Math.min(holdMs, (parsed.data.waitSeconds ?? waitMaxSeconds) * 1000));
  };

  const perform = async (request: RelayRequest): Promise<McpCallResult> => {
    const args =
      typeof request.arguments === 'object' && request.arguments !== null
        ? (request.arguments as Record<string, unknown>)
        : {};
    if (request.tool === HARNESS_BRIDGE_CALL_WAIT_TOOL) return await callWait(args);
    const tool = toolByName.get(request.tool);
    if (tool === undefined) {
      // Refused here, and never forwarded: a name the manifest does not hold.
      const call = track({
        callId: mintHarnessBridgeCallId(),
        tool: request.tool,
        status: 'refused',
      });
      logOutcome(call, 'refused', 'TOOL_NOT_ON_SURFACE');
      feed(call, 'refused: TOOL_NOT_ON_SURFACE');
      return textResult(
        {
          callId: call.callId,
          error: {
            code: 'TOOL_NOT_ON_SURFACE',
            message:
              `The call just attempted, \`${request.tool}\` (callId ${call.callId}), was refused ` +
              `and did not run. ${harnessBridgeNotOnSurface(request.tool)} Every result above ` +
              'still stands.',
          },
        },
        true,
      );
    }
    return await send(tool, args);
  };

  const openTurn = async (): Promise<HarnessBridgeTurn> => {
    if (closing) throw new Error('The run has ended, and its aflow tools with it.');
    turnCount += 1;
    const turnDir = join(dir, `turn-${String(turnCount)}`);
    const requestPath = join(turnDir, 'request.pipe');
    const responsePath = join(turnDir, 'response.pipe');
    const relayArgs = relayArgsFor({
      relayPath,
      toolsPath,
      requestPath,
      responsePath,
      serverName: HARNESS_BRIDGE_SERVER,
      endedText: RELAY_ENDED_TEXT,
    });

    let pipes: RelayPipePair | undefined;
    let ended = false;
    const waiting: RelayRequest[] = [];
    const turn: HarnessBridgeTurn = {
      turnDir,
      relayArgs,
      mcp: relayServer(HARNESS_BRIDGE_SERVER, relayArgs),
      close: async () => {
        if (ended) return;
        ended = true;
        turns.delete(turn);
        waiting.splice(0);
        pipes?.destroy();
        await rm(turnDir, { recursive: true, force: true });
      },
    };
    turns.add(turn);
    try {
      await mkdir(turnDir, { mode: 0o700 });
      pipes = await openRelayPipePair(requestPath, responsePath);
    } catch (error) {
      await turn.close();
      throw error;
    }
    const { requests, responses } = pipes;

    const answer = (id: number, result: McpCallResult): void => {
      if (ended || responses.destroyed) return;
      responses.write(`${JSON.stringify({ id, result })}\n`);
    };

    let performing = 0;
    const startWaiting = (): void => {
      while (!ended && performing < MAX_CALLS_IN_FLIGHT_PER_TURN) {
        const next = waiting.shift();
        if (next === undefined) return;
        performing += 1;
        void perform(next)
          .then((result) => {
            answer(next.id, result);
          })
          .catch((error: unknown) => {
            answer(
              next.id,
              textResult({ error: { code: 'INTERNAL', message: String(error) } }, true),
            );
          })
          .finally(() => {
            performing -= 1;
            startWaiting();
          });
      }
    };

    readBoundedLines(requests, {
      ended: () => ended,
      onLine: (line) => {
        if (ended || line.trim() === '') return;
        let request: RelayRequest;
        try {
          request = JSON.parse(line) as RelayRequest;
        } catch {
          return;
        }
        if (typeof request.id !== 'number' || typeof request.tool !== 'string') return;
        if (waiting.length >= MAX_CALLS_WAITING_PER_TURN) {
          answer(
            request.id,
            textResult(
              {
                error: {
                  code: 'BRIDGE_TOO_MANY_CALLS',
                  message:
                    `This turn already has ${String(MAX_CALLS_IN_FLIGHT_PER_TURN)} aflow calls ` +
                    `running and ${String(MAX_CALLS_WAITING_PER_TURN)} waiting, so this one was ` +
                    'not taken and did not run. Send it again once some of them have answered.',
                },
              },
              true,
            ),
          );
          return;
        }
        waiting.push(request);
        startWaiting();
      },
      onOverflow: () => {
        options.onActivity({
          kind: 'status',
          at: at(),
          text:
            'The aflow tools closed for this turn: a request to them ran past ' +
            `${String(MAX_REQUEST_LINE_BYTES)} bytes without ending.`,
        });
        void turn.close();
      },
    });
    return turn;
  };

  return {
    openTurn,
    records: () => order.map((call) => ({ ...call.log })),
    close: async () => {
      if (closing) return;
      closing = true;
      for (const listener of [...wakeListeners]) listener();
      for (const turn of [...turns]) await turn.close();
      // The last word on each call still pending, for the run's own log.
      for (const call of order) {
        if (!isFinal(call.status) && call.target !== undefined) await refresh(call);
      }
      await stopWake().catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Opens the `aflow` server the platform opened for a run, from its job: the
 * manifest by reference, and the step token, which stays in this process.
 * Nothing when the job carries no bridge or this executor serves none.
 */
export async function openJobBridge(
  job: { readonly bridge?: HarnessBridgeJob | undefined },
  service: HarnessBridgeService | undefined,
  readPayload: (ref: PayloadRef) => Promise<unknown>,
  options: Omit<HarnessBridgeOptions, 'service' | 'manifest' | 'token'>,
): Promise<HarnessBridge | undefined> {
  if (job.bridge === undefined || service === undefined) return undefined;
  const manifest = HarnessBridgeManifestSchema.parse(await readPayload(job.bridge.surfaceRef));
  return await openHarnessBridge({ ...options, service, manifest, token: job.bridge.token });
}

/** The bridge log as it is stored: one JSON record per line. */
export function bridgeLogText(records: readonly HarnessBridgeLogRecord[]): string {
  return records.map((entry) => `${JSON.stringify(entry)}\n`).join('');
}

/** Ends a run's bridge and keeps its log, when the harness made a call. */
export async function closeBridgeWithLog(
  bridge: HarnessBridge | undefined,
  writePayload: (kind: 'bridge_log', data: string) => Promise<PayloadRef>,
): Promise<PayloadRef | undefined> {
  if (bridge === undefined) return undefined;
  await bridge.close();
  const records = bridge.records();
  return records.length > 0 ? await writePayload('bridge_log', bridgeLogText(records)) : undefined;
}
