import { z } from 'zod';
import {
  EVENT_SCHEDULE_MAX_FIRINGS,
  eventScheduleCeilingRefusal,
  SCHEDULE_NAME_MAX_LENGTH,
  ScheduleKindSchema,
  ScheduleStatusSchema,
  ScheduleActionSchema,
} from '@aflow/schemas';

// ============================================================================
// Route Schemas
// ============================================================================

/**
 * An expiry already in the past describes a schedule that can never usefully
 * run. Accepted silently it produces the worst possible row: `active`, with a
 * next firing the page will happily show, and an end date behind it. An agent
 * asked for "about two days" and wrote a date six months gone; nothing objected,
 * and the operator was shown a schedule that looked armed.
 *
 * Refused with the reason, because the caller is usually a model that can
 * correct itself if told what was wrong with the value it sent.
 */
const futureInstant = (label: string) =>
  z
    .string()
    .datetime()
    .refine((value) => new Date(value).getTime() > Date.now(), {
      message: `${label} is already in the past. Give an instant later than now, or omit it for no expiry.`,
    });

export const CreateScheduleBodySchema = z
  .object({
    name: z.string().min(1).max(SCHEDULE_NAME_MAX_LENGTH),
    description: z.string().max(2000).optional(),
    action: ScheduleActionSchema.default('start_run'),
    flowId: z.string().optional(),
    flowVersion: z.string().optional(),
    targetRunId: z.string().uuid().optional(),
    kind: ScheduleKindSchema,
    cronExpression: z.string().max(100).optional(),
    timezone: z.string().default('UTC'),
    scheduledAt: z.string().datetime().optional(),
    sourceFlowId: z.string().optional(),
    sourceStatus: z.enum(['succeeded', 'failed', 'any_terminal']).optional(),
    inputTemplate: z.record(z.unknown()).default({}),
    maxFirings: z.number().int().positive().optional(),
    expiresAt: futureInstant('expiresAt').optional(),
    metadata: z.record(z.unknown()).optional(),
  })
  .superRefine((body, ctx) => {
    // Plan 321 D11: an on_completion schedule has no expiresAt and no interval,
    // so its firing ceiling is the only thing that stops one whose target is
    // its own source. This route holds it to the same ceiling agent.schedule.create does.
    if (
      body.kind === 'on_completion' &&
      body.maxFirings !== undefined &&
      body.maxFirings > EVENT_SCHEDULE_MAX_FIRINGS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: eventScheduleCeilingRefusal(body.maxFirings),
        path: ['maxFirings'],
      });
    }
  });

/**
 * The ceiling a created schedule is stored with. A one-shot fires once, an
 * on_completion schedule takes {@link EVENT_SCHEDULE_MAX_FIRINGS} unless it
 * names fewer, and a cron schedule has none unless it names one.
 */
export function createdScheduleMaxFirings(body: {
  kind: z.infer<typeof ScheduleKindSchema>;
  maxFirings?: number | undefined;
}): number | null {
  if (body.maxFirings !== undefined) return body.maxFirings;
  if (body.kind === 'one_shot') return 1;
  if (body.kind === 'on_completion') return EVENT_SCHEDULE_MAX_FIRINGS;
  return null;
}

export const UpdateScheduleBodySchema = z.object({
  status: z.enum(['active', 'paused']).optional(),
  why: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Why the schedule is paused or resumed, stamped on it with who did it — pausing the resident schedule pauses the resident.',
    ),
  name: z.string().max(SCHEDULE_NAME_MAX_LENGTH).optional(),
  description: z.string().max(2000).nullable().optional(),
  cronExpression: z.string().max(100).optional(),
  timezone: z.string().optional(),
  inputTemplate: z.record(z.unknown()).optional(),
  expiresAt: futureInstant('expiresAt').nullable().optional(),
});

export const ListSchedulesQuerySchema = z.object({
  status: ScheduleStatusSchema.optional(),
  flowId: z.string().optional(),
  kind: ScheduleKindSchema.optional(),
  limit: z.coerce.number().int().positive().max(100).default(20),
  cursor: z.string().optional(),
});
