/**
 * agent.schedule.update writes what it is sent or fails. A key it does not
 * take is refused with the field to use, a call that changes no stored field
 * fails, and agent.schedule.get names each field as the update takes it, so a
 * read sent back with one field edited writes that field.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import type { AgentScheduleRow } from '@aflow/database';
import {
  FlowScheduleGetOutputSchema,
  FlowScheduleUpdateInputSchema,
  FlowScheduleUpdateOutputSchema,
  StepResultMessageSchema,
  validateStepInput,
  type IdempotencyKey,
  type SessionId,
  type StepDefinition,
  type StepExecutionId,
  type StepResultMessage,
  type TenantId,
  type TraceId,
} from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';
import type { InlineHandlerArgs } from '../types.js';
import type { FlowExecutionContext } from '../../../types.js';
import type { ScheduleRecordStore } from '../scheduleRecordStore.js';

const TENANT = 'a0000000-0000-4000-8000-000000000001' as TenantId;
const SPACE = 'b0000000-0000-4000-8000-000000000002';
const SCHEDULE_ID = '5247eee7-0000-4000-8000-000000000001';
const ONE_SHOT_ID = '5247eee7-0000-4000-8000-000000000002';
const STORED_TEXT = 'Run the morning desk cycle. Size longs at 2% of equity.';
const CORRECTED_TEXT = 'Run the morning desk cycle. Size longs at 1% of equity.';
const STAMPED = new Date('2026-11-30T09:00:00Z');

function storedSchedule(overrides: Partial<AgentScheduleRow> = {}): AgentScheduleRow {
  return {
    id: SCHEDULE_ID,
    spaceId: SPACE,
    name: 'Morning desk',
    description: null,
    action: 'start_run',
    targetKind: 'platform-role',
    targetSystemRole: 'cybernetic-helmsman',
    targetAgentId: null,
    agentVersion: null,
    targetSessionId: null,
    targetStepExecutionId: null,
    kind: 'cron',
    cronExpression: '35 9 * * 1-5',
    timezone: 'America/New_York',
    scheduledAt: null,
    sourceKind: null,
    sourceSystemRole: null,
    sourceAgentId: null,
    sourceStatus: null,
    inputTemplate: { input: STORED_TEXT },
    status: 'active',
    maxFirings: 50,
    firingCount: 3,
    lastFiredAt: null,
    lastSessionId: null,
    nextFireAt: new Date('2026-12-01T14:35:00Z'),
    expiresAt: new Date('2026-12-30T00:00:00Z'),
    lastError: null,
    endNoticeKey: null,
    createdBy: null,
    createdBySessionId: null,
    metadata: {},
    renewsScheduleId: null,
    originalScheduleId: null,
    creatorUserId: null,
    creatorTenantRole: null,
    creatorSpaceRole: null,
    createdAt: STAMPED,
    updatedAt: STAMPED,
    ...overrides,
  };
}

/** The agent_schedules table as get, update and delete see it. */
function memoryTable(rows: AgentScheduleRow[]) {
  const table = new Map(rows.map((row) => [row.id, { ...row }]));
  const writes: Array<Partial<AgentScheduleRow>> = [];
  const read = (scheduleId: string, spaceId: string) => {
    const row = table.get(scheduleId);
    return Promise.resolve(row?.spaceId === spaceId ? { ...row } : undefined);
  };
  const store: ScheduleRecordStore = {
    find: read,
    lock: read,
    write(scheduleId, spaceId, set) {
      const row = table.get(scheduleId);
      if (row?.spaceId !== spaceId) return Promise.resolve(undefined);
      writes.push(set as Partial<AgentScheduleRow>);
      const next = { ...row, ...set } as AgentScheduleRow;
      table.set(scheduleId, next);
      return Promise.resolve({ ...next });
    },
  };
  return { table, store, writes };
}

const harness = vi.hoisted(() => ({
  store: undefined as ScheduleRecordStore | undefined,
}));

vi.mock('@aflow/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/database')>();
  return {
    ...actual,
    getDatabase: () => ({}),
    withTenantSchema: (_db: unknown, _ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn({}),
  };
});

vi.mock('../scheduleRecordStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../scheduleRecordStore.js')>();
  return {
    ...actual,
    tenantScheduleRecordStore: () => {
      if (!harness.store) throw new Error('no table under test');
      return harness.store;
    },
  };
});

const { handleScheduleCrudInline } = await import('../scheduleCrud.js');

async function runScheduleOp(
  redis: Redis,
  operation: string,
  input: Record<string, unknown>,
): Promise<{ result: StepResultMessage; output: Record<string, unknown> | undefined }> {
  await redis.flushall();
  const context: FlowExecutionContext = {
    tenantId: TENANT,
    runId: randomUUID() as SessionId,
    agentDefinition: { metadata: { custom: {} } } as never,
    traceId: 'trace-sched-update' as TraceId,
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
      stepId: 'schedule-op',
      stepType: 'agent',
      operation,
      config: {},
    } as unknown as StepDefinition,
    stepExecutionId: randomUUID() as StepExecutionId,
    idempotencyKey: `idem-${randomUUID()}` as IdempotencyKey,
    resolvedInputRef: 'inline:e30=',
    attempt: 1,
    scheduledAtMs: Date.now(),
  };

  await handleScheduleCrudInline(args);

  const results: StepResultMessage[] = [];
  for (const key of (await redis.keys('aflow:shard:*:results')) as string[]) {
    const entries = (await redis.xrange(key, '-', '+')) as Array<[string, string[]]>;
    for (const [, fields] of entries) {
      const fieldObj: Record<string, unknown> = {};
      for (let i = 0; i + 1 < fields.length; i += 2) {
        const k = fields[i]!;
        const v = fields[i + 1]!;
        try {
          fieldObj[k] = JSON.parse(v);
        } catch {
          fieldObj[k] = v;
        }
      }
      results.push(StepResultMessageSchema.parse(fieldObj));
    }
  }
  expect(results).toHaveLength(1);
  const result = results[0]!;
  const ref = result.outputRef;
  const output =
    typeof ref === 'string' && ref.startsWith('inline:')
      ? (JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8')) as Record<
          string,
          unknown
        >)
      : undefined;
  return { result, output };
}

/** The fields of a read that a write sends back, read under the read shape's own names. */
const ReadBackSchema = FlowScheduleGetOutputSchema.pick({ id: true, input: true, cron: true });

function readSchedule(output: Record<string, unknown> | undefined) {
  return ReadBackSchema.parse(output);
}

let redis: Redis;

beforeEach(() => {
  redis = new RedisMock() as unknown as Redis;
  harness.store = undefined;
});

describe('agent.schedule.update writes back what agent.schedule.get returned', () => {
  it('the read names the stored input as the update takes it, and sending it back edited changes the stored text', async () => {
    const { table, store } = memoryTable([
      storedSchedule({ inputTemplate: { input: STORED_TEXT, extra: { enabled: true } } }),
    ]);
    harness.store = store;

    const read = await runScheduleOp(redis, 'agent.schedule.get', { scheduleId: SCHEDULE_ID });
    expect(read.result.status).toBe('SUCCEEDED');
    const schedule = readSchedule(read.output);
    expect(schedule.input).toEqual({ input: STORED_TEXT, extra: { enabled: true } });
    expect(read.output).not.toHaveProperty('inputTemplate');
    expect(Object.keys(FlowScheduleUpdateInputSchema.shape)).toContain('input');

    const sent = { ...read.output, input: { ...schedule.input, input: CORRECTED_TEXT } };
    expect(validateStepInput('agent.schedule.update', sent).valid).toBe(true);
    const written = await runScheduleOp(redis, 'agent.schedule.update', sent);

    expect(written.result.status).toBe('SUCCEEDED');
    expect(FlowScheduleUpdateOutputSchema.parse(written.output).changed).toEqual(['input']);
    expect(table.get(SCHEDULE_ID)?.inputTemplate).toEqual({
      input: CORRECTED_TEXT,
      extra: { enabled: true },
    });
    expect(table.get(SCHEDULE_ID)?.inputTemplate).not.toEqual({ input: STORED_TEXT });

    const reread = await runScheduleOp(redis, 'agent.schedule.get', { scheduleId: SCHEDULE_ID });
    expect(readSchedule(reread.output).input).toEqual({
      input: CORRECTED_TEXT,
      extra: { enabled: true },
    });
  });

  it('the read names the cron as the update takes it', async () => {
    const { table, store } = memoryTable([storedSchedule()]);
    harness.store = store;

    const read = await runScheduleOp(redis, 'agent.schedule.get', { scheduleId: SCHEDULE_ID });
    const schedule = readSchedule(read.output);
    expect(schedule.cron).toBe('35 9 * * 1-5');
    expect(read.output).not.toHaveProperty('cronExpression');

    const written = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: schedule.id,
      cron: '40 9 * * 1-5',
    });

    expect(written.result.status).toBe('SUCCEEDED');
    expect(table.get(SCHEDULE_ID)?.cronExpression).toBe('40 9 * * 1-5');
  });

  it('only the fields that differ are written, and changed lists them', async () => {
    const { table, store, writes } = memoryTable([storedSchedule()]);
    harness.store = store;

    const written = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      name: 'Morning desk',
      input: { input: CORRECTED_TEXT },
    });

    expect(written.output?.['changed']).toEqual(['input']);
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toHaveProperty('name');
    expect(table.get(SCHEDULE_ID)?.updatedAt).not.toEqual(STAMPED);
  });

  it('a new timezone moves the next firing of a cron schedule', async () => {
    const { table, store } = memoryTable([storedSchedule()]);
    harness.store = store;

    await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      timezone: 'Europe/London',
    });

    const row = table.get(SCHEDULE_ID)!;
    expect(row.timezone).toBe('Europe/London');
    expect(row.nextFireAt?.getUTCHours()).toBe(9);
  });
});

describe('agent.schedule.update refuses a key it does not take', () => {
  const sentAsInputTemplate = {
    scheduleId: SCHEDULE_ID,
    inputTemplate: JSON.stringify({ input: CORRECTED_TEXT }),
  };

  it('inputTemplate is refused by the op input, naming input as the field to use', () => {
    const validation = validateStepInput('agent.schedule.update', sentAsInputTemplate);

    expect(validation.valid).toBe(false);
    const message = validation.errors?.map((e) => e.message).join(' ') ?? '';
    expect(message).toContain('inputTemplate');
    expect(message).toContain('use input: {input: …');
  });

  it('the handler refuses it too, and the stored text stays as it was', async () => {
    const { table, store, writes } = memoryTable([storedSchedule()]);
    harness.store = store;

    const { result } = await runScheduleOp(redis, 'agent.schedule.update', sentAsInputTemplate);

    expect(result.status).toBe('FAILED');
    expect(result.error?.code).toBe('SCHEDULE_UPDATE_INVALID_INPUT');
    expect(result.error?.message).toContain('use input: {input: …');
    expect(writes).toHaveLength(0);
    expect(table.get(SCHEDULE_ID)?.inputTemplate).toEqual({ input: STORED_TEXT });
  });

  it('cronExpression is refused, naming cron', () => {
    const validation = validateStepInput('agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      cronExpression: '0 9 * * 1-5',
    });

    expect(validation.valid).toBe(false);
    expect(validation.errors?.map((e) => e.message).join(' ')).toContain('use cron');
  });

  it('a key with no named replacement is refused, listing the fields the op takes', () => {
    const validation = validateStepInput('agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      unknownField: 0,
    });

    expect(validation.valid).toBe(false);
    const message = validation.errors?.map((e) => e.message).join(' ') ?? '';
    expect(message).toContain('unknownField is not a field of agent.schedule.update');
    expect(message).toContain('scheduleId');
  });

  it('the sibling ops refuse unknown keys as well', () => {
    const create = validateStepInput('agent.schedule.create', {
      name: 'desk',
      action: 'start_run',
      target: 'self',
      cron: '35 9 * * 1-5',
      inputTemplate: { input: 'x' },
    });
    const get = validateStepInput('agent.schedule.get', { id: SCHEDULE_ID });
    const list = validateStepInput('agent.schedule.list', { flowId: 'desk' });
    const del = validateStepInput('agent.schedule.delete', {
      scheduleId: SCHEDULE_ID,
      force: true,
    });

    expect(create.errors?.map((e) => e.message).join(' ')).toContain('use input: {input: …');
    expect(get.errors?.map((e) => e.message).join(' ')).toContain('use scheduleId');
    expect(list.valid).toBe(false);
    expect(del.valid).toBe(false);
  });
});

describe('agent.schedule.update fails where it changes nothing', () => {
  it('refuses to clear cron even when another field changes', async () => {
    const original = storedSchedule();
    const { table, store, writes } = memoryTable([original]);
    harness.store = store;
    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      name: 'Changed',
      cron: null,
    });
    expect(result.status).toBe('FAILED');
    expect(result.error?.code).toBe('SCHEDULE_INVALID_CRON');
    expect(result.error?.message).toContain('Cannot clear cron');
    expect(result.error?.message).toContain('a cron schedule requires a cron expression');
    expect(result.error?.message).toContain('Nothing was updated');
    expect(writes).toHaveLength(0);
    expect(table.get(SCHEDULE_ID)).toEqual(original);
  });
  it('refuses to clear expiresAt on a recurring schedule', async () => {
    const { store, writes } = memoryTable([storedSchedule()]);
    harness.store = store;
    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      name: 'Changed',
      expiresAt: null,
    });
    expect(result.status).toBe('FAILED');
    expect(result.error?.message).toContain('Cannot clear expiresAt');
    expect(result.error?.message).toContain('recurring schedules require');
    expect(writes).toHaveLength(0);
  });
  it('clears the firing ceiling of a recurring schedule, which then runs to its expiresAt', async () => {
    const { table, store } = memoryTable([storedSchedule()]);
    harness.store = store;
    const written = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      maxFirings: null,
    });
    expect(written.output?.['changed']).toEqual(['maxFirings']);
    expect(table.get(SCHEDULE_ID)?.maxFirings).toBeNull();
  });
  it('accepts a firing ceiling above the old limit of fifty', async () => {
    const { table, store } = memoryTable([storedSchedule()]);
    harness.store = store;
    const written = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      maxFirings: 500,
    });
    expect(written.output?.['changed']).toEqual(['maxFirings']);
    expect(table.get(SCHEDULE_ID)?.maxFirings).toBe(500);
  });
  it('refuses to clear maxFirings on an event-driven schedule', async () => {
    const { store, writes } = memoryTable([storedSchedule({ kind: 'on_completion' })]);
    harness.store = store;
    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      name: 'Changed',
      maxFirings: null,
    });
    expect(result.status).toBe('FAILED');
    expect(result.error?.message).toContain('an event-driven schedule requires a firing ceiling');
    expect(writes).toHaveLength(0);
  });
  it('refuses a ceiling above fifty on an event-driven schedule', async () => {
    const { store, writes } = memoryTable([storedSchedule({ kind: 'on_completion' })]);
    harness.store = store;
    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      maxFirings: 100000,
    });
    expect(result.status).toBe('FAILED');
    expect(result.error?.message).toContain('the most an onFlowComplete schedule may fire');
    expect(writes).toHaveLength(0);
  });
  it('the stored input sent back unedited fails, and nothing is written', async () => {
    const { table, store, writes } = memoryTable([storedSchedule()]);
    harness.store = store;

    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      input: { input: STORED_TEXT },
    });

    expect(result.status).toBe('FAILED');
    expect(result.error?.code).toBe('SCHEDULE_UPDATE_NO_CHANGE');
    expect(result.error?.message).toContain('input holds the stored value already');
    expect(writes).toHaveLength(0);
    expect(table.get(SCHEDULE_ID)?.updatedAt).toEqual(STAMPED);
  });

  it('pausing a paused schedule fails', async () => {
    const { store } = memoryTable([storedSchedule({ status: 'paused' })]);
    harness.store = store;

    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      status: 'paused',
    });

    expect(result.error?.code).toBe('SCHEDULE_UPDATE_NO_CHANGE');
  });

  it('a call naming no field fails, listing the fields it takes', async () => {
    const { store, writes } = memoryTable([storedSchedule()]);
    harness.store = store;

    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
    });

    expect(result.error?.code).toBe('SCHEDULE_UPDATE_NO_CHANGE');
    expect(result.error?.message).toContain('names no field to change');
    expect(writes).toHaveLength(0);
  });

  it('an expiry sent in another spelling of the stored instant is no change', async () => {
    const { store } = memoryTable([storedSchedule()]);
    harness.store = store;

    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      expiresAt: '2026-12-30T00:00:00.000Z',
    });

    expect(result.error?.code).toBe('SCHEDULE_UPDATE_NO_CHANGE');
  });

  it('a cron on a one-shot schedule is refused rather than stored where nothing reads it', async () => {
    const { store, writes } = memoryTable([
      storedSchedule({ id: ONE_SHOT_ID, kind: 'one_shot', cronExpression: null }),
    ]);
    harness.store = store;

    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: ONE_SHOT_ID,
      cron: '0 9 * * *',
    });

    expect(result.error?.code).toBe('SCHEDULE_NOT_CRON');
    expect(writes).toHaveLength(0);
  });

  it('a deleted schedule is not updated', async () => {
    const { store, writes } = memoryTable([storedSchedule({ status: 'deleted' })]);
    harness.store = store;

    const { result } = await runScheduleOp(redis, 'agent.schedule.update', {
      scheduleId: SCHEDULE_ID,
      status: 'active',
    });

    expect(result.error?.code).toBe('SCHEDULE_DELETED');
    expect(writes).toHaveLength(0);
  });
});

describe('agent.schedule.delete fails where it changes nothing', () => {
  it('deletes once, and a second delete fails', async () => {
    const { table, store } = memoryTable([storedSchedule()]);
    harness.store = store;

    const first = await runScheduleOp(redis, 'agent.schedule.delete', { scheduleId: SCHEDULE_ID });
    expect(first.result.status).toBe('SUCCEEDED');
    expect(table.get(SCHEDULE_ID)?.status).toBe('deleted');

    const second = await runScheduleOp(redis, 'agent.schedule.delete', {
      scheduleId: SCHEDULE_ID,
    });
    expect(second.result.status).toBe('FAILED');
    expect(second.result.error?.code).toBe('SCHEDULE_ALREADY_DELETED');
  });
});
