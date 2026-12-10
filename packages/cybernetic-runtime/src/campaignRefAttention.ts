import type { CyberneticEvalSuite, SkillDiagnostic, TenantId } from '@aflow/schemas';
import { CyberneticEvalSuiteSchema } from '@aflow/schemas';
import { type Database, createMemoryDocRepository, createTenantContext } from '@aflow/database';
import { isPlatformSkillId } from '@aflow/platform-artifacts';
import type { ResolvedSkill } from './skill.js';
import { evalSuiteDocPath } from './stagedChange/skillComposeApply.js';
import {
  renderCampaignRefRefusal,
  validateCampaignParameterization,
} from './skillValidity/skillValidity.js';

/**
 * Each space skill whose `$campaign` refs do not resolve against its campaign
 * contract — in its goal, its outcomes or its eval suite — keyed by slug, with
 * the refusal a ratification would meet. The workflow's contract verdict never
 * reads the suite, so without this a dangling criterion stays silent until a
 * ratification fails on it.
 */
export async function readCampaignRefIssues(
  db: Database,
  tenantId: string,
  spaceId: string,
  resolvedSkills: readonly ResolvedSkill[],
): Promise<Map<string, string>> {
  const repo = createMemoryDocRepository(db, createTenantContext(tenantId as TenantId));
  const issues = new Map<string, string>();
  for (const skill of resolvedSkills) {
    const slug = skill.manifest.skillId;
    if (isPlatformSkillId(slug)) continue;
    // Ratification reads the suite at the workflow's path, whatever the
    // manifest's evalSuiteRef says. A suite eval.criterion.add creates after
    // compose never sets the ref.
    const suitePath = evalSuiteDocPath(skill.manifest.workflowSlug);
    let suite: CyberneticEvalSuite | null = null;
    try {
      const doc = await repo.getByPath(suitePath, spaceId);
      const parsed = doc?.inlineContent
        ? CyberneticEvalSuiteSchema.safeParse(JSON.parse(doc.inlineContent))
        : null;
      suite = parsed?.success ? parsed.data : null;
    } catch {
      suite = null;
    }
    const diagnostics = campaignRefIssueDiagnostics(skill, suite);
    if (diagnostics.length > 0) {
      issues.set(slug, renderCampaignRefRefusal(diagnostics, suite ? { suitePath } : {}));
    }
  }
  return issues;
}

/** Pure half of {@link readCampaignRefIssues}. Exported for tests. */
export function campaignRefIssueDiagnostics(
  skill: Pick<ResolvedSkill, 'manifest' | 'workflow'>,
  suite: Pick<CyberneticEvalSuite, 'goalCriteria' | 'trajectoryCriteria' | 'taskCriteria'> | null,
): SkillDiagnostic[] {
  return validateCampaignParameterization(
    {
      contract: skill.manifest.campaign,
      goal: skill.manifest.goal,
      ...(skill.workflow ? { outcomes: skill.workflow.outcomes } : {}),
      ...(suite
        ? { goalCriteria: suite.goalCriteria, trajectoryCriteria: suite.trajectoryCriteria }
        : {}),
    },
    suite?.taskCriteria ?? {},
  ).filter((d) => d.severity === 'error');
}
