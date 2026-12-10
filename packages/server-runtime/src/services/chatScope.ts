import { CHAT_MISMATCH_CODE, chatMismatch } from '@aflow/schemas';

/** A message refused because it does not speak for the session's chat. */
export class ChatMismatchError extends Error {
  readonly statusCode = 409;
  readonly code = CHAT_MISMATCH_CODE;
}

/**
 * Refuse a message that does not speak for the session's chat (Plan 348
 * slice 3). `requested` follows `chatMismatch`: the resume route passes the
 * host's chat or null, so a session of a chat refuses a host's message that
 * names none. The platform's own resumes pass undefined and are not checked.
 * The session's chat was set when it started and never changes, so the check
 * reads only the session's state.
 */
export function refuseChatMismatch(
  sessionId: string,
  sessionChatId: string | undefined,
  requested: string | null | undefined,
): void {
  const reason = chatMismatch(sessionChatId, requested);
  if (reason === null) return;
  throw new ChatMismatchError(
    `Session ${sessionId} cannot take this message. ${reason} Send it to that chat's own session, naming its chat.`,
  );
}
