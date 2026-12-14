/**
 * The answer a linked session returns to its caller (Plan 351 D7, D8): the
 * target's words as untrusted data, who answered, and what the answer cost.
 */
import {
  AgentLinkCallerSchema,
  renderUntrustedData,
  type AgentLinkAskOutput,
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

export function buildAgentLinkAnswer(params: {
  linkedSessionId: string;
  childState: Pick<SessionHotState, 'runtimeState' | 'usageSummary' | 'spaceId' | 'linkCallerJson'>;
  childOutput: unknown;
  answeredBy: AgentLinkAnsweredBy | undefined;
}): AgentLinkAskOutput {
  const { childState } = params;
  // The caller stamp is checked so a session that is not linked never takes
  // this shape by accident. Its content is the caller's, not the answerer's.
  AgentLinkCallerSchema.parse(JSON.parse(childState.linkCallerJson ?? 'null'));
  return {
    answer: renderUntrustedData('agent_link_answer', agentLinkAnswerText(params.childOutput)),
    answeredBy: params.answeredBy ?? {
      spaceId: childState.spaceId ?? '',
      spaceName: '',
      agentName: '',
    },
    linkedSessionId: params.linkedSessionId,
    turns: agentTurnsTaken(childState),
    tokens: childState.usageSummary?.totalTokens ?? 0,
    costUsd: childState.usageSummary?.totalCostUsd ?? 0,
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
