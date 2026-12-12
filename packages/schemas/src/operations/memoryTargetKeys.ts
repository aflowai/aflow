/**
 * Arguments written in the wrong place in a memory operation's input. A
 * `target` object strips keys it does not declare, so an argument nested there
 * vanished and the call ran on defaults. These lift it to where the schema
 * reads it, or refuse it naming where it belongs, and never drop it.
 */
import { z } from 'zod';

const PIN_FIELDS = ['version', 'expectedContentHash'] as const;

/**
 * Lifts an argument written inside `target` to the top level, where the
 * schema reads it. A target object strips keys it does not declare, so a
 * `view` nested there vanished and the read ran on its default view, every
 * call succeeding with no content. A key the operation does not take, or one
 * set inside and beside target with different values, is refused instead.
 */
export function liftMisplacedTargetKeys(
  obj: Record<string, unknown>,
  targetKeys: readonly string[],
  topLevelKeys: readonly string[],
  ctx: z.RefinementCtx,
): void {
  const nested = obj['target'];
  if (typeof nested !== 'object' || nested === null || Array.isArray(nested)) return;
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(nested as Record<string, unknown>)) {
    if (targetKeys.includes(key)) {
      kept[key] = value;
      continue;
    }
    if (!topLevelKeys.includes(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['target', key],
        message:
          (targetKeys.length > 0
            ? `target takes only ${targetKeys.join(', ')}. `
            : 'This operation takes no target. ') +
          `"${key}" is not an argument of this operation, so nothing would read it.`,
      });
      continue;
    }
    const beside = obj[key];
    if (beside !== undefined && JSON.stringify(beside) !== JSON.stringify(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message:
          `${key} is set inside target (${JSON.stringify(value)}) and beside it ` +
          `(${JSON.stringify(beside)}). ${key} belongs beside target, not inside it. ` +
          'Set it once, beside target.',
      });
      continue;
    }
    obj[key] = value;
  }
  obj['target'] = kept;
}

/**
 * The input preprocess of memory.store.get. It accepts a nested or a flat
 * target, lifts read options written inside target, and carries a flat pin
 * into target.
 */
export function preprocessGetInput(
  targetKeys: readonly string[],
  optionKeys: readonly string[],
): (val: unknown, ctx: z.RefinementCtx) => unknown {
  return (val, ctx) => {
    if (!val || typeof val !== 'object') return val;
    const obj: Record<string, unknown> = { ...(val as Record<string, unknown>) };
    const nested = obj['target'];
    const hasTarget = typeof nested === 'object' && nested !== null;

    // Allow flat { path: "..." } or { id: "..." } instead of { target: { path: "..." } }
    if (!hasTarget && !obj['path'] && !obj['id']) return val;
    if (!hasTarget) {
      const flatTarget: Record<string, unknown> = {};
      if (obj['path']) {
        flatTarget['path'] = obj['path'];
        delete obj['path'];
      }
      if (obj['id']) {
        flatTarget['id'] = obj['id'];
        delete obj['id'];
      }
      obj['target'] = flatTarget;
    }
    liftMisplacedTargetKeys(obj, targetKeys, optionKeys, ctx);
    const target = obj['target'] as Record<string, unknown>;

    // A pin has to travel with the target it pins, whether or not the target is
    // already spelled out — dropping it would silently downgrade an exact read
    // to a current read, which is the failure the pin exists to prevent.
    for (const field of PIN_FIELDS) {
      const flat = obj[field];
      if (flat === undefined) continue;
      const inTarget = target[field];
      if (inTarget !== undefined && inTarget !== flat) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message:
            `${field} is set both at the top level (${JSON.stringify(flat)}) and inside target ` +
            `(${JSON.stringify(inTarget)}). Set it once, inside target.`,
        });
        continue;
      }
      target[field] = flat;
      delete obj[field];
    }
    return obj;
  };
}

/** A `{ target, … }` input whose misplaced target keys are lifted or refused, never dropped. */
export function withTargetKeysLifted<T extends z.AnyZodObject>(
  schema: T,
  targetShape: z.ZodRawShape,
): z.ZodEffects<T, z.output<T>, unknown> {
  const targetKeys = Object.keys(targetShape);
  const siblingKeys = Object.keys(schema.shape as z.ZodRawShape).filter((k) => k !== 'target');
  return z.preprocess((val, ctx) => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return val;
    const obj: Record<string, unknown> = { ...(val as Record<string, unknown>) };
    liftMisplacedTargetKeys(obj, targetKeys, siblingKeys, ctx);
    return obj;
  }, schema);
}

/**
 * What a stat answer says in place of content. A stat read succeeds with
 * metadata only, and a model that meant to read content takes that success
 * for a wrong path inside the document unless the answer says so.
 */
export const MEMORY_STAT_ONLY_NOTE =
  'This read returned metadata only (view "stat"). No content was read. ' +
  'To read the body, send view: "content" as a top-level argument, never inside target. ' +
  'To read one part, send jsonPath, itemRange, lineRange or byteRange the same way.';
