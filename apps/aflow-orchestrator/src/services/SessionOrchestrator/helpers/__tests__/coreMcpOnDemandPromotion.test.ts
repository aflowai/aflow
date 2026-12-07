/**
 * An agent holding one core MCP server promotes a tool from another of the
 * space's MCP bindings and calls it (Plan 324 D8).
 *
 * The fixture is the apt115 split: six bindings at one URL, each narrowed by
 * its own `toolFilter.include`. The agent lists only `qualia3d`, the everyday
 * set. These tests run the real assembler, the real search and promote
 * handlers and the real call-target resolution against one session. Only the
 * integration rows, Redis and the database stand in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentDefinition,
  AgentToolSpec,
  IdempotencyKey,
  McpCachedTool,
  SessionId,
  StepDefinition,
  StepExecutionId,
  TenantId,
  TraceId,
} from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import type { IntegrationRow, IntegrationScopeFilter } from '../integrationReader.js';

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

const store = vi.hoisted(() => ({
  runtimeState: undefined as unknown,
  results: [] as Array<Record<string, unknown>>,
  rows: [] as unknown[],
}));

vi.mock('@aflow/redis', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getRedisConnection: () => ({ hget: () => Promise.resolve(null) }),
  getSessionState: async () =>
    store.runtimeState === undefined ? null : { runtimeState: structuredClone(store.runtimeState) },
  updateSessionState: async (
    _redis: unknown,
    _tenantId: unknown,
    _runId: unknown,
    patch: { runtimeState?: unknown },
  ) => {
    if (patch.runtimeState !== undefined) store.runtimeState = structuredClone(patch.runtimeState);
  },
  getRunAccessGrant: async () => null,
  addStepResult: async (_redis: unknown, result: Record<string, unknown>) => {
    store.results.push(result);
  },
}));

vi.mock('@aflow/database', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const rows = (): unknown =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'then') return (resolve: (v: unknown) => void) => resolve([]);
          return () => rows();
        },
      },
    );
  return {
    ...actual,
    getDatabase: () => ({}),
    withTenantSchema: async (_db: unknown, _ctx: unknown, cb: (tx: unknown) => Promise<unknown>) =>
      cb(rows()),
    listCustomAgentsInSpace: async () => [],
  };
});

vi.mock('../integrationReader.js', async (orig) => {
  const actual = (await orig()) as typeof import('../integrationReader.js');
  return {
    ...actual,
    readIntegrations: async (
      _tenantId: unknown,
      _spaceId: unknown,
      filter?: IntegrationScopeFilter,
    ) => actual.buildResult(store.rows as IntegrationRow[], filter),
  };
});

vi.mock('../appletTurnContext.js', () => ({
  resolveAppletTurnContext: async () => ({ toolSpecs: undefined }),
}));

vi.mock('../pinnedConnectionTools.js', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolvePinnedConnectionToolSpecs: async () => [],
}));

const { buildAgentTurnInput, TOOL_SURFACE_VAR } = await import('../agentTurn.js');
const { persistAgentTurnToolSurface } = await import('../persistToolSurface.js');
const { resolveMcpCallTarget } = await import('../mcpCallTarget.js');
const { handleCatalogToolPromoteInline } =
  await import('../../handlers/inlineOps/catalogToolPromote.js');
const { handleCatalogSearchInline } = await import('../../handlers/inlineOps/catalogSearch.js');
const {
  MAX_CORE_MCP_SCHEMA_TOKENS,
  MAX_PINNED_TOOLS,
  buildCoreToolSpec,
  estimateToolSchemaTokens,
  getAllOperations,
  mapMcpToolToToolSpec,
} = await import('@aflow/schemas');
const { createMemoryPayloadStore } = await import('@aflow/payload-store');

const TENANT = 'a0000000-0000-0000-0000-000000000001' as TenantId;
const RUN = '00000000-0000-4000-8000-00000000c0de' as SessionId;
const SPACE = '00000000-0000-0000-0000-000000000115';
const URL = 'http://127.0.0.1:4100';
const redis = {} as never;
const payloadStore = createMemoryPayloadStore();

const names = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${prefix}${String(i)}`);

/** The apt115 split: 26 everyday tools and five situational groups. */
const GROUPS: Record<string, string[]> = {
  qualia3d: names('everyday', 26),
  'qualia3d-variants': names('variant', 13),
  'qualia3d-structure': names('structure', 7),
  'qualia3d-definitions': names('definition', 5),
  'qualia3d-interaction': ['actDoor', ...names('interact', 6)],
  'qualia3d-review': names('review', 5),
};

function cachedTool(name: string, descriptionWords = 8): McpCachedTool {
  const about =
    name === 'actDoor'
      ? 'Open or close a door in the scene.'
      : `${name} ${'scene '.repeat(descriptionWords)}`;
  return {
    name,
    description: about,
    inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  };
}

/** Every binding sits at one URL, so each caches the server's whole list. */
function rows(descriptionWords = 8): IntegrationRow[] {
  const all = Object.values(GROUPS)
    .flat()
    .map((n) => cachedTool(n, descriptionWords));
  return Object.entries(GROUPS).map(([serverId, include]) => ({
    sourceKind: 'mcp',
    serverId,
    name: serverId,
    description: `${serverId} tools`,
    definitionEnabled: true,
    toolFilter: { include },
    binding: {
      bindingId: serverId,
      enabled: true,
      pinnedOrigin: URL,
      cachedTools: all,
      cachedToolsAt: new Date(),
      credentialStatus: 'ready',
      missingCredentialKeys: [],
    },
    bindingsForDefinition: 1,
  }));
}

const agent = {
  schemaVersion: 1,
  flowId: 'qualia3d-planner',
  version: '1',
  metadata: { name: 'qualia3d-planner', description: 'fixture' },
  systemRole: null,
  stateVariables: [],
  steps: [
    {
      stepId: 'agent',
      operation: 'ai.agent.turn',
      stepType: 'ai',
      config: {
        agentRole: 'assistant',
        prompt: 'open the front door',
        catalog: { coreMcpServers: ['qualia3d'] },
      },
      onSuccess: { next: [] },
      onFailure: { next: [] },
      tags: [],
    },
  ],
  startStepId: 'agent',
  allowedOperations: [],
  supportedModes: ['api'],
  status: 'published',
} as unknown as AgentDefinition;
const turnStep = agent.steps[0] as StepDefinition;

interface Turn {
  toolIds: string[];
  tools: AgentToolSpec[];
  blocks: Array<{ key: string; content: unknown }>;
  discoverable: Record<string, unknown> | undefined;
  scope: Record<string, unknown> | undefined;
}

const HELD_ONLY = { coreMcpServers: ['qualia3d'] };

/** Give the fixture agent this catalog for the test. */
function setCatalog(catalog: Record<string, unknown>): void {
  (turnStep.config as Record<string, unknown>)['catalog'] = catalog;
}

function heldSpecs(descriptionWords = 8): AgentToolSpec[] {
  return GROUPS['qualia3d']!.map((n) =>
    mapMcpToolToToolSpec('qualia3d', 'qualia3d', cachedTool(n, descriptionWords)),
  );
}

async function assemble(runtimeState: RuntimeState): Promise<Turn> {
  const encoded = await buildAgentTurnInput(
    agent,
    turnStep,
    {},
    runtimeState,
    TENANT,
    RUN,
    undefined,
    payloadStore,
    { space: { id: SPACE, name: 'apt115' } } as never,
  );
  const decoded = (
    encoded.startsWith('inline:')
      ? JSON.parse(Buffer.from(encoded.slice('inline:'.length), 'base64').toString('utf8'))
      : await payloadStore.retrieve(encoded)
  ) as Record<string, unknown>;
  const tools = decoded['availableTools'] as AgentToolSpec[];
  const surface = decoded['toolSurfaceContext'] as
    { discoverable?: Record<string, unknown>; scope?: Record<string, unknown> } | undefined;
  return {
    toolIds: tools.map((t) => t.toolId),
    tools,
    blocks:
      (decoded['contextBlocks'] as Array<{ key: string; content: unknown }> | undefined) ?? [],
    discoverable: surface?.discoverable,
    scope: surface?.scope,
  };
}

async function openConversation(descriptionWords = 8): Promise<Turn> {
  const runtimeState: RuntimeState = {
    schemaVersion: 1,
    variables: {
      'ai.agent._coreMcpToolSpecs': {
        ref: { kind: 'inline', value: heldSpecs(descriptionWords) },
        cachedAtMs: Date.now(),
      },
    },
    version: 0,
    updatedAtMs: 0,
  };
  const turn = await assemble(runtimeState);
  await persistAgentTurnToolSurface(redis, TENANT, RUN, turnStep.stepId, runtimeState);
  store.runtimeState = runtimeState;
  return turn;
}

async function nextTurn(): Promise<Turn> {
  const runtimeState = structuredClone(store.runtimeState) as RuntimeState;
  const turn = await assemble(runtimeState);
  store.runtimeState = runtimeState;
  await persistAgentTurnToolSurface(redis, TENANT, RUN, turnStep.stepId, runtimeState);
  const stored = store.runtimeState as RuntimeState;
  const turnKey = `ai.agent.turnNumber.${turnStep.stepId}`;
  const n = (stored.variables[turnKey] as { ref?: { value?: number } } | undefined)?.ref?.value;
  stored.variables[turnKey] = { ref: { kind: 'inline', value: (n ?? 0) + 1 } };
  return turn;
}

const context = {
  tenantId: TENANT,
  runId: RUN,
  agentDefinition: agent,
  traceId: 'trace' as TraceId,
  spaceId: SPACE,
};

async function runInline(
  operation: 'catalog.tool.search' | 'catalog.tool.promote',
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  store.results = [];
  const inputRef = `inline:${Buffer.from(JSON.stringify(input)).toString('base64')}`;
  const handler =
    operation === 'catalog.tool.search'
      ? handleCatalogSearchInline
      : handleCatalogToolPromoteInline;
  await handler(
    redis,
    payloadStore,
    context,
    { stepId: operation, stepType: 'catalog', operation, config: {}, tags: [] } as never,
    `${operation}-exec` as StepExecutionId,
    `${operation}-idem` as IdempotencyKey,
    inputRef,
    1,
    0,
  );
  const result = store.results[0];
  expect(result?.['status']).toBe('SUCCEEDED');
  return (await payloadStore.retrieve(result?.['outputRef'] as string)) as Record<string, unknown>;
}

function storedSurface(): string[] {
  const vars = (store.runtimeState as RuntimeState).variables;
  const entry = vars[`${TOOL_SURFACE_VAR}.${turnStep.stepId}`] as { ref: { value: string[] } };
  return entry.ref.value;
}

const ACT_DOOR = 'mcp:qualia3d-interaction/actDoor';

beforeEach(() => {
  setCatalog(HELD_ONLY);
  store.runtimeState = undefined;
  store.results = [];
  store.rows = rows();
});

describe('an agent holding only qualia3d', () => {
  it('holds the everyday set and is offered the way to the rest', async () => {
    const turn = await openConversation();
    const mcp = turn.toolIds.filter((id) => id.startsWith('mcp:'));
    expect(mcp).toHaveLength(26);
    expect(mcp.every((id) => id.startsWith('mcp:qualia3d/'))).toBe(true);
    expect(turn.toolIds).toEqual(
      expect.arrayContaining(['catalog.tool.search', 'catalog.tool.promote']),
    );

    const awareness = turn.blocks.find((b) => b.key === 'DiscoverableTools');
    expect(String(awareness?.content)).toContain('## On-demand MCP tools');
    expect(String(awareness?.content)).toContain('qualia3d-interaction');
    expect(String(awareness?.content)).toContain('actDoor');
    expect(String(awareness?.content)).not.toContain('everyday0');
    // Five bindings are promotable, and no platform operation is.
    expect(turn.discoverable).toMatchObject({ mcpServerCount: 5, operationCount: 0 });
  });

  it('finds actDoor by search, promotes it and calls it on the next turn', async () => {
    await openConversation();

    const found = await runInline('catalog.tool.search', { query: 'door', sources: ['mcp'] });
    const discovered = found['discovered'] as Array<Record<string, unknown>>;
    expect(discovered.map((d) => d['toolId'])).toContain(ACT_DOOR);
    expect(found['suggestedPromoteCall']).toMatchObject({
      input: { toolIds: expect.arrayContaining([ACT_DOOR]) },
    });

    const promoted = await runInline('catalog.tool.promote', { toolIds: [ACT_DOOR] });
    expect(promoted['promoted']).toEqual([ACT_DOOR]);
    expect(promoted['rejected']).toEqual([]);

    const turn = await nextTurn();
    expect(turn.toolIds).toContain(ACT_DOOR);
    // The lowering gate admits a call only to a tool on the stored surface.
    expect(storedSurface()).toContain(ACT_DOOR);
    expect(resolveMcpCallTarget(ACT_DOOR, (store.runtimeState as RuntimeState).variables)).toEqual({
      serverId: 'qualia3d-interaction',
      bindingId: 'qualia3d-interaction',
      toolName: 'actDoor',
      opTaskOnly: false,
    });
  });

  it('leaves its held tools out of search', async () => {
    await openConversation();
    const found = await runInline('catalog.tool.search', { query: 'everyday0', sources: ['mcp'] });
    const ids = (found['discovered'] as Array<Record<string, unknown>>).map((d) => d['toolId']);
    expect(ids.some((id) => String(id).startsWith('mcp:qualia3d/'))).toBe(false);
  });

  it('refuses a tool of a disabled binding and names the cause', async () => {
    store.rows = rows().map((r) =>
      r.sourceKind === 'mcp' && r.serverId === 'qualia3d-interaction' && r.binding
        ? { ...r, binding: { ...r.binding, enabled: false } }
        : r,
    );
    const turn = await openConversation();
    expect(String(turn.blocks.find((b) => b.key === 'DiscoverableTools')?.content)).not.toContain(
      'actDoor',
    );
    const promoted = await runInline('catalog.tool.promote', { toolIds: [ACT_DOOR] });
    expect(promoted['promoted']).toEqual([]);
    expect(promoted['rejected']).toEqual([
      { toolId: ACT_DOOR, reason: expect.stringMatching(/^binding_disabled:/) },
    ]);
  });

  it('measures only the held set against the core MCP budget', async () => {
    // A held set just under the budget, which the promoted tools then pass.
    let words = 8;
    while (
      heldSpecs(words + 8).reduce((n, s) => n + estimateToolSchemaTokens(s), 0) <
      MAX_CORE_MCP_SCHEMA_TOKENS
    )
      words += 8;
    store.rows = rows(words);
    await openConversation(words);
    const held = heldSpecs(words).reduce((n, s) => n + estimateToolSchemaTokens(s), 0);
    expect(held).toBeLessThanOrEqual(MAX_CORE_MCP_SCHEMA_TOKENS);

    const interaction = GROUPS['qualia3d-interaction']!.map((n) => `mcp:qualia3d-interaction/${n}`);
    const promoted = await runInline('catalog.tool.promote', { toolIds: interaction });
    expect(promoted['promoted']).toEqual(interaction);

    const turn = await nextTurn();
    const surfaceTokens = turn.tools
      .filter((t) => t.toolId.startsWith('mcp:'))
      .reduce((n, t) => n + estimateToolSchemaTokens(t), 0);
    expect(surfaceTokens).toBeGreaterThan(MAX_CORE_MCP_SCHEMA_TOKENS);
    expect(turn.toolIds).toEqual(expect.arrayContaining(interaction));
  });
});

describe('an agent whose space has no other MCP binding', () => {
  it('is offered neither search nor promote', async () => {
    store.rows = rows().filter((r) => r.sourceKind === 'mcp' && r.serverId === 'qualia3d');
    const turn = await openConversation();
    expect(turn.toolIds).not.toContain('catalog.tool.promote');
    expect(turn.toolIds).not.toContain('catalog.tool.search');
    expect(turn.blocks.find((b) => b.key === 'DiscoverableTools')).toBeUndefined();
    expect(turn.discoverable).toBeUndefined();
  });
});

describe('an agent with an authored discovery block and no promote tool', () => {
  // allowedAgents is unset, which reads as open to every visible agent.
  const AUTHORED = {
    coreMcpServers: ['qualia3d'],
    discovery: { allowedStepTypes: ['memory'] },
  };

  it('gains promote for MCP tools alone', async () => {
    setCatalog(AUTHORED);
    const turn = await openConversation();
    expect(turn.toolIds).toEqual(
      expect.arrayContaining(['catalog.tool.search', 'catalog.tool.promote']),
    );

    const promoted = await runInline('catalog.tool.promote', {
      toolIds: ['agent:coach', 'memory.store.put', ACT_DOOR],
    });
    expect(promoted['promoted']).toEqual([ACT_DOOR]);
    expect(promoted['rejected']).toEqual([
      { toolId: 'agent:coach', reason: expect.stringMatching(/^out_of_scope: .* is an agent\./) },
      {
        toolId: 'memory.store.put',
        reason: expect.stringMatching(/^out_of_scope: .* is a platform operation\./),
      },
    ]);

    const next = await nextTurn();
    expect(next.toolIds).toContain(ACT_DOOR);
    expect(next.toolIds).not.toContain('memory.store.put');
    expect(next.toolIds.some((id) => id.startsWith('agent:'))).toBe(false);
  });

  it('finds MCP tools alone through the added search', async () => {
    setCatalog(AUTHORED);
    await openConversation();
    const found = await runInline('catalog.tool.search', { query: 'memory store door' });
    const ids = (found['discovered'] as Array<Record<string, unknown>>).map((d) =>
      String(d['toolId']),
    );
    expect(ids).toContain(ACT_DOOR);
    expect(ids.every((id) => id.startsWith('mcp:'))).toBe(true);
  });

  it('keeps the authored reach of a promote tool its author listed', async () => {
    setCatalog({ ...AUTHORED, coreOperations: ['catalog.tool.promote'] });
    await openConversation();
    const promoted = await runInline('catalog.tool.promote', {
      toolIds: ['memory.store.put', ACT_DOOR],
    });
    expect(promoted['promoted']).toEqual(expect.arrayContaining(['memory.store.put', ACT_DOOR]));
  });
});

describe('an agent at the tool cap', () => {
  it('keeps starting turns once another MCP binding is enabled', async () => {
    store.rows = rows().filter((r) => r.sourceKind === 'mcp' && r.serverId === 'qualia3d');
    const baseline = await openConversation();
    const candidates = [...getAllOperations().keys()].filter(
      (id) =>
        !id.startsWith('catalog.tool.') &&
        !baseline.toolIds.includes(id) &&
        buildCoreToolSpec(id) !== undefined,
    );
    // The surface drops an operation this edition does not compose, so add
    // candidates until the capped tier reaches the cap.
    const extra: string[] = [];
    let full = baseline;
    while (Number(full.scope?.['pinnedUsed']) < MAX_PINNED_TOOLS) {
      const short = MAX_PINNED_TOOLS - Number(full.scope?.['pinnedUsed']);
      extra.push(...candidates.splice(0, short));
      setCatalog({ ...HELD_ONLY, coreOperations: extra });
      full = await openConversation();
    }
    expect(full.scope).toMatchObject({ pinnedUsed: MAX_PINNED_TOOLS, coreMcpUsed: 26 });

    store.rows = rows();
    const turn = await openConversation();
    expect(turn.toolIds).toEqual(
      expect.arrayContaining(['catalog.tool.search', 'catalog.tool.promote']),
    );
    expect(turn.scope).toMatchObject({ pinnedUsed: MAX_PINNED_TOOLS, coreMcpUsed: 28 });
  });
});
