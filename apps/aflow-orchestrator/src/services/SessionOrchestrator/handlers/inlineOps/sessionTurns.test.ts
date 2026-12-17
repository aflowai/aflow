import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTurnsReadOutputSchema } from '@aflow/schemas';
import type { InlineHandlerArgs } from './types.js';

const { success, error, readSessionMetadata, tailAfter } = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  readSessionMetadata: vi.fn(),
  tailAfter: vi.fn(),
}));
vi.mock('./helpers.js', () => ({
  emitStepSuccess: success,
  emitStepError: error,
  readInlineOpInput: (args: InlineHandlerArgs) => args.payloadStore.retrieve(args.resolvedInputRef),
}));
vi.mock('@aflow/database', () => ({ getDatabase: () => ({}), readSessionMetadata }));
vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aflow/cybernetic-runtime')>()),
  createSessionEventPages: () => ({ tailAfter }),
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
    tailAfter.mockReset();
  });

  it('answers an unknown session as not found, with no turns and no error', async () => {
    readSessionMetadata.mockResolvedValue(null);
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(error).not.toHaveBeenCalled();
    expect(SessionTurnsReadOutputSchema.parse(success.mock.calls.at(-1)?.[1])).toEqual({
      sessionId: SESSION,
      found: false,
      turns: [],
    });
    expect(tailAfter).not.toHaveBeenCalled();
  });

  it('answers a session of another space as not found, and reads none of its events', async () => {
    readSessionMetadata.mockResolvedValue({ sessionId: SESSION, spaceId: 'another-space' });
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(success.mock.calls.at(-1)?.[1]).toMatchObject({ found: false, turns: [] });
    expect(tailAfter).not.toHaveBeenCalled();
  });

  it('answers a session of this space with no turns as found and empty', async () => {
    readSessionMetadata.mockResolvedValue({ sessionId: SESSION, spaceId: SPACE });
    tailAfter.mockResolvedValue({
      kind: 'events',
      events: [],
      eventCursors: [],
      nextCursor: '',
      hasMore: false,
    });
    await handleSessionTurnsReadInline(args({ sessionId: SESSION }));
    expect(error).not.toHaveBeenCalled();
    expect(SessionTurnsReadOutputSchema.parse(success.mock.calls.at(-1)?.[1])).toEqual({
      sessionId: SESSION,
      found: true,
      turns: [],
    });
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
