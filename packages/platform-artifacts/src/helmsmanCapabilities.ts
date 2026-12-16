import {
  applyBundlePlacements,
  buildCoreToolSpec,
  bundleForOperation,
  bundlesForSurface,
  estimateToolSchemaTokens,
  isOperationComposed,
  isOpTaskOnlyOperation,
  withGuaranteedReadOps,
  type ComposedLanes,
  type DirectiveCapabilityDiscovery,
} from '@aflow/schemas';
import { CYBERNETIC_AGENTS } from './cyberneticAgents.js';
import { composeHelmsmanSurface, type HelmsmanSurface } from './helmsmanSurface.js';

export function resolveHelmsmanBaseSurface(
  lanes: ComposedLanes,
  discovery?: DirectiveCapabilityDiscovery,
  authored?: HelmsmanSurface,
): HelmsmanSurface {
  const config = CYBERNETIC_AGENTS.find((a) => a.flowId === 'cybernetic-helmsman')?.steps.find(
    (s) => s['operation'] === 'ai.agent.turn',
  )?.['config'] as
    | { catalog?: { coreOperations?: string[]; discovery?: { allowedOperationIds?: string[] } } }
    | undefined;
  const composed = composeHelmsmanSurface(
    authored ?? {
      coreOperations: config?.catalog?.coreOperations ?? [],
      promotableOperations: config?.catalog?.discovery?.allowedOperationIds ?? [],
    },
    lanes,
  );
  // An operator's ceiling replaces the preset wholesale and may name anything;
  // an op-task-only operation on it would be offered and then refused on call.
  return {
    coreOperations: [...new Set(composed.coreOperations)].filter(
      (id) => !isOpTaskOnlyOperation(id),
    ),
    promotableOperations: [
      ...new Set(discovery?.helmsmanOperations ?? composed.promotableOperations),
    ].filter((id) => isOperationComposed(id, lanes) && !isOpTaskOnlyOperation(id)),
  };
}

/**
 * Calls of one operation in the conversation's recent turns that pin it
 * (Plan 352 §3.1). One call is a single use, which the promoted record
 * already carries. A second call shows a tool the agent works with.
 */
export const HELMSMAN_COUNTED_PIN_MIN_CALLS = 2;

/**
 * The surface with every promotable operation the conversation called at
 * least `HELMSMAN_COUNTED_PIN_MIN_CALLS` times pinned beside the authored
 * floor, most-called first. An operation outside the promotable ceiling is
 * never pinned by count, so counts cannot widen what the agent may reach.
 * `countedOperations` names the pins a count added. The turn assembler admits
 * them only while the pinned tier has room, so an overflow trims them.
 *
 * The operator's placements apply before the count. A tool the operator
 * pinned is already pinned, so the budget never trims it, and it stays ahead
 * of the counted pins. Placement drops it from the ceiling, so a trimmed
 * operator pin would be unreachable.
 */
export function withCountedPins(
  surface: HelmsmanSurface,
  callCounts: ReadonlyMap<string, number>,
  discovery?: DirectiveCapabilityDiscovery,
): HelmsmanSurface & { countedOperations: string[] } {
  const promotable = new Set(surface.promotableOperations);
  const pinned = new Set([
    ...surface.coreOperations,
    ...applyBundlePlacements(
      surface.coreOperations,
      surface.promotableOperations,
      discovery?.bundlePlacements,
      discovery?.operationPlacements,
    ).coreOperations,
  ]);
  const counted = [...callCounts]
    .filter(
      ([id, calls]) =>
        calls >= HELMSMAN_COUNTED_PIN_MIN_CALLS && promotable.has(id) && !pinned.has(id),
    )
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([id]) => id);
  return {
    coreOperations: [...pinned, ...counted],
    promotableOperations: surface.promotableOperations,
    countedOperations: counted,
  };
}

export function estimateOperationTokens(operationId: string): number {
  const spec = buildCoreToolSpec(operationId);
  return spec ? estimateToolSchemaTokens(spec) : 0;
}

export function resolveHelmsmanCapabilities(
  lanes: ComposedLanes,
  discovery?: DirectiveCapabilityDiscovery,
) {
  const authored = resolveHelmsmanBaseSurface(lanes, discovery);
  const placed = applyBundlePlacements(
    authored.coreOperations,
    authored.promotableOperations,
    discovery?.bundlePlacements,
    discovery?.operationPlacements,
  );
  const coreOperations = withGuaranteedReadOps({
    coreOperations: placed.coreOperations,
  }).coreOperations;
  const authority = [...new Set([...authored.coreOperations, ...authored.promotableOperations])];
  const bundles = bundlesForSurface(authority).map((bundle) => {
    const operations = authority
      .filter((id) => bundleForOperation(id)?.id === bundle.id)
      .map((operationId) => ({
        operationId,
        tokens: estimateOperationTokens(operationId),
        defaultPinned: authored.coreOperations.includes(operationId),
      }));
    const pinned = operations.filter((op) => op.defaultPinned);
    const defaultPlacement =
      pinned.length === 0
        ? ('on_demand' as const)
        : pinned.length === operations.length
          ? ('always_on' as const)
          : ('mixed' as const);
    return {
      ...bundle,
      defaultPlacement,
      operations,
      operationCount: operations.length,
      alwaysOnTokens: operations.reduce((n, op) => n + op.tokens, 0),
      authoredPinnedCount: pinned.length,
      authoredPinnedTokens: pinned.reduce((n, op) => n + op.tokens, 0),
      ...(bundle.locked ? { lockedReason: bundle.locked.reason } : {}),
    };
  });
  return {
    ...placed,
    coreOperations,
    bundles,
    pinnedCount: coreOperations.length,
    pinnedTokens: coreOperations.reduce((n, id) => n + estimateOperationTokens(id), 0),
  };
}
