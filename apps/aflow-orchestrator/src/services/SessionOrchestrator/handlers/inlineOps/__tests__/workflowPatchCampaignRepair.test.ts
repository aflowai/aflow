import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureLogging } from '@aflow/observability';
import type { SkillManifest, StagedChange, Workflow } from '@aflow/schemas';
import { applyOpsToSnapshot } from '@aflow/cybernetic-runtime';
import type { InlineHandlerArgs } from '../types.js';

/**
 * A skill an agent composed is one the agent can recompose. The skill here is
 * left as a ratified goal change left it: a campaign contract on a subjective
 * goal, with a task reading campaign_input. One workflow.manage.patch repairs
 * it, and the ops it stages ratify to a valid skill.
 */

const store = new Map<string, string>();
const SKILL: { manifest: SkillManifest | null } = { manifest: null };

vi.mock('@aflow/database', async () => {
  const actual = await vi.importActual<typeof import('@aflow/database')>('@aflow/database');
  return {
    ...actual,
    getDatabase: vi.fn(() => ({})),
    createTenantContext: vi.fn(() => ({})),
    createMemoryDocRepository: vi.fn(() => ({
      getByPath: async (path: string) => {
        const inlineContent = store.get(path);
        return inlineContent === undefined ? null : { id: path, path, inlineContent };
      },
      put: async (params: { path: string; inlineContent: string }) => {
        store.set(params.path, params.inlineContent);
        return { id: params.path, path: params.path, currentVersion: 1 };
      },
    })),
    createMemoryDirRepository: vi.fn(() => ({ ensureParentDirs: vi.fn(), mkdir: vi.fn() })),
    workflowDirPath: (slug: string) => `/workflows/${slug}`,
    workflowDocPath: (slug: string) => `/workflows/${slug}/workflow.json`,
  };
});

vi.mock('@aflow/cybernetic-runtime', async () => {
  const actual = await vi.importActual<typeof import('@aflow/cybernetic-runtime')>(
    '@aflow/cybernetic-runtime',
  );
  return {
    ...actual,
    loadProposalValidationSnapshot: vi.fn(async () => ({ apiBindings: [], mcpBindings: [] })),
    listActiveRuns: vi.fn(async () => []),
    resolveSkillForWorkflow: vi.fn(async () =>
      SKILL.manifest ? { manifest: SKILL.manifest } : null,
    ),
  };
});

const mockAddStepResult = vi.fn();
vi.mock('@aflow/redis', () => ({
  addStepResult: (...args: unknown[]) => mockAddStepResult(...args),
  appendEntityEvent: vi.fn(),
}));

import { handleWorkflowCrudInline } from '../workflowCrud.js';

const SLUG = 'daily-trading-cycle';
const WORKFLOW_PATH = `/workflows/${SLUG}/workflow.json`;

const CONTRACT = {
  fields: { symbol: { schema: { type: 'string' }, identity: true, label: 'Symbol' } },
};
const SUBJECTIVE = { type: 'subjective', rubric: ['The plan reads as sound.'] } as const;

/** The composed skill as the assembler stored it: the binding carries its derived contract. */
function composedWorkflow(): Workflow {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    slug: SLUG,
    name: 'Daily trading cycle',
    description: '',
    outcomes: [{ id: 'done', name: 'Done', evaluator: { type: 'manual', instruction: 'ok' } }],
    mode: 'process',
    tasks: [
      {
        taskId: 'size-position',
        name: 'Size position',
        goal: 'Size the position.',
        type: 'agent',
        inputBindings: { symbol: { kind: 'campaign_input', path: 'symbol' } },
        inputContract: {
          bindings: {
            symbol: { kind: 'campaign_input', bindAs: 'symbol', path: 'symbol', schema: {} },
          },
        },
      },
    ],
    stateVariables: [],
    runInputs: [],
    iteration: { auto: false, maxConsecutiveRuns: 1, stopOnOutcomesMet: true, cooldownMs: 0 },
    revision: 7,
    status: 'approved',
    origin: 'operator',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as Workflow;
}

function brokenManifest(): SkillManifest {
  return {
    schemaVersion: 2,
    skillId: SLUG,
    name: 'Daily trading cycle',
    goal: SUBJECTIVE,
    campaign: CONTRACT,
    origin: 'operator',
    workflowSlug: SLUG,
    requiredCapabilities: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as SkillManifest;
}

function patchArgs(operations: unknown[], recompose?: unknown): InlineHandlerArgs {
  const input = {
    slug: SLUG,
    operations,
    ...(recompose ? { recompose: { task: recompose } } : {}),
    why: 'The goal is subjective, so no campaign binds.',
  };
  return {
    redis: {} as never,
    payloadStore: {
      retrieve: vi.fn(async () => input),
      shouldStore: vi.fn(() => false),
      store: vi.fn(async () => 'inline:e30='),
    } as never,
    context: {
      tenantId: 'a0000000-0000-0000-0000-000000000001',
      runId: '99999999-2222-3333-4444-555555555555',
      traceId: 'trace-1',
      spaceId: '41be431d-6011-495b-a4f2-6de539a6a0df',
      actorContext: {},
      agentDefinition: { steps: [], systemRole: 'cybernetic-helmsman' },
    } as never,
    stepDef: {
      stepId: 's',
      stepType: 'workflow',
      operation: 'workflow.manage.patch',
      tags: [],
    } as never,
    stepExecutionId: 'sx-1' as never,
    idempotencyKey: 'idem-1' as never,
    resolvedInputRef: `inline:${Buffer.from(JSON.stringify(input)).toString('base64')}`,
    attempt: 1,
    scheduledAtMs: Date.now(),
  };
}

async function patch(
  operations: unknown[],
  recompose?: unknown,
): Promise<{ status: string; code?: string }> {
  await handleWorkflowCrudInline(patchArgs(operations, recompose));
  const msg = mockAddStepResult.mock.calls.at(-1)![1] as {
    status: string;
    error?: { code: string; message: string };
  };
  return { status: msg.status, ...(msg.error ? { code: msg.error.code } : {}) };
}

function stagedProposal(): StagedChange {
  const entry = [...store.entries()].find(([path]) => path.startsWith('/coach/staged/'));
  expect(entry).toBeDefined();
  return JSON.parse(entry![1]) as StagedChange;
}

/** Ratify the staged ops against the skill as stored, as the operator's approval does. */
function ratify(proposal: StagedChange) {
  return applyOpsToSnapshot({
    workflow: composedWorkflow(),
    evalSuites: new Map(),
    manifest: brokenManifest(),
    ops: proposal.proposal.ops,
    targetSlug: SLUG,
  });
}

beforeAll(() => {
  configureLogging({ service: 'test', level: 'silent' });
});

beforeEach(() => {
  store.clear();
  mockAddStepResult.mockReset();
  store.set(WORKFLOW_PATH, JSON.stringify(composedWorkflow()));
  SKILL.manifest = brokenManifest();
});

describe('workflow.manage.patch repairs a campaign-bound skill left with a subjective goal', () => {
  it('stages a literal in place of campaign_input and the contract removed, validated as one', async () => {
    const result = await patch([
      {
        op: 'replace',
        path: '/tasks/size-position/inputBindings/symbol',
        value: { kind: 'literal', value: 'SPY' },
      },
      { op: 'remove', path: '/campaign/fields/symbol' },
    ]);
    expect(result).toEqual({ status: 'SUCCEEDED' });

    const proposal = stagedProposal();
    expect(proposal.proposal.validations?.contract.status).toBe('valid');
    const ratified = ratify(proposal);
    expect(ratified.ok).toBe(true);
    if (!ratified.ok) return;
    expect(ratified.candidateManifest?.campaign).toBeUndefined();
    expect(ratified.candidateWorkflow?.tasks[0]?.inputBindings?.['symbol']).toEqual({
      kind: 'literal',
      value: 'SPY',
    });
  });

  it('recomposes the task with a literal consume, which lowers to the same literal binding', async () => {
    const result = await patch([{ op: 'remove', path: '/campaign/fields/symbol' }], {
      type: 'agent',
      taskId: 'size-position',
      kind: 'transformer',
      goal: 'Size the position.',
      consumes: [{ literal: 'SPY', bindAs: 'symbol' }],
    });
    expect(result).toEqual({ status: 'SUCCEEDED' });

    const ratified = ratify(stagedProposal());
    expect(ratified.ok).toBe(true);
    if (!ratified.ok) return;
    expect(ratified.candidateWorkflow?.tasks[0]?.inputBindings?.['symbol']).toEqual({
      kind: 'literal',
      value: 'SPY',
    });
  });

  it('stages runInputs, so the binding can move to a value each run is started with', async () => {
    const result = await patch([
      { op: 'add', path: '/runInputs/-', value: { id: 'symbol', required: true } },
      {
        op: 'replace',
        path: '/tasks/size-position/inputBindings/symbol',
        value: { kind: 'run_input', path: 'symbol' },
      },
      { op: 'remove', path: '/campaign/fields/symbol' },
    ]);
    expect(result).toEqual({ status: 'SUCCEEDED' });

    const proposal = stagedProposal();
    expect(proposal.proposal.ops).toContainEqual({
      op: 'update_workflow_contract',
      runInputs: [{ id: 'symbol', required: true }],
    });
    const ratified = ratify(proposal);
    expect(ratified.ok).toBe(true);
    if (!ratified.ok) return;
    expect(ratified.candidateWorkflow?.runInputs).toEqual([{ id: 'symbol', required: true }]);
  });

  it('stages the goal moved back to objective alone, checked against the goal it leaves', async () => {
    const result = await patch([
      {
        op: 'replace',
        path: '/goal',
        value: {
          type: 'objective',
          criteria: [{ id: 'cycle', description: 'The cycle completes.' }],
        },
      },
    ]);
    expect(result).toEqual({ status: 'SUCCEEDED' });
    expect(ratify(stagedProposal()).ok).toBe(true);
  });

  it('refuses the binding rewired while the contract stays on the subjective goal', async () => {
    const result = await patch([
      {
        op: 'replace',
        path: '/tasks/size-position/inputBindings/symbol',
        value: { kind: 'literal', value: 'SPY' },
      },
    ]);
    expect(result).toEqual({ status: 'FAILED', code: 'GRAPH_INVALID' });
  });
});
