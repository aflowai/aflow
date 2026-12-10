/**
 * Plan 348 slice 3: two chats in one host app, under one binding and its one
 * credential, are two scopes at the host's MCP server. Each tool call carries
 * its session's chat in `_meta`, read from the job the orchestrator stamped,
 * never from the arguments the agent wrote. The pooled connection stays one
 * per binding, so the chat travels per call and no chat opens a session.
 *
 * The server here scopes a budget per chat as the planner would. A call from
 * chat A spends and reads chat A's budget only, whatever chat B has spent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { ExecutorContext, StepResult } from '@aflow/executor-runtime';
import { CHAT_ID_META_KEY } from '@aflow/schemas';

const SPACE = '3c940000-0000-4000-8000-0000000000e2';
const TENANT = 'a0000000-0000-0000-0000-000000000002';
const TOKEN = 'planner-token';
const PORT = 4101;
const LISTED_URL = `http://127.0.0.1:${String(PORT)}/mcp`;

vi.mock('@aflow/schemas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/schemas')>();
  return {
    ...actual,
    processEditionDescriptor: () => ({
      ...actual.processEditionDescriptor(),
      edition: 'community-local',
    }),
  };
});

vi.mock('@aflow/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/database')>();
  const rowsFor = (table: unknown): unknown[] => {
    if (table === actual.mcpServerDefinitions) {
      return [
        {
          definitionJson: {
            serverId: 'planner',
            name: 'Planner',
            serverUrl: LISTED_URL,
            transport: 'streamable_http',
            tags: [],
            toolFilter: { include: ['spend_one', 'read_spent'] },
            source: 'custom',
          },
          privateNetworkJson: null,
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
          authJson: { type: 'bearer', credentialKey: TOKEN },
          pinnedOrigin: new URL(LISTED_URL).origin,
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

/** What the host's server has spent per chat. A call with no chat has no scope to spend from. */
let spentByChat: Map<string, number>;
let initializes: number;

function chatOf(meta: Record<string, unknown> | undefined): string | null {
  const chat = meta?.[CHAT_ID_META_KEY];
  return typeof chat === 'string' ? chat : null;
}

async function plannerServer(request: Request): Promise<Response> {
  if (request.headers.get('authorization') !== `Bearer ${TOKEN}`) {
    return new Response(null, { status: 401 });
  }
  if (request.method === 'POST') {
    const body: unknown = await request.clone().json();
    if ((body as { method?: unknown }).method === 'initialize') initializes += 1;
  }
  const mcp = new McpServer({ name: 'planner', version: '1.0.0' });
  mcp.registerTool(
    'spend_one',
    { description: "Spend one unit of this chat's budget" },
    (extra) => {
      const chat = chatOf(extra._meta);
      if (chat === null) return { content: [{ type: 'text', text: 'no chat' }], isError: true };
      spentByChat.set(chat, (spentByChat.get(chat) ?? 0) + 1);
      return { content: [{ type: 'text', text: `spent ${String(spentByChat.get(chat))}` }] };
    },
  );
  mcp.registerTool('read_spent', { description: "Read this chat's spend" }, (extra) => {
    const chat = chatOf(extra._meta);
    if (chat === null) return { content: [{ type: 'text', text: 'no chat' }], isError: true };
    return { content: [{ type: 'text', text: `spent ${String(spentByChat.get(chat) ?? 0)}` }] };
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await mcp.connect(transport);
  return transport.handleRequest(request);
}

let handler: InstanceType<typeof McpHandler>;

/** What the last call wrote as its output, as the model would read it. */
let written: unknown;

function call(toolName: string, chatId: string | undefined, agentArguments = {}) {
  written = undefined;
  return handler.execute({
    operationId: 'mcp.tool.call',
    stepExecutionId: `se-${toolName}-${chatId ?? 'none'}`,
    job: {
      tenantId: TENANT,
      spaceId: SPACE,
      inputRef: 'inline:input',
      ...(chatId === undefined ? {} : { chatId }),
    },
    readPayload: async () => ({
      serverId: 'planner',
      bindingId: 'planner-default',
      toolName,
      arguments: agentArguments,
    }),
    writePayload: async (_kind: string, data: unknown) => {
      written = data;
      return 'inline:written';
    },
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  } as unknown as ExecutorContext);
}

function text(result: StepResult): string {
  expect(result.status).toBe('SUCCEEDED');
  return JSON.stringify(written);
}

beforeEach(() => {
  spentByChat = new Map();
  initializes = 0;
  vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
    plannerServer(new Request(input, init)),
  );
  process.env['MCP_LOOPBACK_SERVER_URLS'] = LISTED_URL;
  handler = new McpHandler({ db: {} });
  // The binding's credential as decrypted, so a case needs no encryption key.
  (handler as unknown as { buildAuthHeaders: unknown }).buildAuthHeaders = () =>
    Promise.resolve({ ok: true, headers: { Authorization: `Bearer ${TOKEN}` }, refreshed: false });
});

afterEach(async () => {
  await handler.shutdown();
  vi.unstubAllGlobals();
  delete process.env['MCP_LOOPBACK_SERVER_URLS'];
});

describe('two chats under one binding', () => {
  it("each spend and read only their own chat's scope", async () => {
    text(await call('spend_one', 'chat-a'));
    text(await call('spend_one', 'chat-a'));
    text(await call('spend_one', 'chat-b'));

    expect(text(await call('read_spent', 'chat-a'))).toContain('spent 2');
    expect(text(await call('read_spent', 'chat-b'))).toContain('spent 1');
    expect([...spentByChat.entries()]).toEqual([
      ['chat-a', 2],
      ['chat-b', 1],
    ]);
  });

  it('share one pooled MCP session, which no chat opens for itself', async () => {
    await call('spend_one', 'chat-a');
    await call('spend_one', 'chat-b');
    await call('read_spent', 'chat-a');

    expect(initializes).toBe(1);
  });

  it("cannot reach another chat's scope through the arguments the agent writes", async () => {
    text(await call('spend_one', 'chat-b'));

    const result = await call('read_spent', 'chat-a', {
      _meta: { [CHAT_ID_META_KEY]: 'chat-b' },
      chatId: 'chat-b',
    });

    expect(text(result)).toContain('spent 0');
  });

  it('leave a session that names no chat with no scope at the server', async () => {
    const result = await call('read_spent', undefined);

    expect(result.status).toBe('FAILED');
    expect(JSON.stringify(result)).toContain('no chat');
  });
});
