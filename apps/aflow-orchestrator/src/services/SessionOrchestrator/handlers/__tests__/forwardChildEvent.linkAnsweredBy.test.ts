/**
 * The events a linked session forwards to the asking session name the agent
 * that answers and its space, from the party stamped on the linked session.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent, SessionHotState } from '@aflow/redis';

const store = vi.hoisted(() => ({
  sessions: new Map<string, Partial<SessionHotState>>(),
  appended: [] as Array<{ sessionId: string; event: SessionEvent }>,
}));

vi.mock('@aflow/redis', async () => {
  const actual = await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis');
  return {
    ...actual,
    getSessionState: (_redis: unknown, _tenantId: string, sessionId: string) =>
      Promise.resolve(store.sessions.get(sessionId) ?? null),
    getStepState: () => Promise.resolve(null),
    appendSessionEvent: (
      _redis: unknown,
      _tenantId: string,
      sessionId: string,
      event: SessionEvent,
    ) => {
      store.appended.push({ sessionId, event });
      return Promise.resolve('1-0');
    },
  };
});

const { forwardEventToParent } = await import('../forwardChildEvent.js');

const ASKING = 'asking-session';
const LINKED = 'linked-session';
const FULL_CIRCLE = { spaceId: 'fc-space', spaceName: 'Full Circle', agentName: 'Helmsman' };

function answerEvent(sessionId: string): SessionEvent {
  return {
    eventId: 'e1',
    eventType: 'StepSucceeded',
    timestamp: 1,
    sessionId,
    stepId: 'agent',
    stepExecutionId: 'x1',
    metadata: { agentMessage: 'The rehearsal gate is in Plan 346.' },
  } as SessionEvent;
}

beforeEach(() => {
  store.sessions.clear();
  store.appended.length = 0;
  store.sessions.set(ASKING, { sessionId: ASKING, waitingForChildSessionIds: [LINKED] });
});

describe('forwardEventToParent — a linked session', () => {
  it('carries the answering agent and its space as linkAnsweredBy', async () => {
    store.sessions.set(LINKED, {
      sessionId: LINKED,
      parentSessionId: ASKING,
      target: { kind: 'platform-role', systemRole: 'helmsman' },
      linkAnsweredByJson: JSON.stringify(FULL_CIRCLE),
    } as Partial<SessionHotState>);

    await forwardEventToParent({} as never, 't1', LINKED, answerEvent(LINKED));

    expect(store.appended).toHaveLength(1);
    expect(store.appended[0]!.sessionId).toBe(ASKING);
    expect(store.appended[0]!.event.metadata?.['linkAnsweredBy']).toEqual(FULL_CIRCLE);
  });

  it('carries no linkAnsweredBy for a session no link started', async () => {
    store.sessions.set(LINKED, {
      sessionId: LINKED,
      parentSessionId: ASKING,
      target: { kind: 'platform-role', systemRole: 'helmsman' },
    } as Partial<SessionHotState>);

    await forwardEventToParent({} as never, 't1', LINKED, answerEvent(LINKED));

    expect(store.appended[0]!.event.metadata?.['linkAnsweredBy']).toBeUndefined();
  });
});
