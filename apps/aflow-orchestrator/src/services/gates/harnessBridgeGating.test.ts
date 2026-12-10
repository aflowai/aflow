/**
 * Contract (Gap A §3.2): a harness run's integration grants are judged once,
 * at scheduling, before any checkout. Its surface reaches no further than the
 * run's own grant and its caller's reach. An agent's discovery scope bounds a
 * run the agent called, tagged or as a graph tool, and the flow's declaration
 * narrows it. The flow's `harnessIntegrations` bounds a run its own flow
 * started, as a schedule starts it. A run an `agent.control.run_step` started
 * belongs to whatever scheduled that run_step.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { setStepState } from '@aflow/redis';
import {
  AgentDefinitionSchema,
  type RunAccessGrant,
  type StepDefinition,
  type TaskCapabilityGrant,
} from '@aflow/schemas';
import { DISCOVERY_SCOPE_VAR } from '../SessionOrchestrator/helpers/agentTurn.js';
import {
  decideHarnessBridgeGating,
  type HarnessRunParent,
  NO_HARNESS_RUN_PARENT,
  readHarnessRunParent,
} from './harnessBridgeGating.js';
import {
  ACCOUNT_API,
  ACCOUNT_BINDING,
  capabilities,
  grant as integrationGrant,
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
      parent: NO_HARNESS_RUN_PARENT,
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
      parent: NO_HARNESS_RUN_PARENT,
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
      parent: NO_HARNESS_RUN_PARENT,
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
        parent: NO_HARNESS_RUN_PARENT,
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
        parent: NO_HARNESS_RUN_PARENT,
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

async function decideForFlow(
  flow: ReturnType<typeof deskFlow>,
  caps: TaskCapabilityGrant = capabilities(),
) {
  return await decideHarnessBridgeGating({
    stepDef: flowStep,
    grant: writes,
    resolvedInput: { ...input, capabilities: caps },
    spaceId: 'space-1',
    runtimeState: undefined,
    parent: NO_HARNESS_RUN_PARENT,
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

  it('keeps the refusal it gave before when its flow declares nothing', async () => {
    const decision = await decideForFlow(deskFlow());
    expect(decision).toEqual({
      allowed: false,
      reason:
        'host.harness.run with `capabilities` is not authorized: the grant ' +
        `\`${ORDERS_BINDING}\` reaches \`${ORDERS_API}/get_orders_order_id\`, which the flow ` +
        'cannot grant (out_of_scope: it declares no `harnessIntegrations`). A harness run no ' +
        'agent called grants only what its flow names in `harnessIntegrations`. Name it there, ' +
        'or start the run from an agent that can reach it. Nothing was checked out. Send the ' +
        'run again without that grant, or with one the rule admits.',
    });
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
        {
          integrationId: ORDERS_API,
          bindingId: ORDERS_BINDING,
          toolNames: ['get_orders_order_id'],
        },
        { integrationId: ACCOUNT_API },
      ]),
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(`reaches \`${ORDERS_API}/search_orders\``);
      expect(decision.reason).toContain('does not list `search_orders`');
      expect(decision.reason).toContain(
        "Add `search_orders` to the `toolNames` of the agent definition's " +
          `\`harnessIntegrations\` entry for \`${ORDERS_API}\` on binding \`${ORDERS_BINDING}\``,
      );
    }
  });

  it('refuses an API or a binding the declaration does not name', async () => {
    const missingApi = await decideForFlow(deskFlow([{ integrationId: ORDERS_API }]));
    expect(missingApi.allowed).toBe(false);
    if (!missingApi.allowed) {
      expect(missingApi.reason).toContain(`no entry for \`${ACCOUNT_API}\``);
      expect(missingApi.reason).toContain(
        `Add \`{"integrationId":"${ACCOUNT_API}","bindingId":"${ACCOUNT_BINDING}",` +
          `"toolNames":["get_account"]}\` to the agent definition's \`harnessIntegrations\`, ` +
          'or start the run from an agent that can reach it.',
      );
    }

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

  it('names an entry that lists every tool the grant names on an undeclared API', async () => {
    const decision = await decideForFlow(deskFlow([{ integrationId: ACCOUNT_API }]));
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(`reaches \`${ORDERS_API}/get_orders_order_id\``);
      expect(decision.reason).toContain(
        `Add \`{"integrationId":"${ORDERS_API}","bindingId":"${ORDERS_BINDING}",` +
          `"toolNames":["get_orders_order_id","search_orders"]}\` to the agent definition's ` +
          '`harnessIntegrations`, or start the run from an agent that can reach it.',
      );
    }
  });

  it('names the allTools entry when the grant sets allTools on an undeclared API', async () => {
    const allOrders: TaskCapabilityGrant = {
      operations: [],
      integrations: [integrationGrant({ integrationId: ORDERS_API, allTools: true })],
    };
    const decision = await decideForFlow(deskFlow([{ integrationId: ACCOUNT_API }]), allOrders);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(
        `Add \`{"integrationId":"${ORDERS_API}","bindingId":"${ORDERS_BINDING}"}\` to the ` +
          "agent definition's `harnessIntegrations`, or start the run from an agent that can reach it.",
      );
    }
  });

  it('names every tool of the grant the declared entry does not list', async () => {
    const decision = await decideForFlow(
      deskFlow([
        { integrationId: ORDERS_API, bindingId: ORDERS_BINDING, toolNames: ['get_export'] },
        { integrationId: ACCOUNT_API },
      ]),
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(
        "Add `get_orders_order_id`, `search_orders` to the `toolNames` of the agent definition's " +
          `\`harnessIntegrations\` entry for \`${ORDERS_API}\` on binding \`${ORDERS_BINDING}\`, ` +
          'or start the run',
      );
    }
  });

  it('names an entry on the grant binding when its tools pass an entry with no binding', async () => {
    const decision = await decideForFlow(
      deskFlow([
        { integrationId: ORDERS_API, toolNames: ['get_orders_order_id'] },
        { integrationId: ACCOUNT_API },
      ]),
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain('does not list `search_orders`');
      expect(decision.reason).not.toContain('to the `toolNames` of');
      expect(decision.reason).toContain(
        `The grant names its tools on binding \`${ORDERS_BINDING}\`. Add ` +
          `\`{"integrationId":"${ORDERS_API}","bindingId":"${ORDERS_BINDING}",` +
          `"toolNames":["get_orders_order_id","search_orders"]}\` to the agent definition's ` +
          '`harnessIntegrations`, or start the run from an agent that can reach it.',
      );
    }
  });

  it('admits the named tools once the entry on the grant binding is added', async () => {
    const decision = await decideForFlow(
      deskFlow([
        { integrationId: ORDERS_API, toolNames: ['get_orders_order_id'] },
        {
          integrationId: ORDERS_API,
          bindingId: ORDERS_BINDING,
          toolNames: ['get_orders_order_id', 'search_orders'],
        },
        { integrationId: ACCOUNT_API },
      ]),
    );
    if (!decision.allowed) throw new Error(decision.reason);
  });

  it('names dropping toolNames when the grant sets allTools past an entry on its binding', async () => {
    const allOrders: TaskCapabilityGrant = {
      operations: [],
      integrations: [integrationGrant({ integrationId: ORDERS_API, allTools: true })],
    };
    const decision = await decideForFlow(
      deskFlow([
        {
          integrationId: ORDERS_API,
          bindingId: ORDERS_BINDING,
          toolNames: ['get_orders_order_id'],
        },
      ]),
      allOrders,
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(
        "The grant sets `allTools`, so drop `toolNames` from the agent definition's " +
          `\`harnessIntegrations\` entry for \`${ORDERS_API}\` on binding \`${ORDERS_BINDING}\`, ` +
          'or start the run',
      );
    }
  });

  it('names an entry on the grant binding when allTools passes an entry with no binding', async () => {
    const allOrders: TaskCapabilityGrant = {
      operations: [],
      integrations: [integrationGrant({ integrationId: ORDERS_API, allTools: true })],
    };
    const decision = await decideForFlow(
      deskFlow([{ integrationId: ORDERS_API, toolNames: ['get_orders_order_id'] }]),
      allOrders,
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).not.toContain('drop `toolNames`');
      expect(decision.reason).toContain(
        `The grant sets \`allTools\` on binding \`${ORDERS_BINDING}\`. Add ` +
          `\`{"integrationId":"${ORDERS_API}","bindingId":"${ORDERS_BINDING}"}\` to the agent ` +
          "definition's `harnessIntegrations`, or start the run from an agent that can reach it.",
      );
    }
  });

  it('admits the allTools grant once the named entry on its binding is added', async () => {
    const allOrders: TaskCapabilityGrant = {
      operations: [],
      integrations: [integrationGrant({ integrationId: ORDERS_API, allTools: true })],
    };
    const decision = await decideForFlow(
      deskFlow([
        { integrationId: ORDERS_API, toolNames: ['get_orders_order_id'] },
        { integrationId: ORDERS_API, bindingId: ORDERS_BINDING },
      ]),
      allOrders,
    );
    if (!decision.allowed) throw new Error(decision.reason);
  });

  it('still needs api.http:write in the run grant', async () => {
    const decision = await decideHarnessBridgeGating({
      stepDef: flowStep,
      grant: grant([{ capabilityGroupId: 'host.harness', accessMode: 'write' }]),
      resolvedInput: input,
      spaceId: 'space-1',
      runtimeState: undefined,
      parent: NO_HARNESS_RUN_PARENT,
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
      parent: NO_HARNESS_RUN_PARENT,
      harnessIntegrations: [{ integrationId: ORDERS_API }, { integrationId: ACCOUNT_API }],
      loadInputs: () => Promise.resolve(inputs()),
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed)
      expect(decision.reason).toContain('the calling agent cannot reach itself');
  });
});

/**
 * The flow's own harness step, called by an agent as a graph tool. The step
 * carries no `parent:` tag. The agent turn is the execution that scheduled it.
 */
const deskAgentTurn: HarnessRunParent = {
  kind: 'step',
  stepId: 'desk_agent',
  operationId: 'ai.agent.turn',
};

const bothDeclared = [{ integrationId: ORDERS_API }, { integrationId: ACCOUNT_API }];

function deskAgentScope(integrations: unknown) {
  return {
    schemaVersion: 1 as const,
    version: 0,
    updatedAtMs: 0,
    variables: {
      [`${DISCOVERY_SCOPE_VAR}.desk_agent`]: {
        ref: { kind: 'inline', value: { allowedStepTypes: ['api'], integrations } },
      },
      // The run-wide scope reaches nothing, so only the calling agent's own scope can admit.
      [DISCOVERY_SCOPE_VAR]: {
        ref: { kind: 'inline', value: { allowedStepTypes: [], integrations: { mode: 'none' } } },
      },
    },
  };
}

async function decideForAgentToolCall(args: {
  readonly runtimeState: unknown;
  readonly harnessIntegrations: unknown;
  readonly parent?: HarnessRunParent;
  readonly capabilities?: TaskCapabilityGrant;
}) {
  return await decideHarnessBridgeGating({
    stepDef: flowStep,
    grant: writes,
    resolvedInput:
      args.capabilities === undefined ? input : { ...input, capabilities: args.capabilities },
    spaceId: 'space-1',
    runtimeState: args.runtimeState as never,
    parent: args.parent ?? deskAgentTurn,
    harnessIntegrations: args.harnessIntegrations as never,
    loadInputs: () => Promise.resolve(inputs()),
  });
}

describe('a static harness step an agent calls as a tool', () => {
  it("holds the tools the agent's discovery scope and the flow's declaration both cover", async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({ mode: 'all', sourceKinds: ['api'] }),
      harnessIntegrations: bothDeclared,
    });
    if (!decision.allowed) throw new Error(decision.reason);
    expect(decision.surface?.entries.map((entry) => entry.apiId).sort()).toEqual([
      ACCOUNT_API,
      ORDERS_API,
      ORDERS_API,
    ]);
  });

  it("is refused past the agent's discovery scope, though the flow declares the API", async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({
        mode: 'allowlist',
        sourceKinds: ['api'],
        allowed: [{ sourceKind: 'api', integrationId: ORDERS_API }],
      }),
      harnessIntegrations: bothDeclared,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain('the calling agent cannot reach itself');
      expect(decision.reason).toContain(`"${ACCOUNT_API}"`);
    }
  });

  it('is refused for a tool the agent reaches but the flow does not declare', async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({ mode: 'all', sourceKinds: ['api'] }),
      harnessIntegrations: [{ integrationId: ORDERS_API }],
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(`no entry for \`${ACCOUNT_API}\``);
      expect(decision.reason).toContain('A harness run an agent called');
    }
  });

  it('names the entry to add to the declaration when the flow lacks the API', async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({ mode: 'all', sourceKinds: ['api'] }),
      harnessIntegrations: [{ integrationId: ORDERS_API }],
    });
    expect(decision).toEqual({
      allowed: false,
      reason:
        'host.harness.run with `capabilities` is not authorized: the grant ' +
        `\`${ACCOUNT_BINDING}\` reaches \`${ACCOUNT_API}/get_account\`, which the flow cannot ` +
        `grant (out_of_scope: its \`harnessIntegrations\` names no entry for \`${ACCOUNT_API}\` ` +
        `on binding \`${ACCOUNT_BINDING}\`). A harness run an agent called grants only what the ` +
        'agent can reach and its flow names in `harnessIntegrations`. The agent can reach this ' +
        'tool, so only the declaration lacks it. Add ' +
        `\`{"integrationId":"${ACCOUNT_API}","bindingId":"${ACCOUNT_BINDING}",` +
        `"toolNames":["get_account"]}\` to the agent definition's \`harnessIntegrations\`. ` +
        'Nothing was checked out. Send the run again without that grant, or with one the ' +
        'rule admits.',
    });
  });

  it('names the entry on the grant binding when an agent grants allTools past a bare entry', async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({ mode: 'all', sourceKinds: ['api'] }),
      harnessIntegrations: [{ integrationId: ORDERS_API, toolNames: ['get_orders_order_id'] }],
      capabilities: {
        operations: [],
        integrations: [integrationGrant({ integrationId: ORDERS_API, allTools: true })],
      },
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(
        'The agent can reach this tool, so only the declaration lacks it. The grant sets ' +
          `\`allTools\` on binding \`${ORDERS_BINDING}\`. Add ` +
          `\`{"integrationId":"${ORDERS_API}","bindingId":"${ORDERS_BINDING}"}\` to the agent ` +
          "definition's `harnessIntegrations`. Nothing was checked out.",
      );
    }
  });

  it('tells the agent to name the tool in the declaration when the flow declares an empty list', async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({ mode: 'all', sourceKinds: ['api'] }),
      harnessIntegrations: [],
    });
    expect(decision).toEqual({
      allowed: false,
      reason:
        'host.harness.run with `capabilities` is not authorized: the grant ' +
        `\`${ORDERS_BINDING}\` reaches \`${ORDERS_API}/get_orders_order_id\`, which the flow ` +
        'cannot grant (out_of_scope: it declares no `harnessIntegrations`). A harness run an ' +
        'agent called grants only what the agent can reach and its flow names in ' +
        '`harnessIntegrations`. The agent can reach this tool, so only the declaration lacks ' +
        'it. Name it there. Nothing was checked out. Send the run ' +
        'again without that grant, or with one the rule admits.',
    });
  });

  it('is refused when a step other than an agent turn scheduled it', async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({ mode: 'all', sourceKinds: ['api'] }),
      harnessIntegrations: bothDeclared,
      parent: { kind: 'step', stepId: 'transform', operationId: 'compute.code.run' },
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toContain('only an agent turn');
  });

  it('is refused when the execution that scheduled it cannot be read', async () => {
    const decision = await decideForAgentToolCall({
      runtimeState: deskAgentScope({ mode: 'all', sourceKinds: ['api'] }),
      harnessIntegrations: bothDeclared,
      parent: { kind: 'unread', stepExecutionId: 'exec-1' },
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toContain('its caller is unknown');
  });
});

describe('readHarnessRunParent', () => {
  it('reads nothing for a step whose tag names its agent, or a step with no parent', async () => {
    const hgetall = vi.fn(() => Promise.resolve({}));
    const redis = { hgetall } as never;
    await expect(readHarnessRunParent(redis, 't', harnessStep, 'exec-1')).resolves.toEqual(
      NO_HARNESS_RUN_PARENT,
    );
    await expect(readHarnessRunParent(redis, 't', flowStep, undefined)).resolves.toEqual(
      NO_HARNESS_RUN_PARENT,
    );
    expect(hgetall).not.toHaveBeenCalled();
  });

  it('reports a parent execution with no step state as unread', async () => {
    const redis = { hgetall: vi.fn(() => Promise.resolve({})) } as never;
    await expect(readHarnessRunParent(redis, 't', flowStep, 'exec-1')).resolves.toEqual({
      kind: 'unread',
      stepExecutionId: 'exec-1',
    });
  });
});

/**
 * A harness run an `agent.control.run_step` started, as the `mcp-runner` role
 * a schedule starts runs one operation. The child's `parent:` tag names the
 * run_step, so its caller is read from what scheduled the run_step.
 */
const TENANT = 'tenant-1';
const SESSION = '00000000-0000-4000-8000-00000000a001';
const RUN_STEP_EXEC = '00000000-0000-4000-8000-00000000a002';
const AGENT_TURN_EXEC = '00000000-0000-4000-8000-00000000a003';

function runStepChild(extraTags: string[] = []): StepDefinition {
  return {
    ...flowStep,
    stepId: 'dynamic_host_harness_run_1' as never,
    tags: ['dynamic', 'run_step', 'parent:run', `_routing:${RUN_STEP_EXEC}`, ...extraTags],
  };
}

async function seedStep(
  redis: Redis,
  stepExecutionId: string,
  stepId: string,
  operationId: string,
  parentStepExecutionId?: string,
): Promise<void> {
  await setStepState(redis, {
    stepExecutionId,
    tenantId: TENANT,
    sessionId: SESSION,
    stepId,
    stepType: 'agent',
    operationId,
    attempt: 1,
    status: 'SUCCEEDED',
    scheduledAt: Date.now(),
    inputRef: 'inline:e30=',
    idempotencyKey: `idem-${stepExecutionId}`,
    ...(parentStepExecutionId !== undefined ? { parentStepExecutionId } : {}),
  });
}

async function decideRunStepChild(args: {
  readonly redis: Redis;
  readonly stepDef: StepDefinition;
  readonly harnessIntegrations: unknown;
  readonly runtimeState?: unknown;
}) {
  return await decideHarnessBridgeGating({
    stepDef: args.stepDef,
    grant: writes,
    resolvedInput: input,
    spaceId: 'space-1',
    runtimeState: args.runtimeState as never,
    parent: await readHarnessRunParent(args.redis, TENANT, args.stepDef, undefined),
    harnessIntegrations: args.harnessIntegrations as never,
    loadInputs: () => Promise.resolve(inputs()),
  });
}

describe('a harness run an agent.control.run_step started', () => {
  let redis: Redis;
  beforeEach(async () => {
    redis = new RedisMock() as unknown as Redis;
    await redis.flushall();
  });

  it('is the flow’s own run when the flow ran the run_step, and holds what the flow declares', async () => {
    await seedStep(redis, RUN_STEP_EXEC, 'run', 'agent.control.run_step');
    expect(await readHarnessRunParent(redis, TENANT, runStepChild(), undefined)).toEqual(
      NO_HARNESS_RUN_PARENT,
    );
    const decision = await decideRunStepChild({
      redis,
      stepDef: runStepChild(),
      harnessIntegrations: bothDeclared,
    });
    if (!decision.allowed) throw new Error(decision.reason);
    expect(decision.surface?.entries).toHaveLength(3);
  });

  it('is refused past the declaration, with out_of_scope naming what is missing', async () => {
    await seedStep(redis, RUN_STEP_EXEC, 'run', 'agent.control.run_step');
    const decision = await decideRunStepChild({
      redis,
      stepDef: runStepChild(),
      harnessIntegrations: [{ integrationId: ORDERS_API }],
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain(
        `out_of_scope: its \`harnessIntegrations\` names no entry for \`${ACCOUNT_API}\``,
      );
      expect(decision.reason).not.toContain('the calling agent');
    }
  });

  it('is refused when the flow declares nothing, as an undeclared flow is today', async () => {
    await seedStep(redis, RUN_STEP_EXEC, 'run', 'agent.control.run_step');
    const decision = await decideRunStepChild({
      redis,
      stepDef: runStepChild(),
      harnessIntegrations: undefined,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain('out_of_scope: it declares no `harnessIntegrations`');
      expect(decision.reason).toContain('Nothing was checked out');
    }
  });

  it("is the agent's run when an agent turn scheduled the run_step, and the declaration never widens it", async () => {
    await seedStep(redis, AGENT_TURN_EXEC, 'desk_agent', 'ai.agent.turn');
    await seedStep(redis, RUN_STEP_EXEC, 'run', 'agent.control.run_step', AGENT_TURN_EXEC);
    expect(await readHarnessRunParent(redis, TENANT, runStepChild(), undefined)).toEqual(
      deskAgentTurn,
    );
    const decision = await decideRunStepChild({
      redis,
      stepDef: runStepChild(),
      harnessIntegrations: bothDeclared,
      runtimeState: deskAgentScope({
        mode: 'allowlist',
        sourceKinds: ['api'],
        allowed: [{ sourceKind: 'api', integrationId: ORDERS_API }],
      }),
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain('the calling agent cannot reach itself');
      expect(decision.reason).toContain(`"${ACCOUNT_API}"`);
    }
  });

  it('is refused when the run_step it came from cannot be read', async () => {
    const decision = await decideRunStepChild({
      redis,
      stepDef: runStepChild(),
      harnessIntegrations: bothDeclared,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toContain('its caller is unknown');
  });

  it("is refused when an agent tool call's run_step resolves to no agent turn", async () => {
    await seedStep(redis, RUN_STEP_EXEC, 'virtual_host_harness_run', 'agent.control.run_step');
    const decision = await decideRunStepChild({
      redis,
      stepDef: runStepChild(['_toolCallId:abc_0']),
      harnessIntegrations: bothDeclared,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.reason).toContain('an agent tool call started it');
  });
});
