/**
 * A flow branches on a transition edge's `when`. The succeeded step's output
 * and the session's inline state decide which edge the orchestrator takes.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  return {
    ...actual,
    atomicCompleteStep: vi.fn().mockResolvedValue(undefined),
    markRunInactive: vi.fn().mockResolvedValue(undefined),
    removeBarrierWatchdog: vi.fn().mockResolvedValue(undefined),
    setAppletFocus: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../../../../lib/orchestratorLogger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/orchestratorLogger.js')>();
  return { ...actual, logOrchestratorError: vi.fn() };
});

vi.mock('../forwardChildEvent.js', () => ({
  forwardEventToParent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../enqueueDelegationCompletion.js', () => ({
  enqueuePendingAndReconcile: vi.fn().mockResolvedValue(undefined),
  isDelegationUpsertFailure: () => false,
}));

import type { AgentDefinition, StepDefinition } from '@aflow/schemas';
import { atomicCompleteStep, type SessionHotState, type StepHotState } from '@aflow/redis';
import type { PayloadStore } from '@aflow/payload-store';
import { applyStepSucceeded, type ApplyStepSucceededParams } from '../applyStepSucceeded.js';
import type { ScheduleStepParams } from '../../types.js';
import {
  REF_STATE_ROUTING_FAILED,
  RefStateRoutingError,
  UnreadOutputRoutingError,
} from '../../helpers/runtimeState.js';
import { logOrchestratorError } from '../../../../lib/orchestratorLogger.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SESSION = '22222222-2222-4222-9222-222222222222';
const STEP_EXEC = '33333333-3333-4333-9333-333333333333';
const NOW = 1_800_000_000_000;

function plainStep(stepId: string, next: StepDefinition['onSuccess']['next']): StepDefinition {
  return {
    stepId,
    stepType: 'memory',
    operation: 'memory.store.put',
    name: stepId,
    config: {},
    tags: [],
    optional: false,
    onSuccess: { next },
    onFailure: { next: [] },
  } as unknown as StepDefinition;
}

const COMMISSION = plainStep('commission', [
  { stepId: 'report-no-patch', when: 'output.patchRef == null', priority: 80 },
  { stepId: 'dry-run', when: "state.mode == 'dry'", priority: 70 },
  { stepId: 'publish', priority: 50 },
] as StepDefinition['onSuccess']['next']);

function params(
  output: unknown,
  variables: Record<string, unknown>,
  scheduleStep: ApplyStepSucceededParams['scheduleStep'],
): ApplyStepSucceededParams {
  const agentDef = {
    agentId: 'agent-1',
    name: 'desk',
    version: '1',
    steps: [
      COMMISSION,
      plainStep('report-no-patch', []),
      plainStep('dry-run', []),
      plainStep('publish', []),
    ],
    startStepId: COMMISSION.stepId,
    stateVariables: [],
  } as unknown as AgentDefinition;

  return {
    redis: {} as never,
    payloadStore: {
      retrieve: async () => output,
      store: async () => 'inline:e30=',
    } as unknown as PayloadStore,
    result: {
      tenantId: TENANT,
      sessionId: SESSION,
      stepId: COMMISSION.stepId,
      stepExecutionId: STEP_EXEC,
      stepType: 'memory',
      operationId: 'memory.store.put',
      attempt: 1,
      outputRef: 'inline:e30=',
      traceId: 'trace-1',
      nowMs: NOW,
    },
    runHotState: {
      tenantId: TENANT,
      sessionId: SESSION,
      status: 'RUNNING',
      variables: {},
    } as unknown as SessionHotState,
    stepDef: COMMISSION,
    stepState: { stepExecutionId: STEP_EXEC, attempt: 1 } as unknown as StepHotState,
    agentDef,
    stepUpdates: { stepExecutionId: STEP_EXEC, startedAt: NOW - 1000 },
    currentRuntimeState: { version: 1, variables, updatedAtMs: NOW },
    scheduleStep,
  };
}

function inline(value: unknown): Record<string, unknown> {
  return { ref: { kind: 'inline', value }, updatedAtMs: NOW, version: 1 };
}

const BY_REF = { ref: { kind: 'ref', payloadRef: 'gcs://x' }, updatedAtMs: NOW, version: 1 };

const USAGE = {
  model: 'test-model',
  promptTokens: 10,
  completionTokens: 5,
  totalTokens: 15,
  totalCostUsd: 0.01,
} as unknown as NonNullable<ApplyStepSucceededParams['result']['usage']>;

async function nextStepFor(output: unknown, variables: Record<string, unknown> = {}) {
  const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
  await applyStepSucceeded(params(output, variables, scheduleStep));
  return scheduleStep.mock.calls[0]?.[0].stepId;
}

/** Route the commission step's success over `step`'s edges instead. */
async function nextStepOn(
  step: StepDefinition,
  output: unknown,
  variables: Record<string, unknown> = {},
) {
  const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
  const p = params(output, variables, scheduleStep);
  p.stepDef = step;
  p.agentDef = { ...p.agentDef, steps: [step, ...p.agentDef.steps.slice(1)] };
  await applyStepSucceeded(p);
  return scheduleStep.mock.calls[0]?.[0].stepId;
}

describe('a flow branching on a when edge', () => {
  beforeEach(() => {
    vi.stubEnv('RECOVERY_EVENTS_ENABLED', 'false');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('takes the when edge where the output satisfies its condition', async () => {
    expect(await nextStepFor({ patchRef: null })).toBe('report-no-patch');
  });

  it('skips the when edge where the condition does not hold', async () => {
    expect(await nextStepFor({ patchRef: 'ref-1' })).toBe('publish');
  });

  it('reads inline state for a condition', async () => {
    expect(await nextStepFor({ patchRef: 'ref-1' }, { mode: inline('dry') })).toBe('dry-run');
    expect(await nextStepFor({ patchRef: 'ref-1' }, { mode: inline('live') })).toBe('publish');
  });

  it('throws RefStateRoutingError for applyResult to log, instead of routing on a state variable held by reference', async () => {
    vi.mocked(logOrchestratorError).mockClear();
    vi.mocked(atomicCompleteStep).mockClear();
    const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
    const routed = applyStepSucceeded(
      params({ patchRef: 'ref-1' }, { mode: BY_REF }, scheduleStep),
    );
    await expect(routed).rejects.toThrow(RefStateRoutingError);
    await expect(routed).rejects.toMatchObject({ code: REF_STATE_ROUTING_FAILED });
    expect(scheduleStep).not.toHaveBeenCalled();
    expect(vi.mocked(logOrchestratorError)).not.toHaveBeenCalled();
  });

  it('records the step success before it throws the routing error', async () => {
    vi.mocked(atomicCompleteStep).mockClear();
    const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
    const p = params({ patchRef: 'ref-1' }, { mode: BY_REF }, scheduleStep);
    p.result.usage = USAGE;
    await expect(applyStepSucceeded(p)).rejects.toThrow(RefStateRoutingError);

    expect(atomicCompleteStep).toHaveBeenCalledTimes(1);
    const [, tenantId, stepUpdates, runUpdates, event] =
      vi.mocked(atomicCompleteStep).mock.calls[0]!;
    expect(tenantId).toBe(TENANT);
    expect(stepUpdates).toBe(p.stepUpdates);
    expect(runUpdates).toMatchObject({ sessionId: SESSION, usageSummary: { totalTokens: 15 } });
    expect(runUpdates).not.toHaveProperty('status');
    expect(event).toMatchObject({
      eventType: 'StepSucceeded',
      stepExecutionId: STEP_EXEC,
      outputRef: 'inline:e30=',
      usage: USAGE,
    });
  });

  it('routes on a higher-priority edge without a when before it reaches one that reads a variable held by reference', async () => {
    const step = plainStep('commission', [
      { stepId: 'dry-run', when: "state.mode == 'dry'", priority: 40 },
      { stepId: 'publish', priority: 60 },
    ] as StepDefinition['onSuccess']['next']);
    expect(await nextStepOn(step, { patchRef: 'ref-1' }, { mode: BY_REF })).toBe('publish');
  });

  it('routes on a higher-priority edge whose when holds before it reaches one that reads a variable held by reference', async () => {
    const step = plainStep('commission', [
      { stepId: 'dry-run', when: "state.mode == 'dry'", priority: 40 },
      { stepId: 'report-no-patch', when: 'output.patchRef == null', priority: 60 },
      { stepId: 'publish', priority: 10 },
    ] as StepDefinition['onSuccess']['next']);
    expect(await nextStepOn(step, { patchRef: null }, { mode: BY_REF })).toBe('report-no-patch');
    await expect(nextStepOn(step, { patchRef: 'ref-1' }, { mode: BY_REF })).rejects.toThrow(
      RefStateRoutingError,
    );
  });

  it('routes on a missing state variable as before', async () => {
    expect(await nextStepFor({ patchRef: 'ref-1' }, {})).toBe('publish');
  });
});

describe('a when edge on an output that cannot be read', () => {
  beforeEach(() => {
    vi.stubEnv('RECOVERY_EVENTS_ENABLED', 'false');
    vi.mocked(logOrchestratorError).mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(logOrchestratorError).mockClear();
  });

  function unreadable(
    next: StepDefinition['onSuccess']['next'],
    scheduleStep: ApplyStepSucceededParams['scheduleStep'],
  ): ApplyStepSucceededParams {
    const p = params(undefined, {}, scheduleStep);
    const step = plainStep('commission', next);
    p.stepDef = step;
    p.agentDef = { ...p.agentDef, steps: [step, ...p.agentDef.steps.slice(1)] };
    p.payloadStore = {
      retrieve: async () => {
        throw new Error('store unavailable');
      },
      store: async () => 'inline:e30=',
    } as unknown as PayloadStore;
    return p;
  }

  it.each([
    ['a negated condition', '!output.approved'],
    ['a null comparison', 'output.patchRef == null'],
  ])(
    'throws UnreadOutputRoutingError for applyResult to log, instead of routing on %s',
    async (_label, when) => {
      const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
      const next = [
        { stepId: 'report-no-patch', when, priority: 80 },
        { stepId: 'publish', priority: 50 },
      ] as StepDefinition['onSuccess']['next'];

      const routed = applyStepSucceeded(unreadable(next, scheduleStep));
      await expect(routed).rejects.toThrow(UnreadOutputRoutingError);
      await expect(routed).rejects.toMatchObject({ code: REF_STATE_ROUTING_FAILED });
      expect(scheduleStep).not.toHaveBeenCalled();
      expect(vi.mocked(logOrchestratorError)).not.toHaveBeenCalled();
    },
  );

  it('records the step success before it throws UnreadOutputRoutingError', async () => {
    vi.mocked(atomicCompleteStep).mockClear();
    const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
    const next = [
      { stepId: 'report-no-patch', when: '!output.approved', priority: 80 },
    ] as StepDefinition['onSuccess']['next'];

    await expect(applyStepSucceeded(unreadable(next, scheduleStep))).rejects.toThrow(
      UnreadOutputRoutingError,
    );
    expect(atomicCompleteStep).toHaveBeenCalledTimes(1);
    expect(vi.mocked(atomicCompleteStep).mock.calls[0]![4]).toMatchObject({
      eventType: 'StepSucceeded',
      stepExecutionId: STEP_EXEC,
    });
  });

  it('routes on a higher-priority edge whose when holds before it reaches one that reads the output', async () => {
    const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
    const next = [
      { stepId: 'report-no-patch', when: '!output.approved', priority: 40 },
      { stepId: 'dry-run', when: "state.mode == 'dry'", priority: 70 },
    ] as StepDefinition['onSuccess']['next'];
    const p = unreadable(next, scheduleStep);
    p.currentRuntimeState = { ...p.currentRuntimeState, variables: { mode: inline('dry') } };

    await applyStepSucceeded(p);
    expect(scheduleStep.mock.calls[0]?.[0].stepId).toBe('dry-run');
  });

  it('routes as before when no condition reads the output', async () => {
    const scheduleStep = vi.fn(async (_p: ScheduleStepParams) => STEP_EXEC as never);
    const next = [
      { stepId: 'dry-run', when: "state.mode == 'dry'", priority: 70 },
      { stepId: 'publish', priority: 50 },
    ] as StepDefinition['onSuccess']['next'];

    await applyStepSucceeded(unreadable(next, scheduleStep));
    expect(scheduleStep.mock.calls[0]?.[0].stepId).toBe('publish');
  });
});
