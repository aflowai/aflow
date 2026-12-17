/**
 * A start that names `continuesFromSessionId` continues a conversation only in
 * the caller's own space, and links that conversation to the new one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

import type { AuthUser } from '../plugins/auth.js';

const mockStartSession = vi.fn();
const { appendSessionEvent, resolveSessionSpaceId } = vi.hoisted(() => ({
  appendSessionEvent: vi.fn(),
  resolveSessionSpaceId: vi.fn(),
}));

vi.mock('../services/sessions.js', () => ({
  createSessionService: () => ({
    startSession: (...args: unknown[]) => mockStartSession(...args),
  }),
  buildInlineAgentDefinition: vi.fn(),
}));
vi.mock('./mcp-elicitations.js', () => ({ registerMcpElicitationRoutes: vi.fn() }));
vi.mock('../lib/sessionMembership.js', () => ({
  recordSpeechJoin: vi.fn(),
  recordStartInvites: vi.fn(),
}));
vi.mock('../lib/sessionSpaceAccess.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/sessionSpaceAccess.js')>()),
  resolveSessionSpaceId,
}));
vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/redis')>()),
  appendSessionEvent,
}));

const { runsRoutes } = await import('./runs.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const SPACE = '00000000-0000-4000-8000-000000000002';
const OTHER_SPACE = '00000000-0000-4000-8000-000000000003';
const PREDECESSOR = '00000000-0000-4000-8000-0000000000a1';
const SUCCESSOR = '00000000-0000-4000-8000-0000000000a2';
const USER = '00000000-0000-4000-8000-0000000000c1';

const HELMSMAN = { target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' } };

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { appContext: unknown }).appContext = { db: null, redis: {} };

  app.decorate('authenticate', async (request: FastifyRequest) => {
    request.authUser = {
      userId: USER as AuthUser['userId'],
      roles: [],
      authMethod: 'jwt',
      isServicePrincipal: false,
    };
  });
  app.addHook('onRequest', async (request: FastifyRequest) => {
    Object.assign(request, {
      requireTenant: async () => ({ tenantId: TENANT, tenantRole: 'owner' }),
      requireSpace: async () => ({ spaceId: SPACE, spaceRole: 'admin', canWrite: true }),
    });
  });

  await app.register(runsRoutes, { prefix: '/v1/sessions' });
  await app.ready();
  return app;
}

function start(app: FastifyInstance, body: object) {
  return app.inject({
    method: 'POST',
    url: `/v1/sessions?spaceId=${SPACE}`,
    payload: { ...HELMSMAN, mode: 'chat', ...body },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  appendSessionEvent.mockResolvedValue('1-0');
  mockStartSession.mockResolvedValue({
    sessionId: SUCCESSOR,
    status: 'QUEUED',
    eventsUrl: `https://api.example.com/v1/sessions/${SUCCESSOR}/events`,
    traceId: 'trace-1',
  });
});

describe('POST /v1/sessions — continuesFromSessionId', () => {
  it.each([
    ['another space holds', { found: true, spaceId: OTHER_SPACE }],
    ['no space holds', { found: true, spaceId: null }],
    ['the tenant does not hold', { found: false }],
  ])('answers 404 for a predecessor %s, and starts and links nothing', async (_label, lookup) => {
    resolveSessionSpaceId.mockResolvedValue(lookup);
    const app = await buildApp();
    const res = await start(app, { continuesFromSessionId: PREDECESSOR });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'NotFound', message: `No conversation ${PREDECESSOR}` });
    expect(resolveSessionSpaceId.mock.calls[0]?.slice(1)).toEqual([TENANT, PREDECESSOR]);
    expect(mockStartSession).not.toHaveBeenCalled();
    expect(appendSessionEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it('links a predecessor in the same space to the started conversation', async () => {
    resolveSessionSpaceId.mockResolvedValue({ found: true, spaceId: SPACE });
    const app = await buildApp();
    const res = await start(app, { continuesFromSessionId: PREDECESSOR });
    expect(res.statusCode).toBe(201);
    expect(res.json().sessionId).toBe(SUCCESSOR);
    expect(mockStartSession).toHaveBeenCalledTimes(1);

    expect(appendSessionEvent).toHaveBeenCalledTimes(1);
    const [, tenantId, sessionId, event] = appendSessionEvent.mock.calls[0] as [
      unknown,
      string,
      string,
      unknown,
    ];
    expect(tenantId).toBe(TENANT);
    expect(sessionId).toBe(PREDECESSOR);
    expect(event).toMatchObject({
      eventType: 'SessionContinued',
      sessionId: PREDECESSOR,
      metadata: { successorSessionId: SUCCESSOR, actorUserId: USER },
    });
    await app.close();
  });

  it('looks up and links nothing for a start that continues no conversation', async () => {
    const app = await buildApp();
    const res = await start(app, {});
    expect(res.statusCode).toBe(201);
    expect(resolveSessionSpaceId).not.toHaveBeenCalled();
    expect(appendSessionEvent).not.toHaveBeenCalled();
    await app.close();
  });
});
