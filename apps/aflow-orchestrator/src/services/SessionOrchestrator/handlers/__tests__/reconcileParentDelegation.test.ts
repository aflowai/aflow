import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetSessionState = vi.fn();
const mockUpdateSessionState = vi.fn();
const mockMarkSessionDirty = vi.fn();
const mockHookSafe = vi.fn();
const mockResumeParentOnChildComplete = vi.fn();
const mockBubbleChildPauseToParent = vi.fn();
const mockAddControlMessage = vi.fn();
const mockForgetLinkedConversation = vi.fn();

vi.mock('@aflow/redis', () => ({
  getSessionState: (...args: unknown[]) => mockGetSessionState(...args),
  updateSessionState: (...args: unknown[]) => mockUpdateSessionState(...args),
  markSessionDirty: (...args: unknown[]) => mockMarkSessionDirty(...args),
  addControlMessage: (...args: unknown[]) => mockAddControlMessage(...args),
}));

vi.mock('../linkedConversation.js', () => ({
  forgetLinkedConversation: (...args: unknown[]) => mockForgetLinkedConversation(...args),
}));

vi.mock('@aflow/cybernetic-runtime', () => ({
  cyberneticHookSafe: (...args: unknown[]) => mockHookSafe(...args),
}));

vi.mock('../resumeParentOnChildComplete.js', () => ({
  resumeParentOnChildComplete: (...args: unknown[]) => mockResumeParentOnChildComplete(...args),
}));

vi.mock('../bubbleChildPause.js', () => ({
  bubbleChildPauseToParent: (...args: unknown[]) => mockBubbleChildPauseToParent(...args),
}));

import { reconcileParentDelegationForChild } from '../reconcileParentDelegation.js';

describe('reconcileParentDelegationForChild', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('clears impossible child-wait metadata for terminal parent', async () => {
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'child-1',
        parentSessionId: 'parent-1',
        parentStepExecutionId: 'step-1',
        status: 'SUCCEEDED',
      })
      .mockResolvedValueOnce({
        sessionId: 'parent-1',
        status: 'SUCCEEDED',
        spaceId: '41be431d-6011-495b-a4f2-6de539a6a0df',
        waitingForChildSessionIds: ['child-1'],
        delegationPauseSource: 'child_running',
      });

    await reconcileParentDelegationForChild({
      redis: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'child-1',
      reason: 'test:terminal_parent',
    });

    expect(mockUpdateSessionState).toHaveBeenCalledWith(
      expect.anything(),
      'a0000000-0000-0000-0000-000000000001',
      'parent-1',
      expect.objectContaining({
        waitingForChildSessionIds: [],
        delegationPauseSource: undefined,
        pausedChildSessionId: undefined,
      }),
    );
    expect(mockMarkSessionDirty).toHaveBeenCalledWith(
      expect.anything(),
      'a0000000-0000-0000-0000-000000000001',
      'parent-1',
    );
    expect(mockHookSafe).toHaveBeenCalledWith(
      'orphan-recovery',
      expect.any(Function),
      expect.objectContaining({ runId: 'parent-1' }),
    );
  });

  it('reads a linked session resting between questions as the answer to its call (Plan 351 P5)', async () => {
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'linked-1',
        parentSessionId: 'caller-1',
        parentStepExecutionId: 'link-step-2',
        status: 'PAUSED',
        pauseReason: 'agent_link_rest',
        finalOutputRef: 'mem:answer-2',
        linkCallerJson: '{}',
        linkAnsweredStepExecutionId: 'link-step-2',
      })
      .mockResolvedValueOnce({
        sessionId: 'caller-1',
        status: 'WAITING_ON_CHILD',
        waitingForChildSessionIds: ['linked-1'],
      });

    const outcome = await reconcileParentDelegationForChild({
      redis: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'linked-1',
      reason: 'test:linked_rest',
    });

    expect(outcome).toBe('result_enqueued');
    expect(mockResumeParentOnChildComplete).toHaveBeenCalledWith(
      expect.anything(),
      'a0000000-0000-0000-0000-000000000001',
      'linked-1',
      'SUCCEEDED',
      'mem:answer-2',
      undefined,
    );
    // The rest is no pause on a person: nothing bubbles to the caller.
    expect(mockBubbleChildPauseToParent).not.toHaveBeenCalled();
  });

  it('never hands a follow-up the answer to the question before it while its resume has not landed', async () => {
    // The follow-up has pointed the session at link-step-2, and the resume
    // that asks its question has not landed by the supervision sweep. The rest
    // still holds the answer to link-step-1.
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'linked-1',
        parentSessionId: 'caller-1',
        parentStepExecutionId: 'link-step-2',
        status: 'PAUSED',
        pauseReason: 'agent_link_rest',
        finalOutputRef: 'mem:answer-1',
        linkCallerJson: '{}',
        linkAnsweredStepExecutionId: 'link-step-1',
      })
      .mockResolvedValueOnce({
        sessionId: 'caller-1',
        status: 'WAITING_ON_CHILD',
        waitingForChildSessionIds: ['linked-1'],
      });

    const outcome = await reconcileParentDelegationForChild({
      redis: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'linked-1',
      reason: 'delegation-supervision',
    });

    // The call waits for its own answer. It gets no stale answer and no
    // failure, and the session is neither cancelled nor forgotten.
    expect(outcome).toBe('child_not_resting');
    expect(mockResumeParentOnChildComplete).not.toHaveBeenCalled();
    expect(mockBubbleChildPauseToParent).not.toHaveBeenCalled();
    expect(mockAddControlMessage).not.toHaveBeenCalled();
    expect(mockForgetLinkedConversation).not.toHaveBeenCalled();
  });

  it('leaves a resting linked session alone once its caller no longer waits on it', async () => {
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'linked-1',
        parentSessionId: 'caller-1',
        parentStepExecutionId: 'link-step-1',
        status: 'PAUSED',
        pauseReason: 'agent_link_rest',
        linkCallerJson: '{}',
      })
      .mockResolvedValueOnce({
        sessionId: 'caller-1',
        status: 'RUNNING',
        waitingForChildSessionIds: [],
      });

    const outcome = await reconcileParentDelegationForChild({
      redis: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'linked-1',
      reason: 'test:linked_rest_answered',
    });

    expect(outcome).toBe('parent_not_tracking_child');
    expect(mockResumeParentOnChildComplete).not.toHaveBeenCalled();
  });

  it('bubbles paused child state when parent is tracking child', async () => {
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'child-2',
        parentSessionId: 'parent-2',
        parentStepExecutionId: 'step-2',
        status: 'PAUSED',
      })
      .mockResolvedValueOnce({
        sessionId: 'parent-2',
        status: 'WAITING_ON_CHILD',
        waitingForChildSessionIds: ['child-2'],
      });

    await reconcileParentDelegationForChild({
      redis: {} as never,
      payloadStore: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'child-2',
      reason: 'test:pause',
      agentDefLoader: vi.fn() as never,
    });

    expect(mockBubbleChildPauseToParent).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'a0000000-0000-0000-0000-000000000001',
      'child-2',
      expect.any(Function),
    );
  });

  it('resumes parent with synthetic failed outcome when child cancelled', async () => {
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'child-3',
        parentSessionId: 'parent-3',
        parentStepExecutionId: 'step-3',
        status: 'CANCELLED',
      })
      .mockResolvedValueOnce({
        sessionId: 'parent-3',
        status: 'WAITING_ON_CHILD',
        waitingForChildSessionIds: ['child-3'],
      });

    await reconcileParentDelegationForChild({
      redis: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'child-3',
      reason: 'test:cancel',
    });

    expect(mockResumeParentOnChildComplete).toHaveBeenCalledWith(
      expect.anything(),
      'a0000000-0000-0000-0000-000000000001',
      'child-3',
      'FAILED',
      undefined,
      undefined,
      expect.objectContaining({
        code: 'SUBFLOW_CANCELLED',
        classification: 'cancelled',
      }),
    );
  });

  it('drops reconcile silently when parent is PAUSED+pauseReason=interrupted', async () => {
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'child-int',
        parentSessionId: 'parent-int',
        parentStepExecutionId: 'step-int',
        status: 'CANCELLED',
      })
      .mockResolvedValueOnce({
        sessionId: 'parent-int',
        status: 'PAUSED',
        pauseReason: 'interrupted',
        waitingForChildSessionIds: ['child-int'],
      });

    await reconcileParentDelegationForChild({
      redis: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'child-int',
      reason: 'test:interrupted_parent',
    });

    expect(mockResumeParentOnChildComplete).not.toHaveBeenCalled();
    expect(mockBubbleChildPauseToParent).not.toHaveBeenCalled();
    expect(mockUpdateSessionState).not.toHaveBeenCalled();
  });

  it('still reconciles a non-interrupted PAUSED parent (only interrupted state is gated)', async () => {
    mockGetSessionState
      .mockResolvedValueOnce({
        sessionId: 'child-pi',
        parentSessionId: 'parent-pi',
        parentStepExecutionId: 'step-pi',
        status: 'CANCELLED',
      })
      .mockResolvedValueOnce({
        sessionId: 'parent-pi',
        status: 'PAUSED',
        pauseReason: 'input_required',
        delegationPauseSource: 'child_input',
        pausedChildSessionId: 'child-pi',
        waitingForChildSessionIds: ['child-pi'],
      });

    await reconcileParentDelegationForChild({
      redis: {} as never,
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      childRunId: 'child-pi',
      reason: 'test:non_interrupted_paused_parent',
    });

    expect(mockResumeParentOnChildComplete).toHaveBeenCalled();
  });
});
