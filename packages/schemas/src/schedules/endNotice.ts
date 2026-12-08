import { getNextCronFireTime } from './cronUtils.js';
import { SCHEDULE_RENEWAL_WINDOW, scheduleFiringsLeft } from './renewal.js';
import type { FlowSchedule } from './schedule.js';

/**
 * How many firings before an end its owner did not choose the schedule's
 * conversation is told of it. The same as the renewal window, so the notice
 * arrives as a capped schedule becomes renewable.
 */
export const SCHEDULE_END_NOTICE_FIRINGS = SCHEDULE_RENEWAL_WINDOW;

type EndingFacts = Pick<
  FlowSchedule,
  'kind' | 'status' | 'maxFirings' | 'firingCount' | 'expiresAt' | 'cron' | 'timezone'
>;

/** An end of a schedule that its owner did not choose, and how near it is. */
export interface ScheduleEnding {
  /** `firing_cap`: maxFirings is reached. `expires_at`: expiresAt passes. */
  reason: 'firing_cap' | 'expires_at';
  /** Firings left before the end. */
  firingsLeft: number;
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
 * Whether an active schedule ends within {@link SCHEDULE_END_NOTICE_FIRINGS}
 * firings for a reason other than its owner cancelling it. A schedule with no
 * maxFirings never ends by firing count, and a one-shot fires once by
 * definition, so neither is told of a firing cap. Where both ends are near,
 * the earlier is the one reported.
 */
export function scheduleEndingSoon(
  schedule: EndingFacts,
  now: Date = new Date(),
): ScheduleEnding | null {
  if (schedule.status !== 'active' || schedule.kind === 'one_shot') return null;
  const endings: ScheduleEnding[] = [];

  const left = scheduleFiringsLeft(schedule);
  if (left !== null && left > 0 && left <= SCHEDULE_END_NOTICE_FIRINGS) {
    endings.push({
      reason: 'firing_cap',
      firingsLeft: left,
      key: `firing_cap:${String(schedule.maxFirings)}`,
    });
  }

  if (
    schedule.kind === 'cron' &&
    schedule.cron !== null &&
    schedule.cron !== undefined &&
    schedule.expiresAt !== null &&
    schedule.expiresAt !== undefined
  ) {
    const expiresAt = new Date(schedule.expiresAt);
    if (expiresAt > now) {
      const before = firingsBeforeExpiry(
        schedule.cron,
        schedule.timezone,
        expiresAt,
        now,
        SCHEDULE_END_NOTICE_FIRINGS,
      );
      if (before <= SCHEDULE_END_NOTICE_FIRINGS) {
        endings.push({
          reason: 'expires_at',
          firingsLeft: before,
          key: `expires_at:${expiresAt.toISOString()}`,
        });
      }
    }
  }

  endings.sort((a, b) => a.firingsLeft - b.firingsLeft);
  return endings[0] ?? null;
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
 * when, and the call that keeps the schedule firing.
 */
export function describeScheduleEnding(
  schedule: { id: string; name: string; maxFirings: number | null; expiresAt: string | null },
  ending: ScheduleEnding,
): string {
  const head =
    `Schedule "${schedule.name}" (${schedule.id}) ` +
    (ending.firingsLeft === 0
      ? 'has fired for the last time'
      : `ends in ${firings(ending.firingsLeft)}`);
  if (ending.reason === 'firing_cap') {
    return (
      `${head}: it reaches its maxFirings of ${String(schedule.maxFirings)}. ` +
      `To keep it firing, clear the ceiling with agent.schedule.update { scheduleId: "${schedule.id}", maxFirings: null }. ` +
      'It then runs until its expiresAt. If the end is intended, nothing needs doing.'
    );
  }
  return (
    `${head}: its expiresAt of ${String(schedule.expiresAt)} passes. ` +
    `To keep it firing, move expiresAt later with agent.schedule.update { scheduleId: "${schedule.id}", expiresAt }. ` +
    'A renewal keeps the expiresAt, so it does not extend this end. If the end is intended, nothing needs doing.'
  );
}
