import { z } from 'zod';
import {
  SpaceContextAutonomySectionSchema,
  SpaceContextNavigationSchema,
  SpaceContextSchema,
  SpaceContextSkillsSectionSchema,
  type SpaceContext,
} from './spaceContext.js';
import { installedSkillsGuidance, NAMED_SKILLS_GUIDANCE } from '../cybernetic/skillDiscovery.js';
import { MCP_UNREACHABLE_CAUSE_LABELS } from '../integrations/mcpReachability.js';

// ============================================================================
// The folded SpaceContext (Plan 352 S5)
// ============================================================================

/**
 * The `_tool_outputs` key the full space context is stored under, so its fold
 * opens through the same `/run/outputs` path a stored tool result does.
 */
export const SPACE_CONTEXT_OUTPUT_ID = 'space-context';

/** The operation the `_tool_outputs` entry names, as a listing of `/run/outputs` shows it. */
export const SPACE_CONTEXT_OUTPUT_OPERATION = 'space.context';

/** Where the full space context reads back. */
export const SPACE_CONTEXT_FOLD_PATH = `/run/outputs/${SPACE_CONTEXT_OUTPUT_ID}`;

/** The `open` path of one folded section, a JSON pointer into the stored context. */
export function spaceContextFoldPath(...segments: string[]): string {
  return [SPACE_CONTEXT_FOLD_PATH, ...segments].join('/');
}

export const SPACE_CONTEXT_OPEN_GUIDANCE =
  'This block names what the space holds and the state of each. Each `open` path holds that ' +
  "section's full detail and guidance. memory.store.get { path: <open>, view: 'content' } reads it " +
  'in one call, and memory.run_output.get reads it the same way. Nothing is left out, only folded.';

export const INTEGRATIONS_CALLABLE_GUIDANCE =
  'Only items with status="bound" are callable today — items with status="needs_credentials" ' +
  'or "disabled" need the operator to enter a credential or turn them on. ' +
  '"unreachable": its last call failed, for the cause given.';

export const HOST_FOLDERS_REACH_GUIDANCE =
  'A folder not listed here is not reachable — asking for one is refused rather than resolved.';

export const TRIGGERS_SURFACED_GUIDANCE =
  'Everything armed to start work in this space without anybody asking — a clock, or an ' +
  'inbound call somebody else makes. Say so unprompted when the operator asks what happens ' +
  'here, and check this before offering to set up something that already runs. The ' +
  'current-time note at the end of the turn says when each one next fires and last fired. ' +
  '`agent.schedule.get` reads one in full. `agent.schedule.delete` stops a scheduled one, and ' +
  '`api.webhook.delete` stops an event one.';

export const COMPUTE_CALLABLE_GUIDANCE =
  'To execute code use compute.sandbox.exec (promote it via catalog.tool.promote if it is not ' +
  'already in your toolbox — a planner usually delegates code work to a Runner skill instead).';

export const APPLETS_START_GUIDANCE =
  'Start one with ui.applet.instantiate {artifactId}. Its live instances and their actions ' +
  'surface automatically.';

/** How many words of an agent's or a skill's description its purpose line keeps. */
export const PURPOSE_LINE_WORDS = 12;

/**
 * An agent's or a skill's purpose line: the first sentence of its stored
 * description, cut at {@link PURPOSE_LINE_WORDS} words. Derived, never
 * written, so the line says what the record holds and nothing a model chose.
 * A mark with no letter or digit, such as a dash, is not counted as a word.
 */
export function purposeLine(description: string | undefined): string | undefined {
  const text = description?.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const sentenceEnd = text.search(/[.!?](\s|$)/);
  const sentence = sentenceEnd === -1 ? text : text.slice(0, sentenceEnd + 1);
  const tokens = sentence.split(' ');
  let words = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (/[\p{L}\p{N}]/u.test(tokens[i] ?? '')) words++;
    if (words === PURPOSE_LINE_WORDS && i < tokens.length - 1) {
      return `${tokens
        .slice(0, i + 1)
        .join(' ')
        .replace(/[,;:]$/, '')}…`;
    }
  }
  return sentence;
}

const OpenPathSchema = z.string().startsWith(SPACE_CONTEXT_FOLD_PATH);

/** One named line: an agent or a skill with its {@link purposeLine}. */
const PurposeLineItemSchema = z.object({ name: z.string(), purpose: z.string().optional() });

function namedLine(name: string, description: string | undefined) {
  const purpose = purposeLine(description);
  return { name, ...(purpose ? { purpose } : {}) };
}

export const SpaceContextViewSchema = z.object({
  version: z.literal(1),
  space: SpaceContextSchema.shape.space,
  open: z.string(),
  memories: z
    .object({
      roots: z.array(
        z.object({ path: z.string(), name: z.string(), description: z.string().optional() }),
      ),
      totalDocuments: z.number().int().nonnegative(),
      totalDirectories: z.number().int().nonnegative(),
      truncated: z.boolean().optional(),
      memoryMap: z
        .object({
          path: z.literal('/index.md'),
          entries: z.number().int().nonnegative(),
          open: OpenPathSchema,
        })
        .optional(),
      open: OpenPathSchema,
    })
    .optional(),
  integrations: z
    .object({
      items: z.array(
        z.object({
          name: z.string(),
          sourceKind: z.enum(['api', 'mcp']),
          status: z.enum(['bound', 'unreachable', 'needs_credentials', 'disabled']),
          /** The cause, in words, of an `unreachable` item. */
          cause: z.string().optional(),
        }),
      ),
      total: z.number().int().nonnegative(),
      definitionOnlyCount: z.number().int().nonnegative(),
      truncated: z.boolean().optional(),
      guidance: z.string(),
      open: OpenPathSchema,
    })
    .optional(),
  repositories: z
    .object({
      repos: z.array(z.string()),
      total: z.number().int().nonnegative(),
      truncated: z.boolean().optional(),
      guidance: z.string(),
      open: OpenPathSchema,
    })
    .optional(),
  hostFolders: z
    .object({
      items: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          access: z.enum(['read', 'read_write']),
          /** How many MCP servers run in the folder. Their names and tools are folded. */
          mcpServers: z.number().int().positive().optional(),
        }),
      ),
      /** Ids of the harnesses some running machine has installed. */
      harnesses: z.array(z.string()),
      preferredHarness: z.string().optional(),
      total: z.number().int().nonnegative(),
      truncated: z.boolean().optional(),
      guidance: z.string(),
      open: OpenPathSchema,
    })
    .optional(),
  triggers: z
    .object({
      items: z.array(
        z.object({ name: z.string(), kind: z.enum(['schedule', 'webhook']), target: z.string() }),
      ),
      total: z.number().int().nonnegative(),
      truncated: z.boolean().optional(),
      guidance: z.string(),
      open: OpenPathSchema,
    })
    .optional(),
  compute: z
    .object({
      sandbox: z.literal('available'),
      networkEgress: z.enum(['blocked', 'allowlist']),
      guidance: z.string(),
      open: OpenPathSchema,
    })
    .optional(),
  agents: z
    .object({
      items: z.array(PurposeLineItemSchema),
      total: z.number().int().nonnegative(),
      open: OpenPathSchema,
    })
    .optional(),
  skills: SpaceContextSkillsSectionSchema.omit({ items: true })
    .extend({ items: z.array(PurposeLineItemSchema), open: OpenPathSchema })
    .optional(),
  applets: z
    .object({
      installed: z.array(z.object({ name: z.string(), artifactId: z.string() })),
      total: z.number().int().nonnegative(),
      truncated: z.boolean().optional(),
      guidance: z.string(),
      open: OpenPathSchema,
    })
    .optional(),
  autonomy: SpaceContextAutonomySectionSchema.optional(),
  store: z
    .object({
      updatesAvailable: z.array(
        z.object({
          name: z.string(),
          installedVersion: z.number().int(),
          catalogVersion: z.number().int(),
        }),
      ),
      followed: z.array(
        z.object({
          name: z.string(),
          outcome: z.enum(['applied', 'customized', 'failed']),
          toVersion: z.number().int(),
          reconcile: z.array(z.string()).optional(),
        }),
      ),
      truncated: z.boolean().optional(),
      open: OpenPathSchema,
    })
    .optional(),
  navigation: SpaceContextNavigationSchema.optional(),
});
export type SpaceContextView = z.infer<typeof SpaceContextViewSchema>;

/**
 * The SpaceContext block an agent reads: names and the one-line state each
 * needs to route, with every other detail folded behind an `open` path into
 * the stored context. Space, rules, pinned skill summaries, autonomy and
 * navigation stay whole because they govern every turn. A guidance line stays
 * where it says what is callable or what waits on the operator. Each agent and
 * each skill is named with its purpose line, so the agent can say what each is
 * for without opening a fold.
 *
 * `context` is the model-facing projection, and the caller stores that same
 * object at {@link SPACE_CONTEXT_FOLD_PATH}, so every `open` path resolves.
 */
export function foldSpaceContextForModel(context: SpaceContext): SpaceContextView {
  const view: SpaceContextView = {
    version: context.version,
    space: context.space,
    open: SPACE_CONTEXT_OPEN_GUIDANCE,
  };

  if (context.memories) {
    const memories = context.memories;
    view.memories = {
      roots: memories.rootDirectories,
      totalDocuments: memories.totalDocuments,
      totalDirectories: memories.totalDirectories,
      ...(memories.truncated ? { truncated: true } : {}),
      ...(memories.indexNote
        ? {
            memoryMap: {
              path: memories.indexNote.path,
              entries: memories.indexNote.entries.length,
              open: spaceContextFoldPath('memories', 'indexNote'),
            },
          }
        : {}),
      open: spaceContextFoldPath('memories'),
    };
  }

  if (context.integrations) {
    const integrations = context.integrations;
    view.integrations = {
      items: integrations.items.map(({ name, sourceKind, status, unreachable }) => ({
        name,
        sourceKind,
        status,
        ...(status === 'unreachable' && unreachable
          ? { cause: MCP_UNREACHABLE_CAUSE_LABELS[unreachable.cause] }
          : {}),
      })),
      total: integrations.total,
      definitionOnlyCount: integrations.definitionOnlyCount,
      ...(integrations.truncated ? { truncated: true } : {}),
      guidance: INTEGRATIONS_CALLABLE_GUIDANCE,
      open: spaceContextFoldPath('integrations'),
    };
  }

  if (context.repositories) {
    const repositories = context.repositories;
    // The whole guidance stays: it says which value a coding skill takes.
    view.repositories = {
      repos: repositories.items.map((item) => item.repo),
      total: repositories.total,
      ...(repositories.truncated ? { truncated: true } : {}),
      guidance: repositories.guidance,
      open: spaceContextFoldPath('repositories'),
    };
  }

  if (context.hostFolders) {
    const folders = context.hostFolders;
    view.hostFolders = {
      items: folders.items.map((folder) => ({
        id: folder.id,
        label: folder.label,
        access: folder.access,
        ...(folder.mcpServers && folder.mcpServers.length > 0
          ? { mcpServers: folder.mcpServers.length }
          : {}),
      })),
      harnesses: folders.harnesses.filter((h) => h.installed).map((h) => h.id),
      ...(folders.preferredHarness !== undefined
        ? { preferredHarness: folders.preferredHarness }
        : {}),
      total: folders.total,
      ...(folders.truncated ? { truncated: true } : {}),
      guidance: HOST_FOLDERS_REACH_GUIDANCE,
      open: spaceContextFoldPath('hostFolders'),
    };
  }

  if (context.triggers) {
    const triggers = context.triggers;
    view.triggers = {
      items: triggers.items.map(({ name, kind, target }) => ({ name, kind, target })),
      total: triggers.total,
      ...(triggers.truncated ? { truncated: true } : {}),
      guidance: TRIGGERS_SURFACED_GUIDANCE,
      open: spaceContextFoldPath('triggers'),
    };
  }

  if (context.compute) {
    view.compute = {
      sandbox: 'available',
      networkEgress: context.compute.networkEgress,
      guidance: COMPUTE_CALLABLE_GUIDANCE,
      open: spaceContextFoldPath('compute'),
    };
  }

  if (context.agents) {
    const agents = context.agents;
    view.agents = {
      items: agents.items.map(({ name, description }) => namedLine(name, description)),
      total: agents.total,
      open: spaceContextFoldPath('agents'),
    };
  }

  if (context.skills) {
    // The pinned summaries stay whole beside the named lines, because they govern every turn.
    const { items, ...skills } = context.skills;
    view.skills = {
      items: (items ?? []).map(({ name, description }) => namedLine(name, description)),
      ...skills,
      guidance: installedSkillsGuidance(skills.omittedPinnedCount ?? 0, NAMED_SKILLS_GUIDANCE),
      open: spaceContextFoldPath('skills'),
    };
  }

  if (context.applets) {
    const applets = context.applets;
    view.applets = {
      installed: applets.installed.map(({ name, artifactId }) => ({ name, artifactId })),
      total: applets.total,
      ...(applets.truncated ? { truncated: true } : {}),
      guidance: APPLETS_START_GUIDANCE,
      open: spaceContextFoldPath('applets'),
    };
  }

  if (context.autonomy) view.autonomy = context.autonomy;

  if (context.store) {
    const store = context.store;
    view.store = {
      updatesAvailable: store.updatesAvailable.map(
        ({ name, installedVersion, catalogVersion }) => ({
          name,
          installedVersion,
          catalogVersion,
        }),
      ),
      followed: store.followed.map(({ name, outcome, toVersion, reconcile }) => ({
        name,
        outcome,
        toVersion,
        ...(reconcile.length > 0 ? { reconcile } : {}),
      })),
      ...(store.truncated ? { truncated: true } : {}),
      open: spaceContextFoldPath('store'),
    };
  }

  if (context.navigation) view.navigation = context.navigation;

  return view;
}
