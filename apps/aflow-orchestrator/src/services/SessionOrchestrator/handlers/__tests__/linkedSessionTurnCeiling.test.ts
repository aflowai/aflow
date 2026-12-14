/**
 * Plan 351 D9 — a linked session carries a `budget_limit` of 12 turns. A
 * session that reaches the ceiling and asks for another turn closes, and the
 * call that opened it fails naming the ceiling. A session under it runs on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_LINK_TURNS_PER_LINKED_SESSION } from '@aflow/schemas';

const mockGetSessionState = vi.fn();
const mockGetStepState = vi.fn();
const mockAddStepResult = vi.fn();
const mockAddControlMessage = vi.fn();

vi.mock('@aflow/redis', () => ({
  getSessionState: (...args: unknown[]) => mockGetSessionState(...args),
  getStepState: (...args: unknown[]) => mockGetStepState(...args),
  updateSessionState: vi.fn(),
  updateStepState: vi.fn(),
  markSessionDirty: vi.fn(),
  appendSessionEvent: vi.fn(),
  addStepResult: (...args: unknown[]) => mockAddStepResult(...args),
  addControlMessage: (...args: unknown[]) => mockAddControlMessage(...args),
  removeWaitingChild: vi.fn(() => Promise.resolve(0)),
}));
vi.mock('../../helpers/delegationState.js', () => ({ leaveChildWaitToRunning: vi.fn() }));

import {
  AGENT_LINK_TURN_CEILING,
  closeLinkedSessionAtTurnCeiling,
  linkedSessionTurnCeilingError,
} from '../linkedSessionTurnCeiling.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001';

function linkedState(turns: number, linkTurnBudget: number | null = 12) {
  return {
    sessionId: 'linked-1',
    tenantId: TENANT,
    traceId: 'trace-1',
    ...(linkTurnBudget !== null ? { linkTurnBudget } : {}),
    runtimeState: {
      variables: { 'ai.agent.turnNumber.helmsman': { ref: { kind: 'inline', value: turns } } },
    },
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSessionState
    .mockResolvedValueOnce({
      sessionId: 'linked-1',
      parentSessionId: 'caller',
      parentStepExecutionId: 'link-step',
      spaceId: 'fc',
    })
    .mockResolvedValueOnce({ sessionId: 'caller', status: 'WAITING_ON_CHILD', traceId: 't' });
  mockGetStepState.mockResolvedValue({
    stepId: 'virtual_link_1',
    stepType: 'agent',
    attempt: 1,
    parentStepExecutionId: 'turn-step',
    operationId: 'agent.link.ask',
    inputRef: 'inline:e30=',
  });
});

describe('the turn ceiling of a linked session', () => {
  it('is the D9 constant of 12 turns', () => {
    expect(AGENT_LINK_TURNS_PER_LINKED_SESSION).toBe(12);
  });

  it('closes a session that reached the ceiling and fails the call naming it', async () => {
    const closed = await closeLinkedSessionAtTurnCeiling(
      {} as never,
      linkedState(AGENT_LINK_TURNS_PER_LINKED_SESSION),
      'invoke_step',
    );

    expect(closed).toBe(true);
    const result = mockAddStepResult.mock.calls[0]![1] as {
      status: string;
      sessionId: string;
      stepExecutionId: string;
      error: { code: string; message: string; retryable: boolean };
    };
    expect(result).toMatchObject({
      status: 'FAILED',
      sessionId: 'caller',
      stepExecutionId: 'link-step',
    });
    expect(result.error.code).toBe(AGENT_LINK_TURN_CEILING);
    expect(result.error.message).toContain('turn ceiling of 12 turns');
    expect(result.error.retryable).toBe(false);

    const cancel = mockAddControlMessage.mock.calls[0]![1] as Record<string, unknown>;
    expect(cancel).toMatchObject({ type: 'cancel_run', runId: 'linked-1', tenantId: TENANT });
  });

  it('leaves a session under the ceiling alone', async () => {
    const closed = await closeLinkedSessionAtTurnCeiling(
      {} as never,
      linkedState(AGENT_LINK_TURNS_PER_LINKED_SESSION - 1),
      'invoke_steps',
    );

    expect(closed).toBe(false);
    expect(mockAddStepResult).not.toHaveBeenCalled();
    expect(mockAddControlMessage).not.toHaveBeenCalled();
  });

  it('lets the last turn answer', () => {
    expect(
      linkedSessionTurnCeilingError(linkedState(AGENT_LINK_TURNS_PER_LINKED_SESSION), 'complete'),
    ).toBeNull();
  });

  it('holds no ceiling for a session the link did not stamp', () => {
    expect(linkedSessionTurnCeilingError(linkedState(40, null), 'invoke_step')).toBeNull();
  });
});
