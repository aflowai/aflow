/**
 * The on-demand half of a core MCP agent's surface (Plan 324 D8).
 *
 * An agent's `coreMcpServers` are held on every turn. The space's other
 * enabled MCP bindings stay off the surface until the agent promotes one of
 * their tools. This module reads those bindings, so the turn can offer the
 * search and promote tools and name what they reach.
 */
import type { CatalogConfig, TenantId } from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';
import type { DiscoveryScope } from './agentTurn.js';
import { readIntegrations } from './integrationReader.js';
import { buildIntegrationScopeFilter } from './integrationScope.js';

export const ON_DEMAND_MCP_VAR = 'ai.agent._onDemandMcpBindings';
const ON_DEMAND_MCP_CACHE_TTL_MS = 60_000;
/** How many tool names the awareness block lists for one binding. */
export const ON_DEMAND_MCP_TOOL_NAMES_LISTED = 40;

const CATALOG_SEARCH = 'catalog.tool.search';
const CATALOG_PROMOTE = 'catalog.tool.promote';

export interface OnDemandMcpBinding {
  serverId: string;
  bindingId: string;
  name: string;
  description?: string;
  tools: Array<{ toolName: string; toolId: string }>;
}

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

/**
 * The enabled, ready MCP bindings this agent may promote from, less the ones
 * it holds. Empty unless the scope names held servers and opens MCP
 * integrations. A failed read leaves the turn without the on-demand tier
 * rather than failing it, because the held tier still works.
 */
export async function resolveOnDemandMcpBindings(
  tenantId: string,
  spaceId: string | undefined,
  runtimeState: RuntimeState,
  scope: DiscoveryScope | undefined,
): Promise<OnDemandMcpBinding[]> {
  const held = scope?.heldMcpServerIds ?? [];
  if (!spaceId || held.length === 0) return [];
  const filter = buildIntegrationScopeFilter(scope, false, true);
  if (filter.allowed?.length === 0) return [];

  const cached = runtimeState.variables[ON_DEMAND_MCP_VAR] as
    { ref?: { kind: string; value?: unknown }; cachedAtMs?: number } | undefined;
  if (
    cached?.cachedAtMs != null &&
    Date.now() - cached.cachedAtMs < ON_DEMAND_MCP_CACHE_TTL_MS &&
    cached.ref?.kind === 'inline' &&
    Array.isArray(cached.ref.value)
  ) {
    return cached.ref.value as OnDemandMcpBinding[];
  }

  let bindings: OnDemandMcpBinding[];
  try {
    const { tools, descriptors } = await readIntegrations(tenantId as TenantId, spaceId, filter);
    bindings = groupOnDemandBindings(tools, descriptors, held);
  } catch (err) {
    getOrchestratorLogger().warn('[agentTurn] on-demand MCP bindings could not be read', {
      tenantId,
      spaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
  runtimeState.variables[ON_DEMAND_MCP_VAR] = {
    ref: { kind: 'inline', value: bindings },
    cachedAtMs: Date.now(),
  };
  return bindings;
}

/** Group bound MCP tools by binding, leaving out held servers and task-only tools. */
export function groupOnDemandBindings(
  tools: Awaited<ReturnType<typeof readIntegrations>>['tools'],
  descriptors: Awaited<ReturnType<typeof readIntegrations>>['descriptors'],
  heldServerIds: readonly string[],
): OnDemandMcpBinding[] {
  const held = new Set(heldServerIds);
  const byBinding = new Map<string, OnDemandMcpBinding>();
  for (const tool of tools) {
    if (tool.sourceKind !== 'mcp' || held.has(tool.integrationId) || tool.opTaskOnly) continue;
    let binding = byBinding.get(tool.bindingId);
    if (!binding) {
      const descriptor = descriptors.find(
        (d) => d.sourceKind === 'mcp' && d.bindingId === tool.bindingId,
      );
      binding = {
        serverId: tool.integrationId,
        bindingId: tool.bindingId,
        name: descriptor?.name ?? tool.integrationId,
        ...(descriptor?.description ? { description: descriptor.description } : {}),
        tools: [],
      };
      byBinding.set(tool.bindingId, binding);
    }
    binding.tools.push({ toolName: tool.toolName, toolId: tool.toolId });
  }
  return [...byBinding.values()];
}

/**
 * Give an agent with on-demand MCP bindings the two tools that reach them.
 * `added` names the ones the agent did not author. Their reach is MCP only,
 * and they sit outside the pinned tool cap with the held servers they serve.
 */
export function withOnDemandPromotion(catalogConfig: CatalogConfig): {
  catalogConfig: CatalogConfig;
  added: string[];
} {
  const ops = catalogConfig.coreOperations ?? [];
  const added = [CATALOG_SEARCH, CATALOG_PROMOTE].filter((op) => !ops.includes(op));
  if (added.length === 0) return { catalogConfig, added };
  return { catalogConfig: { ...catalogConfig, coreOperations: [...ops, ...added] }, added };
}

/**
 * The awareness block naming each on-demand binding and its tools. The
 * agent cannot call these until it promotes them, and without the names it
 * has no reason to search.
 */
export function buildOnDemandMcpAwareness(bindings: readonly OnDemandMcpBinding[]): string {
  if (bindings.length === 0) return '';
  const lines = bindings.map((b) => {
    const names = b.tools.slice(0, ON_DEMAND_MCP_TOOL_NAMES_LISTED).map((t) => t.toolName);
    const more = b.tools.length - names.length;
    const about = b.description ? ` — ${b.description.split('\n')[0]!.slice(0, 140)}` : '';
    return (
      `- ${b.bindingId}${about} (${String(b.tools.length)} tools, toolId ` +
      `\`mcp:${b.bindingId}/<tool>\`): ${names.join(', ')}` +
      (more > 0 ? `, and ${String(more)} more` : '')
    );
  });
  return (
    '## On-demand MCP tools\n\n' +
    'These MCP bindings are enabled in this space but not loaded on your turn. ' +
    'To call one of their tools, pass its toolId to `catalog.tool.promote`. ' +
    'It becomes callable on your next turn. ' +
    '`catalog.tool.search` with `sources: ["mcp"]` finds a tool by what it does.\n\n' +
    lines.join('\n')
  );
}
