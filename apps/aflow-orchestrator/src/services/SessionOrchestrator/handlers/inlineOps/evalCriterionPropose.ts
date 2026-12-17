/**
 * `eval.criterion.propose` — the Helmsman's path to an eval-suite change.
 *
 * It stages `eval.criterion.*` ops as an `eval_criterion_change` proposal and
 * writes nothing else. The eval plane stays operator-owned because only the
 * operator's ratification changes the suite. The proposal is checked here the
 * way ratification will apply it, so a change that would fail there is
 * refused while the agent can still act on the reason.
 */
import { randomUUID } from 'node:crypto';

import { getDatabase, workflowDocPath } from '@aflow/database';
import {
  agentRoleName,
  CyberneticEvalSuiteSchema,
  EvalCriterionProposeInputSchema,
  StagedChangeSchema,
  WorkflowSchema,
  type CyberneticEvalSuite,
  type StagedChange,
  type StagedChangeOp,
  type Workflow,
} from '@aflow/schemas';
import {
  computeProposalPreconditions,
  describeZodIssues,
  previewProposalApply,
  proposalDirForRoute,
  resolveCampaignManifestParams,
  resolveProposalRoute,
  resolveSkillForWorkflow,
} from '@aflow/cybernetic-runtime';
import { isPlatformWorkflowSlug } from '@aflow/platform-artifacts';

import { parseEvalOpInput } from './evalGoldenDataset.js';
import { emitStepError, emitStepSuccess } from './helpers.js';
import { requireSpaceId } from './spaceScope.js';
import type { InlineHandlerArgs } from './types.js';
import { getRepos, readJsonDoc, writeJsonDoc } from './workflowCrud/shared.js';

const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function evalSuiteDocPath(slug: string): string {
  return `/evals/${slug}/suite.json`;
}

export async function handleEvalCriterionProposeInline(args: InlineHandlerArgs): Promise<void> {
  const startTime = Date.now();
  const spaceId = requireSpaceId(args.context);
  const tenantId = args.context.tenantId;

  const input = await parseEvalOpInput(
    args,
    EvalCriterionProposeInputSchema,
    'EVAL_CRITERION_PROPOSE_INVALID_INPUT',
    startTime,
  );
  if (!input) return;
  const slug = input.workflowSlug;

  if (isPlatformWorkflowSlug(slug)) {
    await emitStepError(
      args,
      'EVAL_CRITERION_PROPOSE_PLATFORM_SKILL',
      `"${slug}" is a platform-owned skill, and its eval suite is not a space artifact. Raise the problem with the operator instead.`,
      startTime,
      'validation',
    );
    return;
  }

  const { docRepo, dirRepo } = getRepos(tenantId);
  const rawWorkflow = await readJsonDoc<unknown>(docRepo, workflowDocPath(slug), spaceId);
  const parsedWorkflow = rawWorkflow === null ? null : WorkflowSchema.safeParse(rawWorkflow);
  if (!parsedWorkflow?.success) {
    await emitStepError(
      args,
      'WORKFLOW_NOT_FOUND',
      `No skill named "${slug}" is in this space. Read the space's skills with catalog.skill.search and pass one of their slugs.`,
      startTime,
      'validation',
    );
    return;
  }
  const workflow: Workflow = parsedWorkflow.data;

  const rawSuite = await readJsonDoc<unknown>(docRepo, evalSuiteDocPath(slug), spaceId);
  const parsedSuite = rawSuite === null ? null : CyberneticEvalSuiteSchema.safeParse(rawSuite);
  const evalSuites = new Map<string, CyberneticEvalSuite>();
  if (parsedSuite?.success) evalSuites.set(slug, parsedSuite.data);

  const db = getDatabase();
  const skill = await resolveSkillForWorkflow({ db, tenantId, spaceId }, slug);
  const campaign = await resolveCampaignManifestParams({ db, tenantId, spaceId }, slug);

  const ops: StagedChangeOp[] = input.ops.map((op) => ({ ...op, skillSlug: slug }));

  // The same transform ratification runs, as the source ratification will
  // apply it with: anything but an operator apply is a Coach-sourced one.
  const preview = previewProposalApply({
    workflow,
    evalSuites,
    ops,
    targetSlug: slug,
    ...(skill?.manifest ? { manifest: skill.manifest } : {}),
    ...(campaign ? { campaign } : {}),
    source: 'coach',
  });
  if (!preview.ok) {
    await emitStepError(
      args,
      preview.failureCode === 'eval_operator_owned'
        ? 'EVAL_CRITERION_PROPOSE_OPERATOR_OWNED'
        : preview.failureCode.startsWith('campaign_ref')
          ? 'EVAL_CRITERION_PROPOSE_CAMPAIGN_REF'
          : 'EVAL_CRITERION_PROPOSE_WOULD_NOT_APPLY',
      `Nothing was proposed, because ratification would refuse this change. ${preview.failureDetail}`,
      startTime,
      'validation',
      false,
      {
        failureCode: preview.failureCode,
        ...(preview.failedOpIndex !== undefined ? { failedOpIndex: preview.failedOpIndex } : {}),
        ...(preview.diagnostics ? { diagnostics: preview.diagnostics } : {}),
      },
    );
    return;
  }

  const proposalId = randomUUID();
  const now = new Date();
  const resolutionRoute = resolveProposalRoute({ targetSlug: slug, ops });
  const summary =
    ops.length === 1
      ? `Eval suite change for "${slug}": ${describeOp(ops[0]!)}`
      : `Eval suite change for "${slug}": ${String(ops.length)} criterion changes`;
  const proposal = { summary, rationale: input.why.trim(), confidence: 'medium' as const, ops };
  const preconditions = computeProposalPreconditions(
    { kind: 'eval_criterion_change', targetWorkflowSlug: slug, proposal },
    { workflow, evalSuites, manifest: skill?.manifest ?? null },
  );

  const stagedChange: StagedChange = {
    id: proposalId,
    kind: 'eval_criterion_change',
    source: 'agent_patch',
    proposedBy: agentRoleName(args.context.agentDefinition),
    status: 'proposed',
    targetWorkflowSlug: slug,
    proposal,
    evidence: { sourceSessionIds: [args.context.runId] },
    authorityLevel: 'require_operator',
    resolutionRoute,
    proposedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString(),
    coachSessionId: args.context.runId,
    rebaseState: 'clean',
    pinnedRevision: workflow.revision,
    ...(preconditions ? { preconditions } : {}),
  };

  // Every reader parses a proposal through StagedChangeSchema and skips one
  // that fails, so a shape it refuses would be written and never read.
  const storable = StagedChangeSchema.safeParse(stagedChange);
  if (!storable.success) {
    await emitStepError(
      args,
      'EVAL_CRITERION_PROPOSE_UNSTORABLE',
      `The change lowers to a proposal the proposal store cannot read back, so nothing was proposed. What fails: ${describeZodIssues(storable.error.issues)}`,
      startTime,
      'validation',
    );
    return;
  }

  await writeJsonDoc(
    docRepo,
    dirRepo,
    `${proposalDirForRoute(resolutionRoute)}/${proposalId}.json`,
    stagedChange,
    'json',
    spaceId,
    'create',
    'staged_change',
  );

  try {
    const { appendEntityEvent } = await import('@aflow/redis');
    await appendEntityEvent(args.redis, {
      tenantId,
      spaceId,
      event: {
        eventId: randomUUID(),
        eventType: 'entity.coach.proposal',
        spaceId,
        tenantId,
        timestamp: Date.now(),
        causedBySessionId: args.context.runId,
        causedByStepExecutionId: args.stepExecutionId,
        payload: {
          stagedChangeId: proposalId,
          kind: 'eval_criterion_change',
          targetSlug: slug,
          authorityLevel: 'require_operator',
          resolutionRoute,
          opCount: ops.length,
          source: 'agent_patch',
        },
        summary,
      },
    });
  } catch {
    // Best-effort: a proposal that landed is worth reporting even if the event is not.
  }

  await emitStepSuccess(
    args,
    {
      proposalId,
      slug,
      status: 'proposed',
      kind: 'eval_criterion_change',
      opCount: ops.length,
    },
    startTime,
  );
}

function describeOp(op: StagedChangeOp): string {
  if (op.op === 'eval.criterion.remove') return `remove criterion '${op.criterionId}'`;
  if (op.op === 'eval.criterion.update') return `update criterion '${op.criterionId}'`;
  if (op.op === 'eval.criterion.add') {
    const name = op.criterion['name'];
    return `add criterion${typeof name === 'string' ? ` '${name}'` : ''}`;
  }
  return op.op;
}
