/**
 * Plan 351 D9, P5 — the turn ceiling and the rest, as `applyAgentDecision`
 * applies them to a linked session's decision. The conversation's ledger
 * counts every turn, and each question counts its own from its base. A
 * question at its ceiling rests the session with what it had found, and
 * closes nothing. An answer leaves the session resting for the next question.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, SessionAgentTarget, StepExecutionId } from '@aflow/schemas';
import { AGENT_LINK_TURNS_PER_QUESTION } from '@aflow/schemas';
import type { SessionEvent } from '@aflow/redis';

const mocks = vi.hoisted(() => ({
  atomicCompleteStep: vi.fn(),
  addControlMessage: vi.fn(),
  enqueuePendingAndReconcile: vi.fn(),
  release: vi.fn(),
  forget: vi.fn(),
  ledger: new Set<string>(),
  ledgerOf: [] as string[],
}));

vi.mock('@aflow/redis', async () => {
  const actual = await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis');
  return {
    ...actual,
    atomicCompleteStep: (...args: unknown[]) => mocks.atomicCompleteStep(...args),
    addControlMessage: (...args: unknown[]) => mocks.addControlMessage(...args),
    updateSessionState: vi.fn().mockResolvedValue(undefined),
    getSessionState: vi.fn().mockResolvedValue(undefined),
    registerBarrierWatchdog: vi.fn().mockResolvedValue(undefined),
    markRunInactive: vi.fn().mockResolvedValue(undefined),
    removeBarrierWatchdog: vi.fn().mockResolvedValue(undefined),
    shardFor: () => 'shard-0',
    countAgentLinkTurn: (_r: unknown, _t: string, of: string, turn: string) => {
      mocks.ledgerOf.push(of);
      mocks.ledger.add(turn);
      return Promise.resolve(mocks.ledger.size);
    },
    readAgentLinkTurns: () => Promise.resolve(mocks.ledger.size),
    releaseAgentLinkQuestion: (...args: unknown[]) => mocks.release(...args),
    forgetAgentLinkConversation: (...args: unknown[]) => mocks.forget(...args),
  };
});

vi.mock('../../../StepService/index.js', () => ({
  waitForInput: vi.fn(),
  completeStep: vi.fn(),
  failStep: vi.fn(),
}));
vi.mock('../../helpers/recoveryEmitter.js', () => ({
  buildStepCompletedRecoveryEvents: vi.fn().mockResolvedValue([]),
  buildRunPausedAfterStepSucceededRecoveryEvents: vi.fn().mockResolvedValue([]),
}));
vi.mock('../enqueueDelegationCompletion.js', () => ({
  enqueuePendingAndReconcile: (...args: unknown[]) => mocks.enqueuePendingAndReconcile(...args),
  isDelegationUpsertFailure: () => false,
}));
vi.mock('../forwardChildEvent.js', () => ({
  forwardEventToParent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../cybernetic/WorkflowRunHarness.js', () => ({
  routeRunnerTerminalToHarness: vi.fn().mockResolvedValue(undefined),
}));

const { applyAgentDecision } = await import('../applyAgentDecision.js');
const { readUnrunToolResults, unrunToolResultsVarKey } =
  await import('../../helpers/unrunToolCalls.js');

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const LINKED = 'linked-1';
const HALF = '33333333-3333-4333-8333-333333333333';
const STEP_EXEC_ID = 'turn-now' as StepExecutionId;
const NOW = 1_700_000_000_000;

const CALLER = JSON.stringify({
  callingSpaceId: '11111111-1111-4111-8111-111111111111',
  callingSpaceName: 'Trading Joe',
  callingAgentName: 'Helmsman',
  halfId: HALF,
  callingSessionId: '66666666-6666-4666-8666-666666666666',
});

function agentDef(): AgentDefinition {
  return {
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
        name: 'Chat',
        config: {},
        tags: [],
        optional: false,
        onSuccess: { next: [{ stepId: 'lookup', priority: 50 }] },
        onFailure: { next: [] },
      },
      {
        stepId: 'lookup',
        stepType: 'memory',
        operation: 'memory.store.get',
        name: 'Lookup',
        config: {},
        tags: [],
        optional: false,
        onSuccess: { next: [{ stepId: 'chat', priority: 50 }] },
        onFailure: { next: [{ stepId: 'chat', priority: 50 }] },
      },
    ],
  } as unknown as AgentDefinition;
}

function makePayloadStore() {
  const mem = new Map<string, unknown>();
  let counter = 0;
  return {
    store: vi.fn((params: { data: unknown }) => {
      counter += 1;
      const ref = `mem:${String(counter)}`;
      mem.set(ref, params.data);
      return Promise.resolve(ref);
    }),
    retrieve: vi.fn((ref: string) =>
      Promise.resolve(
        ref.startsWith('inline:')
          ? (JSON.parse(
              Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8'),
            ) as unknown)
          : mem.get(ref),
      ),
    ),
  };
}

/** A linked session's turn; `conversation: false` makes it a session it delegated to. */
function makeParams(decision: Record<string, unknown>, opts: { conversation?: boolean } = {}) {
  const def = agentDef();
  const runtimeState = { schemaVersion: 1 as const, variables: {}, version: 0, updatedAtMs: NOW };
  const outputRef = `inline:${Buffer.from(
    JSON.stringify({
      decision,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      model: 'test-model',
      turnNumber: 2,
    }),
  ).toString('base64')}`;
  const scheduleStep = vi.fn().mockResolvedValue('sex-next' as StepExecutionId);
  return {
    scheduleStep,
    params: {
      redis: {} as never,
      payloadStore: makePayloadStore() as never,
      result: {
        tenantId: TENANT,
        sessionId: opts.conversation === false ? 'delegatee-1' : LINKED,
        stepId: 'chat',
        stepExecutionId: STEP_EXEC_ID,
        stepType: 'ai',
        operationId: 'ai.agent.turn',
        attempt: 1,
        outputRef,
        traceId: 'trace-1',
        nowMs: NOW,
      },
      runHotState: {
        sessionId: opts.conversation === false ? 'delegatee-1' : LINKED,
        tenantId: TENANT,
        status: 'RUNNING',
        target: { kind: 'platform-role', systemRole: 'helmsman' } as SessionAgentTarget,
        runtimeState,
        linkCallerJson: CALLER,
        linkTurnBudget: AGENT_LINK_TURNS_PER_QUESTION,
        linkTurnsOf: LINKED,
        parentSessionId: 'caller-1',
        parentStepExecutionId: 'link-step-2',
        ...(opts.conversation === false
          ? {}
          : { linkConversationJson: JSON.stringify({ rootRunId: 'root-run', halfId: HALF }) }),
      } as never,
      stepDef: def.steps[0],
      stepState: { stepId: 'chat', stepExecutionId: STEP_EXEC_ID, startedAt: NOW } as never,
      agentDef: def,
      stepUpdates: { stepExecutionId: STEP_EXEC_ID, status: 'SUCCEEDED' as const, endedAt: NOW },
      currentRuntimeState: runtimeState,
      scheduleStep,
    },
  };
}

/** The ledger already holds `turns` turns from earlier questions and delegatees. */
function ledgerHolds(turns: number): void {
  mocks.ledger = new Set(Array.from({ length: turns }, (_, i) => `earlier-${String(i)}`));
}

const ANSWER = { action: 'complete', result: 'Plan 346 covers it.', message: 'Plan 346.' };
const TOOL_CALL = { action: 'invoke_step', toolId: 'lookup', args: { target: { path: 'a' } } };

beforeEach(() => {
  for (const fn of [
    mocks.atomicCompleteStep,
    mocks.addControlMessage,
    mocks.enqueuePendingAndReconcile,
    mocks.release,
    mocks.forget,
  ]) {
    fn.mockReset().mockResolvedValue(undefined);
  }
  mocks.ledger = new Set();
  mocks.ledgerOf = [];
});

describe('the turn ceiling gate in applyAgentDecision (D9, P5)', () => {
  it('rests a linked session whose question reaches the ceiling, with what it had found, and closes nothing', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_QUESTION - 1);
    const { params, scheduleStep } = makeParams({
      ...TOOL_CALL,
      message: 'Plan 346 looks likely. Checking its gate.',
    });

    expect(await applyAgentDecision(params as never)).toBe(true);

    expect(mocks.ledgerOf).toEqual([LINKED]);
    expect(scheduleStep).not.toHaveBeenCalled();
    // No closed conversation and no cancelled session on the ceiling alone.
    expect(mocks.forget).not.toHaveBeenCalled();
    expect(mocks.addControlMessage).not.toHaveBeenCalled();

    const runUpdates = mocks.atomicCompleteStep.mock.calls[0]![3] as Record<string, unknown>;
    expect(runUpdates).toMatchObject({
      status: 'PAUSED',
      pauseReason: 'agent_link_rest',
      linkAnsweredStepExecutionId: 'link-step-2',
    });
    expect(JSON.parse(String(runUpdates['linkQuestionJson']))).toMatchObject({
      turnsBase: 0,
      turnCeilingReached: true,
    });
    // The final output is what the agent had found so far.
    const store = (params.payloadStore as unknown as { store: ReturnType<typeof vi.fn> }).store;
    const stored = store.mock.calls.at(-1)![0] as { data: unknown };
    expect(stored.data).toBe('Plan 346 looks likely. Checking its gate.');
    expect(runUpdates['finalOutputRef']).toBe(await store.mock.results.at(-1)!.value);
    expect(mocks.release).toHaveBeenCalledWith({}, TENANT, 'root-run', HALF);
  });

  it.each([
    ['wrote none', TOOL_CALL],
    ['wrote only whitespace', { ...TOOL_CALL, message: ' \n\t ' }],
  ])('rests with the question’s earlier text when the ceiling turn %s', async (_, decision) => {
    ledgerHolds(AGENT_LINK_TURNS_PER_QUESTION + 4);
    const { params } = makeParams(decision);
    const runtimeState = {
      ...params.currentRuntimeState,
      variables: {
        'chat.assistant_message': {
          ref: { kind: 'inline', value: 'Plan 346 looks likely. Checking its gate.' },
          updatedAtMs: NOW,
          version: 2,
        },
      },
    };
    params.currentRuntimeState = runtimeState;
    Object.assign(params.runHotState as object, {
      runtimeState,
      linkQuestionJson: JSON.stringify({
        continued: true,
        turnsBase: 5,
        tokensBase: 0,
        costUsdBase: 0,
        messageVersionBase: 1,
      }),
    });

    expect(await applyAgentDecision(params as never)).toBe(true);

    const store = (params.payloadStore as unknown as { store: ReturnType<typeof vi.fn> }).store;
    const stored = store.mock.calls.at(-1)![0] as { data: unknown };
    expect(stored.data).toBe('Plan 346 looks likely. Checking its gate.');
    const runUpdates = mocks.atomicCompleteStep.mock.calls[0]![3] as Record<string, unknown>;
    expect(JSON.parse(String(runUpdates['linkQuestionJson']))).toMatchObject({
      messageVersionBase: 1,
      turnCeilingReached: true,
    });
  });

  it('answers each call the ceiling stopped, for the next question to deliver', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_QUESTION - 1);
    const { params } = makeParams({
      action: 'invoke_steps',
      calls: [
        { toolId: 'lookup', args: { target: { path: 'a' } } },
        { toolId: 'memory.store.get', args: { target: { path: 'b' } } },
      ],
    });

    expect(await applyAgentDecision(params as never)).toBe(true);

    const runUpdates = mocks.atomicCompleteStep.mock.calls[0]![3] as {
      runtimeState: { variables: Record<string, unknown> };
    };
    const unrun = readUnrunToolResults(runUpdates.runtimeState as never, 'chat');
    expect(unrun.map((r) => [r.toolCallId, r.name, r.status])).toEqual([
      ['turnnow_0', 'lookup', 'FAILED'],
      ['turnnow_1', 'memory.store.get', 'FAILED'],
    ]);
    expect(unrun[0]!.error).toMatchObject({ error: 'budget' });
    expect(unrun[0]!.error!.message).toContain('never ran');
  });

  it('clears the stopped calls once the next turn has received them', async () => {
    const { params } = makeParams(ANSWER);
    params.currentRuntimeState = {
      ...params.currentRuntimeState,
      variables: {
        [unrunToolResultsVarKey('chat')]: { ref: { kind: 'inline', value: [{ toolCallId: 'x' }] } },
      },
    };

    expect(await applyAgentDecision(params as never)).toBe(true);

    const runUpdates = mocks.atomicCompleteStep.mock.calls[0]![3] as {
      runtimeState: { variables: Record<string, unknown> };
    };
    expect(runUpdates.runtimeState.variables).not.toHaveProperty(unrunToolResultsVarKey('chat'));
  });

  it('gives a follow-up its own ceiling: its 3rd turn runs on at a conversation ledger of 8', async () => {
    // The first question took 5 turns. The follow-up was asked at a ledger of 5.
    ledgerHolds(7);
    const { params, scheduleStep } = makeParams(TOOL_CALL);
    (params.runHotState as unknown as Record<string, unknown>)['linkQuestionJson'] = JSON.stringify(
      { continued: true, turnsBase: 5, tokensBase: 0, costUsdBase: 0 },
    );

    expect(await applyAgentDecision(params as never)).toBe(true);

    expect(mocks.ledger.size).toBe(8);
    expect(scheduleStep).toHaveBeenCalled();
    const rested = mocks.atomicCompleteStep.mock.calls.some(
      (call) => (call[3] as { pauseReason?: string }).pauseReason === 'agent_link_rest',
    );
    expect(rested).toBe(false);
  });

  it('closes a session the linked session delegated to, counting its turns in the same ledger', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_QUESTION - 1);
    const { params, scheduleStep } = makeParams(TOOL_CALL, { conversation: false });

    expect(await applyAgentDecision(params as never)).toBe(true);

    expect(mocks.ledgerOf).toEqual([LINKED]);
    expect(scheduleStep).not.toHaveBeenCalled();
    expect(mocks.addControlMessage).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ type: 'cancel_run', runId: 'delegatee-1' }),
    );
  });
});

describe('an answer in a conversation (P5)', () => {
  it('rests the linked session for the next question, and returns the answer', async () => {
    ledgerHolds(2);
    const { params } = makeParams(ANSWER);

    expect(await applyAgentDecision(params as never)).toBe(true);

    const runUpdates = mocks.atomicCompleteStep.mock.calls[0]![3] as Record<string, unknown>;
    expect(runUpdates).toMatchObject({
      status: 'PAUSED',
      pauseReason: 'agent_link_rest',
      currentStepId: 'chat',
      currentStepExecutionId: STEP_EXEC_ID,
      // The rest names the call it answered, so a later call never takes it.
      linkAnsweredStepExecutionId: 'link-step-2',
    });
    // The rest asks no one: no request a person could be shown or told of.
    expect(runUpdates['requestedInputRef']).toBeUndefined();
    const events = mocks.atomicCompleteStep.mock.calls[0]![4] as SessionEvent[];
    expect(events.map((e) => e.eventType)).toEqual(['StepSucceeded', 'SessionPaused']);

    expect(mocks.release).toHaveBeenCalledWith({}, TENANT, 'root-run', HALF);
    // The answer returns through applyResult's sweep over the PAUSED session,
    // which the reconcile reads as an answer.
    expect(mocks.enqueuePendingAndReconcile).not.toHaveBeenCalled();
    expect(mocks.forget).not.toHaveBeenCalled();
  });

  it('rests the session after an answer on the question’s last turn, so the next question gets its own', async () => {
    ledgerHolds(AGENT_LINK_TURNS_PER_QUESTION - 1);
    const { params } = makeParams(ANSWER);

    expect(await applyAgentDecision(params as never)).toBe(true);

    const runUpdates = mocks.atomicCompleteStep.mock.calls[0]![3] as Record<string, unknown>;
    expect(runUpdates['status']).toBe('PAUSED');
    expect(runUpdates['linkQuestionJson']).toBeUndefined();
    expect(mocks.forget).not.toHaveBeenCalled();
    expect(mocks.enqueuePendingAndReconcile).not.toHaveBeenCalled();
  });

  it('a session the linked session delegated to completes as before, its turn counted', async () => {
    ledgerHolds(2);
    const { params } = makeParams(ANSWER, { conversation: false });

    expect(await applyAgentDecision(params as never)).toBe(true);

    expect(mocks.ledgerOf).toEqual([LINKED]);
    const runUpdates = mocks.atomicCompleteStep.mock.calls[0]![3] as Record<string, unknown>;
    expect(runUpdates['status']).toBe('SUCCEEDED');
    expect(mocks.release).not.toHaveBeenCalled();
  });
});
