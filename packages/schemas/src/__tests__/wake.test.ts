/**
 * A conversation's own wake: when it comes due, what it may carry, and the
 * line between a wake and an event wait.
 */
import { describe, expect, it } from 'vitest';
import {
  getOperation,
  resolveWakeDueAt,
  WAKE_DUE_KIND,
  WAKE_HORIZON_MAX_SECONDS,
  WAKE_INPUT_MAX_CHARS,
  WAKE_OPERATION_ID,
  CANCEL_WAKE_OPERATION_ID,
  WakeArmInputSchema,
  WorkflowWaitInputSchema,
} from '../index.js';

/** 2027-01-15T08:00:00.000Z */
const T0 = 1_800_000_000_000;

describe('when a wake comes due', () => {
  it('is its delay from now', () => {
    expect(resolveWakeDueAt({ delaySeconds: 1800 }, T0)).toEqual({ dueAtMs: T0 + 1_800_000 });
  });

  it('is its instant, read with its offset', () => {
    expect(resolveWakeDueAt({ at: '2027-01-15T19:00:00+01:00' }, T0)).toEqual({
      dueAtMs: Date.parse('2027-01-15T18:00:00Z'),
    });
  });

  it('refuses an instant sooner than a minute or past the horizon, naming the time now', () => {
    const soon = resolveWakeDueAt({ at: '2027-01-15T08:00:30Z' }, T0);
    const far = resolveWakeDueAt(
      { at: new Date(T0 + (WAKE_HORIZON_MAX_SECONDS + 60) * 1000).toISOString() },
      T0,
    );
    expect(soon).toMatchObject({ refusal: expect.stringContaining('2027-01-15T08:00:00.000Z') });
    expect(far).toMatchObject({ refusal: expect.stringContaining('agent.schedule.create') });
  });
});

describe('what a wake is armed with', () => {
  it('takes text or a JSON object, up to its ceiling', () => {
    expect(WakeArmInputSchema.safeParse({ delaySeconds: 60, input: 'check' }).success).toBe(true);
    expect(WakeArmInputSchema.safeParse({ delaySeconds: 60, input: { a: 1 } }).success).toBe(true);
    const long = 'x'.repeat(WAKE_INPUT_MAX_CHARS + 1);
    expect(WakeArmInputSchema.safeParse({ delaySeconds: 60, input: long }).success).toBe(false);
  });

  it('refuses a delay under a minute, and a key with spaces', () => {
    expect(WakeArmInputSchema.safeParse({ delaySeconds: 30, input: 'x' }).success).toBe(false);
    expect(
      WakeArmInputSchema.safeParse({ delaySeconds: 60, input: 'x', key: 'two words' }).success,
    ).toBe(false);
  });

  it('is no event a workflow.wait may name', () => {
    const declared = WorkflowWaitInputSchema.safeParse({
      kind: WAKE_DUE_KIND,
      subject: 'x',
      windowSeconds: 60,
    });
    expect(declared.success).toBe(false);
  });

  it('is registered as two schedule operations', () => {
    expect(getOperation(WAKE_OPERATION_ID)?.accessMode).toBe('write');
    expect(getOperation(CANCEL_WAKE_OPERATION_ID)?.accessMode).toBe('write');
  });
});
