/**
 * The surface a harness run's bridge offers (`docs/dev/harness-integration-
 * bridge.md` §3.2 and §3.3, Plan 328 D4 and D5): the granted endpoints of its
 * `capabilities.integrations`, each as the tool an agent's grant would make of
 * it. Derived, never written by hand. The tool's schema and description come
 * from `mapGrantedEndpointsToToolSpecs`, which builds an agent's grant tools,
 * and so from `deriveEndpointToolSchema`.
 *
 * An endpoint that writes is carried as one that reads is. The surface judges
 * reach, never risk: each write is judged when it is called, by the gates an
 * agent's write passes, the API executor's write gate among them.
 */
import {
  type ApiEndpoint,
  type HarnessBridgeSurface,
  type HarnessBridgeSurfaceEntry,
  harnessBridgeToolName,
  type IntegrationCapabilityGrant,
  type TaskCapabilityGrant,
} from '@aflow/schemas';
import { mapGrantedEndpointsToToolSpecs } from '../SessionOrchestrator/helpers/apiToolMapper.js';

/** An API definition as the surface reads it. */
export interface BridgeApiDefinition {
  readonly apiId: string;
  readonly name: string;
  readonly callMode: string;
  readonly endpoints: readonly ApiEndpoint[];
}

/** What the derivation needs from the space, loaded once per harness step. */
export interface BridgeSurfaceInputs {
  readonly definitions: ReadonlyMap<string, BridgeApiDefinition>;
  /** Each binding in the space that is enabled and in scope, by id, with its API. */
  readonly readyBindings: ReadonlyMap<string, { readonly apiId: string }>;
  /** Each binding in the space, ready or not, by id. */
  readonly knownBindings: ReadonlySet<string>;
}

/**
 * What one integration grant reaches: every endpoint it names, or every
 * endpoint of the API where it sets `allTools`.
 */
export interface BridgeGrantReach {
  readonly allTools: boolean;
  readonly toolNames: readonly string[];
}

/**
 * Whether the run's caller may grant one tool. Null when it may, else the
 * clause that completes "reaches `api/endpoint`, which …". For a run an agent
 * called, the agent's discovery scope answers. For a run its own flow started,
 * the flow's `harnessIntegrations` answers. `grant` is the whole grant the tool
 * belongs to, so a refusal can name a remedy that admits all of it.
 */
export type BridgeScopeCheck = (
  integrationId: string,
  bindingId: string,
  toolName: string,
  grant: BridgeGrantReach,
) => string | null;

export type BridgeSurfaceDecision =
  | { readonly allowed: true; readonly surface: HarnessBridgeSurface | null }
  | { readonly allowed: false; readonly reason: string };

/** The grant's integrations and operations. Both empty means the run has no bridge. */
export function bridgeGrantsOf(capabilities: TaskCapabilityGrant | undefined): {
  readonly integrations: readonly IntegrationCapabilityGrant[];
  readonly operations: readonly string[];
} {
  return {
    integrations: capabilities?.integrations ?? [],
    operations: [
      ...(capabilities?.operations ?? []),
      ...(capabilities?.promotable?.operations ?? []),
    ],
  };
}

function refuse(
  grant: IntegrationCapabilityGrant | undefined,
  rule: string,
): BridgeSurfaceDecision {
  const named = grant === undefined ? '' : `the grant \`${grant.capabilityId}\` `;
  return {
    allowed: false,
    reason:
      `host.harness.run with \`capabilities\` is not authorized: ${named}${rule} ` +
      'Nothing was checked out. Send the run again without that grant, or with one the rule admits.',
  };
}

/**
 * Judge a run's integration grants and derive its surface. Refuses the whole
 * run on the first rule a grant fails, naming the grant and the rule, as
 * `decideHarnessBrowserGating` words its own.
 */
export function deriveHarnessBridgeSurface(args: {
  readonly capabilities: TaskCapabilityGrant | undefined;
  readonly inputs: BridgeSurfaceInputs;
  readonly scope: BridgeScopeCheck;
}): BridgeSurfaceDecision {
  const { integrations, operations } = bridgeGrantsOf(args.capabilities);
  if (operations.length > 0) {
    return refuse(
      undefined,
      `names operations (${operations.join(', ')}), and a harness's \`aflow\` server carries ` +
        'bound API endpoints only.',
    );
  }
  if (integrations.length === 0) return { allowed: true, surface: null };

  // A binding granted twice for one API is named by its capability, as an
  // agent's grant tools are.
  const grantsPerApi = new Map<string, number>();
  for (const grant of integrations) {
    grantsPerApi.set(grant.integrationId, (grantsPerApi.get(grant.integrationId) ?? 0) + 1);
  }

  const entries: HarnessBridgeSurfaceEntry[] = [];
  const taken = new Set<string>();
  for (const grant of integrations) {
    if (grant.sourceKind !== 'api') {
      return refuse(grant, 'is an MCP grant, and a harness bridge carries API endpoints only.');
    }
    if ((grant.grantKind ?? 'endpoint_tools') !== 'endpoint_tools') {
      return refuse(
        grant,
        'is a `direct_url` grant. A direct-URL call is never asked for approval, so the bridge ' +
          'does not carry one.',
      );
    }
    if (grant.binding.kind !== 'binding') {
      return refuse(grant, 'names no binding. A harness grant names its binding by id.');
    }
    const bindingId = grant.binding.bindingId;
    if (!grant.allTools && grant.toolNames.length === 0) {
      return refuse(grant, 'names no endpoint in `toolNames` and does not set `allTools`.');
    }
    const ready = args.inputs.readyBindings.get(bindingId);
    if (ready === undefined) {
      return refuse(
        grant,
        args.inputs.knownBindings.has(bindingId)
          ? `names binding \`${bindingId}\`, which is disabled or scoped away from this space.`
          : `names binding \`${bindingId}\`, which this space does not have.`,
      );
    }
    if (ready.apiId !== grant.integrationId) {
      return refuse(
        grant,
        `names binding \`${bindingId}\` for \`${grant.integrationId}\`, and that binding is ` +
          `bound to \`${ready.apiId}\`.`,
      );
    }
    const definition = args.inputs.definitions.get(grant.integrationId);
    if (definition === undefined) {
      return refuse(grant, `names API \`${grant.integrationId}\`, which this space does not have.`);
    }
    if (definition.callMode === 'direct_url') {
      return refuse(
        grant,
        `names \`${grant.integrationId}\`, a direct-URL API, and the bridge does not carry one.`,
      );
    }
    const byId = new Map(definition.endpoints.map((endpoint) => [endpoint.endpointId, endpoint]));
    const named = [...new Set(grant.toolNames.map((tool) => tool.toolName))];
    const missing = named.filter((name) => !byId.has(name));
    if (missing.length > 0) {
      return refuse(
        grant,
        `names ${missing.map((name) => `\`${name}\``).join(', ')}, which \`${grant.integrationId}\` ` +
          'does not declare.',
      );
    }
    const endpointIds = grant.allTools
      ? definition.endpoints.map((endpoint) => endpoint.endpointId)
      : named;
    if (endpointIds.length === 0) {
      return refuse(
        grant,
        `sets \`allTools\` on \`${grant.integrationId}\`, which declares no endpoint.`,
      );
    }
    const reach: BridgeGrantReach = { allTools: grant.allTools, toolNames: endpointIds };
    for (const endpointId of endpointIds) {
      const outOfScope = args.scope(grant.integrationId, bindingId, endpointId, reach);
      if (outOfScope !== null) {
        return refuse(
          grant,
          `reaches \`${grant.integrationId}/${endpointId}\`, which ${outOfScope}`,
        );
      }
    }

    const specs = mapGrantedEndpointsToToolSpecs(definition.name, [...definition.endpoints], {
      capabilityId: grant.capabilityId,
      bindingId,
      apiId: grant.integrationId,
      grantedEndpointIds: new Set(endpointIds),
      allEndpoints: false,
      useQualifiedName: (grantsPerApi.get(grant.integrationId) ?? 0) > 1,
    });
    for (const spec of specs) {
      const endpointId = spec.apiMeta?.endpointId ?? '';
      const endpoint = byId.get(endpointId);
      if (endpoint === undefined) continue;
      const name = harnessBridgeToolName(spec.callName ?? spec.toolId, spec.toolId, taken);
      taken.add(name);
      entries.push({
        name,
        target: spec.toolId,
        description: spec.description ?? spec.name,
        inputSchema: spec.inputSchema,
        apiId: grant.integrationId,
        endpointId,
        bindingId,
        capabilityId: grant.capabilityId,
        method: endpoint.method.toUpperCase(),
      });
    }
  }
  return { allowed: true, surface: { entries } };
}
