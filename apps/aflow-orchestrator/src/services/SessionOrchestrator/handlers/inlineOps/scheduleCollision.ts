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
  selfArmed: boolean;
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

/** Whether `schedule` is the pending schedule of `identity`, which the create retires. */
function retiredBy(schedule: ActiveTargetSchedule, identity: ScheduleIdentity): boolean {
  return (
    schedule.kind === identity.kind &&
    schedule.name === identity.name &&
    schedule.creatorUserId === identity.creatorUserId &&
    schedule.targetSessionId === identity.targetSessionId
  );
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
    if (retiredBy(schedule, identity)) continue;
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

/** An active one-shot the agent armed for itself, for the same creator. */
export interface PendingWake {
  scheduleId: string;
  name: string;
  firesAt: Date | null;
}

/**
 * The self-armed one-shot of the same agent and creator that a new self-armed
 * one-shot would sit beside, whatever its name. A one-shot the operator asked
 * for is never one, so it never blocks the agent and is never named to it as a
 * wake to re-arm or delete. The one of the same identity is left out, because
 * this create retires it.
 */
export function findPendingWake(
  candidates: readonly ActiveTargetSchedule[],
  identity: ScheduleIdentity,
): PendingWake | null {
  for (const schedule of candidates) {
    if (schedule.kind !== 'one_shot' || !schedule.selfArmed) continue;
    if (schedule.creatorUserId !== identity.creatorUserId) continue;
    if (retiredBy(schedule, identity)) continue;
    return { scheduleId: schedule.id, name: schedule.name, firesAt: schedule.nextFireAt };
  }
  return null;
}

export function pendingWakeRefusal(wake: PendingWake, remedy: string): string {
  const when = wake.firesAt ? ` at ${wake.firesAt.toISOString()}` : '';
  return (
    `Refused: this agent armed one-shot "${wake.name}" (${wake.scheduleId}) for itself, and it is pending${when} for the same creator. ` +
    `An agent keeps one pending wake of its own per creator, because a second one starts a second session of the agent. ` +
    remedy
  );
}

export function pendingWakeCreateRemedy(wake: PendingWake): string {
  return `Re-arm "${wake.name}" under that name to move it, or delete it with agent.schedule.delete first.`;
}

export function pendingWakeResumeRemedy(wake: PendingWake): string {
  return `Delete "${wake.name}" with agent.schedule.delete before resuming this schedule, or leave this one paused.`;
}
