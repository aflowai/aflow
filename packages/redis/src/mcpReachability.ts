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
  return (await forgetMcpBindingsUnreachable(redis, tenantId, spaceId, [bindingId])) > 0;
}

/**
 * Drop the marks of deleted bindings. The hash carries no TTL, so every path
 * that deletes a binding calls this: a binding created again under a former
 * id would otherwise read as unreachable before any call to it. Returns how
 * many marks it removed.
 */
export async function forgetMcpBindingsUnreachable(
  redis: Redis,
  tenantId: string,
  spaceId: string,
  bindingIds: readonly string[],
): Promise<number> {
  if (bindingIds.length === 0) return 0;
  const removed = await redis.hdel(StreamKeys.mcpUnreachableKey(tenantId, spaceId), ...bindingIds);
  if (removed > 0) await bumpSpaceContextGen(redis, tenantId, spaceId);
  return removed;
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
