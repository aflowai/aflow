/**
 * Plan 351 D9 — a question unanswered 10 minutes after its call is cancelled,
 * and the call fails naming the deadline.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockClaimDueShardTimers = vi.fn();
const mockGetSessionState = vi.fn();
const mockAckShardTimer = vi.fn(async () => undefined);

vi.mock('@aflow/redis', () => ({
  addStepJob: vi.fn(),
  addStepResult: vi.fn(),
  addControlMessage: vi.fn(),
  scheduleShardTimer: vi.fn(),
  NoExecutorAvailableError: class NoExecutorAvailableError extends Error {},
  hasAvailableExecutor: vi.fn(),
  getStepInFlight: vi.fn(),
  clearStepInFlight: vi.fn(),
  peekDueStepStallCandidates: vi.fn(async () => []),
  refreshStepStallCandidate: vi.fn(),
  dropStepStallCandidate: vi.fn(),
  stepStallNextCheckAtMs: vi.fn(() => 0),
  STEP_STALL_SCAN_INTERVAL_MS: 30_000,
  TIMER_MAX_CLAIMS: 5,
  getSessionState: (...args: unknown[]) => mockGetSessionState(...args),
  getStepState: vi.fn(),
  isSessionCorrupt: vi.fn(async () => false),
  shardFor: vi.fn(() => 0),
  validateShardOwnership: vi.fn(),
  claimDueShardTimers: (...args: unknown[]) => mockClaimDueShardTimers(...args),
  ackShardTimer: (...args: unknown[]) => mockAckShardTimer(...args),
  ackShardTimerById: vi.fn(async () => true),
  timerId: (t: { stepExecutionId: string; reason: string; attempt: number }) =>
    `${t.stepExecutionId}|${t.reason}|${String(t.attempt)}|`,
  rescheduleClaimedTimer: vi.fn(async () => undefined),
  updateSessionState: vi.fn(),
  appendSessionEvent: vi.fn(),
  markSessionDirty: vi.fn(),
  updateStepState: vi.fn(),
  removeWaitingChild: vi.fn(async () => 0),
}));

vi.mock('@aflow/database', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  insertTimerDeadLetter: vi.fn(async () => undefined),
}));

vi.mock('../../helpers/delegationState.js', () => ({
  leaveChildWaitToRunning: vi.fn(async () => undefined),
}));

import { TimerItemSchema } from '@aflow/schemas';
import { addControlMessage, addStepResult, getStepState } from '@aflow/redis';
import { createProcessDueTimers } from '../timers.js';
import type { SessionOrchestratorBindings } from '../../lifecycle/context.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const CALLER = '33333333-3333-4333-9333-333333333333';
const STEP = '44444444-4444-4444-9444-444444444444';
const LINKED = '66666666-6666-4666-9666-666666666666';

function bindings(): SessionOrchestratorBindings {
  return {
    deps: { redis: {} as never, payloadStore: {} as never, consumerName: 'test-consumer' },
    stallWatchdog: { lastStepStallScanMs: Date.now() },
    forceCompleteInFlightStep: vi.fn(),
    applyResult: vi.fn(),
  } as unknown as SessionOrchestratorBindings;
}

beforeEach(() => {
  vi.mocked(addStepResult).mockReset();
  vi.mocked(addControlMessage).mockReset();
  vi.mocked(getStepState).mockReset();
  mockAckShardTimer.mockClear();
});

describe('the deadline of a question over a link', () => {
  it('cancels the linked session and fails the call naming the deadline', async () => {
    mockClaimDueShardTimers.mockResolvedValueOnce({
      timers: [
        TimerItemSchema.parse({
          tenantId: TENANT,
          sessionId: CALLER,
          stepExecutionId: STEP,
          stepId: 'virtual_link_1',
          operationId: 'agent.link.ask',
          stepType: 'agent',
          reason: 'timeout',
          attempt: 1,
          inputRef: `inline:${Buffer.from('{}').toString('base64')}`,
          traceId: 'trace-link',
          dueAtMs: Date.now(),
        }),
      ],
      poisoned: [],
      malformedPoisoned: [],
      oldestDueAgeMs: 0,
    });
    mockGetSessionState.mockImplementation(async (...args: unknown[]) =>
      args[2] === CALLER
        ? {
            status: 'WAITING_ON_CHILD',
            delegationPauseSource: 'child_running',
            waitingForChildSessionIds: [LINKED],
          }
        : { parentStepExecutionId: STEP },
    );
    vi.mocked(getStepState).mockResolvedValueOnce({
      status: 'PAUSED',
      operationId: 'agent.link.ask',
    } as never);

    await createProcessDueTimers(bindings())();

    expect(vi.mocked(addControlMessage).mock.calls[0]?.[1]).toMatchObject({
      type: 'cancel_run',
      runId: LINKED,
    });
    const failed = vi.mocked(addStepResult).mock.calls[0]?.[1];
    expect(failed).toMatchObject({
      status: 'FAILED',
      stepExecutionId: STEP,
      error: { code: 'AGENT_LINK_DEADLINE', classification: 'timeout', retryable: false },
    });
    expect(failed?.error?.message).toMatch(
      /^deadline: the linked space did not answer within 10 minutes/,
    );
    expect(mockAckShardTimer).toHaveBeenCalled();
  });
});
