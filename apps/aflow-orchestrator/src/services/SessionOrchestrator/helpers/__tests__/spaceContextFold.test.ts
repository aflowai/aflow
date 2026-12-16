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
  INSTALLED_SKILLS_GUIDANCE,
  NAMED_SKILLS_GUIDANCE,
  foldSpaceContextForModel,
  purposeLine,
  projectSpaceContextForModel,
  skillAwarenessEntry,
  skillListEntry,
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

const NO_USAGE = { whenToUse: [], whenNotToUse: [], next: [], pitfalls: [] };

function storedSkill(slug: string, name: string, description: string, usage = NO_USAGE) {
  return {
    slug,
    name,
    description,
    usage,
    mode: 'process' as const,
    status: 'approved',
    origin: 'space' as const,
    revision: 1,
  };
}

/** The installed skills of the space, as their `skill_discovery` rows store them. */
const INSTALLED_SKILLS = [
  storedSkill(
    'commission-change',
    'Commission Change',
    'Commissions the coding agent on the connected checkout to make one change and return the patch. Use it for any code edit.',
    {
      whenToUse: ['Fixing a bug in the repository'],
      whenNotToUse: ['Publishing the patch'],
      next: [{ skill: 'publish-local-changes', when: 'Once the patch is back' }],
      pitfalls: ['Never pass the patch text'],
    },
  ),
  storedSkill(
    'publish-local-changes',
    'Publish Local Changes',
    'Commits, scans and pushes the patch, then opens the pull request.',
  ),
  storedSkill('local-code-review', 'Local Code Review', 'Reads the range and reports findings.'),
  storedSkill('pr-shepherd', 'PR Shepherd', 'Watches open pull requests until they merge'),
  storedSkill('daily-digest', 'Daily Digest', 'Summarises the day.'),
  storedSkill('plan-board', 'Plan Board', 'Keeps the plan board current. It files new items.'),
];
const PINNED_SKILL = 'publish-local-changes';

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
      items: INSTALLED_SKILLS.map(skillListEntry),
      pinned: INSTALLED_SKILLS.filter((s) => s.slug === PINNED_SKILL).map(skillAwarenessEntry),
      total: INSTALLED_SKILLS.length,
      onDemandCount: INSTALLED_SKILLS.length - 1,
      pinnedTokens: 120,
      guidance: INSTALLED_SKILLS_GUIDANCE,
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

  it('names an unreachable MCP server with its cause', async () => {
    const context = fullContext();
    context.integrations!.items.push({
      sourceKind: 'mcp',
      integrationId: 'planner',
      bindingId: 'planner-default',
      name: 'Planner',
      status: 'unreachable',
      toolCount: 4,
      credentialStatus: 'ready',
      unreachable: {
        cause: 'connection_refused',
        detail: 'fetch failed: connect ECONNREFUSED 127.0.0.1:4100',
        at: '2026-12-16T08:00:00.000Z',
      },
    });
    const block = await foldSpaceContextForTurn({
      payloadStore: createMemoryPayloadStore(),
      tenantId: TENANT,
      runtimeState: emptyRuntimeState() as never,
      projected: projectSpaceContextForModel(context, 'helmsman'),
    });
    const view = SpaceContextViewSchema.parse(block);

    expect(view.integrations?.items).toContainEqual({
      name: 'Planner',
      sourceKind: 'mcp',
      status: 'unreachable',
      cause: 'connection refused',
    });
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
      'Fixing a bug in the repository',
      'Use it for any code edit',
      'local-code-review',
      INSTALLED_SKILLS_GUIDANCE,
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
      'skills',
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
    expect(paths.length).toBe(11);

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
      expect(agent.purpose).toBe(purposeLine(record.description));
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

  it('leaves the agents and skill lines out of every other role, whose whole block is unchanged', async () => {
    const projected = projectSpaceContextForModel(fullContext(), 'runner');
    const runtimeState = emptyRuntimeState();
    const block = await spaceContextBlockForTurn({
      helmsman: false,
      payloadStore: createMemoryPayloadStore(),
      tenantId: TENANT,
      runtimeState: runtimeState as never,
      projected,
    });
    const { agents: _agents, skills, ...rest } = projected;
    const { items: _items, ...pinnedOnly } = skills!;
    expect(block).toEqual({ ...rest, skills: pinnedOnly });
    expect(block).not.toHaveProperty('agents');
    expect(block).not.toHaveProperty('skills.items');
    // The keys keep their order, so the prompt bytes before S5 stay as they were.
    expect(Object.keys(block)).toEqual(Object.keys(projected).filter((key) => key !== 'agents'));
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

describe('the block names every installed skill with its purpose line — Plan 352 S5 skill names', () => {
  it('names every installed skill, one line each, whether or not it is pinned', async () => {
    const { view } = await foldForTurn();
    expect(view.skills?.items.map((skill) => skill.name)).toEqual(
      INSTALLED_SKILLS.map((skill) => skill.name),
    );
    expect(view.skills?.total).toBe(INSTALLED_SKILLS.length);
    for (const line of view.skills!.items) {
      expect(Object.keys(line).sort()).toEqual(['name', 'purpose']);
    }
  });

  it('gives each skill the first sentence of its stored description, cut at 12 words', async () => {
    const { view } = await foldForTurn();
    const byName = new Map(view.skills?.items.map((skill) => [skill.name, skill.purpose]));

    expect(byName.get('Commission Change')).toBe(
      'Commissions the coding agent on the connected checkout to make one change…',
    );
    expect(byName.get('Plan Board')).toBe('Keeps the plan board current.');
    expect(byName.get('PR Shepherd')).toBe('Watches open pull requests until they merge');
    view.skills!.items.forEach((line, i) => {
      const stored = INSTALLED_SKILLS[i]!;
      expect(line.purpose).toBe(purposeLine(stored.description));
      expect(stored.description).toContain(line.purpose!.replace(/…$/, ''));
    });
  });

  it('keeps the pinned summaries whole beside the named lines', async () => {
    const { view, projected } = await foldForTurn();
    expect(view.skills?.pinned).toEqual(projected.skills?.pinned);
    expect(view.skills?.pinned.map((skill) => skill.slug)).toEqual([PINNED_SKILL]);
    expect(view.skills?.onDemandCount).toBe(INSTALLED_SKILLS.length - 1);
    expect(view.skills?.guidance).toBe(NAMED_SKILLS_GUIDANCE);
  });

  it('keeps the pinned-overflow note ahead of the guidance', () => {
    const context = projectSpaceContextForModel(fullContext(), 'helmsman');
    context.skills = { ...context.skills!, truncated: true, omittedPinnedCount: 2 };
    const view = foldSpaceContextForModel(context);
    expect(view.skills?.guidance).toMatch(/^2 pinned skill summaries exceed the context budget/);
    expect(view.skills?.guidance.endsWith(NAMED_SKILLS_GUIDANCE)).toBe(true);
  });

  it('opens each skill’s slug, description and usage in one call', async () => {
    const { payloadStore, runtimeState, view } = await foldForTurn();
    expect(view.skills?.open).toBe(`${SPACE_CONTEXT_FOLD_PATH}/skills`);
    const read = readPathContext(payloadStore, () => indexOf(runtimeState));
    const resolved = await resolveMemoryPath(view.skills!.open, read);
    const skills = JSON.parse(resolved.content) as {
      items: Array<{ slug: string; name: string; description: string; usage?: unknown }>;
    };

    expect(resolved.sourceOperation).toBe('space.context');
    expect(skills.items.map((skill) => skill.slug)).toEqual(INSTALLED_SKILLS.map((s) => s.slug));
    expect(skills.items[0]).toEqual({
      slug: 'commission-change',
      name: 'Commission Change',
      description: INSTALLED_SKILLS[0]!.description,
      usage: {
        whenToUse: ['Fixing a bug in the repository'],
        whenNotToUse: ['Publishing the patch'],
        next: [{ skill: 'publish-local-changes', when: 'Once the patch is back' }],
        pitfallCount: 1,
      },
      mode: 'process',
      status: 'approved',
      origin: 'space',
    });
  });

  it('answers what agents and skills the space has, and what each is for, from the block alone', async () => {
    const { view } = await foldForTurn();
    const rendered = JSON.stringify(view);
    for (const line of [...view.agents!.items, ...view.skills!.items]) {
      expect(rendered).toContain(JSON.stringify(line.name));
      if (line.purpose) expect(rendered).toContain(JSON.stringify(line.purpose).slice(1, -1));
    }
    expect(view.skills?.items.every((line) => line.purpose)).toBe(true);
  });
});

describe('purposeLine', () => {
  it('keeps a short first sentence whole and drops the rest', () => {
    expect(purposeLine('Files the invoices. Then it emails them.')).toBe('Files the invoices.');
  });

  it('keeps a description with no sentence end, up to 12 words', () => {
    expect(purposeLine('  triages   inbound   mail ')).toBe('triages inbound mail');
  });

  it('has no line for an empty description', () => {
    expect(purposeLine(undefined)).toBeUndefined();
    expect(purposeLine('   ')).toBeUndefined();
  });

  it('marks a cut sentence and does not end it on a comma', () => {
    expect(
      purposeLine('one two three four five six seven eight nine ten eleven, twelve thirteen'),
    ).toBe('one two three four five six seven eight nine ten eleven, twelve…');
    expect(purposeLine('a b c d e f g h i j k l, m')).toBe('a b c d e f g h i j k l…');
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
