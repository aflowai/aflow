/**
 * A schedule's end notice is read before the end. A conversation resting at
 * its prompt is woken for it. One that is busy or out of event-driven turns
 * is woken for it later, by its settle or by an event-wake timer. One that
 * cannot be woken at all hands the notice back to the next firing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { sessionHasDeclaredWait } from '@aflow/redis';
import type { HarnessDeps } from '../cybernetic/harness/types.js';
import type { ScheduleEndingNotice } from '../scheduleEnding.js';

const { mockQueueMessage, mockWake, mockRehydrateIfAbsent, mockSessionState } = vi.hoisted(() => ({
  mockQueueMessage: vi.fn(),
  mockWake: vi.fn(),
  mockRehydrateIfAbsent: vi.fn(),
  mockSessionState: vi.fn(),
}));

vi.mock('../SessionOrchestrator/helpers/queuedMessage.js', () => ({
  queueMessageForNextTurn: (...args: unknown[]) => mockQueueMessage(...args),
}));
vi.mock('../cybernetic/harness/sessionWakeup.js', () => ({
  wakeSessionForRunWakeups: (...args: unknown[]) => mockWake(...args),
}));
vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/cybernetic-runtime')>()),
  rehydratePausedRunIfAbsent: (...args: unknown[]) => mockRehydrateIfAbsent(...args),
}));
vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/redis')>()),
  getSessionStateSafe: (...args: unknown[]) => mockSessionState(...args),
}));

const { deliverScheduleEndNotice } = await import('../scheduleEndNotice.js');

const TENANT = 'a0000000-0000-4000-8000-0000000e4d51';
const SESSION = 'd0000000-0000-4000-8000-0000000e4d51';

const notice: ScheduleEndingNotice = {
  tenantId: TENANT,
  spaceId: 'b0000000-0000-4000-8000-0000000e4d51',
  scheduleId: 'c0000000-0000-4000-8000-0000000e4d51',
  scheduleName: 'Intraday desk',
  kind: 'cron',
  sessionId: SESSION,
  maxFirings: 50,
  expiresAt: null,
  ending: { reason: 'firing_cap', firingsLeft: 2, key: 'firing_cap:50' },
};

let redis: Redis;
let deps: HarnessDeps;

beforeEach(() => {
  vi.clearAllMocks();
  redis = new RedisMock() as unknown as Redis;
  deps = { redis, db: {} as never, payloadStore: {} as never } as HarnessDeps;
  mockQueueMessage.mockResolvedValue({ messageSeq: 3 });
  mockSessionState.mockResolvedValue({ ok: true, state: { status: 'PAUSED' } });
});

describe('a posted notice is woken for, now or later', () => {
  for (const wake of ['woke', 'deferred', 'rate_limited', 'retrying', 'coalesced']) {
    it(`a wake that answers ${wake} leaves the notice marked for the next boundary`, async () => {
      mockWake.mockResolvedValue(wake);
      await expect(deliverScheduleEndNotice(deps, notice)).resolves.toBe('delivered');
      expect(await sessionHasDeclaredWait(redis, TENANT, SESSION)).toBe(true);
      expect(mockWake).toHaveBeenCalledWith(deps, TENANT, SESSION, {
        knownState: { status: 'PAUSED' },
        armWakeOnStoreError: true,
      });
    });
  }

  it('a conversation gone cold after the post hands the notice back to the next firing', async () => {
    mockSessionState
      .mockResolvedValueOnce({ ok: true, state: { status: 'PAUSED' } })
      .mockResolvedValueOnce({ ok: false });
    await expect(deliverScheduleEndNotice(deps, notice)).resolves.toBe('retry');
    expect(mockWake).not.toHaveBeenCalled();
  });

  it('an ended conversation is not posted to', async () => {
    mockSessionState.mockResolvedValue({ ok: true, state: { status: 'SUCCEEDED' } });
    await expect(deliverScheduleEndNotice(deps, notice)).resolves.toBe('session_gone');
    expect(mockQueueMessage).not.toHaveBeenCalled();
    expect(mockWake).not.toHaveBeenCalled();
  });
});
