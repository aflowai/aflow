/**
 * Record that one conversation continues another.
 *
 * An operator starts a fresh conversation from a failed one's card, and the
 * failed one then links to it. The link is an event on the failed
 * conversation's own stream: everyone watching it sees the link arrive, and a
 * later reader folds it from the log like any other fact about the room.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { appendSessionEvent } from '@aflow/redis';
import type { TenantId } from '@aflow/schemas';
import { resolveSessionSpaceId } from './sessionSpaceAccess.js';

export interface SessionContinuation {
  tenantId: string;
  predecessorSessionId: string;
  successorSessionId: string;
  actorUserId?: string | undefined;
}

/** A conversation may continue only one the same space holds. */
export async function predecessorInSpace(
  app: FastifyInstance,
  tenantId: TenantId,
  predecessorSessionId: string,
  spaceId: string,
): Promise<boolean> {
  const lookup = await resolveSessionSpaceId(app, tenantId, predecessorSessionId);
  return lookup.found && lookup.spaceId === spaceId;
}

export async function recordSessionContinuation(
  redis: Redis,
  input: SessionContinuation,
): Promise<void> {
  await appendSessionEvent(redis, input.tenantId, input.predecessorSessionId, {
    eventId: crypto.randomUUID(),
    eventType: 'SessionContinued',
    timestamp: Date.now(),
    sessionId: input.predecessorSessionId,
    metadata: {
      successorSessionId: input.successorSessionId,
      ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}),
    },
  });
}

/**
 * Link the started conversation from the one it continues, when it continues
 * one. The new one has already started, so a lost link is logged rather than
 * failing that start.
 */
export async function linkContinuedSession(
  app: FastifyInstance,
  request: FastifyRequest,
  tenantId: string,
  predecessorSessionId: string | undefined,
  successorSessionId: string,
): Promise<void> {
  const redis = app.appContext.redis;
  if (!predecessorSessionId || !redis) return;
  const input: SessionContinuation = {
    tenantId,
    predecessorSessionId,
    successorSessionId,
    actorUserId: request.authUser?.userId,
  };
  await recordSessionContinuation(redis, input).catch((err: unknown) => {
    request.log.warn(
      { err, ...input },
      'Failed to link the continued conversation to its successor',
    );
  });
}
