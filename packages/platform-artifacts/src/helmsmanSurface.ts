/**
 * The Helmsman's tool surface, composed for the edition the process runs as.
 *
 * Every edition pins the same basics (Plan 352 §3.1), so the edition decides
 * only which lanes exist. The machine reads, the harness and the browser are on
 * demand like every other operation: the awareness block names each id, so one
 * promotion reaches any of them. An operator pins one per space in Space Settings.
 *
 * Helmsman steers and executes only to check, and that rule is carried by each
 * operation's usage hints rather than by taking the operation away: the write,
 * patch and shell operations stay promotable, each naming its boundary and the
 * hand-off past it. An operator who wants a Helmsman that never writes removes
 * them through the space's `capabilityDiscovery.helmsmanOperations` ceiling,
 * which already replaces the promotable set per space.
 */
import { isOperationComposed, type ComposedLanes } from '@aflow/schemas';

export interface HelmsmanSurface {
  /** The every-turn set. */
  coreOperations: string[];
  /** The discovery ceiling — findable and promotable at runtime. */
  promotableOperations: string[];
}

/**
 * Compose the Helmsman's two tiers from the authored defaults and the edition.
 *
 * Both tiers lose every operation whose lane the edition does not compose, so
 * the every-turn awareness names nothing that search and promotion would hide.
 * Pure and order-preserving: an edition composing every lane the registry
 * names gets back exactly what it was given.
 */
export function composeHelmsmanSurface(
  authored: {
    readonly coreOperations: readonly string[];
    readonly promotableOperations: readonly string[];
  },
  lanes: ComposedLanes,
): HelmsmanSurface {
  return {
    coreOperations: authored.coreOperations.filter((op) => isOperationComposed(op, lanes)),
    promotableOperations: authored.promotableOperations.filter((op) =>
      isOperationComposed(op, lanes),
    ),
  };
}
