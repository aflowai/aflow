/**
 * A suite criterion reading a campaign field the contract no longer declares
 * fails every ratification that touches the suite. The workflow's contract
 * verdict never reads the suite, so attention reads it, and lists the skill
 * as needing repair before any ratification meets the failure.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillManifest, Workflow } from '@aflow/schemas';
import type { ResolvedSkill } from '../skill.js';

const docs = vi.hoisted(() => new Map<string, string>());

vi.mock('@aflow/database', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>;
  return {
    ...orig,
    createTenantContext: () => ({}),
    createMemoryDocRepository: () => ({
      getByPath: async (path: string) => {
        const inlineContent = docs.get(path);
        return inlineContent === undefined ? null : { inlineContent };
      },
    }),
  };
});

const { deriveSkillValiditySurfaces, renderAttentionContext } =
  await import('../attentionBuilder.js');
const { readCampaignRefIssues } = await import('../campaignRefAttention.js');

const SLUG = 'daily-trading-cycle-space';
const SUITE_PATH = `/evals/${SLUG}/suite.json`;

function skill(): ResolvedSkill {
  const workflow = {
    id: '00000000-0000-4000-8000-0000000000aa',
    slug: SLUG,
    name: 'Daily trading cycle',
    description: '',
    mode: 'process',
    tasks: [{ taskId: 'record', name: 'Record', goal: 'Record the day.', type: 'agent' }],
    outcomes: [{ id: 'done', name: 'Done', evaluator: { type: 'manual', instruction: 'ok' } }],
    iteration: {},
    stateVariables: [],
    revision: 4,
    status: 'approved',
    origin: 'cloned',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as unknown as Workflow;
  const manifest = {
    schemaVersion: 2,
    skillId: SLUG,
    name: 'Daily trading cycle',
    goal: { type: 'objective', criteria: [{ id: 'ok', description: 'Trade within the plan.' }] },
    campaign: { fields: { riskPerTradePct: { schema: { type: 'number' }, label: 'Risk' } } },
    origin: 'cloned',
    workflowSlug: SLUG,
    evalSuiteRef: SUITE_PATH,
    requiredCapabilities: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as unknown as SkillManifest;
  return {
    manifest,
    projection: null,
    workflow,
    evalSuiteRef: SUITE_PATH,
    activationRef: undefined,
  };
}

function seedSuite(target: unknown, source?: 'operator'): void {
  docs.set(
    SUITE_PATH,
    JSON.stringify({
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      createdBy: 'coach',
      taskCriteria: {
        record: [
          {
            type: 'threshold',
            name: 'gross-exposure-within-cap',
            metric: 'grossExposurePct',
            operator: 'lte',
            target,
            ...(source ? { source } : {}),
          },
        ],
      },
    }),
  );
}

beforeEach(() => docs.clear());

describe('a suite reading an undeclared campaign field', () => {
  it('lists the skill as needing repair, naming the criterion, its suite and the remedy', async () => {
    seedSuite({ $campaign: 'maxGrossExposurePct' });
    const skills = [skill()];
    const issues = await readCampaignRefIssues({} as never, 'tenant-1', 'space-1', skills);
    const { degraded } = deriveSkillValiditySurfaces(skills, issues);

    expect(degraded).toHaveLength(1);
    const entry = degraded[0]!;
    expect(entry.slug).toBe(SLUG);
    expect(entry.validationError).toContain("Eval criterion 'gross-exposure-within-cap'");
    expect(entry.validationError).toContain('"maxGrossExposurePct"');
    expect(entry.validationError).toContain(SUITE_PATH);
    expect(entry.validationError).toContain('eval.criterion.remove');

    const rendered = renderAttentionContext(
      {
        activeWorkflowRuns: [],
        pendingProposals: 0,
        pendingPlatformIssues: 0,
        pendingAnomalies: 0,
        pendingPatternFlags: 0,
        degradedSkills: degraded,
      },
      { sessionId: '00000000-0000-4000-8000-000000000001', planRootIds: [] },
    );
    expect(rendered).toContain('Skills needing repair');
    expect(rendered).toContain('eval.criterion.propose');
    expect(rendered).toContain('operator-authored');
    expect(rendered).toContain('Skill Designer');
  });

  it('reads the suite at the workflow path when the manifest names no evalSuiteRef', async () => {
    seedSuite({ $campaign: 'maxGrossExposurePct' });
    const base = skill();
    const manifest: SkillManifest = { ...base.manifest };
    delete manifest.evalSuiteRef;
    const unreferenced: ResolvedSkill = { ...base, manifest, evalSuiteRef: undefined };
    const issues = await readCampaignRefIssues({} as never, 'tenant-1', 'space-1', [unreferenced]);

    expect(issues.get(SLUG)).toContain("Eval criterion 'gross-exposure-within-cap'");
    expect(issues.get(SLUG)).toContain(SUITE_PATH);
  });

  it('names the operator as the path for a criterion the operator authored', async () => {
    seedSuite({ $campaign: 'maxGrossExposurePct' }, 'operator');
    const issues = await readCampaignRefIssues({} as never, 'tenant-1', 'space-1', [skill()]);

    const issue = issues.get(SLUG) ?? '';
    expect(issue).toContain("Criterion 'gross-exposure-within-cap' is operator-authored");
    expect(issue).toContain('Skill Designer');
  });

  it('adds no operator path for a criterion the Coach authored', async () => {
    seedSuite({ $campaign: 'maxGrossExposurePct' });
    const issues = await readCampaignRefIssues({} as never, 'tenant-1', 'space-1', [skill()]);
    expect(issues.get(SLUG)).not.toContain('operator-authored');
  });

  it('lists nothing while every ref resolves', async () => {
    seedSuite({ $campaign: 'riskPerTradePct' });
    const skills = [skill()];
    const issues = await readCampaignRefIssues({} as never, 'tenant-1', 'space-1', skills);
    expect(issues.size).toBe(0);
    expect(deriveSkillValiditySurfaces(skills, issues).degraded).toEqual([]);
  });
});
