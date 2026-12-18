/**
 * What a session listing reads beyond its rows: the status each listed
 * session's hot state holds, and the asker of a session an agent link started.
 */
import {
  AgentLinkCallerSchema,
  agentLinkCallerParty,
  SessionStatusSchema,
  StreamKeys,
  type AgentLinkParty,
} from '@aflow/schemas';
import type { Redis } from 'ioredis';
import type { SessionStatus } from './sessions.js';

/**
 * `{ linkAskedBy }` for a listed session an agent link started, from the
 * caller stamped in the hot state its row's snapshot holds. Nothing for any
 * other session, or for a snapshot that holds no valid caller.
 */
export function linkAskedByOfSnapshot(snapshot: unknown): { linkAskedBy?: AgentLinkParty } {
  const runHotState = (snapshot as { runHotState?: { linkCallerJson?: unknown } } | null)
    ?.runHotState;
  const raw = runHotState?.linkCallerJson;
  if (typeof raw !== 'string') return {};
  try {
    const parsed = AgentLinkCallerSchema.safeParse(JSON.parse(raw));
    return parsed.success ? { linkAskedBy: agentLinkCallerParty(parsed.data) } : {};
  } catch {
    return {};
  }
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
