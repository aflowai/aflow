import { z } from 'zod';

/*
 * One step as `GET /v1/sessions/:id/snapshot` lists it. The API server
 * projects these from the page of events it folds. A scripted sidecar that
 * stands in for the server returns the same shape.
 */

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
     * `too_large`: the redacted JSON runs past the snapshot's inline bound.
     * `undecodable`: the inline bytes are not JSON, so nothing can be redacted.
     * `unredactable`: the output is a top-level JSON string. Redaction reads
     * keys, and a string has none, so a secret in it would show.
     * `over_budget`: the output fits its own bound, but the outputs of newer
     * steps in the page have used up the bound on all outputs together.
     */
    reason: z.enum(['too_large', 'undecodable', 'unredactable', 'over_budget']),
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
export type SnapshotValueType = z.infer<typeof SnapshotValueTypeSchema>;
export type SnapshotStepOutput = z.infer<typeof SnapshotStepOutputSchema>;
export type SnapshotStepError = z.infer<typeof SnapshotStepErrorSchema>;
export type SnapshotStep = z.infer<typeof SnapshotStepSchema>;
