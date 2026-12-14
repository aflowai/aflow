/**
 * The turn ceiling of a conversation over a link (Plan 351 D9, P5).
 * `agent.link.ask` stamps the linked session with a `budget_limit` of model
 * turns, and a session it delegates to inherits it. Every turn of either
 * counts in one ledger, across every question the conversation answers, and
 * the guardrail gate's own `budget_limit` executor judges the ledger after
 * each turn. A session that has reached the ceiling and asks for one more
 * turn is closed, and so is the conversation. The call waiting on it fails
 * with the turn ceiling named.
 */
import type { Redis } from 'ioredis';
import type {
  AgentTurnDecision,
  CompiledRail,
  IdempotencyKey,
  SessionId,
  TenantId,
  TraceId,
} from '@aflow/schemas';
import { addControlMessage, countAgentLinkTurn, type SessionHotState } from '@aflow/redis';
import { execBudgetLimit } from '../../GuardrailGate/railExecutors.js';
import { agentTurnsTaken } from './agentLinkAnswer.js';
import { forgetLinkedConversation } from './linkedConversation.js';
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
 * The failure of a session that has reached its conversation's turn ceiling
 * and whose decision needs another turn. `turnsTaken` counts this turn. A
 * `complete` decision answers, so it passes on the last turn. Null for a
 * session under the ceiling or one with none.
 */
export function linkedSessionTurnCeilingError(
  state: Pick<SessionHotState, 'sessionId' | 'tenantId' | 'linkTurnBudget'>,
  turnsTaken: number,
  decisionAction: AgentTurnDecision['action'],
): (ChildErrorInfo & { code: string; message: string }) | null {
  const budget = state.linkTurnBudget;
  if (budget === undefined || decisionAction === 'complete') return null;
  const verdict = execBudgetLimit(linkedSessionTurnRail(budget), null, {
    tenantId: state.tenantId,
    runId: state.sessionId,
    targetKey: 'agent_link',
    turnNumber: turnsTaken + 1,
  });
  if (verdict.passed) return null;
  return {
    code: AGENT_LINK_TURN_CEILING,
    message:
      `turn_ceiling: the linked agent reached the turn ceiling of ${String(budget)} turns a ` +
      'conversation over a link carries, counted across its questions and the sessions it ' +
      'delegated to, without an answer. Its session was closed and the question cancelled. ' +
      'A new question over the link starts a new conversation. Ask a narrower question, or ' +
      'answer without it.',
    classification: 'permission',
    retryable: false,
  };
}

/**
 * Count this turn in the conversation's ledger, then judge the ceiling. A
 * session at its ceiling is closed: its conversation is forgotten, the call
 * waiting on it fails with the ceiling named, and the session is cancelled.
 * True when the session was closed.
 */
export async function closeLinkedSessionAtTurnCeiling(
  redis: Redis,
  state: Pick<
    SessionHotState,
    | 'sessionId'
    | 'tenantId'
    | 'traceId'
    | 'linkTurnBudget'
    | 'linkTurnsOf'
    | 'linkConversationJson'
    | 'runtimeState'
  >,
  decisionAction: AgentTurnDecision['action'],
  turnStepExecutionId: string,
): Promise<boolean> {
  if (state.linkTurnBudget === undefined) return false;
  const turnsTaken =
    state.linkTurnsOf !== undefined
      ? await countAgentLinkTurn(redis, state.tenantId, state.linkTurnsOf, turnStepExecutionId)
      : agentTurnsTaken(state);
  const error = linkedSessionTurnCeilingError(state, turnsTaken, decisionAction);
  if (error === null) return false;
  // Forgotten before the call fails, so the caller's next question over the
  // link opens a new conversation rather than finding this one still open.
  await forgetLinkedConversation(redis, state);
  await resumeParentOnChildComplete(
    redis,
    state.tenantId,
    state.sessionId,
    'FAILED',
    undefined,
    undefined,
    error,
  );
  await addControlMessage(redis, {
    messageVersion: 1,
    type: 'cancel_run',
    tenantId: state.tenantId as TenantId,
    runId: state.sessionId as SessionId,
    traceId: (state.traceId ?? '') as TraceId,
    idempotencyKey: `linked-turn-ceiling-cancel:${state.sessionId}` as IdempotencyKey,
    requestedAtMs: Date.now(),
  });
  return true;
}
