import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockAtomicCompleteStep = vi.fn();
const mockDecrementShardActiveRuns = vi.fn();
const mockRemoveBarrierWatchdog = vi.fn();
const mockShardFor = vi.fn().mockReturnValue('shard-0');

vi.mock('@aflow/redis', () => ({
  atomicCompleteStep: (...args: unknown[]) => mockAtomicCompleteStep(...args),
  markRunInactive: (...args: unknown[]) => mockDecrementShardActiveRuns(...args),
  shardFor: (...args: unknown[]) => mockShardFor(...args),
  removeBarrierWatchdog: (...args: unknown[]) => mockRemoveBarrierWatchdog(...args),
}));

vi.mock('@aflow/memory-paths', () => ({
  detectOutputFields: () => ['data'],
}));

vi.mock('../../../../lib/orchestratorLogger.js', () => ({
  logOrchestratorError: vi.fn(),
}));

const mockBuildStepCompletedRecoveryEvents = vi.fn().mockResolvedValue([]);
vi.mock('../../helpers/recoveryEmitter.js', () => ({
  buildStepCompletedRecoveryEvents: (...args: unknown[]) =>
    mockBuildStepCompletedRecoveryEvents(...args),
}));

const mockApplyOutputMapping = vi.fn();
const mockBuildOutputVariables = vi.fn().mockReturnValue([]);
const mockAccumulateUsageSummary = vi.fn().mockReturnValue(undefined);
const readFallback = (_state: unknown, _key: string, fallback: unknown) => fallback;
const mockReadInlineVar = vi.fn(readFallback);
const mockWriteInlineVar = vi.fn();
vi.mock('../../helpers/runtimeState.js', () => ({
  accumulateUsageSummary: (...args: unknown[]) => mockAccumulateUsageSummary(...args),
  applyOutputMapping: (...args: unknown[]) => mockApplyOutputMapping(...args),
  buildOutputVariables: (...args: unknown[]) => mockBuildOutputVariables(...args),
  readInlineVar: (...args: [unknown, string, unknown]) => mockReadInlineVar(...args),
  writeInlineVar: (...args: unknown[]) => mockWriteInlineVar(...args),
  transitionConditionContext: () => ({}),
  successConditionsReadOutput: () => false,
  refStateRoutingError: () => null,
}));

const mockBuildToolResultSummary = vi.fn().mockReturnValue(undefined);
const mockBuildToolResultSummaryWithMeta = vi.fn().mockReturnValue({
  text: 'summary-text',
  meta: { kind: 'memory_read', chars: 12, continuationEmitted: true },
});
vi.mock('../../helpers/outputSummary.js', () => ({
  buildToolResultSummary: (...args: unknown[]) => mockBuildToolResultSummary(...args),
  buildToolResultSummaryWithMeta: (...args: unknown[]) =>
    mockBuildToolResultSummaryWithMeta(...args),
}));

const mockIsHistoryEnabled = vi.fn(() => false);
const mockLoadOrCreateConversation = vi.fn();
const mockStoreConversation = vi.fn();
vi.mock('../../helpers/aiHistory.js', () => ({
  isHistoryEnabled: () => mockIsHistoryEnabled(),
  loadOrCreateConversation: (...args: unknown[]) => mockLoadOrCreateConversation(...args),
  storeConversation: (...args: unknown[]) => mockStoreConversation(...args),
}));

vi.mock('../../helpers/delegationState.js', () => ({
  getClearedDelegationStatePatch: () => ({}),
}));

const mockEnqueuePendingAndReconcile = vi.fn();
vi.mock('../enqueueDelegationCompletion.js', () => ({
  enqueuePendingAndReconcile: (...args: unknown[]) => mockEnqueuePendingAndReconcile(...args),
  isDelegationUpsertFailure: () => false,
}));

const mockRouteRunnerTerminalToHarness = vi.fn();
vi.mock('../../../cybernetic/WorkflowRunHarness.js', () => ({
  routeRunnerTerminalToHarness: (...args: unknown[]) => mockRouteRunnerTerminalToHarness(...args),
}));

vi.mock('../forwardChildEvent.js', () => ({
  forwardEventToParent: vi.fn(),
}));

// A fixture declaring an array path beside a single one, which no registered
// operation does.
const { IMAGE_FIXTURE_OPERATION } = vi.hoisted(() => ({
  IMAGE_FIXTURE_OPERATION: 'browser.page.screenshot_fixture',
}));
vi.mock('@aflow/schemas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/schemas')>();
  const base = actual.getOperation('api.http.call')!;
  const fixture = {
    ...base,
    operationId: IMAGE_FIXTURE_OPERATION,
    stepType: 'browser',
    group: 'page',
    verb: 'screenshot_fixture',
    imageOutputPaths: ['image', 'frames[]'],
  };
  return {
    ...actual,
    getOperation: (id: string) =>
      id === IMAGE_FIXTURE_OPERATION ? fixture : actual.getOperation(id),
  };
});

vi.mock('@aflow/database', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    tenantIdToSchemaName: (t: string) => `tenant_${t}`,
  };
});

import { toolResultMessage } from '@aflow/schemas';
import { applyStepSucceeded, type ApplyStepSucceededParams } from '../applyStepSucceeded.js';
import { buildToolResultEnvelopes } from '../../helpers/toolResultEnvelope.js';
import {
  OUTPUT_READ_RETRY_BASE_MS,
  OUTPUT_READ_RETRY_MAX_MS,
  outputReadRetryDelayMs,
  readStepOutput,
  unreadOutputStepMetadata,
  unreadOutputToolError,
} from '../succeededToolResult.js';
import {
  MAX_CONSECUTIVE_TOOL_FAILURES,
  toolFailureVarKeys,
  toolsOverFailureCap,
} from '../toolFailureAccounting.js';
import type { ToolResultSummary } from '../../types.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const SESSION_ID = 'runner-session-1';
const STEP_EXEC_ID = 'step-exec-1';

function makeAgentDefWithTerminalStep() {
  return {
    flowId: 'cybernetic-runner',
    schemaVersion: 1,
    metadata: { name: 'Runner', tags: ['system'] },
    stateVariables: [],
    startStepId: 'execute',
    steps: [
      {
        stepId: 'submit_output',
        stepType: 'agent',
        operation: 'agent.control.submit_output',
        name: 'Submit Output',
        config: {},
        tags: [],
        optional: false,
        onSuccess: { next: [] },
        onFailure: { next: [{ stepId: 'execute', priority: 50 }] },
      },
    ],
  } as never;
}

function makeRuntimeState() {
  return { version: 1, variables: {}, updatedAtMs: 0 } as never;
}

function makeParams(
  overrides: {
    workflowExecution?: { runId: string; taskId: string; attempt: number };
    parentSessionId?: string;
    /** Pass `omitDb: true` to construct params without `db` (back-compat path). */
    omitDb?: boolean;
  } = {},
): ApplyStepSucceededParams {
  const runtimeState = makeRuntimeState();
  mockApplyOutputMapping.mockResolvedValue({
    updatedState: runtimeState,
    patch: { version: 1, changed: [] },
  });

  const runHotState = {
    sessionId: SESSION_ID,
    status: 'RUNNING',
    runtimeState,
    ...(overrides.workflowExecution ? { workflowExecution: overrides.workflowExecution } : {}),
    ...(overrides.parentSessionId ? { parentSessionId: overrides.parentSessionId } : {}),
  } as never;

  const params: ApplyStepSucceededParams = {
    redis: {} as never,
    payloadStore: {} as never,
    ...(overrides.omitDb ? {} : { db: {} as never }),
    result: {
      tenantId: TENANT,
      sessionId: SESSION_ID,
      stepId: 'submit_output',
      stepExecutionId: STEP_EXEC_ID,
      stepType: 'agent',
      operationId: 'agent.control.submit_output',
      attempt: 1,
      outputRef: 'inline:eyJyZXN1bHQiOnt9fQ==',
      traceId: 'trace-1',
      nowMs: 1_700_000_000_000,
    },
    runHotState,
    stepDef: {
      stepId: 'submit_output',
      stepType: 'agent',
      operation: 'agent.control.submit_output',
      name: 'Submit Output',
      config: {},
      tags: [],
      optional: false,
      onSuccess: { next: [] },
      onFailure: { next: [{ stepId: 'execute', priority: 50 }] },
    } as never,
    stepState: { stepId: 'submit_output', startedAt: 1_700_000_000_000 } as never,
    agentDef: makeAgentDefWithTerminalStep(),
    stepUpdates: { stepExecutionId: STEP_EXEC_ID, startedAt: 1_700_000_000_000 } as never,
    currentRuntimeState: runtimeState,
    scheduleStep: vi.fn(),
  };

  return params;
}

describe('applyStepSucceeded — Runner-terminal harness intercept', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAtomicCompleteStep.mockResolvedValue(undefined);
    mockDecrementShardActiveRuns.mockResolvedValue(undefined);
    mockRemoveBarrierWatchdog.mockResolvedValue(undefined);
    mockEnqueuePendingAndReconcile.mockResolvedValue(undefined);
    mockRouteRunnerTerminalToHarness.mockResolvedValue(undefined);
  });

  it('routes terminal SUCCEEDED to the harness when workflowExecution is set', async () => {
    await applyStepSucceeded(
      makeParams({
        workflowExecution: { runId: 'wfrun-1', taskId: 'task-A', attempt: 1 },
      }),
    );

    expect(mockAtomicCompleteStep).toHaveBeenCalledOnce();
    expect(mockRouteRunnerTerminalToHarness).toHaveBeenCalledOnce();
    const [, runState, kind, payloads] = mockRouteRunnerTerminalToHarness.mock.calls[0]!;
    expect(runState).toMatchObject({
      tenantId: TENANT,
      workflowExecution: { runId: 'wfrun-1', taskId: 'task-A', attempt: 1 },
    });
    expect(kind).toBe('SUCCEEDED');
    expect(payloads).toMatchObject({ outputRef: 'inline:eyJyZXN1bHQiOnt9fQ==' });

    // Legacy parent delegation reconcile MUST NOT run for harness-spawned Runners.
    expect(mockEnqueuePendingAndReconcile).not.toHaveBeenCalled();
  });

  it('falls back to enqueuePendingAndReconcile for ordinary subflow runs', async () => {
    await applyStepSucceeded(
      makeParams({
        // No workflowExecution → ordinary subflow path.
        parentSessionId: 'parent-1',
      }),
    );

    expect(mockRouteRunnerTerminalToHarness).not.toHaveBeenCalled();
    expect(mockEnqueuePendingAndReconcile).toHaveBeenCalledOnce();
  });

  it('does not route to harness when db is undefined (back-compat guard)', async () => {
    await applyStepSucceeded(
      makeParams({
        workflowExecution: { runId: 'wfrun-2', taskId: 'task-B', attempt: 1 },
        omitDb: true,
      }),
    );

    expect(mockRouteRunnerTerminalToHarness).not.toHaveBeenCalled();
    expect(mockEnqueuePendingAndReconcile).toHaveBeenCalledOnce();
  });
});

describe('applyStepSucceeded — tool-result summary boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAtomicCompleteStep.mockResolvedValue(undefined);
    mockDecrementShardActiveRuns.mockResolvedValue(undefined);
    mockRemoveBarrierWatchdog.mockResolvedValue(undefined);
    mockBuildToolResultSummaryWithMeta.mockReturnValue({
      text: 'summary-text',
      meta: { kind: 'memory_read', chars: 12, continuationEmitted: true },
    });
  });

  it('passes the actual operation ID to the summary builder and stamps summary meta on the event', async () => {
    const runtimeState = { version: 1, variables: {}, updatedAtMs: 0 } as never;
    mockApplyOutputMapping.mockResolvedValue({
      updatedState: runtimeState,
      patch: { version: 1, changed: [] },
    });

    const toolStep = {
      stepId: 'read_output',
      stepType: 'memory',
      operation: 'memory.run_output.get',
      name: 'Read Run Output',
      config: {},
      tags: [],
      optional: false,
      onSuccess: { next: [{ stepId: 'agent_loop', priority: 50 }] },
      onFailure: { next: [] },
    };
    const agentStep = {
      stepId: 'agent_loop',
      stepType: 'ai',
      operation: 'ai.agent.turn',
      name: 'Agent Loop',
      config: {},
      tags: [],
      optional: false,
      onSuccess: { next: [] },
      onFailure: { next: [] },
    };
    const agentDef = {
      flowId: 'flow-1',
      schemaVersion: 1,
      metadata: { name: 'Agent', tags: [] },
      stateVariables: [],
      startStepId: 'agent_loop',
      steps: [toolStep, agentStep],
    } as never;

    const readOutput = { stat: { path: '/run/outputs/api_0/data' }, data: 'body' };
    const params: ApplyStepSucceededParams = {
      redis: {} as never,
      payloadStore: { retrieve: vi.fn(async () => readOutput) } as never,
      db: {} as never,
      result: {
        tenantId: TENANT,
        sessionId: SESSION_ID,
        stepId: 'read_output',
        stepExecutionId: STEP_EXEC_ID,
        stepType: 'memory',
        operationId: 'memory.run_output.get',
        attempt: 1,
        outputRef: 'gs://bucket/output.json',
        traceId: 'trace-1',
        nowMs: 1_700_000_000_000,
      },
      runHotState: {
        sessionId: SESSION_ID,
        status: 'RUNNING',
        runtimeState,
        target: { kind: 'custom-agent' },
      } as never,
      stepDef: toolStep as never,
      stepState: {
        stepId: 'read_output',
        startedAt: 1_700_000_000_000,
        parentStepExecutionId: 'parent-exec-1',
      } as never,
      agentDef,
      stepUpdates: { stepExecutionId: STEP_EXEC_ID, startedAt: 1_700_000_000_000 } as never,
      currentRuntimeState: runtimeState,
      scheduleStep: vi.fn().mockResolvedValue('next-exec-1'),
    };

    await applyStepSucceeded(params);

    expect(mockBuildToolResultSummaryWithMeta).toHaveBeenCalled();
    const [, , operationId] = mockBuildToolResultSummaryWithMeta.mock.calls[0]! as unknown[];
    expect(operationId).toBe('memory.run_output.get');

    // The continue-path StepSucceeded event carries the compact summary meta.
    const [, , , , events] = mockAtomicCompleteStep.mock.calls[0]! as unknown[];
    const event = events as { metadata?: Record<string, unknown> };
    expect(event.metadata?.['toolSummary']).toEqual({
      kind: 'memory_read',
      chars: 12,
      continuationEmitted: true,
    });

    // The agent turn receives the summary text.
    const scheduled = (params.scheduleStep as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      lastToolResults?: Array<{ summary?: string; operationId?: string }>;
    };
    expect(scheduled.lastToolResults?.[0]?.summary).toBe('summary-text');
    expect(scheduled.lastToolResults?.[0]?.operationId).toBe('memory.run_output.get');
  });
});

async function toolResultFor(
  operation: string,
  stepType: string,
  output: unknown,
  retrieve: () => Promise<unknown> = async () => output,
  variables: Record<string, unknown> = {},
  mapping?: { outputMapping: Record<string, string>; wroteKeys: string[]; unreadOutput?: Error },
): Promise<ToolResultSummary> {
  const runtimeState = { version: 1, variables, updatedAtMs: 0 } as never;
  mockApplyOutputMapping.mockResolvedValue({
    updatedState: runtimeState,
    patch: {
      version: 1,
      changed: (mapping?.wroteKeys ?? []).map((key) => ({ key, value: {} })),
    },
    ...(mapping?.unreadOutput ? { unreadOutput: mapping.unreadOutput } : {}),
  });
  const step = (stepId: string, type: string, op: string, next: string[]) => ({
    stepId,
    stepType: type,
    operation: op,
    name: stepId,
    config: {},
    tags: [],
    optional: false,
    onSuccess: { next: next.map((n) => ({ stepId: n, priority: 50 })) },
    onFailure: { next: [] },
  });
  const toolStep = {
    ...step('tool', stepType, operation, ['agent_loop']),
    ...(mapping ? { outputMapping: mapping.outputMapping } : {}),
  };
  const agentStep = step('agent_loop', 'ai', 'ai.agent.turn', []);
  const params: ApplyStepSucceededParams = {
    redis: {} as never,
    payloadStore: { retrieve: vi.fn(retrieve) } as never,
    db: {} as never,
    result: {
      tenantId: TENANT,
      sessionId: SESSION_ID,
      stepId: 'tool',
      stepExecutionId: STEP_EXEC_ID,
      stepType,
      operationId: operation,
      attempt: 1,
      outputRef: `gs://aflow-payloads/tenants/${TENANT}/runs/${SESSION_ID}/steps/${STEP_EXEC_ID}/attempt/1/output.json`,
      traceId: 'trace-1',
      nowMs: 1_700_000_000_000,
    },
    runHotState: {
      sessionId: SESSION_ID,
      status: 'RUNNING',
      runtimeState,
      target: { kind: 'custom-agent' },
    } as never,
    stepDef: toolStep as never,
    stepState: {
      stepId: 'tool',
      startedAt: 1_700_000_000_000,
      parentStepExecutionId: 'parent-exec-1',
    } as never,
    agentDef: {
      flowId: 'flow-1',
      schemaVersion: 1,
      metadata: { name: 'Agent', tags: [] },
      stateVariables: [],
      startStepId: 'agent_loop',
      steps: [toolStep, agentStep],
    } as never,
    stepUpdates: { stepExecutionId: STEP_EXEC_ID, startedAt: 1_700_000_000_000 } as never,
    currentRuntimeState: runtimeState,
    scheduleStep: vi.fn().mockResolvedValue('next-exec-1'),
  };
  await applyStepSucceeded(params);
  const scheduled = (params.scheduleStep as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
    lastToolResults?: ToolResultSummary[];
  };
  const result = scheduled.lastToolResults?.[0];
  if (!result) throw new Error('expected a tool result for the agent turn');
  return result;
}

function messagePartsFor(result: ToolResultSummary) {
  const [envelope] = buildToolResultEnvelopes([result], 1_700_000_000_000);
  return toolResultMessage(envelope!).parts;
}

describe('applyStepSucceeded — images in a tool output (Plan 320 D10)', () => {
  const ownRef = `gs://aflow-payloads/tenants/${TENANT}/runs/${SESSION_ID}/steps/${STEP_EXEC_ID}/attempt/1/body.json`;
  const screenshot = {
    ref: ownRef,
    contentType: 'image/png' as const,
    sizeBytes: 48_213,
    width: 1280,
    height: 720,
    description: 'The sign-in page',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockAtomicCompleteStep.mockResolvedValue(undefined);
    mockDecrementShardActiveRuns.mockResolvedValue(undefined);
    mockRemoveBarrierWatchdog.mockResolvedValue(undefined);
    mockBuildToolResultSummaryWithMeta.mockReturnValue({
      text: 'summary-text',
      meta: { kind: 'generic', chars: 12, continuationEmitted: false },
    });
  });

  it('an api.http.call output holding a perfectly shaped image reaches the model as its JSON alone', async () => {
    const output = { status: 200, body: { image: screenshot, frames: [screenshot] } };
    const result = await toolResultFor('api.http.call', 'api', { image: screenshot, ...output });
    expect(result.images).toBeUndefined();
    expect(result.imagesWithheld).toBeUndefined();
    const parts = messagePartsFor(result);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.kind).toBe('json');
  });

  it("carries the image a declaring operation's step stored, at each declared path", async () => {
    const frame = { ...screenshot, description: 'The dashboard' };
    const result = await toolResultFor(IMAGE_FIXTURE_OPERATION, 'browser', {
      url: 'https://example.com',
      image: screenshot,
      frames: [frame],
      elsewhere: { ...screenshot, description: 'Not at a declared path' },
    });
    expect(result.images).toEqual([screenshot, frame]);
    expect(result.imagesWithheld).toBeUndefined();
    expect(messagePartsFor(result).slice(1)).toEqual([
      { kind: 'image', ...screenshot },
      { kind: 'image', ...frame },
    ]);
  });

  it.each([
    [
      'another step execution',
      `gs://aflow-payloads/tenants/${TENANT}/runs/${SESSION_ID}/steps/step-exec-2/attempt/1/body.json`,
    ],
    [
      'another run',
      `gs://aflow-payloads/tenants/${TENANT}/runs/other-session/steps/${STEP_EXEC_ID}/attempt/1/body.json`,
    ],
    [
      'another tenant',
      `gs://aflow-payloads/tenants/f0000000-0000-0000-0000-0000000000ff/runs/${SESSION_ID}/steps/${STEP_EXEC_ID}/attempt/1/body.json`,
    ],
    [
      'content-addressed bytes',
      `gs://aflow-payloads/tenants/${TENANT}/content/${'a'.repeat(64)}/body.json`,
    ],
  ])('carries no image whose reference names %s', async (_label, ref) => {
    const result = await toolResultFor(IMAGE_FIXTURE_OPERATION, 'browser', {
      image: { ...screenshot, ref },
    });
    expect(result.images).toBeUndefined();
    expect(result.imagesWithheld).toEqual([
      'The image at image was not shown: its reference names a payload this step did not store.',
    ]);
    const parts = messagePartsFor(result);
    expect(parts).toHaveLength(1);
    expect(JSON.stringify(parts[0])).toContain('this step did not store');
  });

  describe('browser.page.screenshot, summarised by the real summariser', () => {
    beforeEach(async () => {
      const real = await vi.importActual<typeof import('../../helpers/outputSummary.js')>(
        '../../helpers/outputSummary.js',
      );
      mockBuildToolResultSummaryWithMeta.mockImplementation(real.buildToolResultSummaryWithMeta);
    });

    const shot = (image: typeof screenshot) => ({
      pageId: 'pg_1',
      url: 'https://example.com/login',
      image,
      receipt: { fullPage: false, retaken: false },
    });

    it('gives the next turn the image, and its text the description and size, never the reference', async () => {
      const result = await toolResultFor('browser.page.screenshot', 'browser', shot(screenshot));
      expect(result.images).toEqual([screenshot]);
      expect(result.summary).not.toContain(ownRef);
      const { ref: _ref, ...stub } = screenshot;
      expect(JSON.parse(result.summary!)).toMatchObject({ image: stub });
      const parts = messagePartsFor(result);
      expect(JSON.stringify(parts[0])).not.toContain(ownRef);
      expect(parts.slice(1)).toEqual([{ kind: 'image', ...screenshot }]);
    });

    it('shows a withheld image’s reference nowhere', async () => {
      const foreign = `gs://aflow-payloads/tenants/${TENANT}/runs/${SESSION_ID}/steps/step-exec-2/attempt/1/body.json`;
      const result = await toolResultFor(
        'browser.page.screenshot',
        'browser',
        shot({ ...screenshot, ref: foreign }),
      );
      expect(result.images).toBeUndefined();
      expect(JSON.stringify(messagePartsFor(result))).not.toContain(foreign);
    });
  });

  it('carries no image whose reference is inline', async () => {
    const inline = `inline:${Buffer.from('{"data":"iVBORw0KGgo=","mimeType":"image/png"}').toString('base64')}`;
    const result = await toolResultFor(IMAGE_FIXTURE_OPERATION, 'browser', {
      image: screenshot,
      frames: [{ ...screenshot, ref: inline }],
    });
    expect(result.images).toEqual([screenshot]);
    expect(result.imagesWithheld).toEqual([
      'The image at frames[0] was not shown: it is carried inline, not stored by this step.',
    ]);
  });
});

describe('applyStepSucceeded — observations in a tool result (Plan 320 D9)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockAtomicCompleteStep.mockResolvedValue(undefined);
    mockDecrementShardActiveRuns.mockResolvedValue(undefined);
    mockRemoveBarrierWatchdog.mockResolvedValue(undefined);
    const real = await vi.importActual<typeof import('../../helpers/outputSummary.js')>(
      '../../helpers/outputSummary.js',
    );
    mockBuildToolResultSummaryWithMeta.mockImplementation(real.buildToolResultSummaryWithMeta);
  });

  const acted = {
    outcome: 'performed',
    pageId: 'pg_1',
    url: 'https://example.com/pulls',
    title: 'Pull requests',
    outline: '- main [ref=e1]:\n  - button "Merge" [ref=e2]',
    outlineCensus: { link: 40 },
    receipt: { action: 'click', ref: 'e2', outlineChanged: true },
  };

  it('stamps a declaring operation’s envelope with its facets and receipt', async () => {
    const result = await toolResultFor('browser.page.act', 'browser', acted);
    const [envelope] = buildToolResultEnvelopes([result], 1_700_000_000_000);
    expect(envelope!.observation).toEqual({
      group: 'browser.page',
      facets: [
        {
          facet: 'outline',
          key: 'pg_1',
          part: [],
          fields: ['outline', 'outlineCensus'],
          expires: 'on_any_later_look',
          currentStateOperation: 'browser.page.snapshot',
        },
      ],
      receipts: [
        {
          without: ['outline', 'outlineCensus'],
          text: JSON.stringify({
            outcome: 'performed',
            pageId: 'pg_1',
            url: 'https://example.com/pulls',
            title: 'Pull requests',
            receipt: { action: 'click', ref: 'e2', outlineChanged: true },
          }),
        },
      ],
      moved: [],
      ended: [],
    });
    expect(envelope!.summary).toContain('[ref=e2]');
  });

  it('stamps an action that changed the address as moving its page', async () => {
    const result = await toolResultFor('browser.page.act', 'browser', {
      ...acted,
      receipt: { ...acted.receipt, urlChanged: true },
    });
    expect(result.observation?.moved).toEqual(['pg_1']);
  });

  it('stamps an ending operation with the key it ends', async () => {
    const result = await toolResultFor('browser.page.close', 'browser', {
      pageId: 'pg_1',
      state: 'closed',
    });
    expect(result.observation).toEqual({
      group: 'browser.page',
      facets: [],
      receipts: [],
      moved: [],
      ended: ['pg_1'],
    });
  });

  it('stamps a hand-off that returned a new page as ending the one it was given', async () => {
    const result = await toolResultFor('browser.page.handoff', 'browser', {
      outcome: 'completed',
      pageId: 'pg_2',
      previousPageId: 'pg_1',
      url: 'https://example.com/pulls',
      title: 'Pull requests',
      outline: '- main [ref=e1]:',
      receipt: { reason: 'sign_in', waitedSeconds: 30, restarted: true },
    });
    expect(result.observation?.facets.map((f) => f.key)).toEqual(['pg_2']);
    expect(result.observation?.ended).toEqual(['pg_1']);
  });

  it('leaves the envelope of an operation that declares nothing as it was', async () => {
    const result = await toolResultFor('api.http.call', 'api', acted);
    const [envelope] = buildToolResultEnvelopes([result], 1_700_000_000_000);
    expect(result.observation).toBeUndefined();
    expect(Object.keys(envelope!)).not.toContain('observation');
    expect(JSON.stringify(envelope)).not.toContain('"observation"');
  });

  it('does not stamp a declaring operation whose output has no key', async () => {
    const { pageId: _pageId, ...keyless } = acted;
    const result = await toolResultFor('browser.page.act', 'browser', keyless);
    expect(result.observation).toBeUndefined();
  });
});

describe('applyStepSucceeded — a tool output the payload store cannot return', () => {
  const listed = {
    items: [{ entryType: 'document', path: '/portfolio/theses/cycles/2026-12-08/a.json' }],
    nextCursor: '/portfolio/theses/cycles/2026-12-08/a.json',
  };
  const unreachable = () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:6379'));

  const resetHelpers = () => {
    mockReadInlineVar.mockImplementation(readFallback);
    mockWriteInlineVar.mockImplementation(() => undefined);
    mockIsHistoryEnabled.mockImplementation(() => false);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetHelpers();
    mockAtomicCompleteStep.mockResolvedValue(undefined);
    mockBuildToolResultSummaryWithMeta.mockReturnValue({
      text: 'summary-text',
      meta: { kind: 'generic', chars: 12, continuationEmitted: false },
    });
  });

  afterEach(resetHelpers);

  const committedVariables = (): Record<string, unknown> => {
    const runUpdates = mockAtomicCompleteStep.mock.calls[0]![3] as {
      runtimeState: { variables: Record<string, unknown> };
    };
    return runUpdates.runtimeState.variables;
  };

  it('fails the agent’s call instead of reporting a success with no content', async () => {
    const result = await toolResultFor('memory.store.query', 'memory', listed, unreachable);
    expect(result.status).toBe('FAILED');
    expect(result.error).toMatchObject({ error: 'unavailable', retry: true });
    expect(result.error?.message).toMatch(/not an empty result/);
    expect(result.error?.message).toMatch(/only reads/);
    expect(result.summary).toBeUndefined();
    expect(result.hasOutputRef).toBeUndefined();
    expect(mockBuildToolResultSummaryWithMeta).not.toHaveBeenCalled();
    const [envelope] = buildToolResultEnvelopes([result], 1_700_000_000_000);
    expect(envelope?.nextExpectedFromAgent?.[0]?.action).toBe('retry');
  });

  it.each([
    ['store.listing.install', 'store'],
    // Declared idempotent, yet the agent's repeat is a new step that sends again.
    ['channel.message.send', 'channel'],
  ])(
    'tells the agent a %s may have taken effect, and not to repeat it blindly',
    async (op, type) => {
      const result = await toolResultFor(op, type, { ok: true }, unreachable);
      expect(result.status).toBe('FAILED');
      expect(result.error).toMatchObject({ error: 'unavailable', retry: false });
      expect(result.error?.message).toMatch(/not an empty result/);
      expect(result.error?.message).toMatch(/may have already happened/);
      expect(result.error?.message).toMatch(/Check whether the effect is in place first/);
      expect(result.error?.message).not.toMatch(/Retry the same call/);
      const [envelope] = buildToolResultEnvelopes([result], 1_700_000_000_000);
      expect(envelope?.nextExpectedFromAgent?.[0]?.action).not.toBe('retry');
    },
  );

  it('counts the failure toward the tool failure caps', async () => {
    const actual = await vi.importActual<typeof import('../../helpers/runtimeState.js')>(
      '../../helpers/runtimeState.js',
    );
    mockReadInlineVar.mockImplementation(actual.readInlineVar as typeof readFallback);
    mockWriteInlineVar.mockImplementation(actual.writeInlineVar as (...args: unknown[]) => void);
    const message = unreadOutputToolError('memory.store.query').message;
    const keys = toolFailureVarKeys('agent_loop');
    const prior = MAX_CONSECUTIVE_TOOL_FAILURES - 1;
    const variables: Record<string, unknown> = {};
    const meta = { nowMs: 0, stepExecutionId: 'earlier', stepId: 'tool' };
    actual.writeInlineVar(variables, keys.consecutive, { tool: prior }, meta);
    actual.writeInlineVar(variables, keys.messages, { tool: message }, meta);
    actual.writeInlineVar(variables, keys.live, { tool: prior }, meta);

    await toolResultFor('memory.store.query', 'memory', listed, unreachable, variables);

    const state = { version: 1, variables: committedVariables(), updatedAtMs: 0 };
    expect(toolsOverFailureCap(state as never, 'agent_loop', ['tool'])).toEqual([
      { toolId: 'tool', consecutive: MAX_CONSECUTIVE_TOOL_FAILURES, live: prior + 1 },
    ]);
  });

  it('keeps the output out of the _tool_outputs index and the history entry', async () => {
    const conversation = { messages: [] as Array<{ toolResult?: Record<string, unknown> }> };
    mockIsHistoryEnabled.mockImplementation(() => true);
    mockLoadOrCreateConversation.mockResolvedValue(conversation);
    mockStoreConversation.mockImplementation(async (_store: unknown, _rec: unknown, state) => ({
      updatedState: state,
      patchEntries: [],
    }));

    const result = await toolResultFor('memory.store.query', 'memory', listed, unreachable);

    expect(committedVariables()['_tool_outputs']).toBeUndefined();
    const entry = conversation.messages.at(-1)?.toolResult;
    expect(entry).toMatchObject({
      status: 'FAILED',
      summary: { text: result.error?.message },
    });
    expect(entry).not.toHaveProperty('outputRef');
  });

  it('indexes and records a readable output, as before', async () => {
    const conversation = { messages: [] as Array<{ toolResult?: Record<string, unknown> }> };
    mockIsHistoryEnabled.mockImplementation(() => true);
    mockLoadOrCreateConversation.mockResolvedValue(conversation);
    mockStoreConversation.mockImplementation(async (_store: unknown, _rec: unknown, state) => ({
      updatedState: state,
      patchEntries: [],
    }));

    await toolResultFor('memory.store.query', 'memory', listed);

    expect(committedVariables()['_tool_outputs']).toBeDefined();
    const entry = conversation.messages.at(-1)?.toolResult;
    expect(entry).toMatchObject({ status: 'SUCCEEDED', summary: { text: 'summary-text' } });
    expect(entry?.['outputRef']).toEqual(expect.stringContaining('output.json'));
  });

  it('answers from a second read when the first one fails', async () => {
    let reads = 0;
    const result = await toolResultFor('memory.store.query', 'memory', listed, async () => {
      reads++;
      if (reads === 1) throw new Error('connect ECONNREFUSED 127.0.0.1:6379');
      return listed;
    });
    expect(reads).toBe(2);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.summary).toBe('summary-text');
  });

  it('reports a listing it can read as a success, as before', async () => {
    const result = await toolResultFor('memory.store.query', 'memory', listed);
    expect(result.status).toBe('SUCCEEDED');
    expect(result.error).toBeUndefined();
    expect(result.summary).toBe('summary-text');
    expect(result.hasOutputRef).toBe(true);
  });

  const committedEvent = (): { eventType: string; metadata: Record<string, unknown> } =>
    mockAtomicCompleteStep.mock.calls[0]![4] as {
      eventType: string;
      metadata: Record<string, unknown>;
    };

  it('marks the step’s own event so the run view does not show a clean success', async () => {
    await toolResultFor('memory.store.query', 'memory', listed, unreachable);

    const event = committedEvent();
    expect(event.eventType).toBe('StepSucceeded');
    expect(event.metadata).toMatchObject(unreadOutputStepMetadata('memory.store.query'));
    expect(event.metadata['errorMessage']).toMatch(/could not be read back/);
  });

  it('leaves the event of a step with a readable output unmarked', async () => {
    await toolResultFor('memory.store.query', 'memory', listed);

    const { metadata } = committedEvent();
    expect(metadata).not.toHaveProperty('outputUnread');
    expect(metadata).not.toHaveProperty('errorMessage');
  });

  it('gives the agent the unavailable error when the mapping could not read the output', async () => {
    const retrieve = vi.fn(async () => listed);
    const unreadOutput = new Error('outputMapping could not read the step output', {
      cause: new Error('connect ECONNREFUSED 127.0.0.1:6379'),
    });

    const result = await toolResultFor(
      'memory.store.query',
      'memory',
      listed,
      retrieve,
      {},
      {
        outputMapping: { items: 'state.items' },
        wroteKeys: [],
        unreadOutput,
      },
    );

    expect(result.status).toBe('FAILED');
    expect(result.error).toMatchObject({ error: 'unavailable', retry: true });
    expect(result.outputStoredIn).toBeUndefined();
    // The one read is the routing read ahead of the mapping. None follows it.
    expect(retrieve).toHaveBeenCalledTimes(1);
    const event = committedEvent();
    expect(event.eventType).toBe('StepSucceeded');
    expect(event.metadata).toMatchObject(unreadOutputStepMetadata('memory.store.query'));
  });
});

describe('applyStepSucceeded — an unread mapped output no agent receives', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAtomicCompleteStep.mockResolvedValue(undefined);
  });

  it('throws the mapping error, so the run fails under its code', async () => {
    const params = makeParams();
    const unreadOutput = new Error('outputMapping could not read the step output');
    mockApplyOutputMapping.mockResolvedValue({
      updatedState: params.currentRuntimeState,
      patch: { version: 1, changed: [] },
      unreadOutput,
    });

    await expect(applyStepSucceeded(params)).rejects.toBe(unreadOutput);
    expect(mockAtomicCompleteStep).not.toHaveBeenCalled();
    expect(params.scheduleStep).not.toHaveBeenCalled();
  });
});

describe('readStepOutput — the wait between reads', () => {
  const ref = 'gs://aflow-payloads/output.json';
  const fault = () => new Error('connect ECONNREFUSED 127.0.0.1:6379');

  it('waits before the second read, not before the first', async () => {
    const order: string[] = [];
    let reads = 0;
    const store = {
      retrieve: vi.fn(async () => {
        order.push(`read ${String(++reads)}`);
        if (reads === 1) throw fault();
        return { ok: true };
      }),
    };
    const wait = vi.fn(async (ms: number) => {
      order.push(`wait ${String(ms)}`);
    });

    const read = await readStepOutput(store as never, ref, wait);

    expect(read.output).toEqual({ ok: true });
    expect(read.readError).toBeUndefined();
    expect(order).toEqual(['read 1', `wait ${String(OUTPUT_READ_RETRY_BASE_MS)}`, 'read 2']);
  });

  it('does not wait when the first read succeeds', async () => {
    const wait = vi.fn(async () => undefined);
    const store = { retrieve: vi.fn(async () => ({ ok: true })) };

    await readStepOutput(store as never, ref, wait);

    expect(wait).not.toHaveBeenCalled();
    expect(store.retrieve).toHaveBeenCalledTimes(1);
  });

  it('reports the error after two reads and one wait', async () => {
    const wait = vi.fn(async () => undefined);
    const store = { retrieve: vi.fn(() => Promise.reject(fault())) };

    const read = await readStepOutput(store as never, ref, wait);

    expect(read.readError).toBeInstanceOf(Error);
    expect(store.retrieve).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('reads nothing and waits for nothing without an output ref', async () => {
    const wait = vi.fn(async () => undefined);
    const store = { retrieve: vi.fn() };

    const read = await readStepOutput(store as never, undefined, wait);

    expect(read).toEqual({ output: undefined, presentation: undefined, readError: undefined });
    expect(store.retrieve).not.toHaveBeenCalled();
    expect(wait).not.toHaveBeenCalled();
  });

  it('doubles the wait per failure up to a ceiling', () => {
    expect(outputReadRetryDelayMs(1)).toBe(OUTPUT_READ_RETRY_BASE_MS);
    expect(outputReadRetryDelayMs(2)).toBe(2 * OUTPUT_READ_RETRY_BASE_MS);
    expect(outputReadRetryDelayMs(50)).toBe(OUTPUT_READ_RETRY_MAX_MS);
  });

  it('waits for real by default', async () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const store = {
        retrieve: vi.fn(async () => {
          if (++reads === 1) throw fault();
          return { ok: true };
        }),
      };
      const pending = readStepOutput(store as never, ref);
      await vi.advanceTimersByTimeAsync(OUTPUT_READ_RETRY_BASE_MS - 1);
      expect(store.retrieve).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toMatchObject({ output: { ok: true } });
      expect(store.retrieve).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('applyStepSucceeded — the variables a tool result reports as written', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAtomicCompleteStep.mockResolvedValue(undefined);
    mockDecrementShardActiveRuns.mockResolvedValue(undefined);
    mockRemoveBarrierWatchdog.mockResolvedValue(undefined);
    mockBuildToolResultSummaryWithMeta.mockReturnValue({
      text: 'summary-text',
      meta: { kind: 'generic', chars: 12, continuationEmitted: false },
    });
  });

  it('lists only the mapping entries whose path the output held', async () => {
    const result = await toolResultFor(
      'api.http.call',
      'api',
      { status: 200 },
      undefined,
      {},
      {
        outputMapping: { status: 'state.httpStatus', 'body.items': 'state.items' },
        wroteKeys: ['httpStatus'],
      },
    );
    expect(result.outputStoredIn).toEqual(['httpStatus']);
    const [envelope] = buildToolResultEnvelopes([result], 1_700_000_000_000);
    expect(envelope!.wroteVariables?.map((v) => v.variableKey)).toEqual(['httpStatus']);
  });

  it('lists no variable when no mapping entry wrote', async () => {
    const result = await toolResultFor(
      'api.http.call',
      'api',
      { status: 200 },
      undefined,
      {},
      { outputMapping: { 'body.items': 'state.items' }, wroteKeys: [] },
    );
    expect(result.outputStoredIn).toBeUndefined();
    const [envelope] = buildToolResultEnvelopes([result], 1_700_000_000_000);
    expect(envelope!.wroteVariables).toBeUndefined();
  });
});
