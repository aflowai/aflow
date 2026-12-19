/**
 * What a session listing reads beyond its rows: the status each listed
 * session's hot state holds, and the asker of a session an agent link started.
 */
import {
  readAgentLinkParty,
  SessionStatusSchema,
  StreamKeys,
  type AgentLinkParty,
} from '@aflow/schemas';
import type { Redis } from 'ioredis';
import type { SessionStatus } from './sessions.js';

/**
 * `{ linkAskedBy }` for a listed session an agent link started, from the
 * row's `link_asked_by` column. The projection writes it at every status, so
 * a running, cancelled or ended session lists with its asker alike. Nothing
 * for any other session, or for a value that is not a party.
 */
export function linkAskedByOfRow(column: unknown): { linkAskedBy?: AgentLinkParty } {
  const party = readAgentLinkParty(column);
  return party ? { linkAskedBy: party } : {};
}

/**
 * Each listed session's status as its hot state holds it, in one round trip.
 *
 * One field per session, read raw: a listing must never be the reader that
 * quarantines a live session's hash over a parse it does not need. A session
 * whose hash has gone — rested past its TTL, or flushed — is absent, and its
 * projected row is the truth for it.
 */
export async function readHotSessionStatuses(
  redis: Pick<Redis, 'pipeline'>,
  tenantId: string,
  sessionIds: readonly string[],
): Promise<Map<string, SessionStatus>> {
  const statuses = new Map<string, SessionStatus>();
  if (sessionIds.length === 0) return statuses;
  const pipeline = redis.pipeline();
  for (const sessionId of sessionIds) {
    pipeline.hget(StreamKeys.sessionStateKey(tenantId, sessionId), 'status');
  }
  let results: Array<[Error | null, unknown]> | null;
  try {
    results = await pipeline.exec();
  } catch {
    return statuses;
  }
  sessionIds.forEach((sessionId, i) => {
    const parsed = SessionStatusSchema.safeParse(results?.[i]?.[1]);
    if (parsed.success) statuses.set(sessionId, parsed.data);
  });
  return statuses;
}
