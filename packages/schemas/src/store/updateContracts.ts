import { z } from 'zod';
import { IdempotencyKeySchema } from '../runtime/ids.js';
import { PostInstallTaskSchema } from '../cybernetic/skillBundle.js';
import { SkillDiagnosticSchema } from '../cybernetic/skillValidity.js';
import { CatalogIdSchema } from './catalogEntry.js';
import { StoreArtifactTypeSchema, StoreInstallSchema } from './provenance.js';
import { StoreInstallErrorBodySchema } from './installContracts.js';

/**
 * - `update` — apply the new catalog version; refused when any
 *   replace_on_update artifact diverged from its installed content.
 * - `replace_customized` — apply the new version, discarding local
 *   customizations of replace_on_update artifacts (stated plainly in the UI).
 * - `keep` — keep the installed content; records the skipped catalog version
 *   so the update badge clears until the next version.
 */
export const StoreUpdateModeSchema = z.enum(['update', 'replace_customized', 'keep']);
export type StoreUpdateMode = z.infer<typeof StoreUpdateModeSchema>;

export const StoreUpdateRequestSchema = z.object({
  catalogId: CatalogIdSchema,
  expectedVersion: z
    .number()
    .int()
    .min(1)
    .describe(
      'The catalogVersion returned by update-preview; a mismatch fails with CATALOG_CHANGED — re-preview and retry',
    ),
  idempotencyKey: z
    .string()
    .uuid()
    .pipe(IdempotencyKeySchema)
    .describe('Makes retried and double-submitted updates no-ops'),
  mode: StoreUpdateModeSchema,
});
export type StoreUpdateRequest = z.infer<typeof StoreUpdateRequestSchema>;

export const StoreArtifactDivergenceStateSchema = z.enum(['pristine', 'modified', 'missing']);
export type StoreArtifactDivergenceState = z.infer<typeof StoreArtifactDivergenceStateSchema>;

/** Per-artifact Mine-vs-installed verdict for one replace_on_update artifact. */
export const StoreArtifactDivergenceSchema = z.object({
  artifactType: StoreArtifactTypeSchema,
  artifactKey: z.string().min(1).max(256),
  state: StoreArtifactDivergenceStateSchema,
  /**
   * Pretty-printed canonical JSON of the exact content the hashes cover, for
   * the Mine-vs-Store diff. Present only for `modified` artifacts when both
   * sides fit the payload cap.
   */
  contents: z.object({ mine: z.string(), store: z.string() }).optional(),
  contentsTruncated: z
    .boolean()
    .optional()
    .describe('A modified artifact whose content exceeded the payload cap — diff unavailable'),
});
export type StoreArtifactDivergence = z.infer<typeof StoreArtifactDivergenceSchema>;

/**
 * Recomputed-at-read customization verdict for an installation: each
 * replace_on_update artifact's current content hash compared against the hash
 * stamped at install/update time. user_data_keep artifacts are excluded —
 * they are expected to change.
 */
export const StoreInstallDivergenceSchema = z.object({
  customized: z.boolean(),
  artifacts: z.array(StoreArtifactDivergenceSchema),
});
export type StoreInstallDivergence = z.infer<typeof StoreInstallDivergenceSchema>;

export const StoreUpdatePreviewRequestSchema = z.object({
  catalogId: CatalogIdSchema,
});
export type StoreUpdatePreviewRequest = z.infer<typeof StoreUpdatePreviewRequestSchema>;

/**
 * One criterion in the space's eval suite for a skill the update replaces that
 * reads a campaign field the new version no longer declares.
 */
export const StoreUpdateEvalCriterionRemovalSchema = z.object({
  skillSlug: z.string().min(1).max(256),
  criterionName: z.string().min(1).max(256),
  taskId: z.string().min(1).max(256).optional(),
  fields: z
    .array(z.string().min(1).max(256))
    .describe('The campaign fields the criterion reads that the new version no longer declares'),
  operatorOwned: z
    .boolean()
    .describe(
      'True: the operator authored the criterion, so the update is refused until the operator changes it. False: the update deletes the criterion.',
    ),
});
export type StoreUpdateEvalCriterionRemoval = z.infer<typeof StoreUpdateEvalCriterionRemovalSchema>;

export const StoreUpdatePreviewResponseSchema = z.object({
  catalogId: CatalogIdSchema,
  currentVersion: z.number().int().min(1).describe('The installed version'),
  catalogVersion: z.number().int().min(1).describe('Echo as expectedVersion when updating'),
  installedContentHash: z
    .string()
    .min(1)
    .max(128)
    .describe('The content hash stamped when the installed version was installed or updated'),
  catalogContentHash: z
    .string()
    .min(1)
    .max(128)
    .describe('The content hash of the version the catalog publishes'),
  updateAvailable: z.boolean(),
  skippedVersion: z.number().int().min(1).optional(),
  divergence: StoreInstallDivergenceSchema,
  evalCriterionRemovals: z
    .array(StoreUpdateEvalCriterionRemovalSchema)
    .describe(
      'Each criterion in a space eval suite that reads a campaign field the new version drops. The update deletes each one the operator did not author. Empty when no criterion reads a dropped field.',
    ),
});
export type StoreUpdatePreviewResponse = z.infer<typeof StoreUpdatePreviewResponseSchema>;

export const StoreUpdatedArtifactSchema = z.object({
  artifactType: StoreArtifactTypeSchema,
  artifactKey: z.string().min(1).max(256),
  action: z.enum(['replaced', 'installed']),
});
export type StoreUpdatedArtifact = z.infer<typeof StoreUpdatedArtifactSchema>;

export const StoreUpdateResponseSchema = z.object({
  catalogId: CatalogIdSchema,
  mode: StoreUpdateModeSchema,
  fromVersion: z.number().int().min(1),
  toVersion: z.number().int().min(1),
  updatedArtifacts: z.array(StoreUpdatedArtifactSchema),
  keptUserDataArtifacts: z.array(
    z.object({
      artifactType: StoreArtifactTypeSchema,
      artifactKey: z.string().min(1).max(256),
    }),
  ),
  orphanedArtifacts: z
    .array(
      z.object({
        artifactType: StoreArtifactTypeSchema,
        artifactKey: z.string().min(1).max(256),
      }),
    )
    .describe(
      'Artifacts the new version no longer manages — provenance released, the space copies untouched',
    ),
  credentialsReset: z
    .boolean()
    .describe(
      'True when an incompatible auth shape placeholder-reset credential slots; the setupChecklist carries the reappeared rows',
    ),
  missingVariables: z.array(z.string()),
  setupChecklist: z.array(PostInstallTaskSchema),
  advisories: z
    .array(SkillDiagnosticSchema)
    .describe(
      'Warnings on the skills the update replaced, such as prose that still names a campaign field the new version drops. None blocks the update.',
    ),
  install: StoreInstallSchema,
});
export type StoreUpdateResponse = z.infer<typeof StoreUpdateResponseSchema>;

export const StoreCustomizedErrorSchema = z.object({
  error: z.string(),
  code: z.literal('STORE_CUSTOMIZED'),
  catalogId: CatalogIdSchema,
  divergence: StoreInstallDivergenceSchema,
});
export type StoreCustomizedError = z.infer<typeof StoreCustomizedErrorSchema>;

export const StoreUpdateErrorBodySchema = StoreInstallErrorBodySchema.extend({
  divergence: StoreInstallDivergenceSchema.optional(),
});
export type StoreUpdateErrorBody = z.infer<typeof StoreUpdateErrorBodySchema>;

/**
 * One update a space following the catalog took on its own (Plan 345 B3), as
 * its Helmsman's context lists it: what moved, how it ended, and the skills a
 * schedule or campaign may need reconciled with.
 */
export const StoreFollowedUpdateSchema = z.object({
  catalogId: CatalogIdSchema,
  name: z.string().min(1).max(256),
  fromVersion: z.number().int().min(1),
  toVersion: z.number().int().min(1),
  at: z.string().datetime(),
  outcome: z
    .enum(['applied', 'customized', 'failed'])
    .describe(
      '`applied`: the update is in. `customized`: local changes kept it out — apply it with store.listing.update, mode `replace_customized`, or keep the local version with mode `keep`. `failed`: the platform tries again on a later use of the space, after a wait that doubles with each failure, and lists a failure that repeats once.',
    ),
  detail: z.string().max(4000).optional(),
  reconcile: z
    .array(z.string().min(1).max(256))
    .describe(
      'Skills the update replaced or stopped managing. Reconcile each schedule and active campaign that runs one: the update is already applied.',
    ),
  setupChecklist: z.array(PostInstallTaskSchema).optional(),
  advisories: z
    .array(SkillDiagnosticSchema)
    .optional()
    .describe(
      'Warnings on the skills the update replaced. None blocked the update. Tell the operator each one.',
    ),
});
export type StoreFollowedUpdate = z.infer<typeof StoreFollowedUpdateSchema>;
