import type { FastifyInstance } from 'fastify';
import { bumpSpaceContextGen } from '@aflow/redis';

/** The skill writes the REST API takes, each as `METHOD path` inside its plugin's prefix. */
export const SKILL_WRITE_ROUTES: ReadonlySet<string> = new Set([
  'POST /:spaceId/skills',
  'POST /:spaceId/skills/:slug/clone',
  'PUT /:spaceId/workflows/:slug',
  'PATCH /:spaceId/workflows/:slug/activation',
  'PUT /:spaceId/workflows/:slug/authoring',
  'POST /:spaceId/skills/:skillId/archive',
  'POST /:spaceId/skills/:skillId/unarchive',
  'POST /:spaceId/skills/:skillId/purge',
]);

/**
 * The Helmsman's SpaceContext names every skill of the space, so a skill write
 * that succeeds moves the space's generation before the reply is sent, and
 * each live run rebuilds its block on its next turn. Register it on a plugin
 * before its routes. It acts on the routes {@link SKILL_WRITE_ROUTES} names.
 */
export function invalidateSpaceContextOnSkillWrites(fastify: FastifyInstance): void {
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (reply.statusCode < 200 || reply.statusCode >= 300) return payload;
    const path = request.routeOptions.url?.slice(fastify.prefix.length);
    if (!SKILL_WRITE_ROUTES.has(`${request.method} ${path ?? ''}`)) return payload;
    const spaceId = (request.params as { spaceId?: unknown }).spaceId;
    const redis = fastify.appContext.redis;
    if (typeof spaceId !== 'string' || !redis) return payload;
    const tenant = await request.requireTenant();
    if (!(await bumpSpaceContextGen(redis, tenant.tenantId, spaceId))) {
      request.log.warn(
        { spaceId },
        'Failed to invalidate cached SpaceContext; sessions will pick up the skill change after the 1h TTL',
      );
    }
    return payload;
  });
}
