import type { Redis } from 'ioredis';

/**
 * The linked calls one root run has made across its whole chain (Plan 351 D9).
 * The counter only rises: a refused call counts too, so the budget bounds the
 * attempts as well as the calls that ran.
 *
 * The TTL reclaims the key of a root run long finished. It is longer than any
 * root run asks over a link, because each question has 10 minutes.
 */
const AGENT_LINK_CALLS_TTL_SECONDS = 7 * 24 * 60 * 60;

export function agentLinkCallsKey(tenantId: string, rootRunId: string): string {
  return `aflow:agent-link-calls:${tenantId}:${rootRunId}`;
}

/** Count one linked call against `rootRunId` and return the count it now holds. */
export async function countAgentLinkCall(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
): Promise<number> {
  const key = agentLinkCallsKey(tenantId, rootRunId);
  const results = await redis.multi().incr(key).expire(key, AGENT_LINK_CALLS_TTL_SECONDS).exec();
  const count = results?.[0]?.[1];
  if (typeof count !== 'number') {
    throw new Error(`The linked-call count of root run ${rootRunId} could not be read.`);
  }
  return count;
}
