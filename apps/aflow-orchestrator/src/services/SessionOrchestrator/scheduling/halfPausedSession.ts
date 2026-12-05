import type { Redis } from 'ioredis';
import {
  HALF_PAUSED_SESSION_GRACE_MS,
  pauseHalfPausedSession,
  readSessionEventEntriesBefore,
  armStrandedHalfPausedSessionLook,
  getSessionState,
  getStepState,
  readActiveRuns,
  refreshHalfPausedSessionLook,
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

/**
 * `not_repaired` is a read that saw the shape and a write whose compare
 * failed: the session moved on in between, so its candidate belongs to that
 * move and the caller leaves it where it is.
 */
export type HalfPausedOutcome = 'repaired' | 'not_yet' | 'not_half_paused' | 'not_repaired';

/** The watchdog's look at the session: the candidate score it peeked, and when. */
export interface HalfPausedLook {
  dueAtMs: number;
  nowMs: number;
}

interface PauseForInputRecord {
  /** The SessionPaused event the turn's own pause wrote, where the stream still holds it. */
  paused: SessionEvent | undefined;
}

/**
 * The decisions whose turn pauses the session for input. An assistant turn that
 * decides `complete` pauses through the same `waitForInput` write as one that
 * decides `pause_for_input`, so a resume that dies over either leaves the same
 * shape. A subagent's `complete` ends its session or schedules a successor, so
 * it never leaves a RUNNING session over its finished turn.
 */
const INPUT_PAUSING_DECISIONS: ReadonlySet<unknown> = new Set(['pause_for_input', 'complete']);

/**
 * The turn's own record that it paused for input, read from the session event
 * stream: the StepSucceeded event the pause wrote for this step names the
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
      decided = INPUT_PAUSING_DECISIONS.has(event.metadata?.['agentAction']);
    } else if (event.eventType === 'SessionPaused') {
      paused = event;
    }
  }
  return decided ? { paused } : null;
}

/**
 * RUNNING with a pause type set, over a current step that is an agent turn
 * which has already SUCCEEDED. The turn's own decision is read separately.
 */
function hasHalfPausedShape(state: SessionHotState, step: StepHotState): boolean {
  if (state.status !== 'RUNNING' || !state.pauseType) return false;
  if (state.currentStepExecutionId !== step.stepExecutionId) return false;
  return step.status === 'SUCCEEDED' && step.operationId === 'ai.agent.turn';
}

/** How many active runs the acquisition scan reads at once. */
const STRANDED_SCAN_CONCURRENCY = 50;

/**
 * Find half-paused sessions by their shape and arm a look at each one the stall
 * index does not already hold.
 *
 * A session can be half-paused with no candidate at all: one stranded before
 * the resume armed a look, or one whose candidate a sweep dropped. Nothing
 * writes such a session again, so the index never finds it. A paused session
 * keeps its active-run membership, and a resume does not touch it, so the
 * active runs of a shard hold every one of them. It runs on each shard this
 * instance acquires, at boot or later. Each one found is only armed. The
 * repair runs through the ordinary candidate pass, with its own shape check
 * and compare-and-set.
 *
 * Throws when the active runs cannot be read, so the caller retries the scan
 * rather than taking an unread shard for one with nothing stranded.
 */
export async function armStrandedHalfPausedSessions(
  redis: Redis,
  shardIds: readonly number[] | undefined,
): Promise<number> {
  const runs = await readActiveRuns(redis, shardIds);
  let armed = 0;
  for (let i = 0; i < runs.length; i += STRANDED_SCAN_CONCURRENCY) {
    const looks = await Promise.all(
      runs.slice(i, i + STRANDED_SCAN_CONCURRENCY).map(async ({ tenantId, runId }) => {
        const state = await getSessionState(redis, tenantId, runId);
        if (state?.status !== 'RUNNING' || !state.pauseType || !state.currentStepExecutionId) {
          return false;
        }
        const step = await getStepState(redis, tenantId, state.currentStepExecutionId);
        if (!step || !hasHalfPausedShape(state, step)) return false;
        const record = await readPauseForInput(redis, tenantId, runId, step.stepExecutionId);
        if (!record) return false;
        return armStrandedHalfPausedSessionLook(redis, tenantId, runId, state.lastUpdatedAt);
      }),
    );
    armed += looks.filter(Boolean).length;
  }
  return armed;
}

/**
 * Settle a stall candidate whose current step is no longer in flight, where the
 * session is half-paused: RUNNING with a pause type set, over an agent turn
 * that SUCCEEDED having paused for input, by deciding pause_for_input or
 * complete. No resume accepts that shape,
 * no interrupt finds a step to complete, and no step write will arm it again,
 * so it is moved back to PAUSED with the pause's own contract.
 *
 * Only that shape is touched. Anything else answers `not_half_paused` and the
 * caller drops the candidate as before. A session written within the grace
 * answers `not_yet` and is looked at again once the grace has passed, because
 * a resume that is still scheduling the next turn looks the same.
 *
 * The write compares the shape again inside the script that writes, together
 * with the current step, `lastUpdatedAt` and the candidate score this look
 * peeked. A resume that lands between this read and the write fails that
 * compare, and the answer is `not_repaired`: no event is appended and the
 * candidate is not removed.
 */
export async function settleHalfPausedSession(
  deps: PauseRoutingDeps,
  state: SessionHotState,
  step: StepHotState,
  look: HalfPausedLook,
): Promise<HalfPausedOutcome> {
  const { redis } = deps;
  const { nowMs } = look;
  if (!hasHalfPausedShape(state, step)) return 'not_half_paused';

  const { tenantId, sessionId } = state;
  const record = await readPauseForInput(redis, tenantId, sessionId, step.stepExecutionId);
  if (!record) return 'not_half_paused';

  const graceEndsAtMs = state.lastUpdatedAt + HALF_PAUSED_SESSION_GRACE_MS;
  if (nowMs < graceEndsAtMs) {
    await refreshHalfPausedSessionLook(
      redis,
      tenantId,
      sessionId,
      {
        stepExecutionId: step.stepExecutionId,
        lastUpdatedAt: state.lastUpdatedAt,
        candidateDueAtMs: look.dueAtMs,
      },
      graceEndsAtMs,
    );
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
    {
      stepExecutionId: step.stepExecutionId,
      currentStepId: state.currentStepId,
      lastUpdatedAt: state.lastUpdatedAt,
      candidateDueAtMs: look.dueAtMs,
    },
    runUpdates,
    event,
    recoveryEvents,
  );
  if (!repaired) {
    getOrchestratorLogger().info(
      `[watchdog] Did not repair half-paused session ${sessionId}: it changed after it was read`,
      { tenantId, sessionId, stepExecutionId: step.stepExecutionId },
    );
    return 'not_repaired';
  }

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
      `${state.pauseType} over agent turn ${step.stepId}, which had already paused for input`,
    { tenantId, sessionId, stepExecutionId: step.stepExecutionId },
  );
  return 'repaired';
}
