/**
 * A half-paused session is RUNNING, with a pause type set, over an agent turn
 * that has already SUCCEEDED having paused for input, by deciding
 * pause_for_input or, for an assistant, complete. No resume accepts
 * it (`run_not_paused`), no interrupt finds a step in flight, and no step write
 * arms it for the watchdog again.
 *
 * Pinned here against a real (mock) Redis rather than call shapes, because the
 * failure is about which writes land together:
 *  - the pause writes the step's terminal status and the session's PAUSED status
 *    and pause type in one transaction, so a restart cannot land between them;
 *  - a resume that died before scheduling the next turn leaves the shape, and
 *    the watchdog puts it back to PAUSED with the pause's own contract;
 *  - a session with a step in flight, or one a turn was scheduled on after the
 *    watchdog read it, is never touched;
 *  - the repaired session resumes through the ordinary resume path.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import {
  atomicCompleteStep,
  atomicScheduleStep,
  getSessionState,
  getStepState,
  HALF_PAUSED_SESSION_GRACE_MS,
  markRunActive,
  readSessionEventEntriesBefore,
  setSessionState,
  setStepState,
  shardFor,
  type SessionEvent,
  type SessionHotState,
  type StepHotState,
} from '@aflow/redis';
import { StreamKeys, type SystemRole } from '@aflow/schemas';

const mockFetchAgentDef = vi.fn();
vi.mock('../../helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: (...args: unknown[]) => mockFetchAgentDef(...args),
}));

import { waitForInput } from '../../../StepService/StepService.js';
import { createResumeRun } from '../../lifecycle/resumeRun.js';
import { ControlConflictError } from '../../../../lib/controlConflict.js';
import { armStrandedHalfPausedSessions, settleHalfPausedSession } from '../halfPausedSession.js';
import {
  createHalfPausedAcquisitionScan,
  createRecoverOrphanedSessions,
  HALF_PAUSED_SCAN_RETRY_BASE_MS,
} from '../recovery.js';
import { createProcessDueTimers } from '../timers.js';
import { createShardAcquisitionHook } from '../../../RecoveryService.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SESSION = '33333333-3333-4333-9333-333333333333';
const TURN = '44444444-4444-4444-9444-000000000001';
const NEXT_TURN = '44444444-4444-4444-9444-000000000002';
const AGENT_STEP = 'agent';
const CHAT_INPUT = `ai.agent.chatInput.${AGENT_STEP}`;

const agentStepDef = {
  stepId: AGENT_STEP,
  stepType: 'agent',
  operation: 'ai.agent.turn',
  name: 'Agent',
  config: {},
  tags: [],
  optional: false,
};

let redis: RedisType;

function sweepDeps() {
  return { redis, payloadStore: payloadStore as never };
}

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

const payloadStore = {
  retrieve: vi.fn(async (ref: string) =>
    ref.startsWith('inline:')
      ? (JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8')) as unknown)
      : null,
  ),
};

function session(overrides: Partial<SessionHotState> = {}): SessionHotState {
  return {
    sessionId: SESSION,
    tenantId: TENANT,
    target: { kind: 'platform-role', systemRole: 'helmsman' as SystemRole },
    agentVersion: '1',
    status: 'RUNNING',
    createdAt: 1_000,
    lastUpdatedAt: 1_000,
    currentStepId: AGENT_STEP,
    currentStepExecutionId: TURN,
    runtimeState: { schemaVersion: 1, variables: {}, version: 0, updatedAtMs: 1_000 },
    ...overrides,
  };
}

function turn(overrides: Partial<StepHotState> = {}): StepHotState {
  return {
    stepExecutionId: TURN,
    tenantId: TENANT,
    sessionId: SESSION,
    stepId: AGENT_STEP,
    stepType: 'agent',
    operationId: 'ai.agent.turn',
    attempt: 1,
    status: 'STARTED',
    scheduledAt: 1_000,
    startedAt: 1_000,
    inputRef: 'inline:e30=',
    idempotencyKey: `${SESSION}:${TURN}:1`,
    ...overrides,
  };
}

/**
 * The agent decisions that pause the session for input. An assistant turn that
 * decides `complete` pauses through the same `waitForInput` write as
 * `pause_for_input`, so the StepSucceeded event is all that tells them apart.
 */
type InputPausingDecision = 'pause_for_input' | 'complete';

/** The StepSucceeded event an agent turn's decision writes beside its pause. */
function pauseDecisionEvent(agentAction: InputPausingDecision | 'invoke_steps'): SessionEvent {
  return {
    eventId: crypto.randomUUID(),
    eventType: 'StepSucceeded',
    timestamp: Date.now(),
    sessionId: SESSION,
    stepId: AGENT_STEP,
    stepExecutionId: TURN,
    stepType: 'agent',
    attempt: 1,
    metadata: { stepName: 'Agent', operationId: 'ai.agent.turn', agentAction },
  };
}

/** The agent turn's pause, as `applyAgentDecision` asks for it. */
function pauseForInput(
  deps: { redis: RedisType },
  decision: InputPausingDecision = 'pause_for_input',
) {
  return waitForInput(
    { redis: deps.redis, payloadStore: payloadStore as never },
    {
      tenantId: TENANT as never,
      runId: SESSION as never,
      agentDef: { steps: [agentStepDef] } as never,
      traceId: 'trace-1' as never,
      stepDef: agentStepDef as never,
      stepExecutionId: TURN as never,
      attempt: 1,
      runState: {} as SessionHotState,
    },
    [
      {
        variableId: CHAT_INPUT,
        name: 'Message',
        description: 'Your reply to the agent',
        typeSchema: { type: 'string' },
        semanticType: 'text',
        required: true,
      },
    ],
    {
      prompt: 'Which branch should I ship?',
      eventMeta: { agentResponse: 'Which branch should I ship?' },
      additionalEvents: [pauseDecisionEvent(decision)],
      stepStateUpdates: { status: 'SUCCEEDED', endedAt: Date.now() },
      pauseType: 'user_input',
    },
  );
}

/**
 * What a resume writes before it schedules the next turn — the PAUSED → RUNNING
 * flip that clears the pause's contract and keeps its type — with the process
 * dying before the scheduling write that would follow.
 */
async function resumeThatDiedBeforeScheduling(): Promise<void> {
  await atomicCompleteStep(
    redis,
    TENANT,
    { stepExecutionId: TURN },
    {
      sessionId: SESSION,
      status: 'RUNNING',
      pauseReason: undefined,
      requestedInputRef: undefined,
      interruptRequested: false,
    },
    {
      eventId: crypto.randomUUID(),
      eventType: 'SessionResumed',
      timestamp: Date.now(),
      sessionId: SESSION,
      stepId: AGENT_STEP,
      stepExecutionId: TURN,
      stepType: 'agent',
      attempt: 1,
    },
  );
}

function isHalfPaused(state: SessionHotState | null, step: StepHotState | null): boolean {
  return (
    state?.status === 'RUNNING' &&
    Boolean(state.pauseType) &&
    state.currentStepExecutionId === step?.stepExecutionId &&
    step.status === 'SUCCEEDED'
  );
}

async function stallScore(): Promise<number | null> {
  const score = await redis.zscore(StreamKeys.stepStallCandidatesKey, `${TENANT}:${SESSION}`);
  return score === null ? null : Number(score);
}

/** The watchdog's look at the session: the candidate score it peeks now, at `nowMs`. */
async function lookAt(nowMs: number): Promise<{ dueAtMs: number; nowMs: number }> {
  const dueAtMs = await stallScore();
  if (dueAtMs === null) throw new Error('no stall candidate armed');
  return { dueAtMs, nowMs };
}

async function sessionPausedEvents(): Promise<SessionEvent[]> {
  const { entries } = await readSessionEventEntriesBefore(redis, TENANT, SESSION, null, 50);
  return entries.map(({ event }) => event).filter((event) => event.eventType === 'SessionPaused');
}

/** The resume's second write: the next turn scheduled and put in flight. */
async function scheduleNextTurn(): Promise<void> {
  await atomicScheduleStep(
    redis,
    TENANT,
    SESSION,
    turn({ stepExecutionId: NEXT_TURN, status: 'STARTED', idempotencyKey: 'next' }),
    { currentStepId: AGENT_STEP, currentStepExecutionId: NEXT_TURN, status: 'RUNNING' },
    {
      eventId: crypto.randomUUID(),
      eventType: 'StepScheduled',
      timestamp: Date.now(),
      sessionId: SESSION,
      stepId: AGENT_STEP,
      stepExecutionId: NEXT_TURN,
      stepType: 'agent',
      attempt: 1,
    },
  );
}

/**
 * Redis as the repair sees it when `land` runs between its reads and its
 * write: the write is the repair's one script, so `land` runs just before it.
 */
function landingBeforeTheRepairWrite(land: () => Promise<void>): RedisType {
  return landingBeforeScript("'pauseType'", land);
}

/**
 * Redis as the grace refresh sees it when `land` runs between its reads and
 * its write: the write is the refresh's one script.
 */
function landingBeforeTheRefreshWrite(land: () => Promise<void>): RedisType {
  return landingBeforeScript("'XX'", land);
}

function landingBeforeScript(marker: string, land: () => Promise<void>): RedisType {
  return new Proxy(redis, {
    get(target, prop, receiver) {
      if (prop === 'eval') {
        return async (...args: Parameters<RedisType['eval']>) => {
          if (String(args[0]).includes(marker)) await land();
          return target.eval(...args);
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
    },
  });
}

/** The session as it stood after the resume above: half-paused, past the grace. */
async function halfPausedPastGrace(
  decision: InputPausingDecision = 'pause_for_input',
): Promise<{ state: SessionHotState; nowMs: number }> {
  await setSessionState(redis, session({ pauseType: 'user_input' }));
  await setStepState(redis, turn());
  await pauseForInput({ redis }, decision);
  await resumeThatDiedBeforeScheduling();
  const state = await getSessionState(redis, TENANT, SESSION);
  if (!state) throw new Error('session state missing');
  return { state, nowMs: state.lastUpdatedAt + HALF_PAUSED_SESSION_GRACE_MS + 1 };
}

beforeEach(async () => {
  redis = new Redis() as unknown as RedisType;
  await redis.flushall();
  mockFetchAgentDef.mockReset().mockResolvedValue({ steps: [agentStepDef], stateVariables: [] });
});

describe('the pause_for_input transition', () => {
  it('writes the step terminal and the session PAUSED with its pause type together, or neither, across a restart', async () => {
    // A session that has been resumed before keeps its last pause type while
    // RUNNING, so the only thing standing between it and the half-paused shape
    // is the step and session landing together.
    await setSessionState(redis, session({ pauseType: 'user_input' }));
    await setStepState(redis, turn());

    const direct = { hset: 0, hdel: 0 };
    const restartBeforeExec = new Proxy(redis, {
      get(target, prop, receiver) {
        if (prop === 'hset' || prop === 'hdel') direct[prop] += 1;
        if (prop === 'multi') {
          return () => {
            const transaction = target.multi();
            // The process dies before EXEC: Redis discards everything queued.
            transaction.exec = () => Promise.reject(new Error('orchestrator restarted'));
            return transaction;
          };
        }
        const value = Reflect.get(target, prop, receiver) as unknown;
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    });

    await expect(pauseForInput({ redis: restartBeforeExec })).rejects.toThrow(
      'orchestrator restarted',
    );

    expect(direct).toEqual({ hset: 0, hdel: 0 });
    const afterRestart = await getSessionState(redis, TENANT, SESSION);
    const stepAfterRestart = await getStepState(redis, TENANT, TURN);
    expect(stepAfterRestart?.status).toBe('STARTED');
    expect(isHalfPaused(afterRestart, stepAfterRestart)).toBe(false);

    await pauseForInput({ redis });

    const paused = await getSessionState(redis, TENANT, SESSION);
    const pausedStep = await getStepState(redis, TENANT, TURN);
    expect(paused).toMatchObject({ status: 'PAUSED', pauseType: 'user_input' });
    expect(pausedStep?.status).toBe('SUCCEEDED');
    expect(isHalfPaused(paused, pausedStep)).toBe(false);
  });
});

describe('the half-paused watchdog', () => {
  it('arms a look when a resume moves the session to RUNNING without putting a step in flight', async () => {
    await setSessionState(redis, session({ pauseType: 'user_input' }));
    await setStepState(redis, turn());
    await pauseForInput({ redis });
    expect(await stallScore()).toBeNull();

    await resumeThatDiedBeforeScheduling();

    const resumedAt = (await getSessionState(redis, TENANT, SESSION))?.lastUpdatedAt ?? 0;
    const score = await stallScore();
    expect(score).toBeGreaterThanOrEqual(resumedAt + HALF_PAUSED_SESSION_GRACE_MS - 1_000);
    expect(score).toBeLessThanOrEqual(resumedAt + HALF_PAUSED_SESSION_GRACE_MS + 1_000);
  });

  it('moves a half-paused session back to PAUSED with the pause contract it had, so a resume is accepted', async () => {
    const { state, nowMs } = await halfPausedPastGrace();
    const step = await getStepState(redis, TENANT, TURN);
    expect(isHalfPaused(state, step)).toBe(true);
    expect(state.requestedInputRef).toBeUndefined();

    const outcome = await settleHalfPausedSession(sweepDeps(), state, step!, await lookAt(nowMs));

    expect(outcome).toBe('repaired');
    const repaired = await getSessionState(redis, TENANT, SESSION);
    expect(repaired).toMatchObject({
      status: 'PAUSED',
      pauseType: 'user_input',
      pauseReason: 'input_required',
      currentStepExecutionId: TURN,
    });
    const contract = (await payloadStore.retrieve(repaired?.requestedInputRef ?? '')) as {
      resumeContract: { mode: string; targetVariableId: string };
    };
    expect(contract.resumeContract).toMatchObject({
      mode: 'primary',
      targetVariableId: CHAT_INPUT,
    });
    expect((await getStepState(redis, TENANT, TURN))?.status).toBe('SUCCEEDED');
    expect(await stallScore()).toBeNull();

    const { entries } = await readSessionEventEntriesBefore(redis, TENANT, SESSION, null, 5);
    const last = entries.at(-1)?.event;
    expect(last).toMatchObject({
      eventType: 'SessionPaused',
      stepExecutionId: TURN,
      requestedInputRef: repaired?.requestedInputRef,
      metadata: { pauseType: 'user_input', prompt: 'Which branch should I ship?' },
    });
    expect(last?.metadata?.['agentResponse']).toBeUndefined();
  });

  it('waits out the grace a resume still scheduling its next turn is owed, writing nothing', async () => {
    const { state } = await halfPausedPastGrace();
    const step = await getStepState(redis, TENANT, TURN);
    const graceEndsAtMs = state.lastUpdatedAt + HALF_PAUSED_SESSION_GRACE_MS;
    await redis.zadd(
      StreamKeys.stepStallCandidatesKey,
      graceEndsAtMs - 60_000,
      `${TENANT}:${SESSION}`,
    );

    const outcome = await settleHalfPausedSession(
      sweepDeps(),
      state,
      step!,
      await lookAt(state.lastUpdatedAt + 1_000),
    );

    expect(outcome).toBe('not_yet');
    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
    expect(await stallScore()).toBe(graceEndsAtMs);
  });

  it('keeps the stall look of a turn scheduled between the grace refresh read and its write', async () => {
    const { state } = await halfPausedPastGrace();
    const step = await getStepState(redis, TENANT, TURN);
    const look = await lookAt(state.lastUpdatedAt + 1_000);
    let armedByTheResume: number | null = null;
    const resumeLands = landingBeforeTheRefreshWrite(async () => {
      await scheduleNextTurn();
      armedByTheResume = await stallScore();
    });

    const outcome = await settleHalfPausedSession(
      { redis: resumeLands, payloadStore: payloadStore as never },
      state,
      step!,
      look,
    );

    expect(outcome).toBe('not_yet');
    expect(armedByTheResume).not.toBeNull();
    expect(armedByTheResume).not.toBe(state.lastUpdatedAt + HALF_PAUSED_SESSION_GRACE_MS);
    expect(await stallScore()).toBe(armedByTheResume);
    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'RUNNING',
      currentStepExecutionId: NEXT_TURN,
    });
  });

  it('leaves a live session alone: one whose current step is in flight', async () => {
    // Resumed and its next turn scheduled and started — the session still
    // carries its last pause type, as every resumed session does.
    const { state, nowMs } = await halfPausedPastGrace();
    const staleLook = await lookAt(nowMs);
    await scheduleNextTurn();
    const live = await getSessionState(redis, TENANT, SESSION);
    const inFlight = await getStepState(redis, TENANT, NEXT_TURN);
    expect(live).toMatchObject({ status: 'RUNNING', pauseType: 'user_input' });

    expect(await settleHalfPausedSession(sweepDeps(), live!, inFlight!, await lookAt(nowMs))).toBe(
      'not_half_paused',
    );
    // Even handed the stale read from before the next turn was scheduled, the
    // write compares the session again and lands nothing.
    const finishedTurn = await getStepState(redis, TENANT, TURN);
    expect(await settleHalfPausedSession(sweepDeps(), state, finishedTurn!, staleLook)).toBe(
      'not_repaired',
    );

    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'RUNNING',
      currentStepExecutionId: NEXT_TURN,
    });
    expect((await getStepState(redis, TENANT, NEXT_TURN))?.status).toBe('STARTED');
  });

  it('leaves a session alone that a resume put a turn in flight on between the read and the write', async () => {
    const { state, nowMs } = await halfPausedPastGrace();
    const step = await getStepState(redis, TENANT, TURN);
    const look = await lookAt(nowMs);
    const pausedBefore = await sessionPausedEvents();
    let armedByTheResume: number | null = null;
    const resumeLands = landingBeforeTheRepairWrite(async () => {
      await scheduleNextTurn();
      armedByTheResume = await stallScore();
    });

    const outcome = await settleHalfPausedSession(
      { redis: resumeLands, payloadStore: payloadStore as never },
      state,
      step!,
      look,
    );

    expect(outcome).toBe('not_repaired');
    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'RUNNING',
      currentStepExecutionId: NEXT_TURN,
    });
    expect((await getStepState(redis, TENANT, NEXT_TURN))?.status).toBe('STARTED');
    expect(await sessionPausedEvents()).toEqual(pausedBefore);
    const { entries } = await readSessionEventEntriesBefore(redis, TENANT, SESSION, null, 1);
    expect(entries.at(-1)?.event).toMatchObject({
      eventType: 'StepScheduled',
      stepExecutionId: NEXT_TURN,
    });
    expect(armedByTheResume).not.toBeNull();
    expect(await stallScore()).toBe(armedByTheResume);
  });

  it('leaves a session alone whose in-flight marker moved since the read, with nothing else changed', async () => {
    const { state, nowMs } = await halfPausedPastGrace();
    const step = await getStepState(redis, TENANT, TURN);
    const look = await lookAt(nowMs);
    const pausedBefore = await sessionPausedEvents();
    const rescored = look.dueAtMs + 30_000;
    const markerMoves = landingBeforeTheRepairWrite(async () => {
      await redis.zadd(StreamKeys.stepStallCandidatesKey, rescored, `${TENANT}:${SESSION}`);
    });

    const outcome = await settleHalfPausedSession(
      { redis: markerMoves, payloadStore: payloadStore as never },
      state,
      step!,
      look,
    );

    expect(outcome).toBe('not_repaired');
    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
    expect(await sessionPausedEvents()).toEqual(pausedBefore);
    expect(await stallScore()).toBe(rescored);
  });

  it('repairs a session paused after its agent completed, which a dead resume left half-paused', async () => {
    // An assistant turn that decides `complete` pauses through the same write
    // as pause_for_input, so a resume that dies over it leaves the same shape.
    const { state, nowMs } = await halfPausedPastGrace('complete');
    const step = await getStepState(redis, TENANT, TURN);
    expect(isHalfPaused(state, step)).toBe(true);

    const outcome = await settleHalfPausedSession(sweepDeps(), state, step!, await lookAt(nowMs));

    expect(outcome).toBe('repaired');
    const repaired = await getSessionState(redis, TENANT, SESSION);
    expect(repaired).toMatchObject({
      status: 'PAUSED',
      pauseType: 'user_input',
      pauseReason: 'input_required',
      currentStepExecutionId: TURN,
    });
    const contract = (await payloadStore.retrieve(repaired?.requestedInputRef ?? '')) as {
      resumeContract: { targetVariableId: string };
    };
    expect(contract.resumeContract.targetVariableId).toBe(CHAT_INPUT);
    expect(await stallScore()).toBeNull();
  });

  it('leaves a finished turn alone that did not pause for input', async () => {
    await setSessionState(redis, session({ pauseType: 'user_input' }));
    await setStepState(redis, turn({ status: 'SUCCEEDED' }));
    const state = await getSessionState(redis, TENANT, SESSION);
    const step = await getStepState(redis, TENANT, TURN);

    const outcome = await settleHalfPausedSession(sweepDeps(), state!, step!, {
      dueAtMs: 0,
      nowMs: state!.lastUpdatedAt + HALF_PAUSED_SESSION_GRACE_MS + 1,
    });

    expect(outcome).toBe('not_half_paused');
    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
  });

  it('leaves a finished turn alone whose recorded decision was a tool call', async () => {
    await setSessionState(redis, session({ pauseType: 'user_input' }));
    await setStepState(redis, turn({ status: 'SUCCEEDED' }));
    await atomicCompleteStep(
      redis,
      TENANT,
      { stepExecutionId: TURN },
      { sessionId: SESSION },
      pauseDecisionEvent('invoke_steps'),
    );
    const state = await getSessionState(redis, TENANT, SESSION);
    const step = await getStepState(redis, TENANT, TURN);

    const outcome = await settleHalfPausedSession(sweepDeps(), state!, step!, {
      dueAtMs: 0,
      nowMs: state!.lastUpdatedAt + HALF_PAUSED_SESSION_GRACE_MS + 1,
    });

    expect(outcome).toBe('not_half_paused');
    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
  });

  it('hands a repaired session to the ordinary resume path, which schedules the next turn on the message', async () => {
    const scheduleStep = vi.fn().mockResolvedValue(NEXT_TURN);
    const resumeRun = createResumeRun({
      deps: { db: {}, redis, payloadStore },
      scheduleStep,
    } as never);
    const resume = () =>
      resumeRun({
        tenantId: TENANT as never,
        runId: SESSION as never,
        stepExecutionId: TURN as never,
        inputRef: inline({ input: 'Ship main.' }) as never,
        traceId: 'trace-2' as never,
        idempotencyKey: 'resume-2' as never,
      });

    const { state, nowMs } = await halfPausedPastGrace();
    const refused = await resume().catch((err: unknown) => err);
    expect((refused as ControlConflictError).conflictCode).toBe('run_not_paused');

    const step = await getStepState(redis, TENANT, TURN);
    expect(await settleHalfPausedSession(sweepDeps(), state, step!, await lookAt(nowMs))).toBe(
      'repaired',
    );

    await expect(resume()).resolves.toEqual({ status: 'RUNNING' });

    expect(scheduleStep).toHaveBeenCalledWith(
      expect.objectContaining({
        stepId: AGENT_STEP,
        context: expect.objectContaining({ runId: SESSION }) as unknown,
      }),
    );
    const resumed = await getSessionState(redis, TENANT, SESSION);
    expect(resumed?.status).toBe('RUNNING');
    expect(resumed?.runtimeState?.variables[CHAT_INPUT]).toMatchObject({
      ref: { kind: 'inline', value: 'Ship main.' },
    });
  });
});

describe('the half-paused scan on shard acquisition', () => {
  /**
   * A session stranded before this code first booted: active, half-paused and
   * long quiet, with no stall candidate armed and no write still to come.
   */
  async function strandedBeforeThisBoot(
    decision: InputPausingDecision = 'pause_for_input',
  ): Promise<void> {
    await setSessionState(redis, session({ pauseType: 'user_input' }));
    await setStepState(redis, turn());
    await markRunActive(redis, TENANT, SESSION);
    await pauseForInput({ redis }, decision);
    await resumeThatDiedBeforeScheduling();
    await redis.zrem(StreamKeys.stepStallCandidatesKey, `${TENANT}:${SESSION}`);
    await redis.hset(
      StreamKeys.sessionStateKey(TENANT, SESSION),
      'lastUpdatedAt',
      String(Date.now() - HALF_PAUSED_SESSION_GRACE_MS - 60_000),
    );
  }

  function shardManagerOwning(ownedShards: number[]) {
    return {
      ownsRun: (runId: string) => ownedShards.includes(shardFor(runId)),
      ownedShards: () => ownedShards,
    };
  }

  /** The hook the shard manager calls on every acquisition, over an empty manifest. */
  function acquireShards(shardIds: number[]): Promise<void> {
    return createShardAcquisitionHook({
      redis,
      manifestRepo: { getByShards: vi.fn(async () => []) } as never,
      snapshotService: {} as never,
      ownsShard: (shardId) => shardIds.includes(shardId),
    })(shardIds);
  }

  /** A Redis whose active-run read fails `failures` times, then answers. */
  function failingActiveRunRead(failures: number): RedisType {
    let left = failures;
    return new Proxy(redis, {
      get(target, prop, receiver) {
        if (prop === 'pipeline' && left > 0) {
          return () => {
            left--;
            throw new Error('active runs unreadable');
          };
        }
        const value = Reflect.get(target, prop, receiver) as unknown;
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    });
  }

  /**
   * A Redis whose active-run pipeline runs `failures` times with every command
   * answering an error, as a pipeline does when Redis refuses the reads, then answers.
   */
  function activeRunReadAnsweringErrors(failures: number): RedisType {
    let left = failures;
    return new Proxy(redis, {
      get(target, prop, receiver) {
        if (prop === 'pipeline') {
          return () => {
            const pipeline = target.pipeline();
            if (left <= 0) return pipeline;
            left--;
            const exec = pipeline.exec.bind(pipeline);
            pipeline.exec = async () => {
              const results = (await exec()) ?? [];
              return results.map((): [Error, null] => [
                new Error('LOADING Redis is loading'),
                null,
              ]);
            };
            return pipeline;
          };
        }
        const value = Reflect.get(target, prop, receiver) as unknown;
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    });
  }

  /** A schedule that holds each retry until the test runs it. */
  function heldRetries() {
    const held: { run: () => void; delayMs: number }[] = [];
    return {
      held,
      schedule: (run: () => void, delayMs: number) => held.push({ run, delayMs }),
      /** Runs the next held retry and waits for its scan to settle. */
      async runNext(): Promise<void> {
        const next = held.shift();
        if (!next) throw new Error('no retry is held');
        next.run();
        await vi.waitFor(async () => {
          if (held.length === 0 && (await stallScore()) === null) {
            throw new Error('retry still running');
          }
        });
      },
    };
  }

  function stallWatchdogPass(ownedShards: number[]) {
    return createProcessDueTimers({
      deps: {
        redis,
        payloadStore,
        consumerName: 'test-consumer',
        shardManager: shardManagerOwning(ownedShards),
      },
      stallWatchdog: { lastStepStallScanMs: 0 },
      applyResult: vi.fn(),
      forceCompleteInFlightStep: vi.fn(),
    } as never)();
  }

  /** Boot as the orchestrator runs it: the shards acquired, then orphan recovery. */
  async function recoverOrphanedSessions(ownedShards: number[]) {
    await acquireShards(ownedShards);
    return createRecoverOrphanedSessions({
      deps: { redis, payloadStore, shardManager: shardManagerOwning(ownedShards) },
      applyResult: vi.fn(),
      forceCompleteInFlightStep: vi.fn(),
    } as never)();
  }

  it('finds and repairs a session stranded before it booted, with no stall candidate and no new write', async () => {
    await strandedBeforeThisBoot();
    const stranded = await getSessionState(redis, TENANT, SESSION);
    expect(isHalfPaused(stranded, await getStepState(redis, TENANT, TURN))).toBe(true);
    expect(await stallScore()).toBeNull();

    await recoverOrphanedSessions([shardFor(SESSION)]);

    const repaired = await getSessionState(redis, TENANT, SESSION);
    expect(repaired).toMatchObject({
      status: 'PAUSED',
      pauseType: 'user_input',
      pauseReason: 'input_required',
      currentStepExecutionId: TURN,
    });
    expect(repaired?.requestedInputRef).toBeDefined();
    expect((await sessionPausedEvents()).at(-1)?.metadata).toMatchObject({
      repairedHalfPausedSession: true,
    });
    expect(await stallScore()).toBeNull();
  });

  it('finds and repairs a session paused after its agent completed and stranded before it booted', async () => {
    await strandedBeforeThisBoot('complete');
    expect(
      isHalfPaused(
        await getSessionState(redis, TENANT, SESSION),
        await getStepState(redis, TENANT, TURN),
      ),
    ).toBe(true);
    expect(await stallScore()).toBeNull();

    await recoverOrphanedSessions([shardFor(SESSION)]);

    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'PAUSED',
      pauseType: 'user_input',
      pauseReason: 'input_required',
      currentStepExecutionId: TURN,
    });
    expect((await sessionPausedEvents()).at(-1)?.metadata).toMatchObject({
      repairedHalfPausedSession: true,
    });
    expect(await stallScore()).toBeNull();
  });

  it('leaves a stranded session on a shard it does not own to that shard’s owner', async () => {
    await strandedBeforeThisBoot();

    await recoverOrphanedSessions([(shardFor(SESSION) + 1) % 128]);

    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
    expect(await stallScore()).toBeNull();
  });

  it('arms nothing for a resumed session whose next turn is in flight', async () => {
    await strandedBeforeThisBoot();
    await scheduleNextTurn();
    const armedByTheTurn = await stallScore();

    await recoverOrphanedSessions([shardFor(SESSION)]);

    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'RUNNING',
      currentStepExecutionId: NEXT_TURN,
    });
    expect(armedByTheTurn).not.toBeNull();
  });

  it('arms and repairs a stranded session on a shard acquired after startup, with no stall candidate', async () => {
    await strandedBeforeThisBoot();
    const bootShard = (shardFor(SESSION) + 1) % 128;
    await recoverOrphanedSessions([bootShard]);
    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
    expect(await stallScore()).toBeNull();

    await acquireShards([shardFor(SESSION)]);
    expect(await stallScore()).not.toBeNull();

    const processDueTimers = createProcessDueTimers({
      deps: {
        redis,
        payloadStore,
        consumerName: 'test-consumer',
        shardManager: shardManagerOwning([bootShard, shardFor(SESSION)]),
      },
      stallWatchdog: { lastStepStallScanMs: 0 },
      applyResult: vi.fn(),
      forceCompleteInFlightStep: vi.fn(),
    } as never);
    await processDueTimers();

    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'PAUSED',
      pauseType: 'user_input',
      pauseReason: 'input_required',
      currentStepExecutionId: TURN,
    });
    expect((await sessionPausedEvents()).at(-1)?.metadata).toMatchObject({
      repairedHalfPausedSession: true,
    });
    expect(await stallScore()).toBeNull();
  });

  it('logs a failed scan and still completes the acquisition', async () => {
    await strandedBeforeThisBoot();
    const retries = heldRetries();

    await expect(
      createShardAcquisitionHook({
        redis: failingActiveRunRead(Infinity),
        manifestRepo: { getByShards: vi.fn(async () => []) } as never,
        snapshotService: {} as never,
        ownsShard: () => true,
        schedule: retries.schedule,
      })([shardFor(SESSION)]),
    ).resolves.toBeUndefined();
    expect(await stallScore()).toBeNull();
    expect(retries.held).toHaveLength(1);
  });

  it('retries a scan that failed once, and the retry arms the stranded session for repair', async () => {
    await strandedBeforeThisBoot();
    const shard = shardFor(SESSION);
    const retries = heldRetries();
    const scan = createHalfPausedAcquisitionScan(failingActiveRunRead(1), {
      ownsShard: (shardId) => shardId === shard,
      schedule: retries.schedule,
    });

    await expect(scan([shard])).resolves.toBe(0);
    expect(await stallScore()).toBeNull();
    expect(retries.held.map(({ delayMs }) => delayMs)).toEqual([HALF_PAUSED_SCAN_RETRY_BASE_MS]);

    await retries.runNext();
    expect(await stallScore()).not.toBeNull();
    expect(retries.held).toHaveLength(0);

    await stallWatchdogPass([shard]);
    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'PAUSED',
      pauseType: 'user_input',
      pauseReason: 'input_required',
      currentStepExecutionId: TURN,
    });
    expect((await sessionPausedEvents()).at(-1)?.metadata).toMatchObject({
      repairedHalfPausedSession: true,
    });
    expect(await stallScore()).toBeNull();
  });

  it('fails a scan whose active-run read answers an error, and retries it until the read completes', async () => {
    await strandedBeforeThisBoot();
    const shard = shardFor(SESSION);

    await expect(
      armStrandedHalfPausedSessions(activeRunReadAnsweringErrors(1), [shard]),
    ).rejects.toThrow('LOADING');
    expect(await stallScore()).toBeNull();

    const retries = heldRetries();
    const scan = createHalfPausedAcquisitionScan(activeRunReadAnsweringErrors(1), {
      ownsShard: (shardId) => shardId === shard,
      schedule: retries.schedule,
    });
    await expect(scan([shard])).resolves.toBe(0);
    expect(await stallScore()).toBeNull();
    expect(retries.held.map(({ delayMs }) => delayMs)).toEqual([HALF_PAUSED_SCAN_RETRY_BASE_MS]);

    await retries.runNext();
    expect(await stallScore()).not.toBeNull();
    expect(retries.held).toHaveLength(0);

    await stallWatchdogPass([shard]);
    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'PAUSED',
      pauseType: 'user_input',
      pauseReason: 'input_required',
      currentStepExecutionId: TURN,
    });
    expect(await stallScore()).toBeNull();
  });

  it('backs off between retries of a scan that keeps failing, until one succeeds', async () => {
    await strandedBeforeThisBoot();
    const shard = shardFor(SESSION);
    const retries = heldRetries();
    const scan = createHalfPausedAcquisitionScan(failingActiveRunRead(3), {
      ownsShard: (shardId) => shardId === shard,
      schedule: retries.schedule,
    });

    await scan([shard]);
    await retries.runNext();
    await retries.runNext();
    expect(await stallScore()).toBeNull();
    expect(retries.held.map(({ delayMs }) => delayMs)).toEqual([
      HALF_PAUSED_SCAN_RETRY_BASE_MS * 4,
    ]);

    await retries.runNext();
    expect(await stallScore()).not.toBeNull();
    expect(retries.held).toHaveLength(0);
  });

  it('stops retrying a failed scan once the shard is no longer owned', async () => {
    await strandedBeforeThisBoot();
    const shard = shardFor(SESSION);
    let owned = true;
    const retries = heldRetries();
    const scan = createHalfPausedAcquisitionScan(failingActiveRunRead(1), {
      ownsShard: (shardId) => owned && shardId === shard,
      schedule: retries.schedule,
    });

    await scan([shard]);
    expect(retries.held).toHaveLength(1);
    owned = false;
    retries.held.shift()?.run();
    await new Promise((resolve) => setImmediate(resolve));

    expect(retries.held).toHaveLength(0);
    expect(await stallScore()).toBeNull();
  });
});
