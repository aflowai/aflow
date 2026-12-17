/**
 * A guardrail block on a harness's bridged call answers the harness with the
 * block, as a failed call does, and leaves the session running (Plan 328 D3).
 * The same block on any other step still fails the session.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HARNESS_BRIDGE_CALL_ID_TAG_PREFIX,
  HARNESS_BRIDGE_PARENT_EXECUTION_TAG_PREFIX,
  HARNESS_BRIDGE_TAG,
} from '@aflow/schemas';

const blocked = vi.fn();
const succeeded = vi.fn();
vi.mock('../../../harnessBridge/calls.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../harnessBridge/calls.js')>()),
  applyBridgeCallBlocked: (...args: unknown[]) => blocked(...args) as unknown,
  applyBridgeCallSucceeded: (...args: unknown[]) => succeeded(...args) as unknown,
}));

import { applyStepSucceeded, type ApplyStepSucceededParams } from '../applyStepSucceeded.js';

const HARNESS = '44444444-4444-4444-9444-000000000001';

const guardrailGate = {
  check: vi.fn(async () => ({
    passed: false,
    action: 'block',
    violations: [{ type: 'pii', railId: 'rail-1', message: 'Holds an account number' }],
  })),
};

function params(tags: string[]): ApplyStepSucceededParams {
  return {
    redis: {} as never,
    payloadStore: {} as never,
    result: {
      tenantId: 't-1',
      sessionId: 's-1',
      stepId: 'bridge_call',
      stepExecutionId: 'child-1',
      stepType: 'api',
      operationId: 'api.http.call',
      attempt: 1,
      outputRef: 'inline:e30=',
      traceId: 'trace-1',
      nowMs: 1_000,
    },
    runHotState: { target: { kind: 'platform-role', systemRole: 'helmsman' } } as never,
    stepDef: { stepId: 'bridge_call', name: 'Read order', tags } as never,
    stepState: {} as never,
    agentDef: {} as never,
    stepUpdates: { stepExecutionId: 'child-1' },
    currentRuntimeState: {} as never,
    scheduleStep: vi.fn(),
    guardrailGate: guardrailGate as never,
  };
}

beforeEach(() => {
  blocked.mockReset();
  succeeded.mockReset();
});

describe('a guardrail block on a step output', () => {
  it('answers the harness with the block when the step is a bridged call', async () => {
    await applyStepSucceeded(
      params([
        HARNESS_BRIDGE_TAG,
        `${HARNESS_BRIDGE_CALL_ID_TAG_PREFIX}hbc_readorder01`,
        `${HARNESS_BRIDGE_PARENT_EXECUTION_TAG_PREFIX}${HARNESS}`,
      ]),
    );
    expect(blocked).toHaveBeenCalledTimes(1);
    const [, result, bridge, stepName, reason] = blocked.mock.calls[0]!;
    expect(result).toMatchObject({ stepExecutionId: 'child-1' });
    expect(bridge).toEqual({ callId: 'hbc_readorder01', harnessStepExecutionId: HARNESS });
    expect(stepName).toBe('Read order');
    expect(reason).toContain('Holds an account number');
    expect(succeeded).not.toHaveBeenCalled();
  });

  it('still fails the session for any other step', async () => {
    await expect(applyStepSucceeded(params([]))).rejects.toMatchObject({
      name: 'GuardrailBlockedError',
    });
    expect(blocked).not.toHaveBeenCalled();
  });
});
