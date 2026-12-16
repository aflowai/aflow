/**
 * An MCP server a call cannot reach: which failures count, what the step error
 * tells the agent, and what the executor records for the integrations list.
 */
import {
  failureWithError,
  providerError,
  type ExecutorContext,
  type StepResult,
} from '@aflow/executor-runtime';
import {
  MCP_UNREACHABLE_CAUSE_LABELS,
  MCP_UNREACHABLE_DETAIL_MAX_CHARS,
  type AflowError,
  type McpServerBinding,
  type McpServerDefinition,
  type McpUnreachable,
  type McpUnreachableCause,
} from '@aflow/schemas';
import { clearMcpBindingUnreachable, markMcpBindingUnreachable } from '@aflow/redis';
import { DnsBlockedError } from '@aflow/network-safety';
import type { Redis } from 'ioredis';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/**
 * Node's and undici's codes for a server that cannot be reached. A timeout
 * counts only while connecting. A server that accepted the connection and is
 * slow to answer is up, so undici's header and body timeouts are left out.
 */
const SYSTEM_CODE_CAUSES: Readonly<Record<string, McpUnreachableCause>> = {
  ECONNREFUSED: 'connection_refused',
  ENOTFOUND: 'dns',
  EAI_AGAIN: 'dns',
  EAI_NONAME: 'dns',
  ETIMEDOUT: 'timeout',
  UND_ERR_CONNECT_TIMEOUT: 'timeout',
  ECONNRESET: 'connection_closed',
  EPIPE: 'connection_closed',
  UND_ERR_SOCKET: 'connection_closed',
  UND_ERR_CLOSED: 'connection_closed',
  EHOSTUNREACH: 'network_unreachable',
  ENETUNREACH: 'network_unreachable',
  EHOSTDOWN: 'network_unreachable',
  ENETDOWN: 'network_unreachable',
};

/**
 * The SDK's code for a connection that closed under a request. Its
 * `RequestTimeout` is absent on purpose: it fires when a call outlives its
 * per-request timeout on a server that completed the handshake, so the server
 * is slow, not unreachable, and the call fails without marking the binding.
 */
const MCP_ERROR_CODE_CAUSES: ReadonlyMap<number, McpUnreachableCause> = new Map<
  number,
  McpUnreachableCause
>([[ErrorCode.ConnectionClosed, 'connection_closed']]);

/** A gateway answering for a server process that is not there. */
const UNAVAILABLE_HTTP_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/** `fetch failed` hides its reason in `cause`, sometimes one level further, sometimes in an AggregateError. */
const MAX_CAUSE_DEPTH = 5;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function causeOfNode(err: unknown): McpUnreachableCause | null {
  if (err instanceof DnsBlockedError) return 'dns';
  if (err instanceof McpError) {
    return MCP_ERROR_CODE_CAUSES.get(err.code) ?? null;
  }
  if (err instanceof StreamableHTTPError) {
    return typeof err.code === 'number' && UNAVAILABLE_HTTP_STATUSES.has(err.code)
      ? 'server_unavailable'
      : null;
  }
  if (!err || typeof err !== 'object') return null;
  const { code } = err as { code?: unknown };
  if (typeof code === 'string' && code in SYSTEM_CODE_CAUSES) return SYSTEM_CODE_CAUSES[code]!;
  return null;
}

/**
 * The unreachable cause behind a connect or call failure, with the transport's
 * words for it, or null when the server was reached and the failure is its own.
 */
export function classifyUnreachable(
  err: unknown,
): { cause: McpUnreachableCause; detail: string } | null {
  const seen = new Set<unknown>();
  const visit = (node: unknown, depth: number): McpUnreachableCause | null => {
    if (depth > MAX_CAUSE_DEPTH || node === null || node === undefined || seen.has(node)) {
      return null;
    }
    seen.add(node);
    const own = causeOfNode(node);
    if (own) return own;
    if (typeof node !== 'object') return null;
    const { cause, errors } = node as { cause?: unknown; errors?: unknown };
    const fromCause = visit(cause, depth + 1);
    if (fromCause) return fromCause;
    if (Array.isArray(errors)) {
      for (const inner of errors) {
        const fromInner = visit(inner, depth + 1);
        if (fromInner) return fromInner;
      }
    }
    return null;
  };
  const cause = visit(err, 0);
  if (!cause) return null;
  return { cause, detail: describeChain(err) };
}

/** The top message and each distinct `cause` message under it, as one line. */
function describeChain(err: unknown): string {
  const parts: string[] = [];
  let node: unknown = err;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && node !== null && node !== undefined; depth++) {
    const text = messageOf(node).trim();
    if (text && !parts.includes(text)) parts.push(text);
    node = typeof node === 'object' ? (node as { cause?: unknown }).cause : undefined;
  }
  return parts.join(': ').slice(0, MCP_UNREACHABLE_DETAIL_MAX_CHARS);
}

export function unreachableRecord(classified: {
  cause: McpUnreachableCause;
  detail: string;
}): McpUnreachable {
  return { cause: classified.cause, detail: classified.detail, at: new Date().toISOString() };
}

/**
 * The step error for an unreachable server. It names the server and the cause,
 * because `toAgentToolError` hides an `internal` error's message from the agent.
 * It is `provider`, not `transient`, for the same reason. It is never retryable,
 * so the orchestrator does not send the call again to a server that is down.
 */
export function mcpUnreachableError(input: {
  serverName: string;
  serverId: string;
  bindingId?: string;
  toolName?: string;
  /** `connect`: the call never reached the server. `call`: it failed in flight. */
  phase: 'connect' | 'call';
  cause: McpUnreachableCause;
  detail: string;
}): AflowError {
  const label = MCP_UNREACHABLE_CAUSE_LABELS[input.cause];
  const tool = input.toolName ? `The tool "${input.toolName}"` : 'The call';
  const ran =
    input.phase === 'connect'
      ? `${tool} did not run.`
      : `${tool} may have run before the connection failed.`;
  const message =
    `MCP server "${input.serverName}" is unreachable: ${label} (${input.detail}). ${ran} ` +
    'The integrations list shows it as unreachable until a call to it succeeds. ' +
    'A call sent before the server is back fails the same way.';
  return providerError(message.slice(0, 1000), {
    retryable: false,
    details: {
      reason: 'mcp_server_unreachable',
      serverName: input.serverName,
      serverId: input.serverId,
      ...(input.bindingId ? { bindingId: input.bindingId } : {}),
      ...(input.toolName ? { toolName: input.toolName } : {}),
      cause: input.cause,
      detail: input.detail,
      phase: input.phase,
    },
  });
}

/** The managed binding a call targets, as the unreachable lane names it. */
export interface UnreachableTarget {
  definition: McpServerDefinition;
  binding: McpServerBinding;
  spaceId: string;
  toolName?: string;
}

interface Classified {
  cause: McpUnreachableCause;
  detail: string;
}

/** Log and record an unreachable server, then fail the step naming it. */
export async function failUnreachable(
  ctx: ExecutorContext,
  redis: Redis | undefined,
  target: UnreachableTarget,
  phase: 'connect' | 'call',
  unreachable: Classified,
): Promise<StepResult> {
  await recordUnreachable(ctx, redis, target, phase, unreachable);
  return failureWithError(
    ctx,
    mcpUnreachableError({
      serverName: target.definition.name,
      serverId: target.definition.serverId,
      bindingId: target.binding.bindingId,
      ...(target.toolName ? { toolName: target.toolName } : {}),
      phase,
      ...unreachable,
    }),
  );
}

/**
 * Log the failure on the executor's step logger, the lane every tool-call error
 * takes, and mark the binding for the integrations list. A failed mark is
 * logged and leaves the step's error as it is.
 */
export async function recordUnreachable(
  ctx: ExecutorContext,
  redis: Redis | undefined,
  target: UnreachableTarget,
  phase: 'connect' | 'call',
  unreachable: Classified,
): Promise<void> {
  ctx.log.warn('MCP server unreachable', {
    tenantId: ctx.job.tenantId,
    spaceId: target.spaceId,
    ...(ctx.job.sessionId ? { sessionId: ctx.job.sessionId } : {}),
    ...(ctx.job.chatId ? { chatId: ctx.job.chatId } : {}),
    operationId: String(ctx.operationId),
    serverId: target.definition.serverId,
    serverName: target.definition.name,
    bindingId: target.binding.bindingId,
    ...(target.toolName ? { toolName: target.toolName } : {}),
    phase,
    cause: unreachable.cause,
    detail: unreachable.detail,
  });
  if (!redis) return;
  try {
    await markMcpBindingUnreachable(
      redis,
      ctx.job.tenantId,
      target.spaceId,
      target.binding.bindingId,
      unreachableRecord(unreachable),
    );
  } catch (err) {
    ctx.log.warn('Failed to mark MCP binding unreachable', {
      bindingId: target.binding.bindingId,
      error: messageOf(err),
    });
  }
}

/**
 * Clear a binding's mark after a call reached its server. It does not hold the
 * step's result, because the mark is display state for the next read.
 */
export function noteReachable(
  ctx: ExecutorContext,
  redis: Redis | undefined,
  target: UnreachableTarget,
): void {
  if (!redis) return;
  clearMcpBindingUnreachable(redis, ctx.job.tenantId, target.spaceId, target.binding.bindingId)
    .then((cleared) => {
      if (!cleared) return;
      ctx.log.info('MCP server reachable again', {
        spaceId: target.spaceId,
        serverId: target.definition.serverId,
        serverName: target.definition.name,
        bindingId: target.binding.bindingId,
      });
    })
    .catch((err: unknown) => {
      ctx.log.warn('Failed to clear MCP binding unreachable mark', {
        bindingId: target.binding.bindingId,
        error: messageOf(err),
      });
    });
}
