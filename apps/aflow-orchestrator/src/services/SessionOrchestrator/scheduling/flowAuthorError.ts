import {
  OutputMappingError,
  RefStateRoutingError,
  UnreadOutputRoutingError,
} from '../helpers/runtimeState.js';
import { logOrchestratorError } from '../../../lib/orchestratorLogger.js';

export type FlowAuthorError = OutputMappingError | RefStateRoutingError | UnreadOutputRoutingError;

export function isFlowAuthorError(err: unknown): err is FlowAuthorError {
  return (
    err instanceof OutputMappingError ||
    err instanceof RefStateRoutingError ||
    err instanceof UnreadOutputRoutingError
  );
}

/** A flow-author error fails the run under its own code, logged once here. */
export function logFlowAuthorError(
  err: FlowAuthorError,
  ctx: { tenantId: string; sessionId: string; stepExecutionId: string },
): void {
  logOrchestratorError(
    err instanceof OutputMappingError
      ? `[SessionOrchestrator] Output mapping failed for run ${ctx.sessionId}`
      : `[SessionOrchestrator] Could not read a value a transition condition reads for run ${ctx.sessionId}`,
    err,
    {
      tenantId: ctx.tenantId,
      sessionId: ctx.sessionId,
      stepExecutionId: ctx.stepExecutionId,
      stepId: err.stepId,
    },
  );
}
