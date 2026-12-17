/**
 * Contract: a step whose output mapping throws OutputMappingError fails its run
 * under OUTPUT_MAPPING_FAILED, whether the step is an agent turn or any other
 * step. The handlers that apply the mapping are stand-ins that throw, so the
 * assertions read how applyResult fails the run. A failed step whose onFailure
 * `when` reads a state variable held by reference fails its run under
 * REF_STATE_ROUTING_FAILED, logged once. Its step failure is recorded first,
 * and the run reaches its harness or parent. A succeeded step whose `when`
 * reads such a variable, or an output that could not be read, fails the run
 * under the same code, logged once with failRun's own line left out, and a
 * workflow-runner run then reaches its harness.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StepResultMessage } from '@aflow/schemas';

const fake = vi.hoisted(() => ({
  stepDef: null as Record<string, unknown> | null,
  variables: {} as Record<string, unknown>,
  runLinks: {} as Record<string, unknown>,
}));

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  return {
    ...actual,
    isSessionCorrupt: vi.fn(() => Promise.resolve(false)),
    getStepState: vi.fn(() =>
      Promise.resolve({
        stepExecutionId: STEP_EXEC,
        status: 'STARTED',
        attempt: 1,
        inputRef: 'inline:e30=',
      }),
    ),
    getSessionStateSafe: vi.fn(() =>
      Promise.resolve({
        ok: true,
        state: {
          sessionId: SESSION,
          tenantId: TENANT,
          status: 'RUNNING',
          target: {},
          runtimeState: { variables: fake.variables },
          ...fake.runLinks,
        },
      }),
    ),
    markRunInactive: vi.fn(() => Promise.resolve()),
    updateSessionState: vi.fn(() => Promise.resolve()),
    appendSessionEvent: vi.fn(() => Promise.resolve()),
    markSessionDirty: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('../../helpers/recoveryEmitter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../helpers/recoveryEmitter.js')>();
  return { ...actual, buildRunStatusChangedRecoveryEvent: vi.fn(() => Promise.resolve([])) };
});

vi.mock('../../handlers/forwardChildEvent.js', () => ({
  forwardEventToParent: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../../StepService/index.js', () => ({
  failStep: vi.fn(() => Promise.resolve()),
  waitForInput: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../../cybernetic/WorkflowRunHarness.js', () => ({
  routeRunnerTerminalToHarness: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../handlers/enqueueDelegationCompletion.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../handlers/enqueueDelegationCompletion.js')>();
  return { ...actual, enqueuePendingAndReconcile: vi.fn(() => Promise.resolve()) };
});

vi.mock('../../helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: vi.fn(() =>
    Promise.resolve({
      flowId: 'flow',
      version: '1',
      stateVariables: [],
      steps: fake.stepDef ? [fake.stepDef] : [],
    }),
  ),
}));

vi.mock('../../../../lib/orchestratorLogger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/orchestratorLogger.js')>();
  return { ...actual, logOrchestratorError: vi.fn() };
});

vi.mock('../../handlers/applyAgentDecision.js', () => ({
  applyAgentDecision: vi.fn(),
}));

vi.mock('../../handlers/applyStepSucceeded.js', () => ({
  applyStepSucceeded: vi.fn(),
}));

vi.mock('../../handlers/applyHistoryUpdate.js', () => ({
  applyHistoryUpdate: vi.fn((...args: unknown[]) => Promise.resolve(args[7]) as Promise<unknown>),
}));

import { applyAgentDecision } from '../../handlers/applyAgentDecision.js';
import { applyStepSucceeded } from '../../handlers/applyStepSucceeded.js';
import { enqueuePendingAndReconcile } from '../../handlers/enqueueDelegationCompletion.js';
import { failStep } from '../../../StepService/index.js';
import { failRun } from '../../handlers/failRun.js';
import { routeRunnerTerminalToHarness } from '../../../cybernetic/WorkflowRunHarness.js';
import {
  OUTPUT_MAPPING_FAILED,
  OutputMappingError,
  REF_STATE_ROUTING_FAILED,
  RefStateRoutingError,
  UnreadOutputRoutingError,
} from '../../helpers/runtimeState.js';
import { logOrchestratorError } from '../../../../lib/orchestratorLogger.js';
import type { SessionOrchestratorBindings } from '../../lifecycle/context.js';
import { createApplyResult } from '../applyResult.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SESSION = '33333333-3333-4333-9333-333333333333';
const STEP_EXEC = '44444444-4444-4444-9444-444444444444';

function stepDef(stepId: string, operation: string): Record<string, unknown> {
  return {
    stepId,
    stepType: 'ai',
    operation,
    name: stepId,
    config: {},
    tags: [],
    optional: false,
    outputMapping: { response: 'state.reply' },
    onSuccess: { next: [] },
    onFailure: { next: [] },
  };
}

function succeeded(stepId: string, operationId: string): StepResultMessage {
  return {
    messageVersion: 1,
    tenantId: TENANT,
    sessionId: SESSION,
    stepExecutionId: STEP_EXEC,
    stepId,
    stepType: 'ai',
    operationId,
    attempt: 1,
    idempotencyKey: 'idem-1',
    status: 'SUCCEEDED',
    traceId: 'trace-1',
    outputRef: 'inline:e30=',
  } as unknown as StepResultMessage;
}

// The real failRun stands behind failRunWithCleanup, so a test counts every
// error line a failed run writes, failRun's own included.
function applyResult() {
  const failRunWithCleanup = vi.fn<SessionOrchestratorBindings['failRunWithCleanup']>(
    (tenantId, runId, errorCode, errorMessage, classification, options) =>
      failRun({} as never, tenantId, runId, errorCode, errorMessage, classification, options),
  );
  const bindings = {
    deps: { redis: {} as never, payloadStore: {} as never, consumerName: 'test', db: {} as never },
    harnessDeps: {} as never,
    scheduleStep: vi.fn(),
    failRunWithCleanup,
  } as unknown as SessionOrchestratorBindings;
  return { run: createApplyResult(bindings), failRunWithCleanup };
}

describe('applyResult — an output mapping that cannot be applied', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.stepDef = null;
    fake.variables = {};
  });

  it('fails the run under OUTPUT_MAPPING_FAILED when an agent turn throws it', async () => {
    fake.stepDef = stepDef('agent', 'ai.agent.turn');
    const mappingError = new OutputMappingError(
      'agent',
      'read the step output',
      new Error('payload not found'),
    );
    vi.mocked(applyAgentDecision).mockRejectedValueOnce(mappingError);
    const { run, failRunWithCleanup } = applyResult();

    await run({ result: succeeded('agent', 'ai.agent.turn'), messageId: '1-0' });

    expect(failRunWithCleanup).toHaveBeenCalledTimes(1);
    expect(failRunWithCleanup).toHaveBeenCalledWith(
      TENANT,
      SESSION,
      OUTPUT_MAPPING_FAILED,
      mappingError.message,
      undefined,
      { alreadyLogged: true },
    );
    expect(applyStepSucceeded).not.toHaveBeenCalled();
  });

  it('fails the run under OUTPUT_MAPPING_FAILED when a step success throws it', async () => {
    fake.stepDef = stepDef('draft', 'ai.text.generate');
    const mappingError = new OutputMappingError(
      'draft',
      'read the step output',
      new Error('payload not found'),
    );
    vi.mocked(applyStepSucceeded).mockRejectedValueOnce(mappingError);
    const { run, failRunWithCleanup } = applyResult();

    await run({ result: succeeded('draft', 'ai.text.generate'), messageId: '1-0' });

    expect(failRunWithCleanup).toHaveBeenCalledTimes(1);
    expect(failRunWithCleanup).toHaveBeenCalledWith(
      TENANT,
      SESSION,
      OUTPUT_MAPPING_FAILED,
      mappingError.message,
      undefined,
      { alreadyLogged: true },
    );
  });
});

describe('applyResult — an onFailure condition on a state variable held by reference', () => {
  const usage = { inputTokens: 10, outputTokens: 5 };

  function failed(): StepResultMessage {
    return {
      ...succeeded('fetch', 'api.http.call'),
      status: 'FAILED',
      outputRef: null,
      errorRef: 'inline:ZXJy',
      usage,
      error: { code: 'HTTP_500', message: 'upstream failed', retryable: false },
    } as unknown as StepResultMessage;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    fake.runLinks = {};
    fake.stepDef = {
      ...stepDef('fetch', 'api.http.call'),
      onFailure: { next: [{ stepId: 'recover', when: '!state.mode', priority: 50 }] },
    };
    fake.variables = {
      mode: { ref: { kind: 'ref', payloadRef: 'gcs://x' }, updatedAtMs: 1, version: 1 },
    };
  });

  it('records the step failure and fails the run under REF_STATE_ROUTING_FAILED, logged once', async () => {
    const { run, failRunWithCleanup } = applyResult();

    await run({ result: failed(), messageId: '1-0' });

    expect(failStep).toHaveBeenCalledTimes(1);
    const [, ctx, stepError, opts] = vi.mocked(failStep).mock.calls[0]!;
    expect(ctx).toMatchObject({ stepExecutionId: STEP_EXEC });
    expect(stepError).toEqual({ code: 'HTTP_500', message: 'upstream failed' });
    expect(opts).toMatchObject({
      errorRef: 'inline:ZXJy',
      usage,
      runStateUpdates: { status: 'FAILED' },
    });
    const sessionFailed = opts?.additionalEvents?.[0];
    expect(sessionFailed?.eventType).toBe('SessionFailed');
    expect(sessionFailed?.metadata).toMatchObject({ errorCode: REF_STATE_ROUTING_FAILED });
    expect(failRunWithCleanup).not.toHaveBeenCalled();
    expect(vi.mocked(logOrchestratorError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logOrchestratorError)).toHaveBeenCalledWith(
      expect.stringContaining('transition condition'),
      expect.any(RefStateRoutingError),
      expect.objectContaining({ stepId: 'fetch' }),
    );
  });

  it('routes a workflow-runner run to its harness as FAILED with the routing error', async () => {
    const workflowExecution = { runId: 'wf-run-1', taskId: 'task-a', attempt: 1 };
    fake.runLinks = { workflowExecution };
    const { run } = applyResult();

    await run({ result: failed(), messageId: '1-0' });

    expect(failStep).toHaveBeenCalledTimes(1);
    expect(routeRunnerTerminalToHarness).toHaveBeenCalledTimes(1);
    expect(routeRunnerTerminalToHarness).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ workflowExecution }),
      'FAILED',
      {
        errorRef: 'inline:ZXJy',
        failureReason: expect.stringContaining('state.mode') as unknown,
      },
    );
    expect(vi.mocked(failStep).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(routeRunnerTerminalToHarness).mock.invocationCallOrder[0]!,
    );
  });

  it('hands the routing error to a waiting parent run', async () => {
    fake.runLinks = { parentSessionId: 'parent-1', parentStepExecutionId: 'parent-step-1' };
    const { run } = applyResult();

    await run({ result: failed(), messageId: '1-0' });

    expect(enqueuePendingAndReconcile).toHaveBeenCalledWith(
      expect.objectContaining({
        parentRunId: 'parent-1',
        childError: expect.objectContaining({ code: REF_STATE_ROUTING_FAILED }) as unknown,
      }),
    );
    expect(routeRunnerTerminalToHarness).not.toHaveBeenCalled();
  });
});

describe('applyResult — a success condition that reads a value it cannot read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.runLinks = {};
    fake.stepDef = null;
    fake.variables = {};
  });

  it.each([
    ['a state variable held by reference', () => new RefStateRoutingError('draft', 'mode')],
    [
      'an output that could not be read',
      () => new UnreadOutputRoutingError('draft', new Error('store unavailable')),
    ],
  ])(
    'fails the run under REF_STATE_ROUTING_FAILED and logs it once on %s',
    async (_label, makeError) => {
      fake.stepDef = stepDef('draft', 'ai.text.generate');
      const routingError = makeError();
      vi.mocked(applyStepSucceeded).mockRejectedValueOnce(routingError);
      const { run, failRunWithCleanup } = applyResult();

      await run({ result: succeeded('draft', 'ai.text.generate'), messageId: '1-0' });

      expect(failRunWithCleanup).toHaveBeenCalledTimes(1);
      expect(failRunWithCleanup).toHaveBeenCalledWith(
        TENANT,
        SESSION,
        REF_STATE_ROUTING_FAILED,
        routingError.message,
        undefined,
        { alreadyLogged: true },
      );
      expect(vi.mocked(logOrchestratorError).mock.calls).toHaveLength(1);
      expect(vi.mocked(logOrchestratorError)).toHaveBeenCalledWith(
        expect.stringContaining('transition condition'),
        routingError,
        expect.objectContaining({ stepId: 'draft' }),
      );
    },
  );

  it('fails the run under REF_STATE_ROUTING_FAILED when an agent turn hands off to the success path', async () => {
    fake.stepDef = stepDef('agent', 'ai.agent.turn');
    const routingError = new RefStateRoutingError('agent', 'mode');
    vi.mocked(applyAgentDecision).mockRejectedValueOnce(routingError);
    const { run, failRunWithCleanup } = applyResult();

    await run({ result: succeeded('agent', 'ai.agent.turn'), messageId: '1-0' });

    expect(failRunWithCleanup).toHaveBeenCalledTimes(1);
    expect(failRunWithCleanup).toHaveBeenCalledWith(
      TENANT,
      SESSION,
      REF_STATE_ROUTING_FAILED,
      routingError.message,
      undefined,
      { alreadyLogged: true },
    );
    expect(vi.mocked(logOrchestratorError).mock.calls).toHaveLength(1);
    expect(vi.mocked(logOrchestratorError)).toHaveBeenCalledWith(
      expect.stringContaining('transition condition'),
      routingError,
      expect.objectContaining({ stepId: 'agent' }),
    );
  });

  it.each([
    ['a step success', 'draft', 'ai.text.generate'],
    ['an agent turn handing off to the success path', 'agent', 'ai.agent.turn'],
  ])(
    'routes a workflow-runner run to its harness as FAILED after it fails the run on %s',
    async (_label, stepId, operationId) => {
      const workflowExecution = { runId: 'wf-run-1', taskId: 'task-a', attempt: 1 };
      fake.runLinks = { workflowExecution };
      fake.stepDef = stepDef(stepId, operationId);
      const routingError = new RefStateRoutingError(stepId, 'mode');
      vi.mocked(
        operationId === 'ai.agent.turn' ? applyAgentDecision : applyStepSucceeded,
      ).mockRejectedValueOnce(routingError);
      const { run, failRunWithCleanup } = applyResult();

      await run({ result: succeeded(stepId, operationId), messageId: '1-0' });

      expect(failRunWithCleanup).toHaveBeenCalledTimes(1);
      expect(routeRunnerTerminalToHarness).toHaveBeenCalledTimes(1);
      expect(routeRunnerTerminalToHarness).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ workflowExecution }),
        'FAILED',
        { errorRef: null, failureReason: routingError.message },
      );
      expect(failRunWithCleanup.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(routeRunnerTerminalToHarness).mock.invocationCallOrder[0]!,
      );
    },
  );

  it('leaves a run with no workflow execution to failRun alone', async () => {
    fake.stepDef = stepDef('draft', 'ai.text.generate');
    vi.mocked(applyStepSucceeded).mockRejectedValueOnce(
      new UnreadOutputRoutingError('draft', new Error('store unavailable')),
    );
    const { run, failRunWithCleanup } = applyResult();

    await run({ result: succeeded('draft', 'ai.text.generate'), messageId: '1-0' });

    expect(failRunWithCleanup).toHaveBeenCalledTimes(1);
    expect(routeRunnerTerminalToHarness).not.toHaveBeenCalled();
  });
});
