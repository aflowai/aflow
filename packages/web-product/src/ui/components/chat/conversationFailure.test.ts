import { describe, expect, it } from 'vitest';
import { initialRunViewState } from '@aflow/run-view';
import type { Message } from '../../lib/types.js';
import { buildFailureHandoff, conversationFailureOf } from './conversationFailure.js';

const SESSION = 'd91b04ca-0000-4000-8000-000000000001';

describe('conversationFailureOf', () => {
  it('reads the loop guard failure as a plain reason and offers retry', () => {
    const failure = conversationFailureOf(SESSION, {
      ...initialRunViewState,
      errorMessage: 'The assistant attempted the same action 5 times in a row without progress.',
      errorDetail: {
        errorCode: 'AGENT_LOOP_DETECTED',
        retryable: false,
        failureDetails: { rule: 'identical_call', count: 5 },
      },
    });
    expect(failure).toEqual({
      sessionId: SESSION,
      reason: 'it repeated the same action five times',
      stepName: null,
      retryable: true,
      successorSessionId: null,
    });
  });

  it('keeps retry for a failure stored as not retryable that a retry can clear', () => {
    const failure = conversationFailureOf(SESSION, {
      ...initialRunViewState,
      errorMessage:
        'This run failed due to an internal platform error. The failure has been logged.',
      errorDetail: {
        stepName: 'Draft reply',
        errorCode: 'OUTPUT_CONTRACT_RETRY_PERSIST_FAILED',
        retryable: false,
      },
    });
    expect(failure.retryable).toBe(true);
    expect(failure.stepName).toBe('Draft reply');
  });

  it('carries the successor the stream recorded', () => {
    const failure = conversationFailureOf(SESSION, {
      ...initialRunViewState,
      successorSessionId: 'e02c15db-0000-4000-8000-000000000002',
    });
    expect(failure.successorSessionId).toBe('e02c15db-0000-4000-8000-000000000002');
  });
});

describe('buildFailureHandoff', () => {
  const messages: Message[] = [
    { id: 'u1', role: 'user', content: 'Rebalance the book.', timestamp: '2026-12-08T14:00:00Z' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Writing the order.',
      timestamp: '2026-12-08T14:01:00Z',
    },
    {
      id: 'a2',
      role: 'assistant',
      content: 'Still trying.',
      isInterim: true,
      timestamp: '2026-12-08T14:02:00Z',
    },
  ];

  it('names the conversation, the reason and the last exchange for the operator to edit', () => {
    const text = buildFailureHandoff(
      { sessionId: SESSION, reason: 'it repeated the same action five times' },
      messages,
    );
    expect(text).toContain(
      `Pick up the work of conversation ${SESSION}. It stopped: it repeated the same action five times.`,
    );
    expect(text).toContain('My last request there:\n> Rebalance the book.');
    expect(text).toContain('Your last reply there:\n> Writing the order.');
    expect(text).not.toContain('Still trying.');
  });

  it('ends a cut-off reason without a second period', () => {
    const text = buildFailureHandoff({ sessionId: SESSION, reason: 'the provider said…' }, []);
    expect(text).toContain('It stopped: the provider said…\n');
  });

  it('says only what it knows when the conversation holds no messages', () => {
    const text = buildFailureHandoff({ sessionId: SESSION, reason: 'something went wrong' }, []);
    expect(text).not.toContain('My last request');
    expect(text).not.toContain('Your last reply');
  });
});
