/**
 * A step failure that fails its session says so on the session's own stream.
 * The chat folds a conversation's status from those events, so a guard that
 * set FAILED in hot state alone left the chat showing "Working…" for good.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionEvent, SessionHotState } from '@aflow/redis';
import type { SessionId, StepExecutionId, TenantId, TraceId } from '@aflow/schemas';

const { atomicCompleteStep } = vi.hoisted(() => ({
  atomicCompleteStep: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@aflow/redis', () => ({ atomicCompleteStep }));
vi.mock('../../SessionOrchestrator/helpers/recoveryEmitter.js', () => ({
  buildStepCompletedRecoveryEvents: vi.fn().mockResolvedValue([]),
  buildRunPausedAfterStepSucceededRecoveryEvents: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../SessionOrchestrator/handlers/forwardChildEvent.js', () => ({
  forwardEventToParent: vi.fn().mockResolvedValue(undefined),
}));

import { failStep } from '../StepService.js';

const deps = { redis: {} as never, payloadStore: {} as never };

const ctx = {
  tenantId: 'tenant-l' as TenantId,
  runId: '6a3c1f0e-0000-4000-8000-000000000001' as SessionId,
  agentDef: {} as never,
  traceId: 'trace-l' as TraceId,
  stepDef: { stepId: 'agent', stepType: 'ai', operation: 'ai.agent.turn', name: 'Agent' } as never,
  stepExecutionId: 'step-l' as StepExecutionId,
  attempt: 1,
  runState: {} as SessionHotState,
};

function written(): { runUpdates: Partial<SessionHotState>; events: SessionEvent[] } {
  const call = atomicCompleteStep.mock.calls[0] as unknown as [
    unknown,
    unknown,
    unknown,
    Partial<SessionHotState>,
    SessionEvent[],
  ];
  return { runUpdates: call[3], events: call[4] };
}

describe('failStep failing the session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('emits SessionFailed with the reason facts when the loop guard fails the session', async () => {
    await failStep(
      deps,
      ctx,
      { code: 'AGENT_LOOP_DETECTED', message: 'The assistant attempted the same action 5 times.' },
      {
        errorRef: 'inline:e30=',
        classification: 'budget',
        retryable: false,
        runStateUpdates: { status: 'FAILED', errorRef: 'inline:e30=' },
        failureDetails: { rule: 'identical_call', count: 5 },
      },
    );

    const { runUpdates, events } = written();
    expect(runUpdates.status).toBe('FAILED');
    expect(typeof runUpdates.endedAt).toBe('number');
    const failed = events.filter((e) => e.eventType === 'SessionFailed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.metadata).toMatchObject({
      errorCode: 'AGENT_LOOP_DETECTED',
      retryable: false,
      failureDetails: { rule: 'identical_call', count: 5 },
    });
    expect(events.map((e) => e.eventType)).toEqual(['StepFailed', 'SessionFailed']);
  });

  it('adds none where the caller already supplied its own SessionFailed', async () => {
    const own: SessionEvent = {
      eventId: 'own',
      eventType: 'SessionFailed',
      timestamp: 1,
      sessionId: ctx.runId,
    };
    await failStep(
      deps,
      ctx,
      { code: 'STEP_FAILED', message: 'failed' },
      { runStateUpdates: { status: 'FAILED' }, additionalEvents: [own] },
    );

    expect(written().events.filter((e) => e.eventType === 'SessionFailed')).toEqual([own]);
  });

  it('adds none for a step failure that leaves the session running', async () => {
    await failStep(deps, ctx, { code: 'STEP_FAILED', message: 'failed' }, { willRetry: true });

    const { runUpdates, events } = written();
    expect(events.map((e) => e.eventType)).toEqual(['StepFailed']);
    expect(runUpdates).not.toHaveProperty('endedAt');
  });
});
