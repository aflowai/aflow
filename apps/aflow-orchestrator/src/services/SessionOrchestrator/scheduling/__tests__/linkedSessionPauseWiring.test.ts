/**
 * Plan 351 D5, through applyResult: a write the target space's policy gates,
 * met inside a linked session, fails its step. The session never pauses, so
 * no Action Center item and no write-approval card can exist for it. The same
 * write in an ordinary session still parks for approval.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StepResultMessage } from '@aflow/schemas';

const fake = vi.hoisted(() => ({ runLinks: {} as Record<string, unknown> }));

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  return {
    ...actual,
    isSessionCorrupt: vi.fn(() => Promise.resolve(false)),
    getStepState: vi.fn(() =>
      Promise.resolve({ stepExecutionId: STEP_EXEC, status: 'STARTED', attempt: 1 }),
    ),
    getSessionStateSafe: vi.fn(() =>
      Promise.resolve({
        ok: true,
        state: {
          sessionId: SESSION,
          tenantId: TENANT,
          status: 'RUNNING',
          target: {},
          runtimeState: { variables: {} },
          ...fake.runLinks,
        },
      }),
    ),
    addStepResult: vi.fn(() => Promise.resolve()),
    updateSessionState: vi.fn(() => Promise.resolve()),
    updateStepState: vi.fn(() => Promise.resolve()),
    appendSessionEvent: vi.fn(() => Promise.resolve()),
    markSessionDirty: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('../../../StepService/index.js', () => ({
  failStep: vi.fn(() => Promise.resolve()),
  waitForInput: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: vi.fn(() =>
    Promise.resolve({ flowId: 'flow', version: '1', stateVariables: [], steps: [] }),
  ),
}));

vi.mock('../../handlers/pausedSessionRouting.js', () => ({
  routeSessionPauseToSubscribers: vi.fn(() => Promise.resolve()),
}));

vi.mock('../../handlers/enqueueDelegationCompletion.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../handlers/enqueueDelegationCompletion.js')>();
  return { ...actual, enqueuePendingAndReconcile: vi.fn(() => Promise.resolve()) };
});

vi.mock('../../../../lib/orchestratorLogger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/orchestratorLogger.js')>();
  return { ...actual, logOrchestratorError: vi.fn() };
});

import { addStepResult } from '@aflow/redis';
import { waitForInput } from '../../../StepService/index.js';
import type { SessionOrchestratorBindings } from '../../lifecycle/context.js';
import { createApplyResult } from '../applyResult.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SESSION = '33333333-3333-4333-9333-333333333333';
const STEP_EXEC = '44444444-4444-4444-9444-444444444444';

const writeApproval = {
  kind: 'write_approval',
  target: 'api',
  apiId: 'alpaca',
  endpointId: 'create_order',
  endpointName: 'Create order',
  method: 'POST',
  urlHost: 'paper-api.alpaca.markets',
  writeRiskTier: 'high',
  requestHash: 'a'.repeat(64),
};

function pausedWrite(): StepResultMessage {
  return {
    messageVersion: 1,
    tenantId: TENANT,
    sessionId: SESSION,
    stepExecutionId: STEP_EXEC,
    stepId: 'virtual_api_alpaca_create_order_1',
    stepType: 'api',
    operationId: 'api.http.call',
    attempt: 1,
    idempotencyKey: 'idem-1',
    status: 'PAUSED',
    requestedInputRef: 'redis://request-1',
    traceId: 'trace-1',
    finishedAtMs: Date.now(),
  } as unknown as StepResultMessage;
}

function applyResult() {
  const bindings = {
    deps: {
      redis: {} as never,
      payloadStore: { retrieve: vi.fn(() => Promise.resolve(writeApproval)) } as never,
      consumerName: 'test',
      db: {} as never,
    },
    harnessDeps: {} as never,
    scheduleStep: vi.fn(),
    failRunWithCleanup: vi.fn(),
  } as unknown as SessionOrchestratorBindings;
  return createApplyResult(bindings);
}

describe('applyResult — a gated write inside a linked session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.runLinks = {};
  });

  it('fails the step with a permission error and parks nothing', async () => {
    fake.runLinks = {
      linkCallerJson: JSON.stringify({
        callingSpaceId: '55555555-5555-4555-8555-555555555555',
        callingSpaceName: 'Trading Joe',
        callingAgentName: 'Helmsman',
        halfId: '66666666-6666-4666-8666-666666666666',
        callingSessionId: '77777777-7777-4777-8777-777777777777',
      }),
    };

    await applyResult()({ result: pausedWrite(), messageId: '1-0' });

    expect(waitForInput).not.toHaveBeenCalled();
    const failed = vi.mocked(addStepResult).mock.calls[0]?.[1];
    expect(failed).toMatchObject({
      status: 'FAILED',
      stepExecutionId: STEP_EXEC,
      error: { classification: 'permission', retryable: false },
    });
    expect(failed?.requestedInputRef).toBeUndefined();
  });

  it('parks the same write for approval in an ordinary session', async () => {
    await applyResult()({ result: pausedWrite(), messageId: '1-0' });

    expect(waitForInput).toHaveBeenCalledTimes(1);
    expect(addStepResult).not.toHaveBeenCalled();
  });
});
