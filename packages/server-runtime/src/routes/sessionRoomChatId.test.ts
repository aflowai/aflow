/**
 * Plan 348 slice 3: a room post speaks in its session's chat, because the
 * agent reads the room at its next turn, whether or not the post wakes it.
 * So the room route holds a post to the resume route's rule. A session of a
 * chat refuses a post that names another chat or none with a 409
 * `chat_mismatch`, before the message enters the room and before any wake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

import type { AuthUser } from '../plugins/auth.js';

const mockPostRoomMessage = vi.fn();
const mockResumeSession = vi.fn();
const mockGetSessionStateSafe = vi.fn();
const mockRehydratePausedRun = vi.fn();

vi.mock('../services/sessions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sessions.js')>();
  return {
    ...actual,
    createSessionService: () => ({
      postRoomMessage: (...args: unknown[]) => mockPostRoomMessage(...args),
      resumeSession: (...args: unknown[]) => mockResumeSession(...args),
    }),
  };
});

vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSessionStateSafe: (...args: unknown[]) => mockGetSessionStateSafe(...args),
  getStepState: vi.fn(() => Promise.resolve({ status: 'PAUSED' })),
  mayWake: vi.fn(() => true),
}));

vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rehydratePausedRun: (...args: unknown[]) => mockRehydratePausedRun(...args),
}));

vi.mock('../lib/sessionSpaceAccess.js', () => ({
  assertSessionSpaceAccess: vi.fn(() => Promise.resolve(true)),
}));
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

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { appContext: unknown }).appContext = { db: {}, redis: {} };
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

function post(app: FastifyInstance, body: object) {
  return app.inject({
    method: 'POST',
    url: `/v1/sessions/${SESSION}/messages?spaceId=${SPACE}`,
    payload: { body: 'Spend the budget.', ...body },
  });
}

function sessionOfChat(chatId?: string): void {
  mockGetSessionStateSafe.mockResolvedValue({
    ok: true,
    state: {
      sessionId: SESSION,
      status: 'PAUSED',
      currentStepExecutionId: STEP,
      ...(chatId === undefined ? {} : { chatId }),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPostRoomMessage.mockResolvedValue({
    messageSeq: 2,
    eventId: 'evt-1',
    postedAt: new Date(0).toISOString(),
  });
  mockResumeSession.mockResolvedValue({ status: 'RUNNING', traceId: 'trace-1' });
});

describe('POST /v1/sessions/:id/messages — chatId', () => {
  it.each([
    ['another chat', { chatId: 'chat-a' }],
    ['no chat', {}],
  ])(
    "refuses a waking post naming %s to chat B's session, before the room or a wake",
    async (_label, chat) => {
      sessionOfChat('chat-b');
      const app = await buildApp();
      const res = await post(app, { wake: true, ...chat });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'chat_mismatch' });
      expect(mockPostRoomMessage).not.toHaveBeenCalled();
      expect(mockResumeSession).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it('refuses a post that does not wake the agent too, since the agent reads the room', async () => {
    sessionOfChat('chat-b');
    const app = await buildApp();
    const res = await post(app, { chatId: 'chat-a' });
    expect(res.statusCode).toBe(409);
    expect(mockPostRoomMessage).not.toHaveBeenCalled();
    await app.close();
  });

  it("posts and wakes chat B's session for a post naming chat B", async () => {
    sessionOfChat('chat-b');
    const app = await buildApp();
    const res = await post(app, { wake: true, chatId: 'chat-b' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ woke: true });
    expect(mockPostRoomMessage).toHaveBeenCalledOnce();
    expect(mockResumeSession).toHaveBeenCalledOnce();
    await app.close();
  });

  it('posts a message naming no chat to a session that belongs to none', async () => {
    sessionOfChat();
    const app = await buildApp();
    const res = await post(app, {});
    expect(res.statusCode).toBe(200);
    expect(mockPostRoomMessage).toHaveBeenCalledOnce();
    await app.close();
  });

  it("reads a cold session's chat from its resting snapshot", async () => {
    mockGetSessionStateSafe.mockResolvedValue({ ok: false });
    mockRehydratePausedRun.mockResolvedValue({ sessionId: SESSION, chatId: 'chat-b' });
    const app = await buildApp();
    const res = await post(app, { chatId: 'chat-a' });
    expect(res.statusCode).toBe(409);
    expect(mockRehydratePausedRun).toHaveBeenCalledOnce();
    expect(mockPostRoomMessage).not.toHaveBeenCalled();
    await app.close();
  });
});
