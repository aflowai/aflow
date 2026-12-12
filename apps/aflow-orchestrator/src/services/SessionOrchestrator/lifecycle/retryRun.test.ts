import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetSessionStateSafe = vi.fn();
const mockGetStepState = vi.fn();
const mockUpdateSessionState = vi.fn();
vi.mock('@aflow/redis', () => ({
  getSessionStateSafe: (...args: unknown[]) => mockGetSessionStateSafe(...args),
  getStepState: (...args: unknown[]) => mockGetStepState(...args),
  updateSessionState: (...args: unknown[]) => mockUpdateSessionState(...args),
  markRunActive: vi.fn().mockResolvedValue(undefined),
  appendSessionEvent: vi.fn().mockResolvedValue(undefined),
  markSessionDirty: vi.fn().mockResolvedValue(undefined),
  hasAvailableExecutor: vi.fn().mockResolvedValue(true),
  setRunAccessGrant: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: vi.fn().mockResolvedValue({
    flowId: 'helmsman',
    schemaVersion: 1,
    metadata: { name: 'Helmsman', tags: [] },
    stateVariables: [],
    startStepId: 'chat',
    steps: [
      {
        stepId: 'chat',
        stepType: 'ai',
        operation: 'ai.agent.turn',
        name: 'Helmsman',
        config: {},
        tags: [],
        optional: false,
        onSuccess: { next: [] },
        onFailure: { next: [] },
      },
    ],
  }),
}));

vi.mock('../../../lib/orchestratorLogger.js', () => ({
  getOrchestratorLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logOrchestratorError: vi.fn(),
}));

import { createRetryRun } from './retryRun.js';
import { loopVarKeys } from '../handlers/callSignature.js';
import { buildToolResultEnvelopes } from '../helpers/toolResultEnvelope.js';
import type { ToolResultSummary } from '../types.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001' as never;
const SESSION = '99999999-2222-3333-4444-555555555555' as never;
const TARGET = 'memory.store.get:{"path":"/run/outputs/0537_0"}';
const KEYS = loopVarKeys('chat');
const ERROR_REF = 'error:loop';

const errorPayloads: Record<string, unknown> = {};
const scheduleStep = vi.fn();
const retryRun = createRetryRun({
  deps: {
    db: {},
    redis: {},
    payloadStore: { retrieve: vi.fn(async (ref: string) => errorPayloads[ref]) },
  },
  scheduleStep,
} as never);

function failedOn(error: Record<string, unknown>) {
  errorPayloads[ERROR_REF] = error;
  mockGetSessionStateSafe.mockResolvedValue({
    ok: true,
    state: {
      sessionId: SESSION,
      status: 'FAILED',
      target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
      currentStepId: 'chat',
      currentStepExecutionId: 'sex-12',
      runtimeState: {
        schemaVersion: 1,
        version: 7,
        updatedAtMs: 1,
        variables: {
          [KEYS.recentReadTargets]: {
            ref: { kind: 'inline', value: Array.from({ length: 12 }, () => [TARGET]) },
          },
          [KEYS.recentSignatures]: { ref: { kind: 'inline', value: ['s'] } },
          unrelated: { ref: { kind: 'inline', value: 1 } },
        },
      },
    },
  });
  mockGetStepState.mockResolvedValue({
    stepId: 'chat',
    stepExecutionId: 'sex-12',
    operationId: 'ai.agent.turn',
    inputRef: 'input:turn-12',
    errorRef: ERROR_REF,
  });
}

function retry() {
  return retryRun({
    tenantId: TENANT,
    runId: SESSION,
    traceId: 'trace-1',
    activatedByPerson: true,
    idempotencyKey: `retry:${String(SESSION)}`,
  } as never);
}

function runtimeStateWrites(): Array<{ variables: Record<string, unknown>; version: number }> {
  return mockUpdateSessionState.mock.calls
    .map((call) => (call[3] as { runtimeState?: unknown }).runtimeState)
    .filter((state) => state !== undefined) as never;
}

/** The tool results the retried turn hands the model, as the envelope builder shapes them. */
function modelToolResults() {
  const scheduled = scheduleStep.mock.calls[0]![0] as { lastToolResults: ToolResultSummary[] };
  return buildToolResultEnvelopes(scheduled.lastToolResults, 1);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('retrying a conversation the loop guard failed', () => {
  it('starts a fresh window and puts the finding in front of the model', async () => {
    failedOn({
      code: 'AGENT_LOOP_DETECTED',
      message: 'The assistant read one stored target 12 times in 16 turns.',
      details: {
        rule: 'same_target',
        count: 12,
        call: TARGET,
        lastResult: 'SUCCEEDED: {"stat":{"sizeBytes":22582}}',
      },
    });

    await expect(retry()).resolves.toEqual({ status: 'RUNNING' });

    const [restarted] = runtimeStateWrites();
    expect(restarted?.version).toBe(8);
    expect(Object.keys(restarted?.variables ?? {})).toEqual(['unrelated']);

    // What the model reads is the envelope, which keeps error and drops summary.
    const [envelope] = modelToolResults();
    expect(envelope?.summary).toBeUndefined();
    const seen = envelope?.error?.message ?? '';
    expect(seen).toContain('The loop guard failed the previous attempt');
    expect(seen).toContain('12 times in the last 16 turns');
    expect(seen).toContain('The last one returned SUCCEEDED: {"stat":{"sizeBytes":22582}}.');
    expect(seen).toContain('its count has restarted');
  });

  it('leaves the windows of a run that failed for another reason', async () => {
    failedOn({ code: 'STEP_FAILED', message: 'The provider timed out.' });

    await retry();

    expect(runtimeStateWrites()).toEqual([]);
    const [envelope] = modelToolResults();
    expect(envelope?.error?.message).toBe('The provider timed out.');
  });
});
