/**
 * The desk's strategy is a document, not code. The agent owns it: every desk
 * run reads it first, and the Trading Reflection rewrites it after each close,
 * so the next desk run proposes from what the last day taught. The bundle
 * seeds the version below only where the space holds none, and never
 * overwrites the agent's rewrite.
 *
 * This module also holds the tools the desk's agents call on demand. Any
 * symbol, any timeframe and any history depth the feed carries is one tool
 * call away, so no code decides which data a strategy may read.
 */
import { bind, ctx, type SKIP } from './localPrShepherdWiring.js';

export const STRATEGY_DOC_PATH = '/strategy/strategy.md';

/** Where the reflection keeps the version it replaced, one per trading day. */
export const STRATEGY_HISTORY_PATH_TEMPLATE = '/strategy/history/{tradingDay}.md';

/** The history path of one trading day, as a template part. */
export const STRATEGY_HISTORY_PATH = {
  $concat: ['/strategy/history/', bind('tradingDay'), '.md'],
};

/**
 * The storage ceiling of one rewrite. A result over it fails the analyst's
 * output schema, and the journal entry in the same result goes with it.
 */
export const STRATEGY_DOC_MAX_CHARS = 60_000;

/**
 * The doc is rewritten every trading day, so the rewrite bounds it, or it
 * grows past the ceiling within a campaign or two. The target leaves the
 * ceiling a margin three times the doc. The journal and the strategy
 * history keep every older line the upkeep drops.
 */
export const STRATEGY_DOC_TARGET_CHARS = 20_000;
export const STRATEGY_CHANGE_LOG_LINES_KEPT = 10;
export const STRATEGY_RESOLUTIONS_KEPT_PER_HYPOTHESIS = 5;

/** How every rewrite keeps the doc bounded. The seed and the analyst prompt both state it. */
export const STRATEGY_DOC_UPKEEP = `Keep the doc under ${String(STRATEGY_DOC_TARGET_CHARS)} characters. Under each hypothesis, keep its tally of resolutions by outcome and its ${String(STRATEGY_RESOLUTIONS_KEPT_PER_HYPOTHESIS)} latest resolutions, one line each. Fold every older resolution into the tally. Keep the ${String(STRATEGY_CHANGE_LOG_LINES_KEPT)} latest change-log lines, and fold every older line into one summary line above them. Drop a hypothesis the campaign no longer tests, and keep one line that says what its record showed. The journal and ${STRATEGY_HISTORY_PATH_TEMPLATE} keep every line the upkeep drops.`;

export const SEED_STRATEGY_DOC = `# Strategy

This document is the desk's strategy. The desk owns it. Every Strategy Desk run reads it before it proposes, and the Trading Reflection rewrites it after each close from what the day taught. Nothing in the skill code decides what to trade. This document does, and the evidence changes it.

## Status

Seed version. No hypothesis below has a resolved sample behind it. Treat every line as a starting guess to test, and rewrite any line the ledger contradicts.

## What we trade

- The campaign's universe is the tradeable set for this campaign. Propose only its members.
- Long and short.
- Horizons within the campaign's horizon bounds. Choose the horizon the setup needs.

## How we look for trades

- Read the data a setup needs before you propose it: daily bars over the depth it needs, intraday bars of the session, snapshots, news and the market calendar. Any symbol the feed carries may inform a setup, but only a universe member is proposed.
- Look past the index ETFs in the universe. Its single names with news, earnings, unusual volume or a clean level may carry a cleaner setup.
- Prefer setups whose entry, invalidation and confirmation are price levels a later cycle can check on observed prices.
- An entry condition that may never print leaves the day with no trade. Say what the desk does if it does not print.

## Hypotheses under test

Name each candidate's hypothesis with a short kebab-case label. Reuse a label when you test the same idea again, so the ledger counts its resolutions together.

- None tested yet.

## What the record says

- Nothing resolved yet.

## Open questions

- Which setups resolve confirmed more often than falsified on this account?
- Which horizons fit the setups we find?

## Upkeep

${STRATEGY_DOC_UPKEEP}

## Change log

- Seed version.
`;

/**
 * The bundle's seed of the strategy doc. `skip` writes it only where the
 * space holds no doc at the path, so an update never replaces a rewrite.
 */
export const STRATEGY_DOC_SEED = {
  path: STRATEGY_DOC_PATH,
  content: SEED_STRATEGY_DOC,
  docType: 'markdown' as const,
  description:
    "The desk's strategy. Every Strategy Desk run reads it, and the Trading Reflection rewrites it after each close.",
  seedPolicy: 'skip' as const,
};

export const READ_STRATEGY_TASK_ID = 'read-strategy';

/**
 * The strategy doc as it stands. The read is optional: a store that does not
 * answer leaves the agent with no doc, and its prompt says what to do then.
 */
export function readStrategyTask(args: {
  dependsOn: string[];
  when?: { expression: string; onMissingRef: typeof SKIP };
}) {
  return {
    taskId: READ_STRATEGY_TASK_ID,
    name: 'Read the strategy',
    goal: `Read the strategy doc at ${STRATEGY_DOC_PATH}. The agent owns it, and the reflection rewrites it after each close. No doc reads as absent.`,
    type: 'operation' as const,
    operation: 'memory.store.get',
    dependsOn: args.dependsOn,
    ...(args.when ? { when: args.when } : {}),
    optional: true,
    retryability: 'safe' as const,
    context: ctx('memory.store.get'),
    inputTemplate: { target: { path: STRATEGY_DOC_PATH }, view: 'content', ifMissing: 'absent' },
    outputProjection: {
      path: { path: 'stat.path', onMissing: 'null' as const },
      content: { path: 'data', onMissing: 'null' as const },
    },
  };
}

// ── The tools the desk's agents call ─────────────────────────────────────

/** Every market-data endpoint the bundle defines: snapshots, bars at any timeframe, and news. */
export const MARKET_DATA_TOOL_NAMES = [
  'get_v2_stocks_snapshots',
  'get_v2_stocks_symbol_snapshot',
  'get_v2_stocks_bars',
  'get_v2_stocks_symbol_bars',
  'get_v1beta1_news',
] as const;

/** The account reads: the clock, the market calendar, the account, its positions and its orders. */
export const ACCOUNT_READ_TOOL_NAMES = [
  'get_clock',
  'get_calendar',
  'get_account',
  'get_positions',
  'get_orders',
  'get_orders_order_id',
  'get_account_portfolio_history',
  'get_account_activities',
] as const;

const integration = (integrationId: string, toolNames: readonly string[]) => ({
  capabilityId: `${integrationId}-default`,
  binding: { kind: 'binding' as const, bindingId: `${integrationId}-default` },
  sourceKind: 'api' as const,
  integrationId,
  toolNames: toolNames.map((toolName) => ({ toolName })),
  allTools: false,
});

export const MARKET_DATA_INTEGRATION = integration('alpaca-market-data', MARKET_DATA_TOOL_NAMES);
export const ACCOUNT_READ_INTEGRATION = integration('alpaca-account-read', ACCOUNT_READ_TOOL_NAMES);

/**
 * The context of a desk agent: market data, account reads and memory reads,
 * each called on demand. It writes nothing. The desk writes through its own
 * operation tasks.
 */
export const DESK_AGENT_CONTEXT = {
  strategy: 'scoped' as const,
  contextPolicy: 'pinned' as const,
  learnings: 'none' as const,
  capabilities: {
    operations: ['memory.store.query', 'memory.store.get'],
    integrations: [MARKET_DATA_INTEGRATION, ACCOUNT_READ_INTEGRATION],
  },
};

/** Where an agent finds the ledger it learns from, one path a line. */
export const LEDGER_MAP = `The ledger is in memory. Read it with your memory tools:
- \`/portfolio/theses/open/\` and \`/portfolio/theses/resolved/\` — every thesis, with its criteria, its levels and how it resolved.
- \`/portfolio/theses/cycles/\` — one doc per cycle: what it opened and resolved, and why.
- \`/research/journal/\` — the reflection's entry for each closed day.
- \`/research/{tradingDay}/\` — each day's approved set, findings and memo.
- \`/strategy/history/\` — each earlier version of the strategy, one per trading day the reflection rewrote it.
- \`/research/notes/\` and \`/portfolio/notes/\` — the operator's notes.`;
