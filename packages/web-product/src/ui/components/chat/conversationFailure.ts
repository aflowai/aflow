import { describeConversationFailure, endReasonSentence } from '@aflow/schemas';
import type { RunViewState } from '@aflow/run-view';
import type { Message } from '../../lib/types.js';

/** What a failed conversation's card says and offers. */
export interface ConversationFailure {
  sessionId: string;
  /** Completes "Stopped: …". */
  reason: string;
  /** The step that failed, as the chat names it beside the reason. */
  stepName: string | null;
  retryable: boolean;
  /** The conversation that continues this one, when an operator has started one. */
  successorSessionId: string | null;
}

export function conversationFailureOf(
  sessionId: string,
  state: Pick<RunViewState, 'errorMessage' | 'errorDetail' | 'userError' | 'successorSessionId'>,
): ConversationFailure {
  const { reason, retryable } = describeConversationFailure({
    errorCode: state.errorDetail?.errorCode,
    details: state.errorDetail?.failureDetails,
    message: state.userError?.message ?? state.errorMessage,
  });
  return {
    sessionId,
    reason,
    stepName: state.errorDetail?.stepName || null,
    retryable,
    successorSessionId: state.successorSessionId,
  };
}

/** Characters of each earlier line the hand-off quotes. */
const HANDOFF_EXCERPT_MAX = 1200;

function excerpt(text: string): string {
  const trimmed = text.trim();
  const cut =
    trimmed.length > HANDOFF_EXCERPT_MAX ? `${trimmed.slice(0, HANDOFF_EXCERPT_MAX)}…` : trimmed;
  return cut
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

function lastMessage(
  messages: readonly Message[],
  role: Message['role'],
  answerOnly: boolean,
): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== role || m.content.trim().length === 0) continue;
    if (answerOnly && (m.isInterim === true || m.semanticType === 'streaming_thinking')) continue;
    return m;
  }
  return undefined;
}

/**
 * The first message of a fresh conversation that picks up a failed one.
 *
 * It goes into the composer, not straight to the agent. The operator reads it,
 * edits it and sends it, so nothing restarts the work on its own.
 */
export function buildFailureHandoff(
  failure: Pick<ConversationFailure, 'sessionId' | 'reason'>,
  messages: readonly Message[],
): string {
  const lines = [
    `Pick up the work of conversation ${failure.sessionId}. It stopped: ${endReasonSentence(failure.reason)}`,
  ];
  const request = lastMessage(messages, 'user', false);
  if (request) lines.push('', 'My last request there:', excerpt(request.content));
  const reply = lastMessage(messages, 'assistant', true);
  if (reply) lines.push('', 'Your last reply there:', excerpt(reply.content));
  lines.push('', 'Do not repeat the action that stopped it.');
  return lines.join('\n');
}
