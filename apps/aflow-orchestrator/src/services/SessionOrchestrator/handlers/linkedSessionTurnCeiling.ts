/**
 * The turn ceiling of a question over a link (Plan 351 D9, P5).
 * `agent.link.ask` stamps the linked session with a `budget_limit` of model
 * turns, and a session it delegates to inherits it. Every turn of either
 * counts in the conversation's ledger. Each question counts its own turns from
 * the ledger's size when it was asked, so a follow-up gets the whole ceiling.
 * The guardrail gate's own `budget_limit` executor judges them after each turn.
 *
 * A question that reaches the ceiling meets a bound, and nothing refuses it.
 * The linked session rests with the last text it wrote for the question, and
 * the call returns that as a partial answer. A call the last turn asked for never runs, and
 * the next question's first turn receives it as failed, so the conversation
 * holds no unanswered call. The next question over the link gets its own
 * ceiling. A session the linked session delegated to stops, and its delegate
 * call fails, so the linked session's next turn meets the same ceiling.
 */
import type { Redis } from 'ioredis';
import {
  AGENT_LINK_TURNS_PER_QUESTION,
  AgentLinkCallerSchema,
  type AgentLinkQuestion,
  type AgentToolError,
  type AgentTurnDecision,
  type CompiledRail,
  type IdempotencyKey,
  type SessionId,
  type StepExecutionId,
  type TenantId,
  type TraceId,
} from '@aflow/schemas';
import {
  addControlMessage,
  countAgentLinkTurn,
  getSessionState,
  readAgentLinkTurns,
  type SessionHotState,
} from '@aflow/redis';
import type { LinkedSessionContext } from '../helpers/agentTurn.js';
import type { PayloadStore } from '@aflow/payload-store';
import { execBudgetLimit } from '../../GuardrailGate/railExecutors.js';
import {
  ASSISTANT_MESSAGE_VAR_KEY,
  getVariableVersion,
  readInlineVar,
  writeInlineVar,
} from '../helpers/runtimeState.js';
import { unrunToolResults, unrunToolResultsVarKey } from '../helpers/unrunToolCalls.js';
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
  return Math.max(0, turnsTaken - (await openQuestionTurnsBase(redis, state, state.linkTurnsOf)));
}

/**
 * The turns the question now open has taken, counting none. A turn being
 * built reads it, so the turns it holds are the ones already finished.
 */
export async function readLinkedQuestionTurns(
  redis: Redis,
  state: Pick<
    SessionHotState,
    'sessionId' | 'tenantId' | 'linkTurnsOf' | 'linkQuestionJson' | 'runtimeState'
  >,
): Promise<number> {
  if (state.linkTurnsOf === undefined) {
    return Math.max(0, agentTurnsTaken(state) - readAgentLinkQuestion(state).turnsBase);
  }
  const turnsTaken = await readAgentLinkTurns(redis, state.tenantId, state.linkTurnsOf);
  return Math.max(0, turnsTaken - (await openQuestionTurnsBase(redis, state, state.linkTurnsOf)));
}

/** The question's base lives on the linked session, so a delegatee reads it from there. */
async function openQuestionTurnsBase(
  redis: Redis,
  state: Pick<SessionHotState, 'sessionId' | 'tenantId' | 'linkQuestionJson'>,
  linkTurnsOf: string,
): Promise<number> {
  const questionHolder =
    state.linkQuestionJson !== undefined || linkTurnsOf === state.sessionId
      ? state
      : await getSessionState(redis, state.tenantId, linkTurnsOf);
  return readAgentLinkQuestion(questionHolder ?? {}).turnsBase;
}

/**
 * The link situation a linked session's turn carries: who asked, the
 * question's turn ceiling, and the turns it has left. Undefined for a session
 * the link did not stamp.
 */
export async function readLinkedSessionContext(
  redis: Redis,
  state: Pick<
    SessionHotState,
    | 'sessionId'
    | 'tenantId'
    | 'linkCallerJson'
    | 'linkTurnBudget'
    | 'linkTurnsOf'
    | 'linkQuestionJson'
    | 'runtimeState'
  >,
): Promise<LinkedSessionContext | undefined> {
  if (state.linkCallerJson === undefined) return undefined;
  const caller = AgentLinkCallerSchema.parse(JSON.parse(state.linkCallerJson));
  const turnBudget = state.linkTurnBudget ?? AGENT_LINK_TURNS_PER_QUESTION;
  const questionTurns = await readLinkedQuestionTurns(redis, state);
  return { caller, turnBudget, turnsRemaining: Math.max(0, turnBudget - questionTurns) };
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

/** What a call the ceiling stopped before dispatch returns, on the next question's first turn. */
export function linkedQuestionUnrunCallError(budget: number): AgentToolError {
  return {
    error: 'budget',
    message:
      'not_run: these are calls your previous question asked for on its last turn. ' +
      `That question's ${String(budget)}-turn ceiling ended before they were sent, so they ` +
      'never ran. This is a new question. Every result above still stands. Make the call ' +
      'again only if the new question needs it.',
    retry: true,
  };
}

/**
 * The runtime state the rest writes, holding a FAILED result for each call
 * this turn asked for. The next question's first turn delivers them, so the
 * resting conversation leaves no call unanswered.
 */
function withUnrunToolResults(
  runtimeState: RestLinkedSessionParams['runtimeState'],
  result: RestLinkedSessionParams['result'],
  decision: AgentTurnDecision,
  budget: number,
): RestLinkedSessionParams['runtimeState'] {
  const unrun = unrunToolResults(
    decision,
    result.stepExecutionId,
    linkedQuestionUnrunCallError(budget),
  );
  if (unrun.length === 0) return runtimeState;
  const variables = { ...runtimeState.variables };
  writeInlineVar(variables, unrunToolResultsVarKey(result.stepId), unrun, {
    nowMs: runtimeState.updatedAtMs,
    stepExecutionId: result.stepExecutionId,
    stepId: result.stepId,
  });
  return { ...runtimeState, variables, version: runtimeState.version + 1 };
}

/**
 * The last text the linked session wrote for the question now open: this
 * turn's message, else the latest message a turn of this question wrote. A
 * message written before the question was asked belongs to an earlier one, so
 * it is left out. A whitespace-only message counts as none, and
 * `applyAgentDecision` does not store one. Empty when the question's turns
 * wrote no text.
 */
export function questionLastAssistantText(
  runtimeState: RestLinkedSessionParams['runtimeState'],
  question: AgentLinkQuestion,
  agentMessage: string | undefined,
): string {
  if (agentMessage !== undefined && agentMessage.trim().length > 0) return agentMessage;
  const version = getVariableVersion(runtimeState.variables[ASSISTANT_MESSAGE_VAR_KEY]);
  if (version <= (question.messageVersionBase ?? 0)) return '';
  return readInlineVar(runtimeState, ASSISTANT_MESSAGE_VAR_KEY, '');
}

export interface LinkedQuestionTurnCeilingParams extends Omit<
  RestLinkedSessionParams,
  'finalOutputRef' | 'agentAction' | 'linkQuestionJson'
> {
  payloadStore: PayloadStore;
  decision: AgentTurnDecision;
}

/**
 * Count this turn against its question, then judge the ceiling. True when the
 * question reached it. The linked session then rests, as after an answer,
 * and its question is marked unanswered. Its final output is the last text the
 * agent wrote for the question, which the call returns as a partial answer. A
 * session the linked session delegated to is cancelled instead, and its
 * delegate call fails naming the ceiling.
 */
export async function stopAtLinkedQuestionTurnCeiling(
  params: LinkedQuestionTurnCeilingParams,
): Promise<boolean> {
  const { redis, result, runHotState, runtimeState, decision } = params;
  const decisionAction = decision.action;
  const budget = runHotState.linkTurnBudget;
  if (budget === undefined) return false;
  const questionTurns = await countLinkedQuestionTurn(
    redis,
    { ...runHotState, runtimeState },
    result.stepExecutionId,
  );
  if (!linkedQuestionAtTurnCeiling(runHotState, questionTurns, decisionAction)) return false;

  if (readLinkConversation(runHotState) !== null) {
    const asked = readAgentLinkQuestion(runHotState);
    const foundSoFarRef = await params.payloadStore.store({
      tenantId: result.tenantId as TenantId,
      runId: result.sessionId as SessionId,
      stepExecutionId: result.stepExecutionId as StepExecutionId,
      attempt: result.attempt,
      kind: 'state_variable',
      data: questionLastAssistantText(runtimeState, asked, params.agentMessage),
    });
    const question = { ...asked, turnCeilingReached: true };
    return restLinkedSessionAfterAnswer({
      ...params,
      runtimeState: withUnrunToolResults(runtimeState, result, decision, budget),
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
