/**
 * The Strategy Desk's ids, paths and contracts, and the few decisions its run
 * makes without a model: whether a campaign is active, and whether a round's
 * strategist proposed anything to review. Nothing here names an instrument, a
 * setup or a direction. The strategy doc decides what to propose, and the
 * campaign's caps are the one bound a candidate's size meets.
 */
import type { WorkflowRunDecideRule } from '@aflow/schemas';
import { APPROVED_ID_PATTERN } from './dailyTradingCycleApproved.js';
import { bind } from './localPrShepherdWiring.js';
import { LENS_NAMES, LENS_VERDICTS, type DeskLens } from './strategyDeskTally.js';

export const STRATEGY_DESK_SLUG = 'strategy-desk';

/** The rounds one desk run may take: the budget of its propose-and-review loop. */
export const DESK_ROUNDS = 3;
export const DESK_ROUND_NUMBERS = Array.from({ length: DESK_ROUNDS }, (_, i) => i + 1);

export const FRAME_TASK_ID = 'frame';
export const READ_CAMPAIGN_TASK_ID = 'read-campaign';
export const READ_SET_TASK_ID = 'read-set';
export const WRITE_SET_TASK_ID = 'write-set';
export const WRITE_RECORD_TASK_ID = 'write-desk-record';
export const WRITE_MEMO_TASK_ID = 'write-memo';
export const WRITE_FOLDER_MEMO_TASK_ID = 'write-folder-memo';
export const SETTLE_TASK_ID = 'settle';
export const proposeTaskId = (round: number) => `propose-${String(round)}`;
export const countTaskId = (round: number) => `count-${String(round)}`;
export const roundTaskId = (round: number) => `round-${String(round)}`;
export const lensTaskId = (lens: DeskLens, round: number) =>
  `lens-${LENS_NAMES[lens]}-${String(round)}`;

const researchPath = (...rest: unknown[]) => ({
  $concat: ['/research/', bind('tradingDay'), ...rest],
});

/** The day's one set, at the path `approvedThesesPath` builds. */
export const SET_PATH = researchPath('/approved-theses.json');
/** One record per desk run. */
export const DESK_RECORD_PATH = researchPath('/desk-runs/', bind('deskRunId'), '.json');
export const MEMO_MEMORY_PATH = researchPath('/strategy-memo-', bind('deskRunId'), '.md');
export const MEMO_FOLDER_PATH = {
  $concat: ['research/', bind('tradingDay'), '/strategy-memo-', bind('deskRunId'), '.md'],
};

// ── The frame ─────────────────────────────────────────────────────────────

export const FRAME_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: 'state.campaignId == null' },
    decision: 'unframed',
    reason:
      'No Daily Trading Cycle campaign is active in this space. The campaign holds the caps every candidate is sized under, so the desk proposes nothing without one.',
  },
];

export const FRAME_OTHERWISE = {
  decision: 'desk',
  reason: 'A campaign is active, so the desk proposes, reviews and writes the day’s set.',
};

// ── The strategist's result ───────────────────────────────────────────────

const LEVEL = { type: 'number', exclusiveMinimum: 0 };
const PROSE = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });

export const CANDIDATE_SCHEMA = {
  type: 'object',
  required: [
    'candidateId',
    'instrument',
    'direction',
    'hypothesisId',
    'hypothesis',
    'entryLevel',
    'invalidationLevel',
    'confirmationLevel',
    'entryPlan',
    'sizePct',
    'horizonTradingDays',
    'evidence',
  ],
  additionalProperties: false,
  properties: {
    candidateId: {
      type: 'string',
      pattern: APPROVED_ID_PATTERN,
      description:
        'Kebab-case and unique in the day. Keep a candidate’s id when you revise it, and give a new candidate a new id.',
    },
    instrument: {
      type: 'string',
      pattern: '^[A-Z][A-Z.]{0,9}$',
      description: 'The ticker, as the market-data feed spells it.',
    },
    direction: { enum: ['long', 'short'] },
    hypothesisId: {
      type: 'string',
      pattern: '^[a-z0-9][a-z0-9-]{1,63}$',
      description:
        'The kebab-case label of the hypothesis this tests, as the strategy doc names it. Reuse a label to count a repeat test together.',
    },
    hypothesis: PROSE(8000),
    entryLevel: LEVEL,
    invalidationLevel: LEVEL,
    confirmationLevel: LEVEL,
    entryPlan: {
      ...PROSE(4000),
      description:
        'When and how the entry goes in, and what happens if its condition does not print in the session.',
    },
    sizePct: {
      type: 'number',
      exclusiveMinimum: 0,
      description:
        'The size you propose, as a percent of equity. The campaign’s maxPositionSizePct caps it.',
    },
    horizonTradingDays: { type: 'integer', minimum: 1 },
    evidence: {
      type: 'array',
      minItems: 1,
      maxItems: 40,
      items: {
        type: 'object',
        required: ['claim', 'source'],
        additionalProperties: false,
        properties: {
          claim: PROSE(8000),
          source: {
            ...PROSE(2000),
            description: 'The tool call or document the claim rests on, with its parameters.',
          },
        },
      },
    },
  },
};

export const STRATEGIST_RESULT_SCHEMA = {
  type: 'object',
  required: ['candidates', 'answers', 'memo'],
  additionalProperties: false,
  properties: {
    candidates: { type: 'array', maxItems: 40, items: CANDIDATE_SCHEMA },
    answers: {
      type: 'array',
      maxItems: 80,
      description:
        'One entry per finding of an earlier round you act on: the candidate, what the review said and what you changed. Empty in round 1.',
      items: {
        type: 'object',
        required: ['candidateId', 'finding', 'change'],
        additionalProperties: false,
        properties: {
          candidateId: { type: 'string', minLength: 1, maxLength: 64 },
          finding: PROSE(4000),
          change: PROSE(4000),
        },
      },
    },
    memo: { ...PROSE(60000), description: 'The research memo, in Markdown.' },
  },
};

/** The strategist's size meets the campaign's position cap, as the cycle's decide does. */
export const CANDIDATE_SIZE_CAP = {
  bindingId: 'candidate-size-cap',
  from: READ_CAMPAIGN_TASK_ID,
  binding: 'value:$.config_maxPositionSizePct',
  target: '$.candidates.items.sizePct.maximum',
};

// ── Whether a round's strategist proposed anything to review ──────────────

export const COUNT_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: 'state.candidateCount == null' },
    decision: 'strategist_failed',
    reason:
      'The strategist returned no result, so no lens runs this round. The round goes back to the strategist while the budget holds.',
  },
  {
    when: { expression: 'state.candidateCount == 0' },
    decision: 'no_candidates',
    reason:
      'The strategist proposed no candidate, so no lens runs this round. The round goes back to the strategist while the budget holds.',
  },
];

export const COUNT_OTHERWISE = {
  decision: 'review',
  reason: 'The strategist proposed candidates, so the lenses review them.',
};

// ── The lens results ──────────────────────────────────────────────────────

/** One lens's result: a verdict on each candidate it has a view on, with the reason. */
export function lensResultSchema(lens: DeskLens) {
  return {
    type: 'object',
    required: ['lens', 'verdicts', 'summary'],
    additionalProperties: false,
    properties: {
      lens: { const: lens },
      verdicts: {
        type: 'array',
        maxItems: 40,
        description:
          'A verdict on each candidate, named by its candidateId. A candidate you leave out counts as approved.',
        items: {
          type: 'object',
          required: ['candidateId', 'verdict', 'reason'],
          additionalProperties: false,
          properties: {
            candidateId: { type: 'string', pattern: APPROVED_ID_PATTERN },
            verdict: { enum: [...LENS_VERDICTS] },
            reason: {
              ...PROSE(8000),
              description:
                'Why, with the numbers you read. A rejection says what would change your verdict, because the strategist revises from it.',
            },
          },
        },
      },
      summary: PROSE(8000),
    },
  };
}
