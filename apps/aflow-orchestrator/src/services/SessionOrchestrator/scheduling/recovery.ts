import {
  type TenantId,
  type SessionId,
  type StepExecutionId,
  type StepId,
  type OperationId,
  type IdempotencyKey,
  type TraceId,
  type StepType,
  type StepResultMessage,
} from '@aflow/schemas';
import {
  peekDueStepStallCandidates,
  refreshStepStallCandidate,
  dropStepStallCandidate,
  stepStallNextCheckAtMs,
  getSessionState,
  getStepState,
  getStepInFlight,
  getShardTimer,
  hasAvailableExecutor,
  updateSessionState,
} from '@aflow/redis';
import type { Redis } from 'ioredis';
import { backgroundTaskControlPlane } from '@aflow/schemas';
import { getOrchestratorLogger, logOrchestratorError } from '../../../lib/orchestratorLogger.js';
import type { SessionOrchestratorBindings } from '../lifecycle/context.js';
import { classifyStepCompletionPath } from './stepCompletionPath.js';
import { rearmExecutorWait } from './executorWait.js';
import { armStrandedHalfPausedSessions, settleHalfPausedSession } from './halfPausedSession.js';

// Resolved per run rather than at module load, so the process's installed
// control plane — operator overrides included — is the one consulted.
const orphanRecoveryRuntime = () =>
  backgroundTaskControlPlane().resolve('orchestrator.orphan_recovery');

/** The delay before the first retry of a failed acquisition scan. */
export const HALF_PAUSED_SCAN_RETRY_BASE_MS = 5_000;
/** The longest delay between two retries of a failed acquisition scan. */
export const HALF_PAUSED_SCAN_RETRY_MAX_MS = 5 * 60_000;

export interface HalfPausedAcquisitionScanOptions {
  /** Whether this instance still owns the shard. A retry scans only shards it owns. */
  ownsShard: (shardId: number) => boolean;
  /** Runs `run` once `delayMs` has passed. Defaults to an unref'd timer. */
  schedule?: (run: () => void, delayMs: number) => void;
}

function scheduleUnref(run: () => void, delayMs: number): void {
  setTimeout(run, delayMs).unref();
}

/**
 * Arm a look at each half-paused session on shards this instance has just
 * acquired, at boot or at any later acquisition.
 *
 * The shard-acquisition hook calls it once shard recovery has rewritten the
 * shards' hot state. Boot acquires before orphan recovery peeks the index, so a
 * session armed at boot is due in that pass. A shard acquired later is repaired
 * by the stall watchdog's next pass.
 *
 * A failed scan answers 0 and never fails the acquisition. Ownership may never
 * change again, so no later acquisition would scan those shards. They are
 * scanned again with backoff while this instance owns them, until a scan
 * succeeds. A scan arms only what the index lacks, so a repeated one is
 * idempotent.
 */
export function createHalfPausedAcquisitionScan(
  redis: Redis,
  options: HalfPausedAcquisitionScanOptions,
): (shardIds: readonly number[]) => Promise<number> {
  const { ownsShard, schedule = scheduleUnref } = options;
  const owed = new Set<number>();
  let failedRetries = 0;
  let retryArmed = false;

  async function scan(shardIds: readonly number[]): Promise<number | null> {
    try {
      const armed = await armStrandedHalfPausedSessions(redis, shardIds);
      if (armed > 0) {
        getOrchestratorLogger().info(
          `[orphan-recovery] Armed ${String(armed)} half-paused sessions no stall candidate pointed at, on ${String(shardIds.length)} acquired shards`,
        );
      }
      for (const shardId of shardIds) owed.delete(shardId);
      return armed;
    } catch (err) {
      for (const shardId of shardIds) owed.add(shardId);
      logOrchestratorError('[orphan-recovery] Half-paused session scan failed', err, {
        component: 'orphan-recovery',
        shards: shardIds.join(','),
      });
      return null;
    }
  }

  function armRetry(): void {
    if (retryArmed) return;
    retryArmed = true;
    const delayMs = Math.min(
      HALF_PAUSED_SCAN_RETRY_BASE_MS * 2 ** failedRetries,
      HALF_PAUSED_SCAN_RETRY_MAX_MS,
    );
    schedule(() => {
      retryArmed = false;
      void retry();
    }, delayMs);
  }

  async function retry(): Promise<void> {
    for (const shardId of owed) if (!ownsShard(shardId)) owed.delete(shardId);
    if (owed.size === 0 || orphanRecoveryRuntime().mode !== 'enabled') {
      owed.clear();
      failedRetries = 0;
      return;
    }
    if ((await scan([...owed])) === null) failedRetries++;
    if (owed.size === 0) failedRetries = 0;
    else armRetry();
  }

  return async function scanAcquiredShards(shardIds) {
    if (shardIds.length === 0) return 0;
    if (orphanRecoveryRuntime().mode !== 'enabled') return 0;
    const armed = await scan(shardIds);
    if (armed !== null) return armed;
    armRetry();
    return 0;
  };
}

export function createRecoverOrphanedSessions(bindings: SessionOrchestratorBindings) {
  const { deps, applyResult, forceCompleteInFlightStep } = bindings;
  const { redis, shardManager } = deps;

  return async function recoverOrphanedSessions(): Promise<{
    paused: number;
    failed: number;
    rearmed: number;
  }> {
    const log = getOrchestratorLogger().child({ component: 'orphan-recovery' });
    const now = Date.now();
    let paused = 0;
    let failed = 0;
    let rearmed = 0;

    try {
      // Shard recovery has already rewritten hot state for every run this
      // instance owns, so a step that survived the restart in flight is armed
      // by that write and appears here the moment its lower bound passes.
      const runtime = orphanRecoveryRuntime();
      if (runtime.mode !== 'enabled') return { paused, failed, rearmed };
      const candidates = await peekDueStepStallCandidates(redis, runtime.maxBatch, now);
      log.debug(`Scanning ${String(candidates.length)} due step candidates for orphans`);

      for (const { tenantId, sessionId: runId, dueAtMs } of candidates) {
        if (shardManager && !shardManager.ownsRun(runId)) continue;

        const state = await getSessionState(redis, tenantId, runId);
        if (state?.status !== 'RUNNING' || !state.currentStepExecutionId) {
          await dropStepStallCandidate(redis, tenantId, runId, dueAtMs);
          continue;
        }

        const stepState = await getStepState(redis, tenantId, state.currentStepExecutionId);
        if (!stepState) {
          await dropStepStallCandidate(redis, tenantId, runId, dueAtMs);
          continue;
        }
        if (stepState.status !== 'SCHEDULED' && stepState.status !== 'STARTED') {
          const outcome = await settleHalfPausedSession(deps, state, stepState, {
            dueAtMs,
            nowMs: now,
          });
          if (outcome === 'not_half_paused') {
            await dropStepStallCandidate(redis, tenantId, runId, dueAtMs);
          }
          continue;
        }

        const path = await classifyStepCompletionPath(
          { redis, getStepInFlight, hasAvailableExecutor, getShardTimer },
          stepState,
          now,
        );
        if (path.executorWait === 'timer_lost') {
          await rearmExecutorWait(redis, stepState, now);
          rearmed++;
          log.info(
            `Re-armed the executor wait of step ${stepState.stepId} (${stepState.stepType}) in run ${runId}: its timer was gone`,
          );
        }
        if (path.hasCompletionPath) {
          await refreshStepStallCandidate(
            redis,
            tenantId,
            runId,
            stepStallNextCheckAtMs(stepState, now),
          );
          continue;
        }

        const isAgentStep = stepState.stepType === 'agent';
        const ageMs = stepState.startedAt ? now - stepState.startedAt : now - stepState.scheduledAt;

        if (isAgentStep) {
          const forceCompleted = await forceCompleteInFlightStep(tenantId, runId, 'interrupted');
          if (forceCompleted) {
            paused++;
            log.info(
              `Recovered orphaned agent session ${runId}: paused (step was ${stepState.status} for ${String(ageMs)}ms with dead executor)`,
            );
          }
        } else {
          const syntheticResult: StepResultMessage = {
            messageVersion: 1,
            tenantId: tenantId as TenantId,
            sessionId: runId as SessionId,
            stepExecutionId: stepState.stepExecutionId as StepExecutionId,
            parentStepExecutionId:
              stepState.parentStepExecutionId != null
                ? (stepState.parentStepExecutionId as StepExecutionId)
                : null,
            stepId: stepState.stepId as StepId,
            stepType: stepState.stepType as StepType,
            operationId: stepState.operationId as OperationId,
            attempt: stepState.attempt,
            idempotencyKey: stepState.idempotencyKey as IdempotencyKey,
            status: 'FAILED',
            outputRef: null,
            errorRef: null,
            requestedInputRef: null,
            error: {
              code: 'STEP_ABANDONED',
              // Required by the schema. Without it the whole object fails to parse
              // as an AflowError, and the failure is reported as a non-retryable
              // internal one — the opposite of what an abandoned step is.
              classification: 'transient' as const,
              message:
                `Step was in-flight when the system restarted. ` +
                `The executor's result is irrecoverably lost (${stepState.stepType}, ${String(ageMs)}ms).`,
              retryable: true,
              timestamp: new Date(now).toISOString(),
            },
            traceId: (state.traceId ?? crypto.randomUUID()) as TraceId,
            finishedAtMs: now,
          };
          try {
            await applyResult({
              result: syntheticResult,
              messageId: `orphan-recovery:${stepState.stepExecutionId}`,
            });
            failed++;
            log.info(
              `Recovered orphaned step ${stepState.stepId} (${stepState.stepType}) in run ${runId}: synthetic failure`,
            );
          } catch (applyErr) {
            logOrchestratorError(
              `[orphan-recovery] Failed to apply synthetic failure for step ${stepState.stepExecutionId}`,
              applyErr,
              { tenantId, runId },
            );
          }
        }

        if (state.interruptRequested) {
          await updateSessionState(redis, tenantId, runId, {
            interruptRequested: false,
          });
        }
      }
    } catch (err) {
      logOrchestratorError('[orphan-recovery] Orphan recovery scan failed', err, {
        component: 'orphan-recovery',
      });
    }

    if (paused > 0 || failed > 0 || rearmed > 0) {
      log.info(
        `Orphan recovery complete: ${String(paused)} paused, ${String(failed)} failed, ${String(rearmed)} waits re-armed`,
      );
    }

    return { paused, failed, rearmed };
  };
}
