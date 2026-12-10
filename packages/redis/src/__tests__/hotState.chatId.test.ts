/**
 * A session's `chatId` is the host's own name for a chat, and a host may number
 * its chats. The hash stores every field as text and reads digits back as a
 * number unless the schema types the field a string. So a chat named "017" or
 * ".5" must read back as the string it was, or every job the session schedules
 * would carry another chat's tag or fail to parse. `ChatIdSchema` refuses an
 * id that reads as JSON, such as "17", before it reaches the hash.
 */
import { describe, expect, it } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import type { SessionId, TenantId } from '@aflow/schemas';
import { getSessionStateSafe, setSessionState } from '../hotState.js';

const TENANT = 'tenant-chat-id-test' as TenantId;

describe('a session hash keeps its chatId as written', () => {
  it.each([
    ['017', 'd1'],
    ['.5', 'd2'],
    ['chat-17', 'd3'],
    ['12345678-1234-4123-8123-123456789abc', 'd4'],
  ])('reads back %s as that string', async (chatId, suffix) => {
    const redis = new Redis() as unknown as RedisType;
    // One session per case: the mock shares one keyspace across instances.
    const sessionId = `00000000-0000-0000-0000-0000000000${suffix}` as SessionId;
    await setSessionState(redis, {
      sessionId,
      tenantId: TENANT,
      target: { kind: 'platform-role', systemRole: 'test-role' },
      agentVersion: '1',
      status: 'RUNNING',
      createdAt: 1000,
      lastUpdatedAt: 1000,
      chatId,
    });

    const result = await getSessionStateSafe(redis, TENANT, sessionId);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.chatId).toBe(chatId);
  });
});
