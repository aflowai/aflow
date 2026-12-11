import { type StepDefinition, type StepId, resolveNextStep } from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import { refStateRoutingError, transitionConditionContext } from '../helpers/runtimeState.js';
import { getOrchestratorLogger, logOrchestratorError } from '../../../lib/orchestratorLogger.js';

interface FailedStepRef {
  tenantId: string;
  sessionId?: string | undefined;
  stepExecutionId: string;
  stepId: string;
}

/**
 * The step a failed step's onFailure route leads to, or null when the run
 * fails. A `when` that reads a state variable held by reference throws,
 * because the value would read as missing and the route may take the wrong branch.
 */
export function resolveFailureNextStep(
  result: FailedStepRef,
  stepDef: StepDefinition,
  runtimeState: SessionHotState['runtimeState'],
): StepId | null {
  const unroutable = refStateRoutingError(result.stepId, stepDef.onFailure.next, runtimeState);
  if (unroutable) {
    logOrchestratorError(
      '[SessionOrchestrator] Could not read a value a transition condition reads',
      unroutable,
      {
        tenantId: result.tenantId,
        sessionId: result.sessionId,
        stepExecutionId: result.stepExecutionId,
        stepId: result.stepId,
      },
    );
    throw unroutable;
  }
  const next = resolveNextStep(
    stepDef,
    'failure',
    transitionConditionContext(runtimeState, undefined),
  );
  // Guard against accidental self-loops (e.g. ai-1 -> ai-1) which can cause
  // infinite rescheduling on persistent failures.
  if (next === result.stepId) {
    getOrchestratorLogger().warn(
      `Step ${result.stepId} onFailure resolved to itself; treating as terminal failure`,
    );
    return null;
  }
  return next;
}
