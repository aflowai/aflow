/**
 * Advance a schedule past one occurrence. The advance computes the next fire
 * state from the schedule's own limits, guards the row against the state the
 * caller read, and names the occurrence by the count it mints.
 */
import type postgres from 'postgres';
import { getNextCronFireTime } from '@aflow/schemas';
import type { DueScheduleRow } from './ScheduleEvaluator.js';

/** What the advance writes, derived from the schedule's own limits. */
export function nextFireState(
  schedule: DueScheduleRow,
  newFiringCount: number,
): { nextFireAt: string | null; status: string } {
  let nextFireAt: string | null = null;
  if (schedule.kind === 'cron' && schedule.cron_expression) {
    nextFireAt = getNextCronFireTime(schedule.cron_expression, schedule.timezone);
  }
  const expired =
    schedule.kind === 'one_shot' ||
    (schedule.max_firings !== null && newFiringCount >= schedule.max_firings) ||
    (schedule.expires_at !== null && new Date(schedule.expires_at) <= new Date());
  if (expired) return { nextFireAt: null, status: 'expired' };
  return { nextFireAt, status: 'active' };
}

/** Names one firing of one schedule. The count comes from the advance itself. */
export function occurrenceKey(scheduleId: string, firedCount: number): string {
  return `schedule:${scheduleId}:${String(firedCount)}`;
}

/** The row state a due-driven advance was computed from. */
export function dueGuard(schedule: DueScheduleRow): {
  firingCount: number;
  status: string;
  nextFireAtText: string | null;
} {
  return {
    firingCount: schedule.firing_count,
    status: schedule.status,
    nextFireAtText: schedule.next_fire_at_text,
  };
}

/**
 * Advance the schedule past one occurrence, returning the count that names it.
 *
 * `expect` guards the row against the state the caller read. `firing_count` is
 * the version: it is only ever written as `+ 1` by this statement, is never
 * reset, and is what names the occurrence — so the guard and the occurrence
 * identity are the same fact, and a second instance working from the same read
 * loses instead of minting a second occurrence for one due time. `status` and
 * `next_fire_at` are in the predicate for the operator: a pause or a reschedule
 * landing between the read and the advance must win, not be overwritten.
 *
 * Returns null when the row moved, which is not an error — the occurrence
 * belongs to whoever moved it.
 *
 * Callers that fire from an event rather than a due time pass no `expect`: two
 * of them legitimately read the same count and must both fire, which is why the
 * increment is computed inside the statement rather than by the caller.
 */
export async function advanceScheduleInTx(
  tx: postgres.TransactionSql,
  schedule: DueScheduleRow,
  args: { nextFireAt: string | null; status: string; errorMsg?: string },
  expect?: { firingCount: number; status: string; nextFireAtText: string | null },
): Promise<number | null> {
  // Without an expected count — the on_completion case, where two source runs
  // legitimately read the same one and must both fire — the row still has to be
  // eligible. The caller's status is computed from a read that may be minutes
  // old, so an operator pausing in that window would otherwise be overwritten
  // back to active, and a `max_firings` reached concurrently would be passed.
  const guard = expect
    ? ` AND firing_count = $5::int
        AND status = $6
        AND next_fire_at IS NOT DISTINCT FROM $7::timestamptz`
    : ` AND status = 'active'
        AND (max_firings IS NULL OR firing_count < max_firings)`;
  // The terminal flip is derived from the post-increment count inside the
  // statement, never taken from the caller: two concurrent advances both pass
  // the guard one increment apart, and the later writer's caller-computed
  // status is stale — writing its 'active' back would leave an exhausted
  // schedule eligible forever.
  const rows = await tx.unsafe<Array<{ firing_count: number }>>(
    `UPDATE "${schedule.tenant_schema}".agent_schedules
        SET firing_count = firing_count + 1,
            last_fired_at = NOW(),
            next_fire_at = CASE
              WHEN max_firings IS NOT NULL AND firing_count + 1 >= max_firings THEN NULL
              ELSE $1::timestamptz END,
            status = CASE
              WHEN max_firings IS NOT NULL AND firing_count + 1 >= max_firings THEN 'expired'
              ELSE $2 END,
            last_error = $3,
            updated_at = NOW()
      WHERE id = $4::uuid${guard}
    RETURNING firing_count`,
    expect
      ? [
          args.nextFireAt,
          args.status,
          args.errorMsg ?? null,
          schedule.id,
          expect.firingCount,
          expect.status,
          expect.nextFireAtText,
        ]
      : [args.nextFireAt, args.status, args.errorMsg ?? null, schedule.id],
  );
  const next = rows[0]?.firing_count;
  if (next === undefined) {
    if (!expect) {
      // A miss here is a concurrent change — an operator pause, a delete, or a
      // sibling advance that exhausted the count — none of which makes this
      // occurrence fireable, and none of which may fail the caller: its
      // transaction also carries the completion marker and every sibling
      // schedule's occurrence. The one state that cannot resolve itself is a
      // row a stale writer left exhausted but still active; retire it so it
      // stops being selected.
      await tx.unsafe(
        `UPDATE "${schedule.tenant_schema}".agent_schedules
            SET status = 'expired', next_fire_at = NULL, updated_at = NOW()
          WHERE id = $1::uuid AND status = 'active'
            AND max_firings IS NOT NULL AND firing_count >= max_firings`,
        [schedule.id],
      );
    }
    return null;
  }
  return next;
}
