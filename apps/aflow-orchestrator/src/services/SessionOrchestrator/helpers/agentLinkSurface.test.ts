/**
 * Plan 351 — a link on the agent's surface: one tool per live link, carded
 * from the peer space on every turn, reached only through a scope that names
 * `agent`, pinned by an `always_on` connection, and lowered to
 * `agent.link.ask`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const linkHalves = vi.hoisted(() => ({ rows: [] as unknown[], reads: 0 }));
vi.mock('@aflow/database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDatabase: () => ({}),
  listAgentLinkHalves: vi.fn(async () => {
    linkHalves.reads++;
    return linkHalves.rows;
  }),
}));

import { buildResult, type AgentLinkIntegrationRow } from './integrationReader.js';
import { buildIntegrationScopeFilter } from './integrationScope.js';
import { applyCapabilitySettings, withPromotedToolsRevoked } from './capabilityShedding.js';
import { effectiveOperationIdForSpec, loweredOperationForToolId } from './toolAccess.js';
import { buildAgentLinkToolSpec, resolveAgentLinkToolSpecs } from './agentLinkTools.js';
import { buildAvailableTools, type DiscoveryScope } from './agentTurn.js';
import {
  agentLinkToolSpec,
  type AgentDefinition,
  type IntegrationSourceKind,
} from '@aflow/schemas';

const FULL_CIRCLE = '22222222-2222-4222-8222-222222222222';
const HALF = '33333333-3333-4333-8333-333333333333';
const OTHER_HALF = '44444444-4444-4444-8444-444444444444';

const linkRow = (
  overrides: Partial<AgentLinkIntegrationRow['binding']> = {},
): AgentLinkIntegrationRow => ({
  sourceKind: 'agent',
  peerSpaceId: FULL_CIRCLE,
  name: 'Full Circle',
  slug: 'full-circle',
  description: 'Plans and rehearses Store bundles.\nMore detail.',
  binding: { bindingId: HALF, ask: true, peerHalf: { ask: true, answer: true }, ...overrides },
});

describe('readIntegrations — agent link rows', () => {
  it('emits one tool per live link, carded from the peer space', () => {
    const { tools, descriptors } = buildResult([linkRow()]);

    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      sourceKind: 'agent',
      integrationId: FULL_CIRCLE,
      bindingId: HALF,
      toolName: 'ask',
      callName: 'ask_full_circle',
      toolId: `agent:${HALF}/ask`,
    });
    expect(tools[0]!.description.startsWith('Plans and rehearses Store bundles.')).toBe(true);
    expect(tools[0]!.description).toContain('Full Circle (full-circle)');
    expect(Object.keys(tools[0]!.inputSchema['properties'] as object)).toEqual(['question']);
    expect(descriptors[0]).toMatchObject({ status: 'bound', toolCount: 1 });
  });

  it('reports awaiting_peer without the peer half, and puts no tool on the surface', () => {
    const { tools, descriptors, toolDiagnostics } = buildResult([linkRow({ peerHalf: null })]);

    expect(tools).toEqual([]);
    expect(descriptors[0]).toMatchObject({ status: 'awaiting_peer', toolCount: 0 });
    expect(toolDiagnostics[0]).toMatchObject({
      toolId: `agent:${HALF}/ask`,
      cause: 'awaiting_peer',
    });
  });

  it('withholds the tool when either switch is off, naming which', () => {
    expect(buildResult([linkRow({ ask: false })]).toolDiagnostics[0]?.cause).toBe('link_ask_off');
    const answerOff = buildResult([linkRow({ peerHalf: { ask: true, answer: false } })]);
    expect(answerOff.tools).toEqual([]);
    expect(answerOff.toolDiagnostics[0]?.cause).toBe('peer_answer_off');
  });

  it('narrows to the links an allowlist names', () => {
    const rows = [
      linkRow(),
      { ...linkRow(), binding: { ...linkRow().binding, bindingId: OTHER_HALF } },
    ];
    const { tools } = buildResult(rows, {
      allowed: [{ sourceKind: 'agent', integrationId: FULL_CIRCLE, bindingId: OTHER_HALF }],
    });
    expect(tools.map((t) => t.bindingId)).toEqual([OTHER_HALF]);
  });
});

describe('buildIntegrationScopeFilter — links are opt-in', () => {
  const bound = (sourceKinds?: IntegrationSourceKind[]): DiscoveryScope => ({
    allowedStepTypes: [],
    integrations: { mode: 'bound', ...(sourceKinds ? { sourceKinds } : {}) },
  });

  it('reads links for a scope that names agent', () => {
    expect(buildIntegrationScopeFilter(bound(['api', 'mcp', 'agent']), true, true, true)).toEqual({
      sourceKinds: ['api', 'mcp', 'agent'],
    });
  });

  it('reads no links for a scope that names none, nor from a linked session', () => {
    expect(buildIntegrationScopeFilter(bound(), true, true, true).sourceKinds).toEqual([
      'api',
      'mcp',
    ]);
    expect(
      buildIntegrationScopeFilter(bound(['api', 'mcp', 'agent']), true, true, false).sourceKinds,
    ).toEqual(['api', 'mcp']);
  });

  it('never reads links through the legacy step-type scope', () => {
    const legacy: DiscoveryScope = { allowedStepTypes: ['api', 'agent'] };
    expect(buildIntegrationScopeFilter(legacy, true, false, true).sourceKinds).toEqual(['api']);
  });
});

describe('a promoted link tool', () => {
  const spec = buildAgentLinkToolSpec(buildResult([linkRow()]).tools[0]!);

  it('lowers to agent.link.ask, never to a delegation', () => {
    expect(spec).toMatchObject({
      toolId: `agent:${HALF}/ask`,
      lowering: 'agent_link',
      callName: 'ask_full_circle',
    });
    expect(effectiveOperationIdForSpec(spec)).toBe('agent.link.ask');
    expect(loweredOperationForToolId(`agent:${HALF}/ask`)).toBe('agent.link.ask');
    expect(loweredOperationForToolId('agent:helmsman')).toBe('agent.control.delegate');
  });

  it('is revoked when the connection list stops naming its half', () => {
    const promoted = {
      [`agent:${HALF}/ask`]: { discoveredAtTurn: 1 },
      'agent:helmsman': { discoveredAtTurn: 1 },
    };
    const kept = withPromotedToolsRevoked(promoted, undefined, [
      { sourceKind: 'agent', integrationId: FULL_CIRCLE, bindingId: OTHER_HALF },
    ]);
    expect(Object.keys(kept ?? {})).toEqual(['agent:helmsman']);
  });
});

describe('one store for the card (D3)', () => {
  const TOOL_ID = `agent:${HALF}/ask`;
  const on = { ask: true, answer: true };
  const halfRow = (description: string | null, peerHalf: typeof on | null = on) => ({
    half: { id: HALF, ...on },
    peer: { id: FULL_CIRCLE, name: 'Full Circle', slug: 'full-circle', description },
    peerHalf,
  });

  afterEach(() => {
    linkHalves.rows = [];
    linkHalves.reads = 0;
  });

  it('promotion and the turn build the same spec', () => {
    const fromDescriptor = buildAgentLinkToolSpec(buildResult([linkRow()]).tools[0]!);
    expect(fromDescriptor).toEqual(
      agentLinkToolSpec(HALF, {
        name: 'Full Circle',
        slug: 'full-circle',
        description: 'Plans and rehearses Store bundles.\nMore detail.',
      }),
    );
  });

  it('cards a promoted link from the peer row each turn, so an edit shows next turn', async () => {
    const args = {
      tenantId: 't',
      spaceId: 'trading-joe',
      pinnedHalfIds: new Set<string>(),
      promotedToolIds: [TOOL_ID],
    };
    linkHalves.rows = [halfRow('Plans and rehearses Store bundles.')];
    const before = await resolveAgentLinkToolSpecs(args);
    linkHalves.rows = [halfRow('Runs the Store rehearsal gate.')];
    const after = await resolveAgentLinkToolSpecs(args);

    const firstLine = (turn: { promoted: Array<{ description: string }> }) =>
      turn.promoted[0]!.description.split('\n')[0];
    expect(firstLine(before)).toBe('Plans and rehearses Store bundles.');
    expect(firstLine(after)).toBe('Runs the Store rehearsal gate.');
    expect(linkHalves.reads).toBe(2);
  });

  it('reads nothing when the turn holds no link', async () => {
    const turn = await resolveAgentLinkToolSpecs({
      tenantId: 't',
      spaceId: 'trading-joe',
      pinnedHalfIds: new Set(),
      promotedToolIds: ['agent:helmsman', 'api:b/ep'],
    });
    expect(turn).toEqual({ pinned: [], promoted: [] });
    expect(linkHalves.reads).toBe(0);
  });

  it('drops a link that is no longer live', async () => {
    linkHalves.rows = [halfRow('Plans.', { ask: true, answer: false })];
    const turn = await resolveAgentLinkToolSpecs({
      tenantId: 't',
      spaceId: 'trading-joe',
      pinnedHalfIds: new Set([HALF]),
      promotedToolIds: [TOOL_ID],
    });
    expect(turn).toEqual({ pinned: [], promoted: [] });
  });
});

describe('on demand by default (D2)', () => {
  const TOOL_ID = `agent:${HALF}/ask`;
  const on = { ask: true, answer: true };
  const agent = {
    schemaVersion: 1,
    flowId: 'test-helmsman',
    version: '1',
    metadata: { name: 'Test', description: '' },
    systemRole: null,
    stateVariables: [],
    steps: [
      {
        stepId: 'agent',
        operation: 'ai.agent.turn',
        stepType: 'ai',
        config: {},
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

  const connection = (placement: 'always_on' | 'on_demand') => ({
    sourceKind: 'agent',
    integrationId: FULL_CIRCLE,
    bindingId: HALF,
    placement,
  });

  async function surface(placement: 'always_on' | 'on_demand', promoted: boolean) {
    linkHalves.rows = [
      {
        half: { id: HALF, ...on },
        peer: { id: FULL_CIRCLE, name: 'Full Circle', slug: 'full-circle', description: 'Plans.' },
        peerHalf: on,
      },
    ];
    const { pinnedConnections } = applyCapabilitySettings(
      { coreOperations: [] },
      { capabilityDiscovery: { connections: [connection(placement)] } },
    );
    const virtualTools = promoted ? { [TOOL_ID]: { discoveredAtTurn: 1 } } : undefined;
    const links = await resolveAgentLinkToolSpecs({
      tenantId: 't',
      spaceId: 'trading-joe',
      pinnedHalfIds: new Set(
        (pinnedConnections ?? []).filter((c) => c.sourceKind === 'agent').map((c) => c.bindingId),
      ),
      promotedToolIds: Object.keys(virtualTools ?? {}),
    });
    const tools = buildAvailableTools(
      agent,
      'agent',
      { coreOperations: [] },
      virtualTools,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      links.pinned,
      undefined,
      undefined,
      links.promoted,
    );
    return tools.filter((t) => t.toolId === TOOL_ID);
  }

  afterEach(() => {
    linkHalves.rows = [];
  });

  it('keeps an unpinned link off the surface until it is promoted', async () => {
    expect(await surface('on_demand', false)).toEqual([]);
    const promoted = await surface('on_demand', true);
    expect(promoted).toHaveLength(1);
    expect(promoted[0]!.discoveredAtTurn).toBe(1);
  });

  it('puts a pinned link on every turn, once, with no promotion', async () => {
    const pinned = await surface('always_on', false);
    expect(pinned).toHaveLength(1);
    expect(pinned[0]!.discoveredAtTurn).toBeUndefined();
    expect(await surface('always_on', true)).toHaveLength(1);
  });
});
