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
   * Whether the chat offers Retry and takes a message. Only a guard that stopped
   * the agent for repeating itself, where a retry would repeat it again, loses both. A failure stored as not retryable
   * keeps them, because a write that failed once, such as a Redis write, can
   * succeed on a retry.
   */
  retryable: boolean;
}

/** The most of the failure's own message the chat shows, as the old banner did. */
const CONVERSATION_FAILURE_MESSAGE_MAX = 300;

/**
 * Failures a guard raised because the agent kept doing the same thing. A retry
 * resumes the same agent on the same transcript, so it repeats the same thing,
 * and the chat never offers one. A loop stop is not one of them: its retry
 * restarts the loop windows and hands the model the guard's finding.
 */
const REPEATING_FAILURE_CODES: ReadonlySet<string> = new Set([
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

/**
 * Up to 300 characters of a stored message, as a clause after "Stopped:". Every
 * sentence is kept, because the guidance on what to do often comes after the
 * first.
 */
function messageReason(message: string): string | undefined {
  const cleaned = sanitizeTerminalErrorMessage(message, CONVERSATION_FAILURE_MESSAGE_MAX).trim();
  if (cleaned.length === 0) return undefined;
  const clause = cleaned.endsWith('...')
    ? `${cleaned.slice(0, -3).trimEnd()}…`
    : cleaned.replace(/[.!?]+$/, '');
  return lowercaseSentenceStart(clause);
}

/**
 * A capitalised ordinary word ("The", "Connect", "A") reads as the start of a
 * sentence and is lowercased to follow "Stopped:". Any other opening word, such
 * as "API", "OpenAI", "S3" or "I", keeps its case.
 */
const SENTENCE_START_WORD = /^(?:A|[A-Z][a-z]+(?:['’][a-z]+)?)(?![\p{L}\p{N}])/u;

function lowercaseSentenceStart(clause: string): string {
  if (!SENTENCE_START_WORD.test(clause)) return clause;
  return clause.charAt(0).toLowerCase() + clause.slice(1);
}

export function describeConversationFailure(
  facts: ConversationFailureFacts,
): ConversationFailureDescription {
  const code = facts.errorCode ?? '';
  const retryable = !REPEATING_FAILURE_CODES.has(code);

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

/** A reason ended as a sentence, with no period after one that was cut off. */
export function endReasonSentence(reason: string): string {
  return reason.endsWith('…') ? reason : `${reason}.`;
}
