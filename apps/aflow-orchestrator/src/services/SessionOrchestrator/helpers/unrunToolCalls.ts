/**
 * The results of tool calls an agent asked for that never ran, because the
 * session stopped before dispatch. The executor recorded each call in the
 * conversation when the turn ended, so each needs a result. The next turn of
 * that step delivers them ahead of anything else it receives, so the
 * conversation never holds an unanswered call.
 */
import type { AgentToolError, AgentTurnDecision } from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import type { ToolResultSummary } from '../types.js';
import { readInlineVar } from './runtimeState.js';

export function unrunToolResultsVarKey(stepId: string): string {
  return `ai.agent.unrunToolResults.${stepId}`;
}

/**
 * One FAILED result for each call the decision asked for, under the id the
 * executor recorded the call with (`conversationStateStore.recordAssistantResponse`).
 */
export function unrunToolResults(
  decision: AgentTurnDecision,
  turnStepExecutionId: string,
  error: AgentToolError,
): ToolResultSummary[] {
  const toolIds =
    decision.action === 'invoke_step'
      ? [decision.toolId]
      : decision.action === 'invoke_steps'
        ? decision.calls.map((call) => call.toolId)
        : [];
  const compactId = turnStepExecutionId.replaceAll('-', '');
  return toolIds.map((toolId, i) => ({
    toolCallId: `${compactId}_${String(i)}`,
    toolId,
    name: toolId,
    status: 'FAILED' as const,
    error,
  }));
}

export function readUnrunToolResults(
  runtimeState: SessionHotState['runtimeState'] | undefined,
  stepId: string,
): ToolResultSummary[] {
  if (!runtimeState) return [];
  return readInlineVar<ToolResultSummary[]>(runtimeState, unrunToolResultsVarKey(stepId), []);
}
