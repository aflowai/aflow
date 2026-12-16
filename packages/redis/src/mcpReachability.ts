import type { Redis } from 'ioredis';
import { McpUnreachableSchema, StreamKeys, type McpUnreachable } from '@aflow/schemas';
import { bumpSpaceContextGen } from './hotState/session.js';

/**
 * Mark an MCP binding's server unreachable. A new mark bumps the space's
 * SpaceContext generation, so every live run in the space reads it on its next
 * turn. A repeated mark changes only the stored cause and moves nothing.
 */
export async function markMcpBindingUnreachable(
  redis: Redis,
  tenantId: string,
  spaceId: string,
  bindingId: string,
  unreachable: McpUnreachable,
): Promise<void> {
  const added = await redis.hset(
    StreamKeys.mcpUnreachableKey(tenantId, spaceId),
    bindingId,
    JSON.stringify(unreachable),
  );
  if (added > 0) await bumpSpaceContextGen(redis, tenantId, spaceId);
}

/** Clear a binding's mark after a call reached its server. Returns whether one was set. */
export async function clearMcpBindingUnreachable(
  redis: Redis,
  tenantId: string,
  spaceId: string,
  bindingId: string,
): Promise<boolean> {
  const removed = await redis.hdel(StreamKeys.mcpUnreachableKey(tenantId, spaceId), bindingId);
  if (removed === 0) return false;
  await bumpSpaceContextGen(redis, tenantId, spaceId);
  return true;
}

/** Every marked binding of a space, keyed by bindingId. A field that does not parse is skipped. */
export async function readMcpUnreachable(
  redis: Redis,
  tenantId: string,
  spaceId: string,
): Promise<Map<string, McpUnreachable>> {
  const raw = await redis.hgetall(StreamKeys.mcpUnreachableKey(tenantId, spaceId));
  const marks = new Map<string, McpUnreachable>();
  for (const [bindingId, json] of Object.entries(raw)) {
    try {
      const parsed = McpUnreachableSchema.safeParse(JSON.parse(json));
      if (parsed.success) marks.set(bindingId, parsed.data);
    } catch {
      // A field that is not JSON reads as no mark.
    }
  }
  return marks;
}
