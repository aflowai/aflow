/**
 * Contract (`docs/dev/harness-integration-bridge.md` §3.5): a bridge binding's
 * lifetime counts from each dispatch of the harness step. A retry's dispatch
 * binds again with a full lifetime, and a binding expires one lifetime after
 * its dispatch. `flowStepHarnessBridge.test.ts` holds the run whose harness
 * step waits after the run starts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import {
  endHarnessBridge,
  HARNESS_BRIDGE_TTL_SECONDS,
  harnessBridgeBindingKey,
  readHarnessBridgeBinding,
} from '@aflow/redis';
import { openHarnessBridgeAtDispatch } from '../dispatch.js';
import { deriveHarnessBridgeSurface } from '../surface.js';
import { capabilities, inputs } from './fixtures.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SPACE = '22222222-2222-4222-9222-222222222222';
const SESSION = '33333333-3333-4333-9333-333333333333';
const HARNESS = '44444444-4444-4444-9444-000000000001';
const RUN_STARTED_AT = Date.UTC(2026, 0, 1);
const LIFETIME_MS = HARNESS_BRIDGE_TTL_SECONDS * 1000;

let redis: RedisType;

function surface() {
  const decision = deriveHarnessBridgeSurface({
    capabilities: capabilities(),
    inputs: inputs(),
    scope: () => null,
  });
  if (!decision.allowed || decision.surface === null) throw new Error('no surface');
  return decision.surface;
}

async function dispatch() {
  await openHarnessBridgeAtDispatch(
    { redis, payloadStore: { storeContentAddressed: vi.fn() } as never },
    {
      tenantId: TENANT,
      sessionId: SESSION,
      spaceId: SPACE,
      harnessStepExecutionId: HARNESS,
      harnessStepId: 'run_harness',
      surface: surface(),
    },
  );
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(RUN_STARTED_AT);
  redis = new Redis() as unknown as RedisType;
  await redis.flushall();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a bridge binding's lifetime", () => {
  it('starts again in full for a retry dispatched after the failed attempt ended', async () => {
    await dispatch();
    vi.setSystemTime(RUN_STARTED_AT + LIFETIME_MS - 60_000);
    expect(await endHarnessBridge(redis, TENANT, HARNESS)).toBe(true);
    expect(await redis.exists(harnessBridgeBindingKey(TENANT, HARNESS))).toBe(0);

    await dispatch();

    expect(await redis.ttl(harnessBridgeBindingKey(TENANT, HARNESS))).toBe(
      HARNESS_BRIDGE_TTL_SECONDS,
    );
    vi.setSystemTime(RUN_STARTED_AT + LIFETIME_MS + 60_000);
    expect(await readHarnessBridgeBinding(redis, TENANT, HARNESS)).not.toBeNull();
  });

  it('expires on schedule once the harness has run its full lifetime past dispatch', async () => {
    const dispatchedAt = RUN_STARTED_AT + 30 * 60_000;
    vi.setSystemTime(dispatchedAt);
    await dispatch();

    vi.setSystemTime(dispatchedAt + LIFETIME_MS - 1_000);
    expect(await readHarnessBridgeBinding(redis, TENANT, HARNESS)).not.toBeNull();

    vi.setSystemTime(dispatchedAt + LIFETIME_MS + 1_000);
    expect(await readHarnessBridgeBinding(redis, TENANT, HARNESS)).toBeNull();
  });
});
