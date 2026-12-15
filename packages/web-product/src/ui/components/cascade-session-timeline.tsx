'use client';

import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Column, Text } from '@aflow/design-system';
import type { ActiveSurfaceRunLifecycle, SessionTimelineTotals } from '@aflow/schemas';
import { useSessionEvents } from '../hooks/use-session-events.js';
import { useApiBackwardQuery, useApiQuery } from '../hooks/useApiQuery.js';
import { RunTimeline } from './run-timeline.js';
import type { RunSummary } from './run-timeline/RunSummaryBar.js';
import { TruncatedHistoryEdge } from './truncated-history-edge.js';
import type { SessionEvent } from '../lib/types.js';

const TERMINAL_LIFECYCLES: ReadonlySet<ActiveSurfaceRunLifecycle> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

/**
 * One page of history. The list carries no payload bodies, and "show earlier"
 * walks back a page at a time, so a long conversation never loads at once.
 */
const HISTORY_PAGE_SIZE = 200;

const STEP_END_EVENTS: ReadonlySet<string> = new Set([
  'StepSucceeded',
  'StepFailed',
  'StepPaused',
  'SessionPaused',
]);

/** A step of this session, or of a child it forwards, has ended. */
function endsStep(event: SessionEvent): boolean {
  if (event.eventType !== 'SubflowEventForwarded') return STEP_END_EVENTS.has(event.eventType);
  const source = event.data['sourceEventType'] ?? event.metadata?.['sourceEventType'];
  return typeof source === 'string' && STEP_END_EVENTS.has(source);
}

const NO_LIVE_EVENTS: SessionEvent[] = [];

function totalsKey(sessionId: string) {
  return ['session', sessionId, 'events', 'totals'] as const;
}

/**
 * The header's totals for the whole conversation, from the server. A live
 * session reads them again each time one of its steps ends, the event that
 * changes them.
 */
function useTimelineTotals(sessionId: string, liveEvents: SessionEvent[]): RunSummary | undefined {
  const queryClient = useQueryClient();
  const query = useApiQuery<SessionTimelineTotals>({
    key: totalsKey(sessionId),
    path: `/sessions/${sessionId}/events/totals`,
  });
  let lastStepEnd: string | undefined;
  for (let i = liveEvents.length - 1; i >= 0 && lastStepEnd === undefined; i -= 1) {
    const event = liveEvents[i];
    if (event && endsStep(event)) lastStepEnd = event.eventId;
  }
  useEffect(() => {
    if (lastStepEnd === undefined) return;
    void queryClient.invalidateQueries({ queryKey: totalsKey(sessionId) });
  }, [queryClient, sessionId, lastStepEnd]);

  const totals = query.data;
  return useMemo(
    () => (totals ? { ...totals, models: new Set(totals.models) } : undefined),
    [totals],
  );
}

interface Props {
  sessionId: string;
  /**
   * Optional lifecycle hint. When the session is in a terminal lifecycle, the
   * timeline fetches historical events via REST polling. When omitted (e.g.
   * the root session in the chat inspector), the live broker is used.
   */
  lifecycle?: ActiveSurfaceRunLifecycle | undefined;
}

export function CascadeSessionTimeline({
  sessionId,
  lifecycle,
  passive = false,
}: Props & { passive?: boolean }) {
  const isTerminal = lifecycle !== undefined && TERMINAL_LIFECYCLES.has(lifecycle);
  return isTerminal ? (
    <HistoricalTimeline sessionId={sessionId} />
  ) : (
    <LiveTimeline sessionId={sessionId} passive={passive} />
  );
}

function LiveTimeline({ sessionId, passive }: { sessionId: string; passive: boolean }) {
  // Passive when a positioned consumer (chat
  // `useRunReducer`) already drives the broker with the snapshot cursor.
  // Standalone use leaves `passive=false` so this timeline opens the
  // subscription itself.
  const { events: liveEvents, isConnected } = useSessionEvents(sessionId, { passive });

  // Seed historical events via polling when the live
  // broker only tails past the snapshot cursor, then layer the live tail
  // on top (deduped by eventId).
  const history = useApiBackwardQuery<SessionEvent>({
    key: ['session', sessionId, 'events', 'history'],
    path: (cursor) =>
      `/sessions/${sessionId}/events?limit=${String(HISTORY_PAGE_SIZE)}` +
      (cursor === undefined ? '' : `&before=${encodeURIComponent(cursor)}`),
  });
  // `null` while the first page is outstanding, so the merge below can tell
  // "history not loaded yet" from "session has no history".
  const historicalEvents = history.isPending ? null : history.items;
  const totals = useTimelineTotals(sessionId, liveEvents);

  const events = useMemo(() => {
    if (!historicalEvents) return liveEvents;
    if (liveEvents.length === 0) return historicalEvents;
    const seen = new Set<string>();
    const merged: SessionEvent[] = [];
    for (const e of historicalEvents) {
      if (seen.has(e.eventId)) continue;
      seen.add(e.eventId);
      merged.push(e);
    }
    for (const e of liveEvents) {
      if (seen.has(e.eventId)) continue;
      seen.add(e.eventId);
      merged.push(e);
    }
    return merged;
  }, [historicalEvents, liveEvents]);

  return (
    <Column gap="sm">
      {!isConnected && historicalEvents === null && (
        <Text size="xs" variant="muted">
          Connecting to session stream…
        </Text>
      )}
      <RunTimeline
        events={events}
        withTabs={false}
        foldTurnTools
        totals={totals}
        loading={history.isPending}
        historyEdge={
          /* A live session is truncated by the same page as a finished one. */
          history.hasOlder ? (
            <TruncatedHistoryEdge
              onLoadOlder={() => void history.fetchNextPage()}
              loading={history.isFetchingNextPage}
            />
          ) : undefined
        }
      />
    </Column>
  );
}

function HistoricalTimeline({ sessionId }: { sessionId: string }) {
  const query = useApiBackwardQuery<SessionEvent>({
    key: ['session', sessionId, 'events', 'history'],
    path: (cursor) =>
      `/sessions/${sessionId}/events?limit=${String(HISTORY_PAGE_SIZE)}` +
      (cursor === undefined ? '' : `&before=${encodeURIComponent(cursor)}`),
  });
  const totals = useTimelineTotals(sessionId, NO_LIVE_EVENTS);

  if (query.error) {
    return (
      <Text size="xs" variant="muted">
        Failed to load events: {query.error.message}
      </Text>
    );
  }
  if (query.isPending) {
    return (
      <Text size="xs" variant="muted">
        Loading events…
      </Text>
    );
  }

  return (
    <RunTimeline
      events={query.items}
      withTabs={false}
      foldTurnTools
      totals={totals}
      historyEdge={
        query.hasOlder ? (
          <TruncatedHistoryEdge
            onLoadOlder={() => void query.fetchNextPage()}
            loading={query.isFetchingNextPage}
          />
        ) : undefined
      }
    />
  );
}
