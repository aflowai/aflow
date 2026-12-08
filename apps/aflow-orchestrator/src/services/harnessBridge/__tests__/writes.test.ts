/**
 * Contract (`docs/dev/harness-integration-bridge.md` §3.4, §5 and §9, Plan 328
 * D3): a harness's bridged write is judged as an agent's write is.
 *
 * The surface carries a granted write as the agent's grant tool it would be.
 * The call lowers to the child an agent's call becomes, and the run's grant
 * judges the two alike. A guardrail block refuses it with the rails' words. A
 * write the API executor's write gate holds for an operator is refused with
 * the gate's reason, never its tier. The Trading Joe paper order of §9 runs
 * this path on the bundle's own Alpaca definitions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import {
  bindHarnessBridge,
  getSessionState,
  getStepState,
  harnessBridgeTokenHash,
  mintHarnessBridgeToken,
  readHarnessBridgeCallRecord,
  setSessionState,
  setStepState,
  type SessionHotState,
  type StepHotState,
} from '@aflow/redis';
import {
  type ApiWriteApprovalRequestPayload,
  type HarnessBridgeCallMessage,
  type HarnessBridgeSurface,
  HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL,
  type RunAccessGrant,
  type StepDefinition,
  type SystemRole,
  type TaskCapabilityGrant,
} from '@aflow/schemas';
import { synthesizeEndpoints } from '@aflow/cybernetic-runtime';
import { getSkillBundleEntry } from '@aflow/platform-artifacts';

vi.mock('../../SessionOrchestrator/helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: vi.fn(async () => ({
    flowId: 'helmsman',
    flowVersion: '1',
    steps: [],
    metadata: { name: 'h', description: '' },
  })),
}));

import { GuardrailBlockedError } from '../../GuardrailGate/index.js';
import { decideStepGrant } from '../../gates/decideStepGating.js';
import { lowerIntegrationToolCall } from '../../SessionOrchestrator/helpers/lowerIntegrationToolCall.js';
import { mapGrantedEndpointsToToolSpecs } from '../../SessionOrchestrator/helpers/apiToolMapper.js';
import {
  applyBridgeCallPaused,
  applyBridgeCallSucceeded,
  bridgeArgumentIssues,
  bridgeChildOf,
  createHandleHarnessBridgeCall,
  dynamicStepOf,
} from '../calls.js';
import { type BridgeSurfaceInputs, deriveHarnessBridgeSurface } from '../surface.js';
import { grant, inputs, ORDERS_API, ORDERS_BINDING, POST_ORDERS } from './fixtures.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SPACE = '5923f154-23a9-45ff-8c6c-020a6c919637';
const SESSION = '33333333-3333-4333-9333-333333333333';
const HARNESS = '44444444-4444-4444-9444-000000000001';
const CHILD = '55555555-5555-4555-9555-000000000001';
const ORDER = {
  symbol: 'AAPL',
  qty: '1',
  side: 'buy',
  type: 'limit',
  time_in_force: 'day',
  limit_price: '1.00',
  client_order_id: 'gap-a-proof-0001',
};

let redis: RedisType;
let token: string;
const scheduled: Array<Record<string, unknown>> = [];

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

const payloadStore = {
  retrieve: vi.fn(async (ref: string) =>
    ref.startsWith('inline:')
      ? (JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8')) as unknown)
      : null,
  ),
};

function runGrant(
  groups: Array<{ capabilityGroupId: string; accessMode: 'read' | 'write' }>,
): RunAccessGrant {
  return {
    spaceId: SPACE,
    accessLevel: 'write',
    grantedToUserId: '00000000-0000-0000-0000-000000000002',
    tenantRole: 'member',
    spaceRole: 'editor',
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    capabilities: {
      allowedCapabilities: groups,
      deniedCapabilities: [],
      allowedRiskModifiers: ['external_side_effect'] as never,
      deniedRiskModifiers: [],
      allowPrivileged: false,
    },
    grantReason: 'start',
    resourceScopes: [],
  };
}

function session(): SessionHotState {
  return {
    sessionId: SESSION,
    tenantId: TENANT,
    spaceId: SPACE,
    target: { kind: 'platform-role', systemRole: 'helmsman' as SystemRole },
    agentVersion: '1',
    status: 'RUNNING',
    createdAt: 1_000,
    lastUpdatedAt: 1_000,
    currentStepId: 'run_harness',
    currentStepExecutionId: HARNESS,
    runtimeState: { schemaVersion: 1, variables: {}, version: 0, updatedAtMs: 1_000 },
  };
}

function step(
  overrides: Partial<StepHotState> & Pick<StepHotState, 'stepExecutionId'>,
): StepHotState {
  return {
    tenantId: TENANT,
    sessionId: SESSION,
    stepId: 'run_harness',
    stepType: 'host',
    operationId: 'host.harness.run',
    attempt: 1,
    status: 'STARTED',
    scheduledAt: 1_000,
    inputRef: 'inline:e30=',
    idempotencyKey: `${SESSION}:${HARNESS}:1`,
    traceId: 'trace-1',
    ...overrides,
  };
}

function bindings(schedule?: () => Promise<string>) {
  return {
    deps: { redis, payloadStore, db: {} },
    scheduleStep: vi.fn(async (params: Record<string, unknown>) => {
      scheduled.push(params);
      return schedule !== undefined ? await schedule() : CHILD;
    }),
  } as never;
}

function surfaceOf(
  capabilities: TaskCapabilityGrant,
  surfaceInputs: BridgeSurfaceInputs = inputs(),
): HarnessBridgeSurface {
  const decision = deriveHarnessBridgeSurface({
    capabilities,
    inputs: surfaceInputs,
    scope: () => null,
  });
  if (!decision.allowed) throw new Error(decision.reason);
  if (decision.surface === null) throw new Error('no surface');
  return decision.surface;
}

const orderGrant = (): TaskCapabilityGrant => ({
  operations: [],
  integrations: [grant({ integrationId: ORDERS_API, toolNames: [{ toolName: 'post_orders' }] })],
});

async function bind(surface: HarnessBridgeSurface): Promise<void> {
  await bindHarnessBridge(redis, TENANT, HARNESS, {
    tokenHash: harnessBridgeTokenHash(token),
    sessionId: SESSION,
    spaceId: SPACE,
    harnessStepId: 'run_harness',
    surface,
  });
}

function orderCall(overrides: Partial<HarnessBridgeCallMessage> = {}): HarnessBridgeCallMessage {
  return {
    kind: 'harness_bridge_call',
    messageVersion: 1,
    tenantId: TENANT as never,
    sessionId: SESSION as never,
    harnessStepExecutionId: HARNESS as never,
    callId: 'hbc_placeorder1',
    token,
    tool: 'sim-orders__post_orders',
    target: `api:${ORDERS_BINDING}/post_orders`,
    argumentsRef: inline({ body: { symbol: 'AAPL', qty: '1' } }),
    sentAtMs: 2_000,
    ...overrides,
  };
}

/** Sends the call, then gives its child the state `scheduleStep` would. */
async function scheduleChild(message = orderCall()) {
  await createHandleHarnessBridgeCall(bindings())(message);
  const params = scheduled.at(-1);
  if (params === undefined) throw new Error('nothing scheduled');
  const stepDef = dynamicStepOf(
    await getSessionState(redis, TENANT, SESSION),
    String(params['stepId']),
  );
  await setStepState(
    redis,
    step({
      stepExecutionId: CHILD,
      stepId: String(params['stepId']),
      stepType: 'api',
      operationId: 'api.http.call',
      inputRef: String(params['inputRef']),
      parentStepExecutionId: HARNESS,
    }),
  );
  const bridge = bridgeChildOf(stepDef);
  if (stepDef === undefined || bridge === null) throw new Error('no bridged child');
  return {
    stepDef,
    inputRef: String(params['inputRef']),
    bridge,
    result: {
      tenantId: TENANT,
      sessionId: SESSION,
      stepId: stepDef.stepId,
      stepExecutionId: CHILD,
      stepType: 'api',
      operationId: 'api.http.call',
      attempt: 1,
    },
  };
}

async function record(callId = 'hbc_placeorder1') {
  return await readHarnessBridgeCallRecord(redis, TENANT, HARNESS, callId);
}

beforeEach(async () => {
  redis = new Redis() as unknown as RedisType;
  await redis.flushall();
  scheduled.length = 0;
  token = mintHarnessBridgeToken();
  await setSessionState(redis, session());
  await setStepState(redis, step({ stepExecutionId: HARNESS }));
  await bind(surfaceOf(orderGrant()));
});

describe("a bridged write, judged as an agent's write", () => {
  it("carries a granted write as the agent's grant tool it would be", () => {
    const [entry, ...rest] = surfaceOf(orderGrant()).entries;
    expect(rest).toEqual([]);
    const [spec] = mapGrantedEndpointsToToolSpecs('Simulated orders', [POST_ORDERS], {
      capabilityId: ORDERS_BINDING,
      bindingId: ORDERS_BINDING,
      apiId: ORDERS_API,
      grantedEndpointIds: new Set(['post_orders']),
      allEndpoints: false,
      useQualifiedName: false,
    });
    expect(entry).toMatchObject({
      name: 'sim-orders__post_orders',
      target: spec?.toolId,
      description: spec?.description,
      inputSchema: spec?.inputSchema,
      method: 'POST',
    });
    expect(JSON.stringify(entry)).not.toContain('writeRiskTier');
  });

  it("lowers to the child an agent's call becomes, and the run's grant judges both alike", async () => {
    const { stepDef, inputRef } = await scheduleChild();
    const agent = lowerIntegrationToolCall({
      kind: 'api',
      toolId: `api:${ORDERS_BINDING}/post_orders`,
      parentStepId: 'agent_turn',
      loweredBy: 'virtual',
      markerTags: ['virtual_api_tool'],
      callTags: ['_toolCallId:c1'],
      next: [{ stepId: 'agent_turn' as never, priority: 50 }],
      apiId: ORDERS_API,
      endpointId: 'post_orders',
      bindingId: ORDERS_BINDING,
      params: { body: { symbol: 'AAPL', qty: '1' } },
    });

    expect(stepDef.operation).toBe(agent.stepDef.operation);
    expect(await payloadStore.retrieve(inputRef)).toEqual(
      await payloadStore.retrieve(agent.inputRef),
    );
    const callTags = (def: StepDefinition) =>
      def.tags.filter((tag) => /^_(toolId|apiId|endpointId|bindingId):/.test(tag));
    expect(callTags(stepDef)).toEqual(callTags(agent.stepDef));

    const writes = runGrant([{ capabilityGroupId: 'api.http', accessMode: 'write' }]);
    const reads = runGrant([{ capabilityGroupId: 'api.http', accessMode: 'read' }]);
    for (const judged of [writes, reads, null]) {
      expect(decideStepGrant(stepDef, judged)).toEqual(decideStepGrant(agent.stepDef, judged));
    }
    expect(decideStepGrant(stepDef, writes)).toEqual({ allowed: true });
    expect(decideStepGrant(stepDef, reads).allowed).toBe(false);
  });

  it('answers a write the gate let through with its result', async () => {
    const { bridge, result } = await scheduleChild();
    const outputRef = inline({ status: 200, body: { id: 'order-1', status: 'accepted' } });
    await applyBridgeCallSucceeded({ redis }, { ...result, outputRef }, bridge, 'Submit order');
    expect(await record()).toMatchObject({ status: 'succeeded', outputRef });
  });

  it("refuses a write the write gate held, with the gate's reason and never its tier", async () => {
    const { bridge, result } = await scheduleChild();
    const request: ApiWriteApprovalRequestPayload = {
      kind: 'write_approval',
      target: 'api',
      apiId: ORDERS_API,
      endpointId: 'post_orders',
      endpointName: 'Submit order',
      method: 'POST',
      urlHost: 'paper-api.example.com',
      writeRiskTier: 'medium',
      requestHash: 'a'.repeat(64),
      bodyPreview: '{"symbol":"AAPL","qty":"1"}',
    };
    await applyBridgeCallPaused(
      { redis, payloadStore },
      { ...result, requestedInputRef: inline(request) },
      bridge,
      'Submit order',
    );

    const refused = await record();
    expect(refused).toMatchObject({
      status: 'refused',
      childStepExecutionId: CHILD,
      error: { code: HARNESS_BRIDGE_WRITE_NEEDS_APPROVAL, classification: 'permission' },
    });
    expect(refused?.error?.message).toContain(
      'hbc_placeorder1, POST Submit order on paper-api.example.com',
    );
    expect(refused?.error?.message).toContain('write policy asks an operator to approve');
    expect(refused?.error?.message).toContain('Every result above still stands');
    expect(JSON.stringify(refused)).not.toContain('medium');
    expect(JSON.stringify(refused)).not.toContain('writeRiskTier');
    expect((await getStepState(redis, TENANT, CHILD))?.status).toBe('FAILED');
    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'RUNNING',
      currentStepExecutionId: HARNESS,
    });
  });

  it('refuses a write a guardrail blocks at scheduling, with the rails’ words', async () => {
    await createHandleHarnessBridgeCall(
      bindings(() =>
        Promise.reject(
          new GuardrailBlockedError([
            {
              railId: 'no-orders',
              policyId: 'desk',
              type: 'tool_blocklist',
              message: 'Orders are blocked outside market hours.',
            },
          ]),
        ),
      ),
    )(orderCall());
    const refused = await record();
    expect(refused).toMatchObject({
      status: 'refused',
      error: { code: 'GUARDRAIL_BLOCKED', classification: 'permission' },
    });
    expect(refused?.error?.message).toContain('Orders are blocked outside market hours.');
    expect(refused?.error?.message).toContain('hbc_placeorder1');
    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
  });
});

describe('the Trading Joe paper order (§9), on the bundle’s own Alpaca definitions', () => {
  const bundle = getSkillBundleEntry('alpaca-thesis-trading');
  if (bundle === null) throw new Error('the Alpaca bundle is not in the catalog');
  const definitions = new Map(
    (bundle.apiDefinitions ?? []).map((api) => [
      api.apiId,
      {
        apiId: api.apiId,
        name: api.definition.name,
        callMode: 'endpoint',
        endpoints: synthesizeEndpoints(api.definition.endpoints),
      },
    ]),
  );
  const bindingIds = (bundle.apiBindingTemplates ?? []).map(
    (template) => [template.bindingId, { apiId: template.apiId }] as const,
  );
  const alpaca: BridgeSurfaceInputs = {
    definitions,
    readyBindings: new Map(bindingIds),
    knownBindings: new Set(bindingIds.map(([id]) => id)),
  };
  const proofGrant: TaskCapabilityGrant = {
    operations: [],
    integrations: [
      {
        capabilityId: 'alpaca-paper-orders-write-default',
        binding: { kind: 'binding', bindingId: 'alpaca-paper-orders-write-default' },
        sourceKind: 'api',
        integrationId: 'alpaca-paper-orders-write',
        toolNames: [{ toolName: 'post_orders' }, { toolName: 'delete_orders_order_id' }],
        allTools: false,
      },
      {
        capabilityId: 'alpaca-account-read-default',
        binding: { kind: 'binding', bindingId: 'alpaca-account-read-default' },
        sourceKind: 'api',
        integrationId: 'alpaca-account-read',
        toolNames: [{ toolName: 'get_orders_order_id' }],
        allTools: false,
      },
    ],
  };

  it('carries the order, its cancel and its read, and lowers the order with no credential', async () => {
    const surface = surfaceOf(proofGrant, alpaca);
    expect(surface.entries.map((entry) => [entry.name, entry.method])).toEqual([
      ['alpaca-paper-orders-write__post_orders', 'POST'],
      ['alpaca-paper-orders-write__delete_orders_order_id', 'DELETE'],
      ['alpaca-account-read__get_orders_order_id', 'GET'],
    ]);
    const post = surface.entries[0];
    if (post === undefined) throw new Error('no order tool');
    expect(bridgeArgumentIssues(post.inputSchema, { body: ORDER })).toBeNull();

    await bind(surface);
    const { inputRef } = await scheduleChild(
      orderCall({
        tool: post.name,
        target: post.target,
        argumentsRef: inline({ body: ORDER }),
      }),
    );
    expect(await payloadStore.retrieve(inputRef)).toEqual({
      apiId: 'alpaca-paper-orders-write',
      endpointId: 'post_orders',
      bindingId: 'alpaca-paper-orders-write-default',
      params: { body: ORDER },
    });
    expect(await record()).toMatchObject({ status: 'running', childStepExecutionId: CHILD });
  });
});
