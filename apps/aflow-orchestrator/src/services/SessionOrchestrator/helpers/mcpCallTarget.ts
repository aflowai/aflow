import { PINNED_CONNECTION_TOOLS_VAR } from './pinnedConnectionTools.js';
import { LOCAL_MCP_TOOLS_VAR } from './turnToolSurface.js';

/** Every runtime variable that caches MCP tool specs a turn may have offered. */
const MCP_SPEC_VARS = [
  LOCAL_MCP_TOOLS_VAR,
  'ai.agent._grantMcpToolSpecs',
  PINNED_CONNECTION_TOOLS_VAR,
  'ai.agent._coreMcpToolSpecs',
  'ai.agent._discoveredMcpToolSpecs',
] as const;

export interface McpCallTarget {
  serverId: string;
  toolName: string;
  bindingId?: string;
  /** Set when the server runs on the operator's machine. */
  hostBindingId?: string;
  opTaskOnly: boolean;
}

/**
 * Where a call to an MCP tool on the surface goes: the server, the binding
 * and the tool, read from the spec that put the tool on the surface. A held
 * tool and a promoted one resolve the same way.
 */
export function resolveMcpCallTarget(
  toolId: string,
  variables: Record<string, unknown>,
): McpCallTarget {
  const body = toolId.slice('mcp:'.length);
  const slashIdx = body.indexOf('/');
  const toolName = slashIdx >= 0 ? body.slice(slashIdx + 1) : '';

  const specs: Array<Record<string, unknown>> = [];
  for (const key of MCP_SPEC_VARS) {
    const entry = variables[key] as { ref?: { kind: string; value?: unknown } } | undefined;
    if (entry?.ref?.kind === 'inline' && Array.isArray(entry.ref.value))
      specs.push(...(entry.ref.value as Array<Record<string, unknown>>));
  }
  const spec = specs.find((s) => s['toolId'] === toolId);

  let serverId = '';
  let bindingId: string | undefined;
  let hostBindingId: string | undefined;
  let opTaskOnly = false;
  if (spec && typeof spec['mcpMeta'] === 'object' && spec['mcpMeta']) {
    const meta = spec['mcpMeta'] as Record<string, unknown>;
    if (typeof meta['serverId'] === 'string') serverId = meta['serverId'];
    if (typeof meta['bindingId'] === 'string') bindingId = meta['bindingId'];
    if (typeof meta['hostBindingId'] === 'string') hostBindingId = meta['hostBindingId'];
    const gov = spec['governance'] as Record<string, unknown> | undefined;
    if (gov?.['opTaskOnly'] === true) opTaskOnly = true;
  }
  // No spec (a stale cache) falls back to the toolId prefix. The executor
  // still resolves the server through its tenant-loaded binding store.
  if (!serverId) serverId = slashIdx >= 0 ? body.slice(0, slashIdx) : body;

  return {
    serverId,
    toolName,
    ...(bindingId ? { bindingId } : {}),
    ...(hostBindingId ? { hostBindingId } : {}),
    opTaskOnly,
  };
}
