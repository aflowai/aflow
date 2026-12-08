/**
 * Contract (Plan 328 D2): a bridged harness run that fails retryably retries
 * with its bridge. The failed attempt's end revokes its token. The retry timer
 * carries the step's tags, and the retry is judged again against the same
 * `capabilities` input and the run's grant. It is then dispatched with a
 * fresh token, or failed with the gate's own reason. It never reaches the host
 * without the bridge its input names.
 *
 * A bridged run whose start is delayed keeps its bridge the same way. The
 * delayed_start timer carries the step's tags, and the bridge opens when the
 * delay ends and the step is dispatched, not before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  HarnessBridgeJob,
  RunAccessGrant,
  StepJobMessage,
  StepResultMessage,
  TimerItem,
} from '@aflow/schemas';
import { DISCOVERY_SCOPE_VAR } from '../../helpers/agentTurn.js';
import { capabilities, inputs } from '../../../harnessBridge/__tests__/fixtures.js';

const TENANT = '11111111-1111-4111-9111-111111111111';
const SESSION = '33333333-3333-4333-9333-333333333333';
const STEP_EXEC = '44444444-4444-4444-9444-444444444444';
const SPACE = '55555555-5555-4555-9555-555555555555';

const fake = vi.hoisted(() => ({
  timers: [] as unknown[],
  claimed: [] as unknown[],
  bound: [] as Array<{ stepExecutionId: string; binding: unknown }>,
  jobs: [] as unknown[],
  surfaceInputs: null as unknown,
  grant: null as unknown,
  runState: null as unknown,
}));

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

const HARNESS_INPUT = inline({
  bindingId: 'hb',
  task: 'Read the account.',
  capabilities: capabilities(),
});

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  return {
    ...actual,
    isSessionCorrupt: vi.fn(() => Promise.resolve(false)),
    getStepState: vi.fn(() =>
      Promise.resolve({
        stepExecutionId: STEP_EXEC,
        status: 'STARTED',
        attempt: 1,
        inputRef: HARNESS_INPUT,
      }),
    ),
    getSessionStateSafe: vi.fn(() => Promise.resolve({ ok: true, state: fake.runState })),
    getSessionState: vi.fn(() => Promise.resolve(fake.runState)),
    getSessionDryRunLink: vi.fn(() => Promise.resolve(null)),
    getRunAccessGrant: vi.fn(() => Promise.resolve(fake.grant)),
    bindHarnessBridge: vi.fn(
      (_redis: unknown, _tenant: string, stepExecutionId: string, binding: unknown) => {
        fake.bound.push({ stepExecutionId, binding });
        return Promise.resolve();
      },
    ),
    scheduleShardTimer: vi.fn((_redis: unknown, timer: unknown) => {
      fake.timers.push(timer);
      return Promise.resolve();
    }),
    claimDueShardTimers: vi.fn(() =>
      Promise.resolve({
        timers: fake.claimed.splice(0),
        poisoned: [],
        malformedPoisoned: [],
        oldestDueAgeMs: 0,
      }),
    ),
    ackShardTimer: vi.fn(() => Promise.resolve()),
    ackShardTimerById: vi.fn(() => Promise.resolve(true)),
    rescheduleClaimedTimer: vi.fn(() => Promise.resolve()),
    peekDueStepStallCandidates: vi.fn(() => Promise.resolve([])),
    updateStepState: vi.fn(() => Promise.resolve()),
    updateSessionState: vi.fn(() => Promise.resolve()),
    appendSessionEvent: vi.fn(() => Promise.resolve()),
    markSessionDirty: vi.fn(() => Promise.resolve()),
    markRunInactive: vi.fn(() => Promise.resolve()),
    atomicScheduleStep: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('../../helpers/recoveryEmitter.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildStepScheduledRecoveryEvent: vi.fn(() => Promise.resolve(undefined)),
}));

// The machine's half of the folder binding answers on the machine; the
// appliance's half admits the step here.
vi.mock('../../../gates/hostBindingGate.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkHostBinding: vi.fn(() => Promise.resolve({ allowed: true })),
}));

vi.mock('../executorWait.js', () => ({
  dispatchOrWaitOnExecutor: vi.fn((_redis: unknown, job: unknown) => {
    fake.jobs.push(job);
    return Promise.resolve({ kind: 'enqueued' });
  }),
  failedDispatchResult: vi.fn(),
  lookAgainForExecutor: vi.fn(),
  rearmExecutorWait: vi.fn(),
}));

// The session is no dry run, as its durable link says.
vi.mock('@aflow/database', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readDryRunSession: vi.fn(() => Promise.resolve(null)),
  readWorkflowRunDryRun: vi.fn(() => Promise.resolve(false)),
  getDatabase: vi.fn(() => ({})),
  createTenantContext: vi.fn(() => ({})),
  withTenantSchema: vi.fn((_db: unknown, _ctx: unknown, work: (tx: unknown) => unknown) =>
    Promise.resolve(work({})),
  ),
}));

vi.mock('../../../harnessBridge/loadInputs.js', () => ({
  loadBridgeSurfaceInputs: vi.fn(() => Promise.resolve(fake.surfaceInputs)),
}));

vi.mock('../../../harnessBridge/calls.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../harnessBridge/calls.js')>();
  return { ...actual, endHarnessStepBridge: vi.fn(() => Promise.resolve()) };
});

vi.mock('../../helpers/fetchAgentDef.js', () => ({
  fetchAgentDef: vi.fn(() =>
    Promise.resolve({ flowId: 'flow', version: '1', steps: [harnessStepDef()] }),
  ),
}));

vi.mock('../../handlers/agentDecisionRecovery.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../handlers/agentDecisionRecovery.js')>();
  return { ...actual, recoverFailedAgentDecision: vi.fn(() => Promise.resolve(false)) };
});

vi.mock('../../../StepService/index.js', () => ({
  failStep: vi.fn(() => Promise.resolve()),
  waitForInput: vi.fn(() => Promise.resolve()),
}));

import { endHarnessStepBridge } from '../../../harnessBridge/calls.js';
import type { SessionOrchestratorBindings } from '../../lifecycle/context.js';
import { createApplyResult } from '../applyResult.js';
import { createScheduleStep } from '../scheduleStep.js';
import { createProcessDueTimers } from '../timers.js';

function harnessStepDef() {
  return {
    stepId: 'virtual_host_harness_run',
    stepType: 'host',
    operation: 'host.harness.run',
    name: 'run',
    config: {},
    tags: ['dynamic', 'parent:agent'],
    optional: false,
    onSuccess: { next: [] },
    onFailure: { next: [] },
  };
}

function runGrant(): RunAccessGrant {
  return {
    spaceId: SPACE,
    accessLevel: 'write',
    grantedToUserId: '00000000-0000-0000-0000-000000000002',
    tenantRole: 'member',
    spaceRole: 'editor',
    grantedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    capabilities: {
      allowedCapabilities: [
        { capabilityGroupId: 'host.harness', accessMode: 'write' },
        { capabilityGroupId: 'api.http', accessMode: 'write' },
      ],
      deniedCapabilities: [],
      allowedRiskModifiers: ['external_side_effect'] as never,
      deniedRiskModifiers: [],
      allowPrivileged: false,
    },
    grantReason: 'start',
    resourceScopes: [],
  };
}

function runState() {
  return {
    sessionId: SESSION,
    tenantId: TENANT,
    spaceId: SPACE,
    status: 'RUNNING',
    target: {},
    runtimeState: {
      schemaVersion: 1,
      version: 0,
      updatedAtMs: 0,
      variables: {
        // Only the calling agent's own scope admits the API, so a retry
        // judged without the step's `parent:` tag would be refused.
        [`${DISCOVERY_SCOPE_VAR}.agent`]: {
          ref: {
            kind: 'inline',
            value: {
              allowedStepTypes: ['api'],
              integrations: { mode: 'all', sourceKinds: ['api'] },
            },
          },
        },
        [DISCOVERY_SCOPE_VAR]: {
          ref: {
            kind: 'inline',
            value: { allowedStepTypes: [], integrations: { mode: 'none' } },
          },
        },
      },
    },
  };
}

const payloadStore = {
  retrieve: (ref: string) =>
    Promise.resolve(JSON.parse(Buffer.from(ref.slice('inline:'.length), 'base64').toString())),
  shouldStore: () => false,
};

function bindings() {
  const scheduleStep = vi.fn();
  const b = {
    deps: {
      db: {} as never,
      redis: {} as never,
      payloadStore,
      consumerName: 'test-consumer',
    },
    harnessDeps: {} as never,
    scheduleStep,
    failRunWithCleanup: vi.fn(() => Promise.resolve()),
    stallWatchdog: { lastStepStallScanMs: Date.now() },
    relayActivity: { throttle: new Map() },
    forceCompleteInFlightStep: vi.fn(),
  } as unknown as SessionOrchestratorBindings & {
    applyResult: SessionOrchestratorBindings['applyResult'];
  };
  b.applyResult = vi.fn(createApplyResult(b));
  return b;
}

function retryableFailure(): StepResultMessage {
  return {
    messageVersion: 1,
    tenantId: TENANT,
    sessionId: SESSION,
    stepExecutionId: STEP_EXEC,
    stepId: 'virtual_host_harness_run',
    stepType: 'host',
    operationId: 'host.harness.run',
    attempt: 1,
    idempotencyKey: 'idem-1',
    status: 'FAILED',
    traceId: 'trace-1',
    error: {
      code: 'HARNESS_EXITED',
      message: 'The harness exited before it answered.',
      classification: 'transient',
      retryable: true,
    },
  } as unknown as StepResultMessage;
}

async function failThenFireRetry(b: ReturnType<typeof bindings>): Promise<TimerItem> {
  await b.applyResult({ result: retryableFailure(), messageId: '1-0' });
  const retry = (fake.timers as TimerItem[]).find((timer) => timer.reason === 'retry');
  if (retry === undefined) throw new Error('the retryable failure armed no retry timer');
  fake.claimed.push(retry);
  vi.mocked(b.applyResult).mockClear();
  await createProcessDueTimers(b)();
  return retry;
}

beforeEach(() => {
  fake.timers = [];
  fake.claimed = [];
  fake.bound = [];
  fake.jobs = [];
  fake.surfaceInputs = inputs();
  fake.grant = runGrant();
  fake.runState = runState();
  vi.mocked(endHarnessStepBridge).mockClear();
});

describe('a bridged harness run that fails retryably', () => {
  it('retries with its bridge intact, judged again with the grant it started with', async () => {
    const b = bindings();
    const retry = await failThenFireRetry(b);

    // The failed attempt's token was revoked, and the timer carries the tags.
    expect(endHarnessStepBridge).toHaveBeenCalledWith(expect.anything(), {
      tenantId: TENANT,
      harnessStepExecutionId: STEP_EXEC,
    });
    expect(retry.harnessStepTags).toEqual(['dynamic', 'parent:agent']);
    expect(retry.inputRef).toBe(HARNESS_INPUT);

    expect(fake.jobs).toHaveLength(1);
    const job = fake.jobs[0] as StepJobMessage & { bridge?: HarnessBridgeJob };
    expect(job.attempt).toBe(2);
    expect(job.operationId).toBe('host.harness.run');
    expect(job.bridge?.token).toMatch(/^hbt_/);
    expect(job.bridge?.surfaceRef).toBeDefined();

    expect(fake.bound).toHaveLength(1);
    const bound = fake.bound[0] as {
      stepExecutionId: string;
      binding: { sessionId: string; spaceId: string; surface: { entries: unknown[] } };
    };
    expect(bound.stepExecutionId).toBe(STEP_EXEC);
    expect(bound.binding).toMatchObject({ sessionId: SESSION, spaceId: SPACE });
    expect(bound.binding.surface.entries).toHaveLength(3);
    expect(b.applyResult).not.toHaveBeenCalled();
  });

  it('fails the retry with the gate reason when its binding is gone, and dispatches nothing', async () => {
    const b = bindings();
    fake.surfaceInputs = inputs({ readyBindings: new Map(), knownBindings: new Set() });
    await failThenFireRetry(b);

    expect(fake.jobs).toHaveLength(0);
    expect(fake.bound).toHaveLength(0);
    expect(b.applyResult).toHaveBeenCalledTimes(1);
    const refused = vi.mocked(b.applyResult).mock.calls[0]?.[0].result;
    expect(refused?.status).toBe('FAILED');
    expect(refused?.attempt).toBe(2);
    expect(refused?.error).toMatchObject({
      code: 'GRANT_DENIED',
      classification: 'permission',
      retryable: false,
    });
    expect(refused?.error?.message).toContain('host.harness.run');
    expect(refused?.error?.message).not.toContain('workflow task');
  });
});

describe('a bridged harness run whose start is delayed', () => {
  it('is dispatched with its bridge when its delay ends, and opens none before', async () => {
    const b = bindings();
    const stepExecutionId = await createScheduleStep(b)({
      context: {
        tenantId: TENANT,
        runId: SESSION,
        spaceId: SPACE,
        traceId: 'trace-1',
        agentDefinition: {
          flowId: 'flow',
          flowVersion: '1',
          steps: [harnessStepDef()],
          metadata: { name: 'flow', description: '' },
        },
      } as never,
      stepId: 'virtual_host_harness_run',
      inputRef: HARNESS_INPUT,
      delayMs: 60_000,
    });

    // Judged now, and nothing opened or sent while the delay runs.
    expect(fake.jobs).toHaveLength(0);
    expect(fake.bound).toHaveLength(0);
    expect(b.applyResult).not.toHaveBeenCalled();
    const delayed = (fake.timers as TimerItem[]).find((timer) => timer.reason === 'delayed_start');
    if (delayed === undefined) throw new Error('the delayed step armed no delayed_start timer');
    expect(delayed.stepExecutionId).toBe(stepExecutionId);
    expect(delayed.harnessStepTags).toEqual(['dynamic', 'parent:agent']);

    fake.claimed.push(delayed);
    await createProcessDueTimers(b)();

    expect(fake.jobs).toHaveLength(1);
    const job = fake.jobs[0] as StepJobMessage & { bridge?: HarnessBridgeJob };
    expect(job.operationId).toBe('host.harness.run');
    expect(job.stepExecutionId).toBe(stepExecutionId);
    expect(job.attempt).toBe(1);
    expect(job.bridge?.token).toMatch(/^hbt_/);
    expect(job.bridge?.surfaceRef).toBeDefined();

    expect(fake.bound).toHaveLength(1);
    const bound = fake.bound[0] as {
      stepExecutionId: string;
      binding: { sessionId: string; spaceId: string; surface: { entries: unknown[] } };
    };
    expect(bound.stepExecutionId).toBe(stepExecutionId);
    expect(bound.binding).toMatchObject({ sessionId: SESSION, spaceId: SPACE });
    expect(bound.binding.surface.entries).toHaveLength(3);
    expect(b.applyResult).not.toHaveBeenCalled();
  });
});
