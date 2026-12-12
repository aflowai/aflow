import type { z } from 'zod';
import {
  ActionCenterAudienceSchema,
  ActionCenterItemSchema,
  actionCenterIdKey,
  actionCenterItemIdFits,
  type ActionCenterItem,
  type WithheldActionCenterItem,
} from '@aflow/schemas';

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
 * An item the guard cannot read is withheld too, never thrown, so one broken
 * item cannot fail the response that carries the others.
 */
export function fitActionCenterItem(item: ActionCenterItem): FittedActionCenterItem {
  try {
    return fitOrThrow(item);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return withhold(item, [], `the item could not be read: ${message}`);
  }
}

function fitOrThrow(item: ActionCenterItem): FittedActionCenterItem {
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

/**
 * The most withheld entries one listing names, and the most reason text they
 * carry between them. Every item before the cut is read, so without a bound a
 * space with many broken items would name each one in a single response.
 */
export const WITHHELD_LIST_MAX_ENTRIES = 50;
export const WITHHELD_LIST_MAX_REASON_CHARS = 20_000;

export interface WithheldBound {
  entries: number;
  reasonChars: number;
}

const UNBOUNDED: WithheldBound = {
  entries: Number.POSITIVE_INFINITY,
  reasonChars: Number.POSITIVE_INFINITY,
};

/**
 * Fit every item of a list. Withheld items leave `items` and join `withheld`.
 * `limit` caps the items served, not the items read. A withheld item takes no
 * slot, so a list cut at the limit serves exactly `limit` items, which is how
 * the client's `keepWhole` rule tells a cut list from a whole one. Items past
 * the cut are neither served nor named as withheld. `bound` caps the withheld
 * entries named. Once an entry would pass either bound, it and every later
 * withheld item before the cut are counted in `withheldOmitted` instead.
 */
export function fitActionCenterItems(
  items: readonly ActionCenterItem[],
  limit: number = Number.POSITIVE_INFINITY,
  bound: WithheldBound = UNBOUNDED,
): {
  items: ActionCenterItem[];
  clamped: ActionCenterItem[];
  withheld: WithheldActionCenterItem[];
  withheldOmitted: number;
} {
  const fitted: ActionCenterItem[] = [];
  const clamped: ActionCenterItem[] = [];
  const withheld: WithheldActionCenterItem[] = [];
  let withheldOmitted = 0;
  let reasonChars = 0;
  for (const item of items) {
    if (fitted.length >= limit) break;
    const result = fitActionCenterItem(item);
    if (result.fit === 'withheld') {
      const nextChars = reasonChars + result.withheld.reason.length;
      if (
        withheldOmitted === 0 &&
        withheld.length < bound.entries &&
        nextChars <= bound.reasonChars
      ) {
        withheld.push(result.withheld);
        reasonChars = nextChars;
      } else {
        withheldOmitted += 1;
      }
      continue;
    }
    fitted.push(result.item);
    if (result.fit === 'clamped') clamped.push(result.item);
  }
  return { items: fitted, clamped, withheld, withheldOmitted };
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
  const reason = [lead, detail].filter(Boolean).join(': ');
  const id = readField(item, 'id');
  const kind = readField(item, 'kind');
  const audience = ActionCenterAudienceSchema.safeParse(readField(item, 'audience'));
  const stale = readStale(item);
  return {
    fit: 'withheld',
    withheld: {
      ...(typeof id !== 'string'
        ? {}
        : actionCenterItemIdFits(id)
          ? { id }
          : { idKey: actionCenterIdKey(id) }),
      ...(typeof kind === 'string' ? { kind: cutString(kind, 64) } : {}),
      ...(audience.success ? { audience: audience.data } : {}),
      ...(stale === undefined ? {} : { stale }),
      reason: cutString(reason || 'The item does not match the response schema.', 2_000),
    },
  };
}

/**
 * Whether the item's work has ended. An absent `stale` means it has not, as on
 * a served card. An item that is not an object, a read that throws, or a value
 * that is neither absent nor an object answers undefined, so no count claims it.
 */
function readStale(item: unknown): boolean | undefined {
  if (item === null || typeof item !== 'object') return undefined;
  try {
    const stale = (item as Record<string, unknown>)['stale'];
    if (stale === undefined) return false;
    return stale !== null && typeof stale === 'object' ? true : undefined;
  } catch {
    return undefined;
  }
}

/** One field of an item that may not be an object, or whose read may throw. */
function readField(item: unknown, key: string): unknown {
  try {
    return item !== null && typeof item === 'object'
      ? (item as Record<string, unknown>)[key]
      : undefined;
  } catch {
    return undefined;
  }
}
