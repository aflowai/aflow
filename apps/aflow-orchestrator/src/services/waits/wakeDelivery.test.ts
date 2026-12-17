/**
 * A conversation's own wake, end to end: `agent.schedule.wake` arms it in a
 * turn, and the wait delivery cycle posts its input to the conversation's
 * room and starts its next turn when its time comes. A cancelled or
 * superseded wake posts nothing, and one whose conversation has ended is
 * logged as undelivered.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { claimEndedWaits, WAKE_SLOTS_KEY } from '@aflow/cybernetic-runtime';
import { WAIT_WAITERS_KEY } from '@aflow/redis';
import {
  CANCEL_WAKE_OPERATION_ID,
  MAX_ARMED_WAKES_PER_CONVERSATION,
  WAKE_ACTOR_ID,
  WAKE_DUE_KIND,
  WAKE_OPERATION_ID,
  type StepDefinition,
  type WakeArmOutput,
} from '@aflow/schemas';
import type { BackgroundTaskLogger } from '@aflow/lib';
import type { HarnessDeps } from '../cybernetic/harness/types.js';
import type { InlineHandlerArgs } from '../SessionOrchestrator/handlers/inlineOps/types.js';
import {
  handleWakeArm,
  handleWakeCancel,
} from '../SessionOrchestrator/handlers/inlineOps/scheduleWake.js';
import { runWaitDeliveryCycle } from './waitDelivery.js';

const { mockQueueMessage, mockWake, mockIsLive, mockSuccess, mockError } = vi.hoisted(() => ({
  mockQueueMessage: vi.fn(),
  mockWake: vi.fn(),
  mockIsLive: vi.fn(),
  mockSuccess: vi.fn(),
  mockError: vi.fn(),
}));

vi.mock('../SessionOrchestrator/helpers/queuedMessage.js', () => ({
  queueMessageForNextTurn: (...args: unknown[]) => mockQueueMessage(...args),
}));
vi.mock('../cybernetic/harness/sessionWakeup.js', () => ({
  wakeSessionForWait: (...args: unknown[]) => mockWake(...args),
}));
vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/cybernetic-runtime')>()),
  isLiveConversation: (...args: unknown[]) => mockIsLive(...args),
}));
vi.mock('../SessionOrchestrator/handlers/inlineOps/helpers.js', () => ({
  emitStepSuccess: (...args: unknown[]) => mockSuccess(...args),
  emitStepError: (...args: unknown[]) => mockError(...args),
}));

const TENANT = 'a0000000-0000-4000-8000-00000000a1a3';
const SPACE = '5e1d0000-0000-4000-8000-00000000a1a3';
const SESSION = 'c0ffee00-0000-4000-8000-00000000a1a3';
/** 2027-01-15T08:00:00.000Z */
const T0 = 1_800_000_000_000;
const MINUTE = 60_000;

const ctx = { maxBatch: 50, budgetExhausted: () => false, mode: 'enabled' as const };

let redis: Redis;
let harnessDeps: HarnessDeps;
let logger: BackgroundTaskLogger & { warn: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  redis = new RedisMock() as unknown as Redis;
  await redis.flushall();
  harnessDeps = { redis, db: {} } as unknown as HarnessDeps;
  logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: vi.fn(),
    error: () => undefined,
  };
  mockQueueMessage.mockReset().mockResolvedValue({ eventId: 'e', messageSeq: 1 });
  mockWake.mockReset().mockResolvedValue('woke');
  mockIsLive.mockReset().mockResolvedValue(true);
  mockSuccess.mockReset();
  mockError.mockReset();
});

function argsFor(operation: string): InlineHandlerArgs {
  return {
    redis,
    payloadStore: {} as never,
    context: { tenantId: TENANT, spaceId: SPACE, runId: SESSION, traceId: 't' } as never,
    stepDef: { stepId: 's', stepType: 'agent', operation } as unknown as StepDefinition,
    stepExecutionId: 'exec' as never,
    idempotencyKey: 'idem' as never,
    resolvedInputRef: 'inline:e30=',
    attempt: 1,
    scheduledAtMs: 0,
  };
}

async function arm(input: Record<string, unknown>, nowMs = T0): Promise<WakeArmOutput> {
  mockSuccess.mockClear();
  mockError.mockClear();
  await handleWakeArm(argsFor(WAKE_OPERATION_ID), input, 0, nowMs);
  expect(mockError).not.toHaveBeenCalled();
  return mockSuccess.mock.calls[0]?.[1] as WakeArmOutput;
}

async function armRefused(input: Record<string, unknown>, nowMs = T0): Promise<[string, string]> {
  mockError.mockClear();
  await handleWakeArm(argsFor(WAKE_OPERATION_ID), input, 0, nowMs);
  const call = mockError.mock.calls[0];
  return [call?.[1] as string, call?.[2] as string];
}

async function cycleAt(nowMs: number) {
  return runWaitDeliveryCycle({ harnessDeps, logger, now: () => nowMs }, ctx);
}

function posted(): Array<{ body: string; actorUserId: string; sessionId: string }> {
  return mockQueueMessage.mock.calls.map(
    (call) => call[2] as { body: string; actorUserId: string; sessionId: string },
  );
}

describe('a wake armed with a delay', () => {
  it('fires at its time, with its input, and starts the next turn once', async () => {
    const armed = await arm({
      delaySeconds: 1800,
      input: 'Read the AAPL position. Exit below 182.50.',
    });
    expect(armed).toMatchObject({ state: 'armed', key: 'next' });
    expect(armed.dueAt).toBe(new Date(T0 + 30 * MINUTE).toISOString());

    await cycleAt(T0 + 30 * MINUTE - 1);
    expect(mockQueueMessage).not.toHaveBeenCalled();

    await cycleAt(T0 + 30 * MINUTE);
    await cycleAt(T0 + 31 * MINUTE);

    expect(posted()).toHaveLength(1);
    expect(posted()[0]).toMatchObject({ actorUserId: WAKE_ACTOR_ID, sessionId: SESSION });
    expect(posted()[0]?.body).toContain('Read the AAPL position. Exit below 182.50.');
    expect(posted()[0]?.body).toContain(`Your wake ${armed.wakeId} (key "next")`);
    expect(mockWake).toHaveBeenCalledTimes(1);
    expect(mockWake.mock.calls[0]?.[2]).toBe(SESSION);
    expect(await redis.hlen(WAKE_SLOTS_KEY(TENANT, SESSION))).toBe(0);
  });

  it('arrives with a JSON input as JSON', async () => {
    await arm({ delaySeconds: 60, input: { symbol: 'AAPL', stop: 182.5 } });

    await cycleAt(T0 + MINUTE);

    const body = posted()[0]?.body ?? '';
    expect(JSON.parse(body.slice(body.indexOf('{')))).toEqual({ symbol: 'AAPL', stop: 182.5 });
  });

  it('is tried again where the session could not be woken yet, and still arrives', async () => {
    mockWake.mockResolvedValueOnce('rate_limited');
    await arm({ delaySeconds: 60, input: 'check' });

    await cycleAt(T0 + MINUTE);
    // Taken for delivery: a cancel now finds nothing to cancel.
    await handleWakeCancel(argsFor(CANCEL_WAKE_OPERATION_ID), {}, 0);
    expect(mockError.mock.calls[0]?.[1]).toBe('WAKE_NOT_ARMED');
    await cycleAt(T0 + MINUTE + 1);

    // The room post is keyed by the wait, so the retry posts the same message.
    expect(new Set(posted().map((post) => post.body)).size).toBe(1);
    expect(mockWake).toHaveBeenCalledTimes(2);
    await cycleAt(T0 + 5 * MINUTE);
    expect(mockWake).toHaveBeenCalledTimes(2);
  });
});

describe('a wake armed with an absolute time', () => {
  it('fires at that instant, whatever offset names it', async () => {
    // 11:00 at +01:00 is 10:00Z, two hours after T0.
    const armed = await arm({ at: '2027-01-15T11:00:00+01:00', input: 'Close the day.' });
    expect(armed.dueAt).toBe(new Date(T0 + 120 * MINUTE).toISOString());

    await cycleAt(T0 + 120 * MINUTE - 1);
    expect(mockQueueMessage).not.toHaveBeenCalled();
    await cycleAt(T0 + 120 * MINUTE);

    expect(posted()).toHaveLength(1);
    expect(posted()[0]?.body).toContain('Close the day.');
  });

  it('keeps a wake past the longest event wait, and fires it days later', async () => {
    const armed = await arm({ at: '2027-01-18T08:00:00Z', input: 'Monday open.' });
    const waiters = WAIT_WAITERS_KEY({
      tenantId: TENANT,
      spaceId: SPACE,
      kind: WAKE_DUE_KIND,
      subject: armed.wakeId,
    });
    expect(await redis.ttl(waiters)).toBeGreaterThan(3 * 24 * 3600);

    await cycleAt(T0 + 3 * 24 * 60 * MINUTE);

    expect(posted()[0]?.body).toContain('Monday open.');
  });

  it('refuses an instant already past, and names the time now', async () => {
    const [code, message] = await armRefused({ at: '2027-01-15T07:00:00Z', input: 'late' });

    expect(code).toBe('INVALID_WAKE');
    expect(message).toContain('It is now 2027-01-15T08:00:00.000Z');
  });

  it('refuses both a delay and an instant, and neither', async () => {
    expect(
      (await armRefused({ delaySeconds: 60, at: '2027-01-15T09:00:00Z', input: 'x' }))[0],
    ).toBe('INVALID_WAKE');
    expect((await armRefused({ input: 'x' }))[0]).toBe('INVALID_WAKE');
  });
});

describe('a wake that does not fire', () => {
  it('posts nothing once cancelled', async () => {
    const armed = await arm({ delaySeconds: 600, input: 'never' });

    mockSuccess.mockClear();
    await handleWakeCancel(argsFor(CANCEL_WAKE_OPERATION_ID), { key: 'next' }, 0);
    expect(mockSuccess.mock.calls[0]?.[1]).toMatchObject({
      wakeId: armed.wakeId,
      state: 'cancelled',
    });

    await cycleAt(T0 + 20 * MINUTE);
    expect(mockQueueMessage).not.toHaveBeenCalled();
  });

  it('fails a second cancel of the same key', async () => {
    await arm({ delaySeconds: 600, input: 'once' });
    await handleWakeCancel(argsFor(CANCEL_WAKE_OPERATION_ID), { key: 'next' }, 0);
    expect(mockError).not.toHaveBeenCalled();

    await handleWakeCancel(argsFor(CANCEL_WAKE_OPERATION_ID), { key: 'next' }, 0);

    expect(mockError.mock.calls[0]?.[1]).toBe('WAKE_NOT_ARMED');
  });

  it('fails a cancel of a key that holds no wake', async () => {
    await handleWakeCancel(argsFor(CANCEL_WAKE_OPERATION_ID), { key: 'fills' }, 0);

    expect(mockError.mock.calls[0]?.[1]).toBe('WAKE_NOT_ARMED');
  });

  it('posts only the later wake where a second one supersedes the first', async () => {
    const first = await arm({ delaySeconds: 1800, input: 'first' });
    const second = await arm({ delaySeconds: 3600, input: 'second' });
    expect(second.superseded).toEqual({
      wakeId: first.wakeId,
      key: 'next',
      dueAt: first.dueAt,
    });

    await cycleAt(T0 + 30 * MINUTE);
    expect(mockQueueMessage).not.toHaveBeenCalled();
    await cycleAt(T0 + 60 * MINUTE);

    expect(posted().map((post) => post.body.split('\n\n')[1])).toEqual(['second']);
  });

  it('posts nothing where it came due and was superseded before its delivery', async () => {
    await arm({ delaySeconds: 60, input: 'stale' });
    // Its window closed and a claimant died holding it.
    expect(await claimEndedWaits(redis, T0 + MINUTE, 10)).toHaveLength(1);
    await arm({ delaySeconds: 600, input: 'fresh' }, T0 + MINUTE);

    // The lapsed lease hands it back to a later cycle.
    await cycleAt(T0 + 4 * MINUTE);
    expect(mockQueueMessage).not.toHaveBeenCalled();
    await cycleAt(T0 + 11 * MINUTE);

    expect(posted().map((post) => post.body.split('\n\n')[1])).toEqual(['fresh']);
  });

  it('keeps wakes under other keys apart', async () => {
    await arm({ delaySeconds: 60, input: 'fills', key: 'fills' });
    await arm({ delaySeconds: 120, input: 'close', key: 'close' });

    await cycleAt(T0 + 2 * MINUTE);

    expect(posted().map((post) => post.body.split('\n\n')[1])).toEqual(['fills', 'close']);
  });

  it('refuses a key past the most a conversation may hold', async () => {
    for (let i = 0; i < MAX_ARMED_WAKES_PER_CONVERSATION; i++) {
      await arm({ delaySeconds: 600, input: 'x', key: `k${String(i)}` });
    }

    const [code, message] = await armRefused({ delaySeconds: 600, input: 'x', key: 'one-more' });
    expect(code).toBe('TOO_MANY_WAKES');
    expect(message).toContain('k0');
    // Arming a key it holds still supersedes.
    expect((await arm({ delaySeconds: 900, input: 'y', key: 'k0' })).superseded).toBeDefined();
  });
});

describe('a wake that outlives its conversation', () => {
  it('posts nothing, is not tried again, and is logged as undelivered with its key', async () => {
    const armed = await arm({ delaySeconds: 60, input: 'too late', key: 'exit' });
    mockIsLive.mockResolvedValue(false);

    await cycleAt(T0 + MINUTE);
    await cycleAt(T0 + 10 * MINUTE);

    expect(mockQueueMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[wait-delivery] wake undelivered: its conversation has ended',
      expect.objectContaining({ waitId: armed.wakeId, key: 'exit', sessionId: SESSION }),
    );
  });
});
