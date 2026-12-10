import { z } from 'zod';

/**
 * The host's name for one of its chats (Plan 348 slice 3). A host that keeps
 * several conversations under one binding credential starts each session with
 * its chat's id. The session keeps it for its whole life, and every tool step
 * it schedules carries it on the job, never in the step's input. The model
 * therefore cannot read it, write it or name another chat. A delegated
 * session inherits its parent's.
 *
 * It is a tag, not a credential. It grants nothing in Aflow. The host's own
 * MCP server reads it from each call and scopes per chat what it scopes,
 * such as a budget or a mode.
 */
export const ChatIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[\x21-\x7e]+$/, 'chatId is printable ASCII with no spaces, such as a UUID or "chat-17".')
  // A Redis stream reader JSON-parses every field (`deserializeMessage`), so
  // an id that reads as JSON would arrive as a number, a boolean, null or an
  // object, and the start command and every job of its session would be
  // dropped as invalid. The rule refuses exactly what JSON can read in this
  // character set, so a UUID that starts with a digit stays valid. A regex,
  // not a refine, keeps the schema a string, so the session hash keeps the
  // field as written.
  .regex(
    /^(?!(?:true|false|null)$)(?!-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$)[^"{[]/,
    'chatId must not read as JSON: no bare number, true, false or null, and no leading ", { or [. ' +
      'Prefix a numbered chat, such as "chat-17".',
  );
export type ChatId = z.infer<typeof ChatIdSchema>;

/**
 * The `_meta` key a tool call to an MCP server carries the chat under. MCP
 * reserves `_meta` for metadata beside a request's arguments, so a server's
 * tools receive it without declaring it in their input schema.
 */
export const CHAT_ID_META_KEY = 'aflow/chatId';

/** The `_meta` a `tools/call` carries for a step of this chat, or nothing when it has none. */
export function chatIdToolCallMeta(
  chatId: string | undefined,
): { _meta: Record<string, string> } | Record<string, never> {
  return chatId === undefined ? {} : { _meta: { [CHAT_ID_META_KEY]: chatId } };
}

/**
 * The error code a host-facing refusal of a message for another chat carries,
 * in the route's 409 body and in the client's `AgentClientError`.
 */
export const CHAT_MISMATCH_CODE = 'chat_mismatch';

/**
 * Why a message naming `requested` may not reach a session of `sessionChatId`,
 * or null when it may.
 *
 * `requested` is a chat id, or null for a host's message that named no chat.
 * A host's message reaches a session only when both name the same chat or
 * neither names one. So a host that routes a message to another chat's
 * session is refused, whether its message names the wrong chat or none.
 *
 * `undefined` is the platform's own resume of a step, such as an answered
 * OAuth consent or an Action Center approval. It speaks for no chat, so it
 * is not checked.
 */
export function chatMismatch(
  sessionChatId: string | undefined,
  requested: string | null | undefined,
): string | null {
  if (requested === undefined) return null;
  if ((requested ?? undefined) === sessionChatId) return null;
  if (requested === null) {
    return `This session belongs to chat "${String(sessionChatId)}", and the message names no chat.`;
  }
  return sessionChatId === undefined
    ? `This session belongs to no chat, and the message names chat "${requested}".`
    : `This session belongs to chat "${sessionChatId}", and the message names chat "${requested}".`;
}
