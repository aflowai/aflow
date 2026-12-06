import { datetimeRegex, z } from 'zod';

/**
 * The JSON Schema of one scalar Zod field, bounds included, in the key order
 * the collapsed tool schemas carry. `zodToJsonSchema` is not used because it
 * emits `.positive()` as `exclusiveMinimum: 0` and drops the datetime regex.
 * The executor Ajv ignores `format`, so a datetime carries Zod's own regex as
 * its `pattern`. A check this cannot express throws, so a new bound on the Zod
 * field cannot slip past the tool gate.
 */
export function emittedFieldBounds(field: z.ZodTypeAny): Record<string, unknown> {
  if (field instanceof z.ZodString) return stringBounds(field);
  if (field instanceof z.ZodNumber) return numberBounds(field);
  throw new Error(`emittedFieldBounds: unsupported Zod type ${field.constructor.name}`);
}

/** `emittedFieldBounds` for each named key of `object`, in the order named. */
export function emittedObjectFieldBounds(
  object: z.AnyZodObject,
  keys: readonly string[],
): Record<string, Record<string, unknown>> {
  const shape = object.shape as Record<string, z.ZodTypeAny | undefined>;
  const out: Record<string, Record<string, unknown>> = {};
  for (const key of keys) {
    const field = shape[key];
    if (field === undefined) throw new Error(`emittedFieldBounds: no field "${key}"`);
    out[key] = emittedFieldBounds(field);
  }
  return out;
}

function stringBounds(field: z.ZodString): Record<string, unknown> {
  const head: Record<string, unknown> = { type: 'string' };
  const tail: Record<string, unknown> = {};
  for (const check of field._def.checks) {
    if (check.kind === 'min') tail['minLength'] = check.value;
    else if (check.kind === 'max') tail['maxLength'] = check.value;
    else if (check.kind === 'datetime') {
      head['format'] = 'date-time';
      head['pattern'] = datetimeRegex({
        precision: check.precision,
        offset: check.offset,
        local: check.local,
      }).source;
    } else throw new Error(`emittedFieldBounds: unsupported string check "${check.kind}"`);
  }
  return { ...head, ...tail };
}

function numberBounds(field: z.ZodNumber): Record<string, unknown> {
  const isInt = field._def.checks.some((check) => check.kind === 'int');
  const out: Record<string, unknown> = { type: isInt ? 'integer' : 'number' };
  for (const check of field._def.checks) {
    if (check.kind === 'int') continue;
    if (check.kind === 'min') {
      if (check.inclusive) out['minimum'] = check.value;
      else if (isInt) out['minimum'] = Math.floor(check.value) + 1;
      else out['exclusiveMinimum'] = check.value;
    } else if (check.kind === 'max') {
      if (check.inclusive) out['maximum'] = check.value;
      else if (isInt) out['maximum'] = Math.ceil(check.value) - 1;
      else out['exclusiveMaximum'] = check.value;
    } else throw new Error(`emittedFieldBounds: unsupported number check "${check.kind}"`);
  }
  return out;
}
