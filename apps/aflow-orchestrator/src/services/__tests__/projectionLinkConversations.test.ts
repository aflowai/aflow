/**
 * Plan 351 P5 — when a root run reaches a terminal state, the platform closes
 * each conversation over a link it opened. Projection sees every terminal
 * transition, so it is where the close runs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionHotState } from '@aflow/redis';

const TENANT = 'a0000000-0000-4000-8000-000000000351';
const SPACE = '5e1d0000-0000-4000-8000-000000000351';
const SESSION = 'c01d0000-0000-4000-8000-000000000351';

const hot = vi.hoisted(() => ({ state: undefined as SessionHotState | undefined }));

vi.mock('@aflow/redis', async () => {
  const actual = await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis');
  return {
    ...actual,
    claimProjectionCandidates: () =>
      Promise.resolve([
        { tenantId: TENANT, runId: SESSION, version: 1, leaseUntilMs: Date.now() + 30_000 },
      ]),
    getSessionStateSafe: () => Promise.resolve({ ok: true, state: hot.state }),
    readDurableEventEntries: () => Promise.resolve({ entries: [], lastId: '0', oldestId: null }),
    ackProjection: () => Promise.resolve(true),
    publishActionCenterWake: () => undefined,
    deleteRecoveryData: () => Promise.resolve(),
  };
});
vi.mock('@aflow/database', async () => {
  const actual = await vi.importActual<typeof import('@aflow/database')>('@aflow/database');
  const chain = (result: unknown): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) =>
        key === 'then'
          ? (resolve: (value: unknown) => void) => resolve(result)
          : () => chain(result),
    });
  const tx = {
    insert: () => chain([{ sessionId: SESSION }]),
    select: () => chain([{ cursor: null, status: null }]),
    update: () => chain([]),
  };
  return {
    ...actual,
    withTenantSchema: (_db: unknown, _ctx: unknown, fn: (t: unknown) => Promise<unknown>) => fn(tx),
  };
});
vi.mock('@aflow/cybernetic-runtime', async () => {
  const actual = await vi.importActual<typeof import('@aflow/cybernetic-runtime')>(
    '@aflow/cybernetic-runtime',
  );
  return { ...actual, bumpAttentionGeneration: () => Promise.resolve() };
});
vi.mock('../hotStateSnapshot.js', () => ({ buildHotStateSnapshot: () => Promise.resolve(null) }));
vi.mock('../pauseNotificationRouter.js', () => ({
  routePauseNotifications: () => Promise.resolve(),
}));
vi.mock('../errorReportAssembly.js', () => ({ assembleErrorReport: () => Promise.resolve() }));

const { createProjectionWorker } = await import('../ProjectionWorker.js');

function session(status: string, parentSessionId?: string): SessionHotState {
  const now = Date.now();
  return {
    tenantId: TENANT,
    sessionId: SESSION,
    spaceId: SPACE,
    target: { kind: 'platform-role', systemRole: 'helmsman' },
    agentVersion: '1',
    status,
    traceId: 'trace-root',
    createdAt: now,
    startedAt: now,
    lastUpdatedAt: now,
    ...(parentSessionId !== undefined ? { parentSessionId } : {}),
  } as unknown as SessionHotState;
}

const closeLinkConversations = vi.fn(() => Promise.resolve());

async function project(state: SessionHotState): Promise<void> {
  hot.state = state;
  const worker = createProjectionWorker({
    redis: {} as never,
    db: {} as never,
    closeLinkConversations,
  });
  const stats = await worker.runOnce();
  expect(stats.flushedCount).toBe(1);
}

beforeEach(() => {
  closeLinkConversations.mockClear();
});

describe('a root run’s end closes its conversations over links', () => {
  it.each(['SUCCEEDED', 'FAILED', 'CANCELLED'])(
    'a root run projected %s closes each conversation it opened',
    async (status) => {
      await project(session(status));

      expect(closeLinkConversations).toHaveBeenCalledWith(TENANT, SESSION, 'trace-root');
    },
  );

  it('a root run that rests between messages keeps its conversations', async () => {
    await project(session('PAUSED'));

    expect(closeLinkConversations).not.toHaveBeenCalled();
  });

  it('a session inside a chain is no root run, so its end closes nothing', async () => {
    await project(session('SUCCEEDED', 'f00d0000-0000-4000-8000-000000000351'));

    expect(closeLinkConversations).not.toHaveBeenCalled();
  });
});
