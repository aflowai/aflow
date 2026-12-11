import { describe, expect, it } from 'vitest';
import {
  EVENT_SCHEDULE_MAX_FIRINGS,
  FlowScheduleCreateInputSchema,
  FlowScheduleUpdateInputSchema,
} from './operations.js';
import { toJsonSchemaSync } from '../utils/jsonSchema.js';

const cronBase = {
  name: 'daily-trading-cycle-morning',
  action: 'start_run' as const,
  target: { kind: 'platform-role' as const, systemRole: 'cybernetic-helmsman' },
  cron: '35 9 * * 1-5',
  timezone: 'America/New_York',
  input: {},
};

describe('FlowScheduleCreateInputSchema — maxFirings', () => {
  it('a cron schedule without maxFirings validates and gets no firing ceiling', () => {
    const parsed = FlowScheduleCreateInputSchema.safeParse(cronBase);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.maxFirings).toBeUndefined();
  });

  it('an explicit maxFirings is preserved', () => {
    const parsed = FlowScheduleCreateInputSchema.safeParse({ ...cronBase, maxFirings: 10 });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.maxFirings).toBe(10);
  });

  it('a ceiling far above the old fifty is accepted', () => {
    const parsed = FlowScheduleCreateInputSchema.safeParse({ ...cronBase, maxFirings: 5000 });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.maxFirings).toBe(5000);
  });

  it('an onFlowComplete schedule may name at most the event ceiling', () => {
    const eventBase = {
      name: 'after-each-run',
      action: 'start_run',
      target: 'self',
      onFlowComplete: { target: 'self' },
      input: { input: 'again' },
    };
    const within = FlowScheduleCreateInputSchema.safeParse({
      ...eventBase,
      maxFirings: EVENT_SCHEDULE_MAX_FIRINGS,
    });
    expect(within.success).toBe(true);
    const above = FlowScheduleCreateInputSchema.safeParse({ ...eventBase, maxFirings: 100000 });
    expect(above.success).toBe(false);
    if (!above.success) {
      expect(above.error.issues[0]?.path).toEqual(['maxFirings']);
      expect(above.error.issues[0]?.message).toContain('only this ceiling stops it');
    }
  });

  it('a one-shot without maxFirings validates (the handler forces 1 at runtime)', () => {
    const parsed = FlowScheduleCreateInputSchema.safeParse({
      name: 'one-shot-test',
      action: 'start_run',
      target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
      scheduledAt: '2026-08-01T13:35:00Z',
      input: {},
    });
    expect(parsed.success).toBe(true);
  });

  it('maxFirings is optional in the emitted JSON Schema — the agent never sees it as required', () => {
    const jsonSchema = toJsonSchemaSync(FlowScheduleCreateInputSchema) as {
      required?: string[];
      properties?: Record<string, unknown>;
    };
    expect(jsonSchema.properties).toHaveProperty('maxFirings');
    expect(jsonSchema.required ?? []).not.toContain('maxFirings');
  });
});

describe('FlowScheduleCreateInputSchema — scheduledAt', () => {
  const oneShot = (scheduledAt: string) =>
    FlowScheduleCreateInputSchema.safeParse({
      name: 'one-shot-offset',
      action: 'start_run',
      target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
      scheduledAt,
      input: {},
    });

  it('accepts a UTC offset and normalises it to the same instant in UTC', () => {
    const parsed = oneShot('2027-01-15T12:00:00-05:00');
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.scheduledAt).toBe('2027-01-15T17:00:00.000Z');
  });

  it('accepts a Z datetime and keeps its instant', () => {
    const parsed = oneShot('2027-01-15T17:00:00Z');
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.scheduledAt).toBe('2027-01-15T17:00:00.000Z');
  });

  it('refuses a string that is not an ISO datetime', () => {
    const parsed = oneShot('next tuesday at noon');
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['scheduledAt']);
  });

  it('refuses an offset the datetime format admits but Date cannot read, without throwing', () => {
    const parsed = oneShot('2027-01-15T12:00:00+24:00');
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['scheduledAt']);
  });
});

describe('FlowScheduleCreateInputSchema — expiresAt', () => {
  const expiring = (expiresAt: string) =>
    FlowScheduleCreateInputSchema.safeParse({ ...cronBase, expiresAt });

  it('accepts a UTC offset and normalises it to the same instant in UTC', () => {
    const parsed = expiring('2027-01-15T12:00:00-05:00');
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.expiresAt).toBe('2027-01-15T17:00:00.000Z');
  });

  it('accepts a Z datetime and keeps its instant', () => {
    const parsed = expiring('2027-01-15T17:00:00Z');
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.expiresAt).toBe('2027-01-15T17:00:00.000Z');
  });

  it('refuses a string that is not an ISO datetime', () => {
    const parsed = expiring('next tuesday at noon');
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['expiresAt']);
  });

  it('refuses an offset the datetime format admits but Date cannot read, without throwing', () => {
    const parsed = expiring('2027-01-15T12:00:00+24:00');
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['expiresAt']);
  });
});

describe('FlowScheduleUpdateInputSchema — expiresAt', () => {
  const SCHEDULE_ID = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
  const updating = (expiresAt: string | null) =>
    FlowScheduleUpdateInputSchema.safeParse({ scheduleId: SCHEDULE_ID, expiresAt });

  it('accepts a UTC offset and normalises it to the same instant in UTC', () => {
    const parsed = updating('2027-01-15T12:00:00-05:00');
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.expiresAt).toBe('2027-01-15T17:00:00.000Z');
  });

  it('accepts a Z datetime and keeps its instant', () => {
    const parsed = updating('2027-01-15T17:00:00Z');
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.expiresAt).toBe('2027-01-15T17:00:00.000Z');
  });

  it('keeps null, which asks to clear the expiry', () => {
    const parsed = updating(null);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.expiresAt).toBeNull();
  });

  it('refuses a string that is not an ISO datetime', () => {
    const parsed = updating('next tuesday at noon');
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['expiresAt']);
  });

  it('refuses an offset the datetime format admits but Date cannot read, without throwing', () => {
    const parsed = updating('2027-01-15T12:00:00+24:00');
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['expiresAt']);
  });
});
