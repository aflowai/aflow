/**
 * The owner stamp (docs/dev/slack-thread-routing.md §4.2): Slack message
 * metadata that names the space, and any session, run or agent, a thread
 * belongs to. It holds ids, never text.
 *
 * Whoever holds the bot token can write one, so a stamp read back is a claim.
 * The lane uses it only after it has checked the space against the spaces the
 * operator reaches.
 */
import { z } from 'zod';

import type { SlackMessageMetadata } from './slack.js';

export const OWNER_STAMP_EVENT_TYPE = 'aflow_thread_owner';

const id = z.string().trim().min(1);

export const OwnerStampSchema = z.object({
  v: z.literal(1),
  spaceId: id,
  sessionId: id.optional(),
  runId: id.optional(),
  agentId: id.optional(),
});
export type OwnerStamp = z.infer<typeof OwnerStampSchema>;

/** The metadata `chat.postMessage` takes for a stamp. */
export function ownerStampMetadata(stamp: Omit<OwnerStamp, 'v'>): SlackMessageMetadata {
  return { event_type: OWNER_STAMP_EVENT_TYPE, event_payload: { ...stamp, v: 1 } };
}

/** The stamp the metadata carries, or undefined when it carries none or one malformed. */
export function readOwnerStamp(metadata: SlackMessageMetadata | undefined): OwnerStamp | undefined {
  if (metadata?.event_type !== OWNER_STAMP_EVENT_TYPE) return undefined;
  const parsed = OwnerStampSchema.safeParse(metadata.event_payload);
  return parsed.success ? parsed.data : undefined;
}
