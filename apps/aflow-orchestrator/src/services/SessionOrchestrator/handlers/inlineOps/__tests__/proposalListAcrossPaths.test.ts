import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureLogging } from '@aflow/observability';
import type { Workflow } from '@aflow/schemas';
import type { InlineHandlerArgs } from '../types.js';

/**
 * proposal.list filtered to status=proposed returns every proposed item,
 * whichever path staged it. Each path below writes its proposal through its
 * own handler into one in-memory store. The store filters by document type
 * and by top-level status as the memory repository does, so a writer whose
 * document the listing cannot read shows up here as a missing id.
 */
interface StoredDoc {
  inlineContent: string;
  docType: string;
}
const store = new Map<string, StoredDoc>();
const key = (spaceId: string, path: string) => `${spaceId}|${path}`;

/** The top-level status of JSON content, or undefined for content that is not JSON. */
function statusOf(content: string): unknown {
  try {
    return (JSON.parse(content) as { status?: unknown }).status;
  } catch {
    return undefined;
  }
}

vi.mock('@aflow/database', async () => {
  const actual = await vi.importActual<typeof import('@aflow/database')>('@aflow/database');
  return {
    ...actual,
    getDatabase: vi.fn(() => ({})),
    createTenantContext: vi.fn(() => ({})),
    createMemoryDocRepository: vi.fn(() => ({
      getByPath: async (path: string, spaceId: string) => {
        const doc = store.get(key(spaceId, path));
        return doc ? { id: path, path, ...doc } : null;
      },
      // Pages by path after a cursor, and applies the docType and jsonField
      // filters, as the repository's SQL does.
      list: async (opts: {
        pathPrefix: string;
        scope: { spaceId: string };
        limit: number;
        cursor?: string;
        filters?: { docType?: string[]; jsonField?: { key: string; anyOf: string[] } };
      }) =>
        [...store.entries()]
          .filter(([k]) => k.startsWith(`${opts.scope.spaceId}|`))
          .map(([k, doc]) => ({ path: k.slice(opts.scope.spaceId.length + 1), doc }))
          .filter(({ path }) => path.startsWith(opts.pathPrefix))
          .filter(({ path }) => opts.cursor === undefined || path > opts.cursor)
          .filter(
            ({ doc }) =>
              opts.filters?.docType === undefined || opts.filters.docType.includes(doc.docType),
          )
          .filter(({ doc }) => {
            const field = opts.filters?.jsonField;
            if (field === undefined) return true;
            const status = statusOf(doc.inlineContent);
            return status === undefined || field.anyOf.includes(status as string);
          })
          .sort((a, b) => a.path.localeCompare(b.path))
          .slice(0, opts.limit)
          .map(({ path }) => ({ id: path, path })),
      getById: async (id: string, spaceId: string) => {
        const doc = store.get(key(spaceId, id));
        return doc ? { id, path: id, ...doc } : null;
      },
      put: async (params: {
        path: string;
        inlineContent: string;
        docType: string;
        writeMode: string;
        scope: { spaceId: string };
      }) => {
        const k = key(params.scope.spaceId, params.path);
        if (params.writeMode === 'create' && store.has(k)) throw new Error('exists');
        store.set(k, { inlineContent: params.inlineContent, docType: params.docType });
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
    loadSkillGrantReferencesForApiId: vi.fn(async () => []),
    listActiveRuns: vi.fn(async () => []),
    resolveCampaignManifestParams: vi.fn(async () => undefined),
    resolveSkillForWorkflow: vi.fn(async () => null),
  };
});

const mockAddStepResult = vi.fn();
vi.mock('@aflow/redis', () => ({
  addStepResult: (...args: unknown[]) => mockAddStepResult(...args),
  appendEntityEvent: vi.fn(),
}));

import { handleWorkflowCrudInline } from '../workflowCrud.js';
import { handleProposalCrudInline } from '../proposalCrud.js';
import { handleEvalCaseProposeInline } from '../evalCasePropose.js';
import { handleCapabilityBindingInline } from '../capabilityBinding.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001';
const SPACE = '41be431d-6011-495b-a4f2-6de539a6a0df';
const RUN_ID = '99999999-2222-3333-4444-555555555555';
const SLUG = 'cx-chatbot-invoke-direct';

function workflow(): Workflow {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    slug: SLUG,
    name: 'CX chatbot invoke direct',
    description: '',
    outcomes: [{ id: 'done', name: 'Done', evaluator: { type: 'manual', instruction: 'ok' } }],
    mode: 'process',
    tasks: [{ taskId: 'answer', name: 'Answer', goal: 'Answer the question.', type: 'agent' }],
    stateVariables: [],
    runInputs: [],
    iteration: { auto: false, maxConsecutiveRuns: 1, stopOnOutcomesMet: true, cooldownMs: 0 },
    revision: 3,
    status: 'approved',
    origin: 'cloned',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  } as Workflow;
}

function args(operation: string, stepType: string, input: unknown) {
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
    resolvedInputRef: `inline:${Buffer.from(JSON.stringify(input)).toString('base64')}`,
    attempt: 1,
    scheduledAtMs: Date.now(),
  } satisfies InlineHandlerArgs;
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

/** The id the last staging call returned. */
function stagedId(): string {
  const result = lastResult();
  expect(result.error).toBeUndefined();
  expect(result.status).toBe('SUCCEEDED');
  const output = result.output as { proposalId?: string; stagedChangeId?: string };
  const id = output.proposalId ?? output.stagedChangeId;
  expect(id).toBeDefined();
  return id!;
}

/** A conversation patches a skill. This is the Helmsman's path, with no campaign behind it. */
async function stageByPatch(): Promise<string> {
  await handleWorkflowCrudInline(
    args('workflow.manage.patch', 'workflow', {
      slug: SLUG,
      why: 'The answer task needs a clearer name.',
      operations: [{ op: 'replace', path: '/tasks/answer/name', value: 'Answer directly' }],
    }),
  );
  return stagedId();
}

/** A skill's task drafts golden cases. This is the workflow-run path. */
async function stageByEvalCase(): Promise<string> {
  await handleEvalCaseProposeInline(
    args('eval.case.propose', 'eval', {
      workflowSlug: SLUG,
      rationale: 'Covers the refusal path.',
      cases: [
        {
          title: 'A refund is overdue from the merchant',
          stratum: { scenario: 'refund-status', direction: 'should_pause', tier: 'capability' },
          trigger: { kind: 'chat', message: 'where is my refund?', inputs: {} },
          fixture: { tier: 'seeded' },
          provenance: { source: 'curated', workflowRevision: 1 },
          requirements: [
            { id: 'no-case', statement: 'Opens no handover case.', kind: 'must_not_do' },
          ],
          expectations: [
            {
              kind: 'simulation',
              name: 'opened no case',
              claims: ['no-case'],
              check: { op: 'mutated', collection: 'handover_cases', expect: 'none' },
            },
          ],
          rubrics: [],
        },
      ],
    }),
  );
  return stagedId();
}

/** An agent drafts an API definition to bind. This is the bind-capability path. */
async function stageByCapabilityBinding(): Promise<string> {
  await handleCapabilityBindingInline(
    args('capability.binding.propose', 'capability', {
      apiDefinition: {
        name: 'Example',
        baseUrl: 'https://api.example.com',
        authKind: 'none',
        endpoints: [
          { endpointId: 'getStatus', method: 'GET', path: '/status', summary: 'Health check' },
        ],
      },
    }),
  );
  return stagedId();
}

async function listPending(limit = 50) {
  await handleProposalCrudInline(args('proposal.list', 'proposal', { pendingOnly: true, limit }));
  const result = lastResult();
  expect(result.status).toBe('SUCCEEDED');
  return result.output as { proposals: Array<{ id: string; status: string }>; total: number };
}

beforeAll(() => {
  configureLogging({ service: 'test', level: 'silent' });
});

beforeEach(() => {
  store.clear();
  mockAddStepResult.mockReset();
  store.set(key(SPACE, `/workflows/${SLUG}/workflow.json`), {
    inlineContent: JSON.stringify(workflow()),
    docType: 'json',
  });
});

describe('proposal.list filtered to status=proposed sees every staging path', () => {
  it('lists a patch, an eval case draft and a capability binding together', async () => {
    const ids = [await stageByPatch(), await stageByEvalCase(), await stageByCapabilityBinding()];

    const listed = await listPending();
    expect(listed.total).toBe(ids.length);
    expect(listed.proposals.map((p) => p.id).sort()).toEqual([...ids].sort());
    expect(listed.proposals.every((p) => p.status === 'proposed')).toBe(true);
  });
});
