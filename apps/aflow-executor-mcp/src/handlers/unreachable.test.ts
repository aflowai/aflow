/**
 * An MCP server a call cannot reach: the step error names the server and the
 * cause, the executor logs it, and the binding is marked until a call succeeds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutorContext, StepResult } from '@aflow/executor-runtime';
import { DnsBlockedError } from '@aflow/network-safety';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StreamKeys, toAgentToolError, type AflowError } from '@aflow/schemas';
import { classifyUnreachable, mcpUnreachableError } from './unreachable.js';

const SPACE = '3c940000-0000-4000-8000-0000000000e2';
const TENANT = 'a0000000-0000-0000-0000-000000000002';

vi.mock('@aflow/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/database')>();
  const rowsFor = (table: unknown): unknown[] => {
    if (table === actual.mcpServerDefinitions) {
      return [
        {
          definitionJson: {
            serverId: 'planner',
            name: 'Planner',
            serverUrl: 'https://10.1.2.3/mcp',
            transport: 'streamable_http',
            tags: [],
            toolFilter: { include: ['plan_list'] },
            source: 'custom',
          },
          privateNetworkJson: {
            hosts: ['10.1.2.3'],
            setBy: '00000000-0000-4000-8000-0000000000aa',
            setAt: '2026-10-30T12:00:00.000Z',
          },
        },
      ];
    }
    if (table === actual.mcpServerBindings) {
      return [
        {
          bindingId: 'planner-default',
          serverId: 'planner',
          name: 'Planner default',
          spaceId: SPACE,
          scopeJson: { tenantId: TENANT },
          authJson: { type: 'none' },
          pinnedOrigin: 'https://10.1.2.3',
          connectionPolicyJson: {},
          subscribeListChanged: 0,
          samplingPolicy: 'off',
          ownerScope: 'space',
          clientScope: 'platform',
          enabled: 1,
        },
      ];
    }
    return [];
  };
  const tx = {
    select: () => ({ from: (table: unknown) => ({ where: async () => rowsFor(table) }) }),
  };
  const open = { mode: 'open', allowlist: [] };
  return {
    ...actual,
    withTenantSchema: async (_db: unknown, _ctx: unknown, fn: (t: unknown) => unknown) => fn(tx),
    createTenantPolicyCache: () => ({ load: async () => open, peek: () => open }),
  };
});

const { McpHandler } = await import('./mcpHandler.js');

function refused(): Error {
  const cause = Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:443'), {
    code: 'ECONNREFUSED',
  });
  return new TypeError('fetch failed', { cause });
}

describe('classifyUnreachable', () => {
  it('reads the cause under fetch failed', () => {
    expect(classifyUnreachable(refused())).toEqual({
      cause: 'connection_refused',
      detail: 'fetch failed: connect ECONNREFUSED 10.1.2.3:443',
    });
  });

  it('reads a cause inside an AggregateError', () => {
    const inner = Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' });
    const err = new TypeError('fetch failed', { cause: new AggregateError([inner], 'all failed') });
    expect(classifyUnreachable(err)?.cause).toBe('network_unreachable');
  });

  it('reads DNS, connect timeout, closed and gateway failures', () => {
    expect(classifyUnreachable(new DnsBlockedError('no such host', 'planner.test'))?.cause).toBe(
      'dns',
    );
    const dns = Object.assign(new Error('getaddrinfo ENOTFOUND planner.test'), {
      code: 'ENOTFOUND',
    });
    expect(classifyUnreachable(new TypeError('fetch failed', { cause: dns }))?.cause).toBe('dns');
    const connectTimeout = Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    });
    expect(
      classifyUnreachable(new TypeError('fetch failed', { cause: connectTimeout }))?.cause,
    ).toBe('timeout');
    expect(
      classifyUnreachable(new McpError(ErrorCode.ConnectionClosed, 'Connection closed'))?.cause,
    ).toBe('connection_closed');
    expect(classifyUnreachable(new StreamableHTTPError(502, 'Bad Gateway'))?.cause).toBe(
      'server_unavailable',
    );
  });

  it('reads a server that is slow to answer as reached', () => {
    expect(
      classifyUnreachable(new McpError(ErrorCode.RequestTimeout, 'Request timed out')),
    ).toBeNull();
    const headers = Object.assign(new Error('Headers Timeout Error'), {
      code: 'UND_ERR_HEADERS_TIMEOUT',
    });
    expect(classifyUnreachable(new TypeError('fetch failed', { cause: headers }))).toBeNull();
  });

  it('leaves a failure the server answered as its own', () => {
    expect(classifyUnreachable(new StreamableHTTPError(401, 'Unauthorized'))).toBeNull();
    expect(classifyUnreachable(new McpError(ErrorCode.InvalidParams, 'bad'))).toBeNull();
    expect(classifyUnreachable(new Error('tool exploded'))).toBeNull();
  });
});

describe('mcpUnreachableError', () => {
  it('reaches the agent with the server name and the cause', () => {
    const error = mcpUnreachableError({
      serverName: 'Planner',
      serverId: 'planner',
      bindingId: 'planner-default',
      toolName: 'plan_list',
      phase: 'connect',
      cause: 'connection_refused',
      detail: 'fetch failed: connect ECONNREFUSED 10.1.2.3:443',
    });
    expect(error.retryable).toBe(false);
    const agent = toAgentToolError(error);
    expect(agent.message).toContain('MCP server "Planner" is unreachable: connection refused');
    expect(agent.message).toContain('ECONNREFUSED');
    expect(agent.message).toContain('The tool "plan_list" did not run.');
    expect(agent.details).toMatchObject({
      reason: 'mcp_server_unreachable',
      serverName: 'Planner',
      cause: 'connection_refused',
    });
  });

  it('hedges whether a call that failed in flight ran', () => {
    const error = mcpUnreachableError({
      serverName: 'Planner',
      serverId: 'planner',
      phase: 'call',
      cause: 'connection_closed',
      detail: 'Connection closed',
    });
    expect(error.message).toContain('may have run');
  });
});

function fakeRedis() {
  const hashes = new Map<string, Map<string, string>>();
  const counters = new Map<string, number>();
  return {
    hashes,
    counters,
    hset: async (key: string, field: string, value: string) => {
      const hash = hashes.get(key) ?? new Map<string, string>();
      const added = hash.has(field) ? 0 : 1;
      hash.set(field, value);
      hashes.set(key, hash);
      return added;
    },
    hdel: async (key: string, field: string) => (hashes.get(key)?.delete(field) ? 1 : 0),
    hgetall: async (key: string) => Object.fromEntries(hashes.get(key) ?? []),
    incr: async (key: string) => {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return next;
    },
    publish: async () => 0,
  };
}

describe('a managed call to an unreachable server', () => {
  const marksKey = StreamKeys.mcpUnreachableKey(TENANT, SPACE);
  const genKey = StreamKeys.spaceContextGenKey(TENANT, SPACE);
  let redis: ReturnType<typeof fakeRedis>;
  let handler: InstanceType<typeof McpHandler>;
  let warn: ReturnType<typeof vi.fn>;
  let acquire: ReturnType<typeof vi.fn>;

  function context(): ExecutorContext {
    return {
      operationId: 'mcp.tool.call',
      stepExecutionId: 'se-1',
      job: {
        tenantId: TENANT,
        spaceId: SPACE,
        sessionId: 'session-1',
        inputRef: 'inline:input',
      },
      readPayload: async () => ({ serverId: 'planner', toolName: 'plan_list', arguments: {} }),
      writePayload: async () => 'inline:written',
      log: { info: () => {}, warn, error: () => {}, debug: () => {} },
    } as unknown as ExecutorContext;
  }

  function failure(result: StepResult): AflowError {
    expect(result.status).toBe('FAILED');
    return (result as { error: AflowError }).error;
  }

  beforeEach(() => {
    // The private network policy lets 10.1.2.3 through in every edition once
    // the deployment lists it, so the stubbed connect is the one that fails.
    process.env['MCP_PRIVATE_NETWORK_HOSTS'] = '10.1.2.3';
    redis = fakeRedis();
    warn = vi.fn();
    handler = new McpHandler({ db: {} as never, redis: redis as never });
    acquire = vi.fn(async () => {
      throw refused();
    });
    (handler as unknown as { acquire: typeof acquire }).acquire = acquire;
  });

  afterEach(() => {
    delete process.env['MCP_PRIVATE_NETWORK_HOSTS'];
  });

  it('names the server and cause, logs it, and marks the binding', async () => {
    const error = failure(await handler.execute(context()));
    expect(error.classification).toBe('provider');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('MCP server "Planner" is unreachable: connection refused');

    expect(warn).toHaveBeenCalledWith(
      'MCP server unreachable',
      expect.objectContaining({
        serverName: 'Planner',
        cause: 'connection_refused',
        spaceId: SPACE,
        sessionId: 'session-1',
      }),
    );

    const mark = JSON.parse(redis.hashes.get(marksKey)?.get('planner-default') ?? 'null') as {
      cause: string;
    } | null;
    expect(mark?.cause).toBe('connection_refused');
    expect(redis.counters.get(genKey)).toBe(1);

    await handler.execute(context());
    expect(redis.counters.get(genKey), 'a repeated mark moves no generation').toBe(1);
  });

  it('clears the mark on the next call that succeeds', async () => {
    await handler.execute(context());
    acquire.mockImplementation(async () => ({
      client: { callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }) },
      transport: {},
      lastUsedMs: Date.now(),
    }));
    const result = await handler.execute(context());
    expect(result.status).toBe('SUCCEEDED');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(redis.hashes.get(marksKey)?.has('planner-default')).toBe(false);
    expect(redis.counters.get(genKey)).toBe(2);
  });

  it('leaves reachability untouched when callTool outlives its timeout', async () => {
    acquire.mockImplementation(async () => ({
      client: {
        callTool: async () => {
          throw new McpError(ErrorCode.RequestTimeout, 'Request timed out');
        },
      },
      transport: {},
      lastUsedMs: Date.now(),
    }));
    const error = failure(await handler.execute(context()));
    expect(error.message).not.toContain('unreachable');
    expect(redis.hashes.get(marksKey)).toBeUndefined();
    expect(redis.counters.get(genKey)).toBeUndefined();

    const earlier = JSON.stringify({
      cause: 'connection_refused',
      detail: 'fetch failed: connect ECONNREFUSED 10.1.2.3:443',
      at: '2026-12-16T09:00:00.000Z',
    });
    redis.hashes.set(marksKey, new Map([['planner-default', earlier]]));
    failure(await handler.execute(context()));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(redis.hashes.get(marksKey)?.get('planner-default'), 'an earlier mark stays').toBe(
      earlier,
    );
    expect(redis.counters.get(genKey)).toBeUndefined();
  });

  it('keeps the egress refusal and its remedy for a host that does not resolve', async () => {
    acquire.mockImplementation(async () => {
      throw new DnsBlockedError('DNS lookup failed for planner.test', 'planner.test');
    });
    const error = failure(await handler.execute(context()));
    expect(error.classification).toBe('validation');
    expect(error.message).toContain('The VPN or its DNS may not reach the service from here.');
    expect(error.details).toMatchObject({ kind: 'unresolvable', target: 'planner.test' });

    const mark = JSON.parse(redis.hashes.get(marksKey)?.get('planner-default') ?? 'null') as {
      cause: string;
    } | null;
    expect(mark?.cause).toBe('dns');
    expect(warn).toHaveBeenCalledWith(
      'MCP server unreachable',
      expect.objectContaining({ cause: 'dns', phase: 'connect' }),
    );
  });

  it('leaves a failure the server answered unmarked', async () => {
    acquire.mockImplementation(async () => {
      throw new StreamableHTTPError(400, 'Bad Request');
    });
    const error = failure(await handler.execute(context()));
    expect(error.classification).toBe('internal');
    expect(redis.hashes.get(marksKey)).toBeUndefined();
  });
});
