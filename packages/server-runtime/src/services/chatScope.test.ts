/**
 * Plan 348 slice 3: two chats under one binding are two sessions, and the
 * session service keeps them apart. A session takes its chat from the start
 * request into its QUEUED state and the start command. A host's message never
 * reaches chat B's session unless it names chat B: one naming chat A or none
 * is refused before anything is dispatched, so no turn of chat B runs on it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionId, StepExecutionId, TenantId } from '@aflow/schemas';

const SESSION_A = '8392db8e-0000-4000-8000-0000000000a1' as SessionId;
const SESSION_B = '8392db8e-0000-4000-8000-0000000000b1' as SessionId;
const STEP = '8392db8e-0000-4000-8000-0000000000c1' as StepExecutionId;
const TENANT = 'a0000000-0000-0000-0000-000000000001' as TenantId;

const mockDispatchResume = vi.fn();
vi.mock('@aflow/cybernetic-runtime', () => ({
  dispatchResume: (...args: unknown[]) => mockDispatchResume(...args),
  rehydratePausedRun: vi.fn(),
  loadPendingWaitersForSession: vi.fn(() => Promise.resolve([])),
  loadParkedStepWaitersForSession: vi.fn(() => Promise.resolve([])),
}));

const sessions = new Map<string, Record<string, unknown>>();
const mockSetSessionState = vi.fn();
const mockAddControlMessage = vi.fn();
vi.mock('@aflow/redis', async () => ({
  ...(await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis')),
  getSessionStateSafe: (_redis: unknown, _tenant: unknown, sessionId: string) =>
    Promise.resolve(
      sessions.has(sessionId) ? { ok: true, state: sessions.get(sessionId) } : { ok: false },
    ),
  setSessionState: (...args: unknown[]) => mockSetSessionState(...args),
  addControlMessage: (...args: unknown[]) => mockAddControlMessage(...args),
  claimControlDispatchIdempotency: vi.fn(() => Promise.resolve({ claimed: true })),
  appendSessionEvent: vi.fn(() => Promise.resolve()),
  markSessionDirty: vi.fn(() => Promise.resolve()),
}));

import { ChatMismatchError, refuseChatMismatch } from './chatScope.js';
import { createSessionService } from './sessions.js';
import type { AppContext } from './context.js';

const service = createSessionService({
  db: {},
  redis: {},
  payloadStore: null,
  isMock: false,
} as unknown as AppContext);

function pausedSession(sessionId: SessionId, chatId?: string): void {
  sessions.set(sessionId, {
    sessionId,
    status: 'PAUSED',
    currentStepExecutionId: STEP,
    ...(chatId === undefined ? {} : { chatId }),
  });
}

/** `null` is a host's message that named no chat. `undefined` is the platform's own resume. */
function sendTo(sessionId: SessionId, chatId?: string | null) {
  return service.resumeSession({
    tenantId: TENANT,
    sessionId,
    stepExecutionId: STEP,
    input: { input: 'What have I spent?' },
    ...(chatId === undefined ? {} : { chatId }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  sessions.clear();
  mockDispatchResume.mockResolvedValue(undefined);
});

describe('two chats under one binding', () => {
  beforeEach(() => {
    pausedSession(SESSION_A, 'chat-a');
    pausedSession(SESSION_B, 'chat-b');
  });

  it("deliver each chat's message to its own session", async () => {
    await sendTo(SESSION_A, 'chat-a');
    await sendTo(SESSION_B, 'chat-b');

    expect(
      mockDispatchResume.mock.calls.map((call) => (call[2] as { sessionId: string }).sessionId),
    ).toEqual([SESSION_A, SESSION_B]);
  });

  it("refuse chat A's message to chat B's session with a 409, and dispatch nothing", async () => {
    await expect(sendTo(SESSION_B, 'chat-a')).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('belongs to chat "chat-b"') as string,
    });
    expect(mockDispatchResume).not.toHaveBeenCalled();
  });

  it("refuse a host's message that names no chat to chat B's session, and dispatch nothing", async () => {
    await expect(sendTo(SESSION_B, null)).rejects.toMatchObject({
      statusCode: 409,
      code: 'chat_mismatch',
      message: expect.stringContaining('names no chat') as string,
    });
    expect(mockDispatchResume).not.toHaveBeenCalled();
  });

  it("deliver the platform's own resume, which speaks for no chat", async () => {
    await sendTo(SESSION_B);
    expect(mockDispatchResume).toHaveBeenCalledOnce();
  });

  it("deliver a host's message that names no chat to a session that belongs to none", async () => {
    pausedSession(SESSION_A);
    await sendTo(SESSION_A, null);
    expect(mockDispatchResume).toHaveBeenCalledOnce();
  });

  it('refuse a message naming a chat to a session that belongs to none', async () => {
    pausedSession(SESSION_A);
    await expect(sendTo(SESSION_A, 'chat-a')).rejects.toMatchObject({ statusCode: 409 });
    expect(mockDispatchResume).not.toHaveBeenCalled();
  });
});

describe('starting a session for a chat', () => {
  it('writes the chat to the QUEUED state and the start command', async () => {
    await service.startSession(
      {
        tenantId: TENANT,
        target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
        activatedByPerson: true,
        chatId: 'chat-a',
      },
      'https://api.example.com',
    );

    expect(mockSetSessionState.mock.calls[0]?.[1]).toMatchObject({
      status: 'QUEUED',
      chatId: 'chat-a',
    });
    expect(mockAddControlMessage.mock.calls[0]?.[1]).toMatchObject({
      type: 'start_run',
      chatId: 'chat-a',
    });
  });
});

describe('refuseChatMismatch', () => {
  it('passes a message naming the session’s own chat, and the platform’s own resume', () => {
    expect(() => refuseChatMismatch(SESSION_A, 'chat-a', 'chat-a')).not.toThrow();
    expect(() => refuseChatMismatch(SESSION_A, 'chat-a', undefined)).not.toThrow();
    expect(() => refuseChatMismatch(SESSION_A, undefined, undefined)).not.toThrow();
    expect(() => refuseChatMismatch(SESSION_A, undefined, null)).not.toThrow();
  });

  it('refuses a host’s message that names no chat to a session of a chat', () => {
    expect(() => refuseChatMismatch(SESSION_A, 'chat-a', null)).toThrow(ChatMismatchError);
  });
});
