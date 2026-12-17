import { describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { globalErrorHandler } from '../lib/errorHandler.js';
import { flowsRoutes } from './flows.js';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const SPACE_ID = '00000000-0000-4000-8000-000000000002';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(globalErrorHandler);
  (app as unknown as { appContext: unknown }).appContext = {};
  app.decorate('authenticate', async () => {});
  app.addHook('onRequest', async (request: FastifyRequest) => {
    Object.assign(request, {
      requireTenant: async () => ({ tenantId: TENANT_ID }),
      requireSpace: async () => ({ spaceId: SPACE_ID, canWrite: true }),
    });
  });
  await app.register(async (v1) => v1.register(flowsRoutes, { prefix: '/agents' }), {
    prefix: '/v1',
  });
  await app.ready();
  return app;
}

const VALID = { slug: 'desk-agent', name: 'Desk agent', steps: [{ stepId: 'a', type: 'ai' }] };

async function post(payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = await buildApp();
  try {
    const res = await app.inject({ method: 'POST', url: '/v1/agents', payload: payload as object });
    return { status: res.statusCode, body: res.json() };
  } finally {
    await app.close();
  }
}

describe('POST /v1/agents refuses a schema mistake at the boundary', () => {
  it.each([
    ['a top-level field of the wrong type', { ...VALID, name: 123 }, 'body/name '],
    [
      'a step field of the wrong type',
      { ...VALID, steps: [{ stepId: 'a', type: 7 }] },
      'body/steps/0/type ',
    ],
    ['an unknown top-level field', { ...VALID, bogus: true }, "'bogus'"],
    ['a definition of the wrong type', { slug: 'desk-agent', definition: 'x' }, 'body/definition '],
    ['an unknown field beside a definition', { definition: {}, bogus: 1 }, "'bogus'"],
  ])('answers 400 naming the field for %s', async (_label, payload, named) => {
    const res = await post(payload);
    expect(res.status).toBe(400);
    expect(res.body['error']).toBe('FST_ERR_VALIDATION');
    expect(res.body['message']).toContain(named);
  });

  it('publishes a valid steps body as before', async () => {
    const res = await post(VALID);
    expect(res.status).toBe(201);
    expect(res.body['slug']).toBe('desk-agent');
  });

  it('publishes a valid definition body as before', async () => {
    const res = await post({ definition: { flowId: 'desk-agent', steps: [] } });
    expect(res.status).toBe(201);
    expect(res.body['slug']).toBe('desk-agent');
  });

  it('takes the slug the handler reads beside a definition', async () => {
    const res = await post({ slug: 'desk-agent', definition: { steps: [] } });
    expect(res.status).toBe(201);
    expect(res.body['slug']).toBe('desk-agent');
  });
});
