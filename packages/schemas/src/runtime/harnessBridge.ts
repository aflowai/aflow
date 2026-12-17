/**
 * The harness integration bridge (`docs/dev/harness-integration-bridge.md`,
 * built on Plan 328 D1 to D5).
 *
 * A harness run granted bound integrations gets a second MCP server, `aflow`,
 * whose tools the orchestrator derives from the run's grant. Each call the
 * harness makes is forwarded by the host executor on its results stream and
 * becomes an ordinary `api.http.call` child step of the harness step. The
 * orchestrator answers through a call record the host may read and never
 * write, and a wake on the pub/sub channel the host already holds.
 *
 * Nothing here carries a credential. The step token authorises calls on one
 * harness step and is never written into the run's sandbox.
 */
import { z } from 'zod';
import { stableHash } from '../utils/stableHash.js';
import {
  MessageVersionSchema,
  SessionIdSchema,
  StepExecutionIdSchema,
  TenantIdSchema,
} from './ids.js';
import { PayloadRefSchema } from './payloadRef.js';

/** The name the harness knows the server by; its tools reach it as `mcp__aflow__<tool>`. */
export const HARNESS_BRIDGE_SERVER = 'aflow';

/** The one tool every bridged run gets beside its granted tools. */
export const HARNESS_BRIDGE_CALL_WAIT_TOOL = 'aflow_call_wait';

/**
 * How long the executor holds one `tools/call` before it answers `running`.
 * It must stay below the shortest MCP tool timeout of any harness profile, so
 * a call never dies on the harness's clock while the platform still runs it.
 * Until the P0 measurement of each profile's timeout settles it, the default
 * stays well below a minute, and the host executor reads another value from
 * `BRIDGE_CALL_HOLD_ENV`.
 */
export const BRIDGE_CALL_HOLD_MS_DEFAULT = 30_000;
export const BRIDGE_CALL_HOLD_MS_MIN = 1_000;
export const BRIDGE_CALL_HOLD_MS_MAX = 120_000;
export const BRIDGE_CALL_HOLD_ENV = 'AFLOW_BRIDGE_CALL_HOLD_MS';

/**
 * The hold window a host executor applies, from the value its environment
 * names. A value that is not a whole number of milliseconds inside the bounds
 * is not a choice anyone made, so it takes the default.
 */
export function resolveBridgeCallHoldMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return BRIDGE_CALL_HOLD_MS_DEFAULT;
  const value = Number(raw.trim());
  if (!Number.isInteger(value)) return BRIDGE_CALL_HOLD_MS_DEFAULT;
  if (value < BRIDGE_CALL_HOLD_MS_MIN || value > BRIDGE_CALL_HOLD_MS_MAX) {
    return BRIDGE_CALL_HOLD_MS_DEFAULT;
  }
  return value;
}

/** Calls one harness step may send, accepted and refused alike. */
export const BRIDGE_MAX_CALLS_PER_RUN = 100;

/** How often the executor re-reads the records of its pending calls, in case a wake was lost. */
export const BRIDGE_RECORD_POLL_MS = 3_000;

/** The longest an MCP tool name may be. */
export const BRIDGE_TOOL_NAME_MAX_LENGTH = 64;

const MCP_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** A bridge target: `api:<bindingId>/<endpointId>`, the agent's `toolId` form. */
export const HarnessBridgeTargetSchema = z
  .string()
  .min(5)
  .max(300)
  .regex(/^api:[^/\s]+\/[^/\s]+$/, {
    message: 'A bridge target is `api:<bindingId>/<endpointId>`.',
  });

/** One tool of the `aflow` server, as the manifest holds it. No base URL, tier or credential. */
export const HarnessBridgeToolSchema = z.object({
  name: z.string().regex(MCP_TOOL_NAME),
  target: HarnessBridgeTargetSchema,
  description: z.string().max(8_000),
  inputSchema: z.record(z.unknown()),
});
export type HarnessBridgeTool = z.infer<typeof HarnessBridgeToolSchema>;

/** One endpoint a harness step may call, as the orchestrator recorded it at dispatch. */
export const HarnessBridgeSurfaceEntrySchema = HarnessBridgeToolSchema.extend({
  apiId: z.string().min(1).max(128),
  endpointId: z.string().min(1).max(128),
  bindingId: z.string().min(1).max(128),
  capabilityId: z.string().min(1).max(128),
  method: z.string().min(1).max(16),
});
export type HarnessBridgeSurfaceEntry = z.infer<typeof HarnessBridgeSurfaceEntrySchema>;

/** The judged surface of one harness step, recorded under its id when it is dispatched. */
export const HarnessBridgeSurfaceSchema = z.object({
  entries: z.array(HarnessBridgeSurfaceEntrySchema).max(500),
});
export type HarnessBridgeSurface = z.infer<typeof HarnessBridgeSurfaceSchema>;

/** The manifest the host reads: the surface with everything the executor plane keeps to itself taken out. */
export const HarnessBridgeManifestSchema = z.object({
  tools: z.array(HarnessBridgeToolSchema).max(500),
});
export type HarnessBridgeManifest = z.infer<typeof HarnessBridgeManifestSchema>;

/** The manifest of a surface. Its tools are the surface's, field for field. */
export function harnessBridgeManifest(surface: HarnessBridgeSurface): HarnessBridgeManifest {
  return {
    tools: surface.entries.map(({ name, target, description, inputSchema }) => ({
      name,
      target,
      description,
      inputSchema,
    })),
  };
}

export const HARNESS_BRIDGE_TOKEN_PATTERN = /^hbt_[A-Za-z0-9_-]{32,}$/;

/** What a `host.harness.run` job carries when its run has a bridge. Set by the orchestrator only. */
export const HarnessBridgeJobSchema = z.object({
  surfaceRef: PayloadRefSchema,
  token: z.string().regex(HARNESS_BRIDGE_TOKEN_PATTERN),
});
export type HarnessBridgeJob = z.infer<typeof HarnessBridgeJobSchema>;

export const HarnessBridgeCallIdSchema = z.string().regex(/^hbc_[A-Za-z0-9_-]{8,64}$/);

export const HARNESS_BRIDGE_CALL_MESSAGE_KIND = 'harness_bridge_call';

/**
 * A call the host executor forwards on its shard's results stream. A message
 * kind of its own beside the step result: it reports no step's end.
 */
export const HarnessBridgeCallMessageSchema = z.object({
  kind: z.literal(HARNESS_BRIDGE_CALL_MESSAGE_KIND),
  messageVersion: MessageVersionSchema.default(1),
  tenantId: TenantIdSchema,
  sessionId: SessionIdSchema,
  harnessStepExecutionId: StepExecutionIdSchema,
  callId: HarnessBridgeCallIdSchema,
  token: z.string().min(1).max(200),
  /** The tool the harness called, by its manifest name; for the record. */
  tool: z.string().max(BRIDGE_TOOL_NAME_MAX_LENGTH),
  target: z.string().min(1).max(300),
  argumentsRef: PayloadRefSchema,
  sentAtMs: z.number().int().positive(),
});
export type HarnessBridgeCallMessage = z.infer<typeof HarnessBridgeCallMessageSchema>;

/**
 * Every status a call's record can hold. `awaiting_operator` belongs to the
 * write-approval wait, which is not built. Nothing writes it yet, and a
 * reader takes it as a call still pending.
 */
export const HarnessBridgeCallStatusSchema = z.enum([
  'accepted',
  'refused',
  'running',
  'awaiting_operator',
  'succeeded',
  'failed',
  'cancelled',
]);
export type HarnessBridgeCallStatus = z.infer<typeof HarnessBridgeCallStatusSchema>;

/** Statuses after which a call's record never changes again. */
export const HARNESS_BRIDGE_FINAL_STATUSES: ReadonlySet<HarnessBridgeCallStatus> = new Set([
  'refused',
  'succeeded',
  'failed',
  'cancelled',
]);

/** What an operator was asked to approve, as the harness may read it. Never the tier. */
export const HarnessBridgeAskedSchema = z.object({
  endpoint: z.string().max(500),
  method: z.string().max(16),
  host: z.string().max(253),
});
export type HarnessBridgeAsked = z.infer<typeof HarnessBridgeAskedSchema>;

export const HarnessBridgeCallErrorSchema = z.object({
  code: z.string().max(128),
  message: z.string().max(8_000),
  classification: z.string().max(64).optional(),
  details: z.unknown().optional(),
});
export type HarnessBridgeCallError = z.infer<typeof HarnessBridgeCallErrorSchema>;

/**
 * The durable answer to one call. The orchestrator is its only writer; the
 * host identity may read it and never write it. It holds the output's
 * reference, never the output. `actionCenterItemId` and `asked` belong to the
 * write-approval wait and stay empty until it lands.
 */
export const HarnessBridgeCallRecordSchema = z.object({
  status: HarnessBridgeCallStatusSchema,
  childStepExecutionId: StepExecutionIdSchema.optional(),
  actionCenterItemId: z.string().max(200).optional(),
  asked: HarnessBridgeAskedSchema.optional(),
  outputRef: PayloadRefSchema.optional(),
  error: HarnessBridgeCallErrorSchema.optional(),
  updatedAt: z.number().int().nonnegative(),
});
export type HarnessBridgeCallRecord = z.infer<typeof HarnessBridgeCallRecordSchema>;

/** One call a harness made through the bridge, as `bridgeLogRef` records it. */
export const HarnessBridgeLogRecordSchema = z.object({
  at: z.string().describe('When the call was last answered, ISO 8601.'),
  callId: z.string().describe('The id the harness reads in a pending answer.'),
  tool: z.string().describe('The `aflow` tool the harness called.'),
  target: z
    .string()
    .optional()
    .describe('`api:<bindingId>/<endpointId>`. Absent for a name the manifest does not hold.'),
  childStepExecutionId: z
    .string()
    .optional()
    .describe('The `api.http.call` step the call became, under the harness step.'),
  outcome: z
    .enum(['succeeded', 'failed', 'refused', 'running', 'unknown', 'cancelled'])
    .describe(
      '`running` and `unknown` are the last answer the run saw before it ended. The call may ' +
        'have gone on after it, and its step in the run view says how it ended.',
    ),
  code: z.string().optional().describe('The refusal or failure code, when there is one.'),
});
export type HarnessBridgeLogRecord = z.infer<typeof HarnessBridgeLogRecordSchema>;

/**
 * A legal MCP tool name for a granted endpoint: the agent's `callName` with
 * `.` written as `__`. One that runs long, or collides with a name already
 * taken, takes a short hash of its target as its suffix.
 */
export function harnessBridgeToolName(
  callName: string,
  target: string,
  taken: ReadonlySet<string>,
): string {
  const plain = callName.replaceAll('.', '__').replace(/[^A-Za-z0-9_-]/g, '_');
  if (plain.length > 0 && plain.length <= BRIDGE_TOOL_NAME_MAX_LENGTH && !taken.has(plain)) {
    return plain;
  }
  const suffix = `_${stableHash(target).slice(0, 8)}`;
  return `${plain.slice(0, BRIDGE_TOOL_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
}

/** The input of `aflow_call_wait`, bounded by the hold window its executor applies. */
export function harnessBridgeCallWaitInputSchema(holdMs: number) {
  return z.object({
    callId: HarnessBridgeCallIdSchema,
    waitSeconds: z
      .number()
      .int()
      .min(1)
      .max(Math.max(1, Math.floor(holdMs / 1000)))
      .optional(),
  });
}

export const HARNESS_BRIDGE_CALL_WAIT_DESCRIPTION =
  'Wait up to waitSeconds for a call that answered running or unknown, and return its result ' +
  'or its status again. A callId stays valid for the whole run.';

/** Step tags a bridge child carries beside the agent's lowering tags. */
export const HARNESS_BRIDGE_TAG = 'harness_bridge';
export const HARNESS_BRIDGE_CALL_ID_TAG_PREFIX = '_bridgeCallId:';
/** The harness step's execution id, which the child's call record is keyed by. */
export const HARNESS_BRIDGE_PARENT_EXECUTION_TAG_PREFIX = '_bridgeParent:';

/** The statuses a call still pending is answered with. */
export type HarnessBridgePendingStatus = 'running' | 'unknown';

/** The `next` a pending call's answer gives, by its status. */
export function harnessBridgePendingNext(status: HarnessBridgePendingStatus): string {
  switch (status) {
    case 'running':
      return (
        'The call is still running on the platform. Do not send it again. Call ' +
        `${HARNESS_BRIDGE_CALL_WAIT_TOOL} with this callId to wait for its result.`
      );
    case 'unknown':
      return (
        'The platform could not confirm that it received this call, so it may still run. Do not ' +
        `send it again. Call ${HARNESS_BRIDGE_CALL_WAIT_TOOL} with this callId to learn its result.`
      );
  }
}

/**
 * The code of a bridged write the write gate held for an operator. The
 * approval wait of Gap A §5 is not built, so the call is refused and did not
 * run.
 */
export const HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL = 'BRIDGE_WRITE_NEEDS_APPROVAL';

/**
 * The gate's reason for refusing a bridged write, as the harness reads it.
 * It names the call and the endpoint the gate held, and never the tier.
 */
export function harnessBridgeWriteNeedsApproval(
  callId: string,
  asked: HarnessBridgeAsked,
): HarnessBridgeCallError {
  return {
    code: HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL,
    classification: 'permission',
    message:
      `The call ${callId}, ${asked.method} ${asked.endpoint} on ${asked.host}, was refused and ` +
      "did not run. This space's write policy asks an operator to approve this write before it " +
      'runs, and a harness cannot wait for that approval yet. Do not send it again. Every ' +
      'result above still stands. Say in your answer which write you meant to make, with its ' +
      'arguments, so the operator can make it.',
    details: { asked },
  };
}

/** The teaching text of a call naming a tool off the run's surface (Plan 328 D3). */
export function harnessBridgeNotOnSurface(tool: string): string {
  return (
    `TOOL_NOT_ON_SURFACE: "${tool}" is not one of the tools available to you this run. Call ` +
    `only the tools the ${HARNESS_BRIDGE_SERVER} server lists.`
  );
}
