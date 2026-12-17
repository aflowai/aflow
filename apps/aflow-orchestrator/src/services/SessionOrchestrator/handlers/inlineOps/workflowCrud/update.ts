import { randomUUID } from 'node:crypto';
import { getDatabase, workflowDocPath } from '@aflow/database';
import type {
  CyberneticEvalSuite,
  Workflow,
  WorkflowPatchInput,
  WorkflowPatchOutput,
  StagedChange,
  StagedChangeOp,
  SkillManifest,
} from '@aflow/schemas';
import {
  agentRoleName,
  CyberneticEvalSuiteSchema,
  StagedChangeSchema,
  WorkflowSchema,
} from '@aflow/schemas';
import { applyJsonPatch, JsonPatchError } from '@aflow/lib';
import {
  runWorkflowProposalValidations,
  isProposalReadinessSafe,
  proposalReadinessWarningCount,
  proposalReadinessBlockerCount,
  loadProposalValidationSnapshot,
  computeProposalPreconditions,
  resolveProposalRoute,
  listActiveRuns,
  resolveSkillForWorkflow,
  describeZodIssues,
  findDanglingCampaignRefCriteria,
  previewProposalApply,
  applyManifestOps,
  type SkillCampaignManifestParams,
} from '@aflow/cybernetic-runtime';
import {
  convertWorkflowPatchToStagedOps,
  convertManifestPatchToStagedOps,
  isManifestPatchOp,
  type ManifestPatchDoc,
} from '../workflowPatchToStagedOps.js';
import { evalSuiteDocPath } from '../evalCriterionPropose.js';
import { recomposeTaskOp } from '../recomposeTask.js';
import type { InlineHandlerArgs } from '../types.js';
import { emitStepSuccess, emitStepError } from '../helpers.js';
import { requireSpaceId } from '../spaceScope.js';
import { getRepos, readJsonDoc, writeJsonDoc } from './shared.js';
import { patchTouchesDefinition, patchTouchesMetadata, resolveTaskIdPaths } from './validators.js';

export async function handleWorkflowPatch(
  args: InlineHandlerArgs,
  input: WorkflowPatchInput,
  startTime: number,
): Promise<void> {
  const spaceId = requireSpaceId(args.context);
  const { docRepo, dirRepo } = getRepos(args.context.tenantId);

  const slug = input.slug;

  const existing = await readJsonDoc<Workflow>(docRepo, workflowDocPath(slug), spaceId);
  if (!existing) {
    await emitStepError(
      args,
      'WORKFLOW_NOT_FOUND',
      `No workflow found with slug "${slug}".`,
      startTime,
      'validation',
    );
    return;
  }

  if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
    await emitStepError(
      args,
      'WORKFLOW_REVISION_CONFLICT',
      `Expected revision ${String(input.expectedRevision)} but current is ${String(existing.revision)}. Reload and retry.`,
      startTime,
      'validation',
    );
    return;
  }

  // The input arrives as the call sent it, and a recompose-only call may send no operations.
  const sent = (input as { operations?: WorkflowPatchInput['operations'] }).operations ?? [];
  const operations = resolveTaskIdPaths(sent, existing.tasks);

  // `/goal` + `/campaign/...` paths target the manifest, not the workflow doc.
  // Partition so the workflow patch never sees them (it would fail to resolve
  // a path that isn't on the workflow), and lower them to manifest ops below.
  const manifestRfcOps = operations.filter(isManifestPatchOp);
  let workflowRfcOps = operations.filter((op) => !isManifestPatchOp(op));

  // A recomposed task is lowered against the workflow the other ops leave, so
  // a port those ops add is one it may consume. It then joins them as one op.
  if (input.recompose) {
    let rewired: Workflow;
    try {
      rewired = applyJsonPatch<Workflow>(existing, workflowRfcOps);
    } catch (err) {
      await emitStepError(
        args,
        'WORKFLOW_PATCH_INVALID',
        patchFailure(err),
        startTime,
        'validation',
      );
      return;
    }
    const recomposed = recomposeTaskOp(input.recompose.task, rewired);
    if (!recomposed.ok) {
      await emitStepError(
        args,
        'WORKFLOW_RECOMPOSE_INVALID',
        recomposed.reason,
        startTime,
        'validation',
      );
      return;
    }
    workflowRfcOps = [...workflowRfcOps, recomposed.op];
  }

  const allOps = [...workflowRfcOps, ...manifestRfcOps];
  if (allOps.length === 0) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_INVALID',
      'The patch holds no change. Pass operations, recompose, or both.',
      startTime,
      'validation',
    );
    return;
  }

  const touchesDef = patchTouchesDefinition(allOps);
  if (touchesDef && patchTouchesMetadata(allOps)) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_MIXED',
      'A single patch may not mix metadata (status, budget, name, description, assignedAgent, taskAssignments) with definition fields (tasks, outcomes, iteration, stateVariables, activation, origin). Split into two separate workflow.manage.patch calls.',
      startTime,
      'validation',
    );
    return;
  }

  if (!touchesDef) {
    await applyMetadataPatch(args, input, existing, allOps, startTime);
    return;
  }

  // ------------------------------------------------------------------------
  // Definition-touching patches go through the proposal pipeline.
  //
  // The whole patch is applied to a copy, its derived contracts are derived
  // again, and the copy is validated as a run start validates it. The result
  // is lowered to typed StagedChangeOps and persisted as a
  // `workflow_refinement` proposal with `source: 'agent_patch'`, which the
  // operator ratifies.
  // ------------------------------------------------------------------------

  const skill = await resolveSkillForWorkflow(
    { db: getDatabase(), tenantId: args.context.tenantId, spaceId },
    slug,
  );

  // Goal/campaign edits lower to manifest ops against the live manifest.
  const manifest: SkillManifest | null =
    manifestRfcOps.length > 0 ? (skill?.manifest ?? null) : null;
  if (manifestRfcOps.length > 0 && !manifest) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_UNSUPPORTED',
      `Cannot patch /goal or /campaign — no skill manifest is associated with workflow "${slug}".`,
      startTime,
      'validation',
    );
    return;
  }

  const manifestConversion = manifest
    ? convertManifestPatchToStagedOps(manifestRfcOps, {
        goal: manifest.goal,
        ...(manifest.campaign ? { campaign: manifest.campaign } : {}),
      } satisfies ManifestPatchDoc)
    : { ops: [] as StagedChangeOp[], unsupported: [] as string[] };
  if (manifestConversion.unsupported.length > 0) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_UNSUPPORTED',
      `One or more goal or campaign ops cannot be expressed as a workflow_refinement proposal:\n${manifestConversion.unsupported.join('\n')}`,
      startTime,
      'validation',
    );
    return;
  }

  // The patch is validated against the manifest it leaves, as ratification
  // validates it. A patch that drops a campaign contract and the bindings that
  // read it is one repair, checked as one.
  let campaign: SkillCampaignManifestParams | undefined = skill
    ? { contract: skill.manifest.campaign, goal: skill.manifest.goal }
    : undefined;
  if (manifest && manifestConversion.ops.length > 0) {
    const edited = applyManifestOps(manifest, manifestConversion.ops);
    if (!edited.ok) {
      await emitStepError(
        args,
        'WORKFLOW_PATCH_INVALID',
        `The goal or campaign edits cannot be applied: ${edited.failureDetail}`,
        startTime,
        'validation',
      );
      return;
    }
    campaign = { contract: edited.manifest.campaign, goal: edited.manifest.goal };
  }

  const outcome = convertWorkflowPatchToStagedOps(
    workflowRfcOps,
    existing,
    campaign ? { campaign } : {},
  );
  if (!outcome.ok) {
    await emitStepError(
      args,
      outcome.code,
      outcome.reason,
      startTime,
      'validation',
      false,
      outcome.diagnostics ? { diagnostics: outcome.diagnostics } : undefined,
    );
    return;
  }

  // A goal or contract edit is checked against the eval suite at ratification.
  // A criterion reading a campaign field the edited contract does not declare
  // would fail it, so the proposal carries that criterion's removal, where the
  // operator sees it beside the field change. An operator-authored criterion
  // is theirs to change, so the patch is refused instead.
  const evalSuites = new Map<string, CyberneticEvalSuite>();
  const carriedEvalOps: StagedChangeOp[] = [];
  if (manifestConversion.ops.length > 0) {
    const rawSuite = await readJsonDoc<unknown>(docRepo, evalSuiteDocPath(slug), spaceId);
    const suite = rawSuite === null ? null : CyberneticEvalSuiteSchema.safeParse(rawSuite);
    if (suite?.success) {
      evalSuites.set(slug, suite.data);
      const editedContract = campaign?.contract;
      const dangling = findDanglingCampaignRefCriteria(
        editedContract && Object.keys(editedContract.fields).length > 0
          ? editedContract
          : undefined,
        suite.data,
      );
      const operatorOwned = dangling.filter((c) => c.operatorOwned);
      if (operatorOwned.length > 0) {
        await emitStepError(
          args,
          'WORKFLOW_PATCH_EVAL_CRITERION_READS_FIELD',
          `The patch leaves operator-authored eval criteria in ${evalSuiteDocPath(slug)} reading campaign fields the contract would no longer declare: ${operatorOwned
            .map((c) => `'${c.name}' reads ${c.fields.map((f) => `"${f}"`).join(', ')}`)
            .join(
              '; ',
            )}. Ask the operator to remove or retarget those criteria, or keep the fields, then patch again.`,
          startTime,
          'validation',
        );
        return;
      }
      for (const c of dangling) {
        carriedEvalOps.push({
          op: 'eval.criterion.remove',
          skillSlug: slug,
          criterionId: c.name,
          rationale: `Reads campaign field ${c.fields.map((f) => `"${f}"`).join(', ')}, which the campaign contract would no longer declare.`,
        });
      }
    }
  }

  const conversion = { ops: [...outcome.ops, ...manifestConversion.ops, ...carriedEvalOps] };
  const carriedEvalCriterionRemovals: NonNullable<
    WorkflowPatchOutput['carriedEvalCriterionRemovals']
  > = carriedEvalOps.flatMap((op) => (op.op === 'eval.criterion.remove' ? [op.criterionId] : []));
  if (manifestConversion.ops.length > 0) {
    // Run the transform ratification runs, over every op it would apply, so a
    // goal or contract edit that it would refuse is refused now, with the same
    // reason. A contract edit and the workflow edits that stop reading the
    // field are one repair, checked as one.
    const preview = previewProposalApply({
      workflow: existing,
      evalSuites,
      ops: conversion.ops,
      targetSlug: slug,
      ...(manifest ? { manifest } : {}),
      ...(campaign ? { campaign } : {}),
      source: 'coach',
    });
    if (!preview.ok) {
      await emitStepError(
        args,
        'WORKFLOW_PATCH_WOULD_NOT_APPLY',
        `Nothing was proposed, because ratification would refuse this patch. ${preview.failureDetail}`,
        startTime,
        'validation',
        false,
        preview.diagnostics ? { diagnostics: preview.diagnostics } : undefined,
      );
      return;
    }
  }
  if (conversion.ops.length === 0) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_INVALID',
      'The patched workflow is the same as the stored one, so there is nothing to propose.',
      startTime,
      'validation',
    );
    return;
  }

  // Run the validation runner against the proposed final state. The runner
  // never throws; results land on `proposal.validations` for the operator's
  // proposal card to render as a checklist.
  const db = getDatabase();
  const snapshot = await loadProposalValidationSnapshot({
    db,
    tenantId: args.context.tenantId,
    spaceId,
  });
  const validations = runWorkflowProposalValidations(
    { ...outcome.workflow, tasks: outcome.materializedTasks },
    snapshot,
    campaign,
  );

  // Active-run advisory for the agent, in the patch result. The proposal's
  // reason stays the agent's own words.
  let activeRunWarning: string | undefined;
  {
    const activeRuns = await listActiveRuns(db, args.context.tenantId, spaceId, {
      limit: 1,
    });
    if (activeRuns.length > 0) {
      const activeRun = activeRuns[0]!;
      activeRunWarning = `Note: active run ${activeRun.runId} still uses revision ${String(existing.revision)}.`;
    }
  }

  const now = new Date().toISOString();
  const proposalId = randomUUID();
  const resolutionRoute = resolveProposalRoute({
    targetSlug: slug,
    ops: conversion.ops,
  });
  // computeProposalPreconditions only inspects `ops` for subtree hashing —
  // summary/rationale/confidence are dummy passthroughs to satisfy the
  // typed proposal shape.
  const proposalShape = {
    kind: 'workflow_refinement' as const,
    targetWorkflowSlug: slug,
    proposal: {
      summary: '',
      rationale: '',
      confidence: 'medium' as const,
      ops: conversion.ops,
    },
  };
  const preconditions = computeProposalPreconditions(proposalShape, {
    workflow: existing,
    evalSuites,
    manifest,
  });

  const overallSafe = isProposalReadinessSafe(validations);

  const stagedChange: StagedChange = {
    id: proposalId,
    kind: 'workflow_refinement',
    source: 'agent_patch',
    proposedBy: agentRoleName(args.context.agentDefinition),
    status: 'proposed',
    targetWorkflowSlug: slug,
    proposal: {
      summary: `Agent-initiated patch (${String(conversion.ops.length)} op(s)) for "${slug}"`,
      // The reason as the agent wrote it. The checks show on the card as validations.
      rationale: input.why.trim(),
      confidence: 'medium',
      ops: conversion.ops,
      validations,
    },
    evidence: {
      sourceSessionIds: [args.context.runId],
    },
    authorityLevel: 'require_operator',
    resolutionRoute,
    proposedAt: now,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    coachSessionId: args.context.runId,
    rebaseState: 'clean',
    pinnedRevision: existing.revision,
    preconditions,
  };

  // The store reads a proposal back through StagedChangeSchema, so a shape it
  // refuses is refused here: written, it would return an id nothing can read.
  const storable = StagedChangeSchema.safeParse(stagedChange);
  if (!storable.success) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_UNSTORABLE',
      `The patch lowers to a proposal the proposal store cannot read back, so nothing was proposed. What fails: ${describeZodIssues(storable.error.issues)}`,
      startTime,
      'validation',
    );
    return;
  }

  const proposalDir =
    resolutionRoute === 'platform_issue' ? '/coach/platform-issues' : '/coach/staged';
  await writeJsonDoc(
    docRepo,
    dirRepo,
    `${proposalDir}/${proposalId}.json`,
    stagedChange,
    'json',
    spaceId,
    'create',
    'staged_change',
  );

  // Best-effort entity event so the proposal surfaces on the Coach board.
  try {
    const { appendEntityEvent } = await import('@aflow/redis');
    await appendEntityEvent(args.redis, {
      tenantId: args.context.tenantId,
      spaceId,
      event: {
        eventId: randomUUID(),
        eventType: 'entity.coach.proposal',
        spaceId,
        tenantId: args.context.tenantId,
        timestamp: Date.now(),
        causedBySessionId: args.context.runId,
        causedByStepExecutionId: args.stepExecutionId,
        payload: {
          stagedChangeId: proposalId,
          targetSlug: slug,
          authorityLevel: 'require_operator',
          resolutionRoute,
          confidence: 'medium',
          opCount: conversion.ops.length,
          source: 'agent_patch',
          overallSafe,
        },
        summary: `Agent proposed ${String(conversion.ops.length)} change(s) to workflow "${slug}" (route: ${resolutionRoute}, overallSafe: ${String(overallSafe)})`,
      },
    });
  } catch {
    // Best-effort event emission; missing event must not fail the proposal.
  }

  await emitStepSuccess(
    args,
    {
      proposalId,
      slug,
      status: 'proposed',
      kind: 'workflow_refinement',
      opCount: conversion.ops.length,
      validations: {
        overallSafe,
        contractStatus: validations.contract.status,
        blockerCount: proposalReadinessBlockerCount(validations),
        warningCount: proposalReadinessWarningCount(validations),
      },
      ...(activeRunWarning ? { warning: activeRunWarning } : {}),
      ...(carriedEvalCriterionRemovals.length > 0 ? { carriedEvalCriterionRemovals } : {}),
    },
    startTime,
  );
}

function patchFailure(err: unknown): string {
  return err instanceof JsonPatchError
    ? `Patch failed: ${err.message}` +
        (err.opPath ? ` (op ${String(err.opIndex ?? '?')} at ${err.opPath})` : '')
    : err instanceof Error
      ? err.message
      : String(err);
}

/**
 * A metadata-only patch (status, budget, name, description, assignments)
 * applies at once at the same revision. It persists the AUTHORED tasks, never
 * a re-materialized form: that would drift the stored definition from the
 * pinned run-start snapshot, and run.start hard-fails a bundle or cloned skill.
 */
async function applyMetadataPatch(
  args: InlineHandlerArgs,
  input: WorkflowPatchInput,
  existing: Workflow,
  operations: WorkflowPatchInput['operations'],
  startTime: number,
): Promise<void> {
  const spaceId = requireSpaceId(args.context);
  const { docRepo, dirRepo } = getRepos(args.context.tenantId);
  const slug = input.slug;

  let patched: Workflow;
  try {
    patched = applyJsonPatch<Workflow>(existing, operations);
  } catch (err) {
    await emitStepError(args, 'WORKFLOW_PATCH_INVALID', patchFailure(err), startTime, 'validation');
    return;
  }

  const patchedParse = WorkflowSchema.safeParse(patched);
  if (!patchedParse.success) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_INVALID',
      `Patched workflow fails schema validation: ${patchedParse.error.message}`,
      startTime,
      'validation',
    );
    return;
  }
  const validatedPatched = patchedParse.data;

  if (validatedPatched.slug !== existing.slug || validatedPatched.id !== existing.id) {
    await emitStepError(
      args,
      'WORKFLOW_PATCH_INVALID',
      'Patch may not change the workflow slug or id: they are fixed once the workflow exists.',
      startTime,
      'validation',
    );
    return;
  }

  if (validatedPatched.status === 'approved' && existing.status !== 'approved') {
    await emitStepError(
      args,
      'WORKFLOW_APPROVAL_IS_OPERATOR',
      `Approving "${slug}" is the operator's decision, not a patch: it makes the workflow runnable. Ask the operator to approve it from the skill's page. Moving a workflow out of approved (to draft, completed or abandoned) is a patch.`,
      startTime,
      'permission',
      false,
    );
    return;
  }

  const updated: Workflow = {
    ...validatedPatched,
    revision: existing.revision,
    updatedAt: new Date().toISOString(),
    createdAt: existing.createdAt,
  };

  await writeJsonDoc(
    docRepo,
    dirRepo,
    workflowDocPath(slug),
    updated,
    'json',
    spaceId,
    'overwrite',
    'workflow_overview',
  );

  const activeRuns = await listActiveRuns(getDatabase(), args.context.tenantId, spaceId, {
    limit: 1,
  });
  const activeRun = activeRuns[0];

  const result: Record<string, unknown> = {
    id: updated.id,
    slug,
    revision: updated.revision,
    status: updated.status,
    applied: operations.map((op) => ({ op: op.op, path: op.path })),
    why: input.why.trim(),
  };
  if (activeRun) {
    result['warning'] =
      `Note: active run ${activeRun.runId} still uses revision ${String(existing.revision)}. ` +
      `This patch applies to future runs.`;
  }

  await emitStepSuccess(args, result, startTime);
}
