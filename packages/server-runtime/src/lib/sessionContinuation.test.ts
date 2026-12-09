import { beforeEach, describe, expect, it, vi } from 'vitest';

const { appendSessionEvent } = vi.hoisted(() => ({
  appendSessionEvent: vi.fn().mockResolvedValue('1-0'),
}));
vi.mock('@aflow/redis', () => ({ appendSessionEvent }));

import { linkContinuedSession, recordSessionContinuation } from './sessionContinuation.js';

const PREDECESSOR = 'd91b04ca-0000-4000-8000-000000000001';
const SUCCESSOR = 'e02c15db-0000-4000-8000-000000000002';

describe('recordSessionContinuation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes the successor onto the failed conversation's own stream", async () => {
    await recordSessionContinuation({} as never, {
      tenantId: 'tenant-1',
      predecessorSessionId: PREDECESSOR,
      successorSessionId: SUCCESSOR,
      actorUserId: 'user-1',
    });

    expect(appendSessionEvent).toHaveBeenCalledTimes(1);
    const [, tenantId, sessionId, event] = appendSessionEvent.mock.calls[0] as [
      unknown,
      string,
      string,
      { eventType: string; sessionId: string; metadata: Record<string, unknown> },
    ];
    expect(tenantId).toBe('tenant-1');
    expect(sessionId).toBe(PREDECESSOR);
    expect(event.eventType).toBe('SessionContinued');
    expect(event.sessionId).toBe(PREDECESSOR);
    expect(event.metadata).toEqual({ successorSessionId: SUCCESSOR, actorUserId: 'user-1' });
  });
});

describe('linkContinuedSession', () => {
  const app = { appContext: { redis: {} } } as never;
  const warn = vi.fn();
  const request = { authUser: { userId: 'user-1' }, log: { warn } } as never;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes nothing for a start that continues no conversation', async () => {
    await linkContinuedSession(app, request, 'tenant-1', undefined, SUCCESSOR);
    expect(appendSessionEvent).not.toHaveBeenCalled();
  });

  it('logs a lost link rather than failing the start that already happened', async () => {
    appendSessionEvent.mockRejectedValueOnce(new Error('redis down'));
    await expect(
      linkContinuedSession(app, request, 'tenant-1', PREDECESSOR, SUCCESSOR),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
