/**
 * Plan 351 P1 — a link on the agent's surface: one tool per live link, carded
 * from the peer space, reached only through a scope that names `agent`, and
 * lowered to `agent.link.ask`.
 */
import { describe, expect, it } from 'vitest';
import { buildResult, type AgentLinkIntegrationRow } from './integrationReader.js';
import { buildIntegrationScopeFilter } from './integrationScope.js';
import { withPromotedToolsRevoked } from './capabilityShedding.js';
import { effectiveOperationIdForSpec, loweredOperationForToolId } from './toolAccess.js';
import { buildAgentLinkToolSpec } from './agentLinkTools.js';
import type { DiscoveryScope } from './agentTurn.js';
import type { IntegrationSourceKind } from '@aflow/schemas';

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
