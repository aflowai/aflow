import { bind } from './localPrShepherdWiring.js';
import {
  ADVISORY_SEVERITIES,
  BLOCKING_SEVERITIES,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  RESOLVING_STATUSES,
} from './strategyDeskReview.js';

export const STRATEGY_DESK_SLUG = 'strategy-desk';
export const DESK_RUN_TASK_ID = 'desk-run';
export const WRITE_SET_TASK_ID = 'write-set';
export const SET_PATH = { $concat: ['/research/', bind('tradingDay'), '/approved-theses.json'] };
const text = { type: 'string', minLength: 1 };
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
    candidateId: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{2,63}$' },
    instrument: text,
    direction: { enum: ['long', 'short'] },
    hypothesisId: text,
    hypothesis: text,
    entryLevel: { type: 'number', exclusiveMinimum: 0 },
    invalidationLevel: { type: 'number', exclusiveMinimum: 0 },
    confirmationLevel: { type: 'number', exclusiveMinimum: 0 },
    entryPlan: text,
    sizePct: { type: 'number', exclusiveMinimum: 0 },
    horizonTradingDays: { type: 'integer', minimum: 1 },
    evidence: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['claim', 'source'],
        additionalProperties: false,
        properties: { claim: text, source: text },
      },
    },
  },
};
/** The desk-run validator: no returned candidate carries an unresolved blocking finding. */
export const DESK_APPROVAL_VALIDATOR_REF = 'trading.desk-approval' as const;

export const DESK_RESULT_SCHEMA = {
  type: 'object',
  required: ['candidates', 'findings', 'memo'],
  additionalProperties: false,
  properties: {
    candidates: { type: 'array', items: CANDIDATE_SCHEMA },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['candidateId', 'lens', 'severity', 'status', 'finding', 'resolution'],
        additionalProperties: false,
        properties: {
          candidateId: text,
          lens: text,
          severity: {
            enum: [...FINDING_SEVERITIES],
            description: `${BLOCKING_SEVERITIES.join(' and ')} block approval until resolved. ${ADVISORY_SEVERITIES.join(' and ')} are advisory.`,
          },
          status: {
            enum: [...FINDING_STATUSES],
            description:
              'revised: the candidate changed to meet the finding. answered: evidence shows the finding does not apply. skipped: an advisory finding passed with one line. open: unresolved.',
          },
          finding: text,
          resolution: {
            ...text,
            description: 'What resolved the finding, or the one line that skips an advisory one.',
          },
        },
        // A blocking finding is never skipped.
        if: { properties: { severity: { enum: [...BLOCKING_SEVERITIES] } } },
        then: { properties: { status: { enum: ['open', ...RESOLVING_STATUSES] } } },
      },
    },
    memo: text,
  },
};
