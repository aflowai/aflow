/**
 * A recurring schedule runs until its expiresAt or until its owner cancels
 * it. One with no maxFirings never expires by firing count, and one that a
 * ceiling or an expiresAt will end tells the conversation that armed it
 * before it ends, once per end.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import type postgres from 'postgres';
import type { ScheduleEndingNotice } from '../scheduleEnding.js';

let sweepWanted = true;
vi.mock('../pullRequestEvents/sweep.js', () => ({
  shepherdSweepWanted: () => Promise.resolve(sweepWanted),
}));

const { ScheduleEvaluator } = await import('../ScheduleEvaluator.js');

const TENANT = 'a0000000-0000-4000-8000-0000000e4d50';
const SPACE = 'b0000000-0000-4000-8000-0000000e4d50';
const SCHEDULE = 'c0000000-0000-4000-8000-0000000e4d50';
const OWNER_SESSION = 'd0000000-0000-4000-8000-0000000e4d50';
const SOURCE_RUN = 'e0000000-0000-4000-8000-0000000e4d50';
const SOURCE_AGENT = 'f0000000-0000-4000-8000-0000000e4d50';

interface Table {
  firingCount: number;
  maxFirings: number | null;
  endNoticeKey: string | null;
}

let table: Table;
let advances: Array<{ query: string; params: unknown[] }>;
let skips: number;
let notices: ScheduleEndingNotice[];
let completionRows: Array<Record<string, unknown>>;

function sqlClient(): postgres.Sql {
  const unsafe = (query: string, params: unknown[] = []) => {
    if (query.includes('SET next_fire_at') && query.includes('RETURNING id')) {
      skips += 1;
      return Promise.resolve([{ id: SCHEDULE }]);
    }
    if (query.includes('completion_schedules_fired_at') && query.includes('RETURNING')) {
      return Promise.resolve([{ session_id: SOURCE_RUN }]);
    }
    if (query.includes("kind = 'on_completion'")) {
      return Promise.resolve(completionRows);
    }
    if (query.includes('RETURNING firing_count')) {
      advances.push({ query, params });
      table.firingCount += 1;
      return Promise.resolve([{ firing_count: table.firingCount }]);
    }
    if (query.includes('SET end_notice_key') && query.includes('RETURNING id')) {
      const [key] = params as [string];
      if (table.endNoticeKey === key) return Promise.resolve([]);
      table.endNoticeKey = key;
      return Promise.resolve([{ id: SCHEDULE }]);
    }
    if (query.includes('SET end_notice_key')) {
      const [previous, , claimed] = params as [string | null, string, string];
      if (table.endNoticeKey === claimed) table.endNoticeKey = previous;
      return Promise.resolve([]);
    }
    return Promise.resolve([]);
  };
  return {
    unsafe,
    begin: (fn: (tx: { unsafe: typeof unsafe }) => Promise<unknown>) => fn({ unsafe }),
  } as unknown as postgres.Sql;
}

function cronRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SCHEDULE,
    tenant_schema: 't_a00000000000400080000000000e4d50',
    tenant_id: TENANT,
    space_id: SPACE,
    name: 'Intraday desk',
    action: 'start_run',
    target_kind: 'platform-role',
    target_system_role: 'cybernetic-helmsman',
    target_agent_id: null,
    agent_version: null,
    target_session_id: null,
    target_step_execution_id: null,
    kind: 'cron',
    cron_expression: '10 15-20 * * 1-5',
    timezone: 'UTC',
    scheduled_at: null,
    next_fire_at_text: '2026-12-04 20:10:00+00',
    source_kind: null,
    source_system_role: null,
    source_agent_id: null,
    source_status: null,
    input_template: { input: 'Run the intraday slot.' },
    status: 'active',
    max_firings: table.maxFirings,
    firing_count: table.firingCount,
    last_session_id: null,
    expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    creator_user_id: '1eab6e64-861a-4b99-b396-74f35b111dbb',
    creator_tenant_role: 'admin',
    creator_space_role: 'editor',
    created_by_session_id: OWNER_SESSION,
    end_notice_key: table.endNoticeKey,
    ...overrides,
  };
}

interface EvaluatorSeams {
  recordOccurrence(row: unknown): Promise<boolean>;
}

function evaluator(): EvaluatorSeams {
  return new ScheduleEvaluator({
    redis: new RedisMock() as unknown as RedisType,
    sqlClient: sqlClient(),
    db: {} as never,
    mode: 'observe',
    notifyEnding: (notice) => {
      notices.push(notice);
      return Promise.resolve('delivered');
    },
  }) as unknown as EvaluatorSeams;
}

beforeEach(() => {
  table = { firingCount: 0, maxFirings: null, endNoticeKey: null };
  advances = [];
  skips = 0;
  notices = [];
  completionRows = [];
  sweepWanted = true;
});

describe('a schedule with no maxFirings', () => {
  it('does not expire by firing count, however many times it fires', async () => {
    table.firingCount = 49;
    const evaluate = evaluator();
    for (let firing = 0; firing < 60; firing++) {
      expect(await evaluate.recordOccurrence(cronRow())).toBe(true);
    }
    expect(table.firingCount).toBe(109);
    for (const { params } of advances) {
      const [nextFireAt, status] = params as [string | null, string];
      expect(status).toBe('active');
      expect(nextFireAt).not.toBeNull();
    }
    expect(notices).toEqual([]);
  });
});

describe('an end its owner did not choose is told to the owner conversation before it comes', () => {
  it('a firing ceiling within the window is told once, while firings remain', async () => {
    table.maxFirings = 50;
    table.firingCount = 40;
    const evaluate = evaluator();
    for (let firing = 0; firing < 9; firing++) {
      await evaluate.recordOccurrence(cronRow());
    }
    expect(table.firingCount).toBe(49);
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice).toMatchObject({
      sessionId: OWNER_SESSION,
      scheduleId: SCHEDULE,
      maxFirings: 50,
      ending: { reason: 'firing_cap', firingsLeft: 2, key: 'firing_cap:50' },
    });
  });

  it('an expiresAt within the window is told before it passes', async () => {
    table.firingCount = 7;
    const evaluate = evaluator();
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await evaluate.recordOccurrence(
      cronRow({ cron_expression: '0 * * * *', expires_at: expiresAt }),
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.ending.reason).toBe('expires_at');
    expect(notices[0]?.ending.firingsLeft).toBeLessThanOrEqual(2);
    expect(notices[0]?.expiresAt).toBe(expiresAt.toISOString());
  });

  it('an expiresAt reached through skipped occurrences is told once, and spends no firing', async () => {
    sweepWanted = false;
    table.firingCount = 7;
    const evaluate = evaluator();
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
    for (let occurrence = 0; occurrence < 3; occurrence++) {
      expect(
        await evaluate.recordOccurrence(
          cronRow({ cron_expression: '0 * * * *', expires_at: expiresAt }),
        ),
      ).toBe(false);
    }
    expect(skips).toBe(3);
    expect(advances).toEqual([]);
    expect(table.firingCount).toBe(7);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      sessionId: OWNER_SESSION,
      expiresAt: expiresAt.toISOString(),
      ending: { reason: 'expires_at', key: `expires_at:${expiresAt.toISOString()}` },
    });
  });

  it('a skipped occurrence far from any end tells nothing', async () => {
    sweepWanted = false;
    await evaluator().recordOccurrence(cronRow());
    expect(skips).toBe(1);
    expect(notices).toEqual([]);
    expect(table.endNoticeKey).toBeNull();
  });

  it('a ceiling inside the renewal window is not told while renewal can still take it', async () => {
    table.maxFirings = 50;
    table.firingCount = 44;
    const evaluate = evaluator();
    for (let firing = 0; firing < 3; firing++) {
      await evaluate.recordOccurrence(cronRow());
    }
    expect(table.firingCount).toBe(47);
    expect(notices).toEqual([]);
    expect(table.endNoticeKey).toBeNull();
  });

  it('a notice the conversation could not be woken for gives the claim back', async () => {
    table.maxFirings = 50;
    table.firingCount = 47;
    const unwoken = new ScheduleEvaluator({
      redis: new RedisMock() as unknown as RedisType,
      sqlClient: sqlClient(),
      db: {} as never,
      mode: 'observe',
      notifyEnding: () => Promise.resolve('retry'),
    }) as unknown as EvaluatorSeams;
    expect(await unwoken.recordOccurrence(cronRow())).toBe(true);
    expect(table.endNoticeKey).toBeNull();
    await evaluator().recordOccurrence(cronRow());
    expect(notices).toHaveLength(1);
    expect(table.endNoticeKey).toBe('firing_cap:50');
  });

  it('a schedule no conversation armed has no one to tell', async () => {
    table.maxFirings = 50;
    table.firingCount = 47;
    await evaluator().recordOccurrence(cronRow({ created_by_session_id: null }));
    expect(notices).toEqual([]);
    expect(table.endNoticeKey).toBeNull();
  });

  it('a failed delivery gives the claim back, so the next firing tells it', async () => {
    table.maxFirings = 50;
    table.firingCount = 47;
    let attempts = 0;
    const failing = new ScheduleEvaluator({
      redis: new RedisMock() as unknown as RedisType,
      sqlClient: sqlClient(),
      db: {} as never,
      mode: 'observe',
      notifyEnding: () => {
        attempts += 1;
        return Promise.reject(new Error('redis down'));
      },
    }) as unknown as EvaluatorSeams;
    expect(await failing.recordOccurrence(cronRow())).toBe(true);
    expect(attempts).toBe(1);
    expect(table.endNoticeKey).toBeNull();
    await evaluator().recordOccurrence(cronRow());
    expect(notices).toHaveLength(1);
  });
});

describe('an onFlowComplete schedule near its expiresAt', () => {
  function completionRow(expiresAt: Date | null) {
    return cronRow({
      kind: 'on_completion',
      cron_expression: null,
      next_fire_at_text: null,
      expires_at: expiresAt,
      source_kind: 'custom-agent',
      source_agent_id: SOURCE_AGENT,
      source_status: 'any_terminal',
    });
  }

  async function fireOnce(): Promise<void> {
    const recorder = new ScheduleEvaluator({
      redis: new RedisMock() as unknown as RedisType,
      sqlClient: sqlClient(),
      db: {} as never,
      mode: 'enabled',
      notifyEnding: (notice) => {
        notices.push(notice);
        return Promise.resolve('delivered');
      },
    });
    expect(
      await recorder.recordForTerminalRun({
        tenantId: TENANT,
        runId: SOURCE_RUN,
        spaceId: SPACE,
        target: { kind: 'custom-agent', agentId: SOURCE_AGENT } as never,
        status: 'COMPLETED',
      }),
    ).toBe(1);
    await recorder.stop();
  }

  it('tells the conversation that armed it before the expiresAt ends it', async () => {
    table.maxFirings = 50;
    const expiresAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    completionRows = [completionRow(expiresAt)];
    await fireOnce();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      kind: 'on_completion',
      sessionId: OWNER_SESSION,
      expiresAt: expiresAt.toISOString(),
      ending: { reason: 'expires_at', firingsLeft: null },
    });
    expect(table.endNoticeKey).toBe(`expires_at:${expiresAt.toISOString()}`);
  });

  it('tells nothing where it has no expiresAt', async () => {
    table.maxFirings = 50;
    completionRows = [completionRow(null)];
    await fireOnce();
    expect(notices).toEqual([]);
    expect(table.endNoticeKey).toBeNull();
  });
});

describe('an onFlowComplete schedule near its ceiling', () => {
  it('records the firing without waiting for the end notice, and stop awaits the delivery', async () => {
    table.maxFirings = 50;
    table.firingCount = 47;
    completionRows = [
      cronRow({
        kind: 'on_completion',
        cron_expression: null,
        next_fire_at_text: null,
        expires_at: null,
        source_kind: 'custom-agent',
        source_agent_id: SOURCE_AGENT,
        source_status: 'any_terminal',
      }),
    ];
    let release: (delivery: 'delivered') => void = () => undefined;
    const delivered: ScheduleEndingNotice[] = [];
    const recorder = new ScheduleEvaluator({
      redis: new RedisMock() as unknown as RedisType,
      sqlClient: sqlClient(),
      db: {} as never,
      mode: 'enabled',
      notifyEnding: (notice) =>
        new Promise((resolve) => {
          release = (delivery) => {
            delivered.push(notice);
            resolve(delivery);
          };
        }),
    });
    const recorded = await recorder.recordForTerminalRun({
      tenantId: TENANT,
      runId: SOURCE_RUN,
      spaceId: SPACE,
      target: { kind: 'custom-agent', agentId: SOURCE_AGENT } as never,
      status: 'COMPLETED',
    });
    expect(recorded).toBe(1);
    expect(table.firingCount).toBe(48);
    expect(delivered).toEqual([]);

    const stopped = recorder.stop();
    await vi.waitFor(() => expect(table.endNoticeKey).toBe('firing_cap:50'));
    release('delivered');
    await stopped;
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({
      kind: 'on_completion',
      ending: { reason: 'firing_cap', firingsLeft: 2 },
    });
    expect(table.endNoticeKey).toBe('firing_cap:50');
  });
});
