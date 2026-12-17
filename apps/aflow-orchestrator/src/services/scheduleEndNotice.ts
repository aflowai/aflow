/**
 * Tells the conversation that armed a schedule, before the schedule ends, that
 * a firing ceiling or an expiresAt is near. The notice goes into that
 * conversation's room, as a wait's outcome does, and a conversation resting
 * at its prompt is woken to read it. The evaluator decides when; this decides
 * only how the words reach the conversation.
 */
import { getSessionStateSafe, markSessionDeclaredWait } from '@aflow/redis';
import { CONVERSATION_ENDED_STATUSES, rehydratePausedRunIfAbsent } from '@aflow/cybernetic-runtime';
import {
  describeScheduleEnding,
  SCHEDULE_NOTICE_ACTOR_ID,
  type SessionStatus,
  type TenantId,
} from '@aflow/schemas';
import { queueMessageForNextTurn } from './SessionOrchestrator/helpers/queuedMessage.js';
import { wakeSessionForRunWakeups } from './cybernetic/harness/sessionWakeup.js';
import type { HarnessDeps } from './cybernetic/harness/types.js';
import type {
  ScheduleEndingDelivery,
  ScheduleEndingNotice,
  ScheduleEndingNotifier,
} from './scheduleEnding.js';

/**
 * A conversation in one of these can no longer act on what it is told. A
 * cancelling conversation is ending, so it is told nothing either.
 */
const ENDED_STATUSES: ReadonlySet<string> = new Set<SessionStatus>([
  ...CONVERSATION_ENDED_STATUSES,
  'CANCELLING',
]);

/**
 * Post one schedule's end notice into its owner's room and wake the room.
 * The post is keyed by the schedule and the end, so a repeat posts nothing
 * twice. A conversation resting past the hot-state TTL is cold, not gone: it
 * is rehydrated from its resting snapshot and told. `session_gone` is a
 * conversation that has ended, or has no state left to restore. `retry` is a
 * notice posted to a conversation that could not be woken for it.
 */
export async function deliverScheduleEndNotice(
  deps: HarnessDeps,
  notice: ScheduleEndingNotice,
): Promise<ScheduleEndingDelivery> {
  const tenantId = notice.tenantId as TenantId;
  const { sessionId } = notice;
  const deliveryKey = `schedule-end:${notice.scheduleId}:${notice.ending.key}`;

  const hot = await getSessionStateSafe(deps.redis, tenantId, sessionId);
  if (hot.ok && ENDED_STATUSES.has(hot.state.status)) return 'session_gone';

  const body = describeScheduleEnding(
    {
      id: notice.scheduleId,
      name: notice.scheduleName,
      kind: notice.kind,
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

  // The mark makes the notice one a resting turn reads the room for, so a
  // turn in flight that missed it is woken at its settle, and an event-wake
  // timer armed below finds it unread.
  await markSessionDeclaredWait(deps.redis, tenantId, sessionId);
  const current = await getSessionStateSafe(deps.redis, tenantId, sessionId);
  // The state went cold between the post and the wake: nothing here can wake
  // it, so the claim is given back and the next firing tries again.
  if (!current.ok) return 'retry';
  // `rate_limited` and `retrying` have armed an event-wake timer. `deferred`
  // is a conversation not resting at its prompt, which reads the notice at
  // its next turn boundary or is woken for it at its settle.
  await wakeSessionForRunWakeups(deps, tenantId, sessionId, {
    knownState: current.state,
    armWakeOnStoreError: true,
  });
  return 'delivered';
}

export function createScheduleEndNotifier(deps: HarnessDeps): ScheduleEndingNotifier {
  return (notice) => deliverScheduleEndNotice(deps, notice);
}
