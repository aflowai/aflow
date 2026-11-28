/**
 * The constants and contracts of the ML Analysis skill: its budget, where its
 * records live in memory, the environment its harness rounds declare, and the
 * shapes each part of the loop hands the next.
 */

export const ML_ANALYSIS_SLUG = 'ml-analysis';

/** Every record a run leaves lives under its run id here. */
export const ML_ANALYSIS_RUNS_PREFIX = `/workflows/${ML_ANALYSIS_SLUG}/runs/`;

/** The most rounds the graph holds. A run's `maxRounds` picks how many of them it may spend. */
export const ML_ANALYSIS_ROUNDS_MAX = 5;
export const ML_ANALYSIS_ROUNDS_DEFAULT = 3;

/** The most API-lane extracts one round's plan names. */
export const ML_ANALYSIS_EXTRACTS_PER_ROUND = 2;

/** The most API-lane samples the discover step lands. */
export const ML_ANALYSIS_SAMPLES_MAX = 2;

/** The most bound sources an operator names. */
export const ML_ANALYSIS_SOURCES_MAX = 10;

/** Wall-clock per round: the harness is killed after it, and the round reports what it had. */
export const ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS = 20 * 60_000;
export const ML_ANALYSIS_ROUND_TIMEOUT_MIN_MS = 60_000;
export const ML_ANALYSIS_ROUND_TIMEOUT_MAX_MS = 60 * 60_000;

/** The machine survey reads schemas and heads only, so it takes less time than a round. */
export const ML_ANALYSIS_SURVEY_TIMEOUT_MS = 15 * 60_000;

/**
 * The most bytes of a memory document handed to the harness. The harness
 * receives it in its inputs file, so a larger dataset belongs in the folder
 * or a machine-local source.
 */
export const ML_ANALYSIS_MEMORY_DATA_MAX_BYTES = 1_048_576;

/** What the discover step sees of a memory document or an API sample: its head, never the whole. */
export const ML_ANALYSIS_PREVIEW_BYTES = 8192;

/**
 * The library set a round declares in the folder, as the platform's ML image
 * pins it (`docker/Dockerfile.python-ml`). The harness runs on the operator's
 * machine, so it declares this set in its checkout rather than reaching the
 * sandbox compute lane.
 */
export const ML_ANALYSIS_ENVIRONMENT = {
  reference: 'docker/Dockerfile.python-ml',
  python: '3.12',
  packages: {
    pandas: '2.2.3',
    numpy: '2.2.3',
    'scikit-learn': '1.6.1',
    xgboost: '2.1.4',
    lightgbm: '4.6.0',
    torch: '2.13.0',
  },
  torchIndex: 'https://download.pytorch.org/whl/cpu',
} as const;

export const ML_ANALYSIS_KINDS = [
  'likelihood',
  'predict',
  'estimate',
  'calculate',
  'analyze',
] as const;
export const ML_ANALYSIS_DIRECTIONS = ['maximize', 'minimize'] as const;

/**
 * The lanes a source is reached by. `api`: a binding in the space, called by
 * the platform's API lane, which lands an extract in memory. `harness`: a
 * machine-local source the harness reads with the operator's own tools.
 * `memory`: a memory document the platform reads and hands over as data.
 */
export const ML_ANALYSIS_LANES = ['api', 'harness', 'memory'] as const;

/** Where a round's metrics are measured. The training fold is not one of them. */
export const ML_ANALYSIS_EVALUATED_ON = [
  'held_out',
  'cross_validation_out_of_fold',
  'independent_check',
] as const;

const text = (maxLength: number, description?: string) => ({
  type: 'string',
  minLength: 1,
  maxLength,
  ...(description !== undefined ? { description } : {}),
});

const nullableText = (maxLength: number, description: string) => ({
  type: ['string', 'null'],
  maxLength,
  description,
});

const textList = (maxItems: number, maxLength: number, description: string) => ({
  type: 'array',
  maxItems,
  items: { type: 'string', minLength: 1, maxLength },
  description,
});

/** One source in the data inventory. The lane says how every later step reaches it. */
export const INVENTORY_SOURCE_SCHEMA = {
  type: 'object',
  required: [
    'id',
    'kind',
    'lane',
    'access',
    'apiId',
    'bindingId',
    'endpointIds',
    'shape',
    'coverage',
  ],
  additionalProperties: false,
  properties: {
    id: text(120, 'A short stable id that plans name the source by.'),
    kind: {
      type: 'string',
      enum: ['warehouse', 'api', 'file', 'memory', 'local_tool', 'other'],
    },
    lane: { type: 'string', enum: [...ML_ANALYSIS_LANES] },
    access: text(
      2000,
      'How the lane reaches it: the endpoints and parameters, the memory path, or the folder path or local command.',
    ),
    apiId: nullableText(128, 'The API definition for an api lane source. null on another lane.'),
    bindingId: nullableText(
      128,
      'The binding for an api lane source, where the space holds several. null otherwise.',
    ),
    endpointIds: textList(20, 128, 'The endpoints an api lane source is read through.'),
    shape: text(
      4000,
      'Tables, columns with their types, and row counts, as far as they were read.',
    ),
    coverage: text(
      2000,
      'Which population, period and fields bear on the goal, and what is missing.',
    ),
  },
} as const;

/** The data inventory the discover step writes and every round reads and extends. */
export const INVENTORY_SCHEMA = {
  type: 'object',
  required: ['sources', 'gaps', 'summary'],
  additionalProperties: false,
  properties: {
    sources: { type: 'array', maxItems: 30, items: INVENTORY_SOURCE_SCHEMA },
    gaps: textList(10, 2000, 'What the goal needs that no source holds.'),
    summary: text(4000, 'What the sources hold, together, for the goal.'),
  },
} as const;

/** What the harness reports from surveying the folder and the machine's own tools. */
export const MACHINE_SURVEY_SCHEMA = {
  type: 'object',
  required: ['sources', 'notes'],
  additionalProperties: false,
  properties: {
    sources: { type: 'array', maxItems: 20, items: INVENTORY_SOURCE_SCHEMA },
    notes: text(4000, 'What was tried, and what could not be reached.'),
  },
} as const;

/** One call the API lane makes for a sample or an extract. */
export const API_CALL_SCHEMA = {
  type: 'object',
  required: ['sourceId', 'apiId', 'endpointId', 'params', 'bindingId', 'purpose'],
  additionalProperties: false,
  properties: {
    sourceId: text(120),
    apiId: text(128),
    endpointId: text(128),
    params: {
      type: 'object',
      description: 'The endpoint parameters, keyed by name: path, query, header and body.',
    },
    bindingId: nullableText(128, 'The binding to call through. null for the space’s binding.'),
    purpose: text(1000),
  },
} as const;

/** What the bound API survey returns: the sources it read and the samples it asks for. */
export const API_SURVEY_SCHEMA = {
  type: 'object',
  required: ['sources', 'sampleCalls', 'notes'],
  additionalProperties: false,
  properties: {
    sources: { type: 'array', maxItems: 20, items: INVENTORY_SOURCE_SCHEMA },
    sampleCalls: {
      type: 'array',
      maxItems: ML_ANALYSIS_SAMPLES_MAX,
      items: API_CALL_SCHEMA,
      description: 'Small read calls whose responses the discover step inspects.',
    },
    notes: text(4000),
  },
} as const;

/** What one round uses: the part that may change from round to round. */
export const PLAN_SCHEMA = {
  type: 'object',
  required: ['sources', 'extracts', 'features', 'model', 'rationale'],
  additionalProperties: false,
  properties: {
    sources: textList(20, 120, 'The inventory ids of the sources this round reads.'),
    extracts: {
      type: 'array',
      maxItems: ML_ANALYSIS_EXTRACTS_PER_ROUND,
      items: API_CALL_SCHEMA,
      description: 'The api lane calls whose responses the round receives as data.',
    },
    features: text(4000),
    model: text(2000),
    rationale: text(2000, 'Why this data and model, from the evidence so far.'),
  },
} as const;

const METRIC_SCHEMA = {
  type: 'object',
  required: ['name', 'definition', 'direction', 'threshold'],
  additionalProperties: false,
  properties: {
    name: text(200),
    definition: text(2000, 'How the metric is computed, on which data.'),
    direction: { type: 'string', enum: [...ML_ANALYSIS_DIRECTIONS] },
    threshold: {
      type: 'number',
      description:
        'The value that meets the goal: at least this when maximizing, at most this when minimizing.',
    },
  },
} as const;

/**
 * The frame. `target` and `protocol` are fixed for the whole run. `firstPlan`
 * is only round 1's choice of data and model, which later rounds change.
 */
export const FRAME_SCHEMA = {
  type: 'object',
  required: [
    'goalStatement',
    'question',
    'kind',
    'target',
    'protocol',
    'firstPlan',
    'assumptions',
    'accessWarning',
  ],
  additionalProperties: false,
  properties: {
    goalStatement: text(
      2000,
      'The goal in one or two sentences, as the report states it to the operator.',
    ),
    question: text(2000, "The question the report answers, in the operator's terms."),
    kind: { type: 'string', enum: [...ML_ANALYSIS_KINDS] },
    target: {
      type: 'object',
      required: ['definition', 'population', 'positive'],
      additionalProperties: false,
      properties: {
        definition: text(2000, 'What is predicted or estimated, from which fields.'),
        population: text(2000, 'Which units, over which period.'),
        positive: nullableText(
          1000,
          'What counts as the positive class. null where the target is not a class.',
        ),
      },
    },
    protocol: {
      type: 'object',
      required: ['split', 'metric', 'secondaryMetrics'],
      additionalProperties: false,
      properties: {
        split: text(2000, 'How the held-out data is drawn. Every round uses this split.'),
        metric: METRIC_SCHEMA,
        secondaryMetrics: textList(
          5,
          200,
          'The other metrics every round reports, such as PR-AUC and the Brier score for a likelihood.',
        ),
      },
    },
    firstPlan: PLAN_SCHEMA,
    assumptions: textList(10, 2000, 'What the frame assumed where the words left it open.'),
    accessWarning: nullableText(
      2000,
      'What the goal needs that the access given cannot reach, said up front. null when the access fits the goal.',
    ),
  },
} as const;

const COUNTS_SCHEMA = {
  type: 'object',
  required: ['positives', 'total'],
  additionalProperties: false,
  properties: {
    positives: { type: 'integer', minimum: 0 },
    total: { type: 'integer', minimum: 0 },
  },
} as const;

/** What one harness round returns, validated by the harness lane against this schema. */
export const ROUND_RESULT_SCHEMA = {
  type: 'object',
  required: [
    'approach',
    'dataUsed',
    'metricValue',
    'metrics',
    'evaluatedOn',
    'classBalance',
    'validation',
    'findings',
    'inventoryAdditions',
    'environment',
    'code',
    'artefacts',
    'problems',
  ],
  additionalProperties: false,
  properties: {
    approach: text(
      4000,
      'What this round did, specific enough to repeat: the method, features and parameters.',
    ),
    dataUsed: textList(20, 1000, 'Each source read, by inventory id, with its rows and fields.'),
    metricValue: {
      type: ['number', 'null'],
      description:
        'The frame’s metric, measured under its protocol. null when the round produced none.',
    },
    metrics: {
      type: 'object',
      additionalProperties: { type: ['number', 'null'] },
      description: 'Every metric the protocol names, by name, on the same evaluation data.',
    },
    evaluatedOn: {
      type: 'string',
      enum: [...ML_ANALYSIS_EVALUATED_ON],
      description: 'Where the metrics were measured. A metric on the training fold is no result.',
    },
    classBalance: {
      type: ['object', 'null'],
      required: ['train', 'heldOut'],
      additionalProperties: false,
      properties: { train: COUNTS_SCHEMA, heldOut: COUNTS_SCHEMA },
      description:
        'Positives and rows in the training and evaluation data. null only where the target is not a class.',
    },
    validation: {
      type: 'object',
      required: ['method', 'passed', 'detail'],
      additionalProperties: false,
      properties: {
        method: text(2000, 'The check that was run.'),
        passed: {
          type: 'boolean',
          description:
            'true only when the frame’s protocol ran as written and the metric holds under it.',
        },
        detail: text(8000, 'What the check showed, with its numbers.'),
      },
    },
    findings: text(8000, "What the result says about the operator's question."),
    inventoryAdditions: {
      type: 'array',
      maxItems: 10,
      items: INVENTORY_SOURCE_SCHEMA,
      description: 'Sources this round found, or read further than the inventory says.',
    },
    environment: text(
      2000,
      'The file in the checkout that declares the environment, and what it pins.',
    ),
    code: {
      type: 'string',
      maxLength: 200_000,
      description:
        'The full source of the script that produced metricValue, so the next round can start from it.',
    },
    artefacts: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        required: ['name', 'kind', 'content'],
        additionalProperties: false,
        properties: {
          name: text(200),
          kind: { type: 'string', enum: ['table', 'text', 'json', 'code', 'chart_description'] },
          content: { type: 'string', maxLength: 50_000 },
        },
      },
    },
    problems: textList(20, 2000, 'What went wrong or stayed unresolved this round.'),
  },
} as const;

/** The reflection on one round: what worked, what the data yielded, what the next round uses. */
export const REFLECTION_SCHEMA = {
  type: 'object',
  required: ['assessment', 'worked', 'failed', 'dataYield', 'nextPlan', 'stop'],
  additionalProperties: false,
  properties: {
    assessment: text(4000, 'How the round stands against the threshold and the protocol.'),
    worked: textList(10, 1500, 'What helped, each specific.'),
    failed: textList(10, 1500, 'What did not help or broke, each specific.'),
    dataYield: text(4000, 'What each source and feature set of this round yielded, with numbers.'),
    nextPlan: PLAN_SCHEMA,
    stop: {
      type: 'boolean',
      description: 'true only when no further round can move the metric. The loop then ends.',
    },
  },
} as const;

/**
 * The report. `learnings` stands in for the shape derived from workflow.learn's
 * input, which replaces it when the skill is materialized.
 */
export const REPORT_SCHEMA = {
  type: 'object',
  required: ['headline', 'answer', 'classBalance', 'report', 'runSummary', 'learnings'],
  additionalProperties: false,
  properties: {
    headline: text(300, 'One sentence: the answer and whether the goal was met.'),
    answer: text(4000, "The direct answer to the operator's question, with its numbers."),
    classBalance: text(
      1000,
      'Positives and rows in the training and evaluation data behind the answer, or that the target is not a class.',
    ),
    report: text(
      20_000,
      'The report in Markdown: the frame, the inventory, the metric trajectory round by round with each data choice, the artefacts and the limits.',
    ),
    runSummary: text(1500),
    learnings: { type: 'array', minItems: 1, maxItems: 3 },
  },
} as const;
