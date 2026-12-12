// React-free, so tests drive the cache rules through a bare QueryClient.
import { replaceEqualDeep } from '@tanstack/react-query';
import {
  ACTION_CENTER_LIST_LIMIT,
  actionCenterIdKey,
  actionCenterItemIdFits,
  type WithheldActionCenterItem,
} from '@aflow/schemas';
import type { ActionCenterItem } from './use-action-center-types.js';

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
 * The key a withheld entry for this id carries. The server omits the id of an
 * item whose own id the item schema cannot carry and sends its `idKey` instead.
 */
function keyOfId(id: string): string {
  return actionCenterItemIdFits(id) ? `id:${id}` : `idKey:${actionCenterIdKey(id)}`;
}

/**
 * An entry with neither field is keyed by its kind and reason, and an entry
 * without a kind shares one slot. A delta's entries replace the earlier ones
 * under the same key, so a repeated delta cannot grow the list.
 */
function keyOfEntry(entry: WithheldActionCenterItem): string {
  if (entry.id !== undefined) return `id:${entry.id}`;
  if (entry.idKey !== undefined) return `idKey:${entry.idKey}`;
  if (entry.kind !== undefined) return `shape:${JSON.stringify([entry.kind, entry.reason])}`;
  return 'unidentified';
}

function namesItem(key: string): boolean {
  return key.startsWith('id:') || key.startsWith('idKey:');
}

/**
 * The withheld list after a stream delta or a resolve. An item the delta
 * serves as a card, withholds again, or closes leaves the old list, and the
 * delta's own withheld entries join it. An entry names its item by `id`, or by
 * `idKey` where the id is over its ceiling, so each item keeps one entry.
 *
 * The server withholds an item without either field only where its id is not
 * a string. The stream closes that item under the same id, and an absent id
 * arrives as null. Such a close drops every entry without either field, since
 * none of them says which item it was.
 */
export function mergeWithheld(
  prev: readonly WithheldActionCenterItem[] | undefined,
  change: {
    served?: readonly ActionCenterItem[];
    withheld?: readonly WithheldActionCenterItem[];
    closedIds?: readonly unknown[];
  },
): WithheldActionCenterItem[] {
  const gone = new Set<string>();
  let namelessGone = false;
  for (const item of change.served ?? []) {
    if (typeof item.id === 'string') gone.add(keyOfId(item.id));
  }
  for (const id of change.closedIds ?? []) {
    if (typeof id === 'string') gone.add(keyOfId(id));
    else namelessGone = true;
  }
  const incoming = new Map<string, WithheldActionCenterItem[]>();
  for (const entry of change.withheld ?? []) {
    const key = keyOfEntry(entry);
    gone.add(key);
    const group = incoming.get(key);
    // Two entries without an id in one delta are two items, so both count.
    if (group && !namesItem(key)) group.push(entry);
    else incoming.set(key, [entry]);
  }
  const kept = (prev ?? []).filter((entry) => {
    const key = keyOfEntry(entry);
    return !gone.has(key) && !(namelessGone && !namesItem(key));
  });
  return [...kept, ...[...incoming.values()].flat()];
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
