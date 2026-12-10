/**
 * A session's `chatId` is the host's own name for a chat, and a host may number
 * its chats. The hash stores every field as text, so a chat named "17" must
 * read back as the string it was, or every job the session schedules would
 * carry another chat's tag or fail to parse.
 */
import { describe, expect, it } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import type { SessionId, TenantId } from '@aflow/schemas';
import { getSessionStateSafe, setSessionState } from '../hotState.js';

const TENANT = 'tenant-chat-id-test' as TenantId;

describe('a session hash keeps its chatId as written', () => {
  it.each(['17', 'true', '{"chat":1}', 'chat-a'])(
    'reads back %s as that string',
    async (chatId) => {
      const redis = new Redis() as unknown as RedisType;
      const sessionId = '00000000-0000-0000-0000-0000000000d1' as SessionId;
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
    },
  );
});
