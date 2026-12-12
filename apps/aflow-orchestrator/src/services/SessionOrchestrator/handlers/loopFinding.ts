import { AiToolResultEnvelopeV1Schema, type AiToolResultEnvelopeV1 } from '@aflow/schemas';
import { SAME_TARGET_WINDOW, type LoopRule } from './callSignature.js';

/**
 * What a loop guard found when it stopped an agent: which call, how many
 * times, and what the last one returned. The operator's question and the
 * model's next turn both read it, so a person can answer it in one message.
 */
export interface LoopFinding {
  rule: LoopRule;
  /** The read target for `same_target`. The turn's call signature for `identical_call`. */
  call: string;
  count: number;
  /** What the newest of those calls returned, when the turn's input still held it. */
  lastResult?: string;
}

const CALL_MAX = 400;
const LAST_RESULT_MAX = 600;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The operation a same-target read key names. Operation ids hold no colon. */
export function readTargetOperation(target: string): string {
  const cut = target.indexOf(':');
  return cut === -1 ? target : target.slice(0, cut);
}

/**
 * What the newest tool result in an agent turn's input that `matches` accepts
 * returned. The turn's input holds the results of the turn before it, which
 * is where the last repeat of the call answered.
 */
export function lastMatchingResult(
  turnInput: unknown,
  matches: (envelope: AiToolResultEnvelopeV1) => boolean,
): string | undefined {
  const results =
    typeof turnInput === 'object' && turnInput !== null
      ? (turnInput as Record<string, unknown>)['newToolResults']
      : undefined;
  if (!Array.isArray(results)) return undefined;
  for (let i = results.length - 1; i >= 0; i--) {
    const parsed = AiToolResultEnvelopeV1Schema.safeParse(results[i]);
    if (!parsed.success || !matches(parsed.data)) continue;
    const envelope = parsed.data;
    const body = envelope.status === 'FAILED' ? envelope.error?.message : envelope.summary;
    return clip(
      `${envelope.status}: ${body ?? '(no summary)'}`.replace(/\s+/g, ' '),
      LAST_RESULT_MAX,
    );
  }
  return undefined;
}

function describeRepeat(finding: LoopFinding): string {
  if (finding.rule === 'same_target') {
    const operation = readTargetOperation(finding.call);
    const target = finding.call.slice(operation.length + 1);
    return (
      `called ${operation}${target ? ` on ${clip(target, CALL_MAX)}` : ''} ` +
      `${String(finding.count)} times in the last ${String(SAME_TARGET_WINDOW)} turns`
    );
  }
  return `sent the same call ${String(finding.count)} times in a row: ${clip(finding.call, CALL_MAX)}`;
}

function describeLastResult(finding: LoopFinding): string {
  if (finding.lastResult === undefined) return 'What the last one returned is no longer at hand.';
  const sentence = `The last one returned ${finding.lastResult}`;
  return /[.!?…]$/.test(sentence) ? sentence : `${sentence}.`;
}

/** The question the paused conversation asks its person. */
export function loopFindingQuestion(finding: LoopFinding): string {
  return (
    `The loop guard stopped me before another repeat. I ${describeRepeat(finding)}. ` +
    `${describeLastResult(finding)} Tell me what to do next, and I will go on from here.`
  );
}

/**
 * What the model reads on the turn after the guard stopped it, paused or
 * retried. The window has restarted, so without this the model would not
 * know why it was stopped and would send the same call again.
 */
export function loopFindingForModel(finding: LoopFinding, after: 'pause' | 'retry'): string {
  const lead =
    after === 'pause'
      ? 'The loop guard paused this conversation and asked the person for direction.'
      : 'The loop guard failed the previous attempt, and the person has retried it.';
  return (
    `${lead} You ${describeRepeat(finding)}. ${describeLastResult(finding)} ` +
    'The repeated call was not run again, and its count has restarted. ' +
    'Do not send it again unchanged. Change its arguments or your approach first.'
  );
}

/** The finding a loop failure stored in its error details, for a retry to read back. */
export function loopFindingFromDetails(details: unknown): LoopFinding | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const record = details as Record<string, unknown>;
  const rule = record['rule'];
  const call = record['call'];
  const count = record['count'];
  const lastResult = record['lastResult'];
  if (rule !== 'identical_call' && rule !== 'same_target') return undefined;
  if (typeof call !== 'string' || typeof count !== 'number') return undefined;
  return { rule, call, count, ...(typeof lastResult === 'string' ? { lastResult } : {}) };
}
