/**
 * Plan 351 D7, D8 — when a linked session ends, the caller's call answers with
 * the target's words as untrusted data, who answered, and the turns, tokens
 * and cost, so the caller sees what the question cost.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetSessionState = vi.fn();
const mockGetStepState = vi.fn();
const mockAddStepResult = vi.fn();

vi.mock('@aflow/redis', () => ({
  getSessionState: (...args: unknown[]) => mockGetSessionState(...args),
  getStepState: (...args: unknown[]) => mockGetStepState(...args),
  updateSessionState: vi.fn(),
  updateStepState: vi.fn(),
  markSessionDirty: vi.fn(),
  appendSessionEvent: vi.fn(),
  addStepResult: (...args: unknown[]) => mockAddStepResult(...args),
  removeWaitingChild: vi.fn(() => Promise.resolve(0)),
}));
vi.mock('../../helpers/delegationState.js', () => ({ leaveChildWaitToRunning: vi.fn() }));

import { resumeParentOnChildComplete } from '../resumeParentOnChildComplete.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const answeredBy = { spaceId: 'fc', spaceName: 'Full Circle', agentName: 'Helmsman' };

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSessionState
    .mockResolvedValueOnce({
      parentSessionId: 'caller',
      parentStepExecutionId: 'link-step',
      spaceId: 'fc',
      finalOutputRef: 'redis://final',
      linkCallerJson: JSON.stringify({
        callingSpaceId: '11111111-1111-4111-8111-111111111111',
        callingSpaceName: 'Trading Joe',
        callingAgentName: 'Helmsman',
        halfId: '33333333-3333-4333-8333-333333333333',
        callingSessionId: '66666666-6666-4666-8666-666666666666',
      }),
      usageSummary: {
        totalPromptTokens: 180_000,
        totalCompletionTokens: 2_000,
        totalTokens: 182_000,
        totalCostUsd: 0.91,
        models: ['glm-pro'],
      },
      runtimeState: {
        variables: { 'ai.agent.turnNumber.helmsman': { ref: { kind: 'inline', value: 2 } } },
      },
    })
    .mockResolvedValueOnce({ sessionId: 'caller', status: 'WAITING_ON_CHILD', traceId: 't' });
  mockGetStepState.mockResolvedValue({
    stepId: 'virtual_link_1',
    stepType: 'agent',
    attempt: 1,
    parentStepExecutionId: 'turn-step',
    operationId: 'agent.link.ask',
    inputRef: 'inline:e30=',
    outputRef: inline({ linkedSessionId: 'linked-1', status: 'RUNNING', answeredBy }),
  });
});

describe('a linked session ends', () => {
  it('answers the call with the untrusted answer block and its cost', async () => {
    await resumeParentOnChildComplete({} as never, TENANT, 'linked-1', 'SUCCEEDED', undefined, {
      retrieve: () => Promise.resolve('Plan 346 covers the Store rehearsal gate.'),
    } as never);

    const result = mockAddStepResult.mock.calls[0]![1] as { status: string; outputRef: string };
    expect(result.status).toBe('SUCCEEDED');
    const output = JSON.parse(
      Buffer.from(result.outputRef.slice('inline:'.length), 'base64').toString('utf8'),
    ) as Record<string, unknown>;
    expect(String(output['answer'])).toMatch(
      /^<untrusted-data source="agent_link_answer">[\s\S]*Plan 346 covers the Store rehearsal gate\.[\s\S]*<\/untrusted-data>$/,
    );
    expect(output).toMatchObject({
      answeredBy,
      linkedSessionId: 'linked-1',
      turns: 2,
      tokens: 182_000,
      costUsd: 0.91,
    });
    expect(output['childOutput']).toBeUndefined();
  });
});
