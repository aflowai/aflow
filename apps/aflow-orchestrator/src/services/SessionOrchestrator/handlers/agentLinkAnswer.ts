/**
 * The answer a linked session returns to its caller (Plan 351 D7, D8): the
 * target's words as untrusted data, who answered, and what the answer cost.
 */
import {
  AGENT_LINK_ASK_OPERATION_ID,
  AGENT_LINK_TURNS_PER_QUESTION,
  AgentLinkCallerSchema,
  AgentLinkQuestionSchema,
  AgentLinkUnknownResultSchema,
  agentLinkCallerParty,
  readAgentLinkParty,
  renderUntrustedData,
  type AgentLinkAskOutput,
  type AgentLinkParty,
  type AgentLinkQuestion,
  type AgentLinkUnknownResult,
} from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';

const ANSWER_FIELDS = ['answer', 'message', 'result', 'text', 'summary'] as const;

/** The answer's text: a string result as it is, a known field of an object, else its JSON. */
export function agentLinkAnswerText(childOutput: unknown): string {
  if (typeof childOutput === 'string') return childOutput;
  if (childOutput !== null && typeof childOutput === 'object' && !Array.isArray(childOutput)) {
    const record = childOutput as Record<string, unknown>;
    for (const field of ANSWER_FIELDS) {
      const value = record[field];
      if (typeof value === 'string' && value.trim().length > 0) return value;
    }
  }
  if (childOutput === undefined || childOutput === null) {
    return 'The linked agent finished without an answer.';
  }
  return JSON.stringify(childOutput);
}

/** Model turns a session took, summed over each agent step's turn counter. */
export function agentTurnsTaken(state: Pick<SessionHotState, 'runtimeState'>): number {
  let turns = 0;
  for (const [key, entry] of Object.entries(state.runtimeState?.variables ?? {})) {
    if (!key.startsWith('ai.agent.turnNumber.')) continue;
    const value = (entry as { ref?: { kind?: string; value?: unknown } } | undefined)?.ref?.value;
    if (typeof value === 'number' && Number.isFinite(value)) turns += value;
  }
  return turns;
}

/** Who answered, as the call's paused output recorded it, else as the linked session knows it. */
export type AgentLinkAnsweredBy = AgentLinkParty;

/**
 * The asking side of a linked session, for the events that carry its
 * question: `{ linkAskedBy }` from the caller the platform stamped, or nothing
 * for a session no link started.
 */
export function linkAskedByMetadata(
  state: Pick<SessionHotState, 'linkCallerJson'> | null | undefined,
): { linkAskedBy?: AgentLinkParty } {
  if (state?.linkCallerJson === undefined) return {};
  try {
    const parsed = AgentLinkCallerSchema.safeParse(JSON.parse(state.linkCallerJson));
    return parsed.success ? { linkAskedBy: agentLinkCallerParty(parsed.data) } : {};
  } catch {
    return {};
  }
}

/**
 * The answering side of an `agent.link.ask` call, for the step event that
 * returns its answer: `{ linkAnsweredBy }` from the answer's own `answeredBy`,
 * or nothing for any other step or an output held outside the event.
 */
export function linkAnsweredByStepMetadata(
  operationId: string | undefined,
  outputRef: string | null | undefined,
): { linkAnsweredBy?: AgentLinkParty } {
  if (operationId !== AGENT_LINK_ASK_OPERATION_ID) return {};
  if (!outputRef?.startsWith('inline:')) return {};
  try {
    const decoded = JSON.parse(
      Buffer.from(outputRef.slice('inline:'.length), 'base64').toString('utf-8'),
    ) as { answeredBy?: unknown };
    const party = readAgentLinkParty(decoded.answeredBy);
    return party !== undefined ? { linkAnsweredBy: party } : {};
  } catch {
    return {};
  }
}

/** The question the linked session answers now. A session without one answers its first. */
export function readAgentLinkQuestion(
  state: Pick<SessionHotState, 'linkQuestionJson'>,
): AgentLinkQuestion {
  const first: AgentLinkQuestion = {
    continued: false,
    turnsBase: 0,
    tokensBase: 0,
    costUsdBase: 0,
  };
  if (state.linkQuestionJson === undefined) return first;
  try {
    const parsed = AgentLinkQuestionSchema.safeParse(JSON.parse(state.linkQuestionJson));
    return parsed.success ? parsed.data : first;
  } catch {
    return first;
  }
}

/**
 * The partial answer of a question that used its turns without one (D9). The
 * ceiling is a bound the question met, not a refusal, so the link takes the
 * next question. The reason leads. The last text the target wrote for the
 * question follows as untrusted data, when it wrote any.
 */
export function agentLinkTurnCeilingAnswer(turnsPerQuestion: number, foundSoFar: unknown): string {
  const turns = String(turnsPerQuestion);
  const found =
    typeof foundSoFar === 'string' && foundSoFar.trim().length > 0 ? foundSoFar : undefined;
  const reason = `partial: the question's ${turns}-turn ceiling ended before the linked session could answer.`;
  const linkOpen =
    `The link stays open, and a question asked over it now gets its own ${turns} turns ` +
    'with this conversation in context.';
  return found === undefined
    ? `${reason} It wrote nothing it had found so far. ${linkOpen}`
    : `${reason} What it found so far follows.\n` +
        `${renderUntrustedData('agent_link_answer', found)}\n${linkOpen}`;
}

/**
 * The unknown outcome a linked session chose, as an object or as the JSON
 * string a `complete` result may carry. Undefined for any other result.
 */
export function readAgentLinkUnknownResult(
  childOutput: unknown,
): AgentLinkUnknownResult | undefined {
  let candidate = childOutput;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      return undefined;
    }
  }
  const parsed = AgentLinkUnknownResultSchema.safeParse(candidate);
  if (!parsed.success) return undefined;
  const lookedIn = parsed.data.lookedIn
    .map((place) => place.replace(/\s+/g, ' ').trim())
    .filter((place) => place.length > 0);
  return { outcome: 'unknown', lookedIn };
}

/** An unknown outcome as the caller reads it: an honest no, and where the search stopped. */
export function agentLinkUnknownAnswer(lookedIn: readonly string[]): string {
  const places = lookedIn.length > 0 ? lookedIn.join('; ') : 'nowhere it named';
  return renderUntrustedData('agent_link_answer', `unknown, looked in: ${places}`);
}

export function buildAgentLinkAnswer(params: {
  linkedSessionId: string;
  childState: Pick<
    SessionHotState,
    | 'runtimeState'
    | 'usageSummary'
    | 'spaceId'
    | 'linkCallerJson'
    | 'linkQuestionJson'
    | 'linkTurnBudget'
  >;
  childOutput: unknown;
  answeredBy: AgentLinkAnsweredBy | undefined;
  /** The conversation's turns from its ledger. Absent reads the session's own turns. */
  turnsTaken?: number;
  /** The linked calls the root run has made, and the budget they count against. */
  calls: { made: number; perRootRun: number };
}): AgentLinkAskOutput {
  const { childState } = params;
  // The caller stamp is checked so a session that is not linked never takes
  // this shape by accident. Its content is the caller's, not the answerer's.
  AgentLinkCallerSchema.parse(JSON.parse(childState.linkCallerJson ?? 'null'));
  // A follow-up reports its own cost: the conversation's totals less what
  // they were when this question was asked (P5).
  const question = readAgentLinkQuestion(childState);
  const turnsTaken = params.turnsTaken ?? agentTurnsTaken(childState);
  const tokens = childState.usageSummary?.totalTokens ?? 0;
  const costUsd = childState.usageSummary?.totalCostUsd ?? 0;
  const turns = Math.max(0, turnsTaken - question.turnsBase);
  const turnsPerQuestion = childState.linkTurnBudget ?? AGENT_LINK_TURNS_PER_QUESTION;
  const answered = question.turnCeilingReached !== true;
  // The ceiling's partial wins: a question at its ceiling ended on the
  // platform's bound, whatever its last text reads as.
  const unknown = answered ? readAgentLinkUnknownResult(params.childOutput) : undefined;
  return {
    answered,
    answer:
      unknown !== undefined
        ? agentLinkUnknownAnswer(unknown.lookedIn)
        : answered
          ? renderUntrustedData('agent_link_answer', agentLinkAnswerText(params.childOutput))
          : agentLinkTurnCeilingAnswer(turnsPerQuestion, params.childOutput),
    // The places the target named are its words, so they travel only inside
    // the untrusted block above (D8). The outcome is the platform's word.
    ...(unknown !== undefined ? { outcome: 'unknown' as const } : {}),
    answeredBy: params.answeredBy ?? {
      spaceId: childState.spaceId ?? '',
      spaceName: '',
      agentName: '',
    },
    linkedSessionId: params.linkedSessionId,
    continued: question.continued,
    turns,
    tokens: Math.max(0, tokens - question.tokensBase),
    costUsd: Math.max(0, costUsd - question.costUsdBase),
    bounds: {
      turnsLeft: Math.max(0, turnsPerQuestion - turns),
      turnsPerQuestion,
      callsLeft: Math.max(0, params.calls.perRootRun - params.calls.made),
      callsPerRootRun: params.calls.perRootRun,
    },
  };
}

/** The `answeredBy` the handler wrote into the call's paused output. */
export function readAnsweredBy(
  pausedOutputRef: string | undefined,
): AgentLinkAnsweredBy | undefined {
  if (!pausedOutputRef?.startsWith('inline:')) return undefined;
  try {
    const decoded = JSON.parse(
      Buffer.from(pausedOutputRef.slice('inline:'.length), 'base64').toString('utf-8'),
    ) as { answeredBy?: Partial<AgentLinkAnsweredBy> };
    const by = decoded.answeredBy;
    if (
      typeof by?.spaceId === 'string' &&
      typeof by.spaceName === 'string' &&
      typeof by.agentName === 'string'
    ) {
      return { spaceId: by.spaceId, spaceName: by.spaceName, agentName: by.agentName };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
