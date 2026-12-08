import { describe, expect, it } from 'vitest';
import { describeConversationFailure } from './conversationFailure.js';

describe('describeConversationFailure', () => {
  it('names the identical-call loop in plain words and never offers retry', () => {
    expect(
      describeConversationFailure({
        errorCode: 'AGENT_LOOP_DETECTED',
        retryable: false,
        details: { rule: 'identical_call', count: 5 },
        message: 'The assistant attempted the same action 5 times in a row without progress.',
      }),
    ).toEqual({ reason: 'it repeated the same action five times', retryable: false });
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

  it('keeps retry for a failure that does not call itself unrepeatable', () => {
    expect(
      describeConversationFailure({
        errorCode: 'STEP_FAILED',
        message: 'The provider timed out. Try again later.',
      }),
    ).toEqual({ reason: 'the provider timed out', retryable: true });
  });

  it('withholds retry where the failure says retrying cannot succeed', () => {
    expect(describeConversationFailure({ errorCode: 'X_FAILED', retryable: false }).retryable).toBe(
      false,
    );
  });

  it('falls back to a plain reason when the failure carried no message', () => {
    expect(describeConversationFailure({}).reason).toBe('something went wrong');
  });
});
