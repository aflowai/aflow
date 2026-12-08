import { z } from 'zod';
import type { OperationRegistration } from '../catalog/operationCatalog.js';
import { buildOperationId } from '../catalog/operationId.js';
import { WAKE_DEFAULT_KEY, WakeInputSchema, WakeKeySchema } from '../runtime/waits.js';

// ============================================================================
// A conversation's own wake
// ============================================================================

export const WAKE_OPERATION_ID = buildOperationId('agent', 'schedule', 'wake');
export const CANCEL_WAKE_OPERATION_ID = buildOperationId('agent', 'schedule', 'cancel_wake');

/**
 * The soonest a wake may come due. A shorter cadence asked of a model is a
 * poller, and the event-driven turn rate would defer it anyway.
 */
export const WAKE_MIN_DELAY_SECONDS = 60;

/**
 * The latest a wake may come due, from when it is armed: long enough to hold
 * a position over a weekend. A longer wait is a schedule (`agent.schedule.create`).
 */
export const WAKE_HORIZON_MAX_SECONDS = 7 * 24 * 60 * 60;

/** How many keys one conversation may hold armed at once. */
export const MAX_ARMED_WAKES_PER_CONVERSATION = 8;

const keyField = WakeKeySchema.optional().describe(
  `The slot this wake holds. One wake per key: arming a key you hold already replaces that wake. Default "${WAKE_DEFAULT_KEY}".`,
);

export const WakeArmInputSchema = z
  .object({
    delaySeconds: z
      .number()
      .int()
      .min(WAKE_MIN_DELAY_SECONDS)
      .max(WAKE_HORIZON_MAX_SECONDS)
      .optional()
      .describe('Wake this long from now, in seconds: 1800 is in 30 minutes.'),
    at: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        'Wake at this instant, ISO 8601 with its offset: 2026-12-08T18:00:00+01:00 is 18:00 in Paris.',
      ),
    input: WakeInputSchema.describe(
      'What your next turn reads when the wake arrives: the check to make and what you know now.',
    ),
    key: keyField,
  })
  .strict()
  .superRefine((data, ctx) => {
    const given = [data.delaySeconds, data.at].filter((value) => value !== undefined).length;
    if (given !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          given === 0
            ? 'Name when to wake: delaySeconds (from now) or at (an instant).'
            : 'Name one of delaySeconds and at, not both.',
        path: ['delaySeconds'],
      });
    }
  });
export type WakeArmInput = z.infer<typeof WakeArmInputSchema>;

const ArmedWakeSchema = z.object({
  wakeId: z.string().uuid(),
  key: z.string(),
  dueAt: z.string().datetime(),
});

export const WakeArmOutputSchema = ArmedWakeSchema.extend({
  state: z.literal('armed'),
  superseded: ArmedWakeSchema.optional().describe(
    'The wake this key held before, which no longer arrives.',
  ),
});
export type WakeArmOutput = z.infer<typeof WakeArmOutputSchema>;

export const WakeCancelInputSchema = z.object({ key: keyField }).strict();
export type WakeCancelInput = z.infer<typeof WakeCancelInputSchema>;

export const WakeCancelOutputSchema = ArmedWakeSchema.extend({
  state: z.literal('cancelled'),
});
export type WakeCancelOutput = z.infer<typeof WakeCancelOutputSchema>;

/**
 * When a wake armed at `nowMs` comes due, or why it may not. An `at` sooner
 * than the minimum is refused, not raised: it is usually a wrong date or
 * offset, and the refusal names the time now.
 */
export function resolveWakeDueAt(
  input: Pick<WakeArmInput, 'delaySeconds' | 'at'>,
  nowMs: number,
): { dueAtMs: number } | { refusal: string } {
  if (input.delaySeconds !== undefined) return { dueAtMs: nowMs + input.delaySeconds * 1000 };
  const at = input.at ?? '';
  const dueAtMs = Date.parse(at);
  const now = new Date(nowMs).toISOString();
  if (!Number.isFinite(dueAtMs)) {
    return { refusal: `at "${at}" is no instant. It is now ${now}.` };
  }
  if (dueAtMs < nowMs + WAKE_MIN_DELAY_SECONDS * 1000) {
    return {
      refusal: `at ${at} is less than ${String(WAKE_MIN_DELAY_SECONDS)} seconds from now. It is now ${now}. Check its date and its offset.`,
    };
  }
  if (dueAtMs > nowMs + WAKE_HORIZON_MAX_SECONDS * 1000) {
    return {
      refusal: `at ${at} is more than ${String(WAKE_HORIZON_MAX_SECONDS / 86_400)} days from now. It is now ${now}. For a longer wait, use agent.schedule.create.`,
    };
  }
  return { dueAtMs };
}

export const WakeOperationRegistrations: OperationRegistration[] = [
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'wake',
    name: 'Arm Wake',
    actionLabel: 'Arming a wake…',
    semanticDescription:
      'Wake this conversation later with an input you write now: in delaySeconds, or at an instant. ' +
      'End your turn after it. When the wake comes due, your next turn starts and reads the input. ' +
      'A turn still running then reads it as soon as that turn ends.',
    tags: ['schedule', 'wake', 'wait', 'later', 'timer'],
    idempotency: 'non_idempotent',
    mutates: true,
    accessMode: 'write',
    usage: {
      oneLine: 'Wake this conversation in N seconds or at an instant, with an input for that turn.',
      whenToUse: [
        'Checking again later in this conversation: wake in 30 minutes, or at 18:00, with what to check',
        'Holding a position or a task open between turns, and arming the next wake from each one',
      ],
      whenNotToUse: [
        'Waiting on a run, a plan step, a pull request or an Action Center item — use workflow.wait, which the event ends',
        'Starting an agent on a cron or after another run — use agent.schedule.create',
      ],
      pitfalls: [
        'A wake reaches only this conversation, and only while it lives. A Runner whose task ends first is not woken, and the wake is logged as undelivered',
        'One wake per key: arming the same key again replaces the wake there, and superseded names it',
        'Each wake arrives once. To keep checking, arm the next wake from the turn it starts',
      ],
      minimalExampleInput: {
        delaySeconds: 1800,
        input: 'Read the AAPL position and its open orders. Exit if the price is below 182.50.',
      },
    },
    inputZod: WakeArmInputSchema,
    outputZod: WakeArmOutputSchema,
  },
  {
    stepType: 'agent',
    group: 'schedule',
    verb: 'cancel_wake',
    name: 'Cancel Wake',
    actionLabel: 'Cancelling a wake…',
    semanticDescription:
      'Cancel the wake this conversation holds under a key, so it never arrives. A key holding no wake fails: nothing changed. ' +
      'A second cancel of one key fails for that reason.',
    tags: ['schedule', 'wake'],
    idempotency: 'non_idempotent',
    mutates: true,
    accessMode: 'write',
    usage: {
      oneLine: 'Cancel a wake this conversation armed.',
      whenToUse: ['The check a wake was armed for is no longer wanted'],
      whenNotToUse: [
        'Moving a wake to another time — arm the same key again with agent.schedule.wake',
      ],
      minimalExampleInput: { key: WAKE_DEFAULT_KEY },
    },
    inputZod: WakeCancelInputSchema,
    outputZod: WakeCancelOutputSchema,
  },
];
