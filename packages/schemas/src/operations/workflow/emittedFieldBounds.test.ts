import { describe, it, expect } from 'vitest';
import { datetimeRegex, z } from 'zod';
import {
  emittedFieldBounds,
  emittedObjectFieldBounds,
  emittedPayloadField,
} from './emittedFieldBounds.js';

/** A local copy of RetryFailedTaskResolutionSchema's CAS fields. */
function retryBranchFixture(fields: {
  taskId?: z.ZodString;
  failedAt?: z.ZodString;
  attempt?: z.ZodNumber;
}) {
  return z.object({
    mode: z.literal('retry_failed_task'),
    taskId: fields.taskId ?? z.string().min(1).max(64),
    failedAt: fields.failedAt ?? z.string().datetime(),
    attempt: fields.attempt ?? z.number().int().positive(),
  });
}
const CAS_KEYS = ['taskId', 'failedAt', 'attempt'] as const;

describe('emittedObjectFieldBounds', () => {
  it('emits the bounds the Zod fields set today', () => {
    expect(emittedObjectFieldBounds(retryBranchFixture({}), CAS_KEYS)).toEqual({
      taskId: { type: 'string', minLength: 1, maxLength: 64 },
      failedAt: {
        type: 'string',
        format: 'date-time',
        pattern: datetimeRegex({ precision: null, offset: false, local: false }).source,
      },
      attempt: { type: 'integer', minimum: 1 },
    });
  });

  it('moves the emitted bound when the Zod bound changes', () => {
    const emitted = emittedObjectFieldBounds(
      retryBranchFixture({
        taskId: z.string().min(2).max(80),
        failedAt: z.string().datetime({ offset: true }),
        attempt: z.number().int().nonnegative().max(9),
      }),
      CAS_KEYS,
    );
    expect(emitted['taskId']).toEqual({ type: 'string', minLength: 2, maxLength: 80 });
    expect(emitted['failedAt']?.['pattern']).toBe(
      datetimeRegex({ precision: null, offset: true, local: false }).source,
    );
    expect(emitted['attempt']).toEqual({ type: 'integer', minimum: 0, maximum: 9 });
  });

  it('keeps an exclusive bound exclusive on a non-integer', () => {
    expect(emittedFieldBounds(z.number().positive().lt(1))).toEqual({
      type: 'number',
      exclusiveMinimum: 0,
      exclusiveMaximum: 1,
    });
  });

  it('throws on a check it cannot emit, so no Zod bound goes missing at the tool gate', () => {
    expect(() => emittedFieldBounds(z.string().uuid())).toThrow(/unsupported string check "uuid"/);
    expect(() => emittedFieldBounds(z.number().multipleOf(2))).toThrow(
      /unsupported number check "multipleOf"/,
    );
    expect(() => emittedFieldBounds(z.boolean())).toThrow(/unsupported Zod type/);
    expect(() => emittedObjectFieldBounds(retryBranchFixture({}), ['missing'])).toThrow(
      /no field "missing"/,
    );
  });
});

describe('emittedPayloadField', () => {
  it('declares each payload type, unwrapping optional and refined fields', () => {
    expect(emittedPayloadField(z.boolean().optional())).toEqual({ type: 'boolean' });
    expect(emittedPayloadField(z.unknown())).toEqual({});
    expect(emittedPayloadField(z.record(z.unknown()).refine(() => true))).toEqual({
      type: 'object',
    });
    expect(emittedPayloadField(z.string().max(500).optional())).toEqual({
      type: 'string',
      maxLength: 500,
    });
    expect(emittedPayloadField(z.union([z.string().min(1), z.array(z.number())]))).toEqual({
      anyOf: [{ type: 'string', minLength: 1 }, { type: 'array' }],
    });
  });

  it('throws on a type it cannot declare, so no payload field goes undeclared', () => {
    expect(() => emittedPayloadField(z.date())).toThrow(/unsupported Zod type ZodDate/);
  });
});
