/**
 * Contract (Gap A §3.2): a harness run's integration grants are judged once,
 * at scheduling, before any checkout. Its surface reaches no further than the
 * run's own grant and the calling agent's discovery scope.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RunAccessGrant, StepDefinition } from '@aflow/schemas';
import { DISCOVERY_SCOPE_VAR } from '../SessionOrchestrator/helpers/agentTurn.js';
import { decideHarnessBridgeGating } from './harnessBridgeGating.js';
import { capabilities, inputs } from '../harnessBridge/__tests__/fixtures.js';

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
        loadInputs,
      }),
    ).resolves.toEqual({ allowed: true, surface: null });
    expect(loadInputs).not.toHaveBeenCalled();
  });
});
