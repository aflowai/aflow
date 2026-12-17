import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTurnsReadOutputSchema } from '@aflow/schemas';
import type { InlineHandlerArgs } from './types.js';

const { success, error, readSessionMetadata, getSessionSpaceId, tailAfter, tailBefore } =
  vi.hoisted(() => ({
    success: vi.fn(),
    error: vi.fn(),
    readSessionMetadata: vi.fn(),
    getSessionSpaceId: vi.fn(),
    tailAfter: vi.fn(),
    tailBefore: vi.fn(),
  }));
vi.mock('./helpers.js', () => ({
  emitStepSuccess: success,
  emitStepError: error,
  readInlineOpInput: (args: InlineHandlerArgs) => args.payloadStore.retrieve(args.resolvedInputRef),
}));
vi.mock('@aflow/database', () => ({ getDatabase: () => ({}), readSessionMetadata }));
vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/redis')>()),
  getSessionSpaceId,
}));
vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/cybernetic-runtime')>()),
  createSessionEventPages: () => ({ tailAfter, tailBefore }),
}));
const { handleSessionTurnsReadInline } = await import('./sessionTurns.js');

const SPACE = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-0000000000aa';

function args(input: unknown): InlineHandlerArgs {
  return {
    redis: {},
    payloadStore: { retrieve: () => Promise.resolve(input) },
    resolvedInputRef: 'inline:input',
    stepDef: { operation: 'session.turns.read' },
    context: { tenantId: '00000000-0000-4000-8000-000000000001', spaceId: SPACE, runId: SESSION },
  } as unknown as InlineHandlerArgs;
}

describe('session.turns.read', () => {
  beforeEach(() => {
    success.mockClear();
    error.mockClear();
    readSessionMetadata.mockReset();
    getSessionSpaceId.mockReset();
    tailAfter.mockReset();
    tailBefore.mockReset();
  });

  it('answers an unknown session as not found, with no turns and no error', async () => {
    readSessionMetadata.mockResolvedValue(null);
    getSessionSpaceId.mockResolvedValue(undefined);
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(error).not.toHaveBeenCalled();
    expect(SessionTurnsReadOutputSchema.parse(success.mock.calls.at(-1)?.[1])).toEqual({
      sessionId: SESSION,
      found: false,
      turns: [],
    });
    expect(tailAfter).not.toHaveBeenCalled();
  });

  it('reads a live session of this space whose row is not yet written', async () => {
    readSessionMetadata.mockResolvedValue(null);
    getSessionSpaceId.mockResolvedValue(SPACE);
    tailAfter.mockResolvedValue({
      kind: 'events',
      events: [
        {
          eventId: 'e1',
          eventType: 'SessionStarted',
          timestamp: new Date().toISOString(),
          sessionId: SESSION,
        },
      ],
      eventCursors: ['c1'],
      nextCursor: 'c1',
      hasMore: false,
    });
    tailBefore.mockResolvedValue({ events: [], eventCursors: [], nextCursor: '', hasOlder: false });
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(error).not.toHaveBeenCalled();
    expect(SessionTurnsReadOutputSchema.parse(success.mock.calls.at(-1)?.[1])).toEqual({
      sessionId: SESSION,
      found: true,
      turns: [],
    });
    expect(tailAfter.mock.calls[0]?.[3]).toEqual({ limit: 1 });
  });

  it('answers a live session of another space as not found, and reads none of its events', async () => {
    readSessionMetadata.mockResolvedValue(null);
    getSessionSpaceId.mockResolvedValue('another-space');
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(success.mock.calls.at(-1)?.[1]).toMatchObject({ found: false, turns: [] });
    expect(tailAfter).not.toHaveBeenCalled();
  });

  it('answers a live session of this space with no events as not found', async () => {
    readSessionMetadata.mockResolvedValue(null);
    getSessionSpaceId.mockResolvedValue(SPACE);
    tailAfter.mockResolvedValue({
      kind: 'events',
      events: [],
      eventCursors: [],
      nextCursor: '',
      hasMore: false,
    });
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(success.mock.calls.at(-1)?.[1]).toMatchObject({ found: false, turns: [] });
    expect(tailAfter).toHaveBeenCalledTimes(1);
  });

  it('answers a session of another space as not found, and reads none of its events', async () => {
    readSessionMetadata.mockResolvedValue({ sessionId: SESSION, spaceId: 'another-space' });
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(success.mock.calls.at(-1)?.[1]).toMatchObject({ found: false, turns: [] });
    expect(tailAfter).not.toHaveBeenCalled();
  });

  it('answers a session of this space with no turns as found and empty', async () => {
    readSessionMetadata.mockResolvedValue({ sessionId: SESSION, spaceId: SPACE });
    tailBefore.mockResolvedValue({ events: [], eventCursors: [], nextCursor: '', hasOlder: false });
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(error).not.toHaveBeenCalled();
    expect(SessionTurnsReadOutputSchema.parse(success.mock.calls.at(-1)?.[1])).toEqual({
      sessionId: SESSION,
      found: true,
      turns: [],
    });
  });

  it('reads from the session’s end unless the caller asks for oldest_first', async () => {
    readSessionMetadata.mockResolvedValue({ sessionId: SESSION, spaceId: SPACE });
    tailBefore.mockResolvedValue({ events: [], eventCursors: [], nextCursor: '', hasOlder: false });
    tailAfter.mockResolvedValue({
      kind: 'events',
      events: [],
      eventCursors: [],
      nextCursor: '',
      hasMore: false,
    });
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(tailBefore).toHaveBeenCalledTimes(1);
    expect(tailBefore.mock.calls[0]?.[2]).toBeUndefined();
    expect(tailAfter).not.toHaveBeenCalled();

    tailBefore.mockClear();
    await handleSessionTurnsReadInline(args({ sessionId: SESSION, order: 'oldest_first' }));
    expect(tailAfter).toHaveBeenCalledTimes(1);
    expect(tailBefore).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('refuses an argument that would ask for a body', async () => {
    await handleSessionTurnsReadInline(args({ sessionId: SESSION, includeMessages: true }));
    expect(success).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.anything(),
      'SESSION_TURNS_INVALID_INPUT',
      expect.stringContaining('includeMessages'),
      expect.any(Number),
      'validation',
    );
  });
});
