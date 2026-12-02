/**
 * The Daily Trading Cycle's campaign contract and the per-hypothesis table its
 * record step reports. The campaign holds what the operator sets: the window
 * the desk is judged over, the boundary rules that judge it, and the one hard
 * risk boundary, a cap per position and a cap on gross exposure. It holds no
 * strategy. What to trade lives in the strategy doc the agent owns
 * (`tradingStrategyDoc.ts`). Every field is frozen mid-campaign.
 */
import type { SkillCampaignContract } from '@aflow/schemas';
import { RESOLUTION_OUTCOMES } from './dailyTradingCycleSlots.js';

/** Rules between campaign fields, run over the whole config at campaign start. */
const CAMPAIGN_RULES = 'trading.campaign-rules';

/**
 * Campaign start moves every thesis doc of an earlier campaign or skill
 * version out of the live ledger, in one pass, and reports each move. The
 * ledger then holds the new campaign's docs alone.
 */
const THESIS_LEDGER_ARCHIVE_MIGRATION = 'trading.archive-thesis-ledger';

const PROBABILITY = { type: 'number', minimum: 0, maximum: 1 };
const PERCENT = { type: 'number', exclusiveMinimum: 0, maximum: 1000 };

/** The longest evaluation window a campaign may declare, in trading days. */
export const WINDOW_TRADING_DAYS_MAX = 60;

export const DAILY_TRADING_CYCLE_CAMPAIGN: SkillCampaignContract = {
  validatorRefs: [CAMPAIGN_RULES],
  startMigrations: [THESIS_LEDGER_ARCHIVE_MIGRATION],
  fields: {
    regimeName: {
      schema: {
        type: 'string',
        minLength: 3,
        maxLength: 64,
        pattern: '^[a-z0-9][a-z0-9-]*$',
      },
      identity: true,
      label: 'Regime name',
      description: 'Short slug naming this campaign (e.g. "paper-desk-2"). Identifies the campaign.',
    },
    maxPositionSizePct: {
      schema: PERCENT,
      mutable: false,
      label: 'Position cap (% of equity)',
      description:
        'The largest size one thesis may take, as a percent of equity. The decide contract refuses a thesis over it.',
    },
    maxGrossExposurePct: {
      schema: PERCENT,
      mutable: false,
      label: 'Gross exposure cap (% of equity)',
      description:
        'The largest gross exposure the account may project after a cycle’s orders, as a percent of equity. The decide contract refuses a projection over it.',
    },
    windowTradingDays: {
      schema: { type: 'integer', minimum: 5, maximum: WINDOW_TRADING_DAYS_MAX },
      mutable: false,
      label: 'Evaluation window (trading days)',
      description:
        'The pre-registered window this campaign is evaluated over. Layer-2 outcome metrics (benchmark-relative return, Sharpe, drawdown) are read only at the weekly checkpoint and at the window boundary — never daily.',
    },
    pooledSampleFloor: {
      schema: { type: 'integer', minimum: 1, maximum: 1000 },
      mutable: false,
      label: 'Pooled sample floor',
      description:
        'The fewest resolutions of filled entries (confirmed, falsified, expired or tactical_exit), pooled across every hypothesis, before the boundary reads a verdict. A window below it reads inconclusive. Declared at campaign start and never tuned mid-campaign.',
    },
    expectancyFloorR: {
      schema: { type: 'number', minimum: -10, maximum: 10 },
      mutable: false,
      label: 'Expectancy floor (R)',
      description:
        'The expectancy in R a hypothesis must reach at the boundary to count as earned. R is one filled thesis’s realized return over its risk at entry, the distance from entry to its falsification level. Expectancy is the mean R over the hypothesis’s filled resolutions.',
    },
    calibrationRule: {
      schema: {
        type: 'object',
        required: ['low', 'medium', 'high', 'maxGap'],
        additionalProperties: false,
        properties: {
          low: PROBABILITY,
          medium: PROBABILITY,
          high: PROBABILITY,
          maxGap: PROBABILITY,
        },
      },
      mutable: false,
      label: 'Calibration rule',
      description:
        'The hit rate each stated confidence claims (low, medium, high, rising) and the largest gap allowed at the boundary between that claim and the confirmed share of its filled criteria resolutions (confirmed, falsified or expired). An entry_failed or tactical_exit resolution is no calibration point.',
    },
  },
};

/** The one sentence every trading prompt quotes about limits, so the rule lives here alone. */
export const HARD_BOUNDARY_RULE =
  'The campaign sets the one hard risk boundary: maxPositionSizePct of equity per thesis and maxGrossExposurePct of projected gross exposure. The contracts refuse a size or a projection over either. No other rule caps a size, a count or an exposure.';

const COUNT = { type: 'integer', minimum: 0 };

const ARM_ROW_SCHEMA = {
  type: 'object',
  required: ['hypothesisId', 'opened', 'open', 'resolved'],
  additionalProperties: false,
  properties: {
    hypothesisId: { type: 'string' },
    opened: {
      ...COUNT,
      description: 'Theses of this hypothesis in the ledger: open plus resolved.',
    },
    open: {
      ...COUNT,
      description: 'Theses of this hypothesis with an open doc and no resolved doc.',
    },
    resolved: {
      type: 'object',
      required: [...RESOLUTION_OUTCOMES],
      additionalProperties: false,
      properties: Object.fromEntries(RESOLUTION_OUTCOMES.map((outcome) => [outcome, COUNT])),
    },
  },
};

/**
 * One row per hypothesis label the campaign's thesis docs name, counted over
 * the open and resolved thesis docs whose `regimeName` is this campaign's. The
 * labels are the strategist's, so no campaign field lists them, and a
 * registered validator refuses any row the ledger does not give.
 */
export const ARM_TABLE_SCHEMA = {
  type: ['object', 'null'],
  required: ['regimeName', 'arms'],
  additionalProperties: false,
  description:
    'The per-hypothesis table on after_close, null on every other slot. One row per hypothesisId the campaign’s thesis docs name, counted after this cycle’s writes. The contract refuses a row the ledger does not give.',
  properties: {
    regimeName: { type: 'string' },
    arms: { type: 'array', items: ARM_ROW_SCHEMA },
  },
};

const isAfterClose = {
  required: ['cycleDoc'],
  properties: { cycleDoc: { required: ['slot'], properties: { slot: { const: 'after_close' } } } },
};

/** The after_close record reports the table, in its output and its snapshot. */
export const RECORD_ARM_TABLE_RULES = [
  {
    if: isAfterClose,
    then: {
      properties: {
        armTable: { type: 'object' },
        snapshotDoc: { properties: { armTable: { type: 'object' } } },
      },
    },
    else: {
      properties: {
        armTable: { type: 'null' },
        snapshotDoc: { properties: { armTable: { type: 'null' } } },
      },
    },
  },
];

/**
 * The record contract's binding to the campaign: the table names the
 * campaign's regime. trading.arm-table refuses, on every slot, a thesis doc
 * without its thesisId, regimeName or hypothesisId, and on after_close any row
 * the ledger does not give.
 */
export const RECORD_ARM_BINDINGS = [
  {
    bindingId: 'arm-table-regime-pin',
    from: '$campaign',
    binding: 'value:$.regimeName',
    target: '$.armTable.regimeName.const',
  },
];

/** decide's hard risk boundary, pinned from the campaign the cycle runs under. */
export const DECIDE_CAP_BINDINGS = [
  {
    bindingId: 'position-size-cap',
    from: '$campaign',
    binding: 'value:$.maxPositionSizePct',
    target: '$.theses.items.sizePct.maximum',
  },
  {
    bindingId: 'gross-exposure-cap',
    from: '$campaign',
    binding: 'value:$.maxGrossExposurePct',
    target: '$.projectedGrossExposurePct.maximum',
  },
];
