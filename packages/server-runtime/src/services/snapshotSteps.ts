import { z } from 'zod';
import {
  ErrorClassificationSchema,
  getFailedRunFallbackMessage,
  isRunScopedPayloadRef,
  parsePayloadRef,
  redactSensitive,
  shouldExposeFailedRunUserError,
  toFailedRunDisplay,
  WRITE_PREVIEW_MAX_CHARS,
} from '@aflow/schemas';
import type { AflowError, ApiSessionEvent, UserFacingError } from '@aflow/schemas';

/**
 * The longest redacted JSON a step output may carry inline in the snapshot.
 * It is the bound the write preview puts on the redacted value it shows. An
 * output past it is replaced by its size and type, and the step stays listed.
 */
export const SNAPSHOT_STEP_OUTPUT_MAX_CHARS = WRITE_PREVIEW_MAX_CHARS;

export const SnapshotStepStatusSchema = z.enum([
  'scheduled',
  'running',
  'paused',
  'retrying',
  'succeeded',
  'failed',
]);

export const SnapshotValueTypeSchema = z.enum([
  'object',
  'array',
  'string',
  'number',
  'boolean',
  'null',
]);

/**
 * What the snapshot shows of one step's output. Every variant but `value`
 * stands in for an output the snapshot does not carry, and says why.
 */
export const SnapshotStepOutputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('value'),
    /** The output with the value of every sensitive-looking key replaced by `[redacted]`. */
    value: z.unknown(),
    /** Bytes of the stored output, before redaction. */
    bytes: z.number().int().nonnegative(),
    /** Whether redaction replaced at least one value. */
    redacted: z.boolean(),
  }),
  z.object({
    kind: z.literal('omitted'),
    /**
     * `too_large`: the redacted JSON runs past `SNAPSHOT_STEP_OUTPUT_MAX_CHARS`.
     * `undecodable`: the inline bytes are not JSON, so nothing can be redacted.
     */
    reason: z.enum(['too_large', 'undecodable']),
    bytes: z.number().int().nonnegative(),
    /** JSON type of the output, `null` where it does not decode. */
    type: SnapshotValueTypeSchema.nullable(),
  }),
  z.object({
    kind: z.literal('stored'),
    /** The payload store holds the output. The snapshot does not read it. */
    payloadRef: z.string(),
    /** `bin` is a binary payload. `null` where the ref is not in canonical form. */
    encoding: z.enum(['json', 'bin']).nullable(),
    /** Whether `GET /v1/payloads?ref=` serves this ref. */
    readable: z.boolean(),
  }),
]);

export const SnapshotStepErrorSchema = z.object({
  code: z.string().nullable(),
  /**
   * The step's own message where its classification may be shown, and the
   * generic failure message otherwise, by the rule the session failure follows.
   */
  message: z.string(),
  retryable: z.boolean().nullable(),
});

export const SnapshotStepSchema = z.object({
  stepExecutionId: z.string(),
  stepId: z.string().nullable(),
  stepName: z.string().nullable(),
  stepType: z.string().nullable(),
  operationId: z.string().nullable(),
  attempt: z.number().int().positive().nullable(),
  status: SnapshotStepStatusSchema,
  /** Timestamp of the step's first event in the page. */
  firstSeenAt: z.string(),
  /** Timestamp of the step's latest event in the page. */
  lastSeenAt: z.string(),
  /** `null` until the step succeeds, and for a step that produced no output ref. */
  output: SnapshotStepOutputSchema.nullable(),
  /** `null` unless the step's latest event is a failure. */
  error: SnapshotStepErrorSchema.nullable(),
});

export type SnapshotStepStatus = z.infer<typeof SnapshotStepStatusSchema>;
export type SnapshotStepOutput = z.infer<typeof SnapshotStepOutputSchema>;
export type SnapshotStepError = z.infer<typeof SnapshotStepErrorSchema>;
export type SnapshotStep = z.infer<typeof SnapshotStepSchema>;

/**
 * What a stored error shows, by the rule the SessionFailed fold applies. The
 * snapshot's session failure and each step's error read it. An internal, transient or unclassified failure
 * shows the generic message, never its own text, because that text is written
 * for operators reading logs.
 */
export function failedRunDisplay(stored: {
  code: string;
  message: string;
  classification: AflowError['classification'] | undefined;
  retryable: boolean;
}): { errorMessage: string; userError: UserFacingError | null } {
  const { classification } = stored;
  if (classification === undefined || !shouldExposeFailedRunUserError(classification)) {
    return { errorMessage: getFailedRunFallbackMessage(classification), userError: null };
  }
  const display = toFailedRunDisplay({
    code: stored.code,
    message: stored.message,
    classification,
    retryable: stored.retryable,
    timestamp: new Date().toISOString(),
  });
  return { errorMessage: display.errorMessage, userError: display.userError ?? null };
}

function inlineBody(ref: string): { bytes: number; text: string } {
  const body = ref.startsWith('inline:error:')
    ? ref.slice('inline:error:'.length)
    : ref.slice('inline:'.length);
  const buffer = Buffer.from(body, 'base64');
  return { bytes: buffer.length, text: buffer.toString('utf8') };
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function valueType(value: unknown): z.infer<typeof SnapshotValueTypeSchema> {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') return type;
  return 'object';
}

/** The snapshot's view of one output ref. */
export function projectStepOutput(ref: string): SnapshotStepOutput {
  if (!ref.startsWith('inline:')) {
    const parsed = parsePayloadRef(ref);
    return {
      kind: 'stored',
      payloadRef: ref,
      encoding: parsed?.form === 'object' ? parsed.extension : null,
      readable: isRunScopedPayloadRef(parsed),
    };
  }
  const body = inlineBody(ref);
  const decoded = parseJson(body.text);
  if (!decoded.ok) {
    return { kind: 'omitted', reason: 'undecodable', bytes: body.bytes, type: null };
  }
  const value = redactSensitive(decoded.value);
  const json = JSON.stringify(value);
  if (json.length > SNAPSHOT_STEP_OUTPUT_MAX_CHARS) {
    return {
      kind: 'omitted',
      reason: 'too_large',
      bytes: body.bytes,
      type: valueType(decoded.value),
    };
  }
  return {
    kind: 'value',
    value,
    bytes: body.bytes,
    redacted: json !== JSON.stringify(decoded.value),
  };
}

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(record: Record<string, unknown> | undefined, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function inlineError(ref: string | undefined): Record<string, unknown> | undefined {
  if (!ref?.startsWith('inline:')) return undefined;
  const decoded = parseJson(inlineBody(ref).text);
  if (!decoded.ok) return undefined;
  const top = plainRecord(decoded.value);
  return plainRecord(top?.['error']) ?? top;
}

/** A failed step's error, shown by the rule the session failure follows. */
export function projectStepError(event: ApiSessionEvent): SnapshotStepError {
  const metadata = event.metadata;
  const stored = inlineError(event.data.errorRef);
  const code = stringField(metadata, 'errorCode') ?? stringField(stored, 'code');
  const message = stringField(metadata, 'errorMessage') ?? stringField(stored, 'message');
  const parsedClassification = ErrorClassificationSchema.safeParse(
    metadata?.['errorClassification'] ?? metadata?.['classification'] ?? stored?.['classification'],
  );
  const classification = parsedClassification.success ? parsedClassification.data : undefined;
  const retryableRaw = metadata?.['retryable'] ?? stored?.['retryable'];
  const retryable = typeof retryableRaw === 'boolean' ? retryableRaw : null;
  const shown =
    message === null
      ? getFailedRunFallbackMessage(classification)
      : failedRunDisplay({
          code: code ?? 'STEP_FAILED',
          message,
          classification,
          retryable: retryable ?? false,
        }).errorMessage;
  return { code, message: shown, retryable };
}

const STATUS_BY_EVENT: Partial<Record<string, SnapshotStepStatus>> = {
  StepScheduled: 'scheduled',
  StepStarted: 'running',
  StepPaused: 'paused',
  StepSucceeded: 'succeeded',
  StepFailed: 'failed',
};

/**
 * The steps the page's events name, in the order each first appears.
 *
 * Read from the page the conversation folds, so the steps and the conversation
 * share one watermark. A step whose events all precede the page is not listed,
 * and the snapshot's `hasOlder` says that such history exists.
 */
export function projectSnapshotSteps(events: readonly ApiSessionEvent[]): SnapshotStep[] {
  const steps = new Map<string, SnapshotStep>();
  for (const event of events) {
    const status = STATUS_BY_EVENT[event.eventType];
    const stepExecutionId = event.stepExecutionId;
    if (status === undefined || stepExecutionId === undefined) continue;
    const metadata = event.metadata;
    const prior = steps.get(stepExecutionId);
    const willRetry = event.eventType === 'StepFailed' && metadata?.['willRetry'] === true;
    const payloadRef = event.data.payloadRef;
    steps.set(stepExecutionId, {
      stepExecutionId,
      stepId: event.data.stepId ?? prior?.stepId ?? null,
      stepName: stringField(metadata, 'stepName') ?? prior?.stepName ?? null,
      stepType: event.data.stepType ?? prior?.stepType ?? null,
      operationId: stringField(metadata, 'operationId') ?? prior?.operationId ?? null,
      attempt: event.data.attempt ?? prior?.attempt ?? null,
      status: willRetry ? 'retrying' : status,
      firstSeenAt: prior?.firstSeenAt ?? event.timestamp,
      lastSeenAt: event.timestamp,
      output:
        event.eventType === 'StepSucceeded' && payloadRef !== undefined
          ? projectStepOutput(payloadRef)
          : null,
      error: event.eventType === 'StepFailed' ? projectStepError(event) : null,
    });
  }
  return [...steps.values()];
}
