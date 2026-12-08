/**
 * Contract (Plan 328 D2 and D3, `docs/dev/harness-integration-bridge.md` §3.4,
 * §3.5 and §7): one bridged read, end to end on the orchestrator, against a
 * real (mock) Redis on a simulated binding. Only `scheduleStep` is stood in
 * for: what it is handed is the assertion.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import {
  bindHarnessBridge,
  getSessionState,
  getStepState,
  harnessBridgeBindingKey,
  harnessBridgeCallKey,
  harnessBridgeCallsKey,
  harnessBridgeTokenHash,
  mintHarnessBridgeToken,
  readHarnessBridgeCallRecord,
  setSessionState,
  setStepState,
  type SessionHotState,
  type StepHotState,
} from '@aflow/redis';
import {
  BRIDGE_MAX_CALLS_PER_RUN,
  type HarnessBridgeCallMessage,
  type SystemRole,
} from '@aflow/schemas';

vi.mock('../../SessionOrchestrator/helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: vi.fn(async () => ({
    flowId: 'helmsman',
    flowVersion: '1',
    steps: [],
    metadata: { name: 'h', description: '' },
  })),
}));

import {
  applyBridgeCallFailed,
  applyBridgeCallPaused,
  applyBridgeCallSucceeded,
  bridgeChildOf,
  createHandleHarnessBridgeCall,
  dynamicStepOf,
  endHarnessStepBridge,
} from '../calls.js';
import { deriveHarnessBridgeSurface } from '../surface.js';
import { capabilities, inputs } from './fixtures.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SPACE = '22222222-2222-4222-9222-222222222222';
const SESSION = '33333333-3333-4333-9333-333333333333';
const HARNESS = '44444444-4444-4444-9444-000000000001';
const CHILD = '55555555-5555-4555-9555-000000000001';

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

function session(overrides: Partial<SessionHotState> = {}): SessionHotState {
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
    ...overrides,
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

function bindings(schedule?: (params: Record<string, unknown>) => Promise<string>) {
  return {
    deps: { redis, payloadStore, db: {} },
    scheduleStep: vi.fn(async (params: Record<string, unknown>) => {
      scheduled.push(params);
      return schedule !== undefined ? await schedule(params) : CHILD;
    }),
  } as never;
}

function call(overrides: Partial<HarnessBridgeCallMessage> = {}): HarnessBridgeCallMessage {
  return {
    kind: 'harness_bridge_call',
    messageVersion: 1,
    tenantId: TENANT as never,
    sessionId: SESSION as never,
    harnessStepExecutionId: HARNESS as never,
    callId: 'hbc_readaccount1',
    token,
    tool: 'sim-account__get_account',
    target: 'api:sim-account-default/get_account',
    argumentsRef: inline({}),
    sentAtMs: 2_000,
    ...overrides,
  };
}

beforeEach(async () => {
  redis = new Redis() as unknown as RedisType;
  await redis.flushall();
  scheduled.length = 0;
  token = mintHarnessBridgeToken();
  await setSessionState(redis, session());
  await setStepState(redis, step({ stepExecutionId: HARNESS }));
  const decision = deriveHarnessBridgeSurface({
    capabilities: capabilities(),
    inputs: inputs(),
    scope: () => null,
  });
  if (!decision.allowed || decision.surface === null) throw new Error('no surface');
  await bindHarnessBridge(redis, TENANT, HARNESS, {
    tokenHash: harnessBridgeTokenHash(token),
    sessionId: SESSION,
    spaceId: SPACE,
    harnessStepId: 'run_harness',
    surface: decision.surface,
  });
});

/** Schedules the call as its child, then gives the child the state `scheduleStep` would. */
async function scheduleChild(message: HarnessBridgeCallMessage = call()) {
  await createHandleHarnessBridgeCall(bindings())(message);
  const params = scheduled.at(-1);
  if (params === undefined) throw new Error('nothing scheduled');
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
  const child = await getStepState(redis, TENANT, CHILD);
  const bridge = bridgeChildOf(
    dynamicStepOf(await getSessionState(redis, TENANT, SESSION), child?.stepId ?? ''),
  );
  if (child === null || bridge === null) throw new Error('no bridged child');
  return {
    bridge,
    result: {
      tenantId: TENANT,
      sessionId: SESSION,
      stepId: child.stepId,
      stepExecutionId: CHILD,
      stepType: 'api',
      operationId: 'api.http.call',
      attempt: 1,
    },
  };
}

async function record(callId = 'hbc_readaccount1') {
  return await readHarnessBridgeCallRecord(redis, TENANT, HARNESS, callId);
}

describe('a bridged read', () => {
  it('becomes an api.http.call child of the harness step, scheduled through scheduleStep', async () => {
    await createHandleHarnessBridgeCall(bindings())(call());

    expect(scheduled).toHaveLength(1);
    const params = scheduled[0]!;
    expect(params).toMatchObject({ parentStepExecutionId: HARNESS, bridgeChild: true });
    const stepDef = dynamicStepOf(
      await getSessionState(redis, TENANT, SESSION),
      String(params['stepId']),
    );
    expect(stepDef).toMatchObject({
      stepType: 'api',
      operation: 'api.http.call',
      onSuccess: { next: [] },
      onFailure: { next: [] },
    });
    expect(stepDef?.tags).toEqual(
      expect.arrayContaining([
        'dynamic',
        'harness_bridge',
        'parent:run_harness',
        '_bridgeCallId:hbc_readaccount1',
        `_bridgeParent:${HARNESS}`,
        '_toolId:api:sim-account-default/get_account',
        '_apiId:sim-account',
        '_endpointId:get_account',
        '_bindingId:sim-account-default',
      ]),
    );
    // The input an agent's lowered call has: no credential, no base URL.
    expect(await payloadStore.retrieve(String(params['inputRef']))).toEqual({
      apiId: 'sim-account',
      endpointId: 'get_account',
      bindingId: 'sim-account-default',
      params: {},
    });
    expect(await record()).toMatchObject({ status: 'running', childStepExecutionId: CHILD });
  });

  it('answers with its output reference, never the output, and leaves the session as it was', async () => {
    const { bridge, result } = await scheduleChild();
    const outputRef = inline({ status: 200, body: { cash: '100000' } });
    await applyBridgeCallSucceeded({ redis }, { ...result, outputRef }, bridge, 'Read account');

    expect(await record()).toMatchObject({
      status: 'succeeded',
      childStepExecutionId: CHILD,
      outputRef,
    });
    const raw = await redis.hgetall(harnessBridgeCallKey(TENANT, HARNESS, 'hbc_readaccount1'));
    expect(Object.keys(raw).sort()).toEqual(
      ['childStepExecutionId', 'outputRef', 'status', 'updatedAt'].sort(),
    );
    expect((await getStepState(redis, TENANT, CHILD))?.status).toBe('SUCCEEDED');
    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'RUNNING',
      currentStepExecutionId: HARNESS,
    });
  });

  it("answers a failed child with the child's own error, and fails nothing else", async () => {
    const { bridge, result } = await scheduleChild();
    await applyBridgeCallFailed(
      { redis },
      {
        ...result,
        error: { code: 'HTTP_404', message: 'No such order.', classification: 'not_found' },
      },
      bridge,
      'Read account',
    );
    expect(await record()).toMatchObject({
      status: 'failed',
      error: { code: 'HTTP_404', message: 'No such order.' },
    });
    expect((await getSessionState(redis, TENANT, SESSION))?.status).toBe('RUNNING');
  });

  it('fails a child that pauses, naming the setup it needs, and parks nothing', async () => {
    const { bridge, result } = await scheduleChild();
    await applyBridgeCallPaused({ redis, payloadStore }, result, bridge, 'Read account');
    expect((await getStepState(redis, TENANT, CHILD))?.status).toBe('FAILED');
    expect(await record()).toMatchObject({
      status: 'failed',
      error: { code: 'BRIDGE_NEEDS_OPERATOR_SETUP', classification: 'permission' },
    });
    expect(await getSessionState(redis, TENANT, SESSION)).toMatchObject({
      status: 'RUNNING',
      currentStepExecutionId: HARNESS,
    });
  });

  it('refuses a call off the surface with the teaching text, and schedules nothing', async () => {
    await createHandleHarnessBridgeCall(bindings())(
      call({
        callId: 'hbc_offsurface1',
        tool: 'wire',
        target: 'api:sim-orders-default/wire_funds',
      }),
    );
    expect(scheduled).toHaveLength(0);
    const refused = await record('hbc_offsurface1');
    expect(refused).toMatchObject({
      status: 'refused',
      error: { code: 'TOOL_NOT_ON_SURFACE', classification: 'permission' },
    });
    expect(refused?.error?.message).toContain('hbc_offsurface1');
    expect(refused?.error?.message).toContain('is not one of the tools available to you this run');
    expect(refused?.error?.message).toContain('Every result above still stands');
  });

  it('refuses a write the grant did not name, as off the surface', async () => {
    await createHandleHarnessBridgeCall(bindings())(
      call({
        callId: 'hbc_placeorder1',
        tool: 'sim-orders__post_orders',
        target: 'api:sim-orders-default/post_orders',
        argumentsRef: inline({ body: { symbol: 'AAPL', qty: '1' } }),
      }),
    );
    expect(scheduled).toHaveLength(0);
    expect(await record('hbc_placeorder1')).toMatchObject({
      status: 'refused',
      error: { code: 'TOOL_NOT_ON_SURFACE' },
    });
  });

  it('refuses arguments the schema rejects, naming each field', async () => {
    await createHandleHarnessBridgeCall(bindings())(
      call({
        callId: 'hbc_badargs0001',
        tool: 'sim-orders__get_orders_order_id',
        target: 'api:sim-orders-default/get_orders_order_id',
        argumentsRef: inline({}),
      }),
    );
    expect(scheduled).toHaveLength(0);
    const refused = await record('hbc_badargs0001');
    expect(refused).toMatchObject({
      status: 'refused',
      error: { code: 'INVALID_TOOL_ARGUMENTS', classification: 'validation' },
    });
    expect(refused?.error?.message).toContain('order_id');
  });

  it('verifies nothing for another token or an ended step, and writes nothing', async () => {
    await createHandleHarnessBridgeCall(bindings())(call({ token: mintHarnessBridgeToken() }));
    await setStepState(redis, step({ stepExecutionId: HARNESS, status: 'SUCCEEDED' }));
    await createHandleHarnessBridgeCall(bindings())(call({ callId: 'hbc_afterend001' }));
    expect(scheduled).toHaveLength(0);
    expect(await record()).toBeNull();
    expect(await record('hbc_afterend001')).toBeNull();
  });

  it('schedules a redelivered call once', async () => {
    const handle = createHandleHarnessBridgeCall(bindings());
    await handle(call());
    await handle(call());
    expect(scheduled).toHaveLength(1);
  });

  it('refuses a call past the budget, counting refused calls too', async () => {
    await redis.hset(
      harnessBridgeBindingKey(TENANT, HARNESS),
      'callCount',
      BRIDGE_MAX_CALLS_PER_RUN,
    );
    await createHandleHarnessBridgeCall(bindings())(call());
    expect(scheduled).toHaveLength(0);
    expect(await record()).toMatchObject({
      status: 'refused',
      error: { code: 'BRIDGE_BUDGET_SPENT' },
    });
  });

  it('counts nothing on a bridge that ends after its token is checked', async () => {
    payloadStore.retrieve.mockImplementationOnce(async () => {
      await endHarnessStepBridge(redis, { tenantId: TENANT, harnessStepExecutionId: HARNESS });
      return {};
    });
    await createHandleHarnessBridgeCall(bindings())(call());
    expect(scheduled).toHaveLength(0);
    expect(await redis.exists(harnessBridgeBindingKey(TENANT, HARNESS))).toBe(0);
    expect(await record()).toBeNull();
  });

  it('answers an internal failure rather than leave the harness waiting', async () => {
    await createHandleHarnessBridgeCall(
      bindings(() => Promise.reject(new Error('the shard moved'))),
    )(call());
    expect(await record()).toMatchObject({
      status: 'failed',
      error: { code: 'BRIDGE_INTERNAL', classification: 'internal' },
    });
  });
});

describe("a harness step's end", () => {
  it('revokes the token and takes every record with it', async () => {
    const { bridge, result } = await scheduleChild();
    await endHarnessStepBridge(redis, { tenantId: TENANT, harnessStepExecutionId: HARNESS });
    expect(await redis.exists(harnessBridgeBindingKey(TENANT, HARNESS))).toBe(0);
    expect(await redis.exists(harnessBridgeCallsKey(TENANT, HARNESS))).toBe(0);
    expect(await redis.exists(harnessBridgeCallKey(TENANT, HARNESS, 'hbc_readaccount1'))).toBe(0);

    // The revoked token verifies nothing, even on a step still marked live.
    await createHandleHarnessBridgeCall(bindings())(call({ callId: 'hbc_afterend002' }));
    expect(scheduled).toHaveLength(1);

    // A child that ends after its harness records nothing: no harness reads it.
    await applyBridgeCallSucceeded(
      { redis },
      { ...result, outputRef: inline({ status: 200 }) },
      bridge,
      'Read account',
    );
    expect((await getStepState(redis, TENANT, CHILD))?.status).toBe('SUCCEEDED');
    expect(await redis.exists(harnessBridgeCallKey(TENANT, HARNESS, 'hbc_readaccount1'))).toBe(0);
  });
});
