/**
 * A child agent turn that invokes tools reaches its parent's stream as its
 * own StepSucceeded, so `session.turns.read` with a `runId` counts it with
 * its usage and tool names. These run the real completeStep and the real
 * forwarder over a mocked Redis, then project what the parent received.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent, SessionHotState } from '@aflow/redis';
import type {
  SessionId,
  StepExecutionId,
  StepUsageBreakdown,
  TenantId,
  TraceId,
} from '@aflow/schemas';

const PARENT = '6a3c1f0e-0000-4000-8000-0000000000aa';
const CHILD = '6a3c1f0e-0000-4000-8000-0000000000cc';

const { atomicCompleteStep, appendSessionEvent, getSessionState, getStepState } = vi.hoisted(
  () => ({
    atomicCompleteStep: vi.fn().mockResolvedValue(undefined),
    appendSessionEvent: vi.fn().mockResolvedValue('1-0'),
    getSessionState: vi.fn(),
    getStepState: vi.fn().mockResolvedValue({ stepId: 'delegate' }),
  }),
);
vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/redis')>()),
  atomicCompleteStep,
  appendSessionEvent,
  getSessionState,
  getStepState,
}));
vi.mock('../../SessionOrchestrator/helpers/recoveryEmitter.js', () => ({
  buildStepCompletedRecoveryEvents: vi.fn().mockResolvedValue([]),
  buildRunPausedAfterStepSucceededRecoveryEvents: vi.fn().mockResolvedValue([]),
}));

import { projectRedisEventToApi, turnOfEvent } from '@aflow/cybernetic-runtime';
import { completeStep } from '../StepService.js';

const usage: StepUsageBreakdown = {
  provider: 'anthropic',
  model: 'claude-test',
  promptTokens: 1200,
  completionTokens: 80,
  totalTokens: 1280,
  promptCostUsd: 0.01,
  completionCostUsd: 0.002,
  totalCostUsd: 0.012,
};

const deps = { redis: {} as never, payloadStore: {} as never };
const ctx = {
  tenantId: 'tenant-f' as TenantId,
  runId: CHILD as SessionId,
  agentDef: {} as never,
  traceId: 'trace-f' as TraceId,
  stepDef: { stepId: 'agent', stepType: 'ai', operation: 'ai.agent.turn', name: 'Agent' } as never,
  stepExecutionId: 'step-f' as StepExecutionId,
  attempt: 1,
  runState: {} as SessionHotState,
};

/** The metadata applyAgentDecision hands completeStep for an invoke_step turn. */
const invokeMetadata = {
  agentAction: 'invoke_step',
  agentMessage: 'SECRET-BODY',
  agentReasoning: 'SECRET-BODY',
  costJson: usage,
  invokedTools: [{ toolId: 'memory_get', name: 'Read memory', operation: 'memory.store.get' }],
};

describe('completeStep forwarding a child agent turn', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionState.mockImplementation(async (_redis: unknown, _tenant: string, id: string) =>
      id === CHILD
        ? {
            sessionId: CHILD,
            parentSessionId: PARENT,
            parentStepExecutionId: 'delegate-exec',
            target: { kind: 'platform-role', systemRole: 'cybernetic-runner' },
          }
        : { sessionId: PARENT, waitingForChildSessionIds: [CHILD] },
    );
  });

  it('appends the turn to the parent with its usage and tools, which the read counts', async () => {
    await completeStep(deps, ctx, { eventMeta: invokeMetadata, usage, forwardToParent: true });

    expect(appendSessionEvent).toHaveBeenCalledTimes(1);
    const envelope = appendSessionEvent.mock.calls[0]?.[3] as SessionEvent;
    expect(envelope.eventType).toBe('SubflowEventForwarded');
    expect(envelope.sessionId).toBe(PARENT);

    const turn = turnOfEvent(projectRedisEventToApi(envelope), CHILD);
    expect(turn).toEqual({
      at: new Date(envelope.timestamp).toISOString(),
      model: 'claude-test',
      promptTokens: 1200,
      completionTokens: 80,
      totalTokens: 1280,
      costUsd: 0.012,
      tools: ['memory.store.get'],
    });
    expect(JSON.stringify(turn)).not.toContain('SECRET-BODY');
  });

  it('forwards nothing unless the caller asks', async () => {
    await completeStep(deps, ctx, { eventMeta: invokeMetadata, usage });
    expect(appendSessionEvent).not.toHaveBeenCalled();
  });
});
