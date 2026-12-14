/**
 * Plan 351 D9, P5 — a conversation over a link carries a `budget_limit` of 12
 * turns, counted in one ledger across its questions and the sessions its
 * linked session delegates to. A session that reaches the ceiling and asks for
 * another turn closes with its conversation, and the waiting call fails naming
 * the ceiling. A session under it runs on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_LINK_TURNS_PER_LINKED_SESSION } from '@aflow/schemas';

const mockGetSessionState = vi.fn();
const mockGetStepState = vi.fn();
const mockAddStepResult = vi.fn();
const mockAddControlMessage = vi.fn();
const ledger = vi.hoisted(() => ({
  turns: new Set<string>(),
  forgotten: [] as unknown[][],
  order: [] as string[],
}));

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
  readAgentLinkTurns: () => Promise.resolve(ledger.turns.size),
  countAgentLinkTurn: (_r: unknown, _t: string, _of: string, turn: string) => {
    ledger.turns.add(turn);
    return Promise.resolve(ledger.turns.size);
  },
  forgetAgentLinkConversation: (...args: unknown[]) => {
    ledger.forgotten.push(args.slice(1));
    ledger.order.push('forget');
    return Promise.resolve();
  },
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

/** The ledger already holds `turns` turns, as earlier questions and delegatees left it. */
function ledgerHolds(turns: number): void {
  ledger.turns = new Set(Array.from({ length: turns }, (_, i) => `earlier-turn-${String(i)}`));
}

beforeEach(() => {
  vi.clearAllMocks();
  ledger.turns = new Set();
  ledger.forgotten = [];
  ledger.order = [];
  mockAddStepResult.mockImplementation(() => {
    ledger.order.push('fail');
    return Promise.resolve();
  });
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
      'turn-12',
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
      'turn-11',
    );

    expect(closed).toBe(false);
    expect(mockAddStepResult).not.toHaveBeenCalled();
    expect(mockAddControlMessage).not.toHaveBeenCalled();
  });

  it('lets the last turn answer', () => {
    expect(
      linkedSessionTurnCeilingError(
        linkedState(0),
        AGENT_LINK_TURNS_PER_LINKED_SESSION,
        'complete',
      ),
    ).toBeNull();
  });

  it('holds no ceiling for a session the link did not stamp', () => {
    expect(linkedSessionTurnCeilingError(linkedState(40, null), 40, 'invoke_step')).toBeNull();
  });
});

describe('the turn ceiling binds the whole conversation (P5)', () => {
  /** A session counting into the conversation ledger of `linked-1`. */
  function ledgerState(ownTurns: number, conversation = true) {
    return {
      ...(linkedState(ownTurns) as object),
      linkTurnsOf: 'linked-1',
      ...(conversation
        ? {
            linkConversationJson: JSON.stringify({
              rootRunId: 'root-run',
              halfId: '33333333-3333-4333-8333-333333333333',
            }),
          }
        : {}),
    } as never;
  }

  it('counts turns across questions: a follow-up at turn 3 of its own closes at the 12th of the conversation', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_LINKED_SESSION - 1);

    const closed = await closeLinkedSessionAtTurnCeiling(
      {} as never,
      ledgerState(3),
      'invoke_step',
      'follow-up-turn-3',
    );

    expect(closed).toBe(true);
    expect(ledger.turns.size).toBe(AGENT_LINK_TURNS_PER_LINKED_SESSION);
    expect((mockAddStepResult.mock.calls[0]![1] as { error: { code: string } }).error.code).toBe(
      AGENT_LINK_TURN_CEILING,
    );
    // The conversation is forgotten before the call fails, so the next call opens a new one.
    expect(ledger.forgotten).toEqual([
      [TENANT, 'root-run', '33333333-3333-4333-8333-333333333333', 'linked-1'],
    ]);
    expect(ledger.order).toEqual(['forget', 'fail']);
  });

  it('counts the turns of a session the linked session delegates to', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_LINKED_SESSION - 1);

    // A delegatee with one turn of its own: its turn is the conversation's 12th.
    const closed = await closeLinkedSessionAtTurnCeiling(
      {} as never,
      ledgerState(1, false),
      'invoke_step',
      'delegatee-turn-1',
    );

    expect(closed).toBe(true);
    expect(ledger.turns.has('delegatee-turn-1')).toBe(true);
    // A delegatee holds no conversation of its own to forget.
    expect(ledger.forgotten).toEqual([]);
  });

  it('counts a redelivered turn once', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_LINKED_SESSION - 2);

    await closeLinkedSessionAtTurnCeiling({} as never, ledgerState(5), 'invoke_step', 'turn-x');
    const closed = await closeLinkedSessionAtTurnCeiling(
      {} as never,
      ledgerState(5),
      'invoke_step',
      'turn-x',
    );

    expect(closed).toBe(false);
    expect(ledger.turns.size).toBe(AGENT_LINK_TURNS_PER_LINKED_SESSION - 1);
  });
});
