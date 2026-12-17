import { getNextCronFireTime, ONE_SHOT_COLLISION_WINDOW_MINUTES } from '@aflow/schemas';
import type { ScheduleIdentity } from './scheduleCreateStore.js';

const WINDOW_MS = ONE_SHOT_COLLISION_WINDOW_MINUTES * 60_000;

/** An active schedule that starts the same agent, as the collision check reads it. */
export interface ActiveTargetSchedule {
  id: string;
  name: string;
  kind: string;
  creatorUserId: string | null;
  targetSessionId: string | null;
  cronExpression: string | null;
  timezone: string;
  nextFireAt: Date | null;
  expiresAt: Date | null;
}

export interface FireTimeCollision {
  scheduleId: string;
  name: string;
  kind: string;
  firesAt: Date;
  /** The one-shot's own fire time. */
  requestedAt: Date;
}

/** When `schedule` fires inside the window around `at`, or null when it does not. */
function fireTimeNear(schedule: ActiveTargetSchedule, at: Date): Date | null {
  const earliest = at.getTime() - WINDOW_MS;
  const latest = at.getTime() + WINDOW_MS;
  let firesAt: Date | null = null;
  if (schedule.kind === 'cron' && schedule.cronExpression) {
    const next = getNextCronFireTime(
      schedule.cronExpression,
      schedule.timezone,
      new Date(earliest - 1),
    );
    firesAt = next ? new Date(next) : null;
  } else if (schedule.kind === 'one_shot') {
    firesAt = schedule.nextFireAt;
  }
  if (!firesAt) return null;
  if (schedule.expiresAt && firesAt > schedule.expiresAt) return null;
  const time = firesAt.getTime();
  return time >= earliest && time <= latest ? firesAt : null;
}

/**
 * The first active schedule of the same agent that fires within the window of
 * `at`. The pending schedule of the same identity is left out, because this
 * create retires it.
 */
export function findFireTimeCollision(
  candidates: readonly ActiveTargetSchedule[],
  identity: ScheduleIdentity,
  at: Date,
): FireTimeCollision | null {
  for (const schedule of candidates) {
    const replaced =
      schedule.kind === identity.kind &&
      schedule.name === identity.name &&
      schedule.creatorUserId === identity.creatorUserId &&
      schedule.targetSessionId === identity.targetSessionId;
    if (replaced) continue;
    const firesAt = fireTimeNear(schedule, at);
    if (firesAt) {
      return {
        scheduleId: schedule.id,
        name: schedule.name,
        kind: schedule.kind,
        firesAt,
        requestedAt: at,
      };
    }
  }
  return null;
}

export function fireTimeCollisionRefusal(collision: FireTimeCollision): string {
  const at = collision.requestedAt;
  const minutes = Math.round(Math.abs(collision.firesAt.getTime() - at.getTime()) / 60_000);
  return (
    `Refused: schedule "${collision.name}" (${collision.scheduleId}, ${collision.kind}) already starts this agent at ${collision.firesAt.toISOString()}. ` +
    `That is ${String(minutes)} minute(s) from the requested ${at.toISOString()}. ` +
    `A one-shot for target self must fire more than ${String(ONE_SHOT_COLLISION_WINDOW_MINUTES)} minutes either side of an active schedule of the same agent. ` +
    `Otherwise two sessions of one agent start together in one folder. ` +
    `Pick a scheduledAt outside that window, or let "${collision.name}" start the session.`
  );
}
