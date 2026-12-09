/**
 * Contract (Gap A §3.2): a harness run's integration grants are judged once,
 * at scheduling, before any checkout. Its surface reaches no further than the
 * run's own grant and its caller's reach. An agent's discovery scope bounds a
 * run the agent called. The flow's `harnessIntegrations` bounds a run its own
 * flow started, as a schedule starts it.
 */
import { describe, expect, it, vi } from 'vitest';
import { AgentDefinitionSchema, type RunAccessGrant, type StepDefinition } from '@aflow/schemas';
import { DISCOVERY_SCOPE_VAR } from '../SessionOrchestrator/helpers/agentTurn.js';
import { decideHarnessBridgeGating } from './harnessBridgeGating.js';
import {
  ACCOUNT_API,
  ACCOUNT_BINDING,
  capabilities,
  inputs,
  ORDERS_API,
  ORDERS_BINDING,
} from '../harnessBridge/__tests__/fixtures.js';

function grant(
  groups: Array<{ capabilityGroupId: string; accessMode: 'read' | 'write' }>,
  allowedRiskModifiers: string[] = ['external_side_effect'],
): RunAccessGrant {
  return {
    spaceId: '00000000-0000-0000-0000-000000000001',
    accessLevel: 'write',
    grantedToUserId: '00000000-0000-0000-0000-000000000002',
    tenantRole: 'member',
    spaceRole: 'editor',
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    capabilities: {
      allowedCapabilities: groups,
      deniedCapabilities: [],
      allowedRiskModifiers: allowedRiskModifiers as never,
      deniedRiskModifiers: [],
      allowPrivileged: false,
    },
    grantReason: 'start',
    resourceScopes: [],
  };
}

const harnessStep: StepDefinition = {
  stepId: 'virtual_host_harness_run' as never,
  stepType: 'host',
  operation: 'host.harness.run' as never,
  name: 'run',
  config: {},
  tags: ['dynamic', 'parent:agent'],
  optional: false,
  onSuccess: { next: [] },
  onFailure: { next: [] },
};

const writes = grant([
  { capabilityGroupId: 'host.harness', accessMode: 'write' },
  { capabilityGroupId: 'api.http', accessMode: 'write' },
]);

const scopeAll = {
  schemaVersion: 1 as const,
  version: 0,
  updatedAtMs: 0,
  variables: {
    [`${DISCOVERY_SCOPE_VAR}.agent`]: {
      ref: {
        kind: 'inline',
        value: { allowedStepTypes: ['api'], integrations: { mode: 'all', sourceKinds: ['api'] } },
      },
    },
  },
};

const input = { bindingId: 'hb', task: 'Read the account.', capabilities: capabilities() };

describe('decideHarnessBridgeGating', () => {
  it('records the surface for a run the grant and the scope both cover', async () => {
    const decision = await decideHarnessBridgeGating({
      stepDef: harnessStep,
      grant: writes,
      resolvedInput: input,
      spaceId: 'space-1',
      runtimeState: scopeAll as never,
      harnessIntegrations: undefined,
      loadInputs: () => Promise.resolve(inputs()),
    });
    if (!decision.allowed) throw new Error(decision.reason);
    expect(decision.surface?.entries).toHaveLength(3);
  });

  it('refuses a run whose grant does not cover api.http:write, before reading the space', async () => {
    const loadInputs = vi.fn(() => Promise.resolve(inputs()));
    const decision = await decideHarnessBridgeGating({
      stepDef: harnessStep,
      grant: grant([{ capabilityGroupId: 'host.harness', accessMode: 'write' }]),
      resolvedInput: input,
      spaceId: 'space-1',
      runtimeState: scopeAll as never,
      harnessIntegrations: undefined,
      loadInputs,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toContain('api.http:write');
    expect(loadInputs).not.toHaveBeenCalled();
  });

  it('refuses a run whose calling agent has no discovery scope to reach the integrations', async () => {
    const decision = await decideHarnessBridgeGating({
      stepDef: harnessStep,
      grant: writes,
      resolvedInput: input,
      spaceId: 'space-1',
      runtimeState: undefined,
      harnessIntegrations: undefined,
      loadInputs: () => Promise.resolve(inputs()),
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toContain('cannot reach');
  });

  it('leaves a run with no capabilities, and every other operation, alone', async () => {
    const loadInputs = vi.fn(() => Promise.resolve(inputs()));
    await expect(
      decideHarnessBridgeGating({
        stepDef: harnessStep,
        grant: null,
        resolvedInput: { bindingId: 'hb', task: 'x' },
        spaceId: 'space-1',
        runtimeState: undefined,
        harnessIntegrations: undefined,
        loadInputs,
      }),
    ).resolves.toEqual({ allowed: true, surface: null });
    await expect(
      decideHarnessBridgeGating({
        stepDef: { ...harnessStep, operation: 'host.process.exec' as never },
        grant: null,
        resolvedInput: input,
        spaceId: 'space-1',
        runtimeState: undefined,
        harnessIntegrations: undefined,
        loadInputs,
      }),
    ).resolves.toEqual({ allowed: true, surface: null });
    expect(loadInputs).not.toHaveBeenCalled();
  });
});

/** A host.harness.run the flow runs itself: no agent turn called it, so no discovery scope exists. */
const flowStep: StepDefinition = {
  stepId: 'run_desk_harness' as never,
  stepType: 'host',
  operation: 'host.harness.run' as never,
  name: 'Run the desk harness',
  config: {},
  tags: [],
  optional: false,
  onSuccess: { next: [] },
  onFailure: { next: [] },
};

/** The flow a schedule starts, its one step the harness run. */
function deskFlow(harnessIntegrations?: unknown) {
  return AgentDefinitionSchema.parse({
    flowId: 'desk-harness',
    version: '1',
    metadata: { name: 'Desk harness' },
    steps: [flowStep],
    startStepId: flowStep.stepId,
    ...(harnessIntegrations !== undefined ? { harnessIntegrations } : {}),
  });
}

async function decideForFlow(flow: ReturnType<typeof deskFlow>) {
  return await decideHarnessBridgeGating({
    stepDef: flowStep,
    grant: writes,
    resolvedInput: input,
    spaceId: 'space-1',
    runtimeState: undefined,
    harnessIntegrations: flow.harnessIntegrations,
    allSteps: flow.steps,
    loadInputs: () => Promise.resolve(inputs()),
  });
}

describe('a harness run no agent called', () => {
  it('is refused when its flow declares no harnessIntegrations', async () => {
    const decision = await decideForFlow(deskFlow());
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain('declares no `harnessIntegrations`');
      expect(decision.reason).toContain('Nothing was checked out');
    }
  });

  it('holds the bound API tools its flow declares, with no agent turn between', async () => {
    const decision = await decideForFlow(
      deskFlow([
        {
          integrationId: ORDERS_API,
          bindingId: ORDERS_BINDING,
          toolNames: ['get_orders_order_id', 'search_orders'],
        },
        { integrationId: ACCOUNT_API },
      ]),
    );
    if (!decision.allowed) throw new Error(decision.reason);
    expect(
      decision.surface?.entries.map((entry) => [entry.apiId, entry.bindingId, entry.endpointId]),
    ).toEqual([
      [ORDERS_API, ORDERS_BINDING, 'get_orders_order_id'],
      [ORDERS_API, ORDERS_BINDING, 'search_orders'],
      [ACCOUNT_API, ACCOUNT_BINDING, 'get_account'],
    ]);
  });

  it('refuses an endpoint the declaration does not list', async () => {
    const decision = await decideForFlow(
      deskFlow([
        { integrationId: ORDERS_API, toolNames: ['get_orders_order_id'] },
        { integrationId: ACCOUNT_API },
      ]),
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(`reaches \`${ORDERS_API}/search_orders\``);
      expect(decision.reason).toContain('does not list `search_orders`');
    }
  });

  it('refuses an API or a binding the declaration does not name', async () => {
    const missingApi = await decideForFlow(deskFlow([{ integrationId: ORDERS_API }]));
    expect(missingApi.allowed).toBe(false);
    if (!missingApi.allowed) expect(missingApi.reason).toContain(`no entry for \`${ACCOUNT_API}\``);

    const otherBinding = await decideForFlow(
      deskFlow([
        { integrationId: ORDERS_API, bindingId: 'sim-orders-live' },
        { integrationId: ACCOUNT_API },
      ]),
    );
    expect(otherBinding.allowed).toBe(false);
    if (!otherBinding.allowed) {
      expect(otherBinding.reason).toContain(`on binding \`${ORDERS_BINDING}\``);
    }
  });

  it('still needs api.http:write in the run grant', async () => {
    const decision = await decideHarnessBridgeGating({
      stepDef: flowStep,
      grant: grant([{ capabilityGroupId: 'host.harness', accessMode: 'write' }]),
      resolvedInput: input,
      spaceId: 'space-1',
      runtimeState: undefined,
      harnessIntegrations: [{ integrationId: ORDERS_API }, { integrationId: ACCOUNT_API }],
      loadInputs: () => Promise.resolve(inputs()),
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toContain('api.http:write');
  });

  it("does not widen a run an agent called past that agent's discovery scope", async () => {
    const decision = await decideHarnessBridgeGating({
      stepDef: harnessStep,
      grant: writes,
      resolvedInput: input,
      spaceId: 'space-1',
      runtimeState: undefined,
      harnessIntegrations: [{ integrationId: ORDERS_API }, { integrationId: ACCOUNT_API }],
      loadInputs: () => Promise.resolve(inputs()),
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed)
      expect(decision.reason).toContain('the calling agent cannot reach itself');
  });
});
