/**
 * The harness integration bridge's hot state (Plan 328 D2 and D3,
 * `docs/dev/harness-integration-bridge.md` §3.2 and §3.5).
 *
 * Two key families, kept apart on purpose:
 *
 * - `aflow:harness-bridge:*` holds what the host executor reads: a call's
 *   record. The host identity holds it read-only, so a stolen host credential
 *   cannot forge an answer for a harness.
 * - `aflow:harness-bridge-binding:*` holds what only the orchestrator reads:
 *   the step token's hash, the judged surface, the call budget and the index of
 *   a step's calls. The host identity has no grant for it at all.
 *
 * The orchestrator is the only writer of both.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  HarnessBridgeCallRecordSchema,
  type HarnessBridgeCallRecord,
  type HarnessBridgeCallStatus,
  HarnessBridgeSurfaceSchema,
  type HarnessBridgeSurface,
  HOST_HARNESS_TIMEOUT_MAX_MS,
  StreamKeys,
} from '@aflow/schemas';

/**
 * The fields of one bridge hash. These are not session or step hot state, so
 * they keep their own writer: a string as it is, anything else as JSON.
 */
function hashFields(values: Record<string, unknown>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    fields[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  return fields;
}

/**
 * A backstop for an orchestrator that dies mid-transition: the longest a
 * harness step runs, plus an hour. The step's terminal transition deletes
 * every key here well before.
 */
export const HARNESS_BRIDGE_TTL_SECONDS = Math.ceil(HOST_HARNESS_TIMEOUT_MAX_MS / 1000) + 3_600;

export function harnessBridgeCallKey(
  tenantId: string,
  harnessStepExecutionId: string,
  callId: string,
): string {
  return `aflow:harness-bridge:call:${tenantId}:${harnessStepExecutionId}:${callId}`;
}

/** Outside the host's read grant: the token's hash, the surface and the budget. */
export function harnessBridgeBindingKey(tenantId: string, harnessStepExecutionId: string): string {
  return `aflow:harness-bridge-binding:${tenantId}:${harnessStepExecutionId}`;
}

/** Outside the host's read grant: every call of one harness step, by callId. */
export function harnessBridgeCallsKey(tenantId: string, harnessStepExecutionId: string): string {
  return `aflow:harness-bridge-binding:${tenantId}:${harnessStepExecutionId}:calls`;
}

/** A fresh step token. Random, and useless anywhere but on this one step. */
export function mintHarnessBridgeToken(): string {
  return `hbt_${randomBytes(32).toString('base64url')}`;
}

export function harnessBridgeTokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A fresh call id, minted by the host executor for each forwarded call. */
export function mintHarnessBridgeCallId(): string {
  return `hbc_${randomBytes(12).toString('base64url')}`;
}

export interface HarnessBridgeBinding {
  readonly tokenHash: string;
  readonly sessionId: string;
  readonly spaceId: string;
  /** The harness step's id in the flow, which the child's `parent:` tag names. */
  readonly harnessStepId: string;
  readonly surface: HarnessBridgeSurface;
  readonly callCount: number;
}

/**
 * Records a harness step's bridge at dispatch: the token's hash and the judged
 * surface. Every later call is checked against this record, never against the
 * step's input again.
 */
export async function bindHarnessBridge(
  redis: Redis,
  tenantId: string,
  harnessStepExecutionId: string,
  binding: Omit<HarnessBridgeBinding, 'callCount'>,
): Promise<void> {
  const key = harnessBridgeBindingKey(tenantId, harnessStepExecutionId);
  await redis
    .multi()
    .del(key)
    .hset(
      key,
      hashFields({
        tokenHash: binding.tokenHash,
        sessionId: binding.sessionId,
        spaceId: binding.spaceId,
        harnessStepId: binding.harnessStepId,
        surface: binding.surface,
        callCount: 0,
      }),
    )
    .expire(key, HARNESS_BRIDGE_TTL_SECONDS)
    .exec();
}

export async function readHarnessBridgeBinding(
  redis: Redis,
  tenantId: string,
  harnessStepExecutionId: string,
): Promise<HarnessBridgeBinding | null> {
  const raw = await redis.hgetall(harnessBridgeBindingKey(tenantId, harnessStepExecutionId));
  if (raw['tokenHash'] === undefined || raw['surface'] === undefined) return null;
  let surface: HarnessBridgeSurface;
  try {
    surface = HarnessBridgeSurfaceSchema.parse(JSON.parse(raw['surface']));
  } catch {
    return null;
  }
  return {
    tokenHash: raw['tokenHash'],
    sessionId: raw['sessionId'] ?? '',
    spaceId: raw['spaceId'] ?? '',
    harnessStepId: raw['harnessStepId'] ?? '',
    surface,
    callCount: Number(raw['callCount'] ?? 0),
  };
}

/** Whether a presented token is the one this binding was minted with. Constant-time. */
export function harnessBridgeTokenMatches(binding: HarnessBridgeBinding, token: string): boolean {
  const presented = Buffer.from(harnessBridgeTokenHash(token), 'hex');
  const held = Buffer.from(binding.tokenHash, 'hex');
  return presented.length === held.length && timingSafeEqual(presented, held);
}

/**
 * Increments only a binding that still holds its token: the step's end can
 * delete it between the caller's token check and this count, and a bare
 * HINCRBY would then leave a binding key holding a count and no TTL.
 */
const COUNT_CALL = `
if redis.call('HEXISTS', KEYS[1], 'tokenHash') == 0 then
  return -1
end
return redis.call('HINCRBY', KEYS[1], 'callCount', 1)
`;

/**
 * Counts one call against the step's budget and returns the count including
 * it. Null when the bridge has ended, so nothing was counted.
 */
export async function countHarnessBridgeCall(
  redis: Redis,
  tenantId: string,
  harnessStepExecutionId: string,
): Promise<number | null> {
  const count = Number(
    await redis.eval(COUNT_CALL, 1, harnessBridgeBindingKey(tenantId, harnessStepExecutionId)),
  );
  return count < 0 ? null : count;
}

/** What the orchestrator keeps of one call beside its record. */
export interface HarnessBridgeCallEntry {
  readonly status: HarnessBridgeCallStatus;
  readonly childStepExecutionId?: string;
  /** The target and argument hash, which the write-approval wait reads to spot a repeated ask. */
  readonly signature?: string;
}

/**
 * Claims a callId for its step. False when the call was seen already, so a
 * redelivered message schedules nothing twice.
 */
export async function claimHarnessBridgeCall(
  redis: Redis,
  tenantId: string,
  harnessStepExecutionId: string,
  callId: string,
  signature: string,
): Promise<boolean> {
  const key = harnessBridgeCallsKey(tenantId, harnessStepExecutionId);
  const entry: HarnessBridgeCallEntry = { status: 'accepted', signature };
  const [[, claimed] = []] =
    (await redis
      .multi()
      .hsetnx(key, callId, JSON.stringify(entry))
      .expire(key, HARNESS_BRIDGE_TTL_SECONDS)
      .exec()) ?? [];
  return claimed === 1;
}

export async function readHarnessBridgeCalls(
  redis: Redis,
  tenantId: string,
  harnessStepExecutionId: string,
): Promise<Map<string, HarnessBridgeCallEntry>> {
  const raw = await redis.hgetall(harnessBridgeCallsKey(tenantId, harnessStepExecutionId));
  const calls = new Map<string, HarnessBridgeCallEntry>();
  for (const [callId, value] of Object.entries(raw)) {
    try {
      calls.set(callId, JSON.parse(value) as HarnessBridgeCallEntry);
    } catch {
      // A malformed entry is skipped; its record still answers the harness.
    }
  }
  return calls;
}

/**
 * Writes one call's record, keeps its entry beside it and publishes the wake,
 * in one transaction. The record replaces the one before it whole, so a field
 * the new status lacks is gone.
 */
export async function writeHarnessBridgeCallRecord(
  redis: Redis,
  args: {
    readonly tenantId: string;
    readonly harnessStepExecutionId: string;
    readonly callId: string;
    readonly record: HarnessBridgeCallRecord;
    readonly signature?: string;
  },
): Promise<void> {
  const record = HarnessBridgeCallRecordSchema.parse(args.record);
  const recordKey = harnessBridgeCallKey(args.tenantId, args.harnessStepExecutionId, args.callId);
  const callsKey = harnessBridgeCallsKey(args.tenantId, args.harnessStepExecutionId);
  const entry: HarnessBridgeCallEntry = {
    status: record.status,
    ...(record.childStepExecutionId !== undefined
      ? { childStepExecutionId: record.childStepExecutionId }
      : {}),
    ...(args.signature !== undefined ? { signature: args.signature } : {}),
  };
  await redis
    .multi()
    .del(recordKey)
    .hset(recordKey, hashFields({ ...record }))
    .expire(recordKey, HARNESS_BRIDGE_TTL_SECONDS)
    .hset(callsKey, args.callId, JSON.stringify(entry))
    .expire(callsKey, HARNESS_BRIDGE_TTL_SECONDS)
    .publish(
      StreamKeys.harnessBridgeWakeChannel(args.harnessStepExecutionId),
      JSON.stringify({ callId: args.callId, status: record.status }),
    )
    .exec();
}

/** The host executor's read of one call's answer. Null when there is no record, or none it can parse. */
export async function readHarnessBridgeCallRecord(
  redis: Redis,
  tenantId: string,
  harnessStepExecutionId: string,
  callId: string,
): Promise<HarnessBridgeCallRecord | null> {
  const raw = await redis.hgetall(harnessBridgeCallKey(tenantId, harnessStepExecutionId, callId));
  if (raw['status'] === undefined) return null;
  const parsed = HarnessBridgeCallRecordSchema.safeParse({
    status: raw['status'],
    ...(raw['childStepExecutionId'] !== undefined
      ? { childStepExecutionId: raw['childStepExecutionId'] }
      : {}),
    ...(raw['actionCenterItemId'] !== undefined
      ? { actionCenterItemId: raw['actionCenterItemId'] }
      : {}),
    ...(raw['asked'] !== undefined ? { asked: safeJson(raw['asked']) } : {}),
    ...(raw['outputRef'] !== undefined ? { outputRef: raw['outputRef'] } : {}),
    ...(raw['error'] !== undefined ? { error: safeJson(raw['error']) } : {}),
    updatedAt: Number(raw['updatedAt'] ?? 0),
  });
  return parsed.success ? parsed.data : null;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Ends a harness step's bridge with its terminal transition: the token is
 * revoked with the binding, and every call record goes. A call already sent
 * still runs as a step of the run. Its answer has no harness left to read it,
 * so none is written. Returns whether there was a bridge to end.
 */
export async function endHarnessBridge(
  redis: Redis,
  tenantId: string,
  harnessStepExecutionId: string,
): Promise<boolean> {
  const bindingKey = harnessBridgeBindingKey(tenantId, harnessStepExecutionId);
  const callsKey = harnessBridgeCallsKey(tenantId, harnessStepExecutionId);
  // A harness run without a bridge has nothing to end.
  if ((await redis.exists(bindingKey, callsKey)) === 0) return false;
  const calls = await readHarnessBridgeCalls(redis, tenantId, harnessStepExecutionId);
  const tx = redis.multi().del(bindingKey).del(callsKey);
  for (const callId of calls.keys()) {
    tx.del(harnessBridgeCallKey(tenantId, harnessStepExecutionId, callId));
  }
  tx.publish(
    StreamKeys.harnessBridgeWakeChannel(harnessStepExecutionId),
    JSON.stringify({ ended: true }),
  );
  await tx.exec();
  return true;
}
