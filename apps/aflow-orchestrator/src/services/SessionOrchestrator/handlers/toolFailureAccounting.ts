import type { SessionHotState } from '@aflow/redis';
import { isDraftRepair } from '@aflow/schemas';
import { readInlineVar, writeInlineVar } from '../helpers/runtimeState.js';

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

export const MAX_CONSECUTIVE_TOOL_FAILURES = 5;
export const MAX_TOTAL_TOOL_FAILURES = 12;

interface VarMeta {
  nowMs: number;
  stepExecutionId: string;
  stepId: string;
}

export function toolFailureVarKeys(agentStepId: string): {
  consecutive: string;
  messages: string;
  live: string;
} {
  return {
    consecutive: `ai.agent.toolFailures.${agentStepId}`,
    messages: `ai.agent.toolFailureMessages.${agentStepId}`,
    live: `ai.agent.toolLiveFailures.${agentStepId}`,
  };
}

/**
 * Charges one failure of `toolId` to the agent step's counters and returns the
 * variables with all three written.
 *
 * The consecutive counter restarts at 1 when the error's first 500 chars change,
 * so distinct validation errors (an agent making progress) never reach its cap.
 * The live counter catches cycling between distinct errors (A→B→A→B…), which
 * the consecutive counter cannot see. A submission on a later draft that fails
 * on strictly fewer counts is converging, so it is not charged. That exemption
 * holds only inside a failure streak. The first failure after a success always
 * counts, because the stored message it would compare against predates the reset.
 */
export function recordToolFailure(
  runtimeState: RuntimeState,
  agentStepId: string,
  toolId: string,
  errorMessage: string,
  meta: VarMeta,
): Record<string, unknown> {
  const keys = toolFailureVarKeys(agentStepId);
  const consecutive = {
    ...readInlineVar<Record<string, number>>(runtimeState, keys.consecutive, {}),
  };
  const messages = { ...readInlineVar<Record<string, string>>(runtimeState, keys.messages, {}) };
  const live = { ...readInlineVar<Record<string, number>>(runtimeState, keys.live, {}) };

  const prevMessage = messages[toolId];
  const currentMessage = errorMessage.slice(0, 500);
  const isNewError = prevMessage !== undefined && prevMessage !== currentMessage;
  consecutive[toolId] = isNewError ? 1 : (consecutive[toolId] ?? 0) + 1;
  messages[toolId] = currentMessage;
  const inFailureStreak = (live[toolId] ?? 0) > 0;
  if (!inFailureStreak || !isDraftRepair(prevMessage, currentMessage)) {
    live[toolId] = (live[toolId] ?? 0) + 1;
  }

  const variables = { ...runtimeState.variables };
  writeInlineVar(variables, keys.consecutive, consecutive, meta);
  writeInlineVar(variables, keys.messages, messages, meta);
  writeInlineVar(variables, keys.live, live, meta);
  return variables;
}

/**
 * Clears both of `toolId`'s failure counters after it succeeds, because a
 * failure a later success has recovered is no longer a live fault. The last
 * error message stays for diagnostics. Returns null when there was nothing to clear.
 */
export function recordToolSuccess(
  runtimeState: RuntimeState,
  agentStepId: string,
  toolId: string,
  meta: VarMeta,
): Record<string, unknown> | null {
  const keys = toolFailureVarKeys(agentStepId);
  let variables: Record<string, unknown> | null = null;
  for (const key of [keys.consecutive, keys.live]) {
    const counts = readInlineVar<Record<string, number>>(runtimeState, key, {});
    if ((counts[toolId] ?? 0) <= 0) continue;
    const cleared = { ...counts };
    delete cleared[toolId];
    variables ??= { ...runtimeState.variables };
    writeInlineVar(variables, key, cleared, meta);
  }
  return variables;
}

export interface ToolOverFailureCap {
  toolId: string;
  consecutive: number;
  /** Failures since the tool's last success. */
  live: number;
}

/** The requested tools whose counters have reached either cap. */
export function toolsOverFailureCap(
  runtimeState: RuntimeState,
  agentStepId: string,
  toolIds: readonly string[],
): ToolOverFailureCap[] {
  const keys = toolFailureVarKeys(agentStepId);
  const consecutive = readInlineVar<Record<string, number>>(runtimeState, keys.consecutive, {});
  const live = readInlineVar<Record<string, number>>(runtimeState, keys.live, {});
  return toolIds
    .map((toolId) => ({
      toolId,
      consecutive: consecutive[toolId] ?? 0,
      live: live[toolId] ?? 0,
    }))
    .filter(
      (t) => t.consecutive >= MAX_CONSECUTIVE_TOOL_FAILURES || t.live >= MAX_TOTAL_TOOL_FAILURES,
    );
}
