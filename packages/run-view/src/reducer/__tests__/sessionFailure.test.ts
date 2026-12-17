/**
 * A failed conversation folds what its card needs: the facts that name the
 * reason, whether a retry is offered, and the conversation that continues it.
 */
import { describe, expect, it } from 'vitest';
import { runViewReducer } from '../../reducer.js';
import { INITIAL_STATE, type RunViewState } from '../state.js';
import type { SessionEvent } from '../../types.js';

const SESSION = 'd91b04ca-0000-4000-8000-000000000001';
const SUCCESSOR = 'e02c15db-0000-4000-8000-000000000002';

function event(seq: number, eventType: string, metadata: Record<string, unknown>): SessionEvent {
  return {
    eventId: `e-${String(seq)}`,
    eventType,
    sessionId: SESSION,
    timestamp: new Date(1_765_200_000_000 + seq * 1000).toISOString(),
    sequenceNumber: seq,
    eventVersion: 1,
    data: {},
    metadata,
  } as unknown as SessionEvent;
}

function fold(...events: SessionEvent[]): RunViewState {
  return events.reduce(
    (state, e) => runViewReducer(state, { type: 'SSE_EVENT', event: e }),
    INITIAL_STATE,
  );
}

describe('a failed conversation in the fold', () => {
  it('keeps the loop guard facts and its refusal of retry', () => {
    const state = fold(
      event(1, 'SessionStarted', {}),
      event(2, 'SessionFailed', {
        errorCode: 'AGENT_LOOP_DETECTED',
        errorMessage: 'The assistant attempted the same action 5 times in a row without progress.',
        retryable: false,
        failureDetails: { rule: 'identical_call', count: 5 },
      }),
    );

    expect(state.status).toBe('FAILED');
    expect(state.errorDetail).toMatchObject({
      errorCode: 'AGENT_LOOP_DETECTED',
      retryable: false,
      failureDetails: { rule: 'identical_call', count: 5 },
    });
  });

  it('records the conversation that continues it', () => {
    const state = fold(
      event(1, 'SessionFailed', { errorCode: 'AGENT_LOOP_DETECTED' }),
      event(2, 'SessionContinued', { successorSessionId: SUCCESSOR }),
    );

    expect(state.status).toBe('FAILED');
    expect(state.successorSessionId).toBe(SUCCESSOR);
  });

  it('records no successor for a conversation nobody continued', () => {
    expect(fold(event(1, 'SessionFailed', {})).successorSessionId).toBeNull();
  });
});
