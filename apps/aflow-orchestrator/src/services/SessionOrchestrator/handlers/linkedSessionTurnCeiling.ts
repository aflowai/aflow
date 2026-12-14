/**
 * The turn ceiling of a question over a link (Plan 351 D9, P5).
 * `agent.link.ask` stamps the linked session with a `budget_limit` of model
 * turns, and a session it delegates to inherits it. Every turn of either
 * counts in the conversation's ledger. Each question counts its own turns from
 * the ledger's size when it was asked, so a follow-up gets the whole ceiling.
 * The guardrail gate's own `budget_limit` executor judges them after each turn.
 *
 * A question that reaches the ceiling meets a bound, and nothing refuses it.
 * The linked session rests with what it had found so far, and the call returns
 * that as an unanswered result. The next question over the link gets its own
 * ceiling. A session the linked session delegated to stops, and its delegate
 * call fails, so the linked session's next turn meets the same ceiling.
 */
import type { Redis } from 'ioredis';
import type {
  AgentTurnDecision,
  CompiledRail,
  IdempotencyKey,
  SessionId,
  StepExecutionId,
  TenantId,
  TraceId,
} from '@aflow/schemas';
import {
  addControlMessage,
  countAgentLinkTurn,
  getSessionState,
  type SessionHotState,
} from '@aflow/redis';
import type { PayloadStore } from '@aflow/payload-store';
import { execBudgetLimit } from '../../GuardrailGate/railExecutors.js';
import { agentTurnsTaken, readAgentLinkQuestion } from './agentLinkAnswer.js';
import {
  readLinkConversation,
  restLinkedSessionAfterAnswer,
  type RestLinkedSessionParams,
} from './linkedConversation.js';
import { resumeParentOnChildComplete, type ChildErrorInfo } from './resumeParentOnChildComplete.js';

export const AGENT_LINK_TURN_CEILING = 'AGENT_LINK_TURN_CEILING';

/** D9's `budget_limit` rail, as the linked session carries it. */
export function linkedSessionTurnRail(maxTurns: number): CompiledRail {
  return {
    railId: 'agent_link_turn_ceiling',
    policyId: 'plan-351-d9',
    layer: 'rule',
    mode: 'blocking',
    type: 'budget_limit',
    config: { maxTurns },
    onViolation: 'block',
    priority: 0,
    failBehavior: 'fail_closed',
  };
}

/**
 * Whether a question at `questionTurns` turns, this turn counted, has reached
 * its ceiling with a decision that needs another turn. A `complete` decision
 * answers, so it passes on the last turn. False for a session with no ceiling.
 */
export function linkedQuestionAtTurnCeiling(
  state: Pick<SessionHotState, 'sessionId' | 'tenantId' | 'linkTurnBudget'>,
  questionTurns: number,
  decisionAction: AgentTurnDecision['action'],
): boolean {
  const budget = state.linkTurnBudget;
  if (budget === undefined || decisionAction === 'complete') return false;
  const verdict = execBudgetLimit(linkedSessionTurnRail(budget), null, {
    tenantId: state.tenantId,
    runId: state.sessionId,
    targetKey: 'agent_link',
    turnNumber: questionTurns + 1,
  });
  return !verdict.passed;
}

/**
 * Count this turn in the conversation's ledger, and return the turns the
 * question now open has taken. The question's base lives on the linked
 * session, so a session it delegated to reads it from there.
 */
export async function countLinkedQuestionTurn(
  redis: Redis,
  state: Pick<
    SessionHotState,
    'sessionId' | 'tenantId' | 'linkTurnsOf' | 'linkQuestionJson' | 'runtimeState'
  >,
  turnStepExecutionId: string,
): Promise<number> {
  if (state.linkTurnsOf === undefined) {
    return Math.max(0, agentTurnsTaken(state) - readAgentLinkQuestion(state).turnsBase);
  }
  const turnsTaken = await countAgentLinkTurn(
    redis,
    state.tenantId,
    state.linkTurnsOf,
    turnStepExecutionId,
  );
  const questionHolder =
    state.linkQuestionJson !== undefined || state.linkTurnsOf === state.sessionId
      ? state
      : await getSessionState(redis, state.tenantId, state.linkTurnsOf);
  const base = readAgentLinkQuestion(questionHolder ?? {}).turnsBase;
  return Math.max(0, turnsTaken - base);
}

/** The failure of a session the linked session delegated to, once the question's turns are spent. */
export function linkedDelegateeTurnCeilingError(
  budget: number,
): ChildErrorInfo & { code: string; message: string } {
  return {
    code: AGENT_LINK_TURN_CEILING,
    message:
      `turn_ceiling: the question this session worked on over a link has used its ` +
      `${String(budget)} turns, so this session was stopped. Answer the question with what ` +
      'you have found so far.',
    classification: 'budget',
    retryable: false,
  };
}

export interface LinkedQuestionTurnCeilingParams extends Omit<
  RestLinkedSessionParams,
  'finalOutputRef' | 'agentAction' | 'linkQuestionJson'
> {
  payloadStore: PayloadStore;
  decisionAction: AgentTurnDecision['action'];
}

/**
 * Count this turn against its question, then judge the ceiling. True when the
 * question reached it. The linked session then rests, as after an answer,
 * and its question is marked unanswered. Its final output is what the agent
 * said this turn, which the call returns as what it had found so far. A
 * session the linked session delegated to is cancelled instead, and its
 * delegate call fails naming the ceiling.
 */
export async function stopAtLinkedQuestionTurnCeiling(
  params: LinkedQuestionTurnCeilingParams,
): Promise<boolean> {
  const { redis, result, runHotState, runtimeState, decisionAction } = params;
  const budget = runHotState.linkTurnBudget;
  if (budget === undefined) return false;
  const questionTurns = await countLinkedQuestionTurn(
    redis,
    { ...runHotState, runtimeState },
    result.stepExecutionId,
  );
  if (!linkedQuestionAtTurnCeiling(runHotState, questionTurns, decisionAction)) return false;

  if (readLinkConversation(runHotState) !== null) {
    const foundSoFarRef = await params.payloadStore.store({
      tenantId: result.tenantId as TenantId,
      runId: result.sessionId as SessionId,
      stepExecutionId: result.stepExecutionId as StepExecutionId,
      attempt: result.attempt,
      kind: 'state_variable',
      data: params.agentMessage ?? '',
    });
    const question = { ...readAgentLinkQuestion(runHotState), turnCeilingReached: true };
    return restLinkedSessionAfterAnswer({
      ...params,
      finalOutputRef: foundSoFarRef,
      agentAction: decisionAction,
      linkQuestionJson: JSON.stringify(question),
    });
  }

  await resumeParentOnChildComplete(
    redis,
    runHotState.tenantId,
    runHotState.sessionId,
    'FAILED',
    undefined,
    undefined,
    linkedDelegateeTurnCeilingError(budget),
  );
  await addControlMessage(redis, {
    messageVersion: 1,
    type: 'cancel_run',
    tenantId: runHotState.tenantId as TenantId,
    runId: runHotState.sessionId as SessionId,
    traceId: (runHotState.traceId ?? '') as TraceId,
    idempotencyKey: `linked-turn-ceiling-cancel:${runHotState.sessionId}` as IdempotencyKey,
    requestedAtMs: Date.now(),
  });
  return true;
}
