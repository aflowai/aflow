/**
 * Arming a wake swaps its slot before the wake registers. Where the
 * registration throws, the slot gets back what it held, so the wake it
 * replaced still arrives and is not lost behind the error.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { WAIT_WAITERS_KEY } from '@aflow/redis';
import { WAKE_DUE_KIND } from '@aflow/schemas';
import { armWake, readArmedWakes, WAKE_SLOTS_KEY } from '../wakes.js';

const { registerFailure } = vi.hoisted(() => ({
  registerFailure: { armed: false, before: async (): Promise<void> => undefined },
}));

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  return {
    ...actual,
    registerWait: async (...args: Parameters<typeof actual.registerWait>) => {
      if (registerFailure.armed) {
        registerFailure.armed = false;
        await registerFailure.before();
        throw new Error('registration lost');
      }
      return actual.registerWait(...args);
    },
  };
});

const TENANT = 'a0000000-0000-4000-8000-00000000a1a4';
const SPACE = '5e1d0000-0000-4000-8000-00000000a1a4';
const SESSION = 'c0ffee00-0000-4000-8000-00000000a1a4';
/** 2027-01-15T08:00:00.000Z */
const T0 = 1_800_000_000_000;
const MINUTE = 60_000;

let redis: Redis;

beforeEach(async () => {
  redis = new RedisMock() as unknown as Redis;
  await redis.flushall();
  registerFailure.armed = false;
  registerFailure.before = async () => undefined;
});

function armAt(key: string, input: string, dueAtMs: number) {
  return armWake(
    redis,
    { tenantId: TENANT, spaceId: SPACE, sessionId: SESSION, key, input, dueAtMs },
    T0,
  );
}

function waitersOf(wakeId: string): Promise<Record<string, string>> {
  return redis.hgetall(
    WAIT_WAITERS_KEY({ tenantId: TENANT, spaceId: SPACE, kind: WAKE_DUE_KIND, subject: wakeId }),
  );
}

describe('a wake whose registration throws', () => {
  it('gives its slot back the wake it replaced, whose window stays open', async () => {
    const first = await armAt('next', 'first', T0 + 30 * MINUTE);
    if (!('armed' in first)) throw new Error('the first wake was refused');

    registerFailure.armed = true;
    await expect(armAt('next', 'second', T0 + 60 * MINUTE)).rejects.toThrow('registration lost');

    expect(await readArmedWakes(redis, { tenantId: TENANT, sessionId: SESSION })).toEqual([
      first.armed,
    ]);
    expect(Object.keys(await waitersOf(first.armed.wakeId))).toContain(first.armed.wakeId);

    // Armed again, the key supersedes the first wake as if the failure never happened.
    const third = await armAt('next', 'third', T0 + 90 * MINUTE);
    expect('armed' in third && third.superseded).toEqual(first.armed);
  });

  it('leaves its slot empty where it replaced none', async () => {
    registerFailure.armed = true;
    await expect(armAt('fills', 'only', T0 + 30 * MINUTE)).rejects.toThrow('registration lost');

    expect(await redis.hlen(WAKE_SLOTS_KEY(TENANT, SESSION))).toBe(0);
  });

  it('leaves alone a slot that another arming took before the failure', async () => {
    await armAt('next', 'first', T0 + 30 * MINUTE);
    const slotsKey = WAKE_SLOTS_KEY(TENANT, SESSION);
    let concurrent = '';
    registerFailure.armed = true;
    registerFailure.before = async () => {
      const result = await armAt('next', 'concurrent', T0 + 45 * MINUTE);
      if (!('armed' in result)) throw new Error('the concurrent wake was refused');
      concurrent = (await redis.hget(slotsKey, 'next')) ?? '';
    };

    await expect(armAt('next', 'failing', T0 + 60 * MINUTE)).rejects.toThrow('registration lost');

    expect(concurrent).not.toBe('');
    expect(await redis.hget(slotsKey, 'next')).toBe(concurrent);
  });
});
