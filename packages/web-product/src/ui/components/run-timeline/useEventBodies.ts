'use client';

import { useMemo } from 'react';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import type { SessionEvent } from '../../lib/types.js';
import { buildTimelineEntries } from './buildTimelineEntries';
import type { StepGroup } from './types';

/** The server's cap on the events one bodies request may name. */
const MAX_EVENT_BODIES = 50;

/**
 * The events with the payload bodies the events list left out, once `wanted`.
 *
 * Until then, and while the request is out, the events come back as given. An
 * event that arrived whole, from the live tail, is not asked for.
 */
export function useEventBodies(events: SessionEvent[], wanted: boolean): SessionEvent[] {
  const slim = events.filter((e) => e.bodiesOmitted === true).slice(0, MAX_EVENT_BODIES);
  const sessionId = slim[0]?.sessionId ?? '';
  const ids = slim.map((e) => e.eventId).join(',');

  const query = useApiQuery<{ events: SessionEvent[] }>({
    key: ['session', sessionId, 'events', 'bodies', ids],
    path: `/sessions/${sessionId}/events/bodies?eventIds=${ids}`,
    enabled: wanted && ids.length > 0,
    // An event never changes once written.
    staleTime: Infinity,
  });

  return useMemo(() => {
    const whole = query.data?.events;
    if (!whole || whole.length === 0) return events;
    const byId = new Map(whole.map((e) => [e.eventId, e]));
    return events.map((e) => byId.get(e.eventId) ?? e);
  }, [events, query.data]);
}

/**
 * The step with what its whole events say: its input, output and error refs,
 * its variable changes and the events themselves. Folded by the same rules
 * that built it, so a body cannot be read one way here and another there.
 */
export function groupWithBodies(group: StepGroup, events: SessionEvent[]): StepGroup {
  if (events === group.events) return group;
  const rebuilt = buildTimelineEntries(events).find((entry) => entry.kind === 'step');
  if (rebuilt?.kind !== 'step') return group;
  const whole = rebuilt.group;
  return {
    ...group,
    events,
    inputRef: whole.inputRef ?? group.inputRef,
    outputRef: whole.outputRef ?? group.outputRef,
    errorRef: whole.errorRef ?? group.errorRef,
    ...(whole.variableChanges ? { variableChanges: whole.variableChanges } : {}),
  };
}
