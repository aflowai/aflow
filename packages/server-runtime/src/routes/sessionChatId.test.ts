/**
 * Plan 348 slice 3: a host names the chat a session belongs to when it starts
 * it, and may name the chat it sends for with each message. The routes hold
 * the name to `ChatIdSchema` and hand it to the session service unchanged, or
 * null when the message names none. A message for another chat, or one naming
 * none to a chat's session, comes back as a 409 `chat_mismatch`.
 * `services/chatScope.test.ts` covers the service's check.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

import type { AuthUser } from '../plugins/auth.js';
import { refuseChatMismatch } from '../services/chatScope.js';

const mockStartSession = vi.fn();
const mockResumeSession = vi.fn();

vi.mock('../services/sessions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sessions.js')>();
  return {
    ...actual,
    createSessionService: () => ({
      startSession: (...args: unknown[]) => mockStartSession(...args),
      resumeSession: (...args: unknown[]) => mockResumeSession(...args),
    }),
  };
});

vi.mock('./mcp-elicitations.js', () => ({ registerMcpElicitationRoutes: vi.fn() }));
vi.mock('../lib/sessionMembership.js', () => ({
  recordSpeechJoin: vi.fn(),
  recordStartInvites: vi.fn(),
}));

const { runsRoutes } = await import('./runs.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const SPACE = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-0000000000aa';
const STEP = '00000000-0000-4000-8000-0000000000bb';

const HOST_KEY: AuthUser = {
  userId: '00000000-0000-4000-8000-0000000000c1' as AuthUser['userId'],
  roles: [],
  authMethod: 'api_key',
  isServicePrincipal: false,
};

const HELMSMAN = { target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' } };

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { appContext: unknown }).appContext = { db: null, redis: null };
  app.decorate('authenticate', async (request: FastifyRequest) => {
    request.authUser = HOST_KEY;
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
    payload: { ...HELMSMAN, ...body },
  });
}

function resume(app: FastifyInstance, body: object) {
  return app.inject({
    method: 'POST',
    url: `/v1/sessions/${SESSION}/resume?spaceId=${SPACE}`,
    payload: { stepExecutionId: STEP, input: { input: 'Move the wall.' }, ...body },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStartSession.mockResolvedValue({
    sessionId: SESSION,
    status: 'QUEUED',
    eventsUrl: `https://api.example.com/v1/sessions/${SESSION}/events`,
    traceId: 'trace-1',
  });
  mockResumeSession.mockResolvedValue({ status: 'RUNNING', traceId: 'trace-2' });
});

describe('POST /v1/sessions — chatId', () => {
  it('hands the chat to the session service unchanged', async () => {
    const app = await buildApp();
    const res = await start(app, { chatId: 'chat-a' });
    expect(res.statusCode).toBe(201);
    expect(mockStartSession.mock.calls[0]?.[0]).toMatchObject({ chatId: 'chat-a' });
    await app.close();
  });

  it('hands none when the host names no chat', async () => {
    const app = await buildApp();
    const res = await start(app, {});
    expect(res.statusCode).toBe(201);
    expect(mockStartSession.mock.calls[0]?.[0]).not.toHaveProperty('chatId');
    await app.close();
  });

  it.each([
    ['an empty name', ''],
    ['a name with a space', 'chat a'],
    ['a name over the ceiling', 'c'.repeat(257)],
    ['a bare number, which a stream reader would parse as JSON', '17'],
    ['true, which a stream reader would parse as JSON', 'true'],
  ])('refuses %s', async (_label, chatId) => {
    const app = await buildApp();
    const res = await start(app, { chatId });
    expect(res.statusCode).toBe(400);
    expect(mockStartSession).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('POST /v1/sessions/:id/resume — chatId', () => {
  it('hands the chat the host sends for to the session service', async () => {
    const app = await buildApp();
    const res = await resume(app, { chatId: 'chat-a' });
    expect(res.statusCode).toBe(200);
    expect(mockResumeSession.mock.calls[0]?.[0]).toMatchObject({ chatId: 'chat-a' });
    await app.close();
  });

  it('hands null when the host names no chat, so a session of a chat can refuse it', async () => {
    const app = await buildApp();
    const res = await resume(app, {});
    expect(res.statusCode).toBe(200);
    expect(mockResumeSession.mock.calls[0]?.[0]).toMatchObject({ chatId: null });
    await app.close();
  });

  function sessionOfChatB(): void {
    mockResumeSession.mockImplementation(
      (request: { sessionId: string; chatId?: string | null }) => {
        refuseChatMismatch(request.sessionId, 'chat-b', request.chatId);
        return Promise.resolve({ status: 'RUNNING', traceId: 'trace-2' });
      },
    );
  }

  it("answers 409 chat_mismatch, naming both chats, when the session is another chat's", async () => {
    sessionOfChatB();
    const app = await buildApp();
    const res = await resume(app, { chatId: 'chat-a' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'chat_mismatch' });
    expect(res.body).toContain('chat-b');
    expect(res.body).toContain('chat-a');
    await app.close();
  });

  it("answers 409 chat_mismatch when the message names no chat and the session is chat B's", async () => {
    sessionOfChatB();
    const app = await buildApp();
    const res = await resume(app, {});
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'chat_mismatch' });
    await app.close();
  });
});
