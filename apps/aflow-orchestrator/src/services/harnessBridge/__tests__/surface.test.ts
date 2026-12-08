/**
 * Contract (`docs/dev/harness-integration-bridge.md` §3.2 and §3.3, Plan 328
 * D4 and D5): a harness run's surface is derived from its grant and never
 * written by hand, it carries only endpoints that read, and it never exceeds
 * its caller's reach.
 *
 * The guard: the manifest the host reads for a surface equals what the two
 * functions that build an agent's grant tools produce for the same grant —
 * `mapGrantedEndpointsToToolSpecs` and, through it, `deriveEndpointToolSchema`.
 * An endpoint's schema tightened, or a grant narrowed, reaches the harness with
 * no edit here.
 */
import { describe, expect, it } from 'vitest';
import {
  deriveEndpointToolSchema,
  harnessBridgeManifest,
  HarnessBridgeManifestSchema,
  harnessBridgeToolName,
} from '@aflow/schemas';
import { mapGrantedEndpointsToToolSpecs } from '../../SessionOrchestrator/helpers/apiToolMapper.js';
import { deriveHarnessBridgeSurface } from '../surface.js';
import {
  ACCOUNT_API,
  ACCOUNT_BINDING,
  capabilities,
  GET_ACCOUNT,
  GET_EXPORT,
  GET_ORDER,
  grant,
  inputs,
  ORDERS_API,
  ORDERS_BINDING,
  POST_ORDERS,
  SEARCH_ORDERS,
} from './fixtures.js';

const inScope = (): null => null;

function surfaceOf(
  caps = capabilities(),
  scope: Parameters<typeof deriveHarnessBridgeSurface>[0]['scope'] = inScope,
) {
  const decision = deriveHarnessBridgeSurface({ capabilities: caps, inputs: inputs(), scope });
  if (!decision.allowed) throw new Error(decision.reason);
  if (decision.surface === null) throw new Error('no surface');
  return decision.surface;
}

describe('the bridge surface', () => {
  it('lists exactly what the agent-tool derivation produces for the grant', () => {
    const manifest = harnessBridgeManifest(surfaceOf());
    expect(HarnessBridgeManifestSchema.parse(manifest)).toEqual(manifest);

    const taken = new Set<string>();
    const expected = [
      {
        apiName: 'Simulated orders',
        endpoints: [POST_ORDERS, GET_ORDER, SEARCH_ORDERS, GET_EXPORT],
        api: ORDERS_API,
        binding: ORDERS_BINDING,
        granted: ['get_orders_order_id', 'search_orders'],
      },
      {
        apiName: 'Simulated account',
        endpoints: [GET_ACCOUNT],
        api: ACCOUNT_API,
        binding: ACCOUNT_BINDING,
        granted: ['get_account'],
      },
    ].flatMap(({ apiName, endpoints, api, binding, granted }) =>
      mapGrantedEndpointsToToolSpecs(apiName, endpoints, {
        capabilityId: binding,
        bindingId: binding,
        apiId: api,
        grantedEndpointIds: new Set(granted),
        allEndpoints: false,
        useQualifiedName: false,
      }).map((spec) => {
        const endpoint = endpoints.find((each) => each.endpointId === spec.apiMeta?.endpointId);
        if (endpoint === undefined) throw new Error('no endpoint');
        const name = harnessBridgeToolName(spec.callName ?? spec.toolId, spec.toolId, taken);
        taken.add(name);
        return {
          name,
          target: spec.toolId,
          description: spec.description ?? spec.name,
          inputSchema: deriveEndpointToolSchema(endpoint),
        };
      }),
    );
    expect(manifest.tools).toEqual(expected);
    expect(manifest.tools.map((tool) => tool.name)).toEqual([
      'sim-orders__get_orders_order_id',
      'sim-orders__search_orders',
      'sim-account__get_account',
    ]);
  });

  it('holds no tier, base URL or credential', () => {
    const text = JSON.stringify(harnessBridgeManifest(surfaceOf()));
    for (const secret of ['writeRiskTier', 'baseUrl', 'credential', 'auth', '"read"']) {
      expect(text).not.toContain(secret);
    }
  });

  it('gives no surface, and so no aflow server, to a run that names no integrations', () => {
    expect(
      deriveHarnessBridgeSurface({ capabilities: undefined, inputs: inputs(), scope: inScope }),
    ).toEqual({ allowed: true, surface: null });
  });

  it('takes the endpoints that read when a grant sets allTools, and only those', () => {
    const surface = surfaceOf({
      operations: [],
      integrations: [grant({ integrationId: ORDERS_API, allTools: true })],
    });
    expect(surface.entries.map((entry) => entry.endpointId)).toEqual([
      'get_orders_order_id',
      'search_orders',
    ]);
  });

  it.each([
    [
      'a write endpoint',
      {
        integrations: [
          grant({
            integrationId: ORDERS_API,
            toolNames: [{ toolName: 'get_orders_order_id' }, { toolName: 'post_orders' }],
          }),
        ],
      },
      '`post_orders`, which can change data',
    ],
    [
      'a GET the connector tiers as a write',
      {
        integrations: [
          grant({ integrationId: ORDERS_API, toolNames: [{ toolName: 'get_export' }] }),
        ],
      },
      '`get_export`, which can change data',
    ],
    [
      'allTools on an API with no endpoint that reads',
      {
        integrations: [grant({ integrationId: ACCOUNT_API, allTools: true })],
      },
      'declares no endpoint that only reads',
    ],
    [
      'a direct_url grant',
      { integrations: [grant({ integrationId: ORDERS_API, grantKind: 'direct_url' })] },
      'direct_url',
    ],
    [
      'an MCP grant',
      {
        integrations: [
          grant({ integrationId: ORDERS_API, sourceKind: 'mcp', toolNames: [{ toolName: 'x' }] }),
        ],
      },
      'MCP grant',
    ],
    ['operations', { operations: ['memory.store.get'] }, 'names operations'],
    [
      'a binding the space does not have',
      {
        integrations: [
          grant({
            integrationId: ORDERS_API,
            binding: { kind: 'binding', bindingId: 'elsewhere' },
            toolNames: [{ toolName: 'get_orders_order_id' }],
          }),
        ],
      },
      'does not have',
    ],
    [
      'an endpoint the API does not declare',
      {
        integrations: [
          grant({ integrationId: ORDERS_API, toolNames: [{ toolName: 'wire_funds' }] }),
        ],
      },
      '`wire_funds`',
    ],
    [
      'no endpoint at all',
      { integrations: [grant({ integrationId: ORDERS_API })] },
      'names no endpoint',
    ],
  ])('refuses the whole run for %s, naming the rule', (_name, caps, said) => {
    const decision = deriveHarnessBridgeSurface({
      capabilities: { operations: [], integrations: [], ...caps } as never,
      inputs: inputs({
        definitions: new Map([
          ...inputs().definitions,
          [
            ACCOUNT_API,
            { apiId: ACCOUNT_API, name: 'Simulated account', callMode: 'endpoint', endpoints: [] },
          ],
        ]),
      }),
      scope: inScope,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(said);
      expect(decision.reason).toContain('Nothing was checked out');
      expect(decision.reason).not.toContain('writeRiskTier');
    }
  });

  it("refuses a grant past the calling agent's own reach", () => {
    const decision = deriveHarnessBridgeSurface({
      capabilities: capabilities(),
      inputs: inputs(),
      scope: (integrationId, _binding, tool) =>
        integrationId === ORDERS_API && tool === 'search_orders' ? 'not_in_grant' : null,
    });
    expect(decision).toMatchObject({ allowed: false });
    if (!decision.allowed) expect(decision.reason).toContain('cannot reach');
  });

  it('refuses a disabled or out-of-space binding', () => {
    const decision = deriveHarnessBridgeSurface({
      capabilities: capabilities(),
      inputs: inputs({ readyBindings: new Map([[ACCOUNT_BINDING, { apiId: ACCOUNT_API }]]) }),
      scope: inScope,
    });
    expect(decision).toMatchObject({ allowed: false });
    if (!decision.allowed) expect(decision.reason).toContain('disabled or scoped away');
  });
});
