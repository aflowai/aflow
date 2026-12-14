/**
 * The answer a linked session returns to its caller (Plan 351 D7, D8): the
 * target's words as untrusted data, who answered, and what the answer cost.
 */
import {
  AgentLinkCallerSchema,
  AgentLinkQuestionSchema,
  renderUntrustedData,
  type AgentLinkAskOutput,
  type AgentLinkQuestion,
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
export interface AgentLinkAnsweredBy {
  spaceId: string;
  spaceName: string;
  agentName: string;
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

export function buildAgentLinkAnswer(params: {
  linkedSessionId: string;
  childState: Pick<
    SessionHotState,
    'runtimeState' | 'usageSummary' | 'spaceId' | 'linkCallerJson' | 'linkQuestionJson'
  >;
  childOutput: unknown;
  answeredBy: AgentLinkAnsweredBy | undefined;
  /** The conversation's turns from its ledger. Absent reads the session's own turns. */
  turnsTaken?: number;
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
  return {
    answer: renderUntrustedData('agent_link_answer', agentLinkAnswerText(params.childOutput)),
    answeredBy: params.answeredBy ?? {
      spaceId: childState.spaceId ?? '',
      spaceName: '',
      agentName: '',
    },
    linkedSessionId: params.linkedSessionId,
    continued: question.continued,
    turns: Math.max(0, turnsTaken - question.turnsBase),
    tokens: Math.max(0, tokens - question.tokensBase),
    costUsd: Math.max(0, costUsd - question.costUsdBase),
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
