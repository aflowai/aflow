import type { StepDefinition } from '@aflow/schemas';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

/**
 * Merge the dynamic steps (from agent.control.run_step) held in Redis hot
 * state into the agent definition. They are not persisted to Postgres, so
 * every result is processed with them injected again. A dynamic entry may
 * override a static step (e.g. run_step's patched onSuccess routing to a
 * dynamic step).
 */
export function mergeDynamicSteps(
  agentDef: { steps: StepDefinition[] },
  dynamicStepsJson: string | undefined,
  ctx: { tenantId: string; sessionId: string },
): void {
  if (!dynamicStepsJson) return;
  try {
    const dynamicSteps = JSON.parse(dynamicStepsJson) as StepDefinition[];
    for (const ds of dynamicSteps) {
      const existingIdx = agentDef.steps.findIndex((s) => s.stepId === ds.stepId);
      if (existingIdx >= 0) {
        agentDef.steps[existingIdx] = ds;
      } else {
        agentDef.steps.push(ds);
      }
    }
  } catch {
    getOrchestratorLogger().debug('[SessionOrchestrator] Failed to parse dynamicSteps from Redis', {
      tenantId: ctx.tenantId,
      sessionId: ctx.sessionId,
    });
  }
}
