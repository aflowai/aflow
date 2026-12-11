import { type StepDefinition, type StepId, resolveNextStep } from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import {
  RefStateRoutingError,
  transitionConditionContext,
  unroutableEdgeError,
} from '../helpers/runtimeState.js';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

/**
 * The step a failed step's onFailure route leads to, or null when the run
 * fails. A `when` the route reaches that reads a state variable held by
 * reference returns its error instead, because the value would read as missing and the route may
 * take the wrong branch. The caller fails the run on it.
 */
export function resolveFailureNextStep(
  result: { stepId: string },
  stepDef: StepDefinition,
  runtimeState: SessionHotState['runtimeState'],
): StepId | null | RefStateRoutingError {
  const context = transitionConditionContext(runtimeState, undefined);
  const unroutable = unroutableEdgeError(
    result.stepId,
    stepDef.onFailure.next,
    runtimeState,
    context,
  );
  if (unroutable instanceof RefStateRoutingError) return unroutable;
  const next = resolveNextStep(stepDef, 'failure', context);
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
