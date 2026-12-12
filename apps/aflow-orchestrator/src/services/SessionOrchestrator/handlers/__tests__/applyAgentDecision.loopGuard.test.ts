import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, SessionAgentTarget, StepExecutionId } from '@aflow/schemas';

vi.mock('@aflow/redis', async () => ({
  ...(await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis')),
  atomicCompleteStep: vi.fn(),
  updateSessionState: vi.fn(),
  getSessionState: vi.fn(),
  registerBarrierWatchdog: vi.fn().mockResolvedValue(undefined),
}));

const mockWaitForInput = vi.fn();
const mockFailStep = vi.fn();
vi.mock('../../../StepService/index.js', () => ({
  waitForInput: (...args: unknown[]) => mockWaitForInput(...args),
  completeStep: vi.fn(),
  failStep: (...args: unknown[]) => mockFailStep(...args),
}));

vi.mock('../../helpers/recoveryEmitter.js', () => ({
  buildStepCompletedRecoveryEvents: vi.fn().mockResolvedValue([]),
}));

vi.mock('../forwardChildEvent.js', () => ({
  forwardEventToParent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../cybernetic/WorkflowRunHarness.js', () => ({
  routeRunnerTerminalToHarness: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../cybernetic/harness/sessionWakeup.js', () => ({
  wakeSessionForRunWakeups: vi.fn().mockResolvedValue('read'),
}));

const { applyAgentDecision } = await import('../applyAgentDecision.js');
const { loopVarKeys } = await import('../callSignature.js');

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const SESSION_ID = '99999999-2222-3333-4444-555555555555';
const STEP_EXEC_ID = 'sex-1' as StepExecutionId;
const NOW = 1_700_000_000_000;
const PATH = '/run/outputs/0537_0';
const TARGET = `memory.store.get:{"path":"${PATH}"}`;
const KEYS = loopVarKeys('chat');

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

function agentDef(config: Record<string, unknown>): AgentDefinition {
  return {
    flowId: 'loop-guard-agent',
    schemaVersion: 1,
    metadata: { name: 'Agent', tags: [] },
    stateVariables: [],
    startStepId: 'chat',
    steps: [
      {
        stepId: 'chat',
        stepType: 'ai',
        operation: 'ai.agent.turn',
        name: 'Agent',
        config,
        tags: [],
        optional: false,
        onSuccess: { next: [] },
        onFailure: { next: [] },
      },
    ],
  } as unknown as AgentDefinition;
}

/** A turn whose read of PATH is the twelfth in the window, after eleven turns of one read each. */
function makeParams(def: AgentDefinition) {
  const outputRef = inline({
    decision: {
      action: 'invoke_step',
      toolId: 'memory.store.get',
      args: { target: { path: PATH }, jsonPath: 'output.result.title' },
    },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    model: 'test-model',
    turnNumber: 12,
  });
  const turnInputRef = inline({
    newToolResults: [
      {
        kind: 'tool_result',
        toolCallId: 'call-11',
        toolName: 'memory.store.get',
        operationId: 'memory.store.get',
        status: 'SUCCEEDED',
        summary: '{"stat":{"path":"/run/outputs/0537_0","sizeBytes":22582}}',
      },
    ],
  });
  const variables = {
    [KEYS.recentReadTargets]: {
      ref: { kind: 'inline', value: Array.from({ length: 11 }, () => [TARGET]) },
      updatedAtMs: NOW,
      version: 11,
    },
  };
  const runtimeState = { schemaVersion: 1 as const, variables, version: 3, updatedAtMs: NOW };
  const payloadStore = {
    store: vi.fn(async () => 'mem:1'),
    retrieve: vi.fn(async (ref: string) =>
      JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8')),
    ),
  };
  return {
    db: {} as never,
    redis: {} as never,
    payloadStore: payloadStore as never,
    result: {
      tenantId: TENANT,
      sessionId: SESSION_ID,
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
      sessionId: SESSION_ID,
      status: 'RUNNING',
      target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' } as SessionAgentTarget,
      runtimeState,
    } as never,
    stepDef: def.steps[0],
    stepState: {
      stepId: 'chat',
      stepExecutionId: STEP_EXEC_ID,
      startedAt: NOW,
      inputRef: turnInputRef,
    } as never,
    agentDef: def,
    stepUpdates: { stepExecutionId: STEP_EXEC_ID, status: 'SUCCEEDED' as const, endedAt: NOW },
    currentRuntimeState: runtimeState,
    scheduleStep: vi.fn(),
  };
}

beforeEach(() => {
  mockWaitForInput.mockReset().mockResolvedValue(undefined);
  mockFailStep.mockReset().mockResolvedValue(undefined);
});

describe('the loop guard stopping an agent', () => {
  it('pauses a conversation with a person, asking the finding, and restarts its windows', async () => {
    const params = makeParams(agentDef({ agentRole: 'assistant', completionPolicy: 'open_ended' }));

    await expect(applyAgentDecision(params as never)).resolves.toBe(true);

    expect(mockFailStep).not.toHaveBeenCalled();
    expect(mockWaitForInput).toHaveBeenCalledOnce();
    const opts = mockWaitForInput.mock.calls[0]![3] as {
      prompt: string;
      pauseType: string;
      runtimeState: { variables: Record<string, { ref?: { value?: unknown } }> };
    };
    expect(opts.pauseType).toBe('guardrail_escalation');
    expect(opts.prompt).toContain(
      `memory.store.get on {"path":"${PATH}"} 12 times in the last 16 turns`,
    );
    expect(opts.prompt).toContain('The last one returned SUCCEEDED: {"stat"');
    expect(opts.prompt).toContain('Tell me what to do next');
    expect(opts.runtimeState.variables[KEYS.recentReadTargets]).toBeUndefined();
    expect(opts.runtimeState.variables[KEYS.recentSignatures]).toBeUndefined();
    expect(String(opts.runtimeState.variables[KEYS.finding]?.ref?.value)).toContain(
      'The loop guard paused this conversation',
    );
  });

  it('fails an unattended run and stores the finding for a retry', async () => {
    const params = makeParams(
      agentDef({ agentRole: 'subagent', requestInputPolicy: 'never', completionPolicy: 'allowed' }),
    );

    await expect(applyAgentDecision(params as never)).resolves.toBe(true);

    expect(mockWaitForInput).not.toHaveBeenCalled();
    expect(mockFailStep).toHaveBeenCalledOnce();
    const opts = mockFailStep.mock.calls[0]![3] as { errorRef: string };
    const stored = JSON.parse(
      Buffer.from(opts.errorRef.slice('inline:'.length), 'base64').toString('utf8'),
    ) as { code: string; details: Record<string, unknown> };
    expect(stored.code).toBe('AGENT_LOOP_DETECTED');
    expect(stored.details).toMatchObject({ rule: 'same_target', count: 12, call: TARGET });
    expect(String(stored.details['lastResult'])).toContain('SUCCEEDED: {"stat"');
  });
});
