/**
 * Plan 352 S4 — the Helmsman pins the basics, and the awareness block names
 * every on-demand operation id by group. These tests run the real assembler on
 * the real Helmsman definition, so the surface and the block are what a turn
 * sends.
 */
import { describe, expect, it, vi } from 'vitest';
import type { AgentDefinition, SessionId, StepDefinition, TenantId } from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

vi.mock('@aflow/redis', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getRedisConnection: () => ({ hget: () => Promise.resolve(null) }),
  getSessionState: async () => null,
  updateSessionState: async () => undefined,
  getRunAccessGrant: async () => null,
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

vi.mock('../appletTurnContext.js', () => ({
  resolveAppletTurnContext: async () => ({ toolSpecs: undefined }),
}));

vi.mock('../pinnedConnectionTools.js', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolvePinnedConnectionToolSpecs: async () => [],
}));

const { buildAgentTurnInput, PROMOTED_TOOL_IDLE_TURNS, TOOL_SURFACE_VAR } =
  await import('../agentTurn.js');
const { CYBERNETIC_AGENTS, HELMSMAN_PINNED_FLOOR, HELMSMAN_DISCOVERY_PRESET } =
  await import('@aflow/platform-artifacts');
const {
  CAPABILITY_AWARENESS_TOKEN_BUDGET,
  estimateStringTokens,
  getOperation,
  isOperationComposed,
  processEditionDescriptor,
} = await import('@aflow/schemas');
const { createMemoryPayloadStore } = await import('@aflow/payload-store');
const { buildOnDemandIdIndex } = await import('../onDemandIdIndex.js');
const { buildCallSignature, loopVarKeys } = await import('../../handlers/callSignature.js');

/** The ids the index names, read back from its `- group: verb, verb` lines. */
function idsListed(markdown: string): Map<string, string[]> {
  const byGroup = new Map<string, string[]>();
  for (const line of markdown.split('\n')) {
    const match = /^- ([a-z0-9_.]+): (.+)$/.exec(line);
    if (!match) continue;
    const group = match[1]!;
    byGroup.set(
      group,
      match[2]!.split(', ').map((verb) => `${group}.${verb}`),
    );
  }
  return byGroup;
}

const TENANT = 'a0000000-0000-0000-0000-000000000001' as TenantId;
const RUN = '00000000-0000-4000-8000-00000000352a' as SessionId;
const SPACE = '00000000-0000-0000-0000-000000000352';
const payloadStore = createMemoryPayloadStore();

const helmsman = structuredClone(
  CYBERNETIC_AGENTS.find((a) => a.flowId === 'cybernetic-helmsman'),
) as unknown as AgentDefinition;
const turnStep = helmsman.steps.find((s) => s.operation === 'ai.agent.turn') as StepDefinition;

/** A bound API connection the operator allowed, with endpoint tools of its own. */
const INVOICING = {
  sourceKind: 'api',
  integrationId: 'invoicing',
  bindingId: 'invoicing-live',
  placement: 'on_demand',
};

interface Turn {
  toolIds: string[];
  awareness: string;
  contextBlocks: Array<{ key: string; content: unknown; cacheHint?: string }>;
}

async function assemble(
  directives: Record<string, unknown> = {},
  agent: AgentDefinition = helmsman,
  variables: Record<string, unknown> = {},
): Promise<Turn> {
  const runtimeState: RuntimeState = {
    schemaVersion: 1,
    variables: structuredClone(variables),
    version: 0,
    updatedAtMs: 0,
  };
  const encoded = await buildAgentTurnInput(
    agent,
    agent.steps.find((s) => s.stepId === turnStep.stepId)!,
    {},
    runtimeState,
    TENANT,
    RUN,
    undefined,
    payloadStore,
    undefined,
    { version: 1, space: { id: SPACE, slug: 's', name: 'S', directives } } as never,
  );
  const decoded = (
    encoded.startsWith('inline:')
      ? JSON.parse(Buffer.from(encoded.slice('inline:'.length), 'base64').toString('utf8'))
      : await payloadStore.retrieve(encoded)
  ) as {
    availableTools: Array<{ toolId: string }>;
    contextBlocks?: Array<{ key: string; content: unknown; cacheHint?: string }>;
  };
  return {
    toolIds: decoded.availableTools.map((t) => t.toolId),
    contextBlocks: decoded.contextBlocks ?? [],
    awareness: String(
      decoded.contextBlocks?.find((b) => b.key === 'DiscoverableTools')?.content ?? '',
    ),
  };
}

const platformTools = (toolIds: string[]): string[] =>
  toolIds.filter((id) => getOperation(id) !== undefined);

const onDemand = (): string[] =>
  HELMSMAN_DISCOVERY_PRESET.filter((id) => isOperationComposed(id, processEditionDescriptor()));

describe('the basics follow call counts (Plan 352 §3.1)', () => {
  /** The signature window a run of turns leaves, one turn's calls per entry. */
  const history = (...turns: string[][]) => ({
    [loopVarKeys(turnStep.stepId).recentSignatures]: {
      ref: {
        kind: 'inline',
        value: turns.map((ids) => buildCallSignature(ids.map((toolId) => ({ toolId, args: {} })))),
      },
    },
  });

  it('pins the floor alone on a fresh conversation with no history', async () => {
    const turn = await assemble();
    expect(platformTools(turn.toolIds).sort()).toEqual([...HELMSMAN_PINNED_FLOOR].sort());
  });

  it('pins a tool called often in recent history, and lists it no longer as on demand', async () => {
    const turn = await assemble(
      {},
      helmsman,
      history(['workflow.run.start'], ['workflow.wait'], ['workflow.wait', 'workflow.run.detail']),
    );
    expect(turn.toolIds).toContain('workflow.wait');
    for (const id of HELMSMAN_PINNED_FLOOR) expect(turn.toolIds).toContain(id);
    expect([...idsListed(turn.awareness).values()].flat()).not.toContain('workflow.wait');
  });

  it('leaves a tool never called, or called once, on demand', async () => {
    const turn = await assemble(
      {},
      helmsman,
      history(['workflow.run.start'], ['workflow.wait'], ['workflow.wait']),
    );
    expect(turn.toolIds).not.toContain('plan.node.update');
    expect(turn.toolIds).not.toContain('workflow.run.start');
    expect(idsListed(turn.awareness).get('plan.node')).toContain('plan.node.update');
  });

  it('never pins by count an operation outside the promotable ceiling', async () => {
    const outside = 'agent.control.delegate';
    expect(getOperation(outside)).toBeDefined();
    expect(HELMSMAN_DISCOVERY_PRESET).not.toContain(outside);
    const turn = await assemble({}, helmsman, history([outside], [outside]));
    expect(turn.toolIds).not.toContain(outside);
  });

  it('lets an operator placement override a count', async () => {
    const turn = await assemble(
      { capabilityDiscovery: { operationPlacements: { 'workflow.wait': 'off' } } },
      helmsman,
      history(['workflow.wait'], ['workflow.wait']),
    );
    expect(turn.toolIds).not.toContain('workflow.wait');
  });
});

describe('the Helmsman basics (Plan 352 §3.1)', () => {
  it('names the four reach operations as the floor', () => {
    expect([...HELMSMAN_PINNED_FLOOR].sort()).toEqual(
      [
        'catalog.skill.search',
        'catalog.tool.promote',
        'catalog.tool.search',
        'memory.store.get',
      ].sort(),
    );
  });

  it('keeps a graph tool on the surface regardless of the basics rule', async () => {
    // The Helmsman's own edge (`run-coach`) is op-task-only and never a turn
    // tool, so the hand-off here is a callable edge on a copy of the Helmsman.
    const withHandOff = structuredClone(helmsman);
    const agentStep = withHandOff.steps.find((s) => s.stepId === turnStep.stepId)!;
    agentStep.onSuccess.next.push({ stepId: 'hand-off' } as never);
    withHandOff.steps.push({
      stepId: 'hand-off',
      stepType: 'workflow',
      operation: 'workflow.run.resume',
      name: 'Hand off',
      config: {},
      onSuccess: { next: [{ stepId: turnStep.stepId }] },
      onFailure: { next: [{ stepId: turnStep.stepId }] },
      tags: [],
    } as unknown as StepDefinition);
    const turn = await assemble({}, withHandOff);
    expect(turn.toolIds).toContain('hand-off');
    expect(turn.toolIds).not.toContain('workflow.run.resume');
  });

  it('keeps an operator pin on the surface regardless of the basics rule', async () => {
    const turn = await assemble({
      capabilityDiscovery: { operationPlacements: { 'workflow.manage.get': 'always_on' } },
    });
    expect(turn.toolIds).toContain('workflow.manage.get');
    for (const id of HELMSMAN_PINNED_FLOOR) expect(turn.toolIds).toContain(id);
    expect(idsListed(turn.awareness).get('workflow.manage')).not.toContain('workflow.manage.get');
  });
});

describe('the awareness block lists every on-demand id by group (Plan 352 S4)', () => {
  it('names an unpinned non-basic operation under its group', async () => {
    const turn = await assemble();
    expect(turn.toolIds).not.toContain('workflow.manage.get');
    expect(idsListed(turn.awareness).get('workflow.manage')).toContain('workflow.manage.get');
    expect(idsListed(turn.awareness).get('plan.node')).toContain('plan.node.get');
  });

  it('names every on-demand operation and no basic', async () => {
    const turn = await assemble();
    const listed = [...idsListed(turn.awareness).values()].flat();
    expect(listed.sort()).toEqual([...new Set(onDemand())].sort());
    for (const id of HELMSMAN_PINNED_FLOOR) expect(listed).not.toContain(id);
  });

  it('leaves a bound integration behind search', async () => {
    const turn = await assemble({ capabilityDiscovery: { connections: [INVOICING] } });
    expect(turn.awareness).not.toContain('invoicing');
    expect(turn.awareness).not.toMatch(/^- api:/m);
    expect(turn.awareness).toContain('Bound API and MCP tools are not listed');
  });

  it('costs about 700 tokens and lists only ids by group', async () => {
    const turn = await assemble();
    const tokens = estimateStringTokens(turn.awareness);
    expect(tokens).toBeGreaterThan(450);
    expect(tokens).toBeLessThanOrEqual(CAPABILITY_AWARENESS_TOKEN_BUDGET);
    const lines = turn.awareness.split('\n');
    const list = lines.filter((l) => l.startsWith('- '));
    expect(list.length).toBe(idsListed(turn.awareness).size);
    for (const line of list) expect(line).toMatch(/^- [a-z0-9_.]+: [a-z0-9_]+(, [a-z0-9_]+)*$/);
    // A header, two lines of guidance and one closing line: no per-id prose.
    expect(lines.length - list.length).toBe(4);
  });
});

describe('a demotion appends a reminder (Plan 352 S4 exit)', () => {
  const inline = (value: unknown) => ({ ref: { kind: 'inline', value } });
  const turnNumber = 40;
  /** plan.node.get idle since turn 2, plan.node.list promoted on the last turn. */
  const variables = (promoted: Record<string, unknown>) => ({
    'ai.agent._virtualTools': inline(promoted),
    [`ai.agent.turnNumber.${turnStep.stepId}`]: inline(turnNumber),
    [`${TOOL_SURFACE_VAR}.${turnStep.stepId}`]: inline([...HELMSMAN_PINNED_FLOOR, 'plan.node.get']),
  });
  const idle = { 'plan.node.get': { discoveredAtTurn: 1, lastUsedAtTurn: 2 } };

  it('names each id it removed as one promotion away, in the volatile tier', async () => {
    expect(turnNumber - 2).toBeGreaterThanOrEqual(PROMOTED_TOOL_IDLE_TURNS);
    const turn = await assemble(
      {},
      helmsman,
      variables({ ...idle, 'plan.node.list': { discoveredAtTurn: turnNumber - 1 } }),
    );
    expect(turn.toolIds).not.toContain('plan.node.get');
    expect(turn.toolIds).toContain('plan.node.list');
    const reminder = turn.contextBlocks.find((b) => b.key === 'DemotedTools');
    expect(reminder?.cacheHint).toBe('volatile');
    const content = reminder?.content as { removedToolIds: string[]; guidance: string };
    expect(content.removedToolIds).toEqual(['plan.node.get']);
    expect(content.guidance).toContain('one catalog.tool.promote call away');
  });

  it('appends none on a turn that demoted nothing', async () => {
    const turn = await assemble({}, helmsman, variables(idle));
    expect(turn.toolIds).toContain('plan.node.get');
    expect(turn.contextBlocks.some((b) => b.key === 'DemotedTools')).toBe(false);
  });
});

describe('buildOnDemandIdIndex', () => {
  const op = (operationId: string, groupId: string) => ({ operationId, groupId });

  it('lists each id under its group, groups and verbs in order', () => {
    const markdown = buildOnDemandIdIndex(
      [
        op('workflow.run.start', 'workflow.run'),
        op('plan.node.get', 'plan.node'),
        op('workflow.run.cancel', 'workflow.run'),
        op('workflow.wait', 'workflow'),
      ],
      4,
    )!;
    expect(markdown).toContain('- plan.node: get\n');
    expect(markdown).toContain('- workflow: wait\n');
    expect(markdown).toContain('- workflow.run: cancel, start\n');
    expect(markdown.indexOf('- plan.node')).toBeLessThan(markdown.indexOf('- workflow.run'));
  });

  it('renders nothing for no operations', () => {
    expect(buildOnDemandIdIndex([], 4)).toBeUndefined();
  });

  it('declines an index that would pass the awareness budget, so the rollup stands in', () => {
    const many = Array.from({ length: 400 }, (_, i) =>
      op(`group${String(i)}.things.verb${String(i)}`, `group${String(i)}.things`),
    );
    expect(buildOnDemandIdIndex(many, 4)).toBeUndefined();
  });
});
