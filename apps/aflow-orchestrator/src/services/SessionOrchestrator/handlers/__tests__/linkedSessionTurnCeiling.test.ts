/**
 * Plan 351 D9, P5 — each question over a link carries a `budget_limit` of 12
 * turns. The conversation's ledger counts every turn of the linked session
 * and the sessions it delegates to, and each question counts from the ledger's
 * size when it was asked. A question that reaches the ceiling closes nothing.
 * A session it delegated to stops, and its delegate call fails naming the
 * ceiling as a budget, never as a permission.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_LINK_TURNS_PER_QUESTION } from '@aflow/schemas';

const mockGetSessionState = vi.fn();
const mockGetStepState = vi.fn();
const mockAddStepResult = vi.fn();
const mockAddControlMessage = vi.fn();
const ledger = vi.hoisted(() => ({
  turns: new Set<string>(),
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
  readAgentLinkCalls: () => Promise.resolve(0),
  countAgentLinkTurn: (_r: unknown, _t: string, _of: string, turn: string) => {
    ledger.turns.add(turn);
    return Promise.resolve(ledger.turns.size);
  },
}));
vi.mock('../../helpers/delegationState.js', () => ({ leaveChildWaitToRunning: vi.fn() }));

import {
  AGENT_LINK_TURN_CEILING,
  countLinkedQuestionTurn,
  linkedQuestionAtTurnCeiling,
  linkedQuestionUnrunCallError,
  readLinkedSessionContext,
  stopAtLinkedQuestionTurnCeiling,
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

/** A question record whose turns start at `turnsBase` in the conversation's ledger. */
function questionJson(turnsBase: number): string {
  return JSON.stringify({ continued: turnsBase > 0, turnsBase, tokensBase: 0, costUsdBase: 0 });
}

/** A delegatee of `linked-1`, counting into its ledger, with no question of its own. */
function delegateeState() {
  return {
    sessionId: 'delegatee-1',
    tenantId: TENANT,
    traceId: 'trace-d',
    linkTurnBudget: AGENT_LINK_TURNS_PER_QUESTION,
    linkTurnsOf: 'linked-1',
    runtimeState: { schemaVersion: 1, version: 0, updatedAtMs: 0, variables: {} },
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  ledger.turns = new Set();
  mockGetStepState.mockResolvedValue({
    stepId: 'virtual_delegate_1',
    stepType: 'agent',
    attempt: 1,
    parentStepExecutionId: 'turn-step',
    operationId: 'agent.control.delegate',
    inputRef: 'inline:e30=',
  });
});

describe('the turn ceiling of a question over a link', () => {
  it('is the D9 constant of 12 turns a question', () => {
    expect(AGENT_LINK_TURNS_PER_QUESTION).toBe(12);
  });

  it('is reached by a 12th turn that asks for another', () => {
    expect(linkedQuestionAtTurnCeiling(linkedState(0), 12, 'invoke_step')).toBe(true);
    expect(linkedQuestionAtTurnCeiling(linkedState(0), 11, 'invoke_steps')).toBe(false);
  });

  it('lets the last turn answer', () => {
    expect(linkedQuestionAtTurnCeiling(linkedState(0), 12, 'complete')).toBe(false);
  });

  it('holds no ceiling for a session the link did not stamp', () => {
    expect(linkedQuestionAtTurnCeiling(linkedState(40, null), 40, 'invoke_step')).toBe(false);
  });
});

describe('each question counts its own turns (P5)', () => {
  it('gives a follow-up its own full ceiling after a first question took 5', async () => {
    // The first question took 5 turns. The follow-up was asked at a ledger of 5.
    ledgerHolds(5);
    const followUp = {
      ...(linkedState(0) as object),
      linkTurnsOf: 'linked-1',
      linkQuestionJson: questionJson(5),
    } as never;

    for (let turn = 1; turn <= AGENT_LINK_TURNS_PER_QUESTION; turn++) {
      const questionTurns = await countLinkedQuestionTurn(
        {} as never,
        followUp,
        `follow-up-${String(turn)}`,
      );
      expect(questionTurns).toBe(turn);
      const atCeiling = linkedQuestionAtTurnCeiling(followUp, questionTurns, 'invoke_step');
      expect(atCeiling).toBe(turn === AGENT_LINK_TURNS_PER_QUESTION);
    }
    // The conversation holds 17 turns, and the follow-up still had all 12.
    expect(ledger.turns.size).toBe(5 + AGENT_LINK_TURNS_PER_QUESTION);
  });

  it('reads a delegatee’s question base from the linked session', async () => {
    ledgerHolds(7);
    mockGetSessionState.mockResolvedValue({
      sessionId: 'linked-1',
      linkQuestionJson: questionJson(6),
    });

    const questionTurns = await countLinkedQuestionTurn(
      {} as never,
      delegateeState(),
      'delegatee-turn-1',
    );

    expect(mockGetSessionState).toHaveBeenCalledWith({}, TENANT, 'linked-1');
    expect(questionTurns).toBe(2);
  });

  it('counts a redelivered turn once', async () => {
    const state = {
      ...(linkedState(0) as object),
      linkTurnsOf: 'linked-1',
      linkQuestionJson: questionJson(0),
    } as never;
    await countLinkedQuestionTurn({} as never, state, 'turn-x');
    expect(await countLinkedQuestionTurn({} as never, state, 'turn-x')).toBe(1);
  });
});

describe('the link situation a turn carries', () => {
  const caller = {
    callingSpaceId: '55555555-5555-4555-8555-555555555555',
    callingSpaceName: 'Trading Joe',
    callingAgentName: 'Helmsman',
    halfId: '66666666-6666-4666-8666-666666666666',
    callingSessionId: '77777777-7777-4777-8777-777777777777',
  };

  it('counts down as the question takes turns, and counts none itself', async () => {
    const state = {
      ...(linkedState(0) as object),
      linkCallerJson: JSON.stringify(caller),
      linkTurnsOf: 'linked-1',
      linkQuestionJson: questionJson(0),
    } as never;
    const remaining: number[] = [];
    for (let turn = 1; turn <= 3; turn++) {
      const context = await readLinkedSessionContext({} as never, state);
      expect(context).toMatchObject({ caller, turnBudget: AGENT_LINK_TURNS_PER_QUESTION });
      remaining.push(context?.turnsRemaining ?? -1);
      await countLinkedQuestionTurn({} as never, state, `turn-${String(turn)}`);
    }
    expect(remaining).toEqual([12, 11, 10]);
    expect(ledger.turns.size).toBe(3);
  });

  it('reads a delegatee’s turns left from the linked session’s question', async () => {
    ledgerHolds(9);
    mockGetSessionState.mockResolvedValue({
      sessionId: 'linked-1',
      linkQuestionJson: questionJson(6),
    });
    const delegatee = {
      ...(delegateeState() as object),
      linkCallerJson: JSON.stringify(caller),
    } as never;

    expect(await readLinkedSessionContext({} as never, delegatee)).toEqual({
      caller,
      turnBudget: AGENT_LINK_TURNS_PER_QUESTION,
      turnsRemaining: AGENT_LINK_TURNS_PER_QUESTION - 3,
    });
  });

  it('is absent for a session the link did not stamp', async () => {
    expect(await readLinkedSessionContext({} as never, linkedState(4))).toBeUndefined();
  });
});

describe('a call the ceiling stopped before it was sent', () => {
  it('names the question boundary, so the model does not read a refusal of its own call', () => {
    const error = linkedQuestionUnrunCallError(AGENT_LINK_TURNS_PER_QUESTION);
    expect(error).toEqual({
      error: 'budget',
      message:
        'not_run: these are calls your previous question asked for on its last turn. ' +
        "That question's 12-turn ceiling ended before they were sent, so they never ran. " +
        'This is a new question. Every result above still stands. Make the call again only ' +
        'if the new question needs it.',
      retry: true,
    });
    expect(linkedQuestionUnrunCallError(7).message).toContain("That question's 7-turn ceiling");
  });
});

describe('a delegatee at the question’s ceiling', () => {
  it('stops, and its delegate call fails as a budget, not a permission', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_QUESTION - 1);
    mockGetSessionState.mockImplementation((_r: unknown, _t: string, id: string) =>
      Promise.resolve(
        id === 'linked-1'
          ? {
              sessionId: 'linked-1',
              status: 'WAITING_ON_CHILD',
              linkQuestionJson: questionJson(0),
              traceId: 't',
            }
          : {
              sessionId: 'delegatee-1',
              parentSessionId: 'linked-1',
              parentStepExecutionId: 'delegate-step',
            },
      ),
    );

    const stopped = await stopAtLinkedQuestionTurnCeiling({
      redis: {} as never,
      payloadStore: {} as never,
      result: {
        tenantId: TENANT,
        sessionId: 'delegatee-1',
        stepId: 'chat',
        stepExecutionId: 'delegatee-turn',
        stepType: 'ai',
        operationId: 'ai.agent.turn',
        attempt: 1,
        outputRef: null,
      },
      runHotState: delegateeState(),
      stepUpdates: { stepExecutionId: 'delegatee-turn' },
      stepName: 'Chat',
      runtimeState: { schemaVersion: 1, version: 0, updatedAtMs: 0, variables: {} } as never,
      usageSummary: undefined,
      agentMessage: undefined,
      stepUsage: undefined,
      now: 1,
      decision: { action: 'invoke_step', toolId: 'lookup', args: {} },
    });

    expect(stopped).toBe(true);
    const failed = mockAddStepResult.mock.calls[0]![1] as {
      status: string;
      sessionId: string;
      error: { code: string; classification: string; retryable: boolean };
    };
    expect(failed).toMatchObject({ status: 'FAILED', sessionId: 'linked-1' });
    expect(failed.error.code).toBe(AGENT_LINK_TURN_CEILING);
    expect(failed.error.classification).toBe('budget');
    expect(mockAddControlMessage).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ type: 'cancel_run', runId: 'delegatee-1' }),
    );
  });
});
