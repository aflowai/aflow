/**
 * Contract: a step whose output mapping throws OutputMappingError fails its run
 * under OUTPUT_MAPPING_FAILED, whether the step is an agent turn or any other
 * step. The handlers that apply the mapping are stand-ins that throw, so the
 * assertions read how applyResult fails the run. A failed step whose onFailure
 * `when` reads a state variable held by reference fails its run under
 * REF_STATE_ROUTING_FAILED, logged once. A succeeded step whose `when` reads
 * such a variable, or an output that could not be read, fails the same way.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StepResultMessage } from '@aflow/schemas';

const fake = vi.hoisted(() => ({
  stepDef: null as Record<string, unknown> | null,
  variables: {} as Record<string, unknown>,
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
        },
      }),
    ),
  };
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

import { applyAgentDecision } from '../../handlers/applyAgentDecision.js';
import { applyStepSucceeded } from '../../handlers/applyStepSucceeded.js';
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

function applyResult() {
  const failRunWithCleanup = vi.fn(() => Promise.resolve());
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
    );
  });
});

describe('applyResult — an onFailure condition on a state variable held by reference', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.variables = {};
  });

  it('fails the run under REF_STATE_ROUTING_FAILED and logs it once', async () => {
    fake.stepDef = {
      ...stepDef('fetch', 'api.http.call'),
      onFailure: { next: [{ stepId: 'recover', when: '!state.mode', priority: 50 }] },
    };
    fake.variables = {
      mode: { ref: { kind: 'ref', payloadRef: 'gcs://x' }, updatedAtMs: 1, version: 1 },
    };
    const { run, failRunWithCleanup } = applyResult();

    await run({
      result: {
        ...succeeded('fetch', 'api.http.call'),
        status: 'FAILED',
        outputRef: null,
        error: { code: 'HTTP_500', message: 'upstream failed', retryable: false },
      } as unknown as StepResultMessage,
      messageId: '1-0',
    });

    expect(failRunWithCleanup).toHaveBeenCalledTimes(1);
    expect(failRunWithCleanup).toHaveBeenCalledWith(
      TENANT,
      SESSION,
      REF_STATE_ROUTING_FAILED,
      expect.stringContaining('state.mode'),
    );
    expect(vi.mocked(logOrchestratorError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logOrchestratorError)).toHaveBeenCalledWith(
      expect.stringContaining('transition condition'),
      expect.any(RefStateRoutingError),
      expect.objectContaining({ stepId: 'fetch' }),
    );
  });
});

describe('applyResult — a success condition that reads a value it cannot read', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
      );
      expect(vi.mocked(logOrchestratorError)).toHaveBeenCalledTimes(1);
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
    );
    const routingLogs = vi
      .mocked(logOrchestratorError)
      .mock.calls.filter(([, err]) => err === routingError);
    expect(routingLogs).toHaveLength(1);
  });
});
