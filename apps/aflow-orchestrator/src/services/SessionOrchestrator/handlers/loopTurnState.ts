import type { SessionHotState } from '@aflow/redis';
import { getVariableVersion, readInlineVar, writeInlineVar } from '../helpers/runtimeState.js';
import {
  CATALOG_PROMOTE_OPERATION_ID,
  evaluateLoopTurn,
  loopVarKeys,
  type LoopTurnVerdict,
  type ResolveCallOperation,
  type SignatureCall,
} from './callSignature.js';

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

export interface LoopTurnStateUpdate {
  verdict: LoopTurnVerdict;
  /** The step's variables with both windows and each rule's pending warning written. */
  variables: Record<string, unknown>;
  /** One log entry per warning a rule wrote this turn. */
  warningLogs: Array<{ label: string; detail: string }>;
}

/**
 * Runs both loop rules over one agent turn's calls and writes what they
 * leave for the next turn. Each rule owns its own warning variable, so a
 * turn that trips one rule leaves the other rule's warning cleared.
 * `surface` is the turn's tool ids, when the turn stored them.
 */
export function applyLoopTurn(
  runtimeState: RuntimeState,
  stepId: string,
  calls: readonly SignatureCall[],
  resolveOperation: ResolveCallOperation,
  meta: { nowMs: number; stepExecutionId: string },
  surface?: readonly string[],
): LoopTurnStateUpdate {
  const keys = loopVarKeys(stepId);
  const verdict = evaluateLoopTurn(
    {
      recentSignatures: readInlineVar(runtimeState, keys.recentSignatures, [] as string[]),
      recentReadTargets: readInlineVar(runtimeState, keys.recentReadTargets, [] as string[][]),
    },
    calls,
    resolveOperation,
    surface?.includes(CATALOG_PROMOTE_OPERATION_ID) === true,
    surface,
  );
  const varMeta = { ...meta, stepId };
  const variables = { ...runtimeState.variables };
  // The finding a pause or a retry left was read on the turn that made these calls.
  delete variables[keys.finding];
  writeInlineVar(variables, keys.recentSignatures, verdict.state.recentSignatures, {
    ...varMeta,
    version: verdict.state.recentSignatures.length,
  });
  writeInlineVar(variables, keys.recentReadTargets, verdict.state.recentReadTargets, {
    ...varMeta,
    version: verdict.state.recentReadTargets.length,
  });
  const warningLogs: LoopTurnStateUpdate['warningLogs'] = [];
  const ruleWarnings = [
    { varKey: keys.identicalCallWarning, logLabel: 'Loop warning', logged: verdict.identicalCall },
    {
      varKey: keys.sameTargetWarning,
      logLabel: 'Same-target read warning',
      logged: verdict.sameTarget,
    },
  ];
  for (const { varKey, logLabel, logged } of ruleWarnings) {
    delete variables[varKey];
    if (logged === undefined) continue;
    writeInlineVar(variables, varKey, logged.warning, {
      ...varMeta,
      version: getVariableVersion(runtimeState.variables[varKey]) + 1,
    });
    warningLogs.push({ label: logLabel, detail: logged.logDetail });
  }
  return { verdict, variables, warningLogs };
}

/**
 * The step's variables with both loop windows and warnings cleared, and the
 * guard's finding written for the next turn when one is given. A pause or a
 * retry after a loop stop goes through this. Without it the next read counts against the same
 * window, and the guard stops the agent before the model can act on the
 * person's message.
 */
export function restartLoopWindows(
  variables: Record<string, unknown>,
  stepId: string,
  findingForModel: string | undefined,
  meta: { nowMs: number; stepExecutionId: string },
): Record<string, unknown> {
  const keys = loopVarKeys(stepId);
  const restarted = { ...variables };
  delete restarted[keys.recentSignatures];
  delete restarted[keys.recentReadTargets];
  delete restarted[keys.identicalCallWarning];
  delete restarted[keys.sameTargetWarning];
  delete restarted[keys.finding];
  if (findingForModel === undefined) return restarted;
  writeInlineVar(restarted, keys.finding, findingForModel, {
    ...meta,
    stepId,
    version: getVariableVersion(variables[keys.finding]) + 1,
  });
  return restarted;
}
