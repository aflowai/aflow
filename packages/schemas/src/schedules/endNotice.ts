import { getNextCronFireTime } from './cronUtils.js';
import { SCHEDULE_RENEWAL_WINDOW, scheduleFiringsLeft } from './renewal.js';
import { EVENT_SCHEDULE_MAX_FIRINGS } from './operations.js';
import type { FlowSchedule, ScheduleKind } from './schedule.js';

/**
 * How many firings before its maxFirings a schedule's conversation is told of
 * the ceiling. Narrower than {@link SCHEDULE_RENEWAL_WINDOW} on purpose: a
 * schedule whose runs renew it is expired by its successor on the first pass
 * inside the renewal window, before this notice is due. The notice reaches
 * only a schedule nothing renews, or one whose renewal has failed for the
 * firings between the two windows, and both of those genuinely end.
 */
export const SCHEDULE_CAP_NOTICE_FIRINGS = 2;

/**
 * How many firings before its expiresAt a schedule's conversation is told of
 * the expiry. A renewal keeps the expiresAt, so no renewal path ends this
 * notice early, and the whole renewal window is given to move it.
 */
export const SCHEDULE_EXPIRY_NOTICE_FIRINGS = SCHEDULE_RENEWAL_WINDOW;

/**
 * How long before its expiresAt a schedule with no cron is told of the
 * expiry. An onFlowComplete schedule fires on its source's runs, so its
 * firings before the expiry cannot be counted. It is told at its first firing
 * inside this window instead.
 */
export const SCHEDULE_EVENT_EXPIRY_NOTICE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The end notice a successor starts with. An expiry its predecessor's
 * conversation was told of is the successor's expiry too, so it is not told
 * again. A ceiling is the successor's own, counted again from zero.
 */
export function endNoticeKeyForSuccessor(predecessorKey: string | null): string | null {
  return predecessorKey?.startsWith('expires_at:') ? predecessorKey : null;
}

type EndingFacts = Pick<
  FlowSchedule,
  'kind' | 'status' | 'maxFirings' | 'firingCount' | 'expiresAt' | 'cron' | 'timezone'
>;

/** An end of a schedule that its owner did not choose, and how near it is. */
export interface ScheduleEnding {
  /** `firing_cap`: maxFirings is reached. `expires_at`: expiresAt passes. */
  reason: 'firing_cap' | 'expires_at';
  /**
   * Firings left before the end. Null where they cannot be counted: an
   * onFlowComplete schedule's firings before its expiresAt come from events.
   */
  firingsLeft: number | null;
  /** The end's identity. A changed maxFirings or expiresAt is another end, told again. */
  key: string;
}

/**
 * The cron firings strictly after `now` and before `expiresAt`, counted up
 * to `limit + 1`, so a far expiry costs no more than a near one.
 */
function firingsBeforeExpiry(
  cron: string,
  timezone: string,
  expiresAt: Date,
  now: Date,
  limit: number,
): number {
  let count = 0;
  let from = now;
  while (count <= limit) {
    const next = getNextCronFireTime(cron, timezone, from);
    if (next === null) break;
    const at = new Date(next);
    if (at >= expiresAt) break;
    count += 1;
    from = at;
  }
  return count;
}

/**
 * Whether an active schedule ends soon for a reason other than its owner
 * cancelling it: within {@link SCHEDULE_CAP_NOTICE_FIRINGS} firings of its
 * maxFirings, or {@link SCHEDULE_EXPIRY_NOTICE_FIRINGS} of its expiresAt. An
 * onFlowComplete schedule's expiresAt is judged by time instead. A
 * schedule with no maxFirings never ends by firing count, and a one-shot
 * fires once by definition, so neither is told of a firing cap. Where both
 * ends are near, the earlier is the one reported.
 */
export function scheduleEndingSoon(
  schedule: EndingFacts,
  now: Date = new Date(),
): ScheduleEnding | null {
  if (schedule.status !== 'active' || schedule.kind === 'one_shot') return null;
  const endings: ScheduleEnding[] = [];

  const left = scheduleFiringsLeft(schedule);
  if (left !== null && left > 0 && left <= SCHEDULE_CAP_NOTICE_FIRINGS) {
    endings.push({
      reason: 'firing_cap',
      firingsLeft: left,
      key: `firing_cap:${String(schedule.maxFirings)}`,
    });
  }

  const expiry = expiryEnding(schedule, now);
  if (expiry !== null) endings.push(expiry);

  // A counted end sorts before one whose firings cannot be counted.
  endings.sort((a, b) => (a.firingsLeft ?? Infinity) - (b.firingsLeft ?? Infinity));
  return endings[0] ?? null;
}

/**
 * The expiresAt end of a schedule of any kind that carries one. A cron
 * schedule counts its firings before the expiry. An onFlowComplete schedule
 * fires on events, so it is judged by time, within
 * {@link SCHEDULE_EVENT_EXPIRY_NOTICE_MS} of the expiry.
 */
function expiryEnding(schedule: EndingFacts, now: Date): ScheduleEnding | null {
  if (schedule.expiresAt === null || schedule.expiresAt === undefined) return null;
  const expiresAt = new Date(schedule.expiresAt);
  if (expiresAt <= now) return null;
  const key = `expires_at:${expiresAt.toISOString()}`;
  if (schedule.kind === 'cron') {
    if (schedule.cron === null || schedule.cron === undefined) return null;
    const before = firingsBeforeExpiry(
      schedule.cron,
      schedule.timezone,
      expiresAt,
      now,
      SCHEDULE_EXPIRY_NOTICE_FIRINGS,
    );
    return before <= SCHEDULE_EXPIRY_NOTICE_FIRINGS
      ? { reason: 'expires_at', firingsLeft: before, key }
      : null;
  }
  return expiresAt.getTime() - now.getTime() <= SCHEDULE_EVENT_EXPIRY_NOTICE_MS
    ? { reason: 'expires_at', firingsLeft: null, key }
    : null;
}

/**
 * The author of a schedule's end notice in its owner's room. A room message
 * names its author by a uuid, and this one is no person: it is the platform
 * telling the conversation that armed a schedule that the schedule will end.
 */
export const SCHEDULE_NOTICE_ACTOR_ID = '00000000-0000-4000-8000-00000000e4d5';

function firings(count: number): string {
  return count === 1 ? '1 firing' : `${String(count)} firings`;
}

/**
 * The words the owner's conversation reads. Written for the agent: what ends,
 * when, and the calls the platform accepts for it. Only a cron schedule may
 * clear its ceiling. An onFlowComplete schedule keeps one of at most
 * {@link EVENT_SCHEDULE_MAX_FIRINGS}, and no renewal reaches it, so its notice
 * never recommends a call the update handler refuses.
 */
export function describeScheduleEnding(
  schedule: {
    id: string;
    name: string;
    kind: ScheduleKind;
    maxFirings: number | null;
    expiresAt: string | null;
  },
  ending: ScheduleEnding,
): string {
  const head =
    `Schedule "${schedule.name}" (${schedule.id}) ` +
    (ending.firingsLeft === null
      ? 'ends soon'
      : ending.firingsLeft === 0
        ? 'has no firing left'
        : `ends in ${firings(ending.firingsLeft)}`);
  if (ending.reason === 'firing_cap' && schedule.kind === 'on_completion') {
    const ceiling = String(EVENT_SCHEDULE_MAX_FIRINGS);
    const raise =
      schedule.maxFirings !== null && schedule.maxFirings < EVENT_SCHEDULE_MAX_FIRINGS
        ? `To give it more firings, raise its ceiling with agent.schedule.update { scheduleId: "${schedule.id}", maxFirings: ${ceiling} }. `
        : '';
    return (
      `${head}: it reaches its maxFirings of ${String(schedule.maxFirings)}. ` +
      `It is an onFlowComplete schedule. Its ceiling cannot be cleared or set above ${ceiling}, and no renewal extends it. ` +
      raise +
      'To keep reacting to its source after it ends, create a new onFlowComplete schedule with agent.schedule.create. The new ceiling counts from zero. ' +
      'If the end is intended, nothing needs doing.'
    );
  }
  if (ending.reason === 'firing_cap') {
    return (
      `${head}: it reaches its maxFirings of ${String(schedule.maxFirings)}. ` +
      `To keep it firing, clear the ceiling with agent.schedule.update { scheduleId: "${schedule.id}", maxFirings: null }. ` +
      'It then runs until its expiresAt. A schedule whose runs renew it is renewed before this notice, so if this one renews itself, its renewal has not run. ' +
      'If the end is intended, nothing needs doing.'
    );
  }
  const renewal =
    schedule.kind === 'on_completion'
      ? 'It is an onFlowComplete schedule, and no renewal reaches it. '
      : 'A renewal keeps the expiresAt, so it does not extend this end. ';
  return (
    `${head}: its expiresAt of ${String(schedule.expiresAt)} passes. ` +
    `To keep it firing, move expiresAt later with agent.schedule.update { scheduleId: "${schedule.id}", expiresAt }. ` +
    renewal +
    'If the end is intended, nothing needs doing.'
  );
}
