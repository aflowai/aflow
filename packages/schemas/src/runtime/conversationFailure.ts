import { sanitizeTerminalErrorMessage } from './errorMessageDisplay.js';

/**
 * Why a failed conversation stopped, in the words its chat shows.
 *
 * The operator reads a failure to decide what to do next, so the chat names
 * the reason as a plain clause ("it repeated the same action five times"). The
 * error code and the model-facing message the guard wrote stay in the
 * inspector.
 */

/** What a failure recorded about itself, as the session's failure event carries it. */
export interface ConversationFailureFacts {
  errorCode?: string | null | undefined;
  /** The stored error's own word on whether running the session again may succeed. */
  retryable?: boolean | null | undefined;
  /**
   * Facts the failing guard recorded. A loop guard records `rule`
   * (`identical_call` or `same_target`) and `count`.
   */
  details?: Record<string, unknown> | null | undefined;
  /** The message the failure carried, already safe for the operator. */
  message?: string | null | undefined;
}

export interface ConversationFailureDescription {
  /** Completes the sentence "Stopped: …". */
  reason: string;
  /**
   * Whether the chat offers Retry. A failure that says nothing either way keeps
   * the offer, so only a failure that names itself unrepeatable loses it.
   */
  retryable: boolean;
}

/**
 * Failures a guard raised because the agent kept doing the same thing. A retry
 * resumes the same agent on the same transcript, so it repeats the same thing,
 * and the chat never offers one.
 */
const REPEATING_FAILURE_CODES: ReadonlySet<string> = new Set([
  'AGENT_LOOP_DETECTED',
  'TOOL_FAILURE_LIMIT',
  'OUTPUT_CONTRACT_VIOLATION_PERSISTENT',
  'COMPLETION_RESULT_MALFORMED_PERSISTENT',
]);

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];

function times(count: number): string {
  if (count === 1) return 'once';
  if (count === 2) return 'twice';
  return `${NUMBER_WORDS[count] ?? String(count)} times`;
}

function positiveCount(details: ConversationFailureFacts['details']): number | undefined {
  const raw = details?.['count'];
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : undefined;
}

function loopReason(details: ConversationFailureFacts['details']): string {
  const count = positiveCount(details);
  if (details?.['rule'] === 'same_target') {
    return count !== undefined
      ? `it read the same stored item ${times(count)} without moving on`
      : 'it kept reading the same stored item without moving on';
  }
  return count !== undefined
    ? `it repeated the same action ${times(count)}`
    : 'it kept repeating the same action';
}

/** The first sentence of a stored message, as a clause after "Stopped:". */
function messageReason(message: string): string | undefined {
  const cleaned = sanitizeTerminalErrorMessage(message, 400).trim();
  if (cleaned.length === 0) return undefined;
  const firstSentence = /^(.+?[.!?])(\s|$)/.exec(cleaned)?.[1] ?? cleaned;
  const clause = firstSentence.replace(/[.!?]+$/, '');
  return clause.charAt(0).toLowerCase() + clause.slice(1);
}

export function describeConversationFailure(
  facts: ConversationFailureFacts,
): ConversationFailureDescription {
  const code = facts.errorCode ?? '';
  const repeating = REPEATING_FAILURE_CODES.has(code);
  const retryable = !repeating && facts.retryable !== false;

  switch (code) {
    case 'AGENT_LOOP_DETECTED':
      return { reason: loopReason(facts.details), retryable };
    case 'TOOL_FAILURE_LIMIT':
      return { reason: 'a tool it called kept failing', retryable };
    case 'OUTPUT_CONTRACT_VIOLATION_PERSISTENT':
      return { reason: 'it never handed back its result in the form the task asks for', retryable };
    case 'COMPLETION_RESULT_MALFORMED_PERSISTENT':
      return { reason: 'it kept finishing with a result in the wrong form', retryable };
    default: {
      const fromMessage = facts.message ? messageReason(facts.message) : undefined;
      return { reason: fromMessage ?? 'something went wrong', retryable };
    }
  }
}
