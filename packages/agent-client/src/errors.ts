/**
 * Why the client refused a call or a transport call failed. A refused call
 * rejects with one of these and never fails silently (Plan 348 §3.4).
 */
export type AgentClientErrorCode =
  /** `send` while the session is not waiting for a message. */
  | 'session_not_waiting'
  /** `send`, `respond` or `interrupt` after the session was cancelled or completed. */
  | 'session_ended'
  /** `AgentClient.resume` named a session the transport cannot find. */
  | 'session_not_found'
  /** The call was made on a session handle after `detach`. */
  | 'session_detached'
  /** `respond` named no approval the session has open. */
  | 'approval_not_found'
  /** `respond` named an approval this transport cannot answer. */
  | 'approval_kind_unsupported'
  /** The transport carries no approvals at all. */
  | 'approvals_unsupported'
  /**
   * `send` named a chat other than the one the handle sends for, or the
   * session refused a message that did not name its chat.
   */
  | 'chat_mismatch'
  /** The caller's signal aborted the call. */
  | 'aborted'
  /** The server refused the request. */
  | 'http_error'
  /** The server answered with a body the client cannot read. */
  | 'invalid_response';

export class AgentClientError extends Error {
  readonly code: AgentClientErrorCode;
  /** The HTTP status, where the server refused the request. */
  readonly status: number | null;
  /** The server's response body, or the facts that name what was refused. */
  readonly details: unknown;

  constructor(
    code: AgentClientErrorCode,
    message: string,
    options: { status?: number; details?: unknown; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AgentClientError';
    this.code = code;
    this.status = options.status ?? null;
    this.details = options.details;
  }
}

export function isAgentClientError(value: unknown): value is AgentClientError {
  return value instanceof AgentClientError;
}
