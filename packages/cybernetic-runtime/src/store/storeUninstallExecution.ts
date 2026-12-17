/**
 * Store uninstall execution — the one authority every uninstall surface
 * calls. Same lock/idempotency contract as install and update (no
 * expectedVersion — uninstall targets what IS installed, so a delisted or
 * moved-on catalog entry never blocks removal). The performed actions are
 * exactly the shared plan's (`buildStoreUninstallPlan`): archive skills
 * (reversible, never purge), delete unreferenced integrations else disable
 * their bindings, remove only explicitly-unchecked pristine user-data, and
 * drop provenance rows with the last claim.
 */
import { sql } from 'drizzle-orm';
import { getCatalogEntry } from '@aflow/platform-artifacts';
import type { Redis } from 'ioredis';
import {
  type Database,
  createMemoryDocRepository,
  createTenantContext,
  withTenantSchema,
  type ArchivedAppletInstanceRef,
} from '@aflow/database';
import {
  StoreUninstallResponseSchema,
  type StoreUninstallErrorBody,
  type StoreUninstallPreviewResponse,
  type StoreUninstallResponse,
  type TenantId,
} from '@aflow/schemas';
import { publishApiCatalogInvalidation, publishMcpCatalogInvalidation } from '@aflow/redis';
import { archiveSkill, SkillLifecycleError } from '../skillLifecycle.js';
import { invalidateArtifactBindingCache } from '../artifactBindingResolver.js';
import { bumpAttentionGeneration } from '../attentionCache.js';
import { tryAcquireStoreMutationLock } from '../stagedChange/storeMutationLock.js';
import { invalidateSpaceContextForStoreWrites } from '../stagedChange/spaceContextInvalidation.js';
import { removeAppletArtifact } from './appletInstall.js';
import {
  deleteApiIntegration,
  deleteMcpIntegration,
  disableApiBinding,
  disableMcpBinding,
} from './connectorUninstall.js';
import { forgetUnreachableMarks } from '../mcpIntegrationAdmin.js';
import { deleteStoreInstallClaim, deleteStoreInstallRecords } from './storeInstallProvenance.js';
import { buildStoreUninstallPlan, type StoreUninstallExecutionPlan } from './storeUninstallPlan.js';

// ============================================================================
// Result contract
// ============================================================================

export type StoreUninstallFailureStatus = 404 | 409;

export type ExecuteStoreUninstallResult =
  | { ok: true; response: StoreUninstallResponse }
  | { ok: false; statusCode: StoreUninstallFailureStatus; body: StoreUninstallErrorBody };

export type ExecuteStoreUninstallPreviewResult =
  | { ok: true; response: StoreUninstallPreviewResponse }
  | { ok: false; statusCode: 404; body: StoreUninstallErrorBody };

class StoreUninstallError extends Error {
  constructor(
    readonly statusCode: StoreUninstallFailureStatus,
    readonly body: StoreUninstallErrorBody,
  ) {
    super(body.error);
    this.name = 'StoreUninstallError';
  }
}

export interface ExecuteStoreUninstallParams {
  db: Database;
  redis: Redis | null;
  tenantId: TenantId;
  spaceId: string;
  actorUserId: string;
  catalogId: string;
  idempotencyKey: string;
  /** Artifact keys of user-data artifacts to keep; omitted keeps all. */
  keepUserData?: readonly string[];
}

export interface ExecuteStoreUninstallPreviewParams {
  db: Database;
  tenantId: TenantId;
  spaceId: string;
  catalogId: string;
}

function notInstalledBody(catalogId: string): StoreUninstallErrorBody {
  return {
    error: `'${catalogId}' is not installed in this space.`,
    code: 'NOT_INSTALLED',
    catalogId,
  };
}

function spaceListingRefusal(catalogId: string) {
  if (getCatalogEntry(catalogId)?.kind !== 'space') return null;
  return {
    ok: false as const,
    statusCode: 404 as const,
    body: {
      error: 'A space listing installs a space and has no uninstall.',
      code: 'NOT_INSTALLED',
      catalogId,
    },
  };
}

// ============================================================================
// Idempotency (same TTL contract as install/update, separate namespace)
// ============================================================================

const STORE_UNINSTALL_IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
const STORE_UNINSTALL_IDEMPOTENCY_PENDING_TTL_SECONDS = 300;
const IDEMPOTENCY_PENDING = 'pending';

function storeUninstallIdempotencyRedisKey(
  tenantId: string,
  spaceId: string,
  catalogId: string,
  idempotencyKey: string,
): string {
  return `aflow:idempotency:store_uninstall:${tenantId}:${spaceId}:${catalogId}:${idempotencyKey}`;
}

// ============================================================================
// Preview
// ============================================================================

export async function executeStoreUninstallPreview(
  params: ExecuteStoreUninstallPreviewParams,
): Promise<ExecuteStoreUninstallPreviewResult> {
  const { db, tenantId, spaceId, catalogId } = params;
  const refusal = spaceListingRefusal(catalogId);
  if (refusal) return refusal;
  const plan = await withTenantSchema(db, createTenantContext(tenantId), async (tx) =>
    buildStoreUninstallPlan(tx, { tenantId, spaceId }, catalogId, { keepUserData: null }),
  );
  if (!plan) {
    return { ok: false, statusCode: 404, body: notInstalledBody(catalogId) };
  }
  return { ok: true, response: plan.response };
}

// ============================================================================
// The uninstall transaction
// ============================================================================

async function performUninstall(
  tx: Database,
  plan: StoreUninstallExecutionPlan,
  ids: { tenantId: TenantId; spaceId: string; actorUserId: string },
): Promise<PerformedUninstall> {
  const blocked = plan.skillsToArchive.find((skill) => skill.activeRunIds.length > 0);
  if (blocked) {
    throw new StoreUninstallError(409, {
      error:
        `Skill '${blocked.slug}' has ${String(blocked.activeRunIds.length)} active run(s). ` +
        `Stop them before uninstalling.`,
      code: 'SKILL_HAS_ACTIVE_RUNS',
      skillId: blocked.skillId,
      runIds: blocked.activeRunIds,
    });
  }

  for (const skill of plan.skillsToArchive) {
    try {
      await archiveSkill(
        { db: tx, tenantId: ids.tenantId, spaceId: ids.spaceId, actorUserId: ids.actorUserId },
        skill.skillId,
      );
    } catch (err) {
      if (err instanceof SkillLifecycleError) {
        if (err.code === 'SKILL_NOT_FOUND') continue;
        if (err.code === 'SKILL_HAS_ACTIVE_RUNS' || err.code === 'SKILL_HAS_LIVE_RUNS') {
          throw new StoreUninstallError(409, {
            error: err.message,
            code: 'SKILL_HAS_ACTIVE_RUNS',
            skillId: skill.skillId,
          });
        }
      }
      throw err;
    }
  }

  // Archived, as the skill it starts is: reversible, and a schedule naming
  // it stops starting anything.
  for (const agent of plan.agentsToArchive) {
    await tx.execute(sql`
      UPDATE agents SET archived_at = NOW(), updated_at = NOW()
      WHERE id = ${agent.agentId}::uuid AND space_id = ${ids.spaceId}::uuid AND archived_at IS NULL
    `);
  }

  const deletedMcpBindingIds: string[] = [];
  for (const integration of plan.integrations) {
    if (integration.deletable) {
      if (integration.sourceKind === 'api') {
        await deleteApiIntegration(tx, ids.spaceId, integration.integrationId);
      } else {
        const removed = await deleteMcpIntegration(tx, ids.spaceId, integration.integrationId, {
          actorId: ids.actorUserId,
          actorKind: 'human',
        });
        deletedMcpBindingIds.push(...removed.bindingIds);
      }
    } else {
      for (const bindingId of integration.bindingIds) {
        if (integration.sourceKind === 'api') {
          await disableApiBinding(tx, ids.spaceId, bindingId);
        } else {
          await disableMcpBinding(tx, ids.spaceId, bindingId);
        }
      }
    }
  }
  for (const binding of plan.standaloneBindingDisables) {
    if (binding.sourceKind === 'api') {
      await disableApiBinding(tx, ids.spaceId, binding.bindingId);
    } else {
      await disableMcpBinding(tx, ids.spaceId, binding.bindingId);
    }
  }

  if (plan.memoryDocsToDelete.length > 0) {
    const repo = createMemoryDocRepository(tx, createTenantContext(ids.tenantId), {
      inTransaction: true,
    });
    for (const doc of plan.memoryDocsToDelete) {
      await repo.hardDelete(doc.docId, ids.spaceId);
    }
  }
  for (const artifact of plan.uiArtifactsToDelete) {
    await tx.execute(sql`
      UPDATE ui_artifacts SET deleted_at = NOW(), updated_at = NOW()
      WHERE id = ${artifact.artifactRowId}::uuid AND space_id = ${ids.spaceId}::uuid
    `);
    await tx.execute(sql`
      DELETE FROM artifact_bindings
      WHERE binding_id = ${artifact.bindingId} AND space_id = ${ids.spaceId}::uuid
    `);
  }
  const archivedInstances: ArchivedAppletInstanceRef[] = [];
  for (const target of plan.appletArtifactsToRemove) {
    archivedInstances.push(...(await removeAppletArtifact(tx, ids.spaceId, target)));
  }
  if (plan.uiArtifactsToDelete.length > 0 || plan.appletArtifactsToRemove.length > 0) {
    invalidateArtifactBindingCache();
  }

  for (const released of plan.releasedMemberClaims) {
    await deleteStoreInstallClaim(tx, ids.spaceId, released.catalogId, released.claimedBy);
  }
  if (plan.response.action === 'release_claim') {
    await deleteStoreInstallClaim(tx, ids.spaceId, plan.response.catalogId, 'direct');
  }
  for (const entry of plan.removedEntries) {
    await deleteStoreInstallRecords(tx, ids.spaceId, entry);
  }
  return { archivedInstances, deletedMcpBindingIds };
}

interface PerformedUninstall {
  /** Instances the applet teardown archived — attention bumps happen post-commit. */
  archivedInstances: ArchivedAppletInstanceRef[];
  /** MCP bindings deleted with their server, whose reachability marks are dropped post-commit. */
  deletedMcpBindingIds: string[];
}

interface UninstallTxOutcome extends PerformedUninstall {
  plan: StoreUninstallExecutionPlan;
}

async function runStoreUninstall(
  tx: Database,
  ids: { tenantId: TenantId; spaceId: string; actorUserId: string },
  catalogId: string,
  keepUserData: ReadonlySet<string> | null,
): Promise<UninstallTxOutcome> {
  const acquired = await tryAcquireStoreMutationLock(tx, ids.spaceId);
  if (!acquired) {
    throw new StoreUninstallError(409, {
      error: 'Another store mutation is in progress for this space. Retry shortly.',
      code: 'STORE_MUTATION_IN_PROGRESS',
    });
  }

  const plan = await buildStoreUninstallPlan(
    tx,
    { tenantId: ids.tenantId, spaceId: ids.spaceId },
    catalogId,
    { keepUserData },
  );
  if (!plan) {
    throw new StoreUninstallError(404, notInstalledBody(catalogId));
  }
  const performed = await performUninstall(tx, plan, ids);
  return { plan, ...performed };
}

// ============================================================================
// Post-commit invalidations
// ============================================================================

function publishUninstallInvalidations(
  redis: Redis,
  tenantId: TenantId,
  spaceId: string,
  plan: StoreUninstallExecutionPlan,
): void {
  for (const integration of plan.integrations) {
    if (integration.sourceKind === 'api') {
      publishApiCatalogInvalidation(redis, tenantId, spaceId, {
        kind: 'definition',
        apiId: integration.integrationId,
      });
      publishApiCatalogInvalidation(redis, tenantId, spaceId, {
        kind: 'binding',
        apiId: integration.integrationId,
      });
    } else {
      publishMcpCatalogInvalidation(redis, tenantId, spaceId, {
        kind: 'definition',
        serverId: integration.integrationId,
      });
      for (const bindingId of integration.bindingIds) {
        publishMcpCatalogInvalidation(redis, tenantId, spaceId, {
          kind: 'binding',
          serverId: integration.integrationId,
          bindingId,
        });
      }
    }
  }
  for (const binding of plan.standaloneBindingDisables) {
    if (binding.sourceKind === 'api') {
      publishApiCatalogInvalidation(redis, tenantId, spaceId, {
        kind: 'binding',
        apiId: binding.integrationId,
      });
    } else {
      publishMcpCatalogInvalidation(redis, tenantId, spaceId, {
        kind: 'binding',
        serverId: binding.integrationId,
        bindingId: binding.bindingId,
      });
    }
  }
}

// ============================================================================
// Entry point
// ============================================================================

export async function executeStoreUninstall(
  params: ExecuteStoreUninstallParams,
): Promise<ExecuteStoreUninstallResult> {
  const { db, redis, tenantId, spaceId, actorUserId, catalogId, idempotencyKey } = params;
  const refusal = spaceListingRefusal(catalogId);
  if (refusal) return refusal;
  const keepUserData = params.keepUserData === undefined ? null : new Set(params.keepUserData);

  const idempotencyRedisKey = storeUninstallIdempotencyRedisKey(
    tenantId,
    spaceId,
    catalogId,
    idempotencyKey,
  );
  if (redis) {
    const claimed = await redis.set(
      idempotencyRedisKey,
      IDEMPOTENCY_PENDING,
      'EX',
      STORE_UNINSTALL_IDEMPOTENCY_PENDING_TTL_SECONDS,
      'NX',
    );
    if (!claimed) {
      const recorded = await redis.get(idempotencyRedisKey);
      if (recorded && recorded !== IDEMPOTENCY_PENDING) {
        return { ok: true, response: StoreUninstallResponseSchema.parse(JSON.parse(recorded)) };
      }
      return {
        ok: false,
        statusCode: 409,
        body: {
          error: 'An identical store uninstall is already in progress. Retry shortly.',
          code: 'STORE_MUTATION_IN_PROGRESS',
        },
      };
    }
  }

  let outcome: UninstallTxOutcome;
  try {
    outcome = await withTenantSchema(db, createTenantContext(tenantId), async (tx) =>
      runStoreUninstall(tx, { tenantId, spaceId, actorUserId }, catalogId, keepUserData),
    );
  } catch (err) {
    if (redis) await redis.del(idempotencyRedisKey);
    if (err instanceof StoreUninstallError) {
      return { ok: false, statusCode: err.statusCode, body: err.body };
    }
    throw err;
  }
  const { plan, archivedInstances, deletedMcpBindingIds } = outcome;

  if (redis) {
    publishUninstallInvalidations(redis, tenantId, spaceId, plan);
    await forgetUnreachableMarks(redis, tenantId, spaceId, deletedMcpBindingIds);
    await invalidateSpaceContextForStoreWrites(redis, tenantId, spaceId, {
      agents: plan.agentsToArchive.length,
      skills: plan.skillsToArchive.length,
    });
    for (const affectedSpaceId of new Set(archivedInstances.map((ref) => ref.spaceId))) {
      await bumpAttentionGeneration(redis, tenantId, affectedSpaceId);
    }
    await redis.set(
      idempotencyRedisKey,
      JSON.stringify(plan.response),
      'EX',
      STORE_UNINSTALL_IDEMPOTENCY_TTL_SECONDS,
    );
  }
  return { ok: true, response: plan.response };
}
