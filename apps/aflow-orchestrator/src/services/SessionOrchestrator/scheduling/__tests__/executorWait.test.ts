/**
 * Contract: a missing executor is a wait, not a failure (Plan 315 D21).
 *
 * A step or workflow operation task dispatched while its executor has no
 * heartbeat — a machine asleep, a restart, the first tick after either — is
 * parked on its shard timer, `executor_wait`, and dispatched when a look finds
 * the executor back. Once `EXECUTOR_WAIT_LOOKS` have found it missing it fails
 * as the transient, retryable outage it is; a look across a clock jump is not
 * one of them. The stream, the shard timers and the step hash are an in-memory
 * stand-in here, driven by the real timer handler on a test clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StepJobMessage, StepResultMessage, TimerItem } from '@aflow/schemas';

const fake = vi.hoisted(() => ({
  /** Step types with a live executor heartbeat. */
  heartbeats: new Set<string>(),
  /** Step types an executor has ever registered a heartbeat for. */
  seen: new Set<string>(),
  events: [] as SessionEvent[],
  stream: [] as StepJobMessage[],
  timers: new Map<string, TimerItem>(),
  /** The instance each claimed timer was claimed as, for compare-and-ack. */
  claimed: new Map<string, TimerItem>(),
  steps: new Map<string, Record<string, unknown>>(),
  sessionStatus: 'RUNNING',
  results: [] as StepResultMessage[],
  enqueueAttempts: 0,
  /** Thrown by the next enqueue in place of its outcome, then cleared. */
  enqueueError: undefined as Error | undefined,
  /** Thrown by the next result write in place of its outcome, then cleared. */
  resultError: undefined as Error | undefined,
  /** Thrown by the next session event append in place of its outcome, then cleared. */
  eventError: undefined as Error | undefined,
  /** Run once, just before the next step compare-and-set compares, then cleared. */
  beforeStepCas: undefined as (() => void) | undefined,
  /** The environment the lane breaker reads. */
  laneEnv: {} as Record<string, string | undefined>,
  /** Sessions the step-stall index has due. */
  stallCandidates: [] as Array<{ tenantId: string; sessionId: string; dueAtMs: number }>,
  currentStepExecutionId: '',
  /** The row of the workflow task the operation-task suites dispatch. */
  task: null as null | {
    runId: string;
    taskId: string;
    attempt: number;
    status: string;
    sessionId: null;
    workerSessionId: string;
    dispatchAttemptToken: string;
  },
  /** completion_pending rows the sweeper has due. */
  pending: [] as Array<{
    runId: string;
    taskId: string;
    attempt: number;
    workerSessionId: string;
    attemptCount: number;
  }>,
}));

/** Applies a step-state patch as `updateStepState` does: an undefined field is removed. */
function patchStep(id: string, updates: Record<string, unknown>): void {
  const step = { ...(fake.steps.get(id) ?? {}) };
  for (const [field, value] of Object.entries(updates)) {
    if (value === undefined) delete step[field];
    else step[field] = value;
  }
  fake.steps.set(id, step);
}

vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/cybernetic-runtime')>();
  return {
    ...actual,
    getTaskRow: vi.fn(() => Promise.resolve(fake.task)),
    loadWorkflowTaskByWorkerSession: vi.fn(() => Promise.resolve(fake.task)),
    listDueCompletionPending: vi.fn(() => Promise.resolve(fake.pending)),
    bumpCompletionPendingDueAt: vi.fn(() => Promise.resolve(true)),
    casCompleteTask: vi.fn(() => Promise.resolve(false)),
    clearCompletionPending: vi.fn(() => Promise.resolve()),
    loadParkedStepWaitersForSession: vi.fn(() => Promise.resolve([])),
  };
});

// A live session: it is linked to no dry run, so the dry-run gate dispatches.
vi.mock('@aflow/database', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readDryRunSession: vi.fn(async () => null),
  readWorkflowRunDryRun: vi.fn(async () => false),
}));

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  const { TimerItemSchema, codeLaneBreakerRefusal } = await import('@aflow/schemas');
  return {
    ...actual,
    addStepJob: vi.fn((_redis: unknown, job: StepJobMessage) => {
      fake.enqueueAttempts += 1;
      const thrown = fake.enqueueError;
      fake.enqueueError = undefined;
      if (thrown !== undefined) return Promise.reject(thrown);
      const laneRefusal = codeLaneBreakerRefusal(job.stepType, undefined, fake.laneEnv);
      if (laneRefusal !== undefined) return Promise.reject(laneRefusal);
      if (!fake.heartbeats.has(job.stepType)) {
        return Promise.reject(new actual.NoExecutorAvailableError(job.stepType));
      }
      fake.seen.add(job.stepType);
      fake.stream.push(job);
      return Promise.resolve(`1-${String(fake.stream.length)}`);
    }),
    hasExecutorEverBeenSeen: vi.fn((_redis: unknown, stepType: string) =>
      Promise.resolve(fake.seen.has(stepType)),
    ),
    addStepResult: vi.fn((_redis: unknown, result: StepResultMessage) => {
      const thrown = fake.resultError;
      fake.resultError = undefined;
      if (thrown !== undefined) return Promise.reject(thrown);
      fake.results.push(result);
      return Promise.resolve('1-0');
    }),
    scheduleShardTimer: vi.fn((_redis: unknown, timer: TimerItem) => {
      const parsed = TimerItemSchema.parse(timer);
      fake.timers.set(actual.timerId(parsed), parsed);
      return Promise.resolve();
    }),
    claimDueShardTimers: vi.fn(() => {
      const now = Date.now();
      const due = [...fake.timers.entries()].filter(([, timer]) => timer.dueAtMs <= now);
      for (const [id, timer] of due) fake.claimed.set(id, timer);
      return Promise.resolve({
        timers: due.map(([, timer]) => timer),
        poisoned: [],
        malformedPoisoned: [],
        oldestDueAgeMs: 0,
        leaseUntilMs: now + actual.TIMER_LEASE_MS,
        legacyClaimed: 0,
      });
    }),
    // Compare-and-ack: a timer re-armed while it was handled keeps its arming.
    ackShardTimer: vi.fn((_redis: unknown, timer: TimerItem) => {
      const id = actual.timerId(timer);
      const settled = fake.timers.get(id) === fake.claimed.get(id);
      if (settled) fake.timers.delete(id);
      fake.claimed.delete(id);
      return Promise.resolve(settled);
    }),
    updateStepState: vi.fn(
      (_redis: unknown, _tenantId: string, id: string, updates: Record<string, unknown>) => {
        patchStep(id, updates);
        return Promise.resolve();
      },
    ),
    casUpdateStepState: vi.fn(
      (
        _redis: unknown,
        _tenantId: string,
        id: string,
        expected: { status: string; attempt: number },
        updates: Record<string, unknown>,
      ) => {
        const race = fake.beforeStepCas;
        fake.beforeStepCas = undefined;
        race?.();
        const step = fake.steps.get(id);
        if (step?.['status'] !== expected.status || step['attempt'] !== expected.attempt) {
          return Promise.resolve(false);
        }
        patchStep(id, updates);
        return Promise.resolve(true);
      },
    ),
    getStepState: vi.fn((_redis: unknown, _tenantId: string, id: string) =>
      Promise.resolve(fake.steps.get(id) ?? null),
    ),
    getShardTimer: vi.fn((_redis: unknown, identity: Parameters<typeof actual.timerId>[0]) =>
      Promise.resolve(fake.timers.get(actual.timerId(identity)) ?? null),
    ),
    getStepInFlight: vi.fn(() => Promise.resolve({ alive: false, deadlineAtMs: null })),
    hasAvailableExecutor: vi.fn((_redis: unknown, stepType: string) =>
      Promise.resolve(fake.heartbeats.has(stepType)),
    ),
    peekDueStepStallCandidates: vi.fn(() => Promise.resolve(fake.stallCandidates)),
    refreshStepStallCandidate: vi.fn(() => Promise.resolve()),
    dropStepStallCandidate: vi.fn(() => Promise.resolve()),
    getSessionState: vi.fn(() =>
      Promise.resolve({
        sessionId: SESSION,
        tenantId: TENANT,
        status: fake.sessionStatus,
        currentStepExecutionId: fake.currentStepExecutionId,
        traceId: 'trace-run',
        createdBy: OWNER,
        spaceId: SPACE_ID,
      }),
    ),
    isSessionCorrupt: vi.fn(() => Promise.resolve(false)),
    updateSessionState: vi.fn(() => Promise.resolve()),
    appendSessionEvent: vi.fn(
      (_redis: unknown, _tenantId: string, _sessionId: string, event: SessionEvent) => {
        const thrown = fake.eventError;
        fake.eventError = undefined;
        if (thrown !== undefined) return Promise.reject(thrown);
        fake.events.push(event);
        return Promise.resolve('1-0');
      },
    ),
    markSessionDirty: vi.fn(() => Promise.resolve()),
  };
});

import {
  EXECUTOR_WAIT_FIRST_LOOK_MS,
  EXECUTOR_WAIT_LONGEST_LOOK_MS,
  EXECUTOR_WAIT_LOOKS,
  STEP_SCHEDULED_DEAD_EXECUTOR_GRACE_MS,
  claimDueShardTimers,
  executorWaitGapMs,
  getShardTimer,
  getStepInFlight,
  hasAvailableExecutor,
  stepStallEarliestReapAtMs,
  timerId,
  updateSessionState,
  type SessionEvent,
  type StepHotState,
} from '@aflow/redis';
import {
  CODE_LANE_DISABLED_CODE,
  CODE_LANE_ENABLED_ENV,
  StepJobMessageSchema,
  TimerItemSchema,
  codeLaneBreakerRefusal,
  toAgentToolError,
} from '@aflow/schemas';

import { dispatchClaimedOperationTask } from '../../../cybernetic/harness/operationTaskDispatch.js';
import { reconcileStaleRunForTenant } from '../../../cybernetic/harness/staleReconciliation.js';
import { casCompleteTask } from '@aflow/cybernetic-runtime';
import type { SessionOrchestratorBindings } from '../../lifecycle/context.js';
import { dispatchOrWaitOnExecutor, lookAgainForExecutor } from '../executorWait.js';
import { createRecoverOrphanedSessions } from '../recovery.js';
import { classifyStepCompletionPath } from '../stepCompletionPath.js';
import { createProcessDueTimers } from '../timers.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SESSION = '33333333-3333-4333-9333-333333333333';
const SPACE_ID = '55555555-5555-4555-9555-555555555555';
const RUN_ID = '66666666-6666-4666-9666-666666666666';
const OWNER = 'user-1';
const START_MS = Date.UTC(2026, 9, 4, 2, 0, 0);
const MINUTE_MS = 60_000;
const NIGHT_MS = 8 * 60 * MINUTE_MS;

/** How long the budgeted looks span on a machine that stays awake. */
function awakeSpanMs(): number {
  let spanMs = 0;
  for (let looks = 0; looks < EXECUTOR_WAIT_LOOKS; looks += 1) spanMs += executorWaitGapMs(looks);
  return spanMs;
}

function stepExecutionId(n: number): string {
  return `44444444-4444-4444-9444-${String(n).padStart(12, '0')}`;
}

function sessionJob(n = 1): StepJobMessage {
  const id = stepExecutionId(n);
  return StepJobMessageSchema.parse({
    tenantId: TENANT,
    sessionId: SESSION,
    stepExecutionId: id,
    parentStepExecutionId: null,
    stepId: `commission-${String(n)}`,
    stepType: 'host',
    operationId: 'host.harness.run',
    attempt: 1,
    idempotencyKey: `${SESSION}:${id}:1`,
    inputRef: 'inline:e30=',
    traceId: 'trace-asleep',
    scheduledAtMs: START_MS,
    credentialOwnerId: OWNER,
    spaceId: SPACE_ID,
    callerModel: 'luna',
  });
}

/** A step as `scheduleStep` writes it before dispatching. */
function scheduledStep(job: StepJobMessage): void {
  fake.steps.set(job.stepExecutionId, {
    stepExecutionId: job.stepExecutionId,
    tenantId: job.tenantId,
    sessionId: job.sessionId,
    stepId: job.stepId,
    stepType: job.stepType,
    operationId: job.operationId,
    attempt: job.attempt,
    status: 'SCHEDULED',
    scheduledAt: Date.now(),
    inputRef: job.inputRef,
    idempotencyKey: job.idempotencyKey,
  });
}

function makeBindings(applyResult = vi.fn()): SessionOrchestratorBindings {
  return {
    deps: {
      redis: {} as never,
      // A harness run's retry reads its input, to judge its bridge again.
      payloadStore: {
        retrieve: (ref: string) =>
          Promise.resolve(
            JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString()) as unknown,
          ),
      } as never,
      consumerName: 'test',
      db: {} as never,
    },
    // Never due: the watchdog's own sweep is another suite's.
    stallWatchdog: { lastStepStallScanMs: Number.MAX_SAFE_INTEGER },
    forceCompleteInFlightStep: vi.fn(),
    applyResult,
  } as unknown as SessionOrchestratorBindings;
}

const redis = {} as never;

function completionPathDeps() {
  return { redis, getStepInFlight, hasAvailableExecutor, getShardTimer };
}

function nextDueMs(): number {
  return Math.min(...[...fake.timers.values()].map((timer) => timer.dueAtMs));
}

/** Moves the clock to the next due timer and handles what is due; false when none is armed. */
async function nextLook(processDueTimers: () => Promise<number>): Promise<boolean> {
  const due = nextDueMs();
  if (!Number.isFinite(due)) return false;
  vi.setSystemTime(Math.max(due, Date.now()));
  await processDueTimers();
  return true;
}

function failuresIn(applyResult: ReturnType<typeof vi.fn>): StepResultMessage[] {
  return applyResult.mock.calls.map(([call]) => (call as { result: StepResultMessage }).result);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START_MS);
  fake.heartbeats.clear();
  // Every suite but the one about a never-started executor takes away a lane
  // that was up before.
  fake.seen = new Set(['host']);
  fake.events.length = 0;
  fake.resultError = undefined;
  fake.eventError = undefined;
  fake.beforeStepCas = undefined;
  fake.stream.length = 0;
  fake.timers.clear();
  fake.claimed.clear();
  fake.steps.clear();
  fake.results.length = 0;
  fake.sessionStatus = 'RUNNING';
  fake.enqueueAttempts = 0;
  fake.enqueueError = undefined;
  fake.laneEnv = {};
  fake.stallCandidates = [];
  fake.currentStepExecutionId = stepExecutionId(1);
  fake.task = null;
  fake.pending = [];
  vi.mocked(casCompleteTask).mockClear();
  vi.mocked(updateSessionState).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a step whose executor is missing', () => {
  it('parks on its shard timer, carrying the job whole, and marks the step waiting', async () => {
    const job = sessionJob();
    scheduledStep(job);

    const dispatched = await dispatchOrWaitOnExecutor(redis, job);

    expect(dispatched).toEqual({
      kind: 'waiting',
      sinceMs: START_MS,
      nextLookAtMs: START_MS + EXECUTOR_WAIT_FIRST_LOOK_MS,
    });
    expect(fake.stream).toHaveLength(0);
    const [timer] = [...fake.timers.values()];
    expect(timer?.reason).toBe('executor_wait');
    expect(timer?.dueAtMs).toBe(START_MS + EXECUTOR_WAIT_FIRST_LOOK_MS);
    expect(timer?.executorWait).toEqual({ sinceMs: START_MS, looks: 0, job });
    expect(fake.steps.get(job.stepExecutionId)).toMatchObject({
      status: 'SCHEDULED',
      executorWait: { sinceMs: START_MS },
    });
  });

  it('parks a retry that finds no executor, rather than failing the session', async () => {
    const job = sessionJob();
    scheduledStep(job);
    fake.steps.set(job.stepExecutionId, {
      ...fake.steps.get(job.stepExecutionId),
      status: 'FAILED',
    });
    const applyResult = vi.fn();
    const retry = TimerItemSchema.parse({
      tenantId: TENANT,
      sessionId: SESSION,
      stepExecutionId: job.stepExecutionId,
      stepId: job.stepId,
      operationId: job.operationId,
      stepType: job.stepType,
      reason: 'retry',
      attempt: 2,
      inputRef: job.inputRef,
      traceId: job.traceId,
      dueAtMs: START_MS,
    });
    fake.timers.set(timerId(retry), retry);

    await createProcessDueTimers(makeBindings(applyResult))();

    expect(applyResult).not.toHaveBeenCalled();
    expect(updateSessionState).not.toHaveBeenCalled();
    const [timer] = [...fake.timers.values()];
    expect(timer?.reason).toBe('executor_wait');
    expect(timer?.attempt).toBe(2);
    expect(fake.steps.get(job.stepExecutionId)).toMatchObject({
      status: 'SCHEDULED',
      attempt: 2,
      executorWait: { sinceMs: START_MS },
    });
  });

  it('is enqueued, as it was scheduled, when its timer fires with the heartbeat back', async () => {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    const applyResult = vi.fn();

    fake.heartbeats.add('host');
    await nextLook(createProcessDueTimers(makeBindings(applyResult)));

    expect(fake.stream).toHaveLength(1);
    expect(fake.stream[0]).toEqual({
      ...job,
      scheduledAtMs: START_MS + EXECUTOR_WAIT_FIRST_LOOK_MS,
    });
    expect(fake.timers.size).toBe(0);
    expect(fake.steps.get(job.stepExecutionId)?.['executorWait']).toBeUndefined();
    expect(applyResult).not.toHaveBeenCalled();
  });

  it('looks again further apart while the executor stays away, re-arming the one timer', async () => {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    const processDueTimers = createProcessDueTimers(makeBindings());

    const looks: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      await nextLook(processDueTimers);
      expect(fake.timers.size).toBe(1);
      looks.push([...fake.timers.values()][0]!.dueAtMs - START_MS);
    }

    expect(looks).toEqual([20_000, 40_000, 80_000, 140_000, 200_000]);
    expect(looks.at(-1)! - looks.at(-2)!).toBe(EXECUTOR_WAIT_LONGEST_LOOK_MS);
    expect(fake.steps.get(job.stepExecutionId)?.['executorWait']).toMatchObject({
      sinceMs: START_MS,
    });
  });

  it('gives up after its budgeted looks on an executor that went away as EXECUTOR_UNAVAILABLE, transient and retryable', async () => {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    const applyResult = vi.fn();
    const processDueTimers = createProcessDueTimers(makeBindings(applyResult));

    while (await nextLook(processDueTimers));

    expect(fake.enqueueAttempts).toBe(1 + EXECUTOR_WAIT_LOOKS);
    expect(Date.now()).toBe(START_MS + awakeSpanMs());
    expect(awakeSpanMs()).toBeGreaterThanOrEqual(10 * MINUTE_MS);
    expect(awakeSpanMs() - executorWaitGapMs(EXECUTOR_WAIT_LOOKS - 1)).toBeLessThan(10 * MINUTE_MS);
    const [failed] = failuresIn(applyResult);
    expect(applyResult).toHaveBeenCalledTimes(1);
    expect(failed?.status).toBe('FAILED');
    expect(failed?.stepExecutionId).toBe(job.stepExecutionId);
    expect(failed?.error).toMatchObject({
      code: 'EXECUTOR_UNAVAILABLE',
      classification: 'transient',
      retryable: true,
    });
    expect(failed?.error?.message).toContain('host executor');
    expect(failed?.error?.message).toContain('Waited 10 minutes');
    expect(fake.steps.get(job.stepExecutionId)?.['executorWait']).toBeUndefined();
  });

  describe('across a sleep of the machine', () => {
    /** Takes awake looks until the next one is the last the budget allows. */
    async function parkToTheLastLook(
      processDueTimers: () => Promise<number>,
    ): Promise<StepJobMessage> {
      const job = sessionJob();
      scheduledStep(job);
      await dispatchOrWaitOnExecutor(redis, job);
      while ([...fake.timers.values()][0]!.executorWait!.looks < EXECUTOR_WAIT_LOOKS - 1) {
        await nextLook(processDueTimers);
      }
      return job;
    }

    it('takes no look across the clock jump, and dispatches on the next one with the heartbeat back', async () => {
      const applyResult = vi.fn();
      const processDueTimers = createProcessDueTimers(makeBindings(applyResult));
      const job = await parkToTheLastLook(processDueTimers);

      const wokeAt = nextDueMs() + NIGHT_MS;
      vi.setSystemTime(wokeAt);
      await processDueTimers();

      expect(applyResult).not.toHaveBeenCalled();
      expect(fake.steps.get(job.stepExecutionId)).toMatchObject({
        status: 'SCHEDULED',
        executorWait: { sinceMs: START_MS },
      });
      const [rearmed] = [...fake.timers.values()];
      expect(rearmed?.executorWait?.looks).toBe(EXECUTOR_WAIT_LOOKS - 1);
      expect(rearmed?.dueAtMs).toBe(wokeAt + EXECUTOR_WAIT_LONGEST_LOOK_MS);

      fake.heartbeats.add('host');
      await nextLook(processDueTimers);

      expect(fake.stream).toHaveLength(1);
      expect(fake.stream[0]?.stepExecutionId).toBe(job.stepExecutionId);
      expect(fake.timers.size).toBe(0);
      expect(applyResult).not.toHaveBeenCalled();
    });

    it('gives up on the look after the wake when the executor did not come back with it', async () => {
      const applyResult = vi.fn();
      const processDueTimers = createProcessDueTimers(makeBindings(applyResult));
      await parkToTheLastLook(processDueTimers);

      vi.setSystemTime(nextDueMs() + NIGHT_MS);
      await processDueTimers();
      expect(applyResult).not.toHaveBeenCalled();

      await nextLook(processDueTimers);

      expect(failuresIn(applyResult)).toHaveLength(1);
      expect(failuresIn(applyResult)[0]?.error).toMatchObject({
        code: 'EXECUTOR_UNAVAILABLE',
        classification: 'transient',
        retryable: true,
      });
    });
  });

  it('meets a lane breaker opened while it waited as a refusal the agent answers', async () => {
    fake.laneEnv = { [CODE_LANE_ENABLED_ENV]: 'true' };
    const job = StepJobMessageSchema.parse({
      ...sessionJob(),
      stepType: 'code',
      operationId: 'code.agent.run',
    });
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    const applyResult = vi.fn();

    fake.laneEnv = {};
    await nextLook(createProcessDueTimers(makeBindings(applyResult)));

    const [refused] = failuresIn(applyResult);
    expect(applyResult).toHaveBeenCalledTimes(1);
    expect(refused?.status).toBe('FAILED');
    expect(refused?.stepExecutionId).toBe(job.stepExecutionId);
    expect(refused?.error).toMatchObject({
      code: CODE_LANE_DISABLED_CODE,
      classification: 'permission',
      retryable: false,
    });
    expect(toAgentToolError(refused!.error!)).toMatchObject({ error: 'permission', retry: false });
    expect(updateSessionState).not.toHaveBeenCalled();
    expect(fake.timers.size).toBe(0);
    expect(fake.stream).toHaveLength(0);
  });

  it('drops the wait of a step that moved on, or of a run that ended', async () => {
    for (const moveOn of [
      () => {
        fake.steps.set(stepExecutionId(1), {
          ...fake.steps.get(stepExecutionId(1)),
          status: 'FAILED',
        });
      },
      () => {
        fake.sessionStatus = 'CANCELLED';
      },
    ]) {
      fake.timers.clear();
      fake.sessionStatus = 'RUNNING';
      const job = sessionJob();
      scheduledStep(job);
      await dispatchOrWaitOnExecutor(redis, job);
      moveOn();
      fake.heartbeats.add('host');
      const applyResult = vi.fn();

      await nextLook(createProcessDueTimers(makeBindings(applyResult)));

      expect(fake.stream).toHaveLength(0);
      expect(fake.timers.size).toBe(0);
      expect(applyResult).not.toHaveBeenCalled();
      fake.heartbeats.clear();
    }
  });

  it('enqueues nothing for a step cancelled between the look reading it waiting and writing it', async () => {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    fake.heartbeats.add('host');
    fake.beforeStepCas = () => {
      patchStep(job.stepExecutionId, { status: 'CANCELLED', endedAt: Date.now() });
      fake.sessionStatus = 'CANCELLED';
    };
    const applyResult = vi.fn();

    await nextLook(createProcessDueTimers(makeBindings(applyResult)));

    expect(fake.beforeStepCas).toBeUndefined();
    expect(fake.enqueueAttempts).toBe(1);
    expect(fake.stream).toHaveLength(0);
    expect(fake.steps.get(job.stepExecutionId)?.['status']).toBe('CANCELLED');
    expect(fake.timers.size).toBe(0);
    expect(applyResult).not.toHaveBeenCalled();
  });

  it('stays parked with its timer when showing it waiting fails, and is dispatched by its look', async () => {
    const job = sessionJob();
    scheduledStep(job);
    fake.eventError = new Error('Connection is closed.');

    const dispatched = await dispatchOrWaitOnExecutor(redis, job);

    expect(dispatched).toEqual({
      kind: 'waiting',
      sinceMs: START_MS,
      nextLookAtMs: START_MS + EXECUTOR_WAIT_FIRST_LOOK_MS,
    });
    expect(fake.eventError).toBeUndefined();
    expect(fake.events).toHaveLength(0);
    expect(fake.steps.get(job.stepExecutionId)).toMatchObject({
      status: 'SCHEDULED',
      executorWait: { sinceMs: START_MS, job },
    });
    const [timer] = [...fake.timers.values()];
    expect(timer?.reason).toBe('executor_wait');
    expect(timer?.dueAtMs).toBe(START_MS + EXECUTOR_WAIT_FIRST_LOOK_MS);

    const applyResult = vi.fn();
    fake.heartbeats.add('host');
    await nextLook(createProcessDueTimers(makeBindings(applyResult)));

    expect(fake.stream.map((queued) => queued.stepExecutionId)).toEqual([job.stepExecutionId]);
    expect(fake.results).toHaveLength(0);
    expect(applyResult).not.toHaveBeenCalled();
  });

  it('is its own completion path for as long as its timer lives, however long that is', async () => {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    const step = fake.steps.get(job.stepExecutionId) as unknown as StepHotState;

    for (const at of [START_MS + EXECUTOR_WAIT_LONGEST_LOOK_MS, START_MS + NIGHT_MS]) {
      const path = await classifyStepCompletionPath(completionPathDeps(), step, at);
      expect(path).toMatchObject({ hasCompletionPath: true, executorWait: 'armed' });
    }
    // The stall index still looks at it no later than a look's gap past due.
    expect(stepStallEarliestReapAtMs(step, START_MS)).toBe(
      START_MS + STEP_SCHEDULED_DEAD_EXECUTOR_GRACE_MS + EXECUTOR_WAIT_LONGEST_LOOK_MS,
    );
  });

  it('stays marked waiting through a look whose enqueue fails another way, and is dispatched on its redelivery', async () => {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    const applyResult = vi.fn();
    const processDueTimers = createProcessDueTimers(makeBindings(applyResult));
    fake.heartbeats.add('host');
    const streamDown = new Error('Connection is closed.');
    fake.enqueueError = streamDown;

    await nextLook(processDueTimers);

    // Thrown as itself, not read as a missing executor: the handler leaves the
    // lease for redelivery and its poison budget, as for any timer it fails.
    expect(applyResult).not.toHaveBeenCalled();
    expect(fake.stream).toHaveLength(0);
    expect(fake.timers.size).toBe(1);
    expect(fake.steps.get(job.stepExecutionId)).toMatchObject({
      status: 'SCHEDULED',
      executorWait: { sinceMs: START_MS },
    });

    await processDueTimers();

    expect(fake.stream).toHaveLength(1);
    expect(fake.stream[0]?.stepExecutionId).toBe(job.stepExecutionId);
    expect(fake.timers.size).toBe(0);
    expect(fake.steps.get(job.stepExecutionId)?.['executorWait']).toBeUndefined();
    expect(applyResult).not.toHaveBeenCalled();
  });

  it('throws an enqueue failure other than a missing executor as it was thrown', async () => {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    const streamDown = new Error('Connection is closed.');
    fake.enqueueError = streamDown;

    await expect(
      lookAgainForExecutor(redis, job, { sinceMs: START_MS, looks: 0, dueAtMs: Date.now() }),
    ).rejects.toBe(streamDown);
    expect(fake.steps.get(job.stepExecutionId)?.['executorWait']).toEqual({
      sinceMs: START_MS,
      job,
    });
  });
});

describe('what a wait shows, and how it ends, by whether its executor was ever seen', () => {
  beforeEach(() => {
    fake.seen.clear();
  });

  /** An earlier step finds the host executor, which then goes away. */
  async function hostExecutorLapses(): Promise<void> {
    fake.heartbeats.add('host');
    const earlier = sessionJob(2);
    scheduledStep(earlier);
    await dispatchOrWaitOnExecutor(redis, earlier);
    fake.heartbeats.delete('host');
    fake.stream.length = 0;
  }

  async function parkCommission(): Promise<StepJobMessage> {
    const job = sessionJob();
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    return job;
  }

  it('shows the step waiting the moment it parks, and fails it as configuration once its looks are spent on an executor never started', async () => {
    const job = await parkCommission();

    expect(fake.events).toEqual([
      expect.objectContaining({
        eventType: 'StepWaitingOnExecutor',
        timestamp: START_MS,
        sessionId: SESSION,
        stepId: job.stepId,
        stepExecutionId: job.stepExecutionId,
        stepType: 'host',
        attempt: 1,
        metadata: { operationId: job.operationId, executorWaitLooks: EXECUTOR_WAIT_LOOKS },
      }),
    ]);

    const applyResult = vi.fn();
    const processDueTimers = createProcessDueTimers(makeBindings(applyResult));
    while (await nextLook(processDueTimers));

    expect(fake.events).toHaveLength(1);
    expect(applyResult).toHaveBeenCalledTimes(1);
    const [failed] = failuresIn(applyResult);
    expect(Date.now()).toBe(START_MS + awakeSpanMs());
    expect(failed?.error).toMatchObject({
      code: 'EXECUTOR_UNAVAILABLE',
      classification: 'configuration',
      retryable: false,
    });
    expect(failed?.error?.message).toContain('No host executor is connected');
    expect(failed?.error?.message).toContain('was never started');
    expect(toAgentToolError(failed!.error!)).toMatchObject({ retry: false });
  });

  it('dispatches a step whose executor lapsed and returned while it waited', async () => {
    await hostExecutorLapses();
    const job = await parkCommission();
    const applyResult = vi.fn();
    const processDueTimers = createProcessDueTimers(makeBindings(applyResult));
    await nextLook(processDueTimers);
    await nextLook(processDueTimers);

    fake.heartbeats.add('host');
    await nextLook(processDueTimers);

    expect(fake.events.map((e) => e.eventType)).toEqual(['StepWaitingOnExecutor']);
    expect(fake.stream.map((queued) => queued.stepExecutionId)).toEqual([job.stepExecutionId]);
    expect(fake.timers.size).toBe(0);
    expect(applyResult).not.toHaveBeenCalled();
  });

  it('fails a step whose executor lapsed and never returned as transient, for its retry policy to decide', async () => {
    await hostExecutorLapses();
    await parkCommission();
    const applyResult = vi.fn();
    const processDueTimers = createProcessDueTimers(makeBindings(applyResult));

    while (await nextLook(processDueTimers));

    const [failed] = failuresIn(applyResult);
    expect(applyResult).toHaveBeenCalledTimes(1);
    expect(failed?.error).toMatchObject({
      code: 'EXECUTOR_UNAVAILABLE',
      classification: 'transient',
      retryable: true,
    });
    expect(failed?.error?.message).toContain('Waited 10 minutes for it to come back');
  });
});

describe('a waiting step across a restart of the orchestrator or a sleep of the machine', () => {
  const AGENT_JOB_STEP = 2;

  function agentJob(): StepJobMessage {
    return StepJobMessageSchema.parse({
      ...sessionJob(AGENT_JOB_STEP),
      stepType: 'agent',
      operationId: 'ai.agent.turn',
    });
  }

  /** Parks `job` and leaves the machine asleep for a night with the step current. */
  async function parkAndSleep(job: StepJobMessage): Promise<void> {
    scheduledStep(job);
    await dispatchOrWaitOnExecutor(redis, job);
    fake.currentStepExecutionId = job.stepExecutionId;
    vi.setSystemTime(START_MS + NIGHT_MS);
    fake.stallCandidates = [{ tenantId: TENANT, sessionId: SESSION, dueAtMs: START_MS }];
  }

  function watchdogBindings(applyResult: ReturnType<typeof vi.fn>): SessionOrchestratorBindings {
    const bindings = makeBindings(applyResult);
    return { ...bindings, stallWatchdog: { lastStepStallScanMs: 0 } };
  }

  /** A tick on which another instance's claim took the wake, so only the watchdog runs. */
  function wakeTickClaimsNothing(): void {
    vi.mocked(claimDueShardTimers).mockResolvedValueOnce({
      timers: [],
      poisoned: [],
      malformedPoisoned: [],
      oldestDueAgeMs: 0,
      leaseUntilMs: Date.now(),
      legacyClaimed: 0,
    });
  }

  it.each([
    ['a tool step', () => sessionJob()],
    ['an agent turn', agentJob],
  ])('leaves %s to its wait at boot-time orphan recovery and in the watchdog', async (_, job) => {
    const parked = job();
    await parkAndSleep(parked);
    const applyResult = vi.fn();
    const bindings = watchdogBindings(applyResult);

    const recovered = await createRecoverOrphanedSessions(bindings)();
    wakeTickClaimsNothing();
    await createProcessDueTimers(bindings)();

    expect(recovered).toEqual({ paused: 0, failed: 0, rearmed: 0 });
    expect(applyResult).not.toHaveBeenCalled();
    expect(bindings.forceCompleteInFlightStep).not.toHaveBeenCalled();
    expect(fake.steps.get(parked.stepExecutionId)).toMatchObject({
      status: 'SCHEDULED',
      executorWait: { sinceMs: START_MS },
    });
    expect([...fake.timers.values()][0]?.executorWait?.looks).toBe(0);

    fake.heartbeats.add(parked.stepType);
    await createProcessDueTimers(makeBindings(applyResult))();

    expect(fake.stream.map((queued) => queued.stepExecutionId)).toEqual([parked.stepExecutionId]);
    expect(applyResult).not.toHaveBeenCalled();
  });

  it('arms the wait again at orphan recovery when its timer is gone, with the job it parked, rather than failing it', async () => {
    const job = sessionJob();
    await parkAndSleep(job);
    fake.timers.clear();
    const applyResult = vi.fn();

    const recovered = await createRecoverOrphanedSessions(watchdogBindings(applyResult))();

    expect(recovered).toEqual({ paused: 0, failed: 0, rearmed: 1 });
    expect(applyResult).not.toHaveBeenCalled();
    const [rearmed] = [...fake.timers.values()];
    expect(rearmed).toMatchObject({
      reason: 'executor_wait',
      sessionId: SESSION,
      stepExecutionId: job.stepExecutionId,
      attempt: 1,
      dueAtMs: START_MS + NIGHT_MS,
      executorWait: { sinceMs: START_MS, looks: 0 },
    });
    expect(job.callerModel).toBe('luna');
    expect(rearmed?.executorWait?.job).toEqual(job);

    fake.heartbeats.add('host');
    await createProcessDueTimers(makeBindings(applyResult))();

    expect(fake.stream).toEqual([{ ...job, scheduledAtMs: START_MS + NIGHT_MS }]);
  });

  it('arms the wait again in the watchdog when its timer is gone', async () => {
    const job = sessionJob();
    await parkAndSleep(job);
    fake.timers.clear();
    const applyResult = vi.fn();
    wakeTickClaimsNothing();

    await createProcessDueTimers(watchdogBindings(applyResult))();

    expect(applyResult).not.toHaveBeenCalled();
    expect([...fake.timers.values()][0]?.executorWait).toMatchObject({
      sinceMs: START_MS,
      looks: 0,
    });
  });

  it('fails as before once its looks are spent', async () => {
    const job = sessionJob();
    await parkAndSleep(job);
    const [timer] = [...fake.timers.values()];
    fake.timers.set(
      timerId(timer!),
      TimerItemSchema.parse({
        ...timer,
        executorWait: { ...timer!.executorWait, looks: EXECUTOR_WAIT_LOOKS },
      }),
    );
    const applyResult = vi.fn();

    const recovered = await createRecoverOrphanedSessions(watchdogBindings(applyResult))();

    expect(recovered).toEqual({ paused: 0, failed: 1, rearmed: 0 });
    const [abandoned] = failuresIn(applyResult);
    expect(abandoned?.stepExecutionId).toBe(job.stepExecutionId);
    expect(abandoned?.error).toMatchObject({
      code: 'STEP_ABANDONED',
      classification: 'transient',
      retryable: true,
    });
  });
});

describe('a workflow operation task whose executor is missing', () => {
  const token = `dispatch:${RUN_ID}:commission:1`;
  const workflowExecution = {
    runId: RUN_ID,
    taskId: 'commission',
    attempt: 1,
    dispatchAttemptToken: token,
  };

  beforeEach(() => {
    fake.task = {
      runId: RUN_ID,
      taskId: 'commission',
      attempt: 1,
      status: 'running',
      sessionId: null,
      workerSessionId: stepExecutionId(9),
      dispatchAttemptToken: token,
    };
  });

  async function dispatchTask(): Promise<string> {
    return await dispatchClaimedOperationTask(
      { redis, payloadStore: {} as never },
      {
        tenantId: TENANT as never,
        runId: RUN_ID,
        taskId: 'commission',
        attempt: 1,
        dispatchAttemptToken: token,
        operationId: 'host.harness.run',
        workerSessionId: stepExecutionId(9),
        inputRef: 'inline:e30=',
        traceId: 'trace-task' as never,
        spaceId: SPACE_ID,
        snoozeDelayMs: 0,
        credentialOwnerId: OWNER,
      },
    );
  }

  it('parks the same way, so no failure reason is recorded for it', async () => {
    expect(await dispatchTask()).toBe('executor_wait');

    const [timer] = [...fake.timers.values()];
    expect(timer?.reason).toBe('executor_wait');
    expect(timer?.workflowExecution).toEqual(workflowExecution);
    expect(fake.results).toHaveLength(0);
  });

  it('is enqueued under its claim when the executor returns', async () => {
    await dispatchTask();
    fake.heartbeats.add('host');

    await nextLook(createProcessDueTimers(makeBindings()));

    expect(fake.stream).toHaveLength(1);
    expect(fake.stream[0]?.workflowExecution).toEqual(workflowExecution);
    expect(fake.stream[0]?.idempotencyKey).toBe(token);
    expect(fake.stream[0]?.sessionId).toBeUndefined();
    expect(fake.timers.size).toBe(0);
    expect(fake.results).toHaveLength(0);
  });

  it('fails with the refusal of a lane breaker opened while it waited', async () => {
    fake.laneEnv = { [CODE_LANE_ENABLED_ENV]: 'true' };
    await dispatchClaimedOperationTask(
      { redis, payloadStore: {} as never },
      {
        tenantId: TENANT as never,
        runId: RUN_ID,
        taskId: 'commission',
        attempt: 1,
        dispatchAttemptToken: token,
        operationId: 'code.agent.run',
        workerSessionId: stepExecutionId(9),
        inputRef: 'inline:e30=',
        traceId: 'trace-task' as never,
        spaceId: SPACE_ID,
        snoozeDelayMs: 0,
        credentialOwnerId: OWNER,
      },
    );
    expect([...fake.timers.values()][0]?.reason).toBe('executor_wait');
    fake.laneEnv = {};
    const refusal = codeLaneBreakerRefusal('code', undefined, fake.laneEnv);

    await nextLook(createProcessDueTimers(makeBindings()));

    // The result consumer records a FAILED result's message as the task's
    // failure reason — the refusal's own message, as a refusal at the claim
    // records it through postClaimFailure.
    expect(fake.results).toHaveLength(1);
    expect(fake.results[0]).toMatchObject({
      status: 'FAILED',
      workflowExecution,
      idempotencyKey: token,
      error: {
        code: CODE_LANE_DISABLED_CODE,
        message: refusal?.message,
        classification: 'permission',
        retryable: false,
      },
    });
    expect(fake.stream).toHaveLength(0);
    expect(fake.timers.size).toBe(0);
  });

  it('is answered once its looks are spent with the FAILED result its executor would have sent', async () => {
    await dispatchTask();
    const processDueTimers = createProcessDueTimers(makeBindings());

    while (await nextLook(processDueTimers));

    expect(fake.results).toHaveLength(1);
    expect(fake.results[0]).toMatchObject({
      status: 'FAILED',
      workflowExecution,
      idempotencyKey: token,
      error: { code: 'EXECUTOR_UNAVAILABLE', classification: 'transient', retryable: true },
    });
  });

  it('is left for redelivery when a look fails another way, and enqueued under its claim when the redelivered look succeeds', async () => {
    await dispatchTask();
    fake.heartbeats.add('host');
    fake.enqueueError = new Error('Connection is closed.');
    const processDueTimers = createProcessDueTimers(makeBindings());

    await nextLook(processDueTimers);

    expect(fake.stream).toHaveLength(0);
    expect(fake.results).toHaveLength(0);
    expect(fake.timers.size).toBe(1);

    await processDueTimers();

    expect(fake.stream).toHaveLength(1);
    expect(fake.stream[0]?.workflowExecution).toEqual(workflowExecution);
    expect(fake.stream[0]?.idempotencyKey).toBe(token);
    expect(fake.timers.size).toBe(0);
    expect(fake.results).toHaveLength(0);
  });

  it('records the FAILED result of its spent looks on the redelivery when the first write of it fails', async () => {
    await dispatchTask();
    const processDueTimers = createProcessDueTimers(makeBindings());
    while ([...fake.timers.values()][0]!.executorWait!.looks < EXECUTOR_WAIT_LOOKS - 1) {
      await nextLook(processDueTimers);
    }
    fake.resultError = new Error('Connection is closed.');

    await nextLook(processDueTimers);

    expect(fake.results).toHaveLength(0);
    expect(fake.timers.size).toBe(1);

    await processDueTimers();

    expect(fake.results).toHaveLength(1);
    expect(fake.results[0]).toMatchObject({
      status: 'FAILED',
      workflowExecution,
      idempotencyKey: token,
      error: { code: 'EXECUTOR_UNAVAILABLE', classification: 'transient', retryable: true },
    });
    expect(fake.timers.size).toBe(0);
  });

  it.each([
    ['failed by the completion_pending sweeper', { status: 'failed' }],
    ['cancelled', { status: 'cancelled' }],
    ['retried as another attempt', { attempt: 2 }],
  ])('settles its wait without a look once the task was %s', async (_, movedOn) => {
    await dispatchTask();
    fake.task = { ...fake.task!, ...movedOn };
    fake.heartbeats.add('host');

    await nextLook(createProcessDueTimers(makeBindings()));

    expect(fake.enqueueAttempts).toBe(1);
    expect(fake.stream).toHaveLength(0);
    expect(fake.results).toHaveLength(0);
    expect(fake.timers.size).toBe(0);
  });

  it('is not escalated by the completion_pending sweeper while the timer of its wait lives, and is once its looks are spent', async () => {
    await dispatchTask();
    const deps = { db: {} as never, redis, payloadStore: {} as never };
    fake.pending = [
      {
        runId: RUN_ID,
        taskId: 'commission',
        attempt: 1,
        workerSessionId: stepExecutionId(9),
        attemptCount: 45,
      },
    ];

    const waiting = await reconcileStaleRunForTenant(deps, TENANT as never);

    expect(waiting).toMatchObject({ escalations: 0, operationBumps: 1 });
    expect(casCompleteTask).not.toHaveBeenCalled();

    const processDueTimers = createProcessDueTimers(makeBindings());
    while (await nextLook(processDueTimers));
    const spent = await reconcileStaleRunForTenant(deps, TENANT as never);

    expect(fake.results).toHaveLength(1);
    expect(spent).toMatchObject({ escalations: 1, operationBumps: 0 });
  });
});

describe('a lane that goes away with work in flight', () => {
  const STEPS = 40;

  async function parkAll(): Promise<void> {
    for (let n = 1; n <= STEPS; n += 1) {
      const job = sessionJob(n);
      scheduledStep(job);
      await dispatchOrWaitOnExecutor(redis, job);
    }
  }

  it('enters nothing into a retry budget while it waits, and dispatches everything when it returns', async () => {
    await parkAll();
    const applyResult = vi.fn();
    const processDueTimers = createProcessDueTimers(makeBindings(applyResult));

    const returnsAt = START_MS + 3 * MINUTE_MS;
    while (nextDueMs() < returnsAt) await nextLook(processDueTimers);
    vi.setSystemTime(returnsAt);
    fake.heartbeats.add('host');
    while (await nextLook(processDueTimers));

    expect(applyResult).not.toHaveBeenCalled();
    expect(fake.stream).toHaveLength(STEPS);
    expect(Date.now() - returnsAt).toBeLessThanOrEqual(EXECUTOR_WAIT_LONGEST_LOOK_MS);
  });

  it('asks about a lane that stays down a bounded number of times per step, and fails each once, its looks later', async () => {
    // What dropping the classification used to guard against: carried at once,
    // every step behind a missing executor would have entered its retry budget
    // the moment the lane blinked. Waiting first means a lane that returns
    // costs no retry at all, and one that does not costs each step one failure,
    // once its looks are spent, a dozen or so.
    await parkAll();
    const applyResult = vi.fn();
    const processDueTimers = createProcessDueTimers(makeBindings(applyResult));

    const failedAt: number[] = [];
    while (await nextLook(processDueTimers)) {
      for (let i = failedAt.length; i < applyResult.mock.calls.length; i += 1)
        failedAt.push(Date.now());
    }

    const looksPerStep = fake.enqueueAttempts / STEPS;
    expect(looksPerStep).toBe(1 + EXECUTOR_WAIT_LOOKS);
    expect(looksPerStep).toBeLessThanOrEqual(15);
    expect(failuresIn(applyResult)).toHaveLength(STEPS);
    expect(new Set(failuresIn(applyResult).map((r) => r.stepExecutionId)).size).toBe(STEPS);
    expect(failedAt.every((at) => at === START_MS + awakeSpanMs())).toBe(true);
    expect(failuresIn(applyResult).every((r) => r.error?.retryable === true)).toBe(true);
  });
});
