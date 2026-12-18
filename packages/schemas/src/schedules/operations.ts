import { z } from 'zod';
import type { OperationRegistration } from '../catalog/operationCatalog.js';
import { buildOperationId } from '../catalog/operationId.js';
import {
  ScheduleActionSchema,
  ScheduleKindSchema,
  ScheduleStatusSchema,
  FlowScheduleSchema,
  SCHEDULE_NAME_MAX_LENGTH,
} from './schedule.js';
import { SCHEDULE_RENEWAL_WINDOW } from './renewal.js';
import { WakeOperationRegistrations } from './wake.js';

// ============================================================================
// Guardrail constants
// ============================================================================

/**
 * The firing ceiling of an event-driven (onFlowComplete) schedule: the one it
 * gets where its creator names none, and the highest it may be given. It has
 * no expiresAt and no minimum interval, and one whose target is its own
 * source starts itself again each time it ends, so only this ceiling stops
 * that loop. A cron schedule has neither problem: it fires at most once a
 * minute and ends at its expiresAt, so it has no ceiling unless one is named.
 */
export const EVENT_SCHEDULE_MAX_FIRINGS = 50;

/** Why an event-driven schedule may not take the ceiling it was given. */
export function eventScheduleCeilingRefusal(maxFirings: number): string {
  return `maxFirings ${String(maxFirings)} is above ${String(EVENT_SCHEDULE_MAX_FIRINGS)}, the most an onFlowComplete schedule may fire. One whose target is its own source starts itself again each time it ends, and only this ceiling stops it. Name ${String(EVENT_SCHEDULE_MAX_FIRINGS)} or fewer.`;
}

/** Maximum future horizon for one-shot schedules (90 days) */
export const ONE_SHOT_MAX_HORIZON_DAYS = 90;

/**
 * How near an active schedule of the same agent a one-shot for target self may
 * fire. Two sessions of one agent starting inside it share one folder, so the
 * create is refused and the caller retimes it. It is never folded into the
 * existing schedule, which would change what the caller asked for.
 */
export const ONE_SHOT_COLLISION_WINDOW_MINUTES = 5;

/** Minimum cron interval in seconds (60s = 1/min) */
export const MIN_CRON_INTERVAL_SECONDS = 60;

// ============================================================================
// Unknown keys
// ============================================================================

/**
 * Keys a caller sends in place of a field a schedule op takes, mapped to the
 * field. `inputTemplate` and `cronExpression` are the stored column names, and
 * `id` is what a read names the schedule by.
 */
const SCHEDULE_FIELD_FOR_KEY: Readonly<Record<string, string>> = {
  inputTemplate: 'input',
  cronExpression: 'cron',
  id: 'scheduleId',
};

const SCHEDULE_FIELD_SPELLING: Readonly<Record<string, string>> = {
  input: 'input: {input: …, config?: {…}}',
};

/**
 * A schedule op's input object. It refuses a key it does not take, naming the
 * field to use, because a dropped key turned an update that changed nothing
 * into a success.
 */
function scheduleOpInput<T extends z.ZodRawShape>(verb: string, shape: T) {
  const operationId = buildOperationId('agent', 'schedule', verb);
  const fields = Object.keys(shape);
  const takes = fields.length > 0 ? `It takes ${fields.join(', ')}` : 'It takes no fields';
  return z
    .object(shape, {
      errorMap: (issue, ctx) =>
        issue.code === z.ZodIssueCode.unrecognized_keys
          ? {
              message: issue.keys
                .map((key) => {
                  const field = SCHEDULE_FIELD_FOR_KEY[key];
                  return field !== undefined && fields.includes(field)
                    ? `${key} is not a field of ${operationId}: use ${SCHEDULE_FIELD_SPELLING[field] ?? field}.`
                    : `${key} is not a field of ${operationId}. ${takes}.`;
                })
                .join(' '),
            }
          : { message: ctx.defaultError },
    })
    .strict();
}

// ============================================================================

/** Default minimum snooze duration: 1 second. */
export const SNOOZE_MIN_MS_DEFAULT = 1_000;

/** Default maximum snooze duration: 15 minutes. */
export const SNOOZE_MAX_MS_DEFAULT = 15 * 60_000;

/** The snooze operation id — derived, never hand-written. */
export const SNOOZE_OPERATION_ID = buildOperationId('agent', 'schedule', 'snooze');

/**
 * Read a positive-integer millisecond knob from the environment, falling
 * back to the default. Guarded for non-Node runtimes (schemas is imported
 * client-side) — `process` may not exist there.
 */
function readEnvMs(name: string, fallback: number): number {
  const raw = typeof process !== 'undefined' ? process.env?.[name] : undefined;
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/**
 * Minimum snooze duration (ms). Env-gated platform config (`SNOOZE_MIN_MS`);
 * requests below it are clamped up, not rejected.
 */
export function getSnoozeMinMs(): number {
  return readEnvMs('SNOOZE_MIN_MS', SNOOZE_MIN_MS_DEFAULT);
}

/**
 * Maximum snooze duration (ms). Env-gated platform config (`SNOOZE_MAX_MS`);
 * requests above it are a validation error — durable waits beyond this are
 * `agent.schedule.create` `resume_run` schedules, not snoozes.
 */
export function getSnoozeMaxMs(): number {
  return readEnvMs('SNOOZE_MAX_MS', SNOOZE_MAX_MS_DEFAULT);
}

/** Clamp a requested snooze duration to the platform minimum. */
export function clampSnoozeDurationMs(requestedMs: number): number {
  return Math.max(requestedMs, getSnoozeMinMs());
}

/**
 * Parse + clamp a snooze input into the effective delay (ms) to apply
 * before dispatch. Throws on invalid input (including durationMs over the
 * platform max) — callers on the workflow-task path surface this as a
 * pre-claim dispatch failure; the session path never reaches it with
 * invalid input (step input validation runs the same schema first).
 */
export function resolveSnoozeDelayMs(input: unknown): number {
  const parsed = SnoozeInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `${SNOOZE_OPERATION_ID} input invalid: ${parsed.error.issues
        .map((i) => i.message)
        .join('; ')}`,
    );
  }
  return clampSnoozeDurationMs(parsed.data.durationMs);
}

// ============================================================================
// agent.schedule.create
// ============================================================================

const RENEWAL_EXCLUDED_FIELDS = [
  'name',
  'description',
  'action',
  'target',
  'targetRunId',
  'scheduledAt',
  'cron',
  'onFlowComplete',
  'input',
  'expiresAt',
  'metadata',
  'maxFirings',
  'timezone',
] as const;

/**
 * A renewal is `renews` alone. Checked on the input as sent, before the
 * default fills `timezone`: after it, a value the caller sent and one the
 * schema supplied look the same.
 */
function refuseRenewalExtras(raw: unknown, ctx: z.RefinementCtx): unknown {
  if (typeof raw !== 'object' || raw === null || !('renews' in raw)) return raw;
  const sent = raw as Record<string, unknown>;
  for (const field of RENEWAL_EXCLUDED_FIELDS) {
    if (sent[field] !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${field} is not used with renews: the successor copies the schedule it renews, its ${field} included. Pass renews alone.`,
        path: [field],
      });
    }
  }
  return raw;
}

/**
 * An ISO 8601 datetime with `Z` or a UTC offset, normalised to the UTC
 * instant. The datetime format admits offsets such as `+24:00` that Date
 * cannot read; those are reported as a validation issue naming `field`.
 */
function utcInstantDatetime(field: string) {
  return z
    .string()
    .datetime({ offset: true })
    .transform((value, ctx) => {
      const instant = new Date(value);
      if (Number.isNaN(instant.getTime())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${field} is not a valid datetime (out-of-range UTC offset)`,
        });
        return z.NEVER;
      }
      return instant.toISOString();
    });
}

const FlowScheduleCreateFieldsSchema = scheduleOpInput('create', {
  renews: z
    .string()
    .uuid()
    .optional()
    .describe(
      `Renew this recurring schedule instead of describing a new one: the successor copies its target, cron, timezone, input, maxFirings and expiresAt, and the schedule it renews expires as the successor takes over. Allowed only within ${String(SCHEDULE_RENEWAL_WINDOW)} firings of its maxFirings while it is active — agent.schedule.get reports renewalDue — and only for the schedule's own creator. A schedule has one successor: renewing it again returns that successor.`,
    ),

  name: z
    .string()
    .min(1)
    .max(SCHEDULE_NAME_MAX_LENGTH)
    .optional()
    .describe(
      "The schedule's name, required unless renewing. A schedule is named by its creator, its target, its name, its kind and, for on_completion, its source agent. A create that matches an active schedule of the same creator on all of them replaces that schedule. Schedules of different creators never replace each other, and neither do schedules of different kinds or sources. Give each schedule of one target and kind its own name to keep them side by side.",
    ),

  /** Why this schedule exists */
  description: z.string().max(2000).optional(),

  // --- Intent ---

  /** What to do: "start_run" (start a new flow run) or "resume_run" (resume a paused run). Required unless renewing. */
  action: ScheduleActionSchema.optional(),

  target: z
    .union([
      z.literal('self'),
      z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('platform-role'), systemRole: z.string().min(1).max(64) }),
        z.object({ kind: z.literal('custom-agent'), agentId: z.string().uuid() }),
      ]),
    ])
    .optional(),

  /** Target run ID (required for resume_run). Use "self" for the current run. */
  targetRunId: z.union([z.string().uuid(), z.literal('self')]).optional(),

  // --- Trigger (exactly one of scheduledAt, cron, or onFlowComplete) ---

  /** One-shot: fire once at this datetime (ISO 8601, `Z` or a UTC offset), stored as the UTC instant. */
  scheduledAt: utcInstantDatetime('scheduledAt').optional(),

  /** Recurring: cron expression (e.g., '0 9 * * 1-5' = weekdays at 9am). */
  cron: z.string().max(100).optional(),

  /** IANA timezone for cron/scheduledAt evaluation (default: UTC) */
  timezone: z.string().default('UTC'),

  /** Event-driven: fire when another agent's run completes. */
  onFlowComplete: z
    .object({
      target: z.union([
        z.literal('self'),
        z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('platform-role'), systemRole: z.string().min(1).max(64) }),
          z.object({ kind: z.literal('custom-agent'), agentId: z.string().uuid() }),
        ]),
      ]),
      status: z.enum(['succeeded', 'failed', 'any_terminal']).default('succeeded'),
    })
    .optional(),

  // --- Input & limits ---

  /**
   * Run input for the scheduled flow. Standard format:
   *   { input: <primary value>, config?: { key: value } }
   * For agent flows, just set input to a string prompt.
   * Supports template expressions: { $now: 'iso' }, { $sourceRef: 'output' },
   * { $schedule: 'id' } (the firing schedule's own id).
   * Required unless renewing.
   */
  input: z
    .object({
      input: z.unknown().optional().describe('Primary input value (string prompt, object, etc.)'),
      config: z.record(z.unknown()).optional().describe('Config overrides keyed by variable ID'),
    })
    .strict()
    .optional(),

  maxFirings: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      `How many times this schedule may fire before it expires. Omit it and a cron schedule has no firing ceiling: it runs until its expiresAt or until its owner deletes it. An onFlowComplete schedule stops after ${String(EVENT_SCHEDULE_MAX_FIRINGS)} firings without one, and may name at most ${String(EVENT_SCHEDULE_MAX_FIRINGS)}. A one-shot (scheduledAt) always fires exactly once regardless. The conversation that created the schedule is told before a ceiling or an expiresAt ends it.`,
    ),

  /** Auto-expire after this datetime (ISO 8601, `Z` or a UTC offset), stored as the UTC instant. Auto-set for recurring schedules if omitted. */
  expiresAt: utcInstantDatetime('expiresAt').optional(),

  /** Arbitrary metadata */
  metadata: z.record(z.unknown()).optional(),
}).superRefine((data, ctx) => {
  if (data.renews !== undefined) return;
  if (data.name === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'name is required, unless renews names a schedule to renew.',
      path: ['name'],
    });
  }
  if (data.action === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        'action is required: "start_run" or "resume_run" — unless renews names a schedule to renew.',
      path: ['action'],
    });
  }
  if (data.input === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        "input is required — it becomes the scheduled run's input — unless renews names a schedule to renew.",
      path: ['input'],
    });
  }

  // --- Action → target consistency ---
  if (data.action === 'start_run') {
    if (!data.target) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'target is required for start_run. Use "self" to schedule the current agent.',
        path: ['target'],
      });
    }
    if (data.targetRunId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'targetRunId is not used with start_run. Did you mean action: "resume_run"?',
        path: ['targetRunId'],
      });
    }
  }
  if (data.action === 'resume_run') {
    if (!data.targetRunId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'targetRunId is required for resume_run. Use "self" to resume the current run.',
        path: ['targetRunId'],
      });
    }
    if (data.target) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'target is not used with resume_run. Did you mean action: "start_run"?',
        path: ['target'],
      });
    }
  }

  // --- Trigger: exactly one of scheduledAt, cron, or onFlowComplete ---
  const triggers = [data.scheduledAt, data.cron, data.onFlowComplete].filter(
    (t) => t !== undefined,
  );
  if (triggers.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        'Provide a trigger: scheduledAt (one-shot), cron (recurring), or onFlowComplete (event-driven).',
      path: ['scheduledAt'],
    });
  }
  if (triggers.length > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Only one trigger allowed: scheduledAt, cron, or onFlowComplete.',
      path: ['cron'],
    });
  }
  if (
    data.onFlowComplete !== undefined &&
    data.maxFirings !== undefined &&
    data.maxFirings > EVENT_SCHEDULE_MAX_FIRINGS
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: eventScheduleCeilingRefusal(data.maxFirings),
      path: ['maxFirings'],
    });
  }
});

export const FlowScheduleCreateInputSchema = z.preprocess(
  refuseRenewalExtras,
  FlowScheduleCreateFieldsSchema,
);
export type FlowScheduleCreateInput = z.infer<typeof FlowScheduleCreateInputSchema>;

export const FlowScheduleCreateOutputSchema = z.object({
  scheduleId: z.string().uuid(),
  name: z.string(),
  kind: ScheduleKindSchema,
  status: ScheduleStatusSchema,
  maxFirings: z.number().int().positive().nullable(),
  nextFireAt: z.string().datetime().nullish(),
  expiresAt: z.string().datetime().nullish(),
  createdAt: z.string().datetime(),
  replacedScheduleIds: z
    .array(z.string().uuid())
    .optional()
    .describe(
      'The active schedules of the same creator, target, name, kind and source that this one replaced. They are deleted and no longer fire. Absent when none was replaced.',
    ),
});
export type FlowScheduleCreateOutput = z.infer<typeof FlowScheduleCreateOutputSchema>;

// ============================================================================
// agent.schedule.get
// ============================================================================

export const FlowScheduleGetInputSchema = scheduleOpInput('get', {
  scheduleId: z.string().uuid(),
});
export type FlowScheduleGetInput = z.infer<typeof FlowScheduleGetInputSchema>;

export const FlowScheduleGetOutputSchema = FlowScheduleSchema;
export type FlowScheduleGetOutput = z.infer<typeof FlowScheduleGetOutputSchema>;

// ============================================================================
// agent.schedule.list
// ============================================================================

export const FlowScheduleListInputSchema = scheduleOpInput('list', {
  status: ScheduleStatusSchema.optional(),
  target: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('platform-role'), systemRole: z.string().min(1).max(64) }),
      z.object({ kind: z.literal('custom-agent'), agentId: z.string().uuid() }),
    ])
    .optional(),
  kind: ScheduleKindSchema.optional(),
  createdByRunId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
});
export type FlowScheduleListInput = z.infer<typeof FlowScheduleListInputSchema>;

export const FlowScheduleListOutputSchema = z.object({
  schedules: z.array(FlowScheduleSchema),
  nextCursor: z.string().nullish(),
  totalCount: z.number().int().nonnegative().optional(),
});
export type FlowScheduleListOutput = z.infer<typeof FlowScheduleListOutputSchema>;

// ============================================================================
// agent.schedule.update
// ============================================================================

/** The stored fields agent.schedule.update writes, each named as the op takes it. */
export const SCHEDULE_UPDATE_FIELDS = [
  'status',
  'cron',
  'timezone',
  'input',
  'expiresAt',
  'maxFirings',
  'name',
  'description',
] as const;
export const ScheduleUpdateFieldSchema = z.enum(SCHEDULE_UPDATE_FIELDS);
export type ScheduleUpdateField = z.infer<typeof ScheduleUpdateFieldSchema>;

export const FlowScheduleUpdateInputSchema = scheduleOpInput('update', {
  ...FlowScheduleSchema.omit({
    status: true,
    cron: true,
    timezone: true,
    input: true,
    expiresAt: true,
    maxFirings: true,
    name: true,
    description: true,
  }).partial().shape,
  scheduleId: z.string().uuid().optional(),
  status: ScheduleStatusSchema.optional(),
  cron: z
    .string()
    .max(100)
    .nullable()
    .optional()
    .describe('A cron schedule requires a cron expression and cannot clear it.'),
  timezone: z.string().optional(),
  input: z
    .object({
      input: z.unknown().optional(),
      config: z.record(z.unknown()).optional(),
    })
    .passthrough()
    .optional()
    .describe(
      'The whole run input, replacing the stored one. agent.schedule.get returns it under the same name.',
    ),
  expiresAt: utcInstantDatetime('expiresAt')
    .nullable()
    .optional()
    .describe(
      'ISO 8601 with Z or a UTC offset, stored as the UTC instant. Recurring schedules require an expiry and cannot clear it.',
    ),
  maxFirings: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      `null clears the firing ceiling of a cron schedule, which then runs until its expiresAt. An event-driven schedule requires a ceiling of at most ${String(EVENT_SCHEDULE_MAX_FIRINGS)} and cannot clear it.`,
    ),
  name: z.string().max(SCHEDULE_NAME_MAX_LENGTH).optional(),
  description: z.string().max(2000).nullable().optional(),
});
export type FlowScheduleUpdateInput = z.infer<typeof FlowScheduleUpdateInputSchema>;

export const FlowScheduleUpdateOutputSchema = z.object({
  scheduleId: z.string().uuid(),
  status: ScheduleStatusSchema,
  nextFireAt: z.string().datetime().nullish(),
  updatedAt: z.string().datetime(),
  changed: z
    .array(ScheduleUpdateFieldSchema)
    .min(1)
    .describe('The fields this call changed. A field sent with its stored value is not listed.'),
});
export type FlowScheduleUpdateOutput = z.infer<typeof FlowScheduleUpdateOutputSchema>;

// ============================================================================
// agent.schedule.delete
// ============================================================================

export const FlowScheduleDeleteInputSchema = scheduleOpInput('delete', {
  scheduleId: z.string().uuid(),
});
export type FlowScheduleDeleteInput = z.infer<typeof FlowScheduleDeleteInputSchema>;

export const FlowScheduleDeleteOutputSchema = z.object({
  scheduleId: z.string().uuid(),
  deleted: z.literal(true),
});
export type FlowScheduleDeleteOutput = z.infer<typeof FlowScheduleDeleteOutputSchema>;

// ============================================================================

export const SnoozeInputSchema = z
  .object({
    /** How long to wait before this step succeeds, in milliseconds. */
    durationMs: z
      .number()
      .int()
      .positive()
      .describe(
        'How long to wait, in milliseconds. Clamped up to the platform minimum; ' +
          'values above the platform maximum are rejected.',
      ),
  })
  .superRefine((data, ctx) => {
    const maxMs = getSnoozeMaxMs();
    if (data.durationMs > maxMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          `durationMs exceeds the maximum snooze of ${String(maxMs)}ms. ` +
          'For longer waits, use agent.schedule.create with action "resume_run" ' +
          '(targetRunId: "self") — a durable schedule is the right primitive for ' +
          'hours/days-scale waits; snooze is intra-run only.',
        path: ['durationMs'],
      });
    }
  });
export type SnoozeInput = z.infer<typeof SnoozeInputSchema>;

export const SnoozeOutputSchema = z.object({
  /** The duration the caller asked for (ms). */
  requestedMs: z.number().int().positive(),
  /** The duration actually waited after clamping (ms). */
  waitedMs: z.number().int().positive(),
  /** When the wait ended and execution resumed (ISO 8601). */
  resumedAt: z.string().datetime(),
});
export type SnoozeOutput = z.infer<typeof SnoozeOutputSchema>;

// ============================================================================
// Operation Registrations
// ============================================================================

export const ScheduleOperationRegistrations: OperationRegistration[] = [
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'create',
    name: 'Create Schedule',
    actionLabel: 'Creating schedule…',
    semanticDescription:
      'Schedule an agent to run at a specific time, on a cron, or when another agent completes. ' +
      'Choose action: "start_run" (requires target — PersistentAgentTarget or "self") or "resume_run" (requires targetRunId, "self" = current run). ' +
      "The input object is passed as the scheduled run's input. " +
      'A schedule is named by its creator, its target, its name, its kind and, for on_completion, its source agent. A create that matches an active schedule on all of them replaces it, and replacedScheduleIds names the one replaced. ' +
      'A recurring schedule near its maxFirings is renewed with renews: <scheduleId> alone — one successor per schedule.',
    tags: ['schedule', 'flow', 'automation'],
    idempotency: 'non_idempotent',
    mutates: true,
    accessMode: 'write',
    usage: {
      oneLine: 'Schedule a flow to run at a time, on a cron, or on flow completion.',
      whenToUse: [
        'Running a task at a specific future time (one-shot — provide scheduledAt)',
        'Setting up recurring work (cron — provide cron expression)',
        'Reacting to another flow completing (provide onFlowComplete)',
        'Snoozing: pause current run, schedule resume later (targetRunId:"self")',
        `Renewing a recurring schedule within ${String(SCHEDULE_RENEWAL_WINDOW)} firings of its maxFirings, so it keeps firing (renews: <scheduleId>, nothing else)`,
      ],
      whenNotToUse: [
        'Running a flow right now — use agent.control.delegate or agent.control.run_step',
      ],
      pitfalls: [
        'input is required — use { input: <value>, config?: {...} } format',
        'For agent flows, input.input is a string prompt',
        'A cron schedule has no firing ceiling unless maxFirings names one. It ends at its expiresAt, 30 days unless set. One given a ceiling is renewed with renews, which keeps its expiresAt',
        "A run that renews the schedule which started it needs that schedule's id: put { $schedule: 'id' } in the schedule's input",
        'A create with the target, name, kind and source of an active schedule of the same creator replaces it. Arming the next wake under the same name leaves one wake, not two. Another creator keeps their schedule of that name. A cron schedule and an on_completion schedule of one name coexist, and so do on_completion schedules of different source agents. A schedule that must run beside another of the same target and kind needs its own name',
        `A one-shot with target "self" is refused within ${String(ONE_SHOT_COLLISION_WINDOW_MINUTES)} minutes either side of an active schedule that starts the same agent. The refusal names that schedule and its fire time. Pick a scheduledAt outside the window`,
        'A one-shot with target "self", or with a target that names the calling agent, is a wake the agent arms for itself. An agent keeps one pending wake of its own per creator. A second one is refused with SCHEDULE_PENDING_WAKE at any distance, and the refusal names the pending wake. Re-arm that wake under its own name to move it, or delete it first. A one-shot the operator asked for is not a wake of the agent and never blocks one',
      ],
      minimalExampleInput: {
        name: 'Check tax reports',
        action: 'start_run',
        scheduledAt: '2026-05-01T09:00:00Z',
        target: 'self',
        input: { input: 'Analyze newly published tax reports' },
      },
    },
    inputZod: FlowScheduleCreateInputSchema,
    outputZod: FlowScheduleCreateOutputSchema,
  },
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'get',
    name: 'Get Schedule',
    actionLabel: 'Fetching schedule…',
    semanticDescription:
      'Get a single flow schedule by ID. Its input and cron are named as agent.schedule.update takes them.',
    tags: ['schedule', 'flow'],
    idempotency: 'idempotent',
    mutates: false,
    accessMode: 'read',
    usage: {
      oneLine: 'Get a schedule by ID.',
      whenToUse: ['Checking the details or status of a specific schedule'],
      whenNotToUse: ['Listing multiple schedules — use agent.schedule.list'],
      minimalExampleInput: { scheduleId: '00000000-0000-0000-0000-000000000000' },
    },
    inputZod: FlowScheduleGetInputSchema,
    outputZod: FlowScheduleGetOutputSchema,
  },
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'list',
    name: 'List Schedules',
    actionLabel: 'Listing schedules…',
    semanticDescription:
      'List flow schedules in the current space with optional filtering by status, kind, or flow.',
    tags: ['schedule', 'flow'],
    idempotency: 'idempotent',
    mutates: false,
    accessMode: 'read',
    usage: {
      oneLine: 'List flow schedules with optional filters.',
      whenToUse: [
        'Checking what schedules exist in the space',
        'Finding schedules created by a specific run',
      ],
      whenNotToUse: ['Fetching a single schedule — use agent.schedule.get'],
      minimalExampleInput: {},
    },
    inputZod: FlowScheduleListInputSchema,
    outputZod: FlowScheduleListOutputSchema,
  },
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'update',
    name: 'Update Schedule',
    actionLabel: 'Updating schedule…',
    semanticDescription:
      'Update a flow schedule: change cron, pause/resume, update input, or modify expiry. ' +
      'Send the result of agent.schedule.get with a writable field edited. Update uses id as the schedule ID and ignores read-only fields. ' +
      'A call that changes no stored field fails.',
    tags: ['schedule', 'flow'],
    idempotency: 'non_idempotent',
    mutates: true,
    accessMode: 'write',
    usage: {
      oneLine: 'Update a schedule (pause, resume, change cron, modify input).',
      whenToUse: [
        'Pausing a schedule temporarily',
        'Changing a cron expression or timezone',
        'Updating the input for future firings',
      ],
      whenNotToUse: ['Deleting a schedule — use agent.schedule.delete'],
      pitfalls: [
        'input replaces the whole stored input: send { input: <value>, config?: {...} }, as agent.schedule.get returns it under input',
        'Read-only fields from agent.schedule.get are ignored. Other unknown keys are refused with the fields to use',
        'A call whose every field already holds the stored value fails: nothing changed. changed in the result lists what did',
        'A deleted schedule is not updated: create a new one',
        'Resuming a paused wake the agent armed for itself is refused with SCHEDULE_PENDING_WAKE while another wake of its own is pending for the same creator. The refusal names that wake. A one-shot the operator asked for resumes as before',
      ],
      minimalExampleInput: { scheduleId: '00000000-0000-0000-0000-000000000000', status: 'paused' },
    },
    inputZod: FlowScheduleUpdateInputSchema,
    outputZod: FlowScheduleUpdateOutputSchema,
  },
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'delete',
    name: 'Delete Schedule',
    actionLabel: 'Deleting schedule…',
    semanticDescription:
      'Soft-delete a flow schedule. The schedule will no longer fire. A schedule already deleted fails: nothing changed.',
    tags: ['schedule', 'flow'],
    idempotency: 'idempotent',
    mutates: true,
    accessMode: 'write',
    usage: {
      oneLine: 'Delete a flow schedule (soft-delete).',
      whenToUse: ['Removing a schedule that is no longer needed'],
      whenNotToUse: [
        'Temporarily disabling a schedule — use agent.schedule.update with status: "paused"',
      ],
      minimalExampleInput: { scheduleId: '00000000-0000-0000-0000-000000000000' },
    },
    inputZod: FlowScheduleDeleteInputSchema,
    outputZod: FlowScheduleDeleteOutputSchema,
  },
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'snooze',
    name: 'Snooze',
    actionLabel: 'Waiting…',
    semanticDescription:
      'Wait in place for durationMs, then continue — the platform sleeps, no compute runs. ' +
      'The wait happens before the step is dispatched, so it costs nothing while waiting. ' +
      'This supersedes sleeping inside a sandbox: never use compute.sandbox.exec to sleep. ' +
      'durationMs is clamped up to the platform minimum; values above the platform maximum ' +
      'are rejected — use agent.schedule.create with action "resume_run" for longer, durable waits.',
    tags: ['schedule', 'wait', 'snooze', 'sleep', 'delay'],
    idempotency: 'idempotent',
    mutates: false,
    accessMode: 'read',
    usage: {
      oneLine: 'Wait durationMs before continuing — the platform sleeps, not a sandbox.',
      whenToUse: [
        'Waiting for an external system to settle before the next step (async job startup, eventual consistency, rate-limit backoff)',
        'Spacing out repeated checks of an external resource within a run',
      ],
      whenNotToUse: [
        'Never use compute.sandbox.exec to sleep (e.g. time.sleep) — snooze waits without spinning up a container or consuming compute',
        'Waits beyond the platform maximum (default 15 minutes) — use agent.schedule.create with action "resume_run" (targetRunId: "self") for durable cross-run waits',
      ],
      pitfalls: [
        'durationMs above the platform maximum is a validation error — switch to agent.schedule.create resume_run schedules for hours/days-scale waits',
        'durationMs below the platform minimum (default 1s) is silently raised to the minimum — check waitedMs in the output for the actual wait',
      ],
      minimalExampleInput: { durationMs: 60000 },
    },
    inputZod: SnoozeInputSchema,
    outputZod: SnoozeOutputSchema,
  },
  ...WakeOperationRegistrations,
];
