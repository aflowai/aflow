/**
 * Two creates of one schedule identity, at once, leave one pending schedule.
 *
 * A fake cannot show this. The race is two transactions that each find no
 * pending row and each insert one, and only Postgres decides what a blocked
 * transaction sees once the lock it waits on is released. The table is a copy
 * of the live tenant's `agent_schedules` in a schema of its own, so no
 * evaluator fires these rows and the tenant's own schedules stay out of it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  agentSchedules,
  createDatabase,
  createTenantContext,
  tenantIdToSchemaName,
  withTenantSchema,
  type Database,
  type NewAgentScheduleRow,
} from '@aflow/database';
import type { TenantId } from '@aflow/schemas';
import {
  createScheduleReplacing,
  tenantScheduleCreateStore,
  type ScheduleCreateStore,
  type ScheduleIdentity,
} from '../scheduleCreateStore.js';

const DATABASE_URL = process.env['DATABASE_URL'];
const SOURCE_SCHEMA = tenantIdToSchemaName('a0000000-0000-0000-0000-000000000001' as TenantId);
const TENANT = createTenantContext(randomUUID() as TenantId);
const SPACE = randomUUID();
const CREATOR = randomUUID();
const WAIT_FOR_BLOCKED_MS = 10_000;

let handle: ReturnType<typeof createDatabase> | undefined;

async function substrateReady(): Promise<boolean> {
  if (!DATABASE_URL) return false;
  handle = createDatabase({ connectionString: DATABASE_URL });
  try {
    const rows = await handle.sql<Array<{ ok: boolean }>>`
      SELECT to_regclass(${`${SOURCE_SCHEMA}.agent_schedules`}) IS NOT NULL AS ok`;
    if (rows[0]?.ok !== true) return false;
    await handle.sql.unsafe(`CREATE SCHEMA "${TENANT.schemaName}"`);
    await handle.sql.unsafe(
      `CREATE TABLE "${TENANT.schemaName}".agent_schedules
         (LIKE "${SOURCE_SCHEMA}".agent_schedules INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`,
    );
    return true;
  } catch {
    return false;
  }
}

const READY = await substrateReady();

afterAll(async () => {
  if (!handle) return;
  if (READY) await handle.sql.unsafe(`DROP SCHEMA IF EXISTS "${TENANT.schemaName}" CASCADE`);
  await handle.close();
});

function wake(): NewAgentScheduleRow & ScheduleIdentity {
  return {
    spaceId: SPACE,
    creatorUserId: CREATOR,
    name: 'next-wake',
    action: 'start_run',
    kind: 'one_shot',
    targetKind: 'platform-role',
    targetSystemRole: 'cybernetic-helmsman',
    targetAgentId: null,
    targetSessionId: null,
    sourceKind: null,
    sourceSystemRole: null,
    sourceAgentId: null,
    scheduledAt: new Date(Date.now() + 3_600_000),
    nextFireAt: new Date(Date.now() + 3_600_000),
    inputTemplate: { input: 'wake' },
  };
}

describe.skipIf(!READY)('agent.schedule.create — two creates of one identity at once', () => {
  const db = (): Database => handle!.db;

  /**
   * One create in its own tenant transaction. `afterInsert` runs after its
   * insert and before its commit, which is where a second create must not
   * slip in unseen.
   */
  function create(
    options: { afterInsert?: (pid: number) => Promise<void>; lock?: boolean } = {},
  ): Promise<{ row: { id: string } | undefined; replacedScheduleIds: string[] }> {
    return withTenantSchema(db(), TENANT, async (tx) => {
      const store = tenantScheduleCreateStore(tx);
      const staged: ScheduleCreateStore = {
        lockIdentity: options.lock === false ? () => Promise.resolve() : store.lockIdentity,
        retirePending: store.retirePending,
        async insert(row) {
          const inserted = await store.insert(row);
          if (options.afterInsert) {
            const [backend] = await tx.execute<{ pid: number }>(
              sql`SELECT pg_backend_pid() AS pid`,
            );
            await options.afterInsert(backend!.pid);
          }
          return inserted;
        },
      };
      return createScheduleReplacing(staged, wake());
    });
  }

  /** Resolves once a backend waits on an advisory lock that `pid` holds. */
  async function blockedBehind(pid: number): Promise<void> {
    const deadline = Date.now() + WAIT_FOR_BLOCKED_MS;
    while (Date.now() < deadline) {
      const rows = await handle!.sql<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE ${pid} = ANY(pg_blocking_pids(pid)) AND wait_event = 'advisory'`;
      if ((rows[0]?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the second create never waited on the first one’s lock');
  }

  async function pendingIds(): Promise<string[]> {
    return withTenantSchema(db(), TENANT, async (tx) => {
      const rows = await tx
        .select({ id: agentSchedules.id })
        .from(agentSchedules)
        .where(and(eq(agentSchedules.spaceId, SPACE), eq(agentSchedules.status, 'active')));
      return rows.map((row) => row.id);
    });
  }

  async function clear(): Promise<void> {
    await handle!.sql.unsafe(`DELETE FROM "${TENANT.schemaName}".agent_schedules`);
  }

  it('the second waits for the first to commit, then replaces it, so one pending row remains', async () => {
    await clear();
    let second: ReturnType<typeof create> | undefined;
    const first = await create({
      afterInsert: async (pid) => {
        second = create();
        await blockedBehind(pid);
      },
    });
    const replacing = await second!;

    expect(replacing.replacedScheduleIds).toEqual([first.row!.id]);
    expect(await pendingIds()).toEqual([replacing.row!.id]);
  });

  it('without the lock the same interleaving leaves two pending rows', async () => {
    await clear();
    let second: Awaited<ReturnType<typeof create>> | undefined;
    const first = await create({
      lock: false,
      afterInsert: async () => {
        second = await create({ lock: false });
      },
    });

    expect(second!.replacedScheduleIds).toEqual([]);
    expect((await pendingIds()).sort()).toEqual([first.row!.id, second!.row!.id].sort());
  });
});
