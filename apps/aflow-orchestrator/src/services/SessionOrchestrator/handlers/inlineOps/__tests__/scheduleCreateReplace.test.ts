import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { AgentScheduleRow, Database, NewAgentScheduleRow } from '@aflow/database';
import {
  getNextCronFireTime,
  ONE_SHOT_COLLISION_WINDOW_MINUTES,
  StepResultMessageSchema,
  type IdempotencyKey,
  type SessionId,
  type StepDefinition,
  type StepExecutionId,
  type StepResultMessage,
  type TenantId,
  type TraceId,
} from '@aflow/schemas';
import { setRunAccessGrant, setSessionState, type SessionHotState } from '@aflow/redis';
import type { PayloadStore } from '@aflow/payload-store';
import type { InlineHandlerArgs } from '../types.js';
import type { FlowExecutionContext } from '../../../types.js';
import type {
  CreatedScheduleRow,
  ScheduleCreateStore,
  ScheduleIdentity,
} from '../scheduleCreateStore.js';
import type { ScheduleRecordStore } from '../scheduleRecordStore.js';

const TENANT = 'a0000000-0000-4000-8000-000000000001' as TenantId;
const SPACE = 'b0000000-0000-4000-8000-000000000002';
const CREATOR = '1eab6e64-861a-4b99-b396-74f35b111dbb';
const OTHER_CREATOR = '2fbc7f75-972b-4cab-8a07-85046c222ecc';
const DESK_AGENT = 'c0000000-0000-4000-8000-0000000000a1';
const OTHER_AGENT = 'c0000000-0000-4000-8000-0000000000a2';

type StoredSchedule = NewAgentScheduleRow & ScheduleIdentity & { id: string; status: string };

/** The agent_schedules table as a create sees it, matching identity as the SQL store does. */
const table = vi.hoisted(() => ({ rows: [] as StoredSchedule[] }));

function sameIdentity(row: StoredSchedule, identity: ScheduleIdentity): boolean {
  return (
    row.spaceId === identity.spaceId &&
    row.creatorUserId === identity.creatorUserId &&
    row.name === identity.name &&
    row.kind === identity.kind &&
    row.targetKind === identity.targetKind &&
    row.targetSystemRole === identity.targetSystemRole &&
    row.targetAgentId === identity.targetAgentId &&
    row.targetSessionId === identity.targetSessionId &&
    row.sourceKind === identity.sourceKind &&
    row.sourceSystemRole === identity.sourceSystemRole &&
    row.sourceAgentId === identity.sourceAgentId
  );
}

const memoryStore: ScheduleCreateStore = {
  lockIdentity: () => Promise.resolve(),
  lockWakes: () => Promise.resolve(),
  retirePending(identity) {
    const retired: string[] = [];
    for (const row of table.rows) {
      if (row.status === 'active' && sameIdentity(row, identity)) {
        row.status = 'deleted';
        row.nextFireAt = null;
        retired.push(row.id);
      }
    }
    return Promise.resolve(retired);
  },
  activeForTarget(identity) {
    return Promise.resolve(
      table.rows
        .filter(
          (row) =>
            row.status === 'active' &&
            row.action === 'start_run' &&
            row.spaceId === identity.spaceId &&
            row.targetKind === identity.targetKind &&
            row.targetSystemRole === identity.targetSystemRole &&
            row.targetAgentId === identity.targetAgentId,
        )
        .map((row) => ({
          id: row.id,
          name: row.name,
          kind: row.kind,
          creatorUserId: row.creatorUserId,
          targetSessionId: row.targetSessionId,
          cronExpression: row.cronExpression ?? null,
          timezone: row.timezone ?? 'UTC',
          nextFireAt: row.nextFireAt ?? null,
          expiresAt: row.expiresAt ?? null,
          selfArmed: row.selfArmed ?? false,
        })),
    );
  },
  insert(values) {
    const stored = { ...values, id: randomUUID() } as StoredSchedule;
    table.rows.push(stored);
    const created: CreatedScheduleRow = {
      id: stored.id,
      name: stored.name,
      kind: stored.kind,
      status: stored.status,
      maxFirings: stored.maxFirings ?? null,
      nextFireAt: stored.nextFireAt ?? null,
      expiresAt: stored.expiresAt ?? null,
      createdAt: new Date(),
    };
    return Promise.resolve(created);
  },
};

/** The same table as agent.schedule.update reads and writes it. */
const memoryRecordStore: ScheduleRecordStore = {
  find: (id, spaceId) =>
    Promise.resolve(
      table.rows.find((row) => row.id === id && row.spaceId === spaceId) as
        AgentScheduleRow | undefined,
    ),
  lock: (id, spaceId) => memoryRecordStore.find(id, spaceId),
  write(id, spaceId, set) {
    const row = table.rows.find((stored) => stored.id === id && stored.spaceId === spaceId);
    if (row) Object.assign(row, set);
    return Promise.resolve(row as AgentScheduleRow | undefined);
  },
  lockWakes: () => Promise.resolve(),
  otherActiveWakes(schedule) {
    return Promise.resolve(
      table.rows.filter(
        (row) =>
          row.id !== schedule.id &&
          row.status === 'active' &&
          row.action === 'start_run' &&
          row.kind === 'one_shot' &&
          row.selfArmed === true &&
          row.spaceId === schedule.spaceId &&
          row.creatorUserId === schedule.creatorUserId &&
          row.targetKind === schedule.targetKind &&
          row.targetSystemRole === schedule.targetSystemRole &&
          row.targetAgentId === schedule.targetAgentId,
      ) as AgentScheduleRow[],
    );
  },
};

vi.mock('../scheduleRecordStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scheduleRecordStore.js')>();
  return { ...actual, tenantScheduleRecordStore: () => memoryRecordStore };
});

vi.mock('@aflow/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/database')>();
  return {
    ...actual,
    getDatabase: () => ({}),
    // The on_completion cycle check reads the table through select(): it finds no reverse schedule.
    withTenantSchema: (_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        select: () => ({
          from: () => ({ where: () => ({ limit: () => Promise.resolve([]) }) }),
        }),
      }),
  };
});

vi.mock('../scheduleCreateStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scheduleCreateStore.js')>();
  return { ...actual, tenantScheduleCreateStore: () => memoryStore };
});

const { handleScheduleCrudInline } = await import('../scheduleCrud.js');
const { tenantScheduleCreateStore } = await vi.importActual<
  typeof import('../scheduleCreateStore.js')
>('../scheduleCreateStore.js');
const { tenantScheduleRecordStore } = await vi.importActual<
  typeof import('../scheduleRecordStore.js')
>('../scheduleRecordStore.js');

const helmsman = { kind: 'platform-role', systemRole: 'cybernetic-helmsman' } as const;
const desk = { kind: 'custom-agent', agentId: DESK_AGENT } as const;

function wake(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'next-wake',
    action: 'start_run',
    target: desk,
    scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    input: { input: 'wake' },
    ...overrides,
  };
}

/** A schedule of the desk agent that fires when `source` finishes. */
function afterRunOf(source: unknown, overrides: Record<string, unknown> = {}) {
  return wake({ scheduledAt: undefined, onFlowComplete: { target: source }, ...overrides });
}

let redis: Redis;
let runId: SessionId;

beforeEach(async () => {
  table.rows = [];
  redis = new RedisMock() as unknown as Redis;
  await redis.flushall();
  await runAs(CREATOR);
});

/** Later creates come from a new run granted to `userId`, a session of `self` when one is named. */
async function runAs(userId: string, self?: SessionHotState['target']): Promise<void> {
  runId = randomUUID() as SessionId;
  if (self) {
    await setSessionState(redis, {
      sessionId: runId,
      tenantId: TENANT,
      target: self,
      agentVersion: 'latest',
      status: 'RUNNING',
      createdAt: Date.now(),
      lastUpdatedAt: Date.now(),
      spaceId: SPACE,
    });
  }
  await setRunAccessGrant(redis, TENANT, runId, {
    spaceId: SPACE,
    accessLevel: 'write',
    grantedToUserId: userId,
    tenantRole: 'admin',
    spaceRole: 'admin',
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    capabilities: {
      allowedCapabilities: [],
      deniedCapabilities: [],
      allowedRiskModifiers: [],
      deniedRiskModifiers: [],
      allowPrivileged: false,
    },
    resourceScopes: [],
  });
}

async function create(
  input: Record<string, unknown>,
  operation = 'agent.schedule.create',
): Promise<StepResultMessage> {
  const before = await stepResults();
  const context: FlowExecutionContext = {
    tenantId: TENANT,
    runId,
    agentDefinition: { metadata: { custom: {} } } as never,
    traceId: 'trace-sched' as TraceId,
    spaceId: SPACE,
  };
  const args: InlineHandlerArgs = {
    redis,
    payloadStore: {
      retrieve: () => Promise.resolve(input),
      shouldStore: () => false,
    } as unknown as PayloadStore,
    context,
    stepDef: {
      stepId: 'create-schedule',
      stepType: 'agent',
      operation,
      config: {},
    } as unknown as StepDefinition,
    stepExecutionId: randomUUID() as StepExecutionId,
    idempotencyKey: randomUUID() as IdempotencyKey,
    resolvedInputRef: 'inline:e30=',
    attempt: 1,
    scheduledAtMs: Date.now(),
  };
  await handleScheduleCrudInline(args);
  const after = await stepResults();
  expect(after).toHaveLength(before.length + 1);
  return after[after.length - 1]!;
}

async function stepResults(): Promise<StepResultMessage[]> {
  const keys = (await redis.keys('aflow:shard:*:results')) as string[];
  const results: StepResultMessage[] = [];
  for (const key of keys) {
    const entries = (await redis.xrange(key, '-', '+')) as Array<[string, string[]]>;
    for (const [, fields] of entries) {
      const fieldObj: Record<string, unknown> = {};
      for (let i = 0; i < fields.length; i += 2) {
        const k = fields[i];
        const v = fields[i + 1];
        if (k === undefined || v === undefined) continue;
        try {
          fieldObj[k] = JSON.parse(v);
        } catch {
          fieldObj[k] = v;
        }
      }
      results.push(StepResultMessageSchema.parse(fieldObj));
    }
  }
  return results;
}

async function outputOf(result: StepResultMessage): Promise<Record<string, unknown>> {
  expect(result.status).toBe('SUCCEEDED');
  const ref = result.outputRef;
  expect(ref?.startsWith('inline:')).toBe(true);
  return JSON.parse(Buffer.from(ref!.slice('inline:'.length), 'base64').toString('utf8')) as Record<
    string,
    unknown
  >;
}

const pending = () => table.rows.filter((row) => row.status === 'active');

describe('agent.schedule.create — a schedule is named by its creator, target, name, kind and source', () => {
  it('a create with the target and name of a pending schedule replaces it', async () => {
    const first = await outputOf(await create(wake()));
    expect(first['replacedScheduleIds']).toBeUndefined();

    const second = await outputOf(await create(wake()));

    expect(second['replacedScheduleIds']).toEqual([first['scheduleId']]);
    expect(pending().map((row) => row.id)).toEqual([second['scheduleId']]);
    const replaced = table.rows.find((row) => row.id === first['scheduleId']);
    expect(replaced?.status).toBe('deleted');
    expect(replaced?.nextFireAt).toBeNull();
  });

  it('the same creator re-arming from a later run replaces its own pending schedule', async () => {
    const first = await outputOf(await create(wake({ target: helmsman })));
    await runAs(CREATOR);

    const rearmed = await outputOf(await create(wake({ target: helmsman })));

    expect(rearmed['replacedScheduleIds']).toEqual([first['scheduleId']]);
    expect(pending().map((row) => row.id)).toEqual([rearmed['scheduleId']]);
  });

  it('schedules of one target and name from two creators coexist', async () => {
    const mine = await outputOf(await create(wake({ name: 'daily-digest', target: helmsman })));
    await runAs(OTHER_CREATOR);

    const theirs = await outputOf(await create(wake({ name: 'daily-digest', target: helmsman })));

    expect(theirs['replacedScheduleIds']).toBeUndefined();
    expect(pending().map((row) => [row.id, row.creatorUserId])).toEqual([
      [mine['scheduleId'], CREATOR],
      [theirs['scheduleId'], OTHER_CREATOR],
    ]);
  });

  it('schedules of one target under different names coexist', async () => {
    await create(wake({ name: 'desk-shepherd', scheduledAt: undefined, cron: '*/5 * * * *' }));
    const oneOff = await outputOf(await create(wake({ name: 'one-off-wake' })));

    expect(oneOff['replacedScheduleIds']).toBeUndefined();
    expect(pending().map((row) => row.name)).toEqual(['desk-shepherd', 'one-off-wake']);
  });

  it('schedules of one name for different targets coexist', async () => {
    await create(wake());
    const other = await outputOf(
      await create(wake({ target: { kind: 'custom-agent', agentId: OTHER_AGENT } })),
    );
    const role = await outputOf(await create(wake({ target: helmsman })));

    expect(other['replacedScheduleIds']).toBeUndefined();
    expect(role['replacedScheduleIds']).toBeUndefined();
    expect(pending()).toHaveLength(3);
  });

  it('a cron schedule and an on_completion schedule of one target and name coexist', async () => {
    const cron = await outputOf(
      await create(wake({ name: 'desk-run', scheduledAt: undefined, cron: '*/5 * * * *' })),
    );
    const followUp = await outputOf(await create(afterRunOf(helmsman, { name: 'desk-run' })));

    expect(followUp['replacedScheduleIds']).toBeUndefined();
    expect(pending().map((row) => [row.id, row.kind])).toEqual([
      [cron['scheduleId'], 'cron'],
      [followUp['scheduleId'], 'on_completion'],
    ]);
  });

  it('on_completion schedules of one target and name from different sources coexist', async () => {
    const afterHelmsman = await outputOf(await create(afterRunOf(helmsman)));
    const afterOther = await outputOf(
      await create(afterRunOf({ kind: 'custom-agent', agentId: OTHER_AGENT })),
    );

    expect(afterOther['replacedScheduleIds']).toBeUndefined();
    expect(pending().map((row) => [row.id, row.sourceSystemRole, row.sourceAgentId])).toEqual([
      [afterHelmsman['scheduleId'], 'cybernetic-helmsman', null],
      [afterOther['scheduleId'], null, OTHER_AGENT],
    ]);
  });

  it('an on_completion create of the same source replaces the pending one', async () => {
    const first = await outputOf(await create(afterRunOf(helmsman)));

    const second = await outputOf(await create(afterRunOf(helmsman)));

    expect(second['replacedScheduleIds']).toEqual([first['scheduleId']]);
    expect(pending().map((row) => row.id)).toEqual([second['scheduleId']]);
  });

  it('a schedule that has fired does not block a new one of the same identity', async () => {
    const first = await outputOf(await create(wake()));
    const fired = table.rows.find((row) => row.id === first['scheduleId'])!;
    fired.status = 'expired';
    fired.firingCount = 1;

    const second = await outputOf(await create(wake()));

    expect(second['replacedScheduleIds']).toBeUndefined();
    expect(fired.status).toBe('expired');
    expect(pending().map((row) => row.id)).toEqual([second['scheduleId']]);
  });
});

describe('agent.schedule.create — a one-shot for target self near a schedule of the same agent', () => {
  const daily = '0 14 * * *';
  const nextDaily = () =>
    new Date(getNextCronFireTime(daily, 'UTC', new Date(Date.now() + 600_000))!);
  const minutesFrom = (at: Date, minutes: number) => new Date(at.getTime() + minutes * 60_000);

  async function standingDaily(target: unknown): Promise<string> {
    const created = await outputOf(
      await create(wake({ name: 'desk-daily', target, scheduledAt: undefined, cron: daily })),
    );
    await runAs(CREATOR, desk);
    return created['scheduleId'] as string;
  }

  it('is refused within the window, and the refusal names the schedule and its time', async () => {
    const dailyId = await standingDaily(desk);
    const firesAt = nextDaily();
    const requested = minutesFrom(firesAt, 2);

    const result = await create(wake({ target: 'self', scheduledAt: requested.toISOString() }));

    expect(result.status).toBe('FAILED');
    expect(result.error?.code).toBe('SCHEDULE_FIRE_TIME_COLLISION');
    expect(result.error?.message).toContain('"desk-daily"');
    expect(result.error?.message).toContain(firesAt.toISOString());
    expect(result.error?.message).toContain(
      `${String(ONE_SHOT_COLLISION_WINDOW_MINUTES)} minutes either side`,
    );
    expect(result.error?.details).toEqual({
      collidesWith: {
        scheduleId: dailyId,
        name: 'desk-daily',
        kind: 'cron',
        firesAt: firesAt.toISOString(),
      },
      requestedAt: requested.toISOString(),
      windowMinutes: ONE_SHOT_COLLISION_WINDOW_MINUTES,
    });
    expect(pending().map((row) => row.name)).toEqual(['desk-daily']);
  });

  it('is refused within the window of another pending one-shot of the same agent', async () => {
    const at = minutesFrom(new Date(), 120);
    await create(wake({ name: 'operator-wake', scheduledAt: at.toISOString() }));
    await runAs(CREATOR, desk);

    const result = await create(
      wake({ target: 'self', scheduledAt: minutesFrom(at, -4).toISOString() }),
    );

    expect(result.error?.code).toBe('SCHEDULE_FIRE_TIME_COLLISION');
    expect(result.error?.message).toContain('"operator-wake"');
    expect(result.error?.message).toContain(at.toISOString());
  });

  it('outside the window of a pending one-shot of the same agent, is refused as a second wake', async () => {
    await runAs(CREATOR, desk);
    const at = minutesFrom(new Date(), 120);
    const first = await outputOf(
      await create(wake({ target: 'self', scheduledAt: at.toISOString() })),
    );
    await runAs(CREATOR, desk);

    const result = await create(
      wake({ name: 'check-back', target: 'self', scheduledAt: minutesFrom(at, 6).toISOString() }),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error?.code).toBe('SCHEDULE_PENDING_WAKE');
    expect(pending().map((row) => row.id)).toEqual([first['scheduleId']]);
  });

  it('succeeds outside the window of a cron schedule of the same agent', async () => {
    await standingDaily(desk);

    const later = await outputOf(
      await create(
        wake({ target: 'self', scheduledAt: minutesFrom(nextDaily(), 6).toISOString() }),
      ),
    );

    expect(pending().map((row) => row.id)).toContain(later['scheduleId']);
  });

  it('succeeds within the window of a schedule of a different agent', async () => {
    await standingDaily({ kind: 'custom-agent', agentId: OTHER_AGENT });

    const same = await outputOf(
      await create(wake({ target: 'self', scheduledAt: nextDaily().toISOString() })),
    );

    expect(pending().map((row) => row.id)).toContain(same['scheduleId']);
  });

  it('re-arming its own pending one-shot under the same name replaces it, not refuses it', async () => {
    await runAs(CREATOR, desk);
    const at = minutesFrom(new Date(), 120);
    const first = await outputOf(
      await create(wake({ target: 'self', scheduledAt: at.toISOString() })),
    );
    await runAs(CREATOR, desk);

    const rearmed = await outputOf(
      await create(wake({ target: 'self', scheduledAt: minutesFrom(at, 1).toISOString() })),
    );

    expect(rearmed['replacedScheduleIds']).toEqual([first['scheduleId']]);
  });

  it('within the window of a cron schedule, is refused when the target names the calling agent', async () => {
    const dailyId = await standingDaily(desk);

    const result = await create(
      wake({ target: desk, scheduledAt: minutesFrom(nextDaily(), 1).toISOString() }),
    );

    expect(result.error?.code).toBe('SCHEDULE_FIRE_TIME_COLLISION');
    expect(pending().map((row) => row.id)).toEqual([dailyId]);
  });
});

describe('agent.schedule.create — one pending self-armed wake per agent and creator', () => {
  const minutesFrom = (at: Date, minutes: number) => new Date(at.getTime() + minutes * 60_000);
  const update = (input: Record<string, unknown>) => create(input, 'agent.schedule.update');

  /** A session of the desk agent arms its next wake, and a later session of it takes over. */
  async function pendingWake(at: Date): Promise<string> {
    await runAs(CREATOR, desk);
    const armed = await outputOf(
      await create(wake({ target: 'self', scheduledAt: at.toISOString() })),
    );
    await runAs(CREATOR, desk);
    return armed['scheduleId'] as string;
  }

  it('a second wake under another name is refused, and the refusal names the pending wake', async () => {
    const at = minutesFrom(new Date(), 60);
    const firstId = await pendingWake(at);

    const result = await create(
      wake({ name: 'follow-up', target: 'self', scheduledAt: minutesFrom(at, 180).toISOString() }),
    );

    expect(result.status).toBe('FAILED');
    expect(result.error?.code).toBe('SCHEDULE_PENDING_WAKE');
    expect(result.error?.message).toContain(`"next-wake" (${firstId})`);
    expect(result.error?.message).toContain(at.toISOString());
    expect(result.error?.details).toEqual({
      pendingWake: {
        scheduleId: firstId,
        name: 'next-wake',
        kind: 'one_shot',
        firesAt: at.toISOString(),
      },
    });
    expect(pending().map((row) => row.id)).toEqual([firstId]);
  });

  it('a wake under the same name replaces the pending one, however far it moves', async () => {
    const at = minutesFrom(new Date(), 60);
    const firstId = await pendingWake(at);

    const rearmed = await outputOf(
      await create(wake({ target: 'self', scheduledAt: minutesFrom(at, 180).toISOString() })),
    );

    expect(rearmed['replacedScheduleIds']).toEqual([firstId]);
    expect(pending().map((row) => row.id)).toEqual([rearmed['scheduleId']]);
  });

  it('a wake whose explicit target names the calling agent is refused like target self', async () => {
    const at = minutesFrom(new Date(), 60);
    const firstId = await pendingWake(at);

    const result = await create(
      wake({ name: 'check-back', target: desk, scheduledAt: minutesFrom(at, 180).toISOString() }),
    );

    expect(result.error?.code).toBe('SCHEDULE_PENDING_WAKE');
    expect(pending().map((row) => row.id)).toEqual([firstId]);
  });

  it('a paused wake that would resume beside a pending one is refused, and stays paused', async () => {
    const at = minutesFrom(new Date(), 60);
    const pausedId = await pendingWake(at);
    await outputOf(await update({ scheduleId: pausedId, status: 'paused' }));
    const armed = await outputOf(
      await create(
        wake({ name: 'check-back', target: 'self', scheduledAt: minutesFrom(at, 1).toISOString() }),
      ),
    );

    const result = await update({ scheduleId: pausedId, status: 'active' });

    expect(result.status).toBe('FAILED');
    expect(result.error?.code).toBe('SCHEDULE_PENDING_WAKE');
    expect(result.error?.message).toContain(`"check-back" (${String(armed['scheduleId'])})`);
    expect(table.rows.find((row) => row.id === pausedId)?.status).toBe('paused');
    expect(pending().map((row) => row.id)).toEqual([armed['scheduleId']]);
  });

  it('a paused wake resumes when no other wake of the agent is pending', async () => {
    const pausedId = await pendingWake(minutesFrom(new Date(), 60));
    await outputOf(await update({ scheduleId: pausedId, status: 'paused' }));

    await outputOf(await update({ scheduleId: pausedId, status: 'active' }));

    expect(pending().map((row) => row.id)).toEqual([pausedId]);
  });

  it('a one-shot for a different agent is accepted beside the pending wake', async () => {
    const at = minutesFrom(new Date(), 60);
    const firstId = await pendingWake(at);

    const other = await outputOf(
      await create(
        wake({
          name: 'other-desk',
          target: { kind: 'custom-agent', agentId: OTHER_AGENT },
          scheduledAt: minutesFrom(at, 1).toISOString(),
        }),
      ),
    );

    expect(pending().map((row) => row.id)).toEqual([firstId, other['scheduleId']]);
  });

  it('a pending wake of another creator does not hold this creator back', async () => {
    const at = minutesFrom(new Date(), 60);
    await runAs(OTHER_CREATOR, desk);
    await create(wake({ target: 'self', scheduledAt: at.toISOString() }));
    await runAs(CREATOR, desk);

    const mine = await outputOf(
      await create(wake({ target: 'self', scheduledAt: minutesFrom(at, 60).toISOString() })),
    );

    expect(pending()).toHaveLength(2);
    expect(pending().map((row) => row.id)).toContain(mine['scheduleId']);
  });

  /** The operator asks, from a session of no agent, for a one-shot of the desk agent. */
  async function operatorOneShot(at: Date): Promise<string> {
    await runAs(CREATOR);
    const asked = await outputOf(
      await create(wake({ name: 'operator-review', target: desk, scheduledAt: at.toISOString() })),
    );
    return asked['scheduleId'] as string;
  }

  it('records which one-shots the agent armed for itself', async () => {
    const at = minutesFrom(new Date(), 60);
    const operatorId = await operatorOneShot(at);
    const wakeId = await pendingWake(minutesFrom(at, 60));

    const selfArmed = (id: string) => table.rows.find((row) => row.id === id)?.selfArmed;
    expect(selfArmed(operatorId)).toBe(false);
    expect(selfArmed(wakeId)).toBe(true);
  });

  it('a one-shot the operator asked for does not block the agent arming its own wake', async () => {
    const at = minutesFrom(new Date(), 60);
    const operatorId = await operatorOneShot(at);
    await runAs(CREATOR, desk);

    const armed = await outputOf(
      await create(wake({ target: 'self', scheduledAt: minutesFrom(at, 60).toISOString() })),
    );

    expect(armed['replacedScheduleIds']).toBeUndefined();
    expect(pending().map((row) => row.id)).toEqual([operatorId, armed['scheduleId']]);
  });

  it('a refusal names the pending wake of the agent, never the one-shot the operator asked for', async () => {
    const at = minutesFrom(new Date(), 60);
    const operatorId = await operatorOneShot(at);
    const wakeId = await pendingWake(minutesFrom(at, 60));

    const result = await create(
      wake({ name: 'follow-up', target: 'self', scheduledAt: minutesFrom(at, 180).toISOString() }),
    );

    expect(result.error?.code).toBe('SCHEDULE_PENDING_WAKE');
    expect(result.error?.message).toContain(`"next-wake" (${wakeId})`);
    expect(result.error?.message).not.toContain('operator-review');
    expect(result.error?.message).not.toContain(operatorId);
    expect(result.error?.details).toMatchObject({ pendingWake: { scheduleId: wakeId } });
  });

  it('the operator resumes a paused one-shot beside a pending wake of the agent', async () => {
    const at = minutesFrom(new Date(), 60);
    const operatorId = await operatorOneShot(at);
    await outputOf(await update({ scheduleId: operatorId, status: 'paused' }));
    const wakeId = await pendingWake(minutesFrom(at, 60));
    await runAs(CREATOR);

    await outputOf(await update({ scheduleId: operatorId, status: 'active' }));

    expect(pending().map((row) => row.id)).toEqual([operatorId, wakeId]);
  });
});

describe('tenantScheduleCreateStore — the identity the SQL matches', () => {
  function recordingTx() {
    const recorded = { executed: [] as SQL[], where: [] as SQL[], set: [] as unknown[] };
    const tx = {
      execute: (statement: SQL) => {
        recorded.executed.push(statement);
        return Promise.resolve([]);
      },
      update: () => ({
        set: (values: unknown) => {
          recorded.set.push(values);
          return {
            where: (condition: SQL) => {
              recorded.where.push(condition);
              return { returning: () => Promise.resolve([{ id: 'old' }]) };
            },
          };
        },
      }),
    };
    return { tx: tx as unknown as Database, recorded };
  }

  const render = (statement: SQL) => new PgDialect().sqlToQuery(statement);

  const identity: ScheduleIdentity = {
    spaceId: SPACE,
    creatorUserId: CREATOR,
    name: 'next-wake',
    kind: 'on_completion',
    targetKind: 'custom-agent',
    targetSystemRole: null,
    targetAgentId: DESK_AGENT,
    targetSessionId: null,
    sourceKind: 'platform-role',
    sourceSystemRole: 'cybernetic-helmsman',
    sourceAgentId: null,
  };

  it('retires only active rows of the same space, creator, name, kind, target and source', async () => {
    const { tx, recorded } = recordingTx();

    const retired = await tenantScheduleCreateStore(tx).retirePending(identity);

    expect(retired).toEqual(['old']);
    expect(recorded.set[0]).toMatchObject({ status: 'deleted', nextFireAt: null });
    const query = render(recorded.where[0]!);
    expect(query.sql).toContain('"space_id" = $');
    expect(query.sql).toContain('"creator_user_id" = $');
    expect(query.sql).toContain('"name" = $');
    expect(query.sql).toContain('"kind" = $');
    expect(query.sql).toContain('"status" = $');
    expect(query.sql).toContain('"target_kind" = $');
    expect(query.sql).toContain('"target_system_role" is null');
    expect(query.sql).toContain('"target_agent_id" = $');
    expect(query.sql).toContain('"target_session_id" is null');
    expect(query.sql).toContain('"source_kind" = $');
    expect(query.sql).toContain('"source_system_role" = $');
    expect(query.sql).toContain('"source_agent_id" is null');
    expect(query.params).toEqual([
      SPACE,
      CREATOR,
      'next-wake',
      'on_completion',
      'active',
      'custom-agent',
      DESK_AGENT,
      'platform-role',
      'cybernetic-helmsman',
    ]);
  });

  it('reads the active start_run schedules of the same space and target, whatever their creator or name', async () => {
    const where: SQL[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: (condition: SQL) => {
            where.push(condition);
            return Promise.resolve([]);
          },
        }),
      }),
    } as unknown as Database;

    await tenantScheduleCreateStore(tx).activeForTarget(identity);

    const query = render(where[0]!);
    expect(query.sql).not.toContain('"creator_user_id"');
    expect(query.sql).not.toContain('"name"');
    expect(query.sql).toContain('"target_system_role" is null');
    expect(query.params).toEqual([SPACE, 'active', 'start_run', 'custom-agent', DESK_AGENT]);
  });

  // scheduleCreateReplace.pg.test.ts runs two creates at once against Postgres.
  it('takes a transaction lock named by the identity', async () => {
    const { tx, recorded } = recordingTx();

    await tenantScheduleCreateStore(tx).lockIdentity(identity);

    const query = render(recorded.executed[0]!);
    expect(query.sql).toContain('pg_advisory_xact_lock');
    expect(String(query.params[0])).toContain('next-wake');
    expect(String(query.params[0])).toContain(DESK_AGENT);
    expect(String(query.params[0])).toContain(CREATOR);
  });

  it('names a different lock for another creator of the same target and name', async () => {
    const mine = recordingTx();
    const theirs = recordingTx();

    await tenantScheduleCreateStore(mine.tx).lockIdentity(identity);
    await tenantScheduleCreateStore(theirs.tx).lockIdentity({
      ...identity,
      creatorUserId: OTHER_CREATOR,
    });

    expect(render(theirs.recorded.executed[0]!).params[0]).not.toEqual(
      render(mine.recorded.executed[0]!).params[0],
    );
  });

  it('names a different lock for another kind or source of the same target and name', async () => {
    const lockKey = async (of: ScheduleIdentity) => {
      const { tx, recorded } = recordingTx();
      await tenantScheduleCreateStore(tx).lockIdentity(of);
      return render(recorded.executed[0]!).params[0];
    };

    const mine = await lockKey(identity);
    const cron = await lockKey({
      ...identity,
      kind: 'cron',
      sourceKind: null,
      sourceSystemRole: null,
    });
    const otherSource = await lockKey({
      ...identity,
      sourceKind: 'custom-agent',
      sourceSystemRole: null,
      sourceAgentId: OTHER_AGENT,
    });

    expect(new Set([mine, cron, otherSource]).size).toBe(3);
    expect(await lockKey({ ...identity })).toEqual(mine);
  });

  it('names one wake lock for every name of one creator and target, and another for another creator', async () => {
    const wakeLockKey = async (of: ScheduleIdentity) => {
      const { tx, recorded } = recordingTx();
      await tenantScheduleCreateStore(tx).lockWakes(of);
      return render(recorded.executed[0]!).params[0];
    };

    const mine = await wakeLockKey(identity);

    expect(await wakeLockKey({ ...identity, name: 'follow-up', kind: 'one_shot' })).toEqual(mine);
    expect(await wakeLockKey({ ...identity, creatorUserId: OTHER_CREATOR })).not.toEqual(mine);
    expect(await wakeLockKey({ ...identity, targetAgentId: OTHER_AGENT })).not.toEqual(mine);
  });
});

describe('tenantScheduleRecordStore — the wakes a resume reads', () => {
  const render = (statement: SQL) => new PgDialect().sqlToQuery(statement);
  const paused = {
    id: 'paused-wake',
    spaceId: SPACE,
    creatorUserId: CREATOR,
    targetKind: 'custom-agent',
    targetSystemRole: null,
    targetAgentId: DESK_AGENT,
  } as AgentScheduleRow;

  it('reads the other active self-armed one-shots of the same space, creator and target', async () => {
    const where: SQL[] = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: (condition: SQL) => {
            where.push(condition);
            return Promise.resolve([]);
          },
        }),
      }),
    } as unknown as Database;

    await tenantScheduleRecordStore(tx).otherActiveWakes(paused);

    const query = render(where[0]!);
    expect(query.sql).toContain('"id" <> $');
    expect(query.sql).toContain('"self_armed" = $');
    expect(query.sql).not.toContain('"name"');
    expect(query.sql).toContain('"target_system_role" is null');
    expect(query.params).toEqual([
      SPACE,
      'paused-wake',
      'active',
      'start_run',
      'one_shot',
      true,
      CREATOR,
      'custom-agent',
      DESK_AGENT,
    ]);
  });

  it('takes the wake lock a create of the same creator and target takes', async () => {
    const executed: SQL[] = [];
    const tx = {
      execute: (statement: SQL) => {
        executed.push(statement);
        return Promise.resolve([]);
      },
    } as unknown as Database;

    await tenantScheduleRecordStore(tx).lockWakes(paused);
    await tenantScheduleCreateStore(tx).lockWakes({
      spaceId: SPACE,
      creatorUserId: CREATOR,
      name: 'next-wake',
      kind: 'one_shot',
      targetKind: 'custom-agent',
      targetSystemRole: null,
      targetAgentId: DESK_AGENT,
      targetSessionId: null,
      sourceKind: null,
      sourceSystemRole: null,
      sourceAgentId: null,
    });

    expect(render(executed[0]!).params[0]).toEqual(render(executed[1]!).params[0]);
  });
});
