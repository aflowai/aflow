import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureLogging } from '@aflow/observability';
import {
  isRunnerExcludedOperation,
  StagedChangeSchema,
  type SkillCampaignContract,
  type SkillManifest,
  type Workflow,
} from '@aflow/schemas';
import { HELMSMAN_DISCOVERY_PRESET } from '@aflow/platform-artifacts';
import type { InlineHandlerArgs } from '../types.js';

/**
 * The Helmsman stages eval-suite criterion changes for the operator to
 * ratify. The eval plane stays operator-owned because only ratification
 * changes the suite. A contract edit through workflow.manage.patch carries the
 * removal of every criterion that reads a field it drops.
 */
interface StoredDoc {
  inlineContent: string | null;
  deletedAt: Date | null;
}
const store = new Map<string, StoredDoc>();
const key = (spaceId: string, path: string) => `${spaceId}|${path}`;

vi.mock('@aflow/database', async () => {
  const actual = await vi.importActual<typeof import('@aflow/database')>('@aflow/database');
  return {
    ...actual,
    getDatabase: vi.fn(() => ({})),
    createTenantContext: vi.fn(() => ({})),
    createMemoryDocRepository: vi.fn(() => ({
      getByPath: async (path: string, spaceId: string) => {
        const doc = store.get(key(spaceId, path));
        return doc && !doc.deletedAt ? { id: path, path, ...doc } : null;
      },
      put: async (params: {
        path: string;
        inlineContent: string;
        writeMode: string;
        scope: { spaceId: string };
      }) => {
        const k = key(params.scope.spaceId, params.path);
        if (params.writeMode === 'create' && store.has(k)) throw new Error('exists');
        store.set(k, { inlineContent: params.inlineContent, deletedAt: null });
        return { id: params.path, path: params.path, currentVersion: 1 };
      },
    })),
    createMemoryDirRepository: vi.fn(() => ({ ensureParentDirs: vi.fn(), mkdir: vi.fn() })),
    workflowDirPath: (slug: string) => `/workflows/${slug}`,
    workflowDocPath: (slug: string) => `/workflows/${slug}/workflow.json`,
  };
});

const manifestRef = vi.hoisted(() => ({ current: null as SkillManifest | null }));

vi.mock('@aflow/cybernetic-runtime', async () => {
  const actual = await vi.importActual<typeof import('@aflow/cybernetic-runtime')>(
    '@aflow/cybernetic-runtime',
  );
  return {
    ...actual,
    loadProposalValidationSnapshot: vi.fn(async () => ({ apiBindings: [], mcpBindings: [] })),
    listActiveRuns: vi.fn(async () => []),
    resolveCampaignManifestParams: vi.fn(async () =>
      manifestRef.current
        ? { contract: manifestRef.current.campaign, goal: manifestRef.current.goal }
        : undefined,
    ),
    resolveSkillForWorkflow: vi.fn(async () =>
      manifestRef.current
        ? {
            manifest: manifestRef.current,
            projection: null,
            workflow: null,
            evalSuiteRef: `/evals/${SLUG}/suite.json`,
            activationRef: undefined,
          }
        : null,
    ),
  };
});

const mockAddStepResult = vi.fn();
vi.mock('@aflow/redis', () => ({
  addStepResult: (...args: unknown[]) => mockAddStepResult(...args),
  appendEntityEvent: vi.fn(),
}));

import { handleEvalCriterionProposeInline } from '../evalCriterionPropose.js';
import { handleWorkflowCrudInline } from '../workflowCrud.js';
import { checkPlatformOpScope } from '../catalogToolPromote.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const SPACE = '41be431d-6011-495b-a4f2-6de539a6a0df';
const RUN_ID = '99999999-2222-3333-4444-555555555555';
const SLUG = 'daily-trading-cycle';
const SUITE_PATH = `/evals/${SLUG}/suite.json`;

const CAP_FIELD = { schema: { type: 'number' }, label: 'Gross exposure cap' };
const RISK_FIELD = { schema: { type: 'number' }, label: 'Risk per trade' };

function manifest(fields: SkillCampaignContract['fields']): SkillManifest {
  return {
    schemaVersion: 2,
    skillId: SLUG,
    name: 'Daily trading cycle',
    goal: { type: 'objective', criteria: [{ id: 'ok', description: 'Trade within the plan.' }] },
    campaign: { fields },
    origin: 'cloned',
    workflowSlug: SLUG,
    evalSuiteRef: SUITE_PATH,
    requiredCapabilities: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as SkillManifest;
}

function workflow(): Workflow {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    slug: SLUG,
    name: 'Daily trading cycle',
    description: '',
    outcomes: [{ id: 'done', name: 'Done', evaluator: { type: 'manual', instruction: 'ok' } }],
    mode: 'process',
    tasks: [{ taskId: 'record', name: 'Record', goal: 'Record the day.', type: 'agent' }],
    stateVariables: [],
    runInputs: [],
    iteration: { auto: false, maxConsecutiveRuns: 1, stopOnOutcomesMet: true, cooldownMs: 0 },
    revision: 7,
    status: 'approved',
    origin: 'cloned',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as Workflow;
}

function suite(): Record<string, unknown> {
  return {
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'coach',
    goalCriteria: [],
    trajectoryCriteria: [],
    taskCriteria: {
      record: [
        { type: 'threshold', name: 'risk-logged', metric: 'riskPct', operator: 'gte', target: 0 },
        {
          type: 'threshold',
          name: 'gross-exposure-within-cap',
          metric: 'grossExposurePct',
          operator: 'lte',
          target: { $campaign: 'maxGrossExposurePct' },
        },
      ],
    },
  };
}

function args(operation: string, stepType: string, input: unknown): InlineHandlerArgs {
  const ref = `inline:${Buffer.from(JSON.stringify(input)).toString('base64')}`;
  return {
    redis: {} as never,
    payloadStore: {
      retrieve: vi.fn(async () => input),
      shouldStore: vi.fn(() => false),
      store: vi.fn(async () => 'inline:e30='),
    } as never,
    context: {
      tenantId: TENANT,
      runId: RUN_ID,
      traceId: 'trace-1',
      spaceId: SPACE,
      actorContext: {},
      agentDefinition: { steps: [], systemRole: 'cybernetic-helmsman' },
    } as never,
    stepDef: { stepId: 's', stepType, operation, tags: [] } as never,
    stepExecutionId: 'sx-1' as never,
    idempotencyKey: 'idem-1' as never,
    resolvedInputRef: ref,
    attempt: 1,
    scheduledAtMs: Date.now(),
  };
}

function lastResult(): { status: string; output?: unknown; error?: Record<string, unknown> } {
  const msg = mockAddStepResult.mock.calls.at(-1)![1] as {
    status: string;
    outputRef?: string;
    error?: Record<string, unknown>;
  };
  const output = msg.outputRef?.startsWith('inline:')
    ? (JSON.parse(Buffer.from(msg.outputRef.slice(7), 'base64').toString('utf8')) as unknown)
    : undefined;
  return { status: msg.status, output, ...(msg.error ? { error: msg.error } : {}) };
}

function storedProposals() {
  return [...store.entries()]
    .filter(([k]) => k.includes('/coach/staged/'))
    .map(([, doc]) => StagedChangeSchema.parse(JSON.parse(doc.inlineContent ?? '{}')));
}

beforeAll(() => {
  configureLogging({ service: 'test', level: 'silent' });
});

beforeEach(() => {
  store.clear();
  mockAddStepResult.mockReset();
  manifestRef.current = manifest({ riskPerTradePct: RISK_FIELD });
  store.set(key(SPACE, `/workflows/${SLUG}/workflow.json`), {
    inlineContent: JSON.stringify(workflow()),
    deletedAt: null,
  });
  store.set(key(SPACE, SUITE_PATH), { inlineContent: JSON.stringify(suite()), deletedAt: null });
});

describe('eval.criterion.propose is a path the Helmsman can take', () => {
  it('is promotable within the Helmsman discovery scope', () => {
    expect(
      checkPlatformOpScope('eval.criterion.propose', {
        allowedStepTypes: [],
        allowedOperationIds: [...HELMSMAN_DISCOVERY_PRESET],
      }),
    ).toBeNull();
  });

  it('stays off every Runner surface, because it is on the eval plane', () => {
    expect(isRunnerExcludedOperation('eval.criterion.propose')).toBe(true);
  });

  it('stages the removal of a dangling criterion as a proposal the operator ratifies', async () => {
    await handleEvalCriterionProposeInline(
      args('eval.criterion.propose', 'eval', {
        workflowSlug: SLUG,
        ops: [
          {
            op: 'eval.criterion.remove',
            criterionId: 'gross-exposure-within-cap',
            rationale: 'The campaign contract no longer declares the cap.',
          },
        ],
        why: 'The caps removal left this criterion reading a field that is gone.',
      }),
    );
    const result = lastResult();
    expect(result.error).toBeUndefined();
    expect(result.status).toBe('SUCCEEDED');
    expect(result.output).toMatchObject({
      status: 'proposed',
      kind: 'eval_criterion_change',
      opCount: 1,
    });

    const [proposal] = storedProposals();
    expect(proposal).toMatchObject({
      kind: 'eval_criterion_change',
      source: 'agent_patch',
      status: 'proposed',
      authorityLevel: 'require_operator',
      resolutionRoute: 'tenant_ratification',
      targetWorkflowSlug: SLUG,
    });
    expect(proposal?.proposal.ops).toEqual([
      expect.objectContaining({
        op: 'eval.criterion.remove',
        skillSlug: SLUG,
        criterionId: 'gross-exposure-within-cap',
      }),
    ]);
    expect(proposal?.preconditions).toHaveLength(1);
    // The suite is untouched until the operator ratifies.
    expect(JSON.parse(store.get(key(SPACE, SUITE_PATH))!.inlineContent!)).toEqual(suite());
  });

  it('refuses a change ratification would refuse, naming the dangling criterion and its remedy', async () => {
    await handleEvalCriterionProposeInline(
      args('eval.criterion.propose', 'eval', {
        workflowSlug: SLUG,
        ops: [
          {
            op: 'eval.criterion.remove',
            criterionId: 'risk-logged',
            rationale: 'Noise.',
          },
        ],
        why: 'Drop the noisy check.',
      }),
    );
    const result = lastResult();
    expect(result.status).toBe('FAILED');
    expect(result.error?.['code']).toBe('EVAL_CRITERION_PROPOSE_CAMPAIGN_REF');
    const message = String(result.error?.['message']);
    expect(message).toContain("Eval criterion 'gross-exposure-within-cap'");
    expect(message).toContain(SUITE_PATH);
    expect(message).toContain('eval.criterion.remove');
    expect(storedProposals()).toEqual([]);
  });
});

describe('eval.criterion.propose on an operator-authored criterion', () => {
  it('refuses, and names the operator edit in the Skill Designer as the path', async () => {
    const owned = suite();
    const record = (owned['taskCriteria'] as Record<string, Array<Record<string, unknown>>>)[
      'record'
    ]!;
    record[0] = { ...record[0], source: 'operator' };
    store.set(key(SPACE, SUITE_PATH), { inlineContent: JSON.stringify(owned), deletedAt: null });

    await handleEvalCriterionProposeInline(
      args('eval.criterion.propose', 'eval', {
        workflowSlug: SLUG,
        ops: [
          { op: 'eval.criterion.remove', criterionId: 'risk-logged', rationale: 'Noise.' },
          {
            op: 'eval.criterion.remove',
            criterionId: 'gross-exposure-within-cap',
            rationale: 'Reads a dropped field.',
          },
        ],
        why: 'Drop the noisy check.',
      }),
    );
    const result = lastResult();
    expect(result.status).toBe('FAILED');
    expect(result.error?.['code']).toBe('EVAL_CRITERION_PROPOSE_OPERATOR_OWNED');
    const message = String(result.error?.['message']);
    expect(message).toContain("Criterion 'risk-logged' is operator-authored");
    expect(message).toContain('Skill Designer');
    expect(message).not.toContain('Propose the change');
    expect(storedProposals()).toEqual([]);
  });
});

describe('workflow.manage.patch dropping a campaign field', () => {
  it('carries the removal of every criterion reading the field into the proposal', async () => {
    manifestRef.current = manifest({ riskPerTradePct: RISK_FIELD, maxGrossExposurePct: CAP_FIELD });
    await handleWorkflowCrudInline(
      args('workflow.manage.patch', 'workflow', {
        slug: SLUG,
        why: 'The campaign holds no gross exposure cap.',
        operations: [{ op: 'remove', path: '/campaign/fields/maxGrossExposurePct' }],
      }),
    );
    const result = lastResult();
    expect(result.error).toBeUndefined();
    expect(result.status).toBe('SUCCEEDED');
    expect(result.output).toMatchObject({
      carriedEvalCriterionRemovals: ['gross-exposure-within-cap'],
    });

    const [proposal] = storedProposals();
    expect(proposal?.proposal.ops.map((op) => op.op)).toEqual([
      'campaign.field.remove',
      'eval.criterion.remove',
    ]);
    expect(proposal?.proposal.ops[1]).toMatchObject({
      skillSlug: SLUG,
      criterionId: 'gross-exposure-within-cap',
    });
  });
});
