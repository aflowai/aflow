/**
 * Agent link halves (Plan 351 D1): each space's admin binds the half its space
 * holds, and only that half. Binding asks nothing of the peer. A call is live
 * only once the peer's admin binds the half back.
 *
 *   GET    /v1/spaces/:spaceId/integrations/agent-links
 *   POST   /v1/spaces/:spaceId/integrations/agent-links           { peerSpaceId, ask?, answer? }
 *   DELETE /v1/spaces/:spaceId/integrations/agent-links/:halfId
 *
 * A second POST naming the same peer sets only the switches its body names.
 * A switch it leaves out keeps its stored value.
 */
import type { FastifyPluginCallback } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  AgentLinkBindInputSchema,
  AgentLinkHalfSchema,
  agentLinkLiveness,
  type AgentLinkHalf,
} from '@aflow/schemas';
import {
  deleteAgentLinkHalf,
  listAgentLinkHalves,
  readAgentLinkSpace,
  upsertAgentLinkHalf,
  type AgentLinkHalfWithPeer,
  type Database,
} from '@aflow/database';

const LinkErrorSchema = z.object({ error: z.string(), code: z.string() });

/** One half as the operator reads it: its switches, its peer's, and which way is live. */
export function describeAgentLinkHalf(entry: AgentLinkHalfWithPeer): AgentLinkHalf {
  const { half, peer, peerHalf } = entry;
  const askLive = agentLinkLiveness(half, peerHalf).live;
  const answerLive = agentLinkLiveness(peerHalf, half).live;
  return {
    halfId: half.id,
    spaceId: half.spaceId,
    peerSpaceId: half.peerSpaceId,
    peerSpaceName: peer.name,
    peerSpaceSlug: peer.slug,
    ask: half.ask,
    answer: half.answer,
    peerBound: peerHalf !== null,
    askLive,
    answerLive,
    status: askLive ? 'bound' : peerHalf === null ? 'awaiting_peer' : 'disabled',
    createdAt: half.createdAt.toISOString(),
    updatedAt: half.updatedAt.toISOString(),
  };
}

export const spaceAgentLinksRoutes: FastifyPluginCallback = (fastify, _options, done) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const config = { authz: { resource: 'space', action: 'admin', spaceIdFrom: 'param' } } as const;
  const dbOf = (): Database => {
    const db = fastify.appContext.db as Database | undefined;
    if (!db) throw new Error('Agent links need the database.');
    return db;
  };

  app.get(
    '/:spaceId/integrations/agent-links',
    {
      config,
      schema: {
        tags: ['Spaces'],
        summary: 'The agent link halves this space holds',
        description:
          "Each half names a peer space of this tenant. It reports both halves' switches and which direction is live now.",
        params: z.object({ spaceId: z.string().uuid() }),
        response: { 200: z.object({ halves: z.array(AgentLinkHalfSchema) }) },
      },
    },
    async (request) => {
      const tenant = await request.requireTenant();
      const halves = await listAgentLinkHalves(dbOf(), tenant.tenantId, request.params.spaceId);
      return { halves: halves.map(describeAgentLinkHalf) };
    },
  );

  app.post(
    '/:spaceId/integrations/agent-links',
    {
      config,
      schema: {
        tags: ['Spaces'],
        summary: "Bind this space's half of an agent link, or set its switches",
        description:
          "Writes the half this space holds and never the peer's. A first bind turns on each switch the body leaves out. " +
          'A later bind sets only the switches the body names, and the others keep their stored values. ' +
          'The link takes questions only once the peer binds its half back.',
        params: z.object({ spaceId: z.string().uuid() }),
        body: AgentLinkBindInputSchema,
        response: {
          200: z.object({ half: AgentLinkHalfSchema }),
          400: LinkErrorSchema,
          404: LinkErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const tenant = await request.requireTenant();
      const tenantId = tenant.tenantId;
      const { spaceId } = request.params;
      const { peerSpaceId, ask, answer } = request.body;
      if (peerSpaceId === spaceId) {
        return reply.code(400).send({
          error: 'A space cannot link to itself. Name another space of this tenant.',
          code: 'AGENT_LINK_SELF',
        });
      }
      const db = dbOf();
      const peer = await readAgentLinkSpace(db, tenantId, peerSpaceId);
      if (!peer) {
        return reply.code(404).send({
          error: `No space ${peerSpaceId} in this tenant. A link names a space of the same tenant.`,
          code: 'AGENT_LINK_PEER_NOT_FOUND',
        });
      }
      if (peer.archived) {
        return reply.code(400).send({
          error: `The space ${peer.name} is archived, and an archived space answers nothing.`,
          code: 'AGENT_LINK_PEER_ARCHIVED',
        });
      }
      await upsertAgentLinkHalf(db, tenantId, {
        spaceId,
        peerSpaceId,
        ask,
        answer,
        createdBy: request.authUser?.userId,
      });
      const entry = (await listAgentLinkHalves(db, tenantId, spaceId)).find(
        (h) => h.half.peerSpaceId === peerSpaceId,
      );
      if (!entry) throw new Error('The bound half could not be read back.');
      return reply.send({ half: describeAgentLinkHalf(entry) });
    },
  );

  app.delete(
    '/:spaceId/integrations/agent-links/:halfId',
    {
      config,
      schema: {
        tags: ['Spaces'],
        summary: "Remove this space's half of an agent link",
        description:
          'Calls over the link stop at once in both directions. The peer keeps its own half.',
        params: z.object({ spaceId: z.string().uuid(), halfId: z.string().uuid() }),
        response: { 204: z.null(), 404: LinkErrorSchema },
      },
    },
    async (request, reply) => {
      const tenant = await request.requireTenant();
      const removed = await deleteAgentLinkHalf(
        dbOf(),
        tenant.tenantId,
        request.params.spaceId,
        request.params.halfId,
      );
      if (!removed) {
        return reply.code(404).send({
          error: `This space holds no link half ${request.params.halfId}.`,
          code: 'AGENT_LINK_HALF_NOT_FOUND',
        });
      }
      return reply.code(204).send(null);
    },
  );

  done();
};
