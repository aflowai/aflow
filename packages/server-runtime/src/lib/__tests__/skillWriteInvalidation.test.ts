import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

const bumpSpaceContextGen = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bumpSpaceContextGen,
}));

const archiveSkill = vi.hoisted(() => vi.fn());
vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  archiveSkill,
}));

const { SKILL_WRITE_ROUTES } = await import('../skillWriteInvalidation.js');
const { skillLifecycleRoutes } = await import('../../routes/cybernetic/skillLifecycle.js');
const { workflowsRoutes } = await import('../../routes/workflows/index.js');
const { SkillLifecycleError } = await import('@aflow/cybernetic-runtime');

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const SPACE_ID = '00000000-0000-4000-8000-000000000002';
const REDIS = { name: 'redis' };

async function buildApp(routes: string[] = []): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { appContext: unknown }).appContext = { db: {}, redis: REDIS };
  app.decorate('authenticate', async () => {});
  app.addHook('onRequest', async (request: FastifyRequest) => {
    (request as unknown as { requireTenant: () => Promise<{ tenantId: string }> }).requireTenant =
      async () => ({ tenantId: TENANT_ID });
  });
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) routes.push(`${method} ${route.url}`);
  });
  await app.register(
    async (v1) => {
      await v1.register(skillLifecycleRoutes, { prefix: '/spaces' });
      await v1.register(workflowsRoutes, { prefix: '/spaces' });
    },
    { prefix: '/v1' },
  );
  await app.ready();
  return app;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('a REST skill write invalidates the SpaceContext cache', () => {
  it('names only routes the skill plugins register', async () => {
    const routes: string[] = [];
    const app = await buildApp(routes);
    for (const route of SKILL_WRITE_ROUTES) {
      const [method, path] = route.split(' ');
      expect(routes, route).toContain(`${method} /v1/spaces${path}`);
    }
    await app.close();
  });

  it('moves the space generation once a skill archive succeeds', async () => {
    archiveSkill.mockResolvedValueOnce({
      skillId: 'triage',
      archivedAt: '2026-12-16T09:30:00.000Z',
      softDeletedDocPaths: [],
      closedProposalCount: 0,
      forceCancelledRunIds: [],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/v1/spaces/${SPACE_ID}/skills/triage/archive`,
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(bumpSpaceContextGen).toHaveBeenCalledOnce();
    expect(bumpSpaceContextGen).toHaveBeenCalledWith(REDIS, TENANT_ID, SPACE_ID);
    await app.close();
  });

  it('leaves the generation alone when the archive is refused', async () => {
    archiveSkill.mockRejectedValueOnce(new SkillLifecycleError('SKILL_NOT_FOUND', 'No such skill'));
    const app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: `/v1/spaces/${SPACE_ID}/skills/triage/archive`,
      payload: {},
    });
    expect(res.statusCode).toBe(404);
    expect(bumpSpaceContextGen).not.toHaveBeenCalled();
    await app.close();
  });
});
