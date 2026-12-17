/**
 * A question the operator will not answer ends declined, not answered.
 *
 * The case this guards is a scheduled Helmsman conversation of a stopped desk:
 * it asks the operator about a run that has since been cancelled, through an
 * ask whose schema is a required enum of the agent's three choices. Dismissing
 * it must resume the conversation with a refusal outside that enum, leave the
 * next move to the agent, and never pick one of its choices. Cancelling the
 * paused conversation instead closes the same question as declined.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import type { PayloadStore } from '@aflow/payload-store';
import { QUESTION_DECLINED_CODE, isDeclinedResumePayload, toAgentToolError } from '@aflow/schemas';

const hot = vi.hoisted(() => ({
  session: undefined as unknown,
  step: undefined as unknown,
  atomicCompleteStep: vi.fn(),
  addStepResult: vi.fn(),
  updateStepState: vi.fn(),
  markRunInactive: vi.fn(() => Promise.resolve()),
}));

vi.mock('@aflow/redis', async () => {
  const actual = await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis');
  return {
    ...actual,
    isSessionCorrupt: () => Promise.resolve(false),
    getSessionStateSafe: () => Promise.resolve({ ok: true, state: hot.session }),
    getStepState: () => Promise.resolve(hot.step),
    atomicCompleteStep: hot.atomicCompleteStep,
    addStepResult: hot.addStepResult,
    updateStepState: hot.updateStepState,
    markRunInactive: hot.markRunInactive,
  };
});

vi.mock('../helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: () =>
    Promise.resolve({
      steps: [{ stepId: 'turn', stepType: 'ai', operation: 'ai.agent.turn' }],
    }),
}));

vi.mock('../helpers/recoveryEmitter.js', () => ({
  buildRunStatusChangedRecoveryEvent: () => Promise.resolve([]),
}));

import { createResumeRun } from './resumeRun.js';
import { createCancelRun } from './cancelRun.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const CONVERSATION = '8392db8e-0000-4000-8000-000000000001';
const ASK_STEP = '1dcb524c-41b1-4afc-aa7b-31690c82629c';

function ref(payload: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(payload)).toString('base64')}`;
}

function decode(stored: string): unknown {
  return JSON.parse(Buffer.from(stored.slice('inline:'.length), 'base64').toString('utf8'));
}

const payloadStore = {
  retrieve: (stored: string) => Promise.resolve(decode(stored)),
} as unknown as PayloadStore;

const redis = { get: () => Promise.resolve(null) } as unknown as Redis;

/** The ask the agent put to the operator: one of three choices, required. */
const ASK_REQUEST = {
  kind: 'input',
  prompt: 'Run 4f1c was cancelled. Shall I rerun it, rerun it smaller, or skip today?',
  inputSchema: { type: 'string', enum: ['rerun', 'rerun_smaller', 'skip'] },
  requestedAt: '2026-12-08T09:00:00.000Z',
};
const ASK_CHOICES = ASK_REQUEST.inputSchema.enum;

/** The scheduled conversation of the stopped desk, paused on that ask. */
function pausedConversation(): void {
  hot.session = {
    sessionId: CONVERSATION,
    status: 'PAUSED',
    pauseType: 'user_input',
    trigger: 'schedule',
    currentStepExecutionId: ASK_STEP,
    requestedInputRef: ref(ASK_REQUEST),
    target: { kind: 'platform-role', systemRole: 'helmsman' },
    agentVersion: '1',
    dynamicSteps: JSON.stringify([
      { stepId: 'ask-1', stepType: 'user', operation: 'user.interaction.ask' },
    ]),
  };
  hot.step = {
    stepExecutionId: ASK_STEP,
    sessionId: CONVERSATION,
    stepId: 'ask-1',
    stepType: 'user',
    operationId: 'user.interaction.ask',
    parentStepExecutionId: 'turn-exec-1',
    attempt: 1,
    status: 'PAUSED',
    inputRef: 'inline:e30=',
    scheduledAt: 0,
  };
}

/** The operator's dismissal, as the Action Center's resolve sends it. */
const DISMISSAL = {
  declined: true,
  reason: 'The desk is stopped.',
  declinedAt: '2026-12-09T12:05:00.000Z',
  declinedBy: 'b0000000-0000-0000-0000-000000000002',
};

beforeEach(() => {
  vi.clearAllMocks();
  pausedConversation();
});

describe('dismissing the trapped scheduled ask', () => {
  it('resumes the conversation with a declined answer that is none of the enum choices', async () => {
    expect(isDeclinedResumePayload(DISMISSAL)).toBe(true);
    const scheduleStep = vi.fn();
    const resumeRun = createResumeRun({
      deps: { db: {}, redis, payloadStore },
      scheduleStep,
    } as never);

    const resumed = await resumeRun({
      tenantId: TENANT as never,
      runId: CONVERSATION as never,
      stepExecutionId: ASK_STEP as never,
      inputRef: ref(DISMISSAL),
      traceId: 'trace-1' as never,
      idempotencyKey: 'dismiss-1' as never,
    });

    // The pause ends: the conversation runs again.
    expect(resumed).toEqual({ status: 'RUNNING' });
    expect(hot.atomicCompleteStep).toHaveBeenCalledOnce();
    expect(hot.atomicCompleteStep.mock.calls[0]?.[3]).toMatchObject({
      sessionId: CONVERSATION,
      status: 'RUNNING',
    });

    // The ask fails with a refusal. It is never answered with a choice.
    expect(hot.addStepResult).toHaveBeenCalledOnce();
    const result = hot.addStepResult.mock.calls[0]?.[1] as {
      status: string;
      outputRef?: string;
      error: Parameters<typeof toAgentToolError>[0];
      operationId: string;
    };
    expect(result.operationId).toBe('user.interaction.ask');
    expect(result.status).toBe('FAILED');
    expect(result.outputRef).toBeUndefined();
    expect(result.error.code).toBe(QUESTION_DECLINED_CODE);
    expect(result.error.message).toContain('The desk is stopped.');
    for (const choice of ASK_CHOICES) expect(result.error.message).not.toContain(choice);

    // The agent hears a refusal it should not retry, not silence.
    const heard = toAgentToolError(result.error);
    expect(heard.retry).toBe(false);
    expect(heard.message).toContain('dismissed this question');

    // What happens next is the agent's turn to decide: the resume schedules
    // nothing of its own and does not end the conversation.
    expect(scheduleStep).not.toHaveBeenCalled();
    expect(hot.markRunInactive).not.toHaveBeenCalled();
  });

  it('still records an answer as the ask’s output', async () => {
    const resumeRun = createResumeRun({
      deps: { db: {}, redis, payloadStore },
      scheduleStep: vi.fn(),
    } as never);
    const answer = ref({ input: 'skip', providedAt: '2026-12-09T12:05:00.000Z' });

    await resumeRun({
      tenantId: TENANT as never,
      runId: CONVERSATION as never,
      stepExecutionId: ASK_STEP as never,
      inputRef: answer,
      traceId: 'trace-1' as never,
      idempotencyKey: 'answer-1' as never,
    });

    expect(hot.addStepResult.mock.calls[0]?.[1]).toMatchObject({
      status: 'SUCCEEDED',
      outputRef: answer,
    });
  });
});

describe('cancelling a conversation paused on a question', () => {
  it('cancels it and closes the question as declined', async () => {
    const cancelRun = createCancelRun({
      deps: { redis, manifestService: undefined },
      forceCompleteInFlightStep: () => Promise.resolve(false),
    } as never);

    await expect(
      cancelRun({ tenantId: TENANT as never, runId: CONVERSATION as never }),
    ).resolves.toEqual({ status: 'CANCELLED' });

    expect(hot.atomicCompleteStep).toHaveBeenCalledOnce();
    const [, , stepUpdates, runUpdates, events] = hot.atomicCompleteStep.mock.calls[0] as [
      unknown,
      unknown,
      { stepExecutionId: string; status: string; errorRef: string },
      { status: string },
      Array<{ eventType: string; metadata?: { errorCode?: string } }>,
    ];
    expect(runUpdates.status).toBe('CANCELLED');
    expect(stepUpdates).toMatchObject({ stepExecutionId: ASK_STEP, status: 'FAILED' });
    expect(decode(stepUpdates.errorRef)).toMatchObject({
      code: QUESTION_DECLINED_CODE,
      retryable: false,
    });
    expect(events.map((event) => event.eventType)).toEqual(['StepFailed', 'SessionCancelled']);
    expect(events[0]?.metadata?.errorCode).toBe(QUESTION_DECLINED_CODE);
  });

  it('leaves a paused step that is not a question as it was', async () => {
    hot.step = { ...(hot.step as object), operationId: 'api.http.call' };
    const cancelRun = createCancelRun({
      deps: { redis, manifestService: undefined },
      forceCompleteInFlightStep: () => Promise.resolve(false),
    } as never);

    await cancelRun({ tenantId: TENANT as never, runId: CONVERSATION as never });

    expect(hot.atomicCompleteStep.mock.calls[0]?.[2]).toEqual({ stepExecutionId: ASK_STEP });
  });
});
