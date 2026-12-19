/**
 * Plan 351 D2 — a Helmsman in a space with a live agent link finds the link's
 * tool by searching for it and promotes it, with no embedding service.
 *
 * The search and promote handlers are the real ones, run under the scope the
 * platform Helmsman's own catalog resolves to. Only the link rows, Redis and
 * the database stand in. Every request to an embedding endpoint answers 429,
 * and none is expected: both paths are lexical.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdempotencyKey, SessionId, StepExecutionId, TenantId, TraceId } from '@aflow/schemas';
import type { AgentLinkIntegrationRow, IntegrationScopeFilter } from '../integrationReader.js';

const store = vi.hoisted(() => ({
  runtimeState: undefined as unknown,
  results: [] as Array<Record<string, unknown>>,
  rows: [] as unknown[],
}));

vi.mock('@aflow/redis', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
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

vi.mock('@aflow/database', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getDatabase: () => ({}),
  listCustomAgentsInSpace: async () => [],
}));

vi.mock('../integrationReader.js', async (orig) => {
  const actual = (await orig()) as typeof import('../integrationReader.js');
  return {
    ...actual,
    readIntegrations: async (
      _tenantId: unknown,
      _spaceId: unknown,
      filter?: IntegrationScopeFilter,
    ) =>
      actual.buildResult(
        filter?.sourceKinds?.includes('agent') === true
          ? (store.rows as AgentLinkIntegrationRow[])
          : [],
        filter,
      ),
  };
});

const { DISCOVERY_SCOPE_VAR, resolveDiscoveryScope } = await import('../agentTurn.js');
const { handleCatalogSearchInline, queryNamesAgentLink } =
  await import('../../handlers/inlineOps/catalogSearch.js');
const { handleCatalogToolPromoteInline } =
  await import('../../handlers/inlineOps/catalogToolPromote.js');
const { CYBERNETIC_AGENTS } = await import('@aflow/platform-artifacts');
const { createMemoryPayloadStore } = await import('@aflow/payload-store');

const TENANT = 'a0000000-0000-0000-0000-000000000001' as TenantId;
const RUN = '00000000-0000-4000-8000-0000000011ac' as SessionId;
const FULL_CIRCLE = '7c1e0000-0000-4000-8000-000000000001';
const TRADING_JOE = '5923f154-0000-4000-8000-000000000002';
const HALF = '113b9735-0000-4000-8000-000000000003';
const LINK_TOOL_ID = `agent:${HALF}/ask`;
const redis = {} as never;
const payloadStore = createMemoryPayloadStore();

/** Full Circle's half of its link to Trading Joe, both switches on. */
function linkRow(
  binding: Partial<AgentLinkIntegrationRow['binding']> = {},
): AgentLinkIntegrationRow {
  return {
    sourceKind: 'agent',
    peerSpaceId: TRADING_JOE,
    name: 'Trading Joe',
    slug: 'trading-joe',
    description: 'Trades US equities on a paper account.',
    binding: { bindingId: HALF, ask: true, peerHalf: { ask: true, answer: true }, ...binding },
  };
}

/** The discovery scope the platform Helmsman's own catalog resolves to. */
function helmsmanScope(): unknown {
  const helmsman = CYBERNETIC_AGENTS.find((a) => a.flowId === 'cybernetic-helmsman');
  const turn = helmsman?.steps.find((s) => s.operation === 'ai.agent.turn');
  const catalog = (turn?.config as { catalog?: unknown } | undefined)?.catalog;
  expect(catalog).toBeDefined();
  return resolveDiscoveryScope(catalog as Parameters<typeof resolveDiscoveryScope>[0]);
}

const context = {
  tenantId: TENANT,
  runId: RUN,
  traceId: 'trace' as TraceId,
  spaceId: FULL_CIRCLE,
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
    context as never,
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

async function search(query: string): Promise<{
  discovered: Array<Record<string, unknown>>;
  suggested: string[];
}> {
  const out = await runInline('catalog.tool.search', { query });
  const suggested = (out['suggestedPromoteCall'] as { input: { toolIds: string[] } } | undefined)
    ?.input.toolIds;
  return {
    discovered: out['discovered'] as Array<Record<string, unknown>>,
    suggested: suggested ?? [],
  };
}

const embeddingRequests: string[] = [];

beforeEach(() => {
  store.rows = [linkRow()];
  store.results = [];
  store.runtimeState = {
    schemaVersion: 1,
    variables: { [DISCOVERY_SCOPE_VAR]: { ref: { kind: 'inline', value: helmsmanScope() } } },
    version: 0,
    updatedAtMs: 0,
  };
  embeddingRequests.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown) => {
      embeddingRequests.push(String(url));
      return new Response(JSON.stringify({ error: { code: 'rate_limit_exceeded' } }), {
        status: 429,
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(embeddingRequests).toEqual([]);
});

describe('a Helmsman in a space with a live link, with embeddings answering 429', () => {
  it.each(['agent link', 'agent.link.ask', 'link', 'Trading Joe'])(
    'finds the link tool first by searching "%s"',
    async (query) => {
      const { discovered, suggested } = await search(query);
      expect(discovered[0]).toMatchObject({
        toolId: LINK_TOOL_ID,
        callName: 'ask_trading_joe',
        type: 'agent',
        kind: 'link',
      });
      expect(suggested).toContain(LINK_TOOL_ID);
    },
  );

  it('finds the link tool by its exact tool id', async () => {
    const { discovered } = await search(LINK_TOOL_ID);
    expect(discovered[0]).toMatchObject({ toolId: LINK_TOOL_ID, kind: 'link' });
  });

  it('promotes the link tool by the exact id agent.link.ask', async () => {
    const out = await runInline('catalog.tool.promote', { toolIds: ['agent.link.ask'] });
    expect(out['rejected']).toEqual([]);
    expect(out['promoted']).toEqual([LINK_TOOL_ID]);
  });

  it('promotes the link tool by its own tool id', async () => {
    const out = await runInline('catalog.tool.promote', { toolIds: [LINK_TOOL_ID] });
    expect(out['promoted']).toEqual([LINK_TOOL_ID]);
  });
});

describe('the link is offered only while its half exists and is live', () => {
  it.each([
    ['holds no link half', []],
    ['has switched ask off on its half', [linkRow({ ask: false })]],
    [
      'links a peer whose half answers nothing',
      [linkRow({ peerHalf: { ask: true, answer: false } })],
    ],
  ])('a space that %s finds and promotes no link tool', async (_label, rows) => {
    store.rows = rows;
    const { discovered } = await search('agent link');
    expect(discovered.some((d) => d['kind'] === 'link')).toBe(false);

    const out = await runInline('catalog.tool.promote', { toolIds: ['agent.link.ask'] });
    expect(out['promoted']).toEqual([]);
    expect(out['rejected']).toEqual([
      { toolId: 'agent.link.ask', reason: expect.stringMatching(/^no_live_link: /) as unknown },
    ]);
  });
});

describe('queryNamesAgentLink', () => {
  const link = {
    toolId: LINK_TOOL_ID,
    callName: 'ask_trading_joe',
    integrationName: 'Trading Joe',
  };

  it.each(['agent link', 'agent.link.ask', 'Ask a linked space', 'trading joe', LINK_TOOL_ID])(
    'is named by "%s"',
    (query) => {
      expect(queryNamesAgentLink(query, link)).toBe(true);
    },
  );

  it.each(['agent', 'ask', 'space', 'plan.node.link', 'agent schedule', ''])(
    'is not named by "%s"',
    (query) => {
      expect(queryNamesAgentLink(query, link)).toBe(false);
    },
  );
});
