import {
  AGENT_LINK_ASK_OPERATION_ID,
  buildVirtualToolSpec,
  type AgentToolSpec,
  type IntegrationToolDescriptor,
} from '@aflow/schemas';

/**
 * Where a promoted link's tool spec is cached, as `_discoveredApiToolSpecs` is
 * for an API tool. The surface reads it each turn, and the lowering recovers
 * the call's half from the tool id it names.
 */
export const DISCOVERED_AGENT_LINK_TOOL_SPECS_VAR = 'ai.agent._discoveredAgentLinkToolSpecs';

/** The one tool of a live link, as promotion caches it (Plan 351 D7). */
export function buildAgentLinkToolSpec(desc: IntegrationToolDescriptor): AgentToolSpec {
  return buildVirtualToolSpec({
    operationId: desc.toolId,
    stepType: 'agent',
    name: desc.name,
    description: desc.description,
    inputSchema: desc.inputSchema,
    source: 'discovered',
    lowering: 'agent_link',
    callName: desc.callName,
  });
}

export function readDiscoveredAgentLinkToolSpecs(
  variables: Record<string, unknown>,
): AgentToolSpec[] | undefined {
  const cached = variables[DISCOVERED_AGENT_LINK_TOOL_SPECS_VAR] as
    { ref?: { kind: string; value?: unknown } } | undefined;
  if (cached?.ref?.kind !== 'inline' || !Array.isArray(cached.ref.value)) return undefined;
  return cached.ref.value.length > 0 ? (cached.ref.value as AgentToolSpec[]) : undefined;
}

export { AGENT_LINK_ASK_OPERATION_ID };
