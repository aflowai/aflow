/**
 * Success-edge routing for applyStepSucceeded, and the record it writes when
 * no success edge can be resolved.
 */
import type { StepId, StepDefinition, TransitionConditionContext } from '@aflow/schemas';
import { resolveNextStep } from '@aflow/schemas';
import type { SessionEvent } from '@aflow/redis';
import { atomicCompleteStep } from '@aflow/redis';
import { buildStepCompletedRecoveryEvents } from '../helpers/recoveryEmitter.js';
import { accumulateUsageSummary, unroutableEdgeError } from '../helpers/runtimeState.js';
import type { StepOutputRead } from './succeededToolResult.js';
import { simulatedFulfillmentEventMeta } from '../../simulatedStepMarking.js';
import type { ApplyStepSucceededParams } from './applyStepSucceeded.js';

/**
 * Resolve the success edge of the step in `params.result`.
 *
 * An unread output or a state variable held by reference would read as
 * missing in a `when`. The run fails rather than take a branch the real
 * value may contradict. The step itself succeeded, so its success is
 * recorded first. applyResult logs the error once, fails the run and routes
 * it to its harness.
 */
export async function routeStepSuccess(
  params: ApplyStepSucceededParams,
  outputRead: StepOutputRead,
  conditionContext: TransitionConditionContext,
): Promise<StepId | null> {
  const { result, agentDef, currentRuntimeState } = params;
  const routingStepDef = agentDef.steps.find((s) => s.stepId === result.stepId);
  const unroutable = unroutableEdgeError(
    result.stepId,
    routingStepDef?.onSuccess.next,
    currentRuntimeState,
    conditionContext,
    outputRead.readError !== undefined ? { cause: outputRead.readError } : null,
  );
  if (unroutable) {
    await recordUnroutedStepSuccess(params, outputRead.presentation);
    throw unroutable;
  }
  return resolveNextStep(
    routingStepDef ??
      ({ onSuccess: { next: [] }, onFailure: { next: [] } } as unknown as StepDefinition),
    'success',
    conditionContext,
  );
}

/**
 * Record the success of a step whose success route cannot be resolved. The
 * run status is left to the caller, which fails the run on the routing error.
 * No output mapping runs, because the run ends here.
 */
async function recordUnroutedStepSuccess(
  params: ApplyStepSucceededParams,
  presentation: StepOutputRead['presentation'],
): Promise<void> {
  const { redis, result, runHotState, stepDef, stepUpdates } = params;
  const stepUsage = result.usage ?? undefined;
  const stepSucceededEvent: SessionEvent = {
    eventId: crypto.randomUUID(),
    eventType: 'StepSucceeded',
    timestamp: result.nowMs,
    sessionId: result.sessionId,
    stepId: result.stepId,
    stepExecutionId: result.stepExecutionId,
    stepType: result.stepType,
    attempt: result.attempt,
    outputRef: result.outputRef ?? undefined,
    usage: stepUsage,
    ...(presentation ? { presentation } : {}),
    metadata: {
      stepName: stepDef?.name ?? result.stepId,
      operationId: stepDef?.operation ?? result.operationId,
      ...(stepUsage ? { costJson: stepUsage } : {}),
      ...simulatedFulfillmentEventMeta(result.simulatedFulfillment),
    },
  };
  const recoveryEvents = await buildStepCompletedRecoveryEvents(
    redis,
    result.tenantId,
    result.sessionId,
    result.stepExecutionId,
    'SUCCEEDED',
    { outputRef: result.outputRef },
  );
  await atomicCompleteStep(
    redis,
    result.tenantId,
    stepUpdates,
    {
      sessionId: result.sessionId,
      usageSummary: accumulateUsageSummary(runHotState.usageSummary, stepUsage),
    },
    stepSucceededEvent,
    undefined,
    recoveryEvents,
  );
  try {
    const { forwardEventToParent } = await import('./forwardChildEvent.js');
    await forwardEventToParent(redis, result.tenantId, result.sessionId, stepSucceededEvent);
  } catch {
    // Best-effort forwarding
  }
}
