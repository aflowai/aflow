import {
  createTenantContext,
  getDatabase,
  withTenantSchema,
  type AgentScheduleRow,
  type NewAgentScheduleRow,
} from '@aflow/database';
import {
  FlowScheduleUpdateInputSchema,
  EVENT_SCHEDULE_MAX_FIRINGS,
  eventScheduleCeilingRefusal,
  getNextCronFireTime,
  isValidTimezone,
  MIN_CRON_INTERVAL_SECONDS,
  SCHEDULE_UPDATE_FIELDS,
  stableStringify,
  validateCronExpression,
  zodIssueMessage,
  type FlowScheduleUpdateInput,
  type ScheduleUpdateField,
} from '@aflow/schemas';
import type { InlineHandlerArgs } from './types.js';
import { emitStepError, emitStepSuccess } from './helpers.js';
import { requireSpaceId } from './spaceScope.js';
import { getCronMinIntervalSeconds } from './scheduleCron.js';
import { tenantScheduleRecordStore, type ScheduleRecordStore } from './scheduleRecordStore.js';
import { pendingWakeRefusal, pendingWakeResumeRemedy } from './scheduleCollision.js';
import {
  scheduleConfigProblem,
  scheduleTargetConfig,
  type ScheduleTargetConfig,
} from './scheduleTargetConfig.js';

export type ScheduleUpdateOutcome =
  | { kind: 'not_found' }
  | { kind: 'deleted' }
  | { kind: 'refused'; code: string; message: string }
  | { kind: 'unchanged'; sent: ScheduleUpdateField[] }
  | { kind: 'updated'; row: AgentScheduleRow; changed: ScheduleUpdateField[] };

function sameInstant(sent: string | null, stored: Date | null): boolean {
  if (sent === null || stored === null) return sent === stored;
  return new Date(sent).getTime() === stored.getTime();
}

/**
 * Write the fields of `input` that differ from the stored schedule. A field
 * sent with its stored value is not a change, and a call that changes nothing
 * is refused rather than answered with a fresh updatedAt: a success that
 * changed nothing reads as done, and the loop guards count only failures.
 */
export async function updateSchedule(
  store: ScheduleRecordStore,
  params: {
    spaceId: string;
    input: FlowScheduleUpdateInput;
    /** The check a new input passes against the version the schedule starts. */
    configProblem: (schedule: ScheduleTargetConfig) => Promise<string | null>;
  },
  now: Date = new Date(),
): Promise<ScheduleUpdateOutcome> {
  const { spaceId, input, configProblem } = params;
  const scheduleId = input.scheduleId ?? input.id;
  if (!scheduleId)
    return {
      kind: 'refused',
      code: 'SCHEDULE_UPDATE_INVALID_INPUT',
      message: 'Send scheduleId or id to identify the schedule.',
    };
  const row = await store.lock(scheduleId, spaceId);
  if (!row) return { kind: 'not_found' };
  if (row.status === 'deleted') return { kind: 'deleted' };

  const sent = SCHEDULE_UPDATE_FIELDS.filter((field) => input[field] !== undefined);
  const set: Partial<NewAgentScheduleRow> = {};
  const changed: ScheduleUpdateField[] = [];

  if (input.status !== undefined && input.status !== row.status) {
    if (input.status !== 'active' && input.status !== 'paused') {
      return {
        kind: 'refused',
        code: 'SCHEDULE_INVALID_STATUS',
        message: 'Only active or paused can be set. Nothing was updated.',
      };
    }
    set.status = input.status;
    changed.push('status');
  }
  if (set.status === 'active' && row.kind === 'one_shot' && row.action === 'start_run') {
    await store.lockWakes(row);
    const [other] = await store.otherActiveWakes(row);
    if (other) {
      const wake = { scheduleId: other.id, name: other.name, firesAt: other.nextFireAt };
      return {
        kind: 'refused',
        code: 'SCHEDULE_PENDING_WAKE',
        message: pendingWakeRefusal(wake, pendingWakeResumeRemedy(wake)),
      };
    }
  }
  if (input.name !== undefined && input.name !== row.name) {
    set.name = input.name;
    changed.push('name');
  }
  if (input.description !== undefined && input.description !== row.description) {
    set.description = input.description;
    changed.push('description');
  }
  if (input.maxFirings !== undefined && input.maxFirings !== row.maxFirings) {
    if (input.maxFirings === null && row.kind === 'on_completion') {
      return {
        kind: 'refused',
        code: 'SCHEDULE_INVALID_MAX_FIRINGS',
        message:
          'Cannot clear maxFirings: an event-driven schedule requires a firing ceiling, because one whose target is its own source would start itself without end. Nothing was updated.',
      };
    }
    if (
      input.maxFirings !== null &&
      row.kind === 'on_completion' &&
      input.maxFirings > EVENT_SCHEDULE_MAX_FIRINGS
    ) {
      return {
        kind: 'refused',
        code: 'SCHEDULE_INVALID_MAX_FIRINGS',
        message: `${eventScheduleCeilingRefusal(input.maxFirings)} Nothing was updated.`,
      };
    }
    set.maxFirings = input.maxFirings;
    changed.push('maxFirings');
  }
  if (input.expiresAt !== undefined && !sameInstant(input.expiresAt, row.expiresAt)) {
    if (input.expiresAt === null && row.kind === 'cron') {
      return {
        kind: 'refused',
        code: 'SCHEDULE_INVALID_EXPIRY',
        message:
          'Cannot clear expiresAt: recurring schedules require an expiry. Nothing was updated.',
      };
    }
    set.expiresAt = input.expiresAt === null ? null : new Date(input.expiresAt);
    changed.push('expiresAt');
  }

  if (input.timezone !== undefined) {
    if (!isValidTimezone(input.timezone)) {
      return {
        kind: 'refused',
        code: 'SCHEDULE_INVALID_TIMEZONE',
        message: `Invalid timezone: ${input.timezone}. Nothing was updated.`,
      };
    }
    if (input.timezone !== row.timezone) {
      set.timezone = input.timezone;
      changed.push('timezone');
    }
  }
  const timezone = input.timezone ?? row.timezone;

  if (input.cron === null && row.kind === 'cron') {
    return {
      kind: 'refused',
      code: 'SCHEDULE_INVALID_CRON',
      message:
        'Cannot clear cron: a cron schedule requires a cron expression. Nothing was updated.',
    };
  }
  if (input.cron != null) {
    if (row.kind !== 'cron') {
      return {
        kind: 'refused',
        code: 'SCHEDULE_NOT_CRON',
        message: `Schedule ${scheduleId} is a ${row.kind} schedule, and cron applies only to a cron schedule. Nothing was updated.`,
      };
    }
    const cronError = validateCronExpression(input.cron);
    if (cronError) {
      return {
        kind: 'refused',
        code: 'SCHEDULE_INVALID_CRON',
        message: `Invalid cron: ${cronError}. Nothing was updated.`,
      };
    }
    const interval = getCronMinIntervalSeconds(input.cron, timezone);
    if (interval !== null && interval < MIN_CRON_INTERVAL_SECONDS) {
      return {
        kind: 'refused',
        code: 'SCHEDULE_CRON_TOO_FAST',
        message: `Cron fires more than once per minute. Minimum interval is ${String(MIN_CRON_INTERVAL_SECONDS)} seconds. Nothing was updated.`,
      };
    }
    if (input.cron !== row.cronExpression) {
      set.cronExpression = input.cron;
      changed.push('cron');
    }
  }
  const cron = input.cron ?? row.cronExpression;
  if (row.kind === 'cron' && cron !== null && ('cronExpression' in set || 'timezone' in set)) {
    const next = getNextCronFireTime(cron, timezone);
    set.nextFireAt = next ? new Date(next) : null;
  }

  // Update changes neither the target nor the pinned version, so the row read
  // here names the version every firing of the new template will start.
  if (
    input.input !== undefined &&
    stableStringify(input.input) !== stableStringify(row.inputTemplate)
  ) {
    const problem = await configProblem({
      ...scheduleTargetConfig(row),
      inputTemplate: input.input,
    });
    if (problem !== null) {
      return {
        kind: 'refused',
        code: 'SCHEDULE_CONFIG_NOT_DECLARED',
        message: `Schedule ${scheduleId} was not updated: ${problem}`,
      };
    }
    set.inputTemplate = input.input;
    changed.push('input');
  }

  if (changed.length === 0) return { kind: 'unchanged', sent };

  set.updatedAt = now;
  const written = await store.write(scheduleId, spaceId, set);
  if (!written) return { kind: 'not_found' };
  return { kind: 'updated', row: written, changed };
}

function unchangedMessage(scheduleId: string, sent: ScheduleUpdateField[]): string {
  if (sent.length === 0) {
    return `Schedule ${scheduleId} was not updated: the call names no field to change. agent.schedule.update takes ${SCHEDULE_UPDATE_FIELDS.join(', ')}.`;
  }
  const fields = sent.join(', ');
  return `Schedule ${scheduleId} was not updated: ${fields} ${sent.length === 1 ? 'holds' : 'hold'} the stored value already, so nothing changed. agent.schedule.get returns the stored values under these names. Send a field with a value that differs from it.`;
}

export async function handleUpdate(
  args: InlineHandlerArgs,
  raw: Record<string, unknown>,
  startTime: number,
): Promise<void> {
  const { context } = args;
  const spaceId = requireSpaceId(context);

  const parsed = FlowScheduleUpdateInputSchema.safeParse(raw);
  if (!parsed.success) {
    await emitStepError(
      args,
      'SCHEDULE_UPDATE_INVALID_INPUT',
      parsed.error.issues
        .map((issue) =>
          issue.path.length > 0
            ? `${issue.path.join('.')}: ${zodIssueMessage(issue)}`
            : zodIssueMessage(issue),
        )
        .join('; '),
      startTime,
      'validation',
    );
    return;
  }
  const input = parsed.data;
  const scheduleId = input.scheduleId ?? input.id;

  const db = getDatabase();
  const outcome = await withTenantSchema(db, createTenantContext(context.tenantId), (tx) =>
    updateSchedule(tenantScheduleRecordStore(tx), {
      spaceId,
      input,
      configProblem: (schedule) => scheduleConfigProblem(tx, context.tenantId, schedule),
    }),
  );

  switch (outcome.kind) {
    case 'not_found':
      await emitStepError(
        args,
        'SCHEDULE_NOT_FOUND',
        `Schedule ${scheduleId} not found in this space.`,
        startTime,
        'not_found',
      );
      return;
    case 'deleted':
      await emitStepError(
        args,
        'SCHEDULE_DELETED',
        `Schedule ${scheduleId} is deleted, and a deleted schedule is not updated. Create a new one with agent.schedule.create.`,
        startTime,
        'validation',
      );
      return;
    case 'refused':
      await emitStepError(args, outcome.code, outcome.message, startTime, 'validation');
      return;
    case 'unchanged':
      await emitStepError(
        args,
        'SCHEDULE_UPDATE_NO_CHANGE',
        unchangedMessage(scheduleId ?? '', outcome.sent),
        startTime,
        'validation',
      );
      return;
    case 'updated':
      await emitStepSuccess(
        args,
        {
          scheduleId: outcome.row.id,
          status: outcome.row.status,
          nextFireAt: outcome.row.nextFireAt ? outcome.row.nextFireAt.toISOString() : null,
          updatedAt: outcome.row.updatedAt.toISOString(),
          changed: outcome.changed,
        },
        startTime,
      );
      return;
  }
}
