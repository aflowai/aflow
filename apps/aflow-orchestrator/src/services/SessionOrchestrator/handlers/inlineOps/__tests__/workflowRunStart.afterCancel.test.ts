import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InlineHandlerArgs } from '../types.js';

const mockListActiveRunsForWorkflow = vi.fn();
const mockRecordRunStart = vi.fn();
const mockGetRunStatistics = vi.fn();
const mockHandoffStartupPreflightPause = vi.fn();
const mockCheckWorkflowCredentialsPreflight = vi.fn();
const mockCheckWorkflowCapabilityPreflight = vi.fn();
const mockCheckWorkflowOperationGrantPreflight = vi.fn();
const mockStartRun = vi.fn();
const mockCompleteRun = vi.fn();
const mockAddWaiter = vi.fn();
const mockWaitForInput = vi.fn();
const mockStoreResumeContract = vi.fn();
const mockPauseRun = vi.fn();
const mockListRecentRuns = vi.fn();
const mockResolveSkillForWorkflow = vi.fn();
const mockGetSessionState = vi.fn();

const { SkillConcurrencyPolicySchema } = await vi.hoisted(() => import('@aflow/schemas'));

vi.mock('@aflow/cybernetic-runtime', () => ({
  resolveSessionDryRun: vi.fn().mockResolvedValue({ kind: 'live' }),
  listActiveRunsForWorkflow: (...args: unknown[]) => mockListActiveRunsForWorkflow(...args),
  listActiveRunsForWorkflowWithLiveness: (...args: unknown[]) =>
    mockListActiveRunsForWorkflow(...args),
  deriveRunLivenessFromCounts: () => 'executing',
  recordRunStart: (...args: unknown[]) => mockRecordRunStart(...args),
  listRecentRuns: (...args: unknown[]) => mockListRecentRuns(...args),
  getRunStatistics: (...args: unknown[]) => mockGetRunStatistics(...args),
  addWaiter: (...args: unknown[]) => mockAddWaiter(...args),
  selectFirstTaskForParentInputs: vi.fn(),
  validateParentTaskInputs: vi.fn(),
  renderParentInputsValidationFailure: vi.fn(),
  resolveSkillForWorkflow: (...args: unknown[]) => mockResolveSkillForWorkflow(...args),
  listCampaigns: vi.fn().mockResolvedValue([]),
  ensureActiveCampaign: vi.fn(),
  selectCampaignForRunStart: vi.fn(),
  buildCampaignRequiredErrorDetails: vi.fn(),
  materializeAndValidateSkillConfig: (input: { tasks: unknown[] }) => ({
    materializedTasks: input.tasks,
    validity: {
      status: 'valid',
      diagnostics: [],
      advisories: [],
      validatedAt: '2026-01-01T00:00:00.000Z',
    },
  }),
  renderSkillDiagnostics: () => '',
  hashWorkflowConfig: () => 'mock-artifact-hash',
  emitRunUpdated: vi.fn().mockResolvedValue(undefined),
  storeWorkflowResumeContract: (...args: unknown[]) => mockStoreResumeContract(...args),
  pauseRun: (...args: unknown[]) => mockPauseRun(...args),
  addAttentionItemInTransaction: vi.fn().mockResolvedValue(undefined),
  WorkflowArchivedError: class extends Error {},
  resolveEffectiveConcurrencyPolicy: (policy: unknown) =>
    SkillConcurrencyPolicySchema.parse(policy ?? {}),
}));

vi.mock('@aflow/database', async () => {
  const actual = await vi.importActual<typeof import('@aflow/database')>('@aflow/database');
  return {
    ...actual,
    // A live caller: no session of it is linked to a dry run, and no run row is one.
    readDryRunSession: vi.fn().mockResolvedValue(null),
    readWorkflowRunDryRun: vi.fn().mockResolvedValue(false),
    getDatabase: vi.fn(() => ({})),
    withTenantSchema: vi.fn(async (_db: unknown, _ctx: unknown, cb: (tx: unknown) => unknown) =>
      cb({}),
    ),
    createMemoryDocRepository: vi.fn(() => ({
      getByPath: vi.fn().mockResolvedValue(null),
      put: vi.fn(),
    })),
    createMemoryDirRepository: vi.fn(() => ({
      mkdir: vi.fn(),
    })),
    ensureWorkflowRevisionSnapshot: vi.fn(),
    resolveWorkflowForStart: vi.fn().mockResolvedValue({
      slug: 'daily-trading-cycle',
      revision: 1,
      status: 'approved',
      tasks: [{ taskId: 'task-a', name: 'A', goal: 'g' }],
    }),
  };
});

vi.mock('../../../helpers/workflowCredentialsPreflight.js', () => ({
  checkWorkflowCredentialsPreflight: (...args: unknown[]) =>
    mockCheckWorkflowCredentialsPreflight(...args),
  checkWorkflowCapabilityPreflight: (...args: unknown[]) =>
    mockCheckWorkflowCapabilityPreflight(...args),
  checkWorkflowOperationGrantPreflight: (...args: unknown[]) =>
    mockCheckWorkflowOperationGrantPreflight(...args),
  toBlockedBindingsForResumeContract: vi.fn((x: unknown) => x),
}));

vi.mock('../../../helpers/workflowRunStartupPause.js', async () => ({
  ...(await vi.importActual<object>('../../../helpers/workflowRunStartupPause.js')),
  handoffStartupPreflightPause: (...args: unknown[]) => mockHandoffStartupPreflightPause(...args),
  buildNeedsCredentialsStartupContract: vi.fn(() => ({ pauseCause: 'needs_credentials' })),
  buildNeedsCapabilityStartupContract: vi.fn(() => ({ pauseCause: 'needs_capability' })),
}));

const mockNotifyWaiters = vi.fn();
vi.mock('../../../../cybernetic/harness/waiters.js', () => ({
  notifyWaiters: (...args: unknown[]) => mockNotifyWaiters(...args),
}));

vi.mock('../../../../cybernetic/WorkflowRunHarness.js', () => ({
  startRun: (...args: unknown[]) => mockStartRun(...args),
  completeRun: (...args: unknown[]) => mockCompleteRun(...args),
}));

const mockAddStepResult = vi.fn();
const mockGetRunAccessGrant = vi.fn();
vi.mock('../../../../StepService/StepService.js', () => ({
  waitForInput: (...args: unknown[]) => mockWaitForInput(...args),
}));

vi.mock('@aflow/redis', () => ({
  getSessionDryRunLink: vi.fn().mockResolvedValue(null),
  addStepResult: (...args: unknown[]) => mockAddStepResult(...args),
  getRunAccessGrant: (...args: unknown[]) => mockGetRunAccessGrant(...args),
  getSessionState: (...args: unknown[]) => mockGetSessionState(...args),
  addControlMessage: vi.fn(),
  updateSessionState: vi.fn(),
  appendSessionEvent: vi.fn(),
  markSessionDirty: vi.fn(),
}));

// Hoisted: the factory reads the class eagerly, so a plain top-level
// declaration would still be in its temporal dead zone.
const { FakeGrantRenewalRefused } = vi.hoisted(() => ({
  FakeGrantRenewalRefused: class extends Error {},
}));
const PRINCIPAL = {
  spaceId: '41be431d-6011-495b-a4f2-6de539a6a0df',
  spaceRole: 'admin',
  userId: 'c0000000-0000-0000-0000-000000000001',
  tenantRole: 'member',
};
const mockRenewRunAccessGrant = vi.fn();
const mockResolveGrantRenewalSource = vi.fn();
vi.mock('../../../../gates/grantRenewal.js', () => ({
  GrantRenewalRefused: FakeGrantRenewalRefused,
  grantPrincipalSource: () => PRINCIPAL,
  renewRunAccessGrant: (...args: unknown[]) => mockRenewRunAccessGrant(...args),
  resolveGrantRenewalSource: (...args: unknown[]) => mockResolveGrantRenewalSource(...args),
}));

vi.mock('../../../../lib/orchestratorLogger.js', () => ({
  getOrchestratorLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  }),
}));

import { WorkflowRunStartInputSchema } from '@aflow/schemas';
import { handleWorkflowCrudInline } from '../workflowCrud.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const SPACE = '41be431d-6011-495b-a4f2-6de539a6a0df';

const SESSION_ID = '99999999-2222-3333-4444-555555555555';
const SLUG = 'daily-trading-cycle';
const CANCELLED_RUN_ID = 'ccf18cdf-1111-1111-1111-111111111111';

function makeStartArgs(): InlineHandlerArgs {
  const input = { slug: SLUG, wait: 'none' };
  const inputRef = `inline:${Buffer.from(JSON.stringify(input)).toString('base64')}`;
  return {
    redis: {} as never,
    payloadStore: {
      retrieve: vi.fn().mockResolvedValue(input),
      store: vi.fn(),
      shouldStore: () => false,
    } as never,
    context: {
      tenantId: TENANT,
      runId: SESSION_ID,
      traceId: 'trace-1',
      spaceId: SPACE,
      actorContext: {},
      agentDefinition: { steps: [] },
    } as never,
    stepDef: {
      stepId: 'wf_op',
      stepType: 'workflow',
      operation: 'workflow.run.start',
      tags: [],
    } as never,
    stepExecutionId: 'step-exec-1' as never,
    parentStepExecutionId: null as never,
    attempt: 1,
    idempotencyKey: 'idem-1' as never,
    resolvedInputRef: inputRef,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockListActiveRunsForWorkflow.mockResolvedValue([]);
  mockGetRunStatistics.mockResolvedValue({ totalRuns: 0 });
  mockCheckWorkflowCredentialsPreflight.mockResolvedValue({ ok: true, missingBindings: [] });
  mockCheckWorkflowCapabilityPreflight.mockResolvedValue({ ok: true, missingCapabilities: [] });
  mockCheckWorkflowOperationGrantPreflight.mockReturnValue({ ok: true, ungrantedOperations: [] });
  mockHandoffStartupPreflightPause.mockResolvedValue(undefined);
  mockGetRunAccessGrant.mockResolvedValue(null);
  mockRenewRunAccessGrant.mockResolvedValue(null);
  // Default: a run with no actor context — no authority to establish, so the
  // gate is ungated by design rather than fail-closed.
  mockResolveGrantRenewalSource.mockReturnValue(null);
  mockAddWaiter.mockResolvedValue('waiter-1');
  mockWaitForInput.mockResolvedValue(undefined);
  mockStartRun.mockResolvedValue({ activeTasks: [] });
  mockStoreResumeContract.mockResolvedValue('gs://bucket/startup-contract');
  mockPauseRun.mockResolvedValue(1);
  mockNotifyWaiters.mockResolvedValue(undefined);
  // The skill's most recent run ended cancelled by the operator.
  mockListRecentRuns.mockResolvedValue([
    {
      runId: CANCELLED_RUN_ID,
      status: 'cancelled',
      cancelledBy: 'operator',
      cancelReason: 'stopped for the day',
    },
  ]);
  // A skill with a subjective goal and no campaign contract, so the start
  // needs no campaign-selection mocks.
  mockResolveSkillForWorkflow.mockResolvedValue({
    manifest: { goal: { type: 'subjective', rubric: ['Reads clearly.'] } },
  });
  mockGetSessionState.mockResolvedValue(sessionState('user'));
});

function sessionState(trigger: 'schedule' | 'user'): Record<string, unknown> {
  return {
    sessionId: SESSION_ID,
    tenantId: TENANT,
    status: 'RUNNING',
    createdAt: 1,
    lastUpdatedAt: 1,
    trigger,
  };
}

function decodeInline(ref: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8')) as Record<
    string,
    unknown
  >;
}

/** Asserts the call started a fresh run and returns that run's id. */
function expectFreshRunStarted(): string {
  expect(mockAddStepResult).toHaveBeenCalledOnce();
  const result = mockAddStepResult.mock.calls[0]![1] as { status: string; outputRef: string };
  expect(result.status).toBe('SUCCEEDED');
  const output = decodeInline(result.outputRef);
  expect(output['status']).toBe('started');
  expect(mockRecordRunStart).toHaveBeenCalledOnce();
  const recorded = mockRecordRunStart.mock.calls[0]![2] as { runId: string };
  expect(output['runId']).toBe(recorded.runId);
  expect(recorded.runId).not.toBe(CANCELLED_RUN_ID);
  expect(mockStartRun).toHaveBeenCalledOnce();
  // The start decides on its own run and never reads how earlier runs ended.
  expect(mockListRecentRuns).not.toHaveBeenCalled();
  return recorded.runId;
}

describe('workflow.run.start — a cancelled run does not hold back the next start', () => {
  it('starts the next scheduled firing after an operator cancel without asking', async () => {
    mockGetSessionState.mockResolvedValue(sessionState('schedule'));

    await handleWorkflowCrudInline(makeStartArgs());

    expectFreshRunStarted();
    expect(mockWaitForInput).not.toHaveBeenCalled();
  });

  it('starts a manual run after an operator cancel without asking', async () => {
    mockGetSessionState.mockResolvedValue(sessionState('user'));

    await handleWorkflowCrudInline(makeStartArgs());

    expectFreshRunStarted();
    expect(mockWaitForInput).not.toHaveBeenCalled();
  });

  it('leaves the cancelled run cancelled when the next run starts', async () => {
    mockGetSessionState.mockResolvedValue(sessionState('schedule'));

    await handleWorkflowCrudInline(makeStartArgs());

    expectFreshRunStarted();
    const runWrites = [
      ...mockStartRun.mock.calls,
      ...mockCompleteRun.mock.calls,
      ...mockPauseRun.mock.calls,
      ...mockAddWaiter.mock.calls,
    ];
    for (const call of runWrites) {
      expect(JSON.stringify(call)).not.toContain(CANCELLED_RUN_ID);
    }
  });

  it('offers no input to acknowledge a prior cancel', () => {
    const parsed = WorkflowRunStartInputSchema.safeParse({
      slug: SLUG,
      acknowledgeOperatorCancel: true,
    });
    expect(parsed.success).toBe(false);
  });
});
