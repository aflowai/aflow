/**
 * A session an agent link started keeps its asker on its own row at every
 * status, so the session list badges it while it runs, after a cancel and
 * after it ends. The hot-state snapshot cannot carry it: the projection writes
 * a snapshot only while a session rests (Plan 351 §9).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionHotState } from '@aflow/redis';

const TENANT = 'a0000000-0000-4000-8000-000000000915';
const SPACE = '5e1d0000-0000-4000-8000-000000000915';
const SESSION = 'c01d0000-0000-4000-8000-000000000915';

const hot = vi.hoisted(() => ({
  state: undefined as SessionHotState | undefined,
  pending: [] as string[],
  /** What each `sessions` upsert inserts, and what it sets on a conflict. */
  inserts: [] as Array<Record<string, unknown>>,
  sets: [] as Array<Record<string, unknown>>,
  row: {
    status: null as string | null,
    currentStepExecutionId: null as string | null,
    pauseType: null as string | null,
    operationId: null as string | null,
  },
}));

vi.mock('@aflow/redis', async () => {
  const actual = await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis');
  return {
    ...actual,
    claimProjectionCandidates: () =>
      Promise.resolve([
        { tenantId: TENANT, runId: SESSION, version: 1, leaseUntilMs: Date.now() + 30_000 },
      ]),
    getSessionStateSafe: () => Promise.resolve({ ok: true, state: hot.state }),
    readDurableEventEntries: (_r: unknown, _t: string, _s: string, cursor: string) =>
      Promise.resolve(
        cursor === '0' && hot.pending.length > 0
          ? {
              entries: hot.pending.map((eventType, i) => ({
                id: `${String(i + 1)}-0`,
                event: {
                  eventId: `e${String(i)}`,
                  eventType,
                  sessionId: SESSION,
                  timestamp: Date.now(),
                },
                envelope: {},
              })),
              lastId: `${String(hot.pending.length)}-0`,
              oldestId: '1-0',
            }
          : { entries: [], lastId: cursor, oldestId: null },
      ),
    appendEntityEvent: () => Promise.resolve('1-0'),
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
  const recordUpsert = (table: unknown): unknown => {
    const step = chain([{ sessionId: SESSION }]);
    if (table !== actual.sessions) return step;
    return {
      values: (values: Record<string, unknown>) => {
        hot.inserts.push(values);
        return {
          onConflictDoUpdate: (conflict: { set: Record<string, unknown> }) => {
            hot.sets.push(conflict.set);
            return step;
          },
        };
      },
    };
  };
  const tx = {
    insert: recordUpsert,
    select: () => chain([{ cursor: null, ...hot.row }]),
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

const CALLER = {
  callingSpaceId: '11111111-1111-4111-8111-111111111111',
  callingSpaceName: 'Trading Joe',
  callingAgentName: 'Helmsman',
  halfId: '33333333-3333-4333-8333-333333333333',
  callingSessionId: '66666666-6666-4666-8666-666666666666',
};
const ASKER = { spaceId: CALLER.callingSpaceId, spaceName: 'Trading Joe', agentName: 'Helmsman' };

function session(status: string, extra: Partial<SessionHotState> = {}): SessionHotState {
  const now = Date.now();
  return {
    tenantId: TENANT,
    sessionId: SESSION,
    spaceId: SPACE,
    target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
    agentVersion: '1',
    status,
    createdAt: now,
    startedAt: now,
    lastUpdatedAt: now,
    ...(status === 'RUNNING' ? {} : { endedAt: now }),
    ...extra,
  } as unknown as SessionHotState;
}

async function project(state: SessionHotState): Promise<void> {
  hot.state = state;
  hot.pending = [];
  const worker = createProjectionWorker({ redis: {} as never, db: {} as never });
  await worker.runOnce();
}

beforeEach(() => {
  hot.inserts = [];
  hot.sets = [];
});

describe('the asker of a linked session on its row', () => {
  it.each([
    ['while it runs', 'RUNNING'],
    ['after a cancel', 'CANCELLED'],
    ['after it ends', 'SUCCEEDED'],
    ['after it fails', 'FAILED'],
  ])('is written %s', async (_when, status) => {
    await project(session(status, { linkCallerJson: JSON.stringify(CALLER) }));

    expect(hot.inserts).toHaveLength(1);
    expect(hot.inserts[0]?.['linkAskedBy']).toEqual(ASKER);
    expect(hot.sets[0]?.['linkAskedBy']).toEqual(ASKER);
  });

  it('is left unwritten for a session no link started', async () => {
    await project(session('RUNNING'));

    expect(hot.inserts).toHaveLength(1);
    expect(hot.inserts[0]).not.toHaveProperty('linkAskedBy');
    expect(hot.sets[0]).not.toHaveProperty('linkAskedBy');
  });
});
