/**
 * The turn ceiling of a linked session (Plan 351 D9). `agent.link.ask` stamps
 * the session with a `budget_limit` of model turns, and the guardrail gate's
 * own `budget_limit` executor judges it after each turn. A linked session that
 * has reached the ceiling and asks for one more turn is closed. The call that
 * opened it fails with the turn ceiling named.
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
import { addControlMessage, type SessionHotState } from '@aflow/redis';
import { execBudgetLimit } from '../../GuardrailGate/railExecutors.js';
import { agentTurnsTaken } from './agentLinkAnswer.js';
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
 * The failure of a linked session that has reached its turn ceiling and whose
 * decision needs another turn. A `complete` decision answers, so it passes on
 * the last turn. Null for a session under the ceiling or one with none.
 */
export function linkedSessionTurnCeilingError(
  state: Pick<SessionHotState, 'sessionId' | 'tenantId' | 'linkTurnBudget' | 'runtimeState'>,
  decisionAction: AgentTurnDecision['action'],
): (ChildErrorInfo & { code: string; message: string }) | null {
  const budget = state.linkTurnBudget;
  if (budget === undefined || decisionAction === 'complete') return null;
  const turnsTaken = agentTurnsTaken(state);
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
      'linked session carries without an answer, so its session was closed and the question ' +
      'cancelled. Ask a narrower question, or answer without it.',
    classification: 'permission',
    retryable: false,
  };
}

/**
 * Close a linked session at its turn ceiling: fail the caller's call with the
 * ceiling named, then cancel the session. True when the session was closed.
 */
export async function closeLinkedSessionAtTurnCeiling(
  redis: Redis,
  state: Pick<
    SessionHotState,
    'sessionId' | 'tenantId' | 'traceId' | 'linkTurnBudget' | 'runtimeState'
  >,
  decisionAction: AgentTurnDecision['action'],
): Promise<boolean> {
  const error = linkedSessionTurnCeilingError(state, decisionAction);
  if (error === null) return false;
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
