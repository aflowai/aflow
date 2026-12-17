import { describe, expect, it } from 'vitest';
import { describeConversationFailure, endReasonSentence } from './conversationFailure.js';

describe('describeConversationFailure', () => {
  it('names the identical-call loop in plain words and offers retry, which restarts its window', () => {
    expect(
      describeConversationFailure({
        errorCode: 'AGENT_LOOP_DETECTED',
        details: { rule: 'identical_call', count: 5 },
        message: 'The assistant attempted the same action 5 times in a row without progress.',
      }),
    ).toEqual({ reason: 'it repeated the same action five times', retryable: true });
  });

  it('names the same-target read loop apart from the identical-call one', () => {
    expect(
      describeConversationFailure({
        errorCode: 'AGENT_LOOP_DETECTED',
        details: { rule: 'same_target', count: 12 },
      }).reason,
    ).toBe('it read the same stored item twelve times without moving on');
  });

  it('withholds retry from a repeating guard even when its record says nothing', () => {
    expect(describeConversationFailure({ errorCode: 'TOOL_FAILURE_LIMIT' })).toEqual({
      reason: 'a tool it called kept failing',
      retryable: false,
    });
  });

  it('keeps every sentence of the message, so its guidance shows', () => {
    expect(
      describeConversationFailure({
        errorCode: 'STEP_FAILED',
        message: 'The provider timed out. Try again later.',
      }),
    ).toEqual({ reason: 'the provider timed out. Try again later', retryable: true });
  });

  it('keeps the case of a message that opens with an acronym or a mixed-case name', () => {
    for (const message of [
      'API key rejected by the provider.',
      'OpenAI returned a rate limit.',
      'S3 bucket is not reachable.',
      'I could not reach the mail server.',
    ]) {
      expect(describeConversationFailure({ errorCode: 'STEP_FAILED', message }).reason).toBe(
        message.replace(/\.$/, ''),
      );
    }
    expect(
      describeConversationFailure({ errorCode: 'STEP_FAILED', message: 'A tool call failed.' })
        .reason,
    ).toBe('a tool call failed');
  });

  it('shows up to 300 characters of the message and marks the cut', () => {
    const { reason } = describeConversationFailure({
      errorCode: 'STEP_FAILED',
      message: `Connect the mail integration. ${'x'.repeat(400)}`,
    });
    expect(reason.startsWith('connect the mail integration. ')).toBe(true);
    expect(reason.length).toBeLessThanOrEqual(300);
    expect(reason.endsWith('…')).toBe(true);
    expect(endReasonSentence(reason)).toBe(reason);
    expect(endReasonSentence('the provider timed out')).toBe('the provider timed out.');
  });

  it('keeps retry for a failure a retry can clear, such as a failed retry-state write', () => {
    expect(
      describeConversationFailure({ errorCode: 'OUTPUT_CONTRACT_RETRY_PERSIST_FAILED' }).retryable,
    ).toBe(true);
  });

  it('falls back to a plain reason when the failure carried no message', () => {
    expect(describeConversationFailure({}).reason).toBe('something went wrong');
  });
});
