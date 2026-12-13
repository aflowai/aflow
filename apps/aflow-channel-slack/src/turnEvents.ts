/**
 * What the watch reads of a session's events (Plan 327 D4): the newest pause or
 * end of a turn, whether a pause asks the operator or waits on a child run,
 * and whether the session resumed after it. Pure functions over one page.
 */
import type { ConversationEvent } from './aflowApi.js';
import type { ThreadRecord } from './store.js';

export const ENDED_NOTES: Readonly<Record<string, string>> = {
  SessionCompleted:
    'The conversation has ended. Open it at Aflow to read it, or send a new direct message to start another.',
  SessionFailed:
    'The conversation failed. Open it at Aflow to see why, or send a new direct message to start another.',
  SessionCancelled:
    'The conversation was cancelled at Aflow. Send a new direct message to start another.',
};

const PAUSE_OR_END = new Set(['SessionPaused', ...Object.keys(ENDED_NOTES)]);

/** The newest pause or end in a page of events. */
export function lastTurnEvent(events: readonly ConversationEvent[]): ConversationEvent | undefined {
  let last: ConversationEvent | undefined;
  for (const event of events) {
    if (!PAUSE_OR_END.has(event.eventType)) continue;
    if (last === undefined || Date.parse(event.timestamp) >= Date.parse(last.timestamp)) {
      last = event;
    }
  }
  return last;
}

export function asksTheOperator(event: ConversationEvent): boolean {
  return event.agentResponse !== undefined || event.asksForReply;
}

/**
 * A pause on a child run the Helmsman started: a workflow run it waits on, or
 * a delegated session still running. The turn goes on, and nothing waits on
 * the operator.
 */
export function waitsOnChildRun(event: ConversationEvent): boolean {
  if (asksTheOperator(event)) return false;
  if (event.pauseType === 'external_dependency') return event.blockedOn === 'workflow_run';
  return event.pauseType === 'subflow_waiting' && event.subflowWaiting;
}

/** True when the session resumed after `pause`, so the turn runs again. */
export function resumedSince(
  events: readonly ConversationEvent[],
  pause: ConversationEvent,
): boolean {
  const pausedAt = timeOf(pause.timestamp);
  return events.some(
    (event) => event.eventType === 'SessionResumed' && timeOf(event.timestamp) > pausedAt,
  );
}

/** The pause the thread resumed, when the events hold it. */
export function resumedPause(
  thread: ThreadRecord,
  events: readonly ConversationEvent[],
): ConversationEvent | undefined {
  if (thread.resumedStepExecutionId === null) return undefined;
  return events.find(
    (event) =>
      event.eventType === 'SessionPaused' &&
      event.stepExecutionId === thread.resumedStepExecutionId,
  );
}

/** True when the events reach back to what the thread has read, so no note between is missed. */
export function reachesRead(thread: ThreadRecord, events: readonly ConversationEvent[]): boolean {
  const read = timeOf(thread.notesAfter);
  return (
    resumedPause(thread, events) !== undefined ||
    events.some((event) => timeOf(event.timestamp) <= read)
  );
}

/** The time of the newest of `events`, or minus infinity when none has one. */
export function newestTime(events: readonly ConversationEvent[]): number {
  return events.reduce(
    (newest, event) => Math.max(newest, timeOf(event.timestamp)),
    Number.NEGATIVE_INFINITY,
  );
}

/** Milliseconds since the epoch, or minus infinity when there is no time to read. */
export function timeOf(timestamp: string | null | undefined): number {
  const ms = timestamp == null ? Number.NaN : Date.parse(timestamp);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}
