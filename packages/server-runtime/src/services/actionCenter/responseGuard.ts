import { z } from 'zod';
import { ActionCenterItemSchema, actionCenterIdKey, type ActionCenterItem } from '@aflow/schemas';

/**
 * An item the response could not carry even cut to fit. Every surface that
 * lists items sends these beside them, and the Action Center names them to
 * the operator, so a missing card is visible rather than silent. `id` is
 * absent only when the item's own id is over its ceiling, because a cut id
 * would name an item no source holds. `idKey` names that item in its place,
 * as `actionCenterIdKey` computes it from the id, so a client keeps two such
 * items apart and drops the right one on a resolve.
 */
export const WithheldActionCenterItemSchema = z.object({
  id: z.string().max(256).optional(),
  idKey: z.string().max(64).optional(),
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
 * Paths a cut must never touch. The resolve echoes `origin` back verbatim as
 * its compare-and-set token and addresses the item by `id`, so a cut value
 * there names an item or a pause no source holds. The rest decide who may act
 * and on what.
 */
const UNCUT_ROOTS: ReadonlySet<string> = new Set([
  'id',
  'spaceId',
  'kind',
  'origin',
  'status',
  'assignee',
  'allowedActions',
  'resolverPolicy',
  'bodyRef',
]);

/** Below the roots, a key naming an identity or a reference is never cut either. */
const UNCUT_KEY = /^(id|.*(Id|Ids|Token|Hash|Ref|Refs))$/;

function isUncutPath(path: ReadonlyArray<string | number>): boolean {
  const [root] = path;
  if (typeof root !== 'string' || UNCUT_ROOTS.has(root)) return true;
  return path.some((key) => typeof key === 'string' && UNCUT_KEY.test(key));
}

/**
 * Fit one item to the response schema. Fastify serialises a response against
 * one schema, so an item over a ceiling would otherwise answer 500. An
 * over-long display string or array is cut to its ceiling, and the item names
 * each cut path in `clampedFields`. An identity or compare-and-set field over
 * its ceiling withholds the item, as does any other failure, and says why.
 */
export function fitActionCenterItem(item: ActionCenterItem): FittedActionCenterItem {
  const first = ActionCenterItemSchema.safeParse(item);
  if (first.success) return { fit: 'as_is', item };

  const uncut = first.error.issues.filter(
    (issue) => issue.code === 'too_big' && isUncutPath(issue.path),
  );
  if (uncut.length > 0) return withhold(item, uncut, 'an identity field is over its ceiling');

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
    return withhold(item, second.error.issues);
  }
  return withhold(item, first.error.issues);
}

/** Fit every item of a list. Withheld items leave `items` and join `withheld`. */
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

function withhold(
  item: ActionCenterItem,
  issues: readonly z.ZodIssue[],
  lead?: string,
): FittedActionCenterItem {
  const detail = issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || '(item)'}: ${issue.message}`)
    .join('; ');
  const reason = lead ? `${lead}: ${detail}` : detail;
  const idFits = item.id.length > 0 && item.id.length <= 256;
  return {
    fit: 'withheld',
    withheld: {
      ...(idFits ? { id: item.id } : { idKey: actionCenterIdKey(item.id) }),
      kind: cutString(item.kind, 64),
      reason: cutString(reason || 'The item does not match the response schema.', 2_000),
    },
  };
}
