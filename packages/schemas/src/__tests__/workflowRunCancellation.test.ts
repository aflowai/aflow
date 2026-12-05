import { describe, expect, it } from 'vitest';
import {
  WorkflowRunCancellationSchema,
  WorkflowRunCancelActorSchema,
  WorkflowRunWakeupCancellationSchema,
  buildWakeupCancellation,
  readStoredCancelRetryPolicy,
} from '../runtime/workflowRun.js';
import { WorkflowRunWakeupEnvelopeSchema } from '../operations/workflow/runStart.js';
import { toJsonSchemaSync } from '../utils/jsonSchema.js';

describe('WorkflowRunCancellationSchema', () => {
  it('defaults cancelledBy to system (unattributed cancels unaffected)', () => {
    expect(WorkflowRunCancellationSchema.parse({})).toEqual({ cancelledBy: 'system' });
  });

  it('round-trips an explicit operator cancellation with reason', () => {
    expect(
      WorkflowRunCancellationSchema.parse({ cancelledBy: 'operator', reason: 'stop it' }),
    ).toEqual({ cancelledBy: 'operator', reason: 'stop it' });
  });

  it('rejects unknown actors', () => {
    expect(WorkflowRunCancelActorSchema.safeParse('user').success).toBe(false);
    expect(WorkflowRunCancellationSchema.safeParse({ cancelledBy: 'bogus' }).success).toBe(false);
  });
});

describe('buildWakeupCancellation', () => {
  it('operator cancels end their own run only', () => {
    expect(buildWakeupCancellation({ cancelledBy: 'operator', reason: 'done' })).toEqual({
      cancelledBy: 'operator',
      reason: 'done',
      retryPolicy: 'cancel_ends_this_run_only',
    });
  });

  it.each(['system', 'agent'] as const)('%s cancels stay may_restart', (actor) => {
    expect(buildWakeupCancellation({ cancelledBy: actor })).toEqual({
      cancelledBy: actor,
      retryPolicy: 'may_restart',
    });
  });
});

describe('WorkflowRunWakeupCancellationSchema', () => {
  it('reads a stored operator cancel that holds the earlier retry policy as run-only', () => {
    expect(
      WorkflowRunWakeupCancellationSchema.parse({
        cancelledBy: 'operator',
        retryPolicy: 'do_not_restart_without_explicit_user_instruction',
      }),
    ).toEqual({ cancelledBy: 'operator', retryPolicy: 'cancel_ends_this_run_only' });
  });

  it('reads a stored wake-up envelope with the earlier retry policy as run-only', () => {
    const envelope = WorkflowRunWakeupEnvelopeSchema.parse({
      runId: 'run-1',
      outcome: 'cancelled',
      waiterId: 'w1',
      cancellation: {
        cancelledBy: 'operator',
        retryPolicy: 'do_not_restart_without_explicit_user_instruction',
      },
    });
    expect(envelope.cancellation?.retryPolicy).toBe('cancel_ends_this_run_only');
    expect(JSON.stringify(envelope)).not.toContain('do_not_restart');
  });

  it('lists only the current retry policies in the JSON Schema', () => {
    const jsonSchema = JSON.stringify(toJsonSchemaSync(WorkflowRunWakeupCancellationSchema));
    expect(jsonSchema).toContain('cancel_ends_this_run_only');
    expect(jsonSchema).not.toContain('do_not_restart');
  });

  it('parses a new operator cancel and rejects an unknown retry policy', () => {
    expect(
      WorkflowRunWakeupCancellationSchema.safeParse({
        cancelledBy: 'operator',
        retryPolicy: 'cancel_ends_this_run_only',
      }).success,
    ).toBe(true);
    expect(
      WorkflowRunWakeupCancellationSchema.safeParse({
        cancelledBy: 'operator',
        retryPolicy: 'never_again',
      }).success,
    ).toBe(false);
  });
});

describe('readStoredCancelRetryPolicy', () => {
  const stored = 'do_not_restart_without_explicit_user_instruction';

  it('reads the stored name as the current one in values and in JSON text', () => {
    const parts = [
      {
        kind: 'json',
        json: { summary: JSON.stringify({ cancellation: { retryPolicy: stored } }) },
      },
      { kind: 'text', text: JSON.stringify({ workflowRunWakeup: { retryPolicy: stored } }) },
      { kind: 'json', json: { cancellation: { retryPolicy: stored } } },
    ];
    const read = readStoredCancelRetryPolicy(parts);
    expect(JSON.stringify(read)).not.toContain('do_not_restart');
    expect(read[2]).toEqual({
      kind: 'json',
      json: { cancellation: { retryPolicy: 'cancel_ends_this_run_only' } },
    });
    expect(JSON.stringify(parts)).toContain(stored);
  });

  it('leaves the stored name as written outside a retry policy value', () => {
    const parts = [
      { kind: 'text', text: `Please explain ${stored} to me.` },
      { kind: 'json', json: { note: stored, path: `/docs/${stored}.md` } },
      { kind: 'text', text: JSON.stringify({ label: stored }) },
    ];
    expect(readStoredCancelRetryPolicy(parts)).toBe(parts);
  });

  it('rewrites only the retry policy value in text that also holds other content', () => {
    const text = `${stored} is old. ${JSON.stringify({ retryPolicy: stored, note: stored })}`;
    expect(readStoredCancelRetryPolicy(text)).toBe(
      `${stored} is old. ${JSON.stringify({ retryPolicy: 'cancel_ends_this_run_only', note: stored })}`,
    );
  });

  it('returns the same value when it holds no stored name', () => {
    const parts = [{ kind: 'json', json: { cancellation: { retryPolicy: 'may_restart' } } }];
    expect(readStoredCancelRetryPolicy(parts)).toBe(parts);
  });
});
