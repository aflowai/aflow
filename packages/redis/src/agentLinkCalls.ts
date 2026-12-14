import type { Redis } from 'ioredis';

/**
 * The linked calls one root run has made across its whole chain (Plan 351 D9).
 * The counter only rises: a refused call counts too, so the budget bounds the
 * attempts as well as the calls that ran.
 *
 * The TTL reclaims the key of a root run long finished. It is longer than any
 * root run asks over a link, because each question has 10 minutes. The
 * conversation keys below share it.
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

/** The linked calls `rootRunId` has made so far, refused ones included. */
export async function readAgentLinkCalls(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
): Promise<number> {
  const raw = await redis.get(agentLinkCallsKey(tenantId, rootRunId));
  const count = raw === null ? 0 : Number(raw);
  return Number.isFinite(count) ? count : 0;
}

/**
 * The conversations one root run holds (Plan 351 P5): a hash from each link
 * half's id to the linked session that answers over it. The platform keys a
 * conversation from state, so a question can never name another run's.
 */
export function agentLinkConversationsKey(tenantId: string, rootRunId: string): string {
  return `aflow:agent-link-conversations:${tenantId}:${rootRunId}`;
}

/** The question a conversation answers now, while one is open. */
export function agentLinkOpenQuestionKey(
  tenantId: string,
  rootRunId: string,
  halfId: string,
): string {
  return `aflow:agent-link-open-question:${tenantId}:${rootRunId}:${halfId}`;
}

/** The linked session that holds the conversation over `halfId`, if one is open. */
export async function readAgentLinkConversation(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
  halfId: string,
): Promise<string | null> {
  return redis.hget(agentLinkConversationsKey(tenantId, rootRunId), halfId);
}

/** Record `linkedSessionId` as the conversation over `halfId` in `rootRunId`. */
export async function openAgentLinkConversation(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
  halfId: string,
  linkedSessionId: string,
): Promise<void> {
  const key = agentLinkConversationsKey(tenantId, rootRunId);
  await redis
    .multi()
    .hset(key, halfId, linkedSessionId)
    .expire(key, AGENT_LINK_CALLS_TTL_SECONDS)
    .exec();
}

/**
 * Forget the conversation over `halfId` while `linkedSessionId` still holds
 * it, and release its open question. The next call over the half opens a new
 * linked session.
 */
export async function forgetAgentLinkConversation(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
  halfId: string,
  linkedSessionId: string,
): Promise<void> {
  const key = agentLinkConversationsKey(tenantId, rootRunId);
  if ((await redis.hget(key, halfId)) === linkedSessionId) await redis.hdel(key, halfId);
  await redis.del(agentLinkOpenQuestionKey(tenantId, rootRunId, halfId));
}

/**
 * Take every conversation `rootRunId` opened, once it has ended: each linked
 * session id, with the record and the open questions deleted. A root run
 * opens at most one conversation per call, so its call budget bounds the hash.
 */
export async function takeAgentLinkConversations(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
): Promise<string[]> {
  const key = agentLinkConversationsKey(tenantId, rootRunId);
  const byHalf = await redis.hgetall(key);
  const halves = Object.keys(byHalf);
  if (halves.length === 0) return [];
  await redis.del(
    key,
    ...halves.map((half) => agentLinkOpenQuestionKey(tenantId, rootRunId, half)),
  );
  return Object.values(byHalf);
}

/** The call that holds a conversation's open question, as a refusal names it. */
export interface AgentLinkOpenQuestion {
  stepExecutionId: string;
  toolCallId?: string;
}

function parseOpenQuestion(raw: string): AgentLinkOpenQuestion {
  try {
    const parsed = JSON.parse(raw) as Partial<AgentLinkOpenQuestion>;
    return {
      stepExecutionId: typeof parsed.stepExecutionId === 'string' ? parsed.stepExecutionId : '',
      ...(typeof parsed.toolCallId === 'string' ? { toolCallId: parsed.toolCallId } : {}),
    };
  } catch {
    return { stepExecutionId: '' };
  }
}

/**
 * Claim the conversation over `halfId` for one question. Null when this call
 * now holds it, else the call that does. The claim lives at most `ttlMs`, so a
 * claim nothing released cannot outlast its question's deadline for long.
 * `takeOver` replaces a claim the caller has found stale.
 */
export async function claimAgentLinkQuestion(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
  halfId: string,
  question: AgentLinkOpenQuestion,
  ttlMs: number,
  options: { takeOver?: boolean } = {},
): Promise<AgentLinkOpenQuestion | null> {
  const key = agentLinkOpenQuestionKey(tenantId, rootRunId, halfId);
  const value = JSON.stringify(question);
  if (options.takeOver === true) {
    await redis.set(key, value, 'PX', ttlMs);
    return null;
  }
  if ((await redis.set(key, value, 'PX', ttlMs, 'NX')) === 'OK') return null;
  const holder = await redis.get(key);
  // Released between the two reads: the claim is free again.
  if (holder === null) {
    return (await redis.set(key, value, 'PX', ttlMs, 'NX')) === 'OK'
      ? null
      : { stepExecutionId: '' };
  }
  return parseOpenQuestion(holder);
}

/** Release the conversation's open question once its answer has returned. */
export async function releaseAgentLinkQuestion(
  redis: Redis,
  tenantId: string,
  rootRunId: string,
  halfId: string,
): Promise<void> {
  await redis.del(agentLinkOpenQuestionKey(tenantId, rootRunId, halfId));
}

/**
 * The model turns one conversation has taken: its linked session's, and those
 * of every session it delegates to (Plan 351 D9, P5). A set of turn step
 * execution ids, so a redelivered result counts its turn once.
 */
export function agentLinkTurnsKey(tenantId: string, linkedSessionId: string): string {
  return `aflow:agent-link-turns:${tenantId}:${linkedSessionId}`;
}

/** Count one turn against the conversation of `linkedSessionId`, and return the turns it holds. */
export async function countAgentLinkTurn(
  redis: Redis,
  tenantId: string,
  linkedSessionId: string,
  turnStepExecutionId: string,
): Promise<number> {
  const key = agentLinkTurnsKey(tenantId, linkedSessionId);
  const results = await redis
    .multi()
    .sadd(key, turnStepExecutionId)
    .expire(key, AGENT_LINK_CALLS_TTL_SECONDS)
    .scard(key)
    .exec();
  const count = results?.[2]?.[1];
  if (typeof count !== 'number') {
    throw new Error(`The turn count of linked session ${linkedSessionId} could not be read.`);
  }
  return count;
}

/** The turns the conversation of `linkedSessionId` has taken so far. */
export async function readAgentLinkTurns(
  redis: Redis,
  tenantId: string,
  linkedSessionId: string,
): Promise<number> {
  return redis.scard(agentLinkTurnsKey(tenantId, linkedSessionId));
}
