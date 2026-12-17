/**
 * A simulated broker, as a space binds it: an orders API with reads and
 * writes, an account API that only reads, and a search that posts and still
 * only reads. No credential, no network.
 */
import type { ApiEndpoint, IntegrationCapabilityGrant, TaskCapabilityGrant } from '@aflow/schemas';
import type { BridgeSurfaceInputs } from '../surface.js';

export const ORDERS_API = 'sim-orders';
export const ORDERS_BINDING = 'sim-orders-default';
export const ACCOUNT_API = 'sim-account';
export const ACCOUNT_BINDING = 'sim-account-default';

export const POST_ORDERS: ApiEndpoint = {
  endpointId: 'post_orders',
  name: 'Submit order',
  description: 'Submit one order.',
  method: 'POST',
  pathTemplate: '/v2/orders',
  params: [
    { name: 'symbol', location: 'body', required: true, schema: { type: 'string' } },
    { name: 'qty', location: 'body', required: true, schema: { type: 'string' } },
  ],
  tags: [],
};

export const GET_ORDER: ApiEndpoint = {
  endpointId: 'get_orders_order_id',
  name: 'Read order',
  description: 'Read one order by broker order id.',
  method: 'GET',
  pathTemplate: '/v2/orders/{order_id}',
  params: [{ name: 'order_id', location: 'path', required: true, schema: { type: 'string' } }],
  tags: [],
};

/** A POST the connector tiers as a read: it changes nothing. */
export const SEARCH_ORDERS: ApiEndpoint = {
  endpointId: 'search_orders',
  name: 'Search orders',
  description: 'Search orders by symbol.',
  method: 'POST',
  pathTemplate: '/v2/orders/search',
  params: [{ name: 'symbol', location: 'body', required: true, schema: { type: 'string' } }],
  tags: [],
  writeRiskTier: 'read',
};

/** A GET the connector tiers as a write: reading it starts something. */
export const GET_EXPORT: ApiEndpoint = {
  endpointId: 'get_export',
  name: 'Start an export',
  description: 'Starts an export and returns its id.',
  method: 'GET',
  pathTemplate: '/v2/export',
  params: [],
  tags: [],
  writeRiskTier: 'medium',
};

export const GET_ACCOUNT: ApiEndpoint = {
  endpointId: 'get_account',
  name: 'Read account',
  description: 'Read the account.',
  method: 'GET',
  pathTemplate: '/v2/account',
  params: [],
  tags: [],
};

export function inputs(overrides: Partial<BridgeSurfaceInputs> = {}): BridgeSurfaceInputs {
  return {
    definitions: new Map([
      [
        ORDERS_API,
        {
          apiId: ORDERS_API,
          name: 'Simulated orders',
          callMode: 'endpoint',
          endpoints: [POST_ORDERS, GET_ORDER, SEARCH_ORDERS, GET_EXPORT],
        },
      ],
      [
        ACCOUNT_API,
        {
          apiId: ACCOUNT_API,
          name: 'Simulated account',
          callMode: 'endpoint',
          endpoints: [GET_ACCOUNT],
        },
      ],
    ]),
    readyBindings: new Map([
      [ORDERS_BINDING, { apiId: ORDERS_API }],
      [ACCOUNT_BINDING, { apiId: ACCOUNT_API }],
    ]),
    knownBindings: new Set([ORDERS_BINDING, ACCOUNT_BINDING]),
    ...overrides,
  };
}

export function grant(
  overrides: Partial<IntegrationCapabilityGrant> &
    Pick<IntegrationCapabilityGrant, 'integrationId'>,
): IntegrationCapabilityGrant {
  const bindingId = overrides.integrationId === ORDERS_API ? ORDERS_BINDING : ACCOUNT_BINDING;
  return {
    capabilityId: bindingId,
    binding: { kind: 'binding', bindingId },
    sourceKind: 'api',
    toolNames: [],
    allTools: false,
    ...overrides,
  };
}

/** A read grant: an order read and a search on the orders API, and the account. */
export function capabilities(): TaskCapabilityGrant {
  return {
    operations: [],
    integrations: [
      grant({
        integrationId: ORDERS_API,
        toolNames: [{ toolName: 'get_orders_order_id' }, { toolName: 'search_orders' }],
      }),
      grant({ integrationId: ACCOUNT_API, toolNames: [{ toolName: 'get_account' }] }),
    ],
  };
}
