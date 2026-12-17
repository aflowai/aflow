import { z } from 'zod';

/**
 * The value a `literal` binding carries. Any JSON value, and never absent, so
 * a binding written without its value is refused rather than resolved empty.
 */
export const LiteralBindingValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  z.record(z.unknown()),
]);

// ============================================================================
// Task Input Binding Schema (104j §6.2)
// ============================================================================

/**
 * Declarative binding for a task input field.
 *
 * Discriminated union over `kind` — each variant declares where the
 * value comes from. The Driver resolves bindings at task-launch time
 * and overlays them onto `task.inputs`.
 */
export const WorkflowTaskInputBindingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('run_input'),
    /** Dot path into the run input object (e.g. "goal" or "rationale.notes"). */
    path: z.string().min(1).max(200),
  }),
  z.object({
    kind: z.literal('task_output'),
    /** Task ID of the upstream producer. Must be in dependsOn closure. */
    taskId: z.string().min(1).max(64),
    /** Dot path into the task's structured output. Absent = whole output. */
    path: z.string().max(200).optional(),
  }),
  z.object({
    kind: z.literal('task_summary'),
    /** Task ID of the upstream producer. Must be in dependsOn closure. */
    taskId: z.string().min(1).max(64),
  }),
  z.object({
    /** Resolves to the failure an upstream task recorded, as text, and is
     *  absent where that task did not fail. A failed producer reaches a
     *  consumer only where it was optional, so this is how a later task
     *  records why an optional task produced nothing. */
    kind: z.literal('task_failure'),
    /** Task ID of the upstream task. Must be in dependsOn closure. */
    taskId: z.string().min(1).max(64),
  }),
  z.object({
    kind: z.literal('campaign_input'),
    /** Dot path into the campaign config (e.g. "competitionSlug"). The head
     *  segment must name a declared campaign-contract field. */
    path: z.string().min(1).max(200),
  }),
  z.object({
    /** Resolves to `value` itself, the same for every run. A fixed input an
     *  author sets on the task, such as a value a campaign used to supply. */
    kind: z.literal('literal'),
    value: LiteralBindingValueSchema,
  }),
  z.object({
    kind: z.literal('system_feedback'),
  }),
  z.object({
    /** Resolves to the run's single pinned GitHub connection (an
     *  `api_bindings.bindingId`). No args — the campaign identity is one repo
     *  on one connection. The api executor pins this exact binding instead of
     *  scope-resolving an arbitrary GitHub account. */
    kind: z.literal('connection_binding'),
  }),
  z.object({
    /** Resolves to the task-targeted active learning set for the run's
     *  skill (and campaign, when one is bound), rendered as a compact
     *  text block — one `- [category] observation → recommendation` line
     *  per learning, trajectory line first; `''` when the set is empty.
     *  Platform-resolved at dispatch; no args. */
    kind: z.literal('learning_set'),
  }),
  z.object({
    /** Resolves to the id of the run the task belongs to — what a record the
     *  run leaves behind names its owner by. Platform-resolved at dispatch. */
    kind: z.literal('run_id'),
  }),
  z.object({
    /** Resolves to the run's space's autonomy setting, every field present
     *  (`ResolvedSpaceAutonomyPolicy`: `autonomy`, `storeUpdates`), read when
     *  the task is dispatched (Plan 345 D). Platform-resolved; no args. */
    kind: z.literal('space_autonomy'),
  }),
  z.object({
    /** Resolves to the time the task is dispatched, as epoch milliseconds,
     *  shifted by `offsetMs` — a cut-off to compare a stored time against
     *  is `offsetMs` below zero. `format: 'iso'` gives the same instant as
     *  an ISO 8601 string, for an input that takes a datetime. Platform-resolved
     *  at dispatch. */
    kind: z.literal('clock'),
    offsetMs: z.number().int().optional(),
    format: z.enum(['epoch_ms', 'iso']).optional(),
  }),
  z.object({
    kind: z.literal('artifact_binding'),
    /** Bundle that ships the artifact seed. Authored explicitly on
     *  the workflow task (the install-time `artifact_bindings` PK is
     *  `(spaceId, bundleId, bindingId)`). */
    bundleId: z.string().min(1).max(128),
    /** Stable binding identifier within the bundle. Matches the
     *  `bindingId` on a `BundleArtifactSeed` and the manifest's
     *  `uiOutput.bindingId`. */
    bindingId: z.string().min(1).max(128),
  }),
]);
export type WorkflowTaskInputBinding = z.infer<typeof WorkflowTaskInputBindingSchema>;

// ============================================================================
// Task Output Promotion Schema (104j §6.3)
// ============================================================================

/**
 * Declares how a task's output is promoted into workflow-run state.
 *
 * Discriminated union over `kind` — each variant declares what to
 * extract and which state variable to write it to.
 */
export const WorkflowTaskOutputPromotionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('output_root'),
    /** State variable to write the whole structured task output into. */
    toState: z.string().min(1).max(64),
  }),
  z.object({
    kind: z.literal('output_path'),
    /** Dot path within the structured output. */
    path: z.string().min(1).max(200),
    /** State variable to write the extracted value into. */
    toState: z.string().min(1).max(64),
  }),
  z.object({
    kind: z.literal('metric'),
    /** Metric key within the task's metrics object. */
    metric: z.string().min(1).max(64),
    /** State variable to write the metric value into. */
    toState: z.string().min(1).max(64),
  }),
  z.object({
    kind: z.literal('task_summary'),
    /** State variable to write the task's prose summary into. */
    toState: z.string().min(1).max(64),
  }),
]);
export type WorkflowTaskOutputPromotion = z.infer<typeof WorkflowTaskOutputPromotionSchema>;
