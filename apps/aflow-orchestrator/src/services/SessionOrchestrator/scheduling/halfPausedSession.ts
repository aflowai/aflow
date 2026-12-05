import type { Redis } from 'ioredis';
import {
  HALF_PAUSED_SESSION_GRACE_MS,
  pauseHalfPausedSession,
  readSessionEventEntriesBefore,
  refreshStepStallCandidate,
  type SessionEvent,
  type SessionHotState,
  type StepHotState,
} from '@aflow/redis';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';
import { buildRunStatusChangedRecoveryEvent } from '../helpers/recoveryEmitter.js';
import { generateEventId } from '../helpers/ids.js';
import {
  routeSessionPauseToSubscribers,
  type PauseRoutingDeps,
} from '../handlers/pausedSessionRouting.js';

/**
 * How far back the turn's own events are looked for. A half-paused session
 * has written at most a resume since the pause, so they are near the end.
 */
const PAUSE_EVENT_LOOKBACK = 50;

/** What the pause carried that a resume reads again: its contract and its prompt. */
const PAUSE_METADATA_KEPT = [
  'stepName',
  'operationId',
  'pauseReason',
  'pauseType',
  'missingVariables',
  'prompt',
  'resumeSchema',
  'responseOptions',
] as const;

export type HalfPausedOutcome = 'repaired' | 'not_yet' | 'not_half_paused';

interface PauseForInputRecord {
  /** The SessionPaused event the turn's own pause wrote, where the stream still holds it. */
  paused: SessionEvent | undefined;
}

/**
 * The turn's own record that it decided pause_for_input, read from the session
 * event stream: the StepSucceeded event the pause wrote for this step names the
 * decision, and the SessionPaused event beside it carries the resume contract.
 */
async function readPauseForInput(
  redis: Redis,
  tenantId: string,
  sessionId: string,
  stepExecutionId: string,
): Promise<PauseForInputRecord | null> {
  const { entries } = await readSessionEventEntriesBefore(
    redis,
    tenantId,
    sessionId,
    null,
    PAUSE_EVENT_LOOKBACK,
  );
  let decided = false;
  let paused: SessionEvent | undefined;
  for (const { event } of entries) {
    if (event.stepExecutionId !== stepExecutionId) continue;
    if (event.eventType === 'StepSucceeded') {
      decided = event.metadata?.['agentAction'] === 'pause_for_input';
    } else if (event.eventType === 'SessionPaused') {
      paused = event;
    }
  }
  return decided ? { paused } : null;
}

/**
 * Settle a stall candidate whose current step is no longer in flight, where the
 * session is half-paused: RUNNING with a pause type set, over an agent turn
 * that SUCCEEDED having decided pause_for_input. No resume accepts that shape,
 * no interrupt finds a step to complete, and no step write will arm it again,
 * so it is moved back to PAUSED with the pause's own contract.
 *
 * Only that shape is touched. Anything else answers `not_half_paused` and the
 * caller drops the candidate as before. A session written within the grace
 * answers `not_yet` and is looked at again once the grace has passed, because
 * a resume that is still scheduling the next turn looks the same. The write
 * itself compares the shape and `lastUpdatedAt` again, so a turn scheduled
 * between this read and the write is never overwritten.
 */
export async function settleHalfPausedSession(
  deps: PauseRoutingDeps,
  state: SessionHotState,
  step: StepHotState,
  nowMs: number,
): Promise<HalfPausedOutcome> {
  const { redis } = deps;
  if (state.status !== 'RUNNING' || !state.pauseType) return 'not_half_paused';
  if (state.currentStepExecutionId !== step.stepExecutionId) return 'not_half_paused';
  if (step.status !== 'SUCCEEDED' || step.operationId !== 'ai.agent.turn') {
    return 'not_half_paused';
  }

  const { tenantId, sessionId } = state;
  const record = await readPauseForInput(redis, tenantId, sessionId, step.stepExecutionId);
  if (!record) return 'not_half_paused';

  const graceEndsAtMs = state.lastUpdatedAt + HALF_PAUSED_SESSION_GRACE_MS;
  if (nowMs < graceEndsAtMs) {
    await refreshStepStallCandidate(redis, tenantId, sessionId, graceEndsAtMs);
    return 'not_yet';
  }

  const requestedInputRef = record.paused?.requestedInputRef ?? state.requestedInputRef;
  const runUpdates = {
    status: 'PAUSED' as const,
    pauseReason: 'input_required',
    ...(requestedInputRef ? { requestedInputRef } : {}),
  };

  const pausedMetadata = record.paused?.metadata ?? {};
  const keptMetadata: Record<string, unknown> = {};
  for (const key of PAUSE_METADATA_KEPT) {
    if (pausedMetadata[key] !== undefined) keptMetadata[key] = pausedMetadata[key];
  }
  const event: SessionEvent = {
    eventId: generateEventId(),
    eventType: 'SessionPaused',
    timestamp: nowMs,
    sessionId,
    stepId: step.stepId,
    stepExecutionId: step.stepExecutionId,
    stepType: step.stepType,
    attempt: step.attempt,
    ...(requestedInputRef ? { requestedInputRef } : {}),
    metadata: {
      pauseReason: 'input_required',
      pauseType: state.pauseType,
      ...keptMetadata,
      repairedHalfPausedSession: true,
    },
  };

  const recoveryEvents = await buildRunStatusChangedRecoveryEvent(
    redis,
    tenantId,
    sessionId,
    'RUNNING',
    'PAUSED',
    { runStatePatch: runUpdates },
  );

  const repaired = await pauseHalfPausedSession(
    redis,
    tenantId,
    sessionId,
    { stepExecutionId: step.stepExecutionId, lastUpdatedAt: state.lastUpdatedAt },
    runUpdates,
    event,
    recoveryEvents,
  );
  if (!repaired) return 'not_half_paused';

  deps.manifestService?.updateStatus(sessionId, tenantId, 'PAUSED');
  // A delegated child or a workflow-task runner has someone waiting on this
  // pause, and the resume that died has told them it was answered.
  await routeSessionPauseToSubscribers(deps, {
    tenantId,
    runId: sessionId,
    traceId: state.traceId,
    contractRef: requestedInputRef ?? null,
    pauseReason: 'Session was waiting for input',
    // Both sweeps proceed whatever this throws, so nothing would redeliver it.
    replayCarriesRetry: false,
  });

  getOrchestratorLogger().warn(
    `[watchdog] Paused half-paused session ${sessionId}: it was RUNNING with pauseType ` +
      `${state.pauseType} over agent turn ${step.stepId}, which had already decided pause_for_input`,
    { tenantId, sessionId, stepExecutionId: step.stepExecutionId },
  );
  return 'repaired';
}
