/**
 * Contract: a retried `host.harness.run` that no agent called is judged again
 * against its flow's `harnessIntegrations`, read through `fetchAgentDef`. The
 * declaration admits the tools it names. A flow that declares nothing, or
 * that cannot be read, refuses the retry, and no bridge opens. A retry whose
 * timer names an agent turn as its parent is held to that agent's scope.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionHotState } from '@aflow/redis';
import type {
  HarnessIntegrationDeclaration,
  RunAccessGrant,
  SessionAgentTarget,
  TimerItem,
} from '@aflow/schemas';
import {
  ACCOUNT_API,
  ACCOUNT_BINDING,
  capabilities,
  inputs,
  ORDERS_API,
  ORDERS_BINDING,
} from './fixtures.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SESSION = '33333333-3333-4333-9333-333333333333';
const STEP_EXEC = '44444444-4444-4444-9444-444444444444';
const SPACE = '55555555-5555-4555-9555-555555555555';
const AGENT_EXEC = '66666666-6666-4666-9666-666666666666';
const TARGET = { kind: 'custom-agent', agentId: 'desk-harness' } as unknown as SessionAgentTarget;

const fake = vi.hoisted(() => ({
  flow: null as { harnessIntegrations?: unknown } | Error | null,
  grant: null as unknown,
  bound: [] as Array<{ stepExecutionId: string; binding: unknown }>,
  parentStep: null as { stepExecutionId: string; stepId: string } | null,
}));

vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/redis')>()),
  getRunAccessGrant: vi.fn(() => Promise.resolve(fake.grant)),
  getStepState: vi.fn((_redis: unknown, _tenant: string, stepExecutionId: string) =>
    Promise.resolve(
      fake.parentStep?.stepExecutionId === stepExecutionId
        ? { ...fake.parentStep, operationId: 'ai.agent.turn' }
        : null,
    ),
  ),
  bindHarnessBridge: vi.fn(
    (_redis: unknown, _tenant: string, stepExecutionId: string, binding: unknown) => {
      fake.bound.push({ stepExecutionId, binding });
      return Promise.resolve();
    },
  ),
}));

vi.mock('../../SessionOrchestrator/helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: vi.fn(() =>
    fake.flow instanceof Error ? Promise.reject(fake.flow) : Promise.resolve(fake.flow),
  ),
}));

vi.mock('../loadInputs.js', () => ({
  loadBridgeSurfaceInputs: vi.fn(() => Promise.resolve(inputs())),
}));

import { fetchAgentDef } from '../../SessionOrchestrator/helpers/fetchAgentDef.js';
import { reopenHarnessBridgeForRetry } from '../retry.js';

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

const payloadStore = {
  retrieve: (ref: string) =>
    Promise.resolve(JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString())),
  shouldStore: () => false,
};

const deps = { db: {} as never, redis: {} as never, payloadStore: payloadStore as never };

function runGrant(): RunAccessGrant {
  return {
    spaceId: SPACE,
    accessLevel: 'write',
    grantedToUserId: '00000000-0000-0000-0000-000000000002',
    tenantRole: 'member',
    spaceRole: 'editor',
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    capabilities: {
      allowedCapabilities: [
        { capabilityGroupId: 'host.harness', accessMode: 'write' },
        { capabilityGroupId: 'api.http', accessMode: 'write' },
      ],
      deniedCapabilities: [],
      allowedRiskModifiers: ['external_side_effect'] as never,
      deniedRiskModifiers: [],
      allowPrivileged: false,
    },
    grantReason: 'start',
    resourceScopes: [],
  };
}

/** The retry timer of a harness step the flow runs itself: its tags name no calling agent. */
function retryTimer(): TimerItem {
  return {
    tenantId: TENANT,
    sessionId: SESSION,
    stepExecutionId: STEP_EXEC,
    stepId: 'run_desk_harness',
    operationId: 'host.harness.run',
    stepType: 'host',
    reason: 'retry',
    attempt: 2,
    inputRef: inline({ bindingId: 'hb', task: 'Read the account.', capabilities: capabilities() }),
    traceId: 'trace-1',
    dueAtMs: Date.now(),
    harnessStepTags: [],
  } as unknown as TimerItem;
}

/** A run with no discovery scope: only the flow's declaration can admit its tools. */
function runState(): SessionHotState {
  return {
    sessionId: SESSION,
    tenantId: TENANT,
    spaceId: SPACE,
    status: 'RUNNING',
    target: TARGET,
    agentVersion: '3',
    runtimeState: { schemaVersion: 1, version: 0, updatedAtMs: 0, variables: {} },
  } as unknown as SessionHotState;
}

const declared: HarnessIntegrationDeclaration[] = [
  {
    integrationId: ORDERS_API,
    bindingId: ORDERS_BINDING,
    toolNames: ['get_orders_order_id', 'search_orders'],
  },
  { integrationId: ACCOUNT_API },
];

interface BoundSurface {
  stepExecutionId: string;
  binding: {
    surface: { entries: Array<{ apiId: string; bindingId: string; endpointId: string }> };
  };
}

beforeEach(() => {
  fake.flow = { harnessIntegrations: declared };
  fake.grant = runGrant();
  fake.bound = [];
  fake.parentStep = null;
  vi.mocked(fetchAgentDef).mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('the retry of a harness run its flow started', () => {
  it("reopens its bridge on the tools the flow's harnessIntegrations admit", async () => {
    const decision = await reopenHarnessBridgeForRetry(deps, retryTimer(), runState());

    expect(fetchAgentDef).toHaveBeenCalledWith(deps.db, deps.payloadStore, TENANT, TARGET, '3');
    if (decision.kind !== 'open') throw new Error(`expected an open bridge, got ${decision.kind}`);
    expect(decision.bridge.token).toMatch(/^hbt_/);
    expect(fake.bound).toHaveLength(1);
    const bound = fake.bound[0] as BoundSurface;
    expect(bound.stepExecutionId).toBe(STEP_EXEC);
    expect(
      bound.binding.surface.entries.map((entry) => [
        entry.apiId,
        entry.bindingId,
        entry.endpointId,
      ]),
    ).toEqual([
      [ORDERS_API, ORDERS_BINDING, 'get_orders_order_id'],
      [ORDERS_API, ORDERS_BINDING, 'search_orders'],
      [ACCOUNT_API, ACCOUNT_BINDING, 'get_account'],
    ]);
  });

  it('is refused when its flow declares no harnessIntegrations', async () => {
    fake.flow = {};
    const decision = await reopenHarnessBridgeForRetry(deps, retryTimer(), runState());

    expect(fetchAgentDef).toHaveBeenCalledTimes(1);
    if (decision.kind !== 'refused') throw new Error(`expected a refusal, got ${decision.kind}`);
    expect(decision.reason).toContain('declares no `harnessIntegrations`');
    expect(fake.bound).toHaveLength(0);
  });

  it('is refused when its flow cannot be read', async () => {
    fake.flow = new Error('agent version 3 not found');
    const decision = await reopenHarnessBridgeForRetry(deps, retryTimer(), runState());

    expect(fetchAgentDef).toHaveBeenCalledTimes(1);
    if (decision.kind !== 'refused') throw new Error(`expected a refusal, got ${decision.kind}`);
    expect(decision.reason).toContain('declares no `harnessIntegrations`');
    expect(fake.bound).toHaveLength(0);
  });
});

describe('the retry of a static harness step an agent called as a tool', () => {
  it("is refused when the agent's discovery scope does not reach the declared APIs", async () => {
    fake.parentStep = { stepExecutionId: AGENT_EXEC, stepId: 'desk_agent' };
    const decision = await reopenHarnessBridgeForRetry(
      deps,
      { ...retryTimer(), parentStepExecutionId: AGENT_EXEC } as TimerItem,
      runState(),
    );

    if (decision.kind !== 'refused') throw new Error(`expected a refusal, got ${decision.kind}`);
    expect(decision.reason).toContain('the calling agent cannot reach itself');
    expect(fake.bound).toHaveLength(0);
  });
});
