import { chatMismatch } from '@aflow/schemas';

/**
 * Refuse a message that names a chat other than the session's own (Plan 348
 * slice 3), with a 409 the route passes on. A message that names no chat is
 * not checked. The session's chat was set when it started and never changes,
 * so the check reads only the session's state.
 */
export function refuseChatMismatch(
  sessionId: string,
  sessionChatId: string | undefined,
  requested: string | undefined,
): void {
  const reason = chatMismatch(sessionChatId, requested);
  if (reason === null) return;
  const err = new Error(
    `Session ${sessionId} cannot take this message. ${reason} Send it to that chat's own session.`,
  );
  Object.assign(err, { statusCode: 409 });
  throw err;
}
