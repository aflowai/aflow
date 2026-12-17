/**
 * A run serving a plan node leaves its record on the node as it ends (Plan
 * 322 D5): the run itself, and the pull request its promoted output names.
 */
import {
  appendPlanNodeMerge,
  buildWorkflowRunResult,
  createPlanNodeStore,
  createResidentScheduleStore,
  linkEndedRun,
  linkPlanNode,
  loadRunById,
  loadTaskOutputs,
  requestResidentWake,
  RUN_WAKE_SESSION_METADATA_KEY,
  type PlanNodeMerge,
  type PlanNodeMergeAppend,
  type ResidentWakeOutcome,
  type WorkflowRunDetail,
} from '@aflow/cybernetic-runtime';
import {
  PlanNodeLinkCreateSchema,
  RUN_PULL_REQUEST_URL_OUTPUT,
  SHEPHERD_SLUG,
  type ShepherdMergeOutcome,
  type TerminalRunStatus,
} from '@aflow/schemas';
import type { HarnessDeps } from './types.js';

/** The pull request the run holds, when its promoted output names one a link can carry. */
async function pullRequestOf(
  deps: HarnessDeps,
  tenantId: string,
  run: WorkflowRunDetail & { planNodeId: string },
): Promise<string | undefined> {
  const result = await buildWorkflowRunResult(
    { db: deps.db, payloadStore: deps.payloadStore },
    { tenantId, run, scope: 'partial' },
  );
  const ref = result?.output?.[RUN_PULL_REQUEST_URL_OUTPUT];
  const link = PlanNodeLinkCreateSchema.safeParse({
    nodeId: run.planNodeId,
    kind: 'pull_request',
    ref,
  });
  return link.success ? link.data.ref : undefined;
}

export async function linkEndedRunToPlanNode(
  deps: HarnessDeps,
  tenantId: string,
  run: WorkflowRunDetail,
  status: TerminalRunStatus,
): Promise<void> {
  if (run.planNodeId === undefined) return;
  const served = { ...run, planNodeId: run.planNodeId };
  const pullRequestUrl = await pullRequestOf(deps, tenantId, served);
  await linkEndedRun(
    {
      store: createPlanNodeStore(deps.db, tenantId),
      spaceId: run.spaceId,
      redis: deps.redis,
      tenantId,
    },
    {
      nodeId: run.planNodeId,
      runId: run.runId,
      slug: run.workflowSlug,
      status,
      ...(pullRequestUrl !== undefined ? { pullRequestUrl } : {}),
    },
  );
}

const SHEPHERD_MERGE_OUTCOME_TASK = 'record-merge';
const SHEPHERD_MERGE_TASKS = ['merge', 'merge-again'] as const;
const SHEPHERD_PULL_REQUEST_TASK = 'read-pr';
/** The shepherd's reads that find the publication of the head: as its commit, then as a base merge. */
const SHEPHERD_PUBLICATION_TASKS = ['read-publication', 'read-merged-publication'] as const;

/** The publication run's `run` link on its node, which the merge path writes beside the note line. */
export type PublicationRunLink = 'linked' | 'already_linked' | 'node_not_found';

export type ShepherdMergeRecord =
  | (PlanNodeMergeAppend & { publicationRun: PublicationRunLink })
  | 'not_a_shepherd_merge'
  | 'no_publication'
  | 'publication_serves_no_node';

function field(value: unknown, path: readonly string[]): unknown {
  let at = value;
  for (const key of path) {
    if (typeof at !== 'object' || at === null) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

type ShepherdMerge = Omit<PlanNodeMerge, 'publicationRunId'> & { publicationRunId?: string };

/** The merge a shepherd pass made, as its tasks recorded it, where the pass ended merged. */
async function shepherdMerge(
  deps: HarnessDeps,
  run: WorkflowRunDetail,
): Promise<ShepherdMerge | undefined> {
  const outputs = await loadTaskOutputs(run.tasks, deps.payloadStore);
  const outcome: unknown = outputs.get(SHEPHERD_MERGE_OUTCOME_TASK)?.['decision'];
  if (outcome !== ('merged' satisfies ShepherdMergeOutcome)) return undefined;
  const mergeTaskId = SHEPHERD_MERGE_TASKS.find((id) => outputs.get(id)?.['statusCode'] === 200);
  if (mergeTaskId === undefined) return undefined;
  const mergeTask = run.tasks.find((task) => task.taskId === mergeTaskId);
  const squashSha = field(outputs.get(mergeTaskId), ['data', 'sha']);
  const pullRequestNumber = field(outputs.get(SHEPHERD_PULL_REQUEST_TASK), ['data', 'number']);
  if (typeof squashSha !== 'string' || typeof pullRequestNumber !== 'number') return undefined;
  const publicationRunId = SHEPHERD_PUBLICATION_TASKS.map((id) =>
    field(outputs.get(id), ['runs', '0', 'id']),
  ).find((id): id is string => typeof id === 'string' && id.length > 0);
  return {
    pullRequestNumber,
    mergedAt: mergeTask?.completedAt ?? new Date(),
    squashSha,
    shepherdRunId: run.runId,
    ...(publicationRunId !== undefined ? { publicationRunId } : {}),
  };
}

/**
 * A Local PR Shepherd pass that merged a publication's pull request records
 * the merge on the node the publication serves: one line appended to its
 * note, and the publication run linked as a `run` link. The run is linked
 * whatever the note write returns, so a node whose line the resident close
 * wrote first still gets the run. A pass that found no publication, or a
 * publication that serves no node, writes nothing.
 */
export async function recordShepherdMergeOnPlanNode(
  deps: HarnessDeps,
  tenantId: string,
  run: WorkflowRunDetail,
): Promise<ShepherdMergeRecord> {
  if (run.workflowSlug !== SHEPHERD_SLUG) return 'not_a_shepherd_merge';
  const merge = await shepherdMerge(deps, run);
  if (merge === undefined) return 'not_a_shepherd_merge';
  const { publicationRunId } = merge;
  if (publicationRunId === undefined) return 'no_publication';
  const publication = await loadRunById(deps.db, tenantId, run.spaceId, publicationRunId);
  if (publication === null) return 'no_publication';
  if (publication.planNodeId === undefined) return 'publication_serves_no_node';
  const ctx = {
    store: createPlanNodeStore(deps.db, tenantId),
    spaceId: run.spaceId,
    redis: deps.redis,
    tenantId,
    actorKind: 'agent' as const,
  };
  const note = await appendPlanNodeMerge(ctx, publication.planNodeId, {
    ...merge,
    publicationRunId,
  });
  const linked = await linkPlanNode(ctx, {
    nodeId: publication.planNodeId,
    kind: 'run',
    ref: publicationRunId,
    label: `${publication.workflowSlug} ${publication.status}`,
  });
  const publicationRun: PublicationRunLink = linked.ok
    ? 'linked'
    : linked.code === 'PLAN_NODE_LINK_EXISTS'
      ? 'already_linked'
      : 'node_not_found';
  return { ...note, publicationRun };
}

/**
 * A run a wake started for a node ended: wake the space's resident to act on
 * it, or mark the space pending for the wake in flight (Plan 331 D4). A run
 * a conversation started is that conversation's to answer, and wakes nothing.
 */
export async function wakeResidentOnRunEnd(
  deps: HarnessDeps,
  tenantId: string,
  run: WorkflowRunDetail,
): Promise<ResidentWakeOutcome | 'not_a_wake_run'> {
  const metadata = (run.metadata ?? {}) as Record<string, unknown>;
  if (run.planNodeId === undefined || typeof metadata[RUN_WAKE_SESSION_METADATA_KEY] !== 'string') {
    return 'not_a_wake_run';
  }
  return requestResidentWake(
    { redis: deps.redis, schedules: createResidentScheduleStore(deps.db) },
    { tenantId, spaceId: run.spaceId, cause: 'run_ended' },
  );
}
