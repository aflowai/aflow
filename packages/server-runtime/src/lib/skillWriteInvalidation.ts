import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { getCyberneticLogger } from '@aflow/cybernetic-runtime';
import { bumpSpaceContextGen } from '@aflow/redis';
import type { StagedChange } from '@aflow/schemas';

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

type RatifiedOpName = StagedChange['proposal']['ops'][number]['op'];

/**
 * Ratified ops that write nothing the Helmsman block names. `store_install`
 * is here because the Store install it runs moves the generation itself.
 */
const OPS_WRITING_NO_SKILL: ReadonlySet<RatifiedOpName> = new Set<RatifiedOpName>([
  'platform_issue',
  'flag_pattern',
  'amend_directives',
  'eval.criterion.add',
  'eval.criterion.remove',
  'eval.criterion.update',
  'eval_case_draft',
  'capability.definition.upsert',
  'capability.binding.remove',
  'store_install',
  'update_artifact',
]);

/** Whether ratifying this proposal creates or revises a skill of the space. */
export function ratificationWritesSkill(staged: StagedChange): boolean {
  return staged.proposal.ops.some((op) => !OPS_WRITING_NO_SKILL.has(op.op));
}

/**
 * A ratified proposal writes a skill outside the REST skill routes, so it
 * moves the space's SpaceContext generation itself. Call it once the apply
 * has committed, or a run could rebuild from rows it cannot see yet.
 */
export async function invalidateSpaceContextOnRatifiedSkillWrite(
  redis: Redis,
  tenantId: string,
  spaceId: string,
  staged: StagedChange,
): Promise<void> {
  if (!ratificationWritesSkill(staged)) return;
  if (!(await bumpSpaceContextGen(redis, tenantId, spaceId))) {
    getCyberneticLogger().warn(
      'Failed to invalidate cached SpaceContext; sessions will pick up the ratified skill change after the 1h TTL',
      { tenantId, spaceId, kind: staged.kind },
    );
  }
}
