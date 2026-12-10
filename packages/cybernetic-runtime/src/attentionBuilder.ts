import { eq, sql, and, isNull } from 'drizzle-orm';
import type {
  AppletActor,
  AppletAttention,
  AppletInstanceStatus,
  AppletStateVersion,
  CyberneticEvalSuite,
  TenantId,
  SkillDiagnostic,
} from '@aflow/schemas';
import { CyberneticEvalSuiteSchema } from '@aflow/schemas';
import {
  type Database,
  createAppletPersistence,
  createMemoryDocRepository,
  createTenantContext,
  withTenantSchema,
  memoryDocs,
} from '@aflow/database';
import { projectAppletAttention, type AppletInstanceListItem } from '@aflow/applet-runtime';
import { isPlatformSkillId } from '@aflow/platform-artifacts';
import type { Redis } from 'ioredis';
import { getCyberneticLogger } from './logger.js';
import { listSkillsForSpace, type ResolvedSkill } from './skill.js';
import { resolveUserLabels } from './userLabels.js';
import {
  cachedOrRecomputeValidity,
  renderCampaignRefRefusal,
  renderSkillDiagnostics,
  validateCampaignParameterization,
} from './skillValidity/skillValidity.js';
import {
  listActiveRunsWithLiveness,
  readPendingRunAttention,
  type PendingRunAttention,
} from './ledger.js';
import { getAttentionCache, setAttentionCache } from './attentionCache.js';
import { cyberneticHookSafe } from './hookSafe.js';
import { deriveRunLivenessFromCounts } from './scheduling/runLiveness.js';
import {
  loadActivePlanTree,
  placeInPlan,
  renderPlanWithWork,
  type PlanAttention,
  type PlanPlacement,
  type PlanWorkLine,
} from './plan/attention.js';
import { createPlanNodeStore } from './plan/store.js';
import { isReadersWork } from './conversationOwnership.js';
import {
  readWaitingGates,
  renderWaitingOnPerson,
  waitingOnPersonFrom,
  type WaitingOnPerson,
} from './waitingOnPerson.js';
import {
  countPendingAnomalies,
  loadAnomalyDetails,
  type PendingAnomalyDetail,
} from './attentionAnomalies.js';
import {
  ATTENTION_ITEM_SURFACE_LIMIT,
  pendingAttentionFor,
  summarizePendingAttention,
  type PendingAttention,
  type PendingAttentionItemSummary,
} from './pendingAttention.js';

// ============================================================================
// Types
// ============================================================================

export interface ActiveWorkflowRunSummary {
  slug: string;
  runId: string;
  status: 'running' | 'paused';
  /** 104d Phase 0: derived liveness (executing, waiting_for_input, stalled, idle). */
  liveness: string;
  startedAt: string;
  tasksSummary: string;
  /** The plan node the run serves (Plan 322 D5), and that node's root. */
  plan?: PlanPlacement;
  /** The conversation that drove the run (`workflow_runs.session_id`). */
  sessionId?: string;
  /** `sessionId` names a Helmsman conversation that still owns the run; otherwise it is everyone's. */
  drivenByLiveConversation: boolean;
}

/** Who reads the block: its session, and the plan roots its conversation has taken up (`loadConversationPlanRoots`). */
export interface AttentionConversation {
  sessionId: string;
  planRootIds: readonly string[];
}

export interface ActiveAppletLastAction {
  name: string;
  actorDisplay: string;
  at: string;
}

/** §4.13 tier 2 — one active instance, one line. Fields are declared, never inferred. */
export interface ActiveAppletSummary {
  appletKey: string;
  instanceId: string;
  status: AppletInstanceStatus;
  stateVersion: AppletStateVersion;
  updatedAt: string;
  /** Reads of the declared attentionProjection pointers; absent → the generic line. */
  attention?: AppletAttention;
  lastAction?: ActiveAppletLastAction;
}

export interface RecentEvalResult {
  procedureSlug: string;
  verdict: string;
  overall: number;
}

export interface PendingProposalDetail {
  id: string;
  kind: string;
  summary: string;
  confidence: string;
  targetWorkflowSlug?: string;
  proposedAt: string;
  resolutionRoute: 'tenant_ratification' | 'platform_issue';
  authorityLevel: 'auto_apply' | 'stage_for_review' | 'require_operator';
  issueCategory?: string;
  lastRatificationError?: {
    reason: string;
    op: string;
    detail: string;
    at: string;
  };
}

export interface SkillAttentionEntry {
  /** Skill slug — joins with `SpaceContext.skills[*].slug`. */
  slug: string;
  /** Total recorded runs in this space. Only emitted when > 0. */
  usageCount: number;
}

/**
 * Quality flag on a schema-valid skill that the Coach should consider
 * refining. Distinct from `DegradedSkillEntry` — these skills *run*, but
 * their workflow JSON is underspecified relative to current authoring
 * standards (e.g. tasks reference external APIs in goal prose but declare
 * no `context.capabilities`).
 *
 *   - `no_capability_declarations`: no task in the workflow has a
 *     `context.capabilities` block. Strong signal of a pre-cybernetic
 *     skill that hasn't been compiled to the structured surface yet.
 *     Coach can propose `update_task_context_spec` ops to add grants.
 */
export interface SkillQualityFlag {
  slug: string;
  issue: 'no_capability_declarations';
  /** Task IDs implicated by the issue (often "all"), capped for readability. */
  taskIds: string[];
}

export interface DegradedSkillEntry {
  slug: string;
  /** Rendered headline of the blocking diagnostics (the full set is on the verdict). */
  validationError: string;
}

export interface HelmsmanAttentionContext {
  /** The space's open plan tree (Plan 322 D4) — read before anything else. */
  activePlan?: PlanAttention;
  /** What waits on a person, to point at (Plan 338 D2). Not consumed: an item shows until it resolves. */
  waitingOnPerson?: WaitingOnPerson;
  activeWorkflowRuns: ActiveWorkflowRunSummary[];
  pendingAttention?: PendingAttention;
  /** Active applet instances, last action first, capped; ended/archived never appear. */
  activeApplets?: ActiveAppletSummary[];
  /** Uncapped active count — drives the overflow pointer at `ui.applet.list`. */
  activeAppletsTotal?: number;
  /** Count of tenant-ratifiable pending proposals (excludes platform issues). */
  pendingProposals: number;
  pendingPlatformIssues: number;
  pendingAnomalies: number;
  pendingPatternFlags: number;
  recentEvalResults?: RecentEvalResult[];
  /** Pending tenant-ratifiable proposals with summaries (for supervisory mode review) */
  pendingProposalDetails?: PendingProposalDetail[];
  platformIssueDetails?: PendingProposalDetail[];
  /** Pending anomaly reports (for supervisory review) */
  pendingAnomalyDetails?: PendingAnomalyDetail[];
  /** 104b: skills in the space (from SkillManifest + SkillProjection). */
  skills?: SkillAttentionEntry[];
  degradedSkills?: DegradedSkillEntry[];
  /**
   * Schema-valid skills that fall short of current authoring standards
   * and could benefit from Coach review (e.g. tasks with no declared
   * `context.capabilities`). The Helmsman uses this to suggest "let's
   * have the Coach review this skill" when the operator activates or
   * asks about one of them.
   */
  skillQualityFlags?: SkillQualityFlag[];
}

// ============================================================================
// Internal query helpers
// ============================================================================

/**
 * Format an ISO timestamp as a human-readable relative time (e.g., "2h ago", "3d ago").
 */
function formatTimeAgo(isoTimestamp: string): string {
  const then = new Date(isoTimestamp).getTime();
  const now = Date.now();
  const diffMs = now - then;

  if (diffMs < 0) return 'just now';

  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${String(minutes)}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h ago`;

  const days = Math.floor(hours / 24);
  return `${String(days)}d ago`;
}

interface StagedChangeDoc {
  kind?: string;
  id?: string;
  status?: string;
  summary?: string;
  confidence?: string;
  targetWorkflowSlug?: string;
  proposedAt?: string;
  resolutionRoute?: 'tenant_ratification' | 'platform_issue';
  authorityLevel?: 'auto_apply' | 'stage_for_review' | 'require_operator';
  proposal?: { summary?: string; confidence?: string };
  evidence?: { diagnosis?: { issueCategory?: string } };
  lastRatificationError?: { reason?: string; op?: string; detail?: string; at?: string };
}

/**
 * Query active workflow runs with liveness from the relational tables.
 *
 * 104d Phase 1a: single bounded query replaces the Phase 0 N+1 pattern
 * that called `loadRunById()` per active run.
 */
async function queryActiveWorkflowRuns(
  db: Database,
  tenantId: string,
  spaceId: string,
): Promise<Array<ActiveWorkflowRunSummary & { planNodeId?: string }>> {
  const runs = await listActiveRunsWithLiveness(db, tenantId, spaceId, { limit: 50 });

  return runs.map((run) => {
    const liveness = deriveRunLivenessFromCounts({
      status: run.status,
      startedAt: run.startedAt,
      schedulerCursorAt: run.schedulerCursorAt,
      liveTasks: run.liveTasks,
      scheduledTasks: run.scheduledTasks,
      pausedTasks: run.pausedTasks,
      succeededTasks: run.succeededTasks,
      totalTasks: run.totalTasks,
    });

    return {
      slug: run.workflowSlug,
      runId: run.runId,
      status: run.status as 'running' | 'paused',
      liveness,
      startedAt: run.startedAt.toISOString(),
      tasksSummary:
        run.totalTasks > 0
          ? `${String(run.succeededTasks)}/${String(run.totalTasks)} tasks complete`
          : 'in progress',
      ...(run.sessionId !== null ? { sessionId: run.sessionId } : {}),
      drivenByLiveConversation: run.drivenByLiveConversation,
      ...(run.planNodeId !== undefined ? { planNodeId: run.planNodeId } : {}),
    };
  });
}

/**
 * Hard cap on the Active-applets attention section — one line each plus an
 * overflow pointer, so a space full of live instances never floods the turn.
 */
const ACTIVE_APPLET_SURFACE_LIMIT = 8;

/**
 * The active-run list is deliberately NOT capped.
 *
 * Capping it looked right — every sibling list here caps, and 50 rows is ~1,500
 * tokens in the uncached block. It is wrong because the overflow pointer has
 * nowhere to point: `workflow.run.list_attention` returns only
 * completed/paused/failed/cancelled events, a RUNNING run has no such row, and
 * no operation lists them. Hiding rows past a cap would lose those run ids for
 * good rather than deferring them. It can cap when an active-run listing op
 * exists.
 *
 * What a block leaves out it counts, and only where the id is readable
 * elsewhere: a run under a plan root the conversation has not taken up, which
 * `plan.node.get` on its node lists, and a run serving no node that another
 * live conversation owns, which that conversation's block lists and
 * `workflow.run.detail` reads by the id the operator gives. A run serving no
 * node that no live conversation owns — started from the web UI, through
 * `run_operation`, or by a conversation that has since ended — has no other
 * place to be found, so every conversation lists it, with its items
 * (`isReadersWork`).
 */

function appletActorDisplay(actor: AppletActor, labels: ReadonlyMap<string, string>): string {
  if (actor.kind === 'agent') return actor.displayName ?? actor.agentRole;
  if (actor.userId === null) return actor.displayName ?? 'unknown';
  return labels.get(actor.userId) ?? actor.displayName ?? actor.userId;
}

/**
 * Map list items onto attention summaries. Re-applies the active-only filter
 * and the cap even though the query already bounds both — a line about an
 * ended game reads as authoritative (§4.13), so the invariant is enforced at
 * the derivation too, where it is unit-testable.
 */
export function deriveActiveAppletSummaries(
  items: readonly AppletInstanceListItem[],
  labels: ReadonlyMap<string, string>,
): ActiveAppletSummary[] {
  return items
    .filter((item) => item.instance.status === 'active')
    .slice(0, ACTIVE_APPLET_SURFACE_LIMIT)
    .map((item) => {
      const attention = projectAppletAttention(item.state, item.definition.attentionProjection);
      const receipt = item.lastReceipt;
      return {
        appletKey: item.instance.appletKey,
        instanceId: item.instance.instanceId,
        status: item.instance.status,
        stateVersion: item.stateVersion,
        updatedAt: item.instance.updatedAt,
        ...(attention !== undefined ? { attention } : {}),
        ...(receipt !== undefined
          ? {
              lastAction: {
                name: receipt.name,
                actorDisplay: appletActorDisplay(receipt.actor, labels),
                at: receipt.at,
              },
            }
          : {}),
      };
    });
}

async function queryActiveApplets(
  db: Database,
  tenantId: string,
  spaceId: string,
): Promise<{ applets: ActiveAppletSummary[]; total: number }> {
  const persistence = createAppletPersistence(db, createTenantContext(tenantId as TenantId));
  // listInstances orders by most recently touched, and every committed action
  // touches the instance row — so this is already last-action-desc.
  const { items, total } = await persistence.transact(async (tx) =>
    tx.listInstances({
      spaceId,
      status: 'active',
      limit: ACTIVE_APPLET_SURFACE_LIMIT,
      offset: 0,
    }),
  );
  const userIds = items.flatMap((item) => {
    const actor = item.lastReceipt?.actor;
    return actor?.kind === 'user' && actor.userId !== null ? [actor.userId] : [];
  });
  const labels = await resolveUserLabels(db, userIds);
  return { applets: deriveActiveAppletSummaries(items, labels), total };
}

/**
 * Count staged changes filtered by kind (e.g., 'pattern_flag').
 * Reads inline content of staged docs and filters by the `kind` field.
 * Only counts proposals still in `proposed` status — ratified/rejected/expired
 * proposals remain in /coach/staged/ as historical records and must not be
 * counted as pending.
 */
async function countStagedByKind(
  db: Database,
  tenantId: string,
  spaceId: string,
  kind: string,
): Promise<number> {
  const tenantContext = createTenantContext(tenantId as TenantId);

  const stagedRows = await withTenantSchema(db, tenantContext, async (tx) =>
    tx
      .select({ inlineContent: memoryDocs.inlineContent })
      .from(memoryDocs)
      .where(
        and(
          eq(memoryDocs.spaceId, spaceId),
          sql`${memoryDocs.path} LIKE '/coach/staged/%'`,
          isNull(memoryDocs.deletedAt),
        ),
      )
      .limit(200),
  );

  let count = 0;
  for (const row of stagedRows) {
    if (!row.inlineContent) continue;
    try {
      const doc = JSON.parse(row.inlineContent) as StagedChangeDoc;
      if (doc.status !== 'proposed') continue;
      if (doc.kind === kind) count++;
    } catch {
      // Skip malformed docs
    }
  }

  return count;
}

async function countPendingProposalsByRoute(
  db: Database,
  tenantId: string,
  spaceId: string,
): Promise<{ tenant: number; platform: number }> {
  const tenantContext = createTenantContext(tenantId as TenantId);

  const stagedRows = await withTenantSchema(db, tenantContext, async (tx) =>
    tx
      .select({ path: memoryDocs.path, inlineContent: memoryDocs.inlineContent })
      .from(memoryDocs)
      .where(
        and(
          eq(memoryDocs.spaceId, spaceId),
          sql`(${memoryDocs.path} LIKE '/coach/staged/%' OR ${memoryDocs.path} LIKE '/coach/platform-issues/%')`,
          isNull(memoryDocs.deletedAt),
        ),
      )
      .limit(500),
  );

  let tenant = 0;
  let platform = 0;
  for (const row of stagedRows) {
    if (!row.inlineContent) continue;
    try {
      const doc = JSON.parse(row.inlineContent) as StagedChangeDoc;
      if (doc.status !== 'proposed') continue;
      const route =
        doc.resolutionRoute ??
        (row.path.startsWith('/coach/platform-issues/') ? 'platform_issue' : 'tenant_ratification');
      if (route === 'platform_issue') platform++;
      else tenant++;
    } catch {
      // Skip malformed docs
    }
  }

  return { tenant, platform };
}

async function loadProposalDetailsByRoute(
  db: Database,
  tenantId: string,
  spaceId: string,
  limitPerRoute: number,
): Promise<{ tenant: PendingProposalDetail[]; platform: PendingProposalDetail[] }> {
  const tenantContext = createTenantContext(tenantId as TenantId);

  const rows = await withTenantSchema(db, tenantContext, async (tx) =>
    tx
      .select({
        path: memoryDocs.path,
        inlineContent: memoryDocs.inlineContent,
      })
      .from(memoryDocs)
      .where(
        and(
          eq(memoryDocs.spaceId, spaceId),
          sql`(${memoryDocs.path} LIKE '/coach/staged/%' OR ${memoryDocs.path} LIKE '/coach/platform-issues/%')`,
          isNull(memoryDocs.deletedAt),
        ),
      )
      .orderBy(sql`${memoryDocs.createdAt} DESC`)
      .limit(limitPerRoute * 2),
  );

  const tenant: PendingProposalDetail[] = [];
  const platform: PendingProposalDetail[] = [];
  for (const row of rows) {
    if (!row.inlineContent) continue;
    try {
      const doc = JSON.parse(row.inlineContent) as StagedChangeDoc;
      if (doc.status !== 'proposed') continue;

      // Read proposal nested fields (newer doc shape) with top-level fallback
      // for forward compatibility with the legacy flat shape.
      const summary = doc.proposal?.summary ?? doc.summary ?? '(no summary)';
      const confidence = doc.proposal?.confidence ?? doc.confidence ?? 'unknown';
      const issueCategory = doc.evidence?.diagnosis?.issueCategory;

      const pathMatch = /\/coach\/(?:staged|platform-issues)\/([^/]+)\.json$/.exec(row.path);
      const id = doc.id ?? pathMatch?.[1] ?? 'unknown';
      const route =
        doc.resolutionRoute ??
        (row.path.startsWith('/coach/platform-issues/') ? 'platform_issue' : 'tenant_ratification');
      const authorityLevel = doc.authorityLevel ?? 'stage_for_review';

      const lastErr = doc.lastRatificationError;
      const detail: PendingProposalDetail = {
        id,
        kind: doc.kind ?? 'unknown',
        summary,
        confidence,
        ...(doc.targetWorkflowSlug != null ? { targetWorkflowSlug: doc.targetWorkflowSlug } : {}),
        proposedAt: doc.proposedAt ?? new Date().toISOString(),
        resolutionRoute: route,
        authorityLevel,
        ...(issueCategory ? { issueCategory } : {}),
        ...(lastErr?.reason && lastErr.op && lastErr.detail && lastErr.at
          ? {
              lastRatificationError: {
                reason: lastErr.reason,
                op: lastErr.op,
                detail: lastErr.detail,
                at: lastErr.at,
              },
            }
          : {}),
      };

      const bucket = route === 'platform_issue' ? platform : tenant;
      if (bucket.length < limitPerRoute) bucket.push(detail);
    } catch {
      // Skip malformed docs
    }
  }

  return { tenant, platform };
}

/**
 * Bounded so the inbox never becomes a wall of broken skills; if a space has
 * more than the cap, that's a separate structural problem worth flagging on
 * its own.
 */
const DEGRADED_SKILL_SURFACE_LIMIT = 10;
const QUALITY_FLAG_SURFACE_LIMIT = 20;
const QUALITY_FLAG_TASK_ID_CAP = 8;

interface SkillSurfaceResult {
  degraded: DegradedSkillEntry[];
  qualityFlags: SkillQualityFlag[];
}

/** Compact one-line headline for a degraded skill (full set lives on the verdict). */
function degradedHeadline(diagnostics: readonly SkillDiagnostic[]): string {
  const first = diagnostics[0];
  if (!first) return renderSkillDiagnostics(diagnostics) || 'Contract invalid.';
  const extra = diagnostics.length > 1 ? ` (+${String(diagnostics.length - 1)} more)` : '';
  return `[${first.code}] ${first.detail}${extra}`;
}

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
    const suitePath = skill.evalSuiteRef;
    let suite: CyberneticEvalSuite | null = null;
    if (suitePath) {
      try {
        const doc = await repo.getByPath(suitePath, spaceId);
        const parsed = doc?.inlineContent
          ? CyberneticEvalSuiteSchema.safeParse(JSON.parse(doc.inlineContent))
          : null;
        suite = parsed?.success ? parsed.data : null;
      } catch {
        suite = null;
      }
    }
    const diagnostics = campaignRefIssueDiagnostics(skill, suite);
    if (diagnostics.length > 0) {
      issues.set(slug, renderCampaignRefRefusal(diagnostics, suitePath ? { suitePath } : {}));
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

export function deriveSkillValiditySurfaces(
  resolvedSkills: ResolvedSkill[],
  campaignRefIssues: ReadonlyMap<string, string> = new Map(),
): SkillSurfaceResult {
  const degraded: DegradedSkillEntry[] = [];
  const qualityFlags: SkillQualityFlag[] = [];

  for (const skill of resolvedSkills) {
    const slug = skill.manifest.skillId;
    if (isPlatformSkillId(slug)) continue;

    const validity = cachedOrRecomputeValidity(skill.workflow, skill.projection);

    if (validity.status === 'invalid') {
      if (degraded.length < DEGRADED_SKILL_SURFACE_LIMIT) {
        degraded.push({ slug, validationError: degradedHeadline(validity.diagnostics) });
      }
      continue; // an invalid skill is not also quality-flagged
    }

    const campaignRefIssue = campaignRefIssues.get(slug);
    if (campaignRefIssue !== undefined) {
      if (degraded.length < DEGRADED_SKILL_SURFACE_LIMIT) {
        degraded.push({ slug, validationError: `[campaign_ref] ${campaignRefIssue}` });
      }
      continue;
    }

    if (
      qualityFlags.length < QUALITY_FLAG_SURFACE_LIMIT &&
      validity.advisories.some((a) => a.code === 'no_capability_declarations')
    ) {
      qualityFlags.push({
        slug,
        issue: 'no_capability_declarations',
        taskIds: (skill.workflow?.tasks ?? [])
          .slice(0, QUALITY_FLAG_TASK_ID_CAP)
          .map((t) => t.taskId),
      });
    }
  }

  return { degraded, qualityFlags };
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Build the Helmsman attention context for the current turn.
 *
 * This is injected as a volatile context block into the Helmsman's agent turn.
 * It gives the Helmsman awareness of active work, pending proposals, and
 * anomalies without baking it into the system prompt.
 *
 * @param params.tenantId - Tenant ID
 * @param params.spaceId - Space ID the Helmsman operates in
 * @param params.db - Drizzle database instance
 * @param params.redis - Redis instance (reserved for future hot-state queries)
 */
export async function buildHelmsmanAttention(params: {
  tenantId: string;
  spaceId: string;
  db: Database;
  redis: Redis;
}): Promise<HelmsmanAttentionContext> {
  const { tenantId, spaceId, db, redis } = params;

  // 104c Phase 3: Check cache first, capture generation for safe write-back
  let readGeneration: string | null = null;
  try {
    const cached = await getAttentionCache(redis, tenantId, spaceId);
    readGeneration = cached.generation;
    if (cached.value) {
      return JSON.parse(cached.value) as HelmsmanAttentionContext;
    }
  } catch {
    // Cache failure — fall through to direct compute
    const ctx = { redis, tenantId, spaceId };
    cyberneticHookSafe(
      'attention-cache-read',
      () => Promise.reject(new Error('attention cache read failed')),
      ctx,
    ).catch(() => {});
  }

  try {
    // Run all queries in parallel for performance
    const planStore = createPlanNodeStore(db, tenantId);
    const [
      activePlanRead,
      waitingGates,
      runRows,
      pendingItems,
      activeAppletScan,
      proposalCounts,
      pendingAnomalies,
      pendingPatternFlags,
      proposalDetails,
      pendingAnomalyDetails,
      resolvedSkills,
    ] = await Promise.all([
      loadActivePlanTree(planStore, spaceId).catch((err: unknown) => {
        getCyberneticLogger().warn('helmsmanAttention: plan-load failed', {
          error: err instanceof Error ? err.message : String(err),
          tenantId,
          spaceId,
        });
        return undefined;
      }),
      // A session's pause, its resume or its end moves the cache's generation
      // once the projection writes it, and a workflow run's transition does
      // through `emitRunUpdated`. A compute-egress request moves nothing, so its count
      // lags by at most the cache's lifetime (Plan 338 D2).
      readWaitingGates({ db, tenantId, spaceId }).catch((err: unknown) => {
        getCyberneticLogger().warn('helmsmanAttention: waiting-gate count failed', {
          error: err instanceof Error ? err.message : String(err),
          tenantId,
          spaceId,
        });
        return undefined;
      }),
      queryActiveWorkflowRuns(db, tenantId, spaceId),
      readPendingRunAttention(db, tenantId, spaceId, ATTENTION_ITEM_SURFACE_LIMIT).catch(
        (err: unknown): PendingRunAttention => {
          getCyberneticLogger().warn('helmsmanAttention: attention-item-load failed', {
            error: err instanceof Error ? err.message : String(err),
            tenantId,
            spaceId,
          });
          return { items: [], counts: [] };
        },
      ),
      // One corrupt state snapshot throws inside listInstances; the applet
      // section degrades to empty rather than blanking the whole context.
      queryActiveApplets(db, tenantId, spaceId).catch((err: unknown) => {
        getCyberneticLogger().warn('helmsmanAttention: active-applet-load failed', {
          error: err instanceof Error ? err.message : String(err),
          tenantId,
          spaceId,
        });
        return { applets: [] as ActiveAppletSummary[], total: 0 };
      }),
      countPendingProposalsByRoute(db, tenantId, spaceId),
      countPendingAnomalies(db, tenantId, spaceId),
      countStagedByKind(db, tenantId, spaceId, 'pattern_flag'),
      loadProposalDetailsByRoute(db, tenantId, spaceId, 5),
      loadAnomalyDetails(db, tenantId, spaceId, 5),
      // 104b: populate from SkillManifest + SkillProjection
      listSkillsForSpace({ db, tenantId, spaceId }).catch((err: unknown) => {
        getCyberneticLogger().warn('helmsmanAttention: skill-attention-load failed', {
          error: err instanceof Error ? err.message : String(err),
          tenantId,
          spaceId,
        });
        return [] as ResolvedSkill[];
      }),
    ]);

    const campaignRefIssues = await readCampaignRefIssues(
      db,
      tenantId,
      spaceId,
      resolvedSkills,
    ).catch((err: unknown) => {
      getCyberneticLogger().warn('helmsmanAttention: campaign-ref check failed', {
        error: err instanceof Error ? err.message : String(err),
        tenantId,
        spaceId,
      });
      return new Map<string, string>();
    });
    const skillScan = deriveSkillValiditySurfaces(resolvedSkills, campaignRefIssues);
    const activePlan = activePlanRead?.tree;

    const placements = await placeInPlan(planStore, spaceId, [
      ...runRows.map((run) => run.planNodeId),
      ...pendingItems.counts.map((count) => count.planNodeId),
    ]);
    const placed = (nodeId: string | null | undefined) => {
      const plan = nodeId != null ? placements.get(nodeId) : undefined;
      return plan !== undefined ? { plan } : {};
    };
    const activeWorkflowRuns: ActiveWorkflowRunSummary[] = runRows.map(
      ({ planNodeId, ...run }) => ({ ...run, ...placed(planNodeId) }),
    );
    const pendingAttention = summarizePendingAttention(pendingItems, placements);

    const skills: SkillAttentionEntry[] = resolvedSkills
      .filter((s) => {
        const activationStatus = s.projection?.activationStatus ?? 'active';
        if (activationStatus !== 'active') return false;
        return (s.projection?.usageCount ?? 0) > 0;
      })
      .map((s) => ({
        slug: s.manifest.skillId,
        usageCount: s.projection?.usageCount ?? 0,
      }));

    const result: HelmsmanAttentionContext = {
      ...(activePlan !== undefined ? { activePlan } : {}),
      waitingOnPerson: waitingOnPersonFrom(activePlanRead?.waiting, waitingGates),
      activeWorkflowRuns,
      ...(pendingAttention !== undefined ? { pendingAttention } : {}),
      ...(activeAppletScan.applets.length > 0
        ? { activeApplets: activeAppletScan.applets, activeAppletsTotal: activeAppletScan.total }
        : {}),
      pendingProposals: proposalCounts.tenant,
      pendingPlatformIssues: proposalCounts.platform,
      pendingAnomalies,
      pendingPatternFlags,
      // recentEvalResults: placeholder — will be populated when 102f eval storage is implemented
      ...(proposalDetails.tenant.length > 0
        ? { pendingProposalDetails: proposalDetails.tenant }
        : {}),
      ...(proposalDetails.platform.length > 0
        ? { platformIssueDetails: proposalDetails.platform }
        : {}),
      ...(pendingAnomalyDetails.length > 0 ? { pendingAnomalyDetails } : {}),
      ...(skills.length > 0 ? { skills } : {}),
      ...(skillScan.degraded.length > 0 ? { degradedSkills: skillScan.degraded } : {}),
      ...(skillScan.qualityFlags.length > 0 ? { skillQualityFlags: skillScan.qualityFlags } : {}),
    };

    // 104c Phase 3: Cache the computed result
    try {
      await setAttentionCache(redis, tenantId, spaceId, JSON.stringify(result), readGeneration);
    } catch {
      // Cache write failure is non-fatal
    }

    return result;
  } catch (error) {
    getCyberneticLogger().warn(
      `helmsmanAttention: failed to build for spaceId=${spaceId}, tenantId=${tenantId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );

    // Return empty attention context on failure — the Helmsman can still function
    return {
      activeWorkflowRuns: [],
      pendingProposals: 0,
      pendingPlatformIssues: 0,
      pendingAnomalies: 0,
      pendingPatternFlags: 0,
    };
  }
}

// Slow-moving fields only: this line renders into the cached prompt prefix,
// so anything that changes per action (version, waiting-on, last actor,
// time-ago) would re-read the whole conversation every applet move. The
// volatile facts ride ui.applet.get at the conversation tail instead.
function renderActiveAppletLine(applet: ActiveAppletSummary): string {
  const id = `[instanceId: ${applet.instanceId}]`;
  const declared = applet.attention;
  const title = declared?.title !== undefined ? ` "${declared.title}"` : '';
  const paren = [applet.status, ...(declared?.status !== undefined ? [declared.status] : [])].join(
    ', ',
  );
  return `- ${applet.appletKey}${title} (${paren}) — read with \`ui.applet.get\` ${id}`;
}

function renderRunLine(run: ActiveWorkflowRunSummary): string {
  return `${run.slug} (${run.status}, liveness: ${run.liveness}): ${run.tasksSummary} [runId: ${run.runId}]`;
}

function renderAttentionItemLine(item: PendingAttentionItemSummary): string {
  const about = item.slug !== undefined ? ` — ${item.slug}` : '';
  const run = item.runId !== undefined ? `, runId: ${item.runId}` : '';
  return `attention: ${item.kind}${about} [itemId: ${item.itemId}${run}]`;
}

/**
 * Render the attention context as a human-readable text block
 * suitable for injection into the Helmsman's agent turn context.
 */
export function renderAttentionContext(
  attention: HelmsmanAttentionContext,
  conversation: AttentionConversation,
): string {
  const runs = attention.activeWorkflowRuns;
  const reader = {
    sessionId: conversation.sessionId,
    planRootIds: new Set(conversation.planRootIds),
  };
  const items = pendingAttentionFor(attention.pendingAttention, reader);
  const ownRuns = runs.filter((run) => isReadersWork(run, reader));
  const work: PlanWorkLine[] = [
    ...ownRuns.flatMap(({ plan, ...run }) =>
      plan !== undefined ? [{ line: renderRunLine(run), plan }] : [],
    ),
    ...items.own.flatMap(({ plan, ...item }) =>
      plan !== undefined ? [{ line: renderAttentionItemLine(item), plan }] : [],
    ),
  ];
  const lines = renderPlanWithWork(attention.activePlan, work, {
    ownUnshownItems: items.ownUnshown,
    otherRuns: runs.length - ownRuns.length,
    otherItems: items.others,
  });
  if (attention.waitingOnPerson !== undefined) {
    lines.push(...renderWaitingOnPerson(attention.waitingOnPerson), '');
  }

  const shownUnplacedRuns = ownRuns.filter((run) => run.plan === undefined);
  if (shownUnplacedRuns.length > 0) {
    lines.push(
      runs.some((run) => run.plan !== undefined)
        ? 'Active workflow runs outside the plan:'
        : 'Active workflow runs:',
    );
    for (const run of shownUnplacedRuns) lines.push(`- ${renderRunLine(run)}`);
  } else if (runs.length === 0) {
    lines.push('No active workflow runs.');
  }

  if (items.unplaced.length > 0) {
    lines.push('');
    lines.push(
      `${items.placedAny ? 'Attention items outside the plan' : 'Attention items'}, newest first, each shown once — \`workflow.run.list_attention\` with \`includeConsumed\` reads them again:`,
    );
    for (const item of items.unplaced) lines.push(`- ${renderAttentionItemLine(item)}`);
    if (items.unplacedUnshown > 0) {
      lines.push(
        `   ... and ${String(items.unplacedUnshown)} more — use \`workflow.run.list_attention\``,
      );
    }
  }

  // Active applet instances (§4.13 tier 2) — same shape as workflow runs:
  // one line, an id, a status, an overflow pointer to the op listing the rest.
  if (attention.activeApplets && attention.activeApplets.length > 0) {
    lines.push('');
    lines.push('Active applets:');
    for (const applet of attention.activeApplets) {
      lines.push(renderActiveAppletLine(applet));
    }
    const total = attention.activeAppletsTotal ?? attention.activeApplets.length;
    if (total > attention.activeApplets.length) {
      lines.push(
        `   ... and ${String(total - attention.activeApplets.length)} more — use \`ui.applet.list\``,
      );
    }
  }

  // Pending proposals with details (tenant ratification surface)
  if (attention.pendingProposalDetails && attention.pendingProposalDetails.length > 0) {
    lines.push('');
    lines.push(`## Pending Proposals (${String(attention.pendingProposals)})`);
    lines.push(
      'Summarize each for the user. To let them ratify, point them at it with ' +
        '`human.action_center.focus` using the `id` below — the operator resolves it on the ' +
        "Action Center; you don't apply proposals yourself. `proposal.get` with the same id " +
        'fetches full detail if the summary here is not enough.',
    );
    for (let i = 0; i < attention.pendingProposalDetails.length; i++) {
      const p = attention.pendingProposalDetails[i]!;
      const ago = formatTimeAgo(p.proposedAt);
      const target = p.targetWorkflowSlug ? ` for ${p.targetWorkflowSlug}` : '';
      lines.push(
        `${String(i + 1)}. [${p.kind}] "${p.summary}"${target} (${p.confidence} confidence) — proposed ${ago} — id: ${p.id}`,
      );
    }
    if (attention.pendingProposals > attention.pendingProposalDetails.length) {
      lines.push(
        `   ... and ${String(attention.pendingProposals - attention.pendingProposalDetails.length)} more in /coach/staged/`,
      );
    }
  } else if (attention.pendingProposals > 0) {
    lines.push(
      `Pending Coach proposals: ${String(attention.pendingProposals)} (check /coach/staged/)`,
    );
  }

  if (attention.platformIssueDetails && attention.platformIssueDetails.length > 0) {
    lines.push('');
    lines.push(`## Platform Issues (${String(attention.pendingPlatformIssues)})`);
    lines.push(
      'These target platform-owned workflows (e.g. compose-skill, bind-capability). They are diagnostic reports for the platform team — do NOT offer ratification. Summarize the rationale + ops if the user asks.',
    );
    for (let i = 0; i < attention.platformIssueDetails.length; i++) {
      const p = attention.platformIssueDetails[i]!;
      const ago = formatTimeAgo(p.proposedAt);
      const target = p.targetWorkflowSlug ? ` for ${p.targetWorkflowSlug}` : '';
      const cat = p.issueCategory ? ` <${p.issueCategory}>` : '';
      lines.push(
        `${String(i + 1)}. [${p.kind}${cat}] "${p.summary}"${target} (${p.confidence} confidence) — reported ${ago} — id: ${p.id}`,
      );
    }
    if (attention.pendingPlatformIssues > attention.platformIssueDetails.length) {
      lines.push(
        `   ... and ${String(attention.pendingPlatformIssues - attention.platformIssueDetails.length)} more in /coach/platform-issues/`,
      );
    }
  } else if (attention.pendingPlatformIssues > 0) {
    lines.push(
      `Pending platform issues: ${String(attention.pendingPlatformIssues)} (check /coach/platform-issues/) — read-only from this space.`,
    );
  }

  // Pending anomalies with details
  if (attention.pendingAnomalyDetails && attention.pendingAnomalyDetails.length > 0) {
    lines.push('');
    lines.push(`## Anomalies (${String(attention.pendingAnomalies)})`);
    for (let i = 0; i < attention.pendingAnomalyDetails.length; i++) {
      const a = attention.pendingAnomalyDetails[i]!;
      const ago = formatTimeAgo(a.reportedAt);
      lines.push(
        `${String(i + 1)}. [${a.severity}] "${a.summary}" — reported ${ago} — id: ${a.id}`,
      );
    }
    if (attention.pendingAnomalies > attention.pendingAnomalyDetails.length) {
      lines.push(
        `   ... and ${String(attention.pendingAnomalies - attention.pendingAnomalyDetails.length)} more in /coach/anomalies/`,
      );
    }
  } else if (attention.pendingAnomalies > 0) {
    lines.push(
      `Pending anomalies: ${String(attention.pendingAnomalies)} (check /coach/anomalies/)`,
    );
  }

  if (attention.pendingPatternFlags > 0) {
    lines.push(
      `Pattern flags: ${String(attention.pendingPatternFlags)} (recurring patterns detected — consider creating a skill via compose-skill)`,
    );
  }

  // Recent eval results
  if (attention.recentEvalResults && attention.recentEvalResults.length > 0) {
    lines.push('');
    lines.push('Recent evaluation results:');
    for (const result of attention.recentEvalResults) {
      lines.push(`- ${result.procedureSlug}: ${result.verdict} (score: ${String(result.overall)})`);
    }
  }

  // Skills with quality flags — schema-valid but underspecified.
  // Surfaced so the Helmsman can offer Coach review when the operator
  // activates one or asks about it. Listed before degraded skills since
  // these still run; they're a soft signal, not a hard block.
  if (attention.skillQualityFlags && attention.skillQualityFlags.length > 0) {
    lines.push('');
    lines.push(
      `## Skills that may benefit from Coach review (${String(attention.skillQualityFlags.length)})`,
    );
    lines.push(
      'These skills are schema-valid but underspecified relative to current authoring standards. If the operator activates one or asks about it, you may suggest "let\'s have the Coach review this skill" — the Coach can propose update_task_context_spec ops to compile the goal prose into structured capability grants.',
    );
    for (const f of attention.skillQualityFlags) {
      lines.push(
        `- ${f.slug}: tasks have no \`context.capabilities\` declarations (${String(f.taskIds.length)} task${f.taskIds.length === 1 ? '' : 's'}). Tools/APIs are inferred from goal prose only.`,
      );
    }
  }

  // Skills needing repair — surfaced so the Helmsman doesn't activate
  // them and so it can suggest a repair path to the operator. Listed
  // before the Skills section so it's read as an exclusion filter.
  if (attention.degradedSkills && attention.degradedSkills.length > 0) {
    lines.push('');
    lines.push(`## Skills needing repair (${String(attention.degradedSkills.length)})`);
    lines.push(
      'Do NOT attempt to activate these — their contract is invalid against current rules. The fix is an in-place Coach patch (update_* ops against the skill), not a reinstall; the diagnostic names what broke. A [campaign_ref] entry is an eval criterion or outcome reading a campaign field the contract no longer declares: stage its removal or update with eval.criterion.propose for the operator to ratify, and tell the operator, because every ratification that touches that suite fails until it is fixed.',
    );
    for (const d of attention.degradedSkills) {
      lines.push(`- ${d.slug}: ${d.validationError}`);
    }
  }

  if (attention.skills && attention.skills.length > 0) {
    lines.push('');
    lines.push(`## Skill usage (${String(attention.skills.length)})`);
    lines.push(
      'Skills with recent runs (full inventory + input contracts in SpaceContext.skills):',
    );
    for (const skill of attention.skills) {
      lines.push(`- ${skill.slug}: ${String(skill.usageCount)} runs`);
    }
  }

  return lines.join('\n');
}
