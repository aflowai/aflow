import { describe, expect, it } from 'vitest';
import {
  WorkflowRunCancellationSchema,
  WorkflowRunCancelActorSchema,
  WorkflowRunWakeupCancellationSchema,
  buildWakeupCancellation,
} from '../runtime/workflowRun.js';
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
