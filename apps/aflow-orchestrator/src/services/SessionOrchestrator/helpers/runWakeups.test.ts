import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows: Array<{ eventId: string; payloadRef: string | null }> = [];
vi.mock('@aflow/database', () => ({
  createTenantContext: vi.fn(() => ({})),
  eventLog: {
    eventId: 'event_id',
    payloadRef: 'payload_ref',
    sessionId: 's',
    eventType: 't',
    timestamp: 'ts',
  },
  withTenantSchema: vi.fn(async (_db: unknown, _ctx: unknown, cb: (tx: unknown) => unknown) =>
    cb({
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: () => ({ limit: () => Promise.resolve([...rows]) }) }),
        }),
      }),
    }),
  ),
}));

import { hasUnreadRunWakeups, readRunWakeups } from './runWakeups.js';

beforeEach(() => {
  rows.length = 0;
});

describe('readRunWakeups', () => {
  it('returns the window oldest first, each keyed by its event, skipping what does not read', async () => {
    // Newest first, as the log returns it.
    rows.push(
      { eventId: 'e3', payloadRef: 'gs://b/unreadable' },
      { eventId: 'e2', payloadRef: 'gs://b/completed' },
      { eventId: 'e1', payloadRef: 'gs://b/paused' },
      { eventId: 'e0', payloadRef: null },
    );
    const envelopes: Record<string, unknown> = {
      'gs://b/paused': { runId: 'run-a', outcome: 'paused', waiterId: 'w1' },
      'gs://b/completed': { runId: 'run-a', outcome: 'completed', waiterId: 'w1' },
      'gs://b/unreadable': { nothing: 'here' },
    };
    const payloadStore = {
      retrieve: vi.fn(async (ref: string) => envelopes[ref]),
      exists: vi.fn(async (ref: string) => ref in envelopes),
    };

    const entries = await readRunWakeups(
      {} as never,
      payloadStore,
      'tenant-1' as never,
      'session-1',
    );

    expect(entries).toEqual([
      { eventId: 'e1', envelope: { runId: 'run-a', outcome: 'paused', waiterId: 'w1' } },
      { eventId: 'e2', envelope: { runId: 'run-a', outcome: 'completed', waiterId: 'w1' } },
    ]);
  });

  it('hands over a stored operator cancel wake-up with the current retry policy', async () => {
    rows.push({ eventId: 'e1', payloadRef: 'gs://b/cancelled' });
    const payloadStore = {
      retrieve: vi.fn(async () => ({
        runId: 'run-a',
        outcome: 'cancelled',
        waiterId: 'w1',
        cancellation: {
          cancelledBy: 'operator',
          retryPolicy: 'do_not_restart_without_explicit_user_instruction',
        },
      })),
      exists: vi.fn(async () => true),
    };

    const entries = await readRunWakeups(
      {} as never,
      payloadStore,
      'tenant-1' as never,
      'session-1',
    );

    expect(entries[0]?.envelope.cancellation?.retryPolicy).toBe('cancel_ends_this_run_only');
    expect(JSON.stringify(entries)).not.toContain('do_not_restart');
  });
});

describe('hasUnreadRunWakeups', () => {
  const turnInput = (eventIds: string[]) => ({
    prompt: 'p',
    ...(eventIds.length > 0
      ? {
          newRunWakeups: eventIds.map((eventId) => ({
            eventId,
            envelope: { runId: 'run-a', outcome: 'paused', waiterId: 'w1' },
          })),
        }
      : {}),
  });

  it('is false for a session no run has reported to, without reading the turn', async () => {
    const payloadStore = { retrieve: vi.fn(), exists: vi.fn() };
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(false);
    expect(payloadStore.retrieve).not.toHaveBeenCalled();
  });

  const envelope = { runId: 'run-a', outcome: 'paused', waiterId: 'w1' };

  /** Serves the turn's input and each wakeup's envelope; anything else is gone. */
  function storeHolding(stored: Record<string, unknown>) {
    return {
      retrieve: vi.fn(async (ref: string) =>
        ref in stored ? stored[ref] : Promise.reject(new Error(`Payload not found: ${ref}`)),
      ),
      exists: vi.fn(async (ref: string) => ref in stored),
    };
  }

  it('is false when the turn was handed every wakeup in the window', async () => {
    rows.push({ eventId: 'e2', payloadRef: 'gs://b/2' }, { eventId: 'e1', payloadRef: 'gs://b/1' });
    const payloadStore = storeHolding({
      'gs://b/turn': turnInput(['e1', 'e2']),
      'gs://b/1': envelope,
      'gs://b/2': envelope,
    });
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(false);
  });

  it('is true for a wakeup that landed after the turn’s input was built', async () => {
    rows.push({ eventId: 'e2', payloadRef: 'gs://b/2' }, { eventId: 'e1', payloadRef: 'gs://b/1' });
    const payloadStore = storeHolding({
      'gs://b/turn': turnInput(['e1']),
      'gs://b/1': envelope,
      'gs://b/2': envelope,
    });
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(true);
  });

  it('counts a wakeup as unread when the turn’s input cannot be read', async () => {
    rows.push({ eventId: 'e1', payloadRef: 'gs://b/1' });
    const payloadStore = storeHolding({ 'gs://b/1': envelope });
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(true);
  });

  it('does not count a wakeup no turn can be handed', async () => {
    // Newest first: an envelope past the payload store's TTL, one that does not
    // parse, and a row with no envelope at all — none of which the reader returns.
    rows.push(
      { eventId: 'e3', payloadRef: 'gs://b/expired' },
      { eventId: 'e2', payloadRef: 'gs://b/unparsable' },
      { eventId: 'e1', payloadRef: null },
    );
    const payloadStore = storeHolding({
      'gs://b/turn': turnInput([]),
      'gs://b/unparsable': { nothing: 'here' },
    });

    await expect(
      readRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1'),
    ).resolves.toEqual([]);
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(false);
  });

  it('does not count a wakeup whose stored bytes are not JSON', async () => {
    rows.push({ eventId: 'e1', payloadRef: 'gs://b/garbled' });
    const payloadStore = {
      retrieve: vi.fn(async (ref: string) =>
        ref === 'gs://b/turn' ? turnInput([]) : JSON.parse('{garbled'),
      ),
      exists: vi.fn(async () => true),
    };
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(false);
  });

  it('leaves a wakeup unread when the store cannot answer for its envelope', async () => {
    rows.push({ eventId: 'e1', payloadRef: 'gs://b/1' });
    const unavailable = new Error('ECONNRESET');
    const payloadStore = {
      retrieve: vi.fn(async (ref: string) =>
        ref === 'gs://b/turn' ? turnInput([]) : Promise.reject(unavailable),
      ),
      exists: vi.fn(async () => true),
    };

    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).rejects.toBe(unavailable);
    await expect(
      readRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1'),
    ).resolves.toEqual([]);
  });

  it('hides no other wakeup behind one the store cannot answer for', async () => {
    rows.push(
      { eventId: 'e3', payloadRef: 'gs://b/3' },
      { eventId: 'e2', payloadRef: 'gs://b/flaky' },
      { eventId: 'e1', payloadRef: 'gs://b/1' },
    );
    const payloadStore = {
      retrieve: vi.fn(async (ref: string) => {
        if (ref === 'gs://b/turn') return turnInput([]);
        if (ref === 'gs://b/flaky') throw new Error('ECONNRESET');
        return envelope;
      }),
      exists: vi.fn(async () => true),
    };

    await expect(
      readRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1'),
    ).resolves.toEqual([
      { eventId: 'e1', envelope },
      { eventId: 'e3', envelope },
    ]);
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(true);
  });

  it('still counts a deliverable wakeup beside one that is not', async () => {
    rows.push(
      { eventId: 'e2', payloadRef: 'gs://b/expired' },
      { eventId: 'e1', payloadRef: 'gs://b/1' },
    );
    const payloadStore = storeHolding({ 'gs://b/turn': turnInput([]), 'gs://b/1': envelope });
    await expect(
      hasUnreadRunWakeups({} as never, payloadStore, 'tenant-1' as never, 's1', 'gs://b/turn'),
    ).resolves.toBe(true);
  });
});
