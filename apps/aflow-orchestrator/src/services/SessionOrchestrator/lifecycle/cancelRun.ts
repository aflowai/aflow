import {
  type SessionId,
  type TraceId,
  type IdempotencyKey,
  questionDeclined,
} from '@aflow/schemas';
import {
  isSessionCorrupt,
  getSessionStateSafe,
  getStepState,
  addControlMessage,
  atomicCompleteStep,
  markRunInactive,
  type SessionHotState,
  type StepHotState,
} from '@aflow/redis';
import { getClearedDelegationStatePatch } from '../helpers/delegationState.js';
import { generateEventId } from '../helpers/ids.js';
import { buildRunStatusChangedRecoveryEvent } from '../helpers/recoveryEmitter.js';
import {
  enqueuePendingAndReconcile,
  isDelegationUpsertFailure,
} from '../handlers/enqueueDelegationCompletion.js';
import { getOrchestratorLogger, logOrchestratorError } from '../../../lib/orchestratorLogger.js';
import type { SessionOrchestrator, SessionStatus } from '../types.js';
import type { SessionOrchestratorBindings } from './context.js';
import { ControlConflictError } from '../../../lib/controlConflict.js';

/** Paused steps that hold a question for a person. */
const QUESTION_OPERATIONS: ReadonlySet<string> = new Set([
  'user.input.request',
  'user.interaction.ask',
  'user.interaction.approve',
]);

/**
 * The question a paused run is waiting on, if it waits on one. Cancelling
 * the run closes it as declined, so its step reads as refused rather than
 * left paused under a cancelled run.
 */
async function openQuestionOf(
  redis: Parameters<typeof getStepState>[0],
  tenantId: string,
  runState: Pick<SessionHotState, 'status' | 'currentStepExecutionId'>,
): Promise<StepHotState | null> {
  if (runState.status !== 'PAUSED' || !runState.currentStepExecutionId) return null;
  const step = await getStepState(redis, tenantId, runState.currentStepExecutionId);
  if (step?.status !== 'PAUSED' || !QUESTION_OPERATIONS.has(step.operationId)) return null;
  return step;
}

export function createCancelRun(bindings: SessionOrchestratorBindings) {
  const { deps, forceCompleteInFlightStep } = bindings;
  const { redis, manifestService } = deps;

  return async function cancelRun(
    params: Parameters<SessionOrchestrator['cancelRun']>[0],
  ): Promise<{ status: SessionStatus }> {
    const now = Date.now();

    if (await isSessionCorrupt(redis, params.tenantId, params.runId)) {
      throw new Error(`Run ${params.runId} is stalled (state corrupt); clear quarantine to retry`);
    }

    const runResult = await getSessionStateSafe(redis, params.tenantId, params.runId);
    if (!runResult.ok) {
      throw new ControlConflictError('run_not_found', `Run ${params.runId} not found in Redis`);
    }
    const runState = runResult.state;

    const forceCompleted = await forceCompleteInFlightStep(
      params.tenantId,
      params.runId,
      'cancelled',
    );

    if (!forceCompleted) {
      const cancelRecoveryEvents = await buildRunStatusChangedRecoveryEvent(
        redis,
        params.tenantId,
        params.runId,
        runState.status,
        'CANCELLED',
      );

      const question = await openQuestionOf(redis, params.tenantId, runState);
      const declinedError = question ? questionDeclined({ by: 'cancellation' }) : null;

      await atomicCompleteStep(
        redis,
        params.tenantId,
        question && declinedError
          ? {
              stepExecutionId: question.stepExecutionId,
              status: 'FAILED',
              endedAt: now,
              errorRef: `inline:${Buffer.from(JSON.stringify(declinedError)).toString('base64')}`,
            }
          : { stepExecutionId: runState.currentStepExecutionId ?? params.runId },
        {
          sessionId: params.runId,
          status: 'CANCELLED',
          endedAt: now,
          ...getClearedDelegationStatePatch(),
        },
        [
          ...(question && declinedError
            ? [
                {
                  eventId: generateEventId(),
                  eventType: 'StepFailed' as const,
                  timestamp: now,
                  sessionId: params.runId,
                  stepId: question.stepId,
                  stepExecutionId: question.stepExecutionId,
                  stepType: question.stepType,
                  attempt: question.attempt,
                  metadata: {
                    errorCode: declinedError.code,
                    errorMessage: declinedError.message,
                    classification: declinedError.classification,
                    reason: 'cancelled',
                  },
                },
              ]
            : []),
          {
            eventId: generateEventId(),
            eventType: 'SessionCancelled',
            timestamp: now,
            sessionId: params.runId,
          },
        ],
        undefined,
        cancelRecoveryEvents,
      );

      await markRunInactive(redis, params.tenantId, params.runId).catch(() => {});

      manifestService?.updateStatus(params.runId, params.tenantId, 'CANCELLED');
    }

    if (runState.waitingForChildSessionIds?.length) {
      for (const childId of runState.waitingForChildSessionIds) {
        try {
          await addControlMessage(redis, {
            messageVersion: 1,
            type: 'cancel_run',
            tenantId: params.tenantId,
            runId: childId as SessionId,
            traceId: (runState.traceId ?? crypto.randomUUID()) as TraceId,
            idempotencyKey: `cancel-cascade:${params.runId}:${childId}` as IdempotencyKey,
            requestedAtMs: Date.now(),
          });
        } catch (cancelErr) {
          logOrchestratorError(
            `[cancelRun] Failed to cascade cancel to child ${childId}:`,
            cancelErr,
            { tenantId: params.tenantId, runId: params.runId, childId },
          );
        }
      }
      getOrchestratorLogger().debug(
        `[cancelRun] Cascaded cancel to ${String(runState.waitingForChildSessionIds.length)} ` +
          `child run(s) of parent ${params.runId}`,
      );
    }

    if (runState.parentSessionId) {
      try {
        await enqueuePendingAndReconcile({
          redis,
          tenantId: params.tenantId,
          childRunId: params.runId,
          reason: 'cancelRun',
          ...(runState.parentStepExecutionId
            ? {
                parentRunId: runState.parentSessionId,
                parentStepExecutionId: runState.parentStepExecutionId,
              }
            : {}),
          childError: {
            code: 'SUBFLOW_CANCELLED',
            message: 'Sub-agent run was cancelled',
            classification: 'cancelled',
            retryable: false,
          },
        });
      } catch (resumeErr) {
        if (isDelegationUpsertFailure(resumeErr)) throw resumeErr;
        logOrchestratorError(
          `[cancelRun] Failed to resume parent after child ${params.runId} cancelled:`,
          resumeErr,
          { tenantId: params.tenantId, runId: params.runId },
        );
      }
    }

    return { status: 'CANCELLED' as SessionStatus };
  };
}
