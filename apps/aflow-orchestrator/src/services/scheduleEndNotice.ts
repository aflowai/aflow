/**
 * Tells the conversation that armed a schedule, before the schedule ends, that
 * a firing ceiling or an expiresAt is near. The notice goes into that
 * conversation's room, as a wait's outcome does, and a conversation resting
 * at its prompt is woken to read it. The evaluator decides when; this decides
 * only how the words reach the conversation.
 */
import { getSessionStateSafe } from '@aflow/redis';
import { rehydratePausedRunIfAbsent } from '@aflow/cybernetic-runtime';
import { describeScheduleEnding, SCHEDULE_NOTICE_ACTOR_ID, type TenantId } from '@aflow/schemas';
import { queueMessageForNextTurn } from './SessionOrchestrator/helpers/queuedMessage.js';
import { wakeSessionForWait } from './cybernetic/harness/sessionWakeup.js';
import type { HarnessDeps } from './cybernetic/harness/types.js';
import type { ScheduleEndingNotice, ScheduleEndingNotifier } from './scheduleEnding.js';

/** A conversation in one of these can no longer act on what it is told. */
const ENDED_STATUSES: ReadonlySet<string> = new Set(['SUCCEEDED', 'CANCELLED', 'CANCELLING']);

/**
 * Post one schedule's end notice into its owner's room and wake the room.
 * The post is keyed by the schedule and the end, so a repeat posts nothing
 * twice. A conversation resting past the hot-state TTL is cold, not gone: it
 * is rehydrated from its resting snapshot and told. `session_gone` is a
 * conversation that has ended, or has no state left to restore.
 */
export async function deliverScheduleEndNotice(
  deps: HarnessDeps,
  notice: ScheduleEndingNotice,
): Promise<'delivered' | 'session_gone'> {
  const tenantId = notice.tenantId as TenantId;
  const { sessionId } = notice;
  const deliveryKey = `schedule-end:${notice.scheduleId}:${notice.ending.key}`;

  const hot = await getSessionStateSafe(deps.redis, tenantId, sessionId);
  if (hot.ok && ENDED_STATUSES.has(hot.state.status)) return 'session_gone';

  const body = describeScheduleEnding(
    {
      id: notice.scheduleId,
      name: notice.scheduleName,
      maxFirings: notice.maxFirings,
      expiresAt: notice.expiresAt,
    },
    notice.ending,
  );
  const post = () =>
    queueMessageForNextTurn(deps.db, deps.redis, {
      tenantId,
      sessionId,
      deliveryKey,
      actorUserId: SCHEDULE_NOTICE_ACTOR_ID,
      actorDisplayName: 'Schedule',
      body,
    });
  let posted = await post();
  if (posted === undefined) {
    const restored = await rehydratePausedRunIfAbsent(deps.redis, deps.db, tenantId, sessionId);
    if (!restored || ENDED_STATUSES.has(restored.status)) return 'session_gone';
    posted = await post();
    if (posted === undefined) return 'session_gone';
  }
  // Rate-limited or busy, the notice is already in the room and the
  // conversation's next turn reads it.
  await wakeSessionForWait(deps, tenantId, sessionId, deliveryKey);
  return 'delivered';
}

export function createScheduleEndNotifier(deps: HarnessDeps): ScheduleEndingNotifier {
  return (notice) => deliverScheduleEndNotice(deps, notice);
}
