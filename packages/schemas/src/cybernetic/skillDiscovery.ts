import { z } from 'zod';
import { estimateStringTokens } from '../runtime/tokenEstimate.js';
import {
  SkillUsageNextSchema,
  SkillUsageSchema,
  type SkillUsage,
} from '../operations/workflow/definition.js';

export const CapabilityPlacementSchema = z.enum(['always_on', 'on_demand', 'off']);
export type CapabilityPlacement = z.infer<typeof CapabilityPlacementSchema>;
export const INSTALLED_SKILLS_GUIDANCE =
  'Use catalog.skill.search to find installed skills by purpose. Only explicitly pinned summaries appear here. Fetch the selected skill’s invocation contract before starting it; readiness is checked at use time.';
/**
 * The skills guidance of the Helmsman's SpaceContext block, which names every
 * skill counted in `total` with its purpose line (Plan 352 S5).
 */
export const NAMED_SKILLS_GUIDANCE =
  'Every installed skill is named here with its purpose, and each pinned skill also carries its summary. The `open` path holds each skill’s slug, description and usage. Fetch the selected skill’s invocation contract with workflow.manage.get before starting it. Readiness is checked at use time.';

/** The skills guidance, led by a note when pinned summaries were left out for the budget. */
export function installedSkillsGuidance(omittedPinnedCount: number, base: string): string {
  return (
    (omittedPinnedCount
      ? `${String(omittedPinnedCount)} pinned skill summaries exceed the context budget after revisions; find them through search and move some to on demand in settings. `
      : '') + base
  );
}
export const SKILL_AWARENESS_TOKEN_BUDGET = 1500;
export const SKILL_SEARCH_TOKEN_BUDGET = 1800;
/**
 * What the Helmsman's pinned tools may spend on schemas. Settings refuse a
 * placement over it, and a turn whose pinned tier exceeds it throws.
 */
export const MAX_PINNED_SCHEMA_TOKENS = 16000;
/**
 * Room above the pinned ceiling that only promoted tools can spend. A full
 * pinned tier therefore cannot leave a promotion nowhere to land. Measured with
 * `estimateToolSchemaTokens` over the local edition's promotable operations:
 * the median costs 225 tokens and the largest, `compute.sandbox.exec`, 2,923.
 * The margin holds that largest one with a working set of about 20 median ones.
 * The rationale and the full measurement are in Plan 324.
 */
export const PROMOTED_SCHEMA_TOKEN_MARGIN = 8000;
/** The whole surface a Helmsman turn may carry, pinned and promoted together. */
export const MAX_CAPABILITY_SCHEMA_TOKENS = MAX_PINNED_SCHEMA_TOKENS + PROMOTED_SCHEMA_TOKEN_MARGIN;
/**
 * What the core MCP server tier may spend on schemas for an agent other than
 * the Helmsman. That tier is uncapped by count, so this is the only bound on
 * what it sends a provider. The Helmsman's core MCP tools are pinned and sit
 * under `MAX_PINNED_SCHEMA_TOKENS` instead. The budget is twice that ceiling,
 * sized before any MCP server was measured. The 63-tool host app server it was
 * meant for serves 136,808 bytes of definitions, about 34,000 tokens. It does
 * not fit, so that server must hold an everyday set in its core binding and
 * leave the rest to other bindings promoted on demand. The rationale is in
 * Plan 324 D8.
 */
export const MAX_CORE_MCP_SCHEMA_TOKENS = 2 * MAX_PINNED_SCHEMA_TOKENS;
export const CAPABILITY_AWARENESS_TOKEN_BUDGET = 1000;

const EMPTY_USAGE: SkillUsage = { whenToUse: [], whenNotToUse: [], next: [], pitfalls: [] };

/** A JSON column a driver handed back as text; anything unparsable is no value. */
function parseJsonText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

export const SkillDiscoveryEntrySchema = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  // A stored workflow whose usage block does not parse is still found; it is
  // found without the account it failed to give.
  usage: z.preprocess(parseJsonText, SkillUsageSchema).catch(EMPTY_USAGE),
  mode: z.enum(['optimization', 'process', 'project']),
  status: z.string(),
  origin: z.enum(['platform', 'space']),
  revision: z.number().int(),
});

/**
 * A skill's usage as search results and pinned summaries carry it: when to
 * pick it, when not, and what follows it. Its pitfalls are counted, not
 * carried — they apply once the skill is chosen, and the invocation view
 * returns them whole beside the input contracts they are about.
 */
export const SkillUsageSummarySchema = z.object({
  whenToUse: z.array(z.string()).optional(),
  whenNotToUse: z.array(z.string()).optional(),
  next: z.array(SkillUsageNextSchema).optional(),
  pitfallCount: z.number().int().optional(),
});
export type SkillUsageSummary = z.infer<typeof SkillUsageSummarySchema>;

export function skillUsageSummary(usage: SkillUsage | undefined): SkillUsageSummary | undefined {
  if (!usage) return undefined;
  const summary: SkillUsageSummary = {
    ...(usage.whenToUse.length ? { whenToUse: usage.whenToUse } : {}),
    ...(usage.whenNotToUse.length ? { whenNotToUse: usage.whenNotToUse } : {}),
    ...(usage.next.length ? { next: usage.next } : {}),
    ...(usage.pitfalls.length ? { pitfallCount: usage.pitfalls.length } : {}),
  };
  return Object.keys(summary).length ? summary : undefined;
}

/** One installed skill as its stored discovery record has it, with its usage as search carries it. */
export const SkillListEntrySchema = SkillDiscoveryEntrySchema.omit({
  revision: true,
  usage: true,
}).extend({
  usage: SkillUsageSummarySchema.optional(),
});
export type SkillListEntry = z.infer<typeof SkillListEntrySchema>;

export const SkillAwarenessEntrySchema = SkillListEntrySchema.extend({
  progress: z.string(),
});
export type SkillDiscoveryEntry = z.infer<typeof SkillDiscoveryEntrySchema>;
export const SkillSearchInputSchema = z.object({
  query: z
    .string()
    .default('')
    .describe('Find an installed skill by its purpose, name or slug. Empty browses the playbook.'),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(20).default(5),
});
export type SkillSearchInput = z.infer<typeof SkillSearchInputSchema>;
export const SkillDiscoveryReadinessSchema = z.object({
  canRun: z.boolean(),
  contractValid: z.boolean(),
  activationStatus: z.string(),
  missingCapabilities: z.array(z.string()),
  missingCapabilityCount: z.number().int().optional(),
});
export const SkillSearchOutputSchema = z.object({
  skills: z.array(
    SkillDiscoveryEntrySchema.extend({
      usage: SkillUsageSummarySchema.optional(),
      usageOmitted: z.boolean().optional(),
      placement: CapabilityPlacementSchema,
      descriptionOmitted: z.boolean().optional(),
      readiness: SkillDiscoveryReadinessSchema.optional(),
      suggestedInspectCall: z.object({
        operation: z.literal('workflow.manage.get'),
        input: z.object({ slug: z.string(), view: z.literal('invocation') }),
      }),
    }),
  ),
  total: z.number().int(),
  returned: z.number().int(),
  nextCursor: z.string().optional(),
  guidance: z.string(),
});

export function skillPlacement(
  slug: string,
  placements?: Readonly<Record<string, string>>,
): CapabilityPlacement {
  const value = placements?.[slug];
  return value === 'always_on' || value === 'off' ? value : 'on_demand';
}

export function skillListEntry(entry: SkillDiscoveryEntry): SkillListEntry {
  const usage = skillUsageSummary(entry.usage);
  return {
    slug: entry.slug,
    name: entry.name,
    description: entry.description,
    ...(usage ? { usage } : {}),
    mode: entry.mode,
    status: entry.status,
    origin: entry.origin,
  };
}

export function skillAwarenessEntry(entry: SkillDiscoveryEntry) {
  const listed = skillListEntry(entry);
  return {
    ...listed,
    progress: listed.usage?.pitfallCount
      ? 'Inspect before starting: the invocation view returns its input contracts and pitfalls.'
      : 'Inspect before starting; search returns the invocation call.',
  };
}

export function skillAwarenessTokens(entries: readonly SkillDiscoveryEntry[]): number {
  return estimateStringTokens(JSON.stringify(entries.map(skillAwarenessEntry)));
}
