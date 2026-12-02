import type { SkillCatalogEntry } from '@aflow/schemas';
import { entryContract } from './localBrowserRule.js';
import { bind, ctx, out, runInput } from './localPrShepherdWiring.js';
import { DESK_STRATEGIST_TASK } from './strategyDeskProse.js';
import {
  DESK_APPROVAL_VALIDATOR_REF,
  DESK_RESULT_SCHEMA,
  DESK_RUN_TASK_ID,
  SET_PATH,
  STRATEGY_DESK_SLUG,
  WRITE_SET_TASK_ID,
} from './strategyDeskRules.js';
import {
  DESK_AGENT_CONTEXT,
  readStrategyTask,
  READ_STRATEGY_TASK_ID,
} from './tradingStrategyDoc.js';

const RUN_INPUTS = [
  {
    id: 'bindingId',
    required: true,
    description: 'The connected desk folder.',
    schema: { type: 'string', minLength: 1 },
  },
  {
    id: 'campaign',
    required: false,
    description: 'The active cycle campaign, when supplied by the cycle.',
    schema: { type: 'object' },
  },
  {
    id: 'tradingDay',
    required: true,
    description: 'The exchange trading day.',
    schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
  },
];
const READ_STRATEGY = {
  ...readStrategyTask({ dependsOn: [] }),
  inputContract: entryContract(RUN_INPUTS),
};
const DESK_RUN = {
  taskId: DESK_RUN_TASK_ID,
  name: 'Run the desk',
  goal: DESK_STRATEGIST_TASK,
  type: 'agent' as const,
  dependsOn: [READ_STRATEGY_TASK_ID],
  inputBindings: {
    bindingId: runInput('bindingId'),
    campaign: runInput('campaign'),
    tradingDay: runInput('tradingDay'),
    strategy: out(READ_STRATEGY_TASK_ID, 'content'),
  },
  context: {
    ...DESK_AGENT_CONTEXT,
    capabilities: {
      ...DESK_AGENT_CONTEXT.capabilities,
      operations: [
        ...DESK_AGENT_CONTEXT.capabilities.operations,
        'host.file.get',
        'workflow.campaign.list',
      ],
    },
  },
  outputContract: { schema: DESK_RESULT_SCHEMA, validatorRefs: [DESK_APPROVAL_VALIDATOR_REF] },
};
const WRITE_SET = {
  taskId: WRITE_SET_TASK_ID,
  name: 'Write the approved set',
  goal: 'Write the reviewed candidates for the trading cycle.',
  type: 'operation' as const,
  operation: 'memory.store.put',
  dependsOn: [DESK_RUN_TASK_ID],
  retryability: 'safe' as const,
  inputBindings: {
    tradingDay: runInput('tradingDay'),
    reviewRunId: { kind: 'run_id' as const },
    candidates: out(DESK_RUN_TASK_ID, 'candidates'),
    findings: out(DESK_RUN_TASK_ID, 'findings'),
    memo: out(DESK_RUN_TASK_ID, 'memo'),
  },
  context: ctx('memory.store.put'),
  inputTemplate: {
    path: SET_PATH,
    docType: 'json',
    mimeType: 'application/json',
    content: {
      inlineJson: {
        tradingDay: bind('tradingDay'),
        reviewRunId: bind('reviewRunId'),
        candidates: bind('candidates'),
        findings: bind('findings'),
        memo: bind('memo'),
      },
    },
    writeMode: 'upsert',
    indexing: 'disabled',
  },
  outputProjection: { path: { path: 'path', onMissing: 'error' as const } },
  promoteOutputs: [{ kind: 'output_path' as const, path: 'path', toState: 'approvedSetPath' }],
};
export const STRATEGY_DESK_TASKS = [READ_STRATEGY, DESK_RUN, WRITE_SET];
export const STRATEGY_DESK: SkillCatalogEntry = {
  catalogId: STRATEGY_DESK_SLUG,
  version: 12,
  name: 'Strategy Desk',
  tagline: 'Review and approve trading candidates in one desk session.',
  description:
    'The desk reads the strategy, reviews candidates through seven lenses, and writes the approved set for the Daily Trading Cycle.',
  tags: ['alpaca', 'trading', 'paper', 'theses', 'research', 'review'],
  bundle: {
    workflow: {
      slug: STRATEGY_DESK_SLUG,
      name: 'Strategy Desk',
      description: 'Review candidates and write the approved set.',
      usage: {
        whenToUse: ['Prepare the approved set for a trading day.'],
        whenNotToUse: ['Execute orders through the Daily Trading Cycle.'],
        next: [],
        pitfalls: [
          'Blocking findings require revision or an evidence-based answer before approval.',
        ],
      },
      goal: 'Write the reviewed set of candidates.',
      mode: 'process' as const,
      outcomes: [
        {
          id: 'desk-settled',
          name: 'Desk settled',
          evaluator: { type: 'manual' as const, instruction: 'The desk wrote the approved set.' },
        },
      ],
      runInputs: RUN_INPUTS,
      tasks: STRATEGY_DESK_TASKS,
      stateVariables: [
        {
          variableId: 'approvedSetPath',
          name: 'Approved set',
          description: 'The path of the approved set.',
          required: false,
          sensitive: false,
          immutable: false,
        },
      ],
      output: { primary: 'approvedSetPath', guidance: 'Report the approved set path.' },
      iteration: { auto: false, maxConsecutiveRuns: 1, stopOnOutcomesMet: true, cooldownMs: 0 },
    },
    manifest: {
      skillId: STRATEGY_DESK_SLUG,
      name: 'Strategy Desk',
      goal: {
        type: 'objective' as const,
        criteria: [
          {
            id: 'reviewed-before-trading',
            description: 'Every candidate was reviewed before approval.',
          },
        ],
      },
      mode: 'process' as const,
      concurrency: {
        maxParallelTasksPerRun: 1,
        maxConcurrentRuns: 2,
        failureMode: 'isolate' as const,
        perUserSerial: false,
      },
    },
    activation: {
      triggerPatterns: [
        'strategy desk',
        'run the strategy desk',
        'approve the theses',
        'refresh the approved set',
      ],
      activationHint: 'Write the approved set for a trading day.',
      prerequisites: [],
      priority: 50,
    },
    rationale: 'One session reviews each candidate until no finding blocks approval.',
  },
};
