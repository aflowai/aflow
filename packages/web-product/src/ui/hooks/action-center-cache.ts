// React-free, so tests drive the cache rules through a bare QueryClient.
import { replaceEqualDeep } from '@tanstack/react-query';
import { ACTION_CENTER_LIST_LIMIT, ActionCenterItemSchema } from '@aflow/schemas';
import type { ActionCenterItem, WithheldActionCenterItem } from './use-action-center-types.js';

/*
 * The stream's snapshot holds what each Action Center source lists. Each
 * source caps its own read, so a source can still cut its share. The route's
 * limit does not cut the snapshot, as it can cut a REST read. "Whole" below
 * means only that: no cut at the route's limit.
 */

export interface ItemsPayload {
  items?: ActionCenterItem[];
  /** Items the server could not send as cards. The Action Center names them. */
  withheld?: WithheldActionCenterItem[];
  /**
   * The stream whose snapshot made the list whole, as `currentStream` in the
   * broker numbers it. Absent where the newest read was a REST read the route
   * may have cut.
   */
  wholeOn?: number;
}

export function isWhole(payload: ItemsPayload | undefined): boolean {
  return payload?.wholeOn !== undefined;
}

/** The snapshot's write. The route's limit has not cut it, so the list is whole. */
export function snapshotPayload(
  items: ActionCenterItem[],
  stream: number | null,
  withheld: readonly WithheldActionCenterItem[] = [],
): ItemsPayload {
  const base: ItemsPayload = withheld.length > 0 ? { items, withheld: [...withheld] } : { items };
  return stream === null ? base : { ...base, wholeOn: stream };
}

/**
 * The cached payload with its items replaced, keeping where the list came
 * from. The withheld list is kept unless the write names a new one.
 */
export function withItems(
  prev: ItemsPayload | undefined,
  items: ActionCenterItem[],
  withheld: readonly WithheldActionCenterItem[] | undefined = prev?.withheld,
): ItemsPayload {
  const base: ItemsPayload =
    withheld && withheld.length > 0 ? { items, withheld: [...withheld] } : { items };
  return prev?.wholeOn === undefined ? base : { ...base, wholeOn: prev.wholeOn };
}

/**
 * Whether a withheld entry can name this id. The server omits the id of an
 * item whose own id is over the item schema's ceiling, so a resolve of such an
 * id matches an id-less entry.
 */
function entryCanName(id: string): boolean {
  const { minLength, maxLength } = ActionCenterItemSchema.shape.id;
  return id.length >= (minLength ?? 0) && id.length <= (maxLength ?? Infinity);
}

function idlessKey(entry: WithheldActionCenterItem): string {
  return JSON.stringify([entry.kind, entry.reason]);
}

/**
 * The withheld list after a stream delta or a resolve. An id the delta serves
 * as a card, withholds again, or closes leaves the old list, and the delta's
 * own withheld entries join it. An id-less entry is keyed by its kind and
 * reason, so a delta that withholds it again replaces it. A resolve of an id
 * no entry can name drops one id-less entry, the oldest, because the resolve
 * does not say which one it closed.
 */
export function mergeWithheld(
  prev: readonly WithheldActionCenterItem[] | undefined,
  change: {
    served?: readonly ActionCenterItem[];
    withheld?: readonly WithheldActionCenterItem[];
    closedIds?: readonly string[];
  },
): WithheldActionCenterItem[] {
  const gone = new Set<string>();
  const goneIdless = new Set<string>();
  let idlessClosed = 0;
  for (const item of change.served ?? []) gone.add(item.id);
  for (const id of change.closedIds ?? []) {
    if (entryCanName(id)) gone.add(id);
    else idlessClosed += 1;
  }
  const incoming: WithheldActionCenterItem[] = [];
  for (const entry of change.withheld ?? []) {
    if (entry.id !== undefined) {
      gone.add(entry.id);
      incoming.push(entry);
    } else if (!goneIdless.has(idlessKey(entry))) {
      goneIdless.add(idlessKey(entry));
      incoming.push(entry);
    }
  }
  const kept = (prev ?? []).filter((entry) => {
    if (entry.id !== undefined) return !gone.has(entry.id);
    if (goneIdless.has(idlessKey(entry))) return false;
    if (idlessClosed > 0) {
      idlessClosed -= 1;
      return false;
    }
    return true;
  });
  return [...kept, ...incoming];
}

/**
 * A write without the flag over a whole list, such as a REST refetch. The
 * stream that sent the snapshot has delivered every change since, so while it
 * is still the stream in use the list stays whole. Otherwise the refetch is
 * the newest read and replaces the flag. That covers a stream that is down,
 * and a reconnected stream whose new snapshot has not yet landed. The flag also
 * drops where the write holds the route's limit and fewer items than the whole
 * list held, which says the route cut it.
 */
export function keepWhole(
  prev: ItemsPayload | undefined,
  next: ItemsPayload,
  stream: number | null,
): ItemsPayload {
  if (next.wholeOn !== undefined || prev?.wholeOn === undefined || prev.wholeOn !== stream) {
    return next;
  }
  const nextLength = next.items?.length ?? 0;
  const prevLength = prev.items?.length ?? 0;
  const knownCut = nextLength >= ACTION_CENTER_LIST_LIMIT && nextLength < prevLength;
  return knownCut ? next : { ...next, wholeOn: prev.wholeOn };
}

/**
 * The query's `structuralSharing`. TanStack runs it on every write to the key,
 * a fetch's result and `setQueryData` alike, so no write drops the flag past
 * `keepWhole`.
 */
export function itemsStructuralSharing(
  currentStream: () => number | null,
): (prev: unknown, next: unknown) => unknown {
  return (prev, next) =>
    replaceEqualDeep(
      prev,
      keepWhole(prev as ItemsPayload | undefined, next as ItemsPayload, currentStream()),
    );
}
