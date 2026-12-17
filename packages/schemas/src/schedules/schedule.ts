import { z } from 'zod';

// ============================================================================
// Enums
// ============================================================================

export const ScheduleKindSchema = z.enum([
  'cron', // Recurring on a cron expression
  'one_shot', // Fire once at a specific datetime
  'on_completion', // Fire when another flow's run reaches terminal state
]);
export type ScheduleKind = z.infer<typeof ScheduleKindSchema>;

export const ScheduleActionSchema = z.enum([
  'start_run', // Create a new flow run
  'resume_run', // Resume a paused run (self-snooze pattern)
]);
export type ScheduleAction = z.infer<typeof ScheduleActionSchema>;

export const ScheduleStatusSchema = z.enum([
  'active', // Will fire when conditions are met
  'paused', // Temporarily disabled (manual or programmatic)
  'expired', // One-shot that has fired, past its expiresAt or its maxFirings, or renewed by a successor
  'deleted', // Soft-deleted
]);
export type ScheduleStatus = z.infer<typeof ScheduleStatusSchema>;

export const OverlapPolicySchema = z.enum([
  'skip', // Skip firing if previous run is still active (default)
  'allow', // Allow parallel runs
  'cancel_previous', // Cancel previous run, start new one
]);
export type OverlapPolicy = z.infer<typeof OverlapPolicySchema>;

export const SourceStatusSchema = z.enum(['succeeded', 'failed', 'any_terminal']);
export type SourceStatus = z.infer<typeof SourceStatusSchema>;

// ============================================================================
// Input Template Reference Types
// ============================================================================

export const MemoryRefSchema = z.object({
  $memoryRef: z.string().min(1),
  view: z.enum(['content', 'metadata', 'summary']).default('content'),
});

export const SourceRefSchema = z.object({
  $sourceRef: z.enum(['runId', 'output', 'status', 'input']),
});

export const NowRefSchema = z.object({
  $now: z.enum(['iso', 'date', 'epoch']),
});

/**
 * The schedule that is firing. A renewal copies the template, so the same
 * reference names the successor once it fires.
 */
export const ScheduleRefSchema = z.object({
  $schedule: z.enum(['id']),
});

// ============================================================================
// FlowSchedule Record (API shape)
// ============================================================================

/** The most characters a schedule name holds. */
export const SCHEDULE_NAME_MAX_LENGTH = 200;

export const FlowScheduleSchema = z.object({
  id: z.string().uuid(),
  spaceId: z.string().uuid(),

  name: z.string().min(1).max(SCHEDULE_NAME_MAX_LENGTH),
  description: z.string().max(2000).nullish(),

  action: ScheduleActionSchema,
  flowId: z.string().nullish(),
  flowVersion: z.string().nullish(),
  targetRunId: z.string().uuid().nullish(),

  kind: ScheduleKindSchema,

  /** Named as agent.schedule.create and agent.schedule.update take it. */
  cron: z.string().nullish(),
  timezone: z.string(),

  scheduledAt: z.string().datetime().nullish(),

  sourceFlowId: z.string().nullish(),
  sourceStatus: SourceStatusSchema.nullish(),

  /**
   * The stored run input, named as agent.schedule.create and
   * agent.schedule.update take it. Update accepts read-only fields from a read and ignores them.
   */
  input: z.record(z.unknown()),

  status: ScheduleStatusSchema,
  overlapPolicy: OverlapPolicySchema,
  maxFirings: z.number().int().positive().nullish(),
  firingCount: z.number().int().nonnegative(),
  /** maxFirings less firingCount; null where nothing caps the firings. */
  firingsLeft: z.number().int().nonnegative().nullable(),
  /** Whether `agent.schedule.create` with `renews` would take this schedule over now. */
  renewalDue: z.boolean(),
  lastFiredAt: z.string().datetime().nullish(),
  lastRunId: z.string().uuid().nullish(),
  nextFireAt: z.string().datetime().nullish(),
  expiresAt: z.string().datetime().nullish(),
  lastError: z.string().nullish(),

  createdBy: z.string().nullish(),
  createdByRunId: z.string().uuid().nullish(),
  metadata: z.record(z.unknown()).nullish(),
  /** The schedule this one renews; null where it was created rather than renewed. */
  renewsScheduleId: z.string().uuid().nullish(),

  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type FlowSchedule = z.infer<typeof FlowScheduleSchema>;
