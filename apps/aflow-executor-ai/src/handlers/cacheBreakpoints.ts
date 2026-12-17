/**
 * Where assembly places cache breakpoints (Plan 352). Derived per request,
 * because only non-empty tiers ship and only stored history is a stable
 * prefix, so fixed positions would mark a message that moves turn to turn.
 */
import type { AiMessageAtomV1 } from '@aflow/schemas';
import type { renderSystemContextTiers } from './contextTiers.js';

/** The breakpoint positions an assembled request carries. */
export interface CacheBreakpointPositions {
  /**
   * The counts of leading system blocks that end a cached tier: the prompt
   * with the stable tier, then the run-stable tier, without repeats. Derived,
   * because only non-empty tiers ship, so a fixed count would mark a history
   * message on a turn that emits fewer.
   */
  cacheTierEnds: number[];
  /**
   * Index in `messages` of the last message of stored history that no message
   * of this turn precedes. Absent when no such message exists.
   */
  storedHistoryEndIndex?: number;
}

/**
 * The counts of leading system blocks that end a cached tier: the prompt with
 * the stable tier, then the run-stable tier, without repeats.
 */
export function cacheTierEndsFor(tiers: ReturnType<typeof renderSystemContextTiers>): number[] {
  const stableBlockCount = 1 + tiers.filter((tier) => tier.tier === 'stable').length;
  return [...new Set([stableBlockCount, 1 + tiers.length])];
}

/**
 * The index in `messages` of the last stored-history message that no message
 * of this turn precedes, before any active-memory pair is inserted.
 * `atomsAsSent` keeps one message per atom, so the committed atoms lead
 * history. An interrupted attempt of this turn may have committed its
 * inputs, and those belong to the moving tail.
 */
export function storedHistoryEndFor(
  systemMessageCount: number,
  committedAtoms: readonly AiMessageAtomV1[],
  turn: number | undefined,
): number {
  let storedPrefixAtoms = 0;
  for (const atom of committedAtoms) {
    if (turn !== undefined && atom.turnNumber !== undefined && atom.turnNumber >= turn) break;
    storedPrefixAtoms++;
  }
  return systemMessageCount + storedPrefixAtoms - 1;
}
