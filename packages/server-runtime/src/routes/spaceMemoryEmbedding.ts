/**
 * A space's memory embedding model and the state of its index (Plan 315 D12).
 *
 * The model is chosen with the space's other models, in
 * `directives.modelDefaults.embedding`, and resolving it re-indexes the space
 * when it changed. This reads what it resolved to, and retries by hand what
 * the embedder has not yet retried by itself.
 */
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createMemoryDocRepository, createTenantContext } from '@aflow/database';
import { createMemoryEmbeddingResolver } from '@aflow/credential-resolver';
import { estimateEmbeddingTokensFromChars } from '@aflow/redis';
import {
  SpaceMemoryEmbeddingSchema,
  type MemoryEmbeddingStatus,
  type SpaceMemoryEmbedding,
} from '@aflow/schemas';
import { ErrorSchema } from './spacesShared.js';

type TenantId = Parameters<typeof createTenantContext>[0];

const RETRY_FROM: readonly MemoryEmbeddingStatus[] = ['failed', 'unconfigured'];

// eslint-disable-next-line @typescript-eslint/require-await -- Fastify plugin; route handlers use await
export const spaceMemoryEmbeddingRoutes: FastifyPluginAsync = async (fastify) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.addHook('preHandler', app.authenticate);

  const db = fastify.appContext.db!;
  const resolver = createMemoryEmbeddingResolver(db);
  const params = z.object({ spaceId: z.string().uuid() });
  const path = '/:spaceId/memory/embedding';

  async function view(tenantId: TenantId, spaceId: string): Promise<SpaceMemoryEmbedding> {
    const ctx = { tenantId: tenantId as string, spaceId };
    const repo = createMemoryDocRepository(db, createTenantContext(tenantId));
    // Resolved first: a changed model re-indexes as it resolves, and the
    // counts read after it then show the documents waiting to embed again.
    const embedding = await resolver.resolve(ctx);
    const [choices, summary] = await Promise.all([
      resolver.choices(ctx),
      repo.embeddingSummary(spaceId),
    ]);
    const modelId = embedding.model?.id;
    return {
      model: choices.find((c) => c.id === modelId) ?? null,
      chosen: embedding.chosen,
      state: embedding.state,
      funding: embedding.state === 'ready' ? embedding.funding : null,
      reason: embedding.state === 'unconfigured' ? embedding.reason : null,
      choices,
      documents: summary.counts,
      reindexTokens: estimateEmbeddingTokensFromChars(summary.embeddableChars),
      lastError: summary.lastError
        ? { ...summary.lastError, at: summary.lastError.at.toISOString() }
        : null,
    };
  }

  app.get(
    path,
    {
      config: {
        authz: {
          resource: 'space',
          action: 'read',
          resourceIdFrom: 'param',
          resourceIdParam: 'spaceId',
        },
      },
      schema: {
        tags: ['Spaces'],
        summary: "Read the space's memory embedding model and index state",
        params,
        response: { 200: SpaceMemoryEmbeddingSchema, 404: ErrorSchema },
      },
    },
    async (request) => {
      const tenant = await request.requireTenant();
      return view(tenant.tenantId, request.params.spaceId);
    },
  );

  app.post(
    `${path}/retry`,
    {
      config: {
        authz: {
          resource: 'space',
          action: 'admin',
          spaceIdFrom: 'param',
          resourceIdFrom: 'param',
          resourceIdParam: 'spaceId',
        },
      },
      schema: {
        tags: ['Spaces'],
        summary: 'Embed again every document whose embedding failed or had no provider',
        params,
        response: { 200: SpaceMemoryEmbeddingSchema, 403: ErrorSchema },
      },
    },
    async (request) => {
      const tenant = await request.requireTenant();
      await request.requireSpace();
      const { spaceId } = request.params;
      await createMemoryDocRepository(
        db,
        createTenantContext(tenant.tenantId),
      ).markDocsPendingForEmbedding({ spaceId }, RETRY_FROM);
      return view(tenant.tenantId, spaceId);
    },
  );
};
