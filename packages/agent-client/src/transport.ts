import type { RunViewState, SessionEvent } from '@aflow/run-view';
import type {
  AgentClientApprovalKind,
  ClientCapabilities,
  HostContext,
  LiveDeltaFrame,
} from '@aflow/schemas';

/**
 * An agent the transport knows. On the sidecar a string is a custom agent's
 * id, and `{ agentSlug, spaceSlug? }` is the slug pair `POST /v1/sessions`
 * resolves.
 */
export type AgentRef = string | { agentId: string } | { agentSlug: string; spaceSlug?: string };

export interface TransportStartRequest {
  agent: AgentRef;
  text?: string;
  /** Echoed on the user message the session folds, so the client can name it. */
  clientMessageId?: string;
  /** The host's chat the session belongs to for its whole life. */
  chatId?: string;
  signal?: AbortSignal;
}

export interface TransportSendRequest {
  /** The paused step the message answers, as the fold names it. */
  stepExecutionId: string;
  text: string;
  /** What the user is looking at, sent beside the message and never inside its text. */
  hostContext?: HostContext;
  /** The chat the host sends for. The session refuses the message unless it is that chat's. */
  chatId?: string;
  clientMessageId?: string;
}

/** An approval the fold holds open, as `Session.respond` hands it to the transport. */
export interface PendingApproval {
  approvalId: string;
  kind: AgentClientApprovalKind;
  stepExecutionId: string;
}

export interface TransportSnapshot {
  state: RunViewState;
  /** Where the tail resumes, or null when the session has no events yet. */
  cursor: string | null;
}

/** Takes what a subscription delivers. A transport interprets none of it. */
export interface TransportSink {
  /** A durable session event and the stream position after it. */
  event(event: SessionEvent, cursor: string): void;
  /** A preview of the step in flight. It names nothing durable and carries no cursor. */
  delta(frame: LiveDeltaFrame): void;
  /** The subscription failed, and the transport has stopped retrying. */
  error?(error: Error): void;
}

/**
 * Moves events in and commands out (Plan 348 §3.3). Every transport delivers
 * the same `SessionEvent` values and live frames, and the client derives its
 * own events from one fold of them, so two transports cannot disagree on what
 * a host sees.
 */
export interface AgentTransport {
  readonly capabilities: ClientCapabilities;
  start(request: TransportStartRequest): Promise<{ sessionId: string }>;
  send(sessionId: string, request: TransportSendRequest): Promise<void>;
  /**
   * `chatId` is the chat the handle sends for. A session of a chat refuses an
   * answer that names another chat or none, as it refuses a message.
   */
  respond(
    sessionId: string,
    approval: PendingApproval,
    response: unknown,
    options?: { chatId?: string },
  ): Promise<void>;
  interrupt(sessionId: string): Promise<void>;
  stop(sessionId: string): Promise<void>;
  snapshot(sessionId: string, options?: { signal?: AbortSignal }): Promise<TransportSnapshot>;
  /** From `cursor`, exclusive. A null cursor reads the session from its start. */
  subscribe(sessionId: string, cursor: string | null, sink: TransportSink): () => void;
  readPayload(ref: string): Promise<unknown>;
}
