/**
 * Whether a schedule that just fired, or skipped an occurrence, ends soon for
 * a reason other than its owner cancelling it, and the claim that tells its
 * owner conversation once.
 */
import type postgres from 'postgres';
import { scheduleEndingSoon, type ScheduleEnding, type ScheduleKind } from '@aflow/schemas';
import { getOrchestratorLogger, logOrchestratorError } from '../lib/orchestratorLogger.js';
import type { DueScheduleRow } from './ScheduleEvaluator.js';

/** A schedule that ends soon for a reason other than its owner cancelling it. */
export interface ScheduleEndingNotice {
  tenantId: string;
  spaceId: string;
  scheduleId: string;
  scheduleName: string;
  kind: ScheduleKind;
  /** The conversation that armed the schedule. */
  sessionId: string;
  maxFirings: number | null;
  expiresAt: string | null;
  ending: ScheduleEnding;
}

/**
 * `delivered`: the notice is in the room and the conversation is woken for
 * it, now or at its next boundary. `session_gone`: the owner conversation has
 * ended, and nothing was posted. `retry`: the conversation could not be woken
 * for it, so the claim is given back and the next firing tries again.
 */
export type ScheduleEndingDelivery = 'delivered' | 'session_gone' | 'retry';

export type ScheduleEndingNotifier = (
  notice: ScheduleEndingNotice,
) => Promise<ScheduleEndingDelivery>;

/**
 * Tell the conversation that armed a schedule, before the schedule ends,
 * that a firing ceiling or an expiresAt is near. Claiming the end's key on
 * the row is what sends the notice once per end. A delivery that fails, or
 * that could not wake the conversation, gives the claim back, so the next
 * firing sends it. Never throws: a notice that
 * cannot go out must not fail the firing that has already committed.
 */
export async function noticeEndingSoon(
  sqlClient: postgres.Sql,
  notify: ScheduleEndingNotifier,
  schedule: DueScheduleRow,
  firedCount: number,
): Promise<void> {
  const sessionId = schedule.created_by_session_id ?? null;
  if (sessionId === null) return;
  const expiresAt =
    schedule.expires_at !== null ? new Date(schedule.expires_at).toISOString() : null;
  const kind = schedule.kind as ScheduleKind;
  const ending = scheduleEndingSoon({
    kind,
    status: 'active',
    maxFirings: schedule.max_firings,
    firingCount: firedCount,
    expiresAt,
    cron: schedule.cron_expression,
    timezone: schedule.timezone,
  });
  if (ending === null || ending.key === (schedule.end_notice_key ?? null)) return;

  const table = `"${schedule.tenant_schema}".agent_schedules`;
  const giveBack = () =>
    sqlClient
      .unsafe(
        `UPDATE ${table}
            SET end_notice_key = $1
          WHERE id = $2::uuid AND end_notice_key = $3`,
        [schedule.end_notice_key ?? null, schedule.id, ending.key],
      )
      .catch(() => undefined);
  let claimed = false;
  try {
    const rows = await sqlClient.unsafe<Array<{ id: string }>>(
      `UPDATE ${table}
          SET end_notice_key = $1
        WHERE id = $2::uuid
          AND status = 'active'
          AND end_notice_key IS DISTINCT FROM $1
      RETURNING id`,
      [ending.key, schedule.id],
    );
    claimed = rows.length > 0;
    if (!claimed) return;
    const delivery = await notify({
      tenantId: schedule.tenant_id,
      spaceId: schedule.space_id,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      kind,
      sessionId,
      maxFirings: schedule.max_firings,
      expiresAt,
      ending,
    });
    if (delivery === 'retry') {
      claimed = false;
      await giveBack();
      getOrchestratorLogger().info(
        '[ScheduleEvaluator] the conversation that armed this schedule could not be woken for its end notice; the next firing tries again',
        { scheduleId: schedule.id, tenantId: schedule.tenant_id, sessionId, key: ending.key },
      );
      return;
    }
    if (delivery === 'session_gone') {
      getOrchestratorLogger().info(
        '[ScheduleEvaluator] the conversation that armed this schedule has ended; its end notice was not posted',
        { scheduleId: schedule.id, tenantId: schedule.tenant_id, sessionId, key: ending.key },
      );
    }
  } catch (err) {
    logOrchestratorError('[ScheduleEvaluator] schedule end notice failed', err, {
      scheduleId: schedule.id,
      tenantId: schedule.tenant_id,
    });
    if (claimed) await giveBack();
  }
}
