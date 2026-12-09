/**
 * A paused conversation can be cancelled. The cancel route used to refuse
 * status PAUSED, which left a question nobody would answer holding its
 * conversation open for good. The orchestrator's cancel closes that question
 * as declined (see the orchestrator's declinedQuestion test).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionId, TenantId } from '@aflow/schemas';

const SESSION = '8392db8e-0000-4000-8000-000000000001' as SessionId;
const TENANT = 'a0000000-0000-0000-0000-000000000001' as TenantId;

const mockRehydrate = vi.fn();
vi.mock('@aflow/cybernetic-runtime', () => ({
  dispatchResume: vi.fn(),
  rehydratePausedRun: (...args: unknown[]) => mockRehydrate(...args),
  loadPendingWaitersForSession: vi.fn(() => Promise.resolve([])),
  loadParkedStepWaitersForSession: vi.fn(() => Promise.resolve([])),
}));

const mockGetSessionStateSafe = vi.fn();
const mockAddControlMessage = vi.fn();
vi.mock('@aflow/redis', async () => ({
  ...(await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis')),
  getSessionStateSafe: (...args: unknown[]) => mockGetSessionStateSafe(...args),
  addControlMessage: (...args: unknown[]) => mockAddControlMessage(...args),
}));

import { createSessionService } from './sessions.js';
import type { AppContext } from './context.js';

const service = createSessionService({
  db: {},
  redis: {},
  payloadStore: null,
  isMock: false,
} as unknown as AppContext);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('cancelSession', () => {
  it('cancels a PAUSED conversation instead of refusing it', async () => {
    mockGetSessionStateSafe.mockResolvedValue({
      ok: true,
      state: { sessionId: SESSION, status: 'PAUSED', pauseType: 'user_input' },
    });

    await expect(service.cancelSession({ tenantId: TENANT, sessionId: SESSION })).resolves.toEqual({
      status: 'CANCELLING',
      message: 'Cancellation requested',
    });
    expect(mockAddControlMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'cancel_run', runId: SESSION }),
    );
  });

  it('restores a paused conversation whose hot state aged out before it sends the cancel', async () => {
    mockGetSessionStateSafe.mockResolvedValue({ ok: false });
    mockRehydrate.mockResolvedValue({ sessionId: SESSION, status: 'PAUSED' });

    await service.cancelSession({ tenantId: TENANT, sessionId: SESSION });

    expect(mockRehydrate).toHaveBeenCalledOnce();
    expect(mockAddControlMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'cancel_run', runId: SESSION }),
    );
  });

  it('still refuses a session that has already ended', async () => {
    mockGetSessionStateSafe.mockResolvedValue({
      ok: true,
      state: { sessionId: SESSION, status: 'CANCELLED' },
    });

    await expect(
      service.cancelSession({ tenantId: TENANT, sessionId: SESSION }),
    ).rejects.toMatchObject({ statusCode: 409, currentStatus: 'CANCELLED' });
    expect(mockAddControlMessage).not.toHaveBeenCalled();
  });
});
