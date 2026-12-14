/**
 * A conversation over an agent link (Plan 351 P5). The platform keeps one
 * linked session for each link half within one root run. An answer leaves
 * that session resting, as a chat session rests between messages, and the
 * next question over the half continues it. Nothing in the rest asks a person:
 * the session holds no request, and its input policy stays `never`.
 *
 * Four bounds close a conversation: the root run's end, the turn ceiling
 * counted across its questions, a question past its deadline, and a half
 * switched off. A closed conversation is forgotten, so the next call over the
 * half opens a new linked session.
 */
import type { Redis } from 'ioredis';
import {
  AGENT_LINK_REST_PAUSE_REASON,
  AgentLinkConversationSchema,
  type AgentLinkConversation,
  type IdempotencyKey,
  type SessionId,
  type StepUsageBreakdown,
  type TenantId,
  type TraceId,
} from '@aflow/schemas';
import {
  addControlMessage,
  atomicCompleteStep,
  forgetAgentLinkConversation,
  readAgentLinkConversation,
  readAgentLinkTurns,
  releaseAgentLinkQuestion,
  takeAgentLinkConversations,
  type SessionEvent,
  type SessionHotState,
  type StepHotState,
} from '@aflow/redis';
import { getClearedDelegationStatePatch } from '../helpers/delegationState.js';
import { buildRunPausedAfterStepSucceededRecoveryEvents } from '../helpers/recoveryEmitter.js';
import { generateEventId } from '../helpers/ids.js';
import { agentTurnsTaken } from './agentLinkAnswer.js';

/** The conversation a linked session holds, or null for any other session. */
export function readLinkConversation(
  state: Pick<SessionHotState, 'linkConversationJson'>,
): AgentLinkConversation | null {
  if (state.linkConversationJson === undefined) return null;
  try {
    const parsed = AgentLinkConversationSchema.safeParse(JSON.parse(state.linkConversationJson));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Whether a linked session rests between questions, ready for the next one. */
export function isRestingLinkedSession(
  state: Pick<SessionHotState, 'status' | 'pauseReason'>,
): boolean {
  return state.status === 'PAUSED' && state.pauseReason === AGENT_LINK_REST_PAUSE_REASON;
}

/** Forget the conversation this linked session holds, so the next call opens a new one. */
export async function forgetLinkedConversation(
  redis: Redis,
  state: Pick<SessionHotState, 'sessionId' | 'tenantId' | 'linkConversationJson'>,
): Promise<void> {
  const conversation = readLinkConversation(state);
  if (conversation === null) return;
  await forgetAgentLinkConversation(
    redis,
    state.tenantId,
    conversation.rootRunId,
    conversation.halfId,
    state.sessionId,
  );
}

function cancelLinkedSession(
  redis: Redis,
  tenantId: string,
  linkedSessionId: string,
  traceId: string,
  idempotencyKey: string,
): Promise<unknown> {
  return addControlMessage(redis, {
    messageVersion: 1,
    type: 'cancel_run',
    tenantId: tenantId as TenantId,
    runId: linkedSessionId as SessionId,
    traceId: traceId as TraceId,
    idempotencyKey: idempotencyKey as IdempotencyKey,
    requestedAtMs: Date.now(),
  });
}

/**
 * Close the conversation over `halfId` in `rootRunId`, if one is open: forget
 * it and cancel its linked session. A half switched off closes it this way.
 */
export async function closeAgentLinkConversationOver(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
  halfId: string,
  traceId: string,
): Promise<string | null> {
  const linkedSessionId = await readAgentLinkConversation(redis, tenantId, rootRunId, halfId);
  if (linkedSessionId === null) return null;
  await forgetAgentLinkConversation(redis, tenantId, rootRunId, halfId, linkedSessionId);
  await cancelLinkedSession(
    redis,
    tenantId,
    linkedSessionId,
    traceId,
    `agent-link-closed:${rootRunId}:${linkedSessionId}`,
  );
  return linkedSessionId;
}

/**
 * Close every conversation a root run opened, once the run has reached a
 * terminal state. Each linked session is cancelled, and none outlives its
 * root run. Returns the linked sessions closed.
 */
export async function closeRootRunConversations(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
  traceId: string,
): Promise<string[]> {
  const linkedSessionIds = await takeAgentLinkConversations(redis, tenantId, rootRunId);
  for (const linkedSessionId of linkedSessionIds) {
    await cancelLinkedSession(
      redis,
      tenantId,
      linkedSessionId,
      traceId,
      `agent-link-root-ended:${rootRunId}:${linkedSessionId}`,
    );
  }
  return linkedSessionIds;
}

export interface RestLinkedSessionParams {
  redis: Redis;
  result: {
    tenantId: string;
    sessionId: string;
    stepId: string;
    stepExecutionId: string;
    stepType: string;
    operationId: string;
    attempt: number;
    outputRef: string | null | undefined;
  };
  runHotState: SessionHotState;
  stepUpdates: Partial<StepHotState> & { stepExecutionId: string };
  stepName: string;
  runtimeState: NonNullable<SessionHotState['runtimeState']>;
  usageSummary: SessionHotState['usageSummary'];
  finalOutputRef: string | undefined;
  agentMessage: string | undefined;
  stepUsage: StepUsageBreakdown | undefined;
  now: number;
}

/**
 * Answer the question a linked session completed, and leave the session
 * resting for the next one over its link. False when the session holds no
 * conversation, or when the conversation has spent its turns: the session
 * then ends as P1's did, and the next call over the half opens a new one.
 */
export async function restLinkedSessionAfterAnswer(
  params: RestLinkedSessionParams,
): Promise<boolean> {
  const { redis, result, runHotState, now } = params;
  const conversation = readLinkConversation(runHotState);
  if (conversation === null) return false;

  const budget = runHotState.linkTurnBudget;
  const turnsTaken =
    runHotState.linkTurnsOf !== undefined
      ? await readAgentLinkTurns(redis, result.tenantId, runHotState.linkTurnsOf)
      : agentTurnsTaken({ runtimeState: params.runtimeState });
  if (budget !== undefined && turnsTaken >= budget) {
    await forgetLinkedConversation(redis, runHotState);
    return false;
  }

  const outputRef = params.finalOutputRef ?? result.outputRef ?? undefined;
  const stepSucceededEvent: SessionEvent = {
    eventId: generateEventId(),
    eventType: 'StepSucceeded',
    timestamp: now,
    sessionId: result.sessionId,
    stepId: result.stepId,
    stepExecutionId: result.stepExecutionId,
    stepType: result.stepType,
    attempt: result.attempt,
    ...(outputRef !== undefined ? { outputRef } : {}),
    ...(params.stepUsage ? { usage: params.stepUsage } : {}),
    metadata: {
      stepName: params.stepName,
      operationId: result.operationId,
      agentAction: 'complete',
      agentRole: 'subagent',
      ...(params.agentMessage ? { agentMessage: params.agentMessage } : {}),
      ...(params.stepUsage ? { costJson: params.stepUsage } : {}),
    },
  };
  const restEvent: SessionEvent = {
    eventId: generateEventId(),
    eventType: 'SessionPaused',
    timestamp: now,
    sessionId: result.sessionId,
    stepId: result.stepId,
    stepExecutionId: result.stepExecutionId,
    stepType: result.stepType,
    attempt: result.attempt,
    metadata: {
      stepName: params.stepName,
      operationId: result.operationId,
      pauseReason: AGENT_LINK_REST_PAUSE_REASON,
      pauseType: AGENT_LINK_REST_PAUSE_REASON,
    },
  };

  // No `requestedInputRef`: the rest asks no one, so it is no Action Center
  // item and routes no notification. The final output is the latest answer.
  const restPatch = {
    pauseReason: AGENT_LINK_REST_PAUSE_REASON,
    pauseType: AGENT_LINK_REST_PAUSE_REASON,
    currentStepId: result.stepId,
    currentStepExecutionId: result.stepExecutionId,
    ...(outputRef !== undefined ? { finalOutputRef: outputRef } : {}),
    ...(runHotState.parentStepExecutionId !== undefined
      ? { linkAnsweredStepExecutionId: runHotState.parentStepExecutionId }
      : {}),
  };
  // The cleared delegation fields come first, so the rest's own pause fields
  // stand over them.
  const runUpdates: Partial<SessionHotState> & { sessionId: string } = {
    sessionId: result.sessionId,
    ...getClearedDelegationStatePatch(),
    status: 'PAUSED',
    ...restPatch,
    runtimeState: params.runtimeState,
    ...(params.usageSummary !== undefined ? { usageSummary: params.usageSummary } : {}),
  };
  const recoveryEvents = await buildRunPausedAfterStepSucceededRecoveryEvents(
    redis,
    result.tenantId,
    result.sessionId,
    result.stepExecutionId,
    outputRef !== undefined ? { outputRef } : {},
    { status: 'PAUSED', ...restPatch },
  );
  await atomicCompleteStep(
    redis,
    result.tenantId,
    {
      ...params.stepUpdates,
      status: 'SUCCEEDED',
      endedAt: now,
      ...(outputRef !== undefined ? { outputRef } : {}),
    },
    runUpdates,
    [stepSucceededEvent, restEvent],
    undefined,
    recoveryEvents,
  );

  try {
    const { forwardEventToParent } = await import('./forwardChildEvent.js');
    await forwardEventToParent(redis, result.tenantId, result.sessionId, stepSucceededEvent);
  } catch {
    // Best-effort forwarding
  }

  // Released before the answer returns, so the caller's next question finds
  // the conversation free. The answer itself returns through applyResult's
  // post-`handled` sweep: it routes the rest to the parent, and the reconcile
  // reads a resting linked session as an answer.
  await releaseAgentLinkQuestion(
    redis,
    result.tenantId,
    conversation.rootRunId,
    conversation.halfId,
  );
  return true;
}
