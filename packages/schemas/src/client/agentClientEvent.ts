import { z } from 'zod';

/**
 * The events `@aflow/agent-client` gives a host app (Plan 348 §3.2).
 *
 * Every event is derived from one fold of `SessionEvent` values with the
 * run-view reducer, so a host sees the same events whichever transport moved
 * them. A cursor is opaque to the host: on the sidecar it is the session
 * stream's event id. A live delta names nothing durable, so its cursor is null.
 */
const AgentClientEventBaseSchema = z.object({
  sessionId: z.string().min(1),
  /** ISO 8601 time of the session event the client event was derived from. */
  at: z.string().datetime(),
  cursor: z.string().min(1).nullable(),
});

export const AgentClientStatusSchema = z.enum([
  'running',
  'waiting_for_user',
  'waiting_for_approval',
  'completed',
  'failed',
  'cancelled',
]);
export type AgentClientStatus = z.infer<typeof AgentClientStatusSchema>;

/** Why a session failed, as the session's own failure event states it. */
export const AgentClientRunErrorSchema = z.object({
  code: z.string().nullable(),
  message: z.string(),
  /** The stored error's own word on whether running the session again may succeed. */
  retryable: z.boolean().nullable(),
});
export type AgentClientRunError = z.infer<typeof AgentClientRunErrorSchema>;

export const AgentClientApprovalKindSchema = z.enum([
  'human_input',
  'human_approval',
  'write_approval',
  'mcp_elicitation',
]);
export type AgentClientApprovalKind = z.infer<typeof AgentClientApprovalKindSchema>;

export const AgentClientApprovalOutcomeSchema = z.enum([
  'approved',
  'rejected',
  'answered',
  /** The approval left the session without an answer the client can read, such as a timeout. */
  'closed',
]);
export type AgentClientApprovalOutcome = z.infer<typeof AgentClientApprovalOutcomeSchema>;

export const AgentClientStatusEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('status'),
  status: AgentClientStatusSchema,
  /** Set when `status` is `failed`, and null otherwise. */
  error: AgentClientRunErrorSchema.nullable(),
});

export const AgentClientUserMessageEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('message.user'),
  messageId: z.string().min(1),
  text: z.string(),
});

export const AgentClientDeltaEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('message.delta'),
  /** The id the reply in flight carries in `RunViewState.messages`. */
  messageId: z.string().min(1),
  stepExecutionId: z.string().min(1),
  /** The whole reply so far, not the increment. */
  text: z.string(),
});

export const AgentClientAssistantMessageEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('message.assistant'),
  /** Equal to the `message.delta` id when the reply streamed. */
  messageId: z.string().min(1),
  text: z.string(),
  stepExecutionId: z.string().nullable(),
});

export const AgentClientToolStartedEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('tool.started'),
  stepExecutionId: z.string().min(1),
  operation: z.string().min(1),
  /** The step's own name, as the agent definition or the agent's call gave it. */
  label: z.string().nullable(),
  parentStepExecutionId: z.string().nullable(),
});

export const AgentClientToolFinishedEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('tool.finished'),
  stepExecutionId: z.string().min(1),
  operation: z.string().min(1),
  outcome: z.enum(['succeeded', 'failed']),
  /** Read it with `Session.readPayload`. */
  outputRef: z.string().nullable(),
  error: z.object({ code: z.string().nullable(), message: z.string() }).nullable(),
});

export const AgentClientApprovalRequestedEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('approval.requested'),
  /** The id `Session.respond` takes. */
  approvalId: z.string().min(1),
  kind: AgentClientApprovalKindSchema,
  stepExecutionId: z.string().min(1),
  title: z.string().nullable(),
  body: z.string(),
  /** Structured data the person reviews beside the body. */
  reviewData: z.unknown(),
  /** JSON Schema of the response the approval expects, where it declares one. */
  responseSchema: z.record(z.unknown()).nullable(),
});

export const AgentClientApprovalSettledEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('approval.settled'),
  approvalId: z.string().min(1),
  kind: AgentClientApprovalKindSchema,
  outcome: AgentClientApprovalOutcomeSchema,
});

export const AgentClientNoticeEventSchema = AgentClientEventBaseSchema.extend({
  type: z.literal('notice'),
  /**
   * `interrupted`, `stalled`, `system` for any other line the session wrote to
   * the conversation, or `stream_error` when the transport's stream failed.
   */
  code: z.string().min(1),
  text: z.string(),
});

export const AgentClientEventSchema = z.discriminatedUnion('type', [
  AgentClientStatusEventSchema,
  AgentClientUserMessageEventSchema,
  AgentClientDeltaEventSchema,
  AgentClientAssistantMessageEventSchema,
  AgentClientToolStartedEventSchema,
  AgentClientToolFinishedEventSchema,
  AgentClientApprovalRequestedEventSchema,
  AgentClientApprovalSettledEventSchema,
  AgentClientNoticeEventSchema,
]);
export type AgentClientEvent = z.infer<typeof AgentClientEventSchema>;
export type AgentClientEventType = AgentClientEvent['type'];

/**
 * What the agent behind a transport carries (Plan 348 §3.3). A host reads it
 * to hide what cannot happen, such as an approval card under an engine that
 * refuses every pause.
 */
export const ClientCapabilitiesSchema = z.object({
  approvals: z.boolean(),
  memory: z.boolean(),
  webSearch: z.boolean(),
  integrations: z.boolean(),
  skills: z.boolean(),
  /** Whether `AgentClient.resume` reattaches after the host process restarts. */
  reattachAfterRestart: z.boolean(),
});
export type ClientCapabilities = z.infer<typeof ClientCapabilitiesSchema>;
