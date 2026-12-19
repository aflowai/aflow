/**
 * A linked exchange in the transcript. The asking session shows what the
 * linked session said with the answering agent and its space, and the linked
 * session shows its question with the asking agent and its space. Both come
 * from the party the engine stamped on the event, never from a display string.
 */
import { describe, expect, it } from 'vitest';
import { applySseEvent } from '../applySseEvent.js';
import { INITIAL_STATE } from '../state.js';
import type { SessionEvent } from '../../types.js';

const FULL_CIRCLE = { spaceId: 'fc-space', spaceName: 'Full Circle', agentName: 'Helmsman' };
const TRADING_JOE = { spaceId: 'tj-space', spaceName: 'Trading Joe', agentName: 'Helmsman' };

function event(eventType: string, metadata: Record<string, unknown>, seq = 1): SessionEvent {
  return {
    eventId: `evt-${String(seq)}`,
    eventType,
    sessionId: 'session-1',
    timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    sequenceNumber: seq,
    eventVersion: 1,
    data: {},
    metadata,
  } as unknown as SessionEvent;
}

function fold(events: SessionEvent[]) {
  return events.reduce((state, e) => applySseEvent(state, e), INITIAL_STATE);
}

describe('the asking session — what the linked agent said', () => {
  it('names the answering agent and carries its space as the message party', () => {
    const state = fold([
      event('SubflowEventForwarded', {
        sourceEventType: 'StepSucceeded',
        sourceRunId: 'linked-1',
        sourceAgentId: 'platform-role:helmsman',
        agentMessage: 'The rehearsal gate is in Plan 346.',
        linkAnsweredBy: FULL_CIRCLE,
      }),
    ]);

    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({
      role: 'assistant',
      senderName: 'Helmsman',
      subflowLabel: 'Helmsman',
      linkParty: FULL_CIRCLE,
    });
    // A linked agent never clusters with a local agent of the same role.
    expect(state.messages[0]!.subflowSource).toBe('platform-role:helmsman@fc-space');
  });

  it('names the answer block of its own agent.link.ask step with the answering party', () => {
    const state = fold([
      event('StepSucceeded', {
        stepName: '↪ Helmsman · Full Circle',
        operationId: 'agent.link.ask',
        displayOutput: true,
        resolvedOutput: { kind: 'inline', value: 'Plan 346 holds the rehearsal gate.' },
        linkAnsweredBy: FULL_CIRCLE,
      }),
    ]);

    const answer = state.messages.find((m) => m.content.includes('Plan 346'));
    expect(answer).toMatchObject({
      linkParty: FULL_CIRCLE,
      senderName: '↪ Helmsman · Full Circle',
    });
    expect(JSON.stringify(state.messages)).not.toContain('agent:');
  });

  it('carries no party on the answer block of a step that no link answered', () => {
    const state = fold([
      event('StepSucceeded', {
        stepName: 'Search',
        operationId: 'memory.store.get',
        displayOutput: true,
        resolvedOutput: { kind: 'inline', value: 'Found it.' },
      }),
    ]);

    expect(state.messages[0]?.linkParty).toBeUndefined();
  });

  it('carries no party for a delegate in the same space', () => {
    const state = fold([
      event('SubflowEventForwarded', {
        sourceEventType: 'StepSucceeded',
        sourceRunId: 'child-1',
        sourceAgentId: 'platform-role:helmsman',
        agentMessage: 'Done.',
      }),
    ]);

    expect(state.messages[0]!.linkParty).toBeUndefined();
    expect(state.messages[0]!.subflowSource).toBe('platform-role:helmsman');
  });
});

describe('the linked session — the question it received', () => {
  it('attributes the first question to the asking agent and its space', () => {
    const state = fold([
      event('SessionStarted', {
        userMessage: 'Which plan covers the Store rehearsal gate?',
        messageSeq: 1,
        linkAskedBy: TRADING_JOE,
      }),
    ]);

    expect(state.messages[0]).toMatchObject({ role: 'user', linkParty: TRADING_JOE });
  });

  it('attributes a follow-up to the asking agent as well', () => {
    const state = fold([
      event('SessionResumed', { userMessage: 'And the smoke gate?', linkAskedBy: TRADING_JOE }, 2),
    ]);

    expect(state.messages[0]).toMatchObject({ role: 'user', linkParty: TRADING_JOE });
  });

  it('carries no party on a question a person typed', () => {
    const state = fold([event('SessionStarted', { userMessage: 'hello', messageSeq: 1 })]);

    expect(state.messages[0]!.linkParty).toBeUndefined();
  });
});
