import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMPUTE_CALLABLE_GUIDANCE,
  HOST_FOLDERS_REACH_GUIDANCE,
  INTEGRATIONS_CALLABLE_GUIDANCE,
  SPACE_AUTONOMY_MEANING,
  SPACE_CONTEXT_FOLD_PATH,
  SPACE_CONTEXT_OUTPUT_ID,
  SpaceContextSchema,
  SpaceContextViewSchema,
  TRIGGERS_SURFACED_GUIDANCE,
  agentPurposeLine,
  projectSpaceContextForModel,
  type SpaceContext,
  type SpaceContextView,
} from '@aflow/schemas';
import { createMemoryPayloadStore, type PayloadStore } from '@aflow/payload-store';
import { TOOL_OUTPUT_INDEX_KEY } from '@aflow/input-resolution';
import {
  resolveMemoryPath,
  type PathResolveContext,
  type ToolOutputIndex,
} from '@aflow/memory-paths';

const mockGetSessionState = vi.fn();
const mockUpdateSessionState = vi.fn();

vi.mock('@aflow/redis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/redis')>();
  return {
    ...actual,
    getSessionState: (...args: unknown[]) => mockGetSessionState(...args),
    updateSessionState: (...args: unknown[]) => mockUpdateSessionState(...args),
  };
});

const { foldSpaceContextForTurn, spaceContextBlockForTurn } =
  await import('../spaceContextFold.js');
const { persistAgentTurnToolSurface } = await import('../persistToolSurface.js');
const { listPlatformRoles } = await import('@aflow/database');
const {
  AGENTS_GUIDANCE,
  composeAgentsSection,
  COMPUTE_GUIDANCE,
  HOST_FOLDERS_GUIDANCE,
  INTEGRATIONS_GUIDANCE,
  MEMORY_GUIDANCE,
  REPOSITORIES_GUIDANCE,
  buildTriggersSection,
  hostFolderEntry,
} = await import('../spaceContext.js');
const { composeAppletsSection } = await import('../spaceContextApplets.js');
const { composeStoreSection } = await import('../spaceContextStore.js');

// Plan 352 S5: the SpaceContext block surfaces names and folds details, and
// each fold opens in one call through the run's /run/outputs path.

const TENANT = 'tenant-s5';
const RUN = 'run-s5';

/** The agents the operator made in the space, as their `agents` rows store them. */
const CUSTOM_AGENTS = [
  {
    id: '00000000-0000-4000-8000-0000000000b1',
    slug: 'local-pr-shepherd',
    name: 'Local PR Shepherd',
    description:
      'Watches the pull requests the loop opened and merges each one once its checks pass. It answers review comments by commissioning a fix.',
  },
  {
    id: '00000000-0000-4000-8000-0000000000b2',
    slug: 'release-notes',
    name: 'Release Notes',
    description: 'Drafts the release notes.',
  },
  {
    id: '00000000-0000-4000-8000-0000000000b3',
    slug: 'scratch',
    name: 'Scratch',
    description: null,
  },
];

function fullContext(): SpaceContext {
  const { triggers, triggerTimes } = buildTriggersSection(
    [
      {
        id: 'sched-1',
        name: 'Nightly report',
        kind: 'cron',
        cronExpression: '0 2 * * *',
        timezone: 'Europe/London',
        nextFireAt: new Date('2026-12-17T02:00:00Z'),
        lastFiredAt: null,
        status: 'active',
        targetSystemRole: 'runner',
        targetAgentId: null,
        createdBySessionId: 'session-1',
      },
    ],
    [
      {
        id: 'hook-1',
        name: 'Inbound order',
        status: 'active',
        lastReceivedAt: null,
        targetSystemRole: null,
        targetAgentId: 'agent-orders',
      },
    ],
  );
  return SpaceContextSchema.parse({
    version: 1,
    space: {
      id: '00000000-0000-4000-8000-000000000005',
      slug: 'full-circle',
      name: 'Full Circle',
      rules: [{ text: 'Never merge on a Friday.' }],
      directives: { responsibility: 'Ship the loop', modelDefaults: { helmsman: 'glm-pro' } },
    },
    memories: {
      rootDirectories: [{ path: '/projects', name: 'projects', description: 'Live work' }],
      totalDocuments: 40,
      totalDirectories: 6,
      indexNote: {
        path: '/index.md',
        entries: [{ path: '/projects/loop.md', hook: 'How the loop runs', resolved: true }],
        updatedAt: '2026-12-15T10:00:00.000Z',
      },
      guidance: MEMORY_GUIDANCE,
    },
    integrations: {
      items: [
        {
          sourceKind: 'api',
          integrationId: 'github',
          bindingId: 'github-main',
          name: 'GitHub',
          description: 'Pull requests, issues and checks for every repository the token reaches.',
          status: 'bound',
          toolCount: 212,
          credentialStatus: 'ready',
        },
        {
          sourceKind: 'mcp',
          integrationId: 'kaggle',
          name: 'Kaggle',
          status: 'needs_credentials',
          toolCount: 9,
          credentialStatus: 'missing',
        },
      ],
      total: 2,
      definitionOnlyCount: 1,
      guidance: INTEGRATIONS_GUIDANCE,
    },
    repositories: {
      items: [{ repo: 'github.com/aflowai/aflow', defaultBranch: 'trunk' }],
      total: 1,
      guidance: REPOSITORIES_GUIDANCE,
    },
    hostFolders: {
      items: [
        hostFolderEntry(
          {
            hostBindingId: 'hb-app',
            label: 'app',
            root: '/Users/op/src/app',
            writable: true,
            allowsExecution: true,
            branchPrefix: 'aflow/',
            mcpServers: [{ id: 'playwright', label: 'Playwright' }],
          },
          {
            hostBindingId: 'hb-app',
            pushApproval: 'unless-unreviewed',
            mergePosture: 'when-green',
          } as never,
        ),
      ],
      harnesses: [
        { id: 'claude-code', label: 'Claude Code', installed: true },
        { id: 'codex', installed: false },
      ],
      preferredHarness: 'claude-code',
      total: 1,
      guidance: HOST_FOLDERS_GUIDANCE,
    },
    triggers,
    triggerTimes,
    compute: {
      enabled: true,
      runtimes: ['python3', 'nodejs'],
      networkEgress: 'blocked',
      maxExecutionSeconds: 900,
      sessionsEnabled: true,
      guidance: COMPUTE_GUIDANCE,
    },
    agents: composeAgentsSection(listPlatformRoles(), CUSTOM_AGENTS),
    skills: {
      pinned: [],
      total: 4,
      onDemandCount: 4,
      pinnedTokens: 0,
      guidance: 'Use catalog.skill.search to find installed skills by purpose.',
    },
    applets: composeAppletsSection([
      {
        artifactId: '00000000-0000-4000-8000-0000000000a1',
        appletKey: 'kanban',
        name: 'Kanban',
        description: 'A board of cards.',
        liveInstances: 2,
      },
    ]),
    autonomy: {
      autonomy: 'ratify',
      storeUpdates: 'manual',
      guidance: SPACE_AUTONOMY_MEANING.ratify,
    },
    store: composeStoreSection(
      [{ catalogId: 'coding-loop', name: 'Coding Loop', installedVersion: 3, catalogVersion: 4 }],
      [
        {
          catalogId: 'pr-shepherd',
          name: 'PR Shepherd',
          fromVersion: 1,
          toVersion: 2,
          at: '2026-12-14T08:00:00.000Z',
          outcome: 'customized',
          detail: 'Local edits to the shepherd prompt kept the update out.',
          reconcile: ['pr-shepherd'],
        },
      ],
    ),
  });
}

/** The read path memory.store.get and memory.run_output.get run for a /run/outputs path. */
function readPathContext(
  payloadStore: PayloadStore,
  readIndex: () => ToolOutputIndex | null,
): PathResolveContext {
  return {
    tenantId: TENANT,
    runId: RUN,
    spaceId: 'space-s5',
    payloadStore,
    memoryDocReader: { getByPath: async () => null },
    toolOutputIndexReader: { readToolOutputIndex: async () => readIndex() },
  };
}

function indexOf(runtimeState: { variables: Record<string, unknown> }): ToolOutputIndex | null {
  const entry = runtimeState.variables[TOOL_OUTPUT_INDEX_KEY] as
    { ref?: { kind: string; value?: unknown } } | undefined;
  return entry?.ref?.kind === 'inline' ? (entry.ref.value as ToolOutputIndex) : null;
}

function emptyRuntimeState() {
  return { schemaVersion: 1 as const, variables: {}, version: 1, updatedAtMs: 0 };
}

function collectOpenPaths(view: SpaceContextView): string[] {
  const paths: string[] = [];
  const walk = (value: unknown, key?: string): void => {
    if (key === 'open' && typeof value === 'string' && value.startsWith('/run/')) {
      paths.push(value);
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, k);
    }
  };
  walk(view);
  return paths;
}

async function foldForTurn() {
  const payloadStore = createMemoryPayloadStore();
  const runtimeState = emptyRuntimeState();
  const projected = projectSpaceContextForModel(fullContext(), 'helmsman');
  const block = await foldSpaceContextForTurn({
    payloadStore,
    tenantId: TENANT,
    runtimeState: runtimeState as never,
    projected,
  });
  return { payloadStore, runtimeState, projected, view: SpaceContextViewSchema.parse(block) };
}

describe('the SpaceContext block surfaces names and folds detail — Plan 352 S5', () => {
  it('names every item of each folded section with the state it routes on', async () => {
    const { view } = await foldForTurn();

    expect(view.integrations?.items).toEqual([
      { name: 'GitHub', sourceKind: 'api', status: 'bound' },
      { name: 'Kaggle', sourceKind: 'mcp', status: 'needs_credentials' },
    ]);
    expect(view.repositories?.repos).toEqual(['github.com/aflowai/aflow']);
    expect(view.hostFolders?.items).toEqual([
      { id: 'hb-app', label: 'app', access: 'read_write', mcpServers: 1 },
    ]);
    expect(view.hostFolders?.harnesses).toEqual(['claude-code']);
    expect(view.hostFolders?.preferredHarness).toBe('claude-code');
    expect(view.triggers?.items).toEqual([
      { name: 'Nightly report', kind: 'schedule', target: 'runner' },
      { name: 'Inbound order', kind: 'webhook', target: 'agent-orders' },
    ]);
    expect(view.store?.updatesAvailable).toEqual([
      { name: 'Coding Loop', installedVersion: 3, catalogVersion: 4 },
    ]);
    expect(view.store?.followed).toEqual([
      { name: 'PR Shepherd', outcome: 'customized', toVersion: 2, reconcile: ['pr-shepherd'] },
    ]);
    expect(view.memories?.roots).toEqual([
      { path: '/projects', name: 'projects', description: 'Live work' },
    ]);
    expect(view.memories?.memoryMap).toEqual({
      path: '/index.md',
      entries: 1,
      open: `${SPACE_CONTEXT_FOLD_PATH}/memories/indexNote`,
    });
    expect(view.applets?.installed).toEqual([
      { name: 'Kanban', artifactId: '00000000-0000-4000-8000-0000000000a1' },
    ]);
    expect(view.compute).toMatchObject({ sandbox: 'available', networkEgress: 'blocked' });
  });

  it('keeps every detail out of the block and behind an open path', async () => {
    const { view } = await foldForTurn();
    const rendered = JSON.stringify(view);

    for (const folded of [
      '0 2 * * *',
      'Europe/London',
      '/Users/op/src/app',
      'aflow/',
      'when-green',
      'Playwright',
      'trunk',
      'github-main',
      'Pull requests, issues and checks',
      'Local edits to the shepherd prompt',
      'How the loop runs',
      'A board of cards.',
      'maxExecutionSeconds',
      'No network access',
      'expectedHash',
      'It answers review comments',
      '00000000-0000-4000-8000-0000000000b1',
      'platform-role',
      AGENTS_GUIDANCE,
    ]) {
      expect(rendered, folded).not.toContain(folded);
    }
    for (const section of [
      'memories',
      'integrations',
      'repositories',
      'hostFolders',
      'triggers',
      'compute',
      'agents',
      'applets',
      'store',
    ] as const) {
      expect(view[section]?.open).toBe(`${SPACE_CONTEXT_FOLD_PATH}/${section}`);
    }
  });

  it('keeps the guidance lines that say what is callable and what waits on the operator', async () => {
    const { view } = await foldForTurn();

    expect(view.integrations?.guidance).toBe(INTEGRATIONS_CALLABLE_GUIDANCE);
    expect(view.hostFolders?.guidance).toBe(HOST_FOLDERS_REACH_GUIDANCE);
    expect(view.triggers?.guidance).toBe(TRIGGERS_SURFACED_GUIDANCE);
    expect(view.compute?.guidance).toBe(COMPUTE_CALLABLE_GUIDANCE);
    expect(view.repositories?.guidance).toBe(REPOSITORIES_GUIDANCE);
    expect(view.autonomy?.guidance).toBe(SPACE_AUTONOMY_MEANING.ratify);
    expect(view.space.rules).toEqual([{ text: 'Never merge on a Friday.' }]);
    expect(view.open).toContain("view: 'content'");
    // Each kept line is the same sentence the full guidance carries, not a copy that drifts.
    expect(INTEGRATIONS_GUIDANCE).toContain(INTEGRATIONS_CALLABLE_GUIDANCE);
    expect(HOST_FOLDERS_GUIDANCE).toContain(HOST_FOLDERS_REACH_GUIDANCE);
    expect(COMPUTE_GUIDANCE).toContain(COMPUTE_CALLABLE_GUIDANCE);
  });

  it('carries no orchestrator directive and no firing time', async () => {
    const { view } = await foldForTurn();
    const rendered = JSON.stringify(view);
    expect(rendered).not.toContain('modelDefaults');
    expect(rendered).not.toContain('2026-12-17T02:00:00');
  });

  it('is smaller than the whole context it folds', async () => {
    const { view, projected } = await foldForTurn();
    expect(JSON.stringify(view).length).toBeLessThan(JSON.stringify(projected).length);
  });
});

describe('a folded detail opens in one call through /run/outputs — Plan 352 S5', () => {
  it('reads each open path back as the full section the turn folded', async () => {
    const { payloadStore, runtimeState, projected, view } = await foldForTurn();
    const read = readPathContext(payloadStore, () => indexOf(runtimeState));
    const paths = collectOpenPaths(view);
    expect(paths.length).toBe(10);

    for (const path of paths) {
      const pointer = path.slice(SPACE_CONTEXT_FOLD_PATH.length + 1).split('/');
      let expected: unknown = projected;
      for (const segment of pointer) expected = (expected as Record<string, unknown>)[segment];
      const resolved = await resolveMemoryPath(path, read);
      expect(JSON.parse(resolved.content), path).toEqual(expected);
      expect(resolved.sourceOperation).toBe('space.context');
    }
  });

  it('opens the detail a question needs, such as a trigger cron schedule', async () => {
    const { payloadStore, runtimeState, view } = await foldForTurn();
    const read = readPathContext(payloadStore, () => indexOf(runtimeState));
    const triggers = JSON.parse((await resolveMemoryPath(view.triggers!.open, read)).content) as {
      items: Array<{ name: string; recurrence: string }>;
      guidance: string;
    };
    expect(triggers.items[0]).toMatchObject({
      name: 'Nightly report',
      recurrence: '0 2 * * * (Europe/London)',
    });
    expect(triggers.guidance).toContain('A scheduled run reaches exactly');
  });

  it('persists the fold entry beside the run results, so the first call of the turn opens it', async () => {
    const { payloadStore, runtimeState, view } = await foldForTurn();
    const toolCallEntry = {
      ref: 'gs://bucket/out',
      stepId: 'call_1',
      operation: 'api.http.call',
      fields: ['data'],
    };
    mockGetSessionState.mockResolvedValue({
      runtimeState: {
        variables: {
          [TOOL_OUTPUT_INDEX_KEY]: { ref: { kind: 'inline', value: { call_1: toolCallEntry } } },
        },
        version: 4,
        updatedAtMs: 0,
      },
    });

    await persistAgentTurnToolSurface({} as never, TENANT, RUN, 'agent', runtimeState as never);

    const written = mockUpdateSessionState.mock.calls[0]?.[3] as {
      runtimeState: { variables: Record<string, unknown> };
    };
    const persisted = indexOf(written.runtimeState);
    expect(persisted?.['call_1']).toEqual(toolCallEntry);
    expect(persisted?.[SPACE_CONTEXT_OUTPUT_ID]).toEqual(
      indexOf(runtimeState)?.[SPACE_CONTEXT_OUTPUT_ID],
    );

    const read = readPathContext(payloadStore, () => persisted);
    const folders = JSON.parse((await resolveMemoryPath(view.hostFolders!.open, read)).content) as {
      items: Array<{ root: string; branchPrefix: string }>;
    };
    expect(folders.items[0]).toMatchObject({ root: '/Users/op/src/app', branchPrefix: 'aflow/' });
  });

  beforeEach(() => {
    mockGetSessionState.mockReset();
    mockUpdateSessionState.mockReset();
  });
});

describe('the block names every agent with its purpose line — Plan 352 S5 agent names', () => {
  // The exit asks "what agents and skills do you have and what is each for".
  // The answer must stand on the block alone, with no fold opened.
  it('names every agent of the space, the platform roles and the ones the operator made', async () => {
    const { view } = await foldForTurn();
    const platformNames = listPlatformRoles().map((entry) => {
      const meta = entry.definition['metadata'] as { name?: string };
      return meta.name ?? entry.systemRole;
    });

    expect(view.agents?.items.map((agent) => agent.name)).toEqual([
      ...platformNames,
      'Local PR Shepherd',
      'Release Notes',
      'Scratch',
    ]);
    expect(view.agents?.total).toBe(platformNames.length + CUSTOM_AGENTS.length);
    expect(platformNames).toContain('Workspace Agent');
  });

  it('gives each agent the first sentence of its stored description, cut at 12 words', async () => {
    const { view } = await foldForTurn();
    const byName = new Map(view.agents?.items.map((agent) => [agent.name, agent.purpose]));

    expect(byName.get('Local PR Shepherd')).toBe(
      'Watches the pull requests the loop opened and merges each one once…',
    );
    expect(byName.get('Release Notes')).toBe('Drafts the release notes.');
    expect(byName.get('Workspace Agent')).toBe(
      'Cybernetic entity Helmsman — the persistent, space-scoped agent that remembers, plans, activates skills…',
    );
    // An agent with no description is named, and no purpose is invented for it.
    expect(view.agents?.items.find((agent) => agent.name === 'Scratch')).toEqual({
      name: 'Scratch',
    });
  });

  it('draws every purpose line from the stored record, so no model wrote it', async () => {
    const { view, projected } = await foldForTurn();
    const stored = projected.agents!.items;

    view.agents!.items.forEach((agent, i) => {
      const record = stored[i]!;
      expect(agent.name).toBe(record.name);
      expect(agent.purpose).toBe(agentPurposeLine(record.description));
      if (agent.purpose) {
        const words = agent.purpose.replace(/…$/, '');
        expect(record.description?.replace(/\s+/g, ' '), agent.name).toContain(words);
      }
    });
  });

  it('answers what each agent is for from the block alone', async () => {
    const { view } = await foldForTurn();
    const rendered = JSON.stringify(view);
    for (const agent of view.agents!.items) {
      expect(rendered).toContain(JSON.stringify(agent.name));
      if (agent.purpose) expect(rendered).toContain(JSON.stringify(agent.purpose).slice(1, -1));
    }
  });

  it('opens the full agent detail in one call', async () => {
    const { payloadStore, runtimeState, view } = await foldForTurn();
    expect(view.agents?.open).toBe(`${SPACE_CONTEXT_FOLD_PATH}/agents`);
    const read = readPathContext(payloadStore, () => indexOf(runtimeState));
    const resolved = await resolveMemoryPath(view.agents!.open, read);
    const agents = JSON.parse(resolved.content) as {
      items: Array<{ name: string; slug: string; description?: string; target: unknown }>;
      guidance: string;
    };

    expect(resolved.sourceOperation).toBe('space.context');
    expect(agents.items.find((agent) => agent.name === 'Local PR Shepherd')).toEqual({
      name: 'Local PR Shepherd',
      slug: 'local-pr-shepherd',
      description: CUSTOM_AGENTS[0]!.description,
      target: { kind: 'custom-agent', agentId: CUSTOM_AGENTS[0]!.id },
    });
    expect(agents.items.find((agent) => agent.name === 'Workspace Agent')).toMatchObject({
      slug: 'cybernetic-helmsman',
      target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
    });
    expect(agents.guidance).toBe(AGENTS_GUIDANCE);
  });

  it('leaves the agents out of every other role, whose whole block is unchanged', async () => {
    const projected = projectSpaceContextForModel(fullContext(), 'runner');
    const runtimeState = emptyRuntimeState();
    const block = await spaceContextBlockForTurn({
      helmsman: false,
      payloadStore: createMemoryPayloadStore(),
      tenantId: TENANT,
      runtimeState: runtimeState as never,
      projected,
    });
    const { agents: _agents, ...before } = projected;
    expect(block).toEqual(before);
    expect(block).not.toHaveProperty('agents');
    expect(indexOf(runtimeState)).toBeNull();
  });

  it('names the agents in the Helmsman block', async () => {
    const block = await spaceContextBlockForTurn({
      helmsman: true,
      payloadStore: createMemoryPayloadStore(),
      tenantId: TENANT,
      runtimeState: emptyRuntimeState() as never,
      projected: projectSpaceContextForModel(fullContext(), 'helmsman'),
    });
    expect(SpaceContextViewSchema.parse(block).agents?.items.length).toBeGreaterThan(0);
  });
});

describe('agentPurposeLine', () => {
  it('keeps a short first sentence whole and drops the rest', () => {
    expect(agentPurposeLine('Files the invoices. Then it emails them.')).toBe(
      'Files the invoices.',
    );
  });

  it('keeps a description with no sentence end, up to 12 words', () => {
    expect(agentPurposeLine('  triages   inbound   mail ')).toBe('triages inbound mail');
  });

  it('has no line for an empty description', () => {
    expect(agentPurposeLine(undefined)).toBeUndefined();
    expect(agentPurposeLine('   ')).toBeUndefined();
  });

  it('marks a cut sentence and does not end it on a comma', () => {
    expect(
      agentPurposeLine('one two three four five six seven eight nine ten eleven, twelve thirteen'),
    ).toBe('one two three four five six seven eight nine ten eleven, twelve…');
    expect(agentPurposeLine('a b c d e f g h i j k l, m')).toBe('a b c d e f g h i j k l…');
  });
});

describe('a fold nobody could open is not sent', () => {
  it('sends the whole context when the store refuses the write', async () => {
    const payloadStore = {
      storeContentAddressed: () => Promise.reject(new Error('backend down')),
    } as unknown as PayloadStore;
    const runtimeState = emptyRuntimeState();
    const projected = projectSpaceContextForModel(fullContext(), 'helmsman');
    const block = await foldSpaceContextForTurn({
      payloadStore,
      tenantId: TENANT,
      runtimeState: runtimeState as never,
      projected,
    });
    expect(block).toBe(projected);
    expect(indexOf(runtimeState)).toBeNull();
  });

  it('sends the whole context when the turn has no payload store', async () => {
    const projected = projectSpaceContextForModel(fullContext(), 'runner');
    const block = await foldSpaceContextForTurn({
      payloadStore: undefined,
      tenantId: TENANT,
      runtimeState: emptyRuntimeState() as never,
      projected,
    });
    expect(block).toBe(projected);
  });
});
