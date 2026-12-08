import {
  MAX_ARMED_WAKES_PER_CONVERSATION,
  WAKE_DEFAULT_KEY,
  WakeArmInputSchema,
  WakeCancelInputSchema,
  resolveWakeDueAt,
  type WakeArmOutput,
  type WakeCancelOutput,
} from '@aflow/schemas';
import { armWake, cancelWake, readArmedWakes, type ArmedWake } from '@aflow/cybernetic-runtime';
import type { InlineHandlerArgs } from './types.js';
import { emitStepError, emitStepSuccess } from './helpers.js';
import { requireSpaceId } from './spaceScope.js';

function issues(error: {
  issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; message: string }>;
}): string {
  return error.issues
    .map((issue) =>
      issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    )
    .join('; ');
}

function wakeView(wake: ArmedWake) {
  return { wakeId: wake.wakeId, key: wake.key, dueAt: new Date(wake.dueAtMs).toISOString() };
}

/**
 * `agent.schedule.wake`: arm this conversation's wake under its key. The wake
 * is a wait the delivery cycle ends when its time comes, and its next turn
 * reads the input (`@aflow/cybernetic-runtime` `armWake`).
 */
export async function handleWakeArm(
  args: InlineHandlerArgs,
  input: unknown,
  startTime: number,
  nowMs: number = Date.now(),
): Promise<void> {
  const parsed = WakeArmInputSchema.safeParse(input);
  if (!parsed.success) {
    await emitStepError(
      args,
      'INVALID_WAKE',
      `The wake was not armed: ${issues(parsed.error)}`,
      startTime,
      'validation',
    );
    return;
  }
  const due = resolveWakeDueAt(parsed.data, nowMs);
  if ('refusal' in due) {
    await emitStepError(
      args,
      'INVALID_WAKE',
      `The wake was not armed: ${due.refusal}`,
      startTime,
      'validation',
    );
    return;
  }
  const key = parsed.data.key ?? WAKE_DEFAULT_KEY;
  const ref = { tenantId: args.context.tenantId, sessionId: args.context.runId };
  const result = await armWake(
    args.redis,
    {
      ...ref,
      spaceId: requireSpaceId(args.context),
      key,
      input: parsed.data.input,
      dueAtMs: due.dueAtMs,
    },
    nowMs,
  );
  if ('refused' in result) {
    const held = (await readArmedWakes(args.redis, ref)).map((wake) => wake.key);
    await emitStepError(
      args,
      'TOO_MANY_WAKES',
      `The wake was not armed: this conversation holds ${String(MAX_ARMED_WAKES_PER_CONVERSATION)} wakes already, under ${held.join(', ')}. Arm one of those keys again, or cancel one with agent.schedule.cancel_wake.`,
      startTime,
      'validation',
    );
    return;
  }
  const output: WakeArmOutput = {
    ...wakeView(result.armed),
    state: 'armed',
    ...(result.superseded !== undefined ? { superseded: wakeView(result.superseded) } : {}),
  };
  await emitStepSuccess(args, output, startTime);
}

/**
 * `agent.schedule.cancel_wake`: cancel the wake this conversation holds under
 * a key. A key holding none fails, because nothing changed.
 */
export async function handleWakeCancel(
  args: InlineHandlerArgs,
  input: unknown,
  startTime: number,
): Promise<void> {
  const parsed = WakeCancelInputSchema.safeParse(input);
  if (!parsed.success) {
    await emitStepError(
      args,
      'INVALID_WAKE',
      `No wake was cancelled: ${issues(parsed.error)}`,
      startTime,
      'validation',
    );
    return;
  }
  const key = parsed.data.key ?? WAKE_DEFAULT_KEY;
  const ref = { tenantId: args.context.tenantId, sessionId: args.context.runId };
  const cancelled = await cancelWake(args.redis, { ...ref, key });
  if (cancelled === null) {
    const held = (await readArmedWakes(args.redis, ref)).map((wake) => wake.key);
    await emitStepError(
      args,
      'WAKE_NOT_ARMED',
      `No wake was cancelled: this conversation holds none under "${key}". ` +
        (held.length > 0
          ? `It holds wakes under ${held.join(', ')}.`
          : 'It holds no wake. One that came due already is arriving, and cannot be cancelled.'),
      startTime,
      'validation',
    );
    return;
  }
  const output: WakeCancelOutput = { ...wakeView(cancelled), state: 'cancelled' };
  await emitStepSuccess(args, output, startTime);
}
