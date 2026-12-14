/**
 * Plan 351 P5 — the conversation records over Redis: a root run's end takes
 * every conversation it opened and cancels each linked session, and a half
 * switched off closes the conversation over it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const control = vi.hoisted(() => ({ messages: [] as Record<string, unknown>[] }));

vi.mock('@aflow/redis', async () => {
  const actual = await vi.importActual<typeof import('@aflow/redis')>('@aflow/redis');
  return {
    ...actual,
    addControlMessage: (_redis: unknown, message: Record<string, unknown>) => {
      control.messages.push(message);
      return Promise.resolve('1-0');
    },
  };
});

const { closeAgentLinkConversationOver, closeRootRunConversations, isRestingLinkedSession } =
  await import('../linkedConversation.js');
const { agentLinkConversationsKey, agentLinkOpenQuestionKey, openAgentLinkConversation } =
  await import('@aflow/redis');

const TENANT = 'tenant-1';
const ROOT = 'root-run';
const HALF_A = '33333333-3333-4333-8333-333333333333';
const HALF_B = '44444444-4444-4444-8444-444444444444';

/** Enough of a Redis for the conversation records: hashes and plain keys. */
function fakeRedis() {
  const hashes = new Map<string, Map<string, string>>();
  const keys = new Map<string, string>();
  const redis = {
    hashes,
    keys,
    hget: (key: string, field: string) => Promise.resolve(hashes.get(key)?.get(field) ?? null),
    hdel: (key: string, field: string) => Promise.resolve(hashes.get(key)?.delete(field) ? 1 : 0),
    hgetall: (key: string) => Promise.resolve(Object.fromEntries(hashes.get(key) ?? [])),
    del: (...names: string[]) => {
      for (const name of names) {
        hashes.delete(name);
        keys.delete(name);
      }
      return Promise.resolve(names.length);
    },
    multi() {
      const ops: (() => void)[] = [];
      const chain = {
        hset: (key: string, field: string, value: string) => {
          ops.push(() => {
            const hash = hashes.get(key) ?? new Map<string, string>();
            hash.set(field, value);
            hashes.set(key, hash);
          });
          return chain;
        },
        expire: () => chain,
        exec: () => {
          for (const op of ops) op();
          return Promise.resolve([]);
        },
      };
      return chain;
    },
  };
  return redis;
}

beforeEach(() => {
  control.messages = [];
});

describe('closing conversations', () => {
  it('cancels every linked session a root run opened once the run has ended', async () => {
    const redis = fakeRedis();
    await openAgentLinkConversation(redis as never, TENANT, ROOT, HALF_A, 'linked-a');
    await openAgentLinkConversation(redis as never, TENANT, ROOT, HALF_B, 'linked-b');
    redis.keys.set(agentLinkOpenQuestionKey(TENANT, ROOT, HALF_A), '{"stepExecutionId":"s"}');

    const closed = await closeRootRunConversations(redis as never, TENANT, ROOT, 'trace-root');

    expect(closed.sort()).toEqual(['linked-a', 'linked-b']);
    expect(control.messages.map((m) => [m['type'], m['runId']]).sort()).toEqual([
      ['cancel_run', 'linked-a'],
      ['cancel_run', 'linked-b'],
    ]);
    // Nothing of the run's conversations is left to continue.
    expect(redis.hashes.has(agentLinkConversationsKey(TENANT, ROOT))).toBe(false);
    expect(redis.keys.size).toBe(0);
  });

  it('closes nothing for a root run that opened no conversation', async () => {
    const closed = await closeRootRunConversations(fakeRedis() as never, TENANT, ROOT, 't');

    expect(closed).toEqual([]);
    expect(control.messages).toEqual([]);
  });

  it('closes the one conversation over a half switched off, and leaves the others', async () => {
    const redis = fakeRedis();
    await openAgentLinkConversation(redis as never, TENANT, ROOT, HALF_A, 'linked-a');
    await openAgentLinkConversation(redis as never, TENANT, ROOT, HALF_B, 'linked-b');

    const closed = await closeAgentLinkConversationOver(redis as never, TENANT, ROOT, HALF_A, 't');

    expect(closed).toBe('linked-a');
    expect(control.messages).toEqual([
      expect.objectContaining({ type: 'cancel_run', runId: 'linked-a' }),
    ]);
    expect(redis.hashes.get(agentLinkConversationsKey(TENANT, ROOT))?.get(HALF_B)).toBe('linked-b');
  });

  it('reads a session as resting only while it waits for the next question', () => {
    expect(isRestingLinkedSession({ status: 'PAUSED', pauseReason: 'agent_link_rest' })).toBe(true);
    expect(isRestingLinkedSession({ status: 'RUNNING', pauseReason: 'agent_link_rest' })).toBe(
      false,
    );
    expect(isRestingLinkedSession({ status: 'PAUSED', pauseReason: 'input_required' })).toBe(false);
  });
});
