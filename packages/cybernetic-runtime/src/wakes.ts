/**
 * A conversation's own wake (`agent.schedule.wake`): it names a time and an
 * input, and its next turn starts with that input when the time comes.
 *
 * A wake is a wait of the wait primitive (Plan 339 D1) on `wake.due`, a kind
 * no event fires, so only its window closing ends it, and
 * `orchestrator.wait_delivery` delivers it as it delivers any wait. What a
 * wake adds is its slot: a conversation holds one wake for each key, in one
 * hash. Arming a key swaps the slot first, so the wake it held can no longer
 * arrive whatever state its window is in. A delivery takes the wake out of its
 * slot before it posts, and from then on it is committed: a cancel or a
 * supersede that comes later finds the slot empty and says so.
 *
 * The next slice, a wake that ends on a polled condition, is the same
 * registration on an event kind a poll source emits, with this slot and this
 * input.
 */
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { cancelWait, registerWait } from '@aflow/redis';
import {
  MAX_ARMED_WAKES_PER_CONVERSATION,
  WAKE_DUE_KIND,
  WAKE_HORIZON_MAX_SECONDS,
  WaitRegistrationSchema,
  type WakeInput,
  type WaitOutcome,
  type WaitRegistration,
} from '@aflow/schemas';

/** The wakes one conversation holds armed: its key → `<waitId> <registration>`. */
export function WAKE_SLOTS_KEY(tenantId: string, sessionId: string): string {
  return `waits:wakes:${tenantId}:${sessionId}`;
}

/** Set while a wake taken from its slot is delivered, so a retry still delivers it. */
export function WAKE_TAKEN_KEY(waitId: string): string {
  return `waits:wake_taken:${waitId}`;
}

/** Every armed wake comes due within the horizon from its arming, and the slot hash outlives it. */
const WAKE_SLOTS_TTL_SECONDS = WAKE_HORIZON_MAX_SECONDS + 3600;

/** A taken wake is settled within a few delivery leases. The mark is a backstop. */
const WAKE_TAKEN_TTL_SECONDS = 24 * 60 * 60;

export interface ArmedWake {
  wakeId: string;
  key: string;
  dueAtMs: number;
}

export type ArmWakeResult =
  | { armed: ArmedWake; superseded?: ArmedWake }
  /** The conversation holds its most keys already, none of them this one. */
  | { refused: 'too_many_wakes' };

export class WakeArmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WakeArmError';
  }
}

function slotValue(registration: WaitRegistration): string {
  return `${registration.waitId} ${JSON.stringify(registration)}`;
}

function parseSlotValue(raw: unknown): WaitRegistration | null {
  if (typeof raw !== 'string') return null;
  const space = raw.indexOf(' ');
  if (space <= 0) return null;
  try {
    const parsed = WaitRegistrationSchema.safeParse(JSON.parse(raw.slice(space + 1)));
    return parsed.success && parsed.data.wake !== undefined ? parsed.data : null;
  } catch {
    return null;
  }
}

function armedOf(registration: WaitRegistration): ArmedWake {
  return {
    wakeId: registration.waitId,
    key: registration.wake?.key ?? '',
    dueAtMs: registration.closesAt,
  };
}

/**
 * Put the wake in its slot and return what the slot held, unless the
 * conversation holds its most keys already and none is this one.
 */
const SWAP_SLOT_SCRIPT = `
local old = redis.call('HGET', KEYS[1], ARGV[1])
if not old and redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[4]) then return {0, ''} end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
if redis.call('TTL', KEYS[1]) < tonumber(ARGV[3]) then
  redis.call('EXPIRE', KEYS[1], ARGV[3])
end
return {1, old or ''}
`;

/**
 * Give the slot back what it held before this wake, only where it still holds
 * this wake: the wake it replaced, or nothing.
 */
const RESTORE_SLOT_SCRIPT = `
local held = redis.call('HGET', KEYS[1], ARGV[1])
if held and string.sub(held, 1, #ARGV[2] + 1) == ARGV[2] .. ' ' then
  if ARGV[3] == '' then
    redis.call('HDEL', KEYS[1], ARGV[1])
  else
    redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
  end
  return 1
end
return 0
`;

/**
 * Take a wake out of its slot for delivery and mark it taken. A wake taken
 * already, by a delivery that is retried or that died, is still its own.
 */
const TAKE_WAKE_SCRIPT = `
local held = redis.call('HGET', KEYS[1], ARGV[1])
if held and string.sub(held, 1, #ARGV[2] + 1) == ARGV[2] .. ' ' then
  redis.call('HDEL', KEYS[1], ARGV[1])
  redis.call('SET', KEYS[2], '1', 'EX', ARGV[3])
  return 1
end
return redis.call('EXISTS', KEYS[2])
`;

export interface ArmWakeInput {
  tenantId: string;
  spaceId: string;
  /** The conversation the wake starts the next turn of. */
  sessionId: string;
  key: string;
  input: WakeInput;
  dueAtMs: number;
}

/**
 * Arm a wake for a conversation. The slot is swapped before the wake is
 * registered, so a delivery of the wake it replaces finds it gone. That
 * wake's window is then cancelled, so it is not even claimed. Where the
 * registration throws, the slot gets back the wake it held.
 */
export async function armWake(
  redis: Redis,
  input: ArmWakeInput,
  nowMs: number = Date.now(),
): Promise<ArmWakeResult> {
  if (!(input.dueAtMs > nowMs)) {
    throw new WakeArmError('A wake comes due after the moment it is armed.');
  }
  const registration: WaitRegistration = {
    waitId: randomUUID(),
    tenantId: input.tenantId,
    spaceId: input.spaceId,
    kind: WAKE_DUE_KIND,
    sessionId: input.sessionId,
    declaredAt: nowMs,
    closesAt: input.dueAtMs,
    subject: '',
    wake: { key: input.key, input: input.input },
  };
  // Its own subject, so its waiter hash holds it alone.
  registration.subject = registration.waitId;

  const slotsKey = WAKE_SLOTS_KEY(input.tenantId, input.sessionId);
  const swapped: unknown = await redis.eval(
    SWAP_SLOT_SCRIPT,
    1,
    slotsKey,
    input.key,
    slotValue(registration),
    String(WAKE_SLOTS_TTL_SECONDS),
    String(MAX_ARMED_WAKES_PER_CONVERSATION),
  );
  if (!Array.isArray(swapped) || Number(swapped[0]) !== 1) return { refused: 'too_many_wakes' };
  const previousValue = typeof swapped[1] === 'string' ? swapped[1] : '';
  const previous = parseSlotValue(previousValue);

  try {
    await registerWait(redis, registration);
  } catch (err) {
    // The replaced wake's window is not cancelled yet, so back in its slot it still arrives.
    await redis.eval(
      RESTORE_SLOT_SCRIPT,
      1,
      slotsKey,
      input.key,
      registration.waitId,
      previousValue,
    );
    throw err;
  }
  if (previous === null) return { armed: armedOf(registration) };
  await cancelWait(redis, previous);
  return { armed: armedOf(registration), superseded: armedOf(previous) };
}

/**
 * Cancel the wake a conversation holds under `key`. Null where it holds none:
 * none was armed there, or the one armed there is arriving now.
 */
export async function cancelWake(
  redis: Redis,
  ref: { tenantId: string; sessionId: string; key: string },
): Promise<ArmedWake | null> {
  const slotsKey = WAKE_SLOTS_KEY(ref.tenantId, ref.sessionId);
  const read = await redis.multi().hget(slotsKey, ref.key).hdel(slotsKey, ref.key).exec();
  const held = parseSlotValue(read?.[0]?.[1]);
  if (held === null) return null;
  await cancelWait(redis, held);
  return armedOf(held);
}

/** The wakes a conversation holds armed, soonest first. */
export async function readArmedWakes(
  redis: Redis,
  ref: { tenantId: string; sessionId: string },
): Promise<ArmedWake[]> {
  const slots = await redis.hgetall(WAKE_SLOTS_KEY(ref.tenantId, ref.sessionId));
  return Object.values(slots)
    .map(parseSlotValue)
    .filter((registration): registration is WaitRegistration => registration !== null)
    .map(armedOf)
    .sort((a, b) => a.dueAtMs - b.dueAtMs);
}

/**
 * Take a due wake out of its slot for delivery. False where it no longer
 * holds its slot: it was cancelled, or a later wake superseded it.
 */
export async function takeWake(redis: Redis, registration: WaitRegistration): Promise<boolean> {
  const key = registration.wake?.key;
  if (key === undefined) return false;
  const taken = await redis.eval(
    TAKE_WAKE_SCRIPT,
    2,
    WAKE_SLOTS_KEY(registration.tenantId, registration.sessionId),
    WAKE_TAKEN_KEY(registration.waitId),
    key,
    registration.waitId,
    String(WAKE_TAKEN_TTL_SECONDS),
  );
  return Number(taken) === 1;
}

/** Forget a taken wake once its delivery is settled. */
export async function settleWake(redis: Redis, registration: WaitRegistration): Promise<void> {
  await redis.del(WAKE_TAKEN_KEY(registration.waitId));
}

/** The words a woken conversation reads: that its own wake came due, and the input it armed. */
export function describeWake(registration: WaitRegistration, outcome: WaitOutcome): string {
  const wake = registration.wake;
  const input =
    wake === undefined
      ? ''
      : typeof wake.input === 'string'
        ? wake.input
        : JSON.stringify(wake.input, null, 2);
  const cameDue = outcome.endedBy === 'window_closed' ? outcome.closedAt : registration.closesAt;
  return (
    `Your wake ${registration.waitId} (key "${wake?.key ?? ''}"), armed at ` +
    `${new Date(registration.declaredAt).toISOString()} for ${new Date(registration.closesAt).toISOString()}, ` +
    `came due at ${new Date(cameDue).toISOString()}. It arrives with the input you gave it:\n\n${input}`
  );
}
