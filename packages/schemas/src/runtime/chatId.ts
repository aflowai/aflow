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
  .regex(
    /^[\x21-\x7e]+$/,
    'chatId is printable ASCII with no spaces, such as a UUID or "chat-17".',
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
 * Why a message naming `requested` may not reach a session of `sessionChatId`,
 * or null when it may. A message that names no chat reaches any session. One
 * that names a chat reaches only that chat's session, so a host that routes a
 * message to the wrong session is refused instead of speaking in another chat.
 */
export function chatMismatch(
  sessionChatId: string | undefined,
  requested: string | undefined,
): string | null {
  if (requested === undefined || requested === sessionChatId) return null;
  return sessionChatId === undefined
    ? `This session belongs to no chat, and the message names chat "${requested}".`
    : `This session belongs to chat "${sessionChatId}", and the message names chat "${requested}".`;
}
