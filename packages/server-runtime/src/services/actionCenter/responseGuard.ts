import { z } from 'zod';
import { ActionCenterItemSchema, type ActionCenterItem } from '@aflow/schemas';

/**
 * An item the response could not carry even cut to fit. The listing names it
 * so the card is missing visibly rather than silently.
 */
export const WithheldActionCenterItemSchema = z.object({
  id: z.string().max(256),
  kind: z.string().max(64),
  reason: z.string().max(2_000),
});
export type WithheldActionCenterItem = z.infer<typeof WithheldActionCenterItemSchema>;

export type FittedActionCenterItem =
  | { fit: 'as_is'; item: ActionCenterItem }
  | { fit: 'clamped'; item: ActionCenterItem }
  | { fit: 'withheld'; withheld: WithheldActionCenterItem };

const CUT_MARK = '…';

/**
 * Fit one item to the response schema. Fastify serialises a listing against
 * one schema, so a single item over a ceiling would answer 500 for every card
 * in the space. An over-long string or array is cut to its ceiling and the
 * item names each cut path in `clampedFields`. Any other failure withholds the
 * item and says why.
 */
export function fitActionCenterItem(item: ActionCenterItem): FittedActionCenterItem {
  const first = ActionCenterItemSchema.safeParse(item);
  if (first.success) return { fit: 'as_is', item };

  const copy = structuredClone(item) as unknown as Record<string, unknown>;
  const clamped: string[] = [];
  for (const issue of first.error.issues) {
    if (issue.code !== 'too_big') continue;
    if (issue.type !== 'string' && issue.type !== 'array') continue;
    if (clampAt(copy, issue.path, Number(issue.maximum))) clamped.push(issue.path.join('.'));
  }
  if (clamped.length > 0) {
    const marked = { ...copy, clampedFields: clamped.slice(0, 50) };
    const second = ActionCenterItemSchema.safeParse(marked);
    if (second.success) return { fit: 'clamped', item: marked as unknown as ActionCenterItem };
    return withhold(item, second.error);
  }
  return withhold(item, first.error);
}

/** Fit every item of a listing. Withheld items leave `items` and join `withheld`. */
export function fitActionCenterItems(items: readonly ActionCenterItem[]): {
  items: ActionCenterItem[];
  clamped: ActionCenterItem[];
  withheld: WithheldActionCenterItem[];
} {
  const fitted: ActionCenterItem[] = [];
  const clamped: ActionCenterItem[] = [];
  const withheld: WithheldActionCenterItem[] = [];
  for (const item of items) {
    const result = fitActionCenterItem(item);
    if (result.fit === 'withheld') {
      withheld.push(result.withheld);
      continue;
    }
    fitted.push(result.item);
    if (result.fit === 'clamped') clamped.push(result.item);
  }
  return { items: fitted, clamped, withheld };
}

function clampAt(
  root: Record<string, unknown>,
  path: Array<string | number>,
  max: number,
): boolean {
  if (path.length === 0 || !Number.isFinite(max)) return false;
  let parent: unknown = root;
  for (const key of path.slice(0, -1)) {
    if (parent === null || typeof parent !== 'object') return false;
    parent = (parent as Record<string | number, unknown>)[key];
  }
  if (parent === null || typeof parent !== 'object') return false;
  const holder = parent as Record<string | number, unknown>;
  const key = path[path.length - 1]!;
  const value = holder[key];
  if (typeof value === 'string') {
    holder[key] = cutString(value, max);
    return true;
  }
  if (Array.isArray(value)) {
    holder[key] = value.slice(0, max);
    return true;
  }
  return false;
}

function cutString(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= CUT_MARK.length) return value.slice(0, max);
  let cut = value.slice(0, max - CUT_MARK.length);
  // A cut between the halves of a surrogate pair would leave half a character.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}${CUT_MARK}`;
}

function withhold(item: ActionCenterItem, error: z.ZodError): FittedActionCenterItem {
  const reason = error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || '(item)'}: ${issue.message}`)
    .join('; ');
  return {
    fit: 'withheld',
    withheld: {
      id: cutString(item.id, 256),
      kind: cutString(item.kind, 64),
      reason: cutString(reason || 'The item does not match the response schema.', 2_000),
    },
  };
}
