/**
 * Where each context tier goes in the request. The stable tiers are system
 * messages before history. The volatile tier is the appended reminder of
 * Plan 352 §5.1: any change to a block before history makes the provider
 * reread all of history uncached, so the volatile tier is appended after the
 * newest message instead. It is one user-role message wrapped in
 * `<helmsman_attention>` tags, stored in history and never edited.
 */
import { contentHash, type AiConversationStateV1 } from '@aflow/schemas';

/**
 * Cache tiers, longest-lived first. `run_stable` is fixed within a run but
 * differs between runs, so keeping it out of `stable` is what lets a space's
 * context survive in the cache across runs.
 */
export const CONTEXT_CACHE_TIERS = ['stable', 'run_stable', 'volatile'] as const;
export type ContextCacheTier = (typeof CONTEXT_CACHE_TIERS)[number];

/** The tiers sent as system messages before history, in this order. */
const SYSTEM_CONTEXT_TIERS = ['stable', 'run_stable'] as const;

export interface ContextBlock {
  /** Context key (e.g., 'DiscoverableTools') */
  key: string;
  /** Resolved content (string or serializable object) */
  content: unknown;
  /** Defaults to `stable` — a block says so only when it is shorter-lived. */
  cacheHint?: ContextCacheTier;
}

/** The tag that marks an appended copy of the volatile tier in history. */
export const ATTENTION_UPDATE_TAG = 'helmsman_attention';

const ATTENTION_TAG_PATTERN = new RegExp(`<(/?)${ATTENTION_UPDATE_TAG}`, 'gi');

export type AttentionCopy = NonNullable<AiConversationStateV1['attentionCopy']>;

function renderContextBlockValue(content: unknown): string {
  // Compact: the only reader of this block is the model, and pretty
  // printing a real SpaceContext costs ~1,281 chars of pure indentation.
  return typeof content === 'string' ? content : '```json\n' + JSON.stringify(content) + '\n```';
}

/**
 * The text of each stable tier that has blocks, longest-lived first, one
 * system message each. Separate MESSAGES per tier, not regions of one:
 * Anthropic marks `cache_control` per system block, so a block containing
 * `runId` is invalidated in full and reordering inside it would buy nothing
 * there. Prefix-caching providers gain from the ordering alone, and splitting
 * serves both. The volatile tier is never among them (`nextAttentionUpdate`).
 */
export function renderSystemContextTiers(
  blocks: readonly ContextBlock[],
): Array<{ tier: (typeof SYSTEM_CONTEXT_TIERS)[number]; text: string }> {
  const tiers: Array<{ tier: (typeof SYSTEM_CONTEXT_TIERS)[number]; text: string }> = [];
  for (const tier of SYSTEM_CONTEXT_TIERS) {
    const parts = blocks
      .filter((block) => (block.cacheHint ?? 'stable') === tier)
      .map((block) => `### ${block.key}\n${renderContextBlockValue(block.content)}`);
    if (parts.length === 0) continue;
    const heading = tiers.length === 0 ? '## Context' : '## Context (continued)';
    tiers.push({ tier, text: `${heading}\n${parts.join('\n')}` });
  }
  return tiers;
}

/**
 * The item's text with any copy of the marking tag defused. The attention
 * block carries summaries models wrote, so a summary must not close the tag.
 */
function defuseAttentionTag(text: string): string {
  return text.replace(ATTENTION_TAG_PATTERN, '&lt;$1' + ATTENTION_UPDATE_TAG);
}

/**
 * What this turn appends of the volatile tier, measured against the last
 * stored copy. An item is one volatile block, keyed by its key. The first copy
 * holds every item, and each later copy holds only the items added, changed
 * or removed since the last one. A compaction may have taken the copies the
 * model read, so the first turn after one holds every item again.
 *
 * `text` is absent when the turn appends nothing: nothing changed, or the tier
 * is empty and no copy stands. `copy` is the record to store either way.
 */
export function nextAttentionUpdate(
  blocks: readonly ContextBlock[],
  last: AttentionCopy | undefined,
  compactionCount: number,
): { text?: string; copy: AttentionCopy | undefined } {
  const rendered = blocks
    .filter((block) => block.cacheHint === 'volatile')
    .map((block) => {
      const text = defuseAttentionTag(renderContextBlockValue(block.content));
      return { key: block.key, text, hash: contentHash(text) };
    });
  const copy: AttentionCopy = {
    compactionCount,
    items: rendered.map(({ key, hash }) => ({ key, hash })),
  };

  let lead: string;
  let sections: string[];
  if (last?.compactionCount !== compactionCount) {
    if (rendered.length === 0) return { copy: undefined };
    lead = 'The attention block as of this turn. It replaces every earlier copy.';
    sections = rendered.map((item) => `### ${item.key}\n${item.text}`);
  } else {
    const lastHashByKey = new Map(last.items.map((item) => [item.key, item.hash]));
    const currentKeys = new Set(rendered.map((item) => item.key));
    const changed = rendered.filter((item) => lastHashByKey.get(item.key) !== item.hash);
    const removed = last.items.filter((item) => !currentKeys.has(item.key));
    if (changed.length === 0 && removed.length === 0) return { copy: last };
    lead =
      'What changed in the attention block since its last copy. Every item not named here still reads as that copy shows it.';
    sections = [
      ...changed.map((item) => `### ${item.key}\n${item.text}`),
      ...removed.map((item) => `### ${item.key}\nNo longer present.`),
    ];
  }

  const text = [
    `<${ATTENTION_UPDATE_TAG}>`,
    lead,
    '',
    sections.join('\n\n'),
    `</${ATTENTION_UPDATE_TAG}>`,
  ].join('\n');
  return { text, copy };
}
