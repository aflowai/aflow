import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { StagedChange, TenantId } from '@aflow/schemas';

const applyRatifiedOps = vi.hoisted(() => vi.fn());

vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyRatifiedOps,
  onProposalRatified: vi.fn(),
  proactiveStalenessSweep: vi.fn(),
}));

const generations = vi.hoisted(() => new Map<string, number>());
vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  appendEntityEvent: vi.fn(),
  publishActionCenterWake: vi.fn(),
  bumpSpaceContextGen: vi.fn(async (_redis: unknown, tenantId: string, spaceId: string) => {
    const key = `${tenantId}:${spaceId}`;
    generations.set(key, (generations.get(key) ?? 0) + 1);
    return true;
  }),
}));

const docs = vi.hoisted(() => ({ byPath: new Map<string, string>() }));
vi.mock('@aflow/database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createTenantContext: (tenantId: string) => ({ tenantId, schemaName: `tenant_${tenantId}` }),
  createMemoryDocRepository: () => ({
    getByPath: async (path: string) => {
      const inlineContent = docs.byPath.get(path);
      return inlineContent ? { inlineContent } : null;
    },
    put: async () => {},
  }),
}));

const { PROPOSAL_DIRS } = await import('@aflow/cybernetic-runtime');
const { ratifyProposal } = await import('../proposalResolution.js');
const { ratificationWritesSkill } = await import('../../../lib/skillWriteInvalidation.js');

const TENANT_ID = '00000000-0000-0000-0000-000000000001' as TenantId;
const SPACE_ID = '00000000-0000-0000-0000-000000000010';
const PROPOSAL_ID = '00000000-0000-4000-8000-000000000aaa';
const GENERATION_KEY = `${TENANT_ID}:${SPACE_ID}`;

const REVISE_SKILL_OPS = [
  { op: 'update_task_goal', taskId: 'collect', newGoal: 'Collect the week of news' },
];

function stage(kind: string, ops: unknown[]): void {
  const doc = {
    id: PROPOSAL_ID,
    kind,
    status: 'proposed',
    targetWorkflowSlug: 'weekly-digest',
    proposal: { summary: 'unit test', rationale: 'unit test', confidence: 'high', ops },
    evidence: { sourceSessionIds: ['00000000-0000-4000-8000-000000000ccc'] },
    authorityLevel: 'require_operator',
    resolutionRoute: 'tenant_ratification',
    proposedAt: '2026-05-13T00:00:00.000Z',
    expiresAt: '2026-05-20T00:00:00.000Z',
    coachSessionId: '00000000-0000-4000-8000-000000000bbb',
  };
  docs.byPath = new Map([[`${PROPOSAL_DIRS[0]}/${PROPOSAL_ID}.json`, JSON.stringify(doc)]]);
}

const deps = { db: {} as never, redis: {} as never };
const ctx = { tenantId: TENANT_ID, spaceId: SPACE_ID, resolvedBy: 'operator' };

beforeEach(() => {
  vi.clearAllMocks();
  generations.clear();
  applyRatifiedOps.mockResolvedValue({ applied: true, appliedOps: [], skippedOps: [] });
});

describe('ratifyProposal moves the SpaceContext generation on a skill write', () => {
  it('moves it when the ratified proposal revises a skill', async () => {
    stage('workflow_refinement', REVISE_SKILL_OPS);

    const result = await ratifyProposal(deps, ctx, PROPOSAL_ID);

    expect(result).toMatchObject({ ok: true, status: 'ratified' });
    expect(generations.get(GENERATION_KEY)).toBe(1);
  });

  it('leaves it when the ratified proposal writes no skill', async () => {
    stage('pattern_flag', [{ op: 'flag_pattern', patternDescription: 'A recurring stall' }]);

    const result = await ratifyProposal(deps, ctx, PROPOSAL_ID);

    expect(result).toMatchObject({ ok: true, status: 'ratified' });
    expect(generations.has(GENERATION_KEY)).toBe(false);
  });

  it('names a skill creation as a skill write and a Store install as none', () => {
    const withOps = (...ops: string[]) =>
      ({ proposal: { ops: ops.map((op) => ({ op })) } }) as unknown as StagedChange;
    expect(ratificationWritesSkill(withOps('skill_compose'))).toBe(true);
    expect(ratificationWritesSkill(withOps('update_goal'))).toBe(true);
    expect(ratificationWritesSkill(withOps('store_install'))).toBe(false);
    expect(ratificationWritesSkill(withOps('eval.criterion.add', 'flag_pattern'))).toBe(false);
  });

  it('leaves it when the proposal is stale and nothing was applied', async () => {
    stage('workflow_refinement', REVISE_SKILL_OPS);
    applyRatifiedOps.mockResolvedValue({
      applied: false,
      appliedOps: [],
      skippedOps: [],
      stale: { conflicts: [] },
    });

    const result = await ratifyProposal(deps, ctx, PROPOSAL_ID);

    expect(result).toMatchObject({ ok: false, code: 'STALE' });
    expect(generations.has(GENERATION_KEY)).toBe(false);
  });
});
