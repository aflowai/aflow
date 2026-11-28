import type {
  SkillCatalogEntry,
  WorkflowRunDecideRule,
  WorkflowTaskInputBinding,
} from '@aflow/schemas';
import { CATALOG_EPOCH } from './constants.js';
import { bind, ctx, out, runInput } from './localPrShepherdWiring.js';
import {
  DISCOVER_TASK_ID,
  ML_ANALYSIS_DISCOVER_TASKS,
  ML_ANALYSIS_RUN_INPUTS,
  READ_MEMORY_TASK_ID,
} from './mlAnalysisData.js';
import {
  extractTask,
  extractTaskId,
  FRAME_TASK_ID,
  gateTaskId,
  GOAL_CHECK_TASK_ID,
  planTask,
  vetRoundTask,
  vetTaskId,
  planTaskId,
  readExtractTask,
  readExtractTaskId,
  RECORD_LEARNINGS_TASK_ID,
  reflectTaskId,
  REPORT_TASK_ID,
  roundWhen,
  runTaskId,
  WRITE_REPORT_TASK_ID,
  writeRoundTaskId,
} from './mlAnalysisPlan.js';
import { ML_FRAME_GOAL, ML_ROUND_TASK, mlReflectGoal, mlReportGoal } from './mlAnalysisProse.js';
import {
  FRAME_SCHEMA,
  ML_ANALYSIS_ENVIRONMENT,
  ML_ANALYSIS_EXTRACTS_PER_ROUND,
  ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS,
  ML_ANALYSIS_ROUND_TIMEOUT_MAX_MS,
  ML_ANALYSIS_ROUNDS_DEFAULT,
  ML_ANALYSIS_ROUNDS_MAX,
  ML_ANALYSIS_RUNS_PREFIX,
  ML_ANALYSIS_SLUG,
  ML_ANALYSIS_SURVEY_TIMEOUT_MS,
  REFLECTION_SCHEMA,
  REPORT_SCHEMA,
  ROUND_RESULT_SCHEMA,
} from './mlAnalysisShape.js';

export {
  extractTaskId,
  FRAME_TASK_ID,
  gateTaskId,
  GOAL_CHECK_TASK_ID,
  planTaskId,
  readExtractTaskId,
  RECORD_LEARNINGS_TASK_ID,
  reflectTaskId,
  REPORT_TASK_ID,
  runTaskId,
  vetTaskId,
  WRITE_REPORT_TASK_ID,
  writeRoundTaskId,
};

/**
 * The generic analysis loop. A goal in words and access to data are turned
 * into a data inventory by the discover step, then framed as a fixed target,
 * evaluation protocol and threshold. Rounds of implement-and-run on the
 * harness follow, each with its own choice of data and model, each validated
 * and reflected on, until a round meets the threshold under the protocol or
 * the budget is spent. The inventory, the rounds, the report and the
 * learnings land in memory. No approval stands inside the loop: a failed
 * validation or a failed round feeds the next round, and only the goal check
 * and the budget end it.
 */

const ROUNDS = Array.from({ length: ML_ANALYSIS_ROUNDS_MAX }, (_, i) => i + 1);
const EXTRACTS = Array.from({ length: ML_ANALYSIS_EXTRACTS_PER_ROUND }, (_, i) => i + 1);
const earlier = (round: number) => ROUNDS.filter((r) => r < round);

const AGENT_CONTEXT = {
  strategy: 'scoped' as const,
  contextPolicy: 'auto-optimize' as const,
  learnings: 'active' as const,
  capabilities: { operations: [], integrations: [] },
};

const BUDGET_BINDINGS = {
  maxRounds: runInput('maxRounds'),
  roundTimeoutMs: runInput('roundTimeoutMs'),
};

const MAX_ROUNDS = { $firstOf: [bind('maxRounds'), ML_ANALYSIS_ROUNDS_DEFAULT] };
const ROUND_TIMEOUT = {
  $firstOf: [bind('roundTimeoutMs'), ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS],
};

const FRAME_TASK = {
  taskId: FRAME_TASK_ID,
  name: 'Frame the goal',
  goal: ML_FRAME_GOAL,
  type: 'agent' as const,
  dependsOn: [DISCOVER_TASK_ID],
  inputBindings: {
    goal: runInput('goal'),
    inventory: out(DISCOVER_TASK_ID),
    sources: runInput('sources'),
    ...BUDGET_BINDINGS,
  },
  context: AGENT_CONTEXT,
  outputContract: { schema: FRAME_SCHEMA },
  promoteOutputs: [
    { kind: 'output_path' as const, path: 'goalStatement', toState: 'goalStatement' },
    { kind: 'output_path' as const, path: 'accessWarning', toState: 'accessWarning' },
  ],
};

const roundBinding = (round: number) => `round${String(round)}`;

/** The trajectory point each earlier round's gate recorded, by `round<N>`. */
function trajectoryBindings(rounds: readonly number[]): Record<string, WorkflowTaskInputBinding> {
  return Object.fromEntries(rounds.map((r) => [roundBinding(r), out(gateTaskId(r), 'value')]));
}

const extractBinding = (n: number) => `extract${String(n)}`;

function runTask(round: number) {
  const previous = round - 1;
  return {
    taskId: runTaskId(round),
    name: `Implement and run, round ${String(round)}`,
    goal: `Run round ${String(round)} on the harness over the folder: carry out the round’s plan, run it, measure the frame’s protocol on held-out data and return the metrics with the code behind them.`,
    type: 'operation' as const,
    operation: 'host.harness.run',
    dependsOn: [
      FRAME_TASK_ID,
      DISCOVER_TASK_ID,
      READ_MEMORY_TASK_ID,
      planTaskId(round),
      vetTaskId(round),
      ...EXTRACTS.map((n) => readExtractTaskId(round, n)),
      ...(round > 1 ? [gateTaskId(previous), reflectTaskId(previous), runTaskId(previous)] : []),
    ],
    ...roundWhen(round),
    // A failed round is evidence for the reflection, never the end of the run.
    optional: true,
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings: {
      bindingId: runInput('bindingId'),
      harness: runInput('harness'),
      model: runInput('model'),
      dataPath: runInput('dataPath'),
      ...BUDGET_BINDINGS,
      target: out(FRAME_TASK_ID, 'target'),
      protocol: out(FRAME_TASK_ID, 'protocol'),
      plan: out(planTaskId(round), 'plan'),
      inventory: out(DISCOVER_TASK_ID),
      memory: out(READ_MEMORY_TASK_ID),
      rejected: out(vetTaskId(round), 'rejections'),
      ...Object.fromEntries(
        EXTRACTS.map((n): [string, WorkflowTaskInputBinding] => [
          extractBinding(n),
          out(readExtractTaskId(round, n)),
        ]),
      ),
      learnings: { kind: 'learning_set' as const },
      ...(round > 1
        ? {
            previousResult: out(runTaskId(previous), 'result'),
            previousFailure: { kind: 'task_failure' as const, taskId: runTaskId(previous) },
            previousReflection: out(reflectTaskId(previous)),
          }
        : {}),
      ...trajectoryBindings(earlier(round)),
    },
    context: ctx('host.harness.run'),
    inputTemplate: {
      bindingId: bind('bindingId'),
      harness: bind('harness'),
      model: bind('model'),
      task: ML_ROUND_TASK,
      inputs: {
        round,
        maxRounds: MAX_ROUNDS,
        fixed: {
          target: bind('target'),
          protocol: bind('protocol'),
          budget: { maxRounds: MAX_ROUNDS, roundTimeoutMs: ROUND_TIMEOUT },
        },
        plan: bind('plan'),
        inventory: bind('inventory'),
        // Only data reaches the harness: landed extracts and the memory document.
        data: {
          extracts: EXTRACTS.map((n) => bind(extractBinding(n))),
          memory: bind('memory'),
          rejected: bind('rejected'),
          folderPath: { $firstOf: [bind('dataPath'), '.'] },
        },
        environment: ML_ANALYSIS_ENVIRONMENT,
        learnings: bind('learnings'),
        ...(round > 1
          ? {
              previous: {
                round: previous,
                result: bind('previousResult'),
                reflection: bind('previousReflection'),
                failure: bind('previousFailure'),
              },
            }
          : {}),
        trajectory: earlier(round).map((r) => bind(roundBinding(r))),
      },
      outputSchema: ROUND_RESULT_SCHEMA,
      resultRetries: 2,
      timeoutMs: ROUND_TIMEOUT,
    },
    outputProjection: {
      result: { path: 'result', onMissing: 'error' as const },
      metricValue: { path: 'result.metricValue', onMissing: 'null' as const },
      validated: { path: 'result.validation.passed', onMissing: 'error' as const },
      heldOutPositives: {
        path: 'result.classBalance.heldOut.positives',
        onMissing: 'null' as const,
      },
      harness: { path: 'harness.id', onMissing: 'null' as const },
    },
  };
}

function reflectTask(round: number) {
  return {
    taskId: reflectTaskId(round),
    name: `Reflect on round ${String(round)}`,
    goal: mlReflectGoal(round),
    type: 'agent' as const,
    dependsOn: [runTaskId(round), vetTaskId(round)],
    ...roundWhen(round),
    optional: true,
    inputBindings: {
      frame: out(FRAME_TASK_ID),
      inventory: out(DISCOVER_TASK_ID),
      plan: out(planTaskId(round), 'plan'),
      result: out(runTaskId(round), 'result'),
      runFailure: { kind: 'task_failure' as const, taskId: runTaskId(round) },
      rejectedCalls: out(vetTaskId(round), 'rejections'),
      maxRounds: runInput('maxRounds'),
      ...trajectoryBindings(earlier(round)),
    },
    context: AGENT_CONTEXT,
    outputContract: { schema: REFLECTION_SCHEMA },
  };
}

/** The point a round adds to the trajectory, whatever its gate decides. */
function trajectoryPoint(round: number) {
  return {
    round,
    metricValue: bind('value'),
    validated: bind('validated'),
    sources: bind('sources'),
  };
}

/**
 * When a measurement holds: the protocol ran, and for a class target the round
 * counted positives in its held-out data. A target is a class where the frame
 * names a positive class or the kind is a likelihood. A round that omits the
 * class balance reads null, and null is never above zero, so it is not met.
 */
export const HONEST_MEASUREMENTS: ReadonlyArray<readonly string[]> = [
  ['state.validated == true', 'state.positive != null', 'state.heldOutPositives > 0'],
  ['state.validated == true', "state.kind == 'likelihood'", 'state.heldOutPositives > 0'],
  ['state.validated == true', 'state.positive == null', "state.kind != 'likelihood'"],
];

const MET_BY_DIRECTION = [
  {
    comparison: ["state.direction == 'maximize'", 'state.value >= state.threshold'],
    reason: 'The metric reached the threshold and held under the protocol.',
  },
  {
    comparison: ["state.direction == 'minimize'", 'state.value <= state.threshold'],
    reason: 'The metric came within the threshold and held under the protocol.',
  },
];

/**
 * The goal check of one round, by rule: the threshold met under the
 * protocol, the reflection's judgement that no round can move the metric, or
 * the turn budget spent ends the loop. Anything else starts the next round.
 */
export function roundGateRules(round: number): WorkflowRunDecideRule[] {
  const value = trajectoryPoint(round);
  return [
    ...MET_BY_DIRECTION.flatMap(({ comparison, reason }) =>
      HONEST_MEASUREMENTS.map((honest) => ({
        when: { allOf: [...honest, ...comparison] },
        decision: 'met',
        reason,
        value,
      })),
    ),
    {
      when: { expression: 'state.stop == true' },
      decision: 'stopped',
      reason: 'The reflection judged that no further round can move the metric.',
      value,
    },
    {
      when: { expression: 'state.round >= state.maxRounds' },
      decision: 'budget_spent',
      reason: 'The run has spent its rounds.',
      value,
    },
  ];
}

function gateTask(round: number) {
  return {
    taskId: gateTaskId(round),
    name: `Check the goal after round ${String(round)}`,
    goal: 'Decide by rule whether the loop ends: the metric met the threshold under the protocol, with positives counted in the held-out data where the target is a class, the reflection judged no round can move it, or the rounds are spent. Otherwise the next round starts. No model is asked.',
    type: 'operation' as const,
    operation: 'workflow.run.decide',
    dependsOn: [runTaskId(round), reflectTaskId(round), planTaskId(round)],
    ...roundWhen(round),
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings: {
      value: out(runTaskId(round), 'metricValue'),
      validated: out(runTaskId(round), 'validated'),
      heldOutPositives: out(runTaskId(round), 'heldOutPositives'),
      sources: out(planTaskId(round), 'plan.sources'),
      stop: out(reflectTaskId(round), 'stop'),
      threshold: out(FRAME_TASK_ID, 'protocol.metric.threshold'),
      direction: out(FRAME_TASK_ID, 'protocol.metric.direction'),
      positive: out(FRAME_TASK_ID, 'target.positive'),
      kind: out(FRAME_TASK_ID, 'kind'),
      maxRounds: runInput('maxRounds'),
    },
    context: ctx('workflow.run.decide'),
    inputTemplate: {
      // A round that failed binds no metric, and its values read null.
      state: {
        value: bind('value'),
        validated: bind('validated'),
        heldOutPositives: bind('heldOutPositives'),
        stop: bind('stop'),
        threshold: bind('threshold'),
        direction: bind('direction'),
        positive: bind('positive'),
        kind: bind('kind'),
        round,
        maxRounds: MAX_ROUNDS,
      },
      rules: roundGateRules(round),
      otherwise: {
        decision: 'continue',
        reason: 'The goal is not met and rounds remain, so the next round starts.',
        value: trajectoryPoint(round),
      },
    },
    outputProjection: {
      decision: { path: 'decision', onMissing: 'error' as const },
      reason: { path: 'reason', onMissing: 'error' as const },
      value: { path: 'value', onMissing: 'error' as const },
    },
  };
}

const runPath = (...rest: unknown[]) => ({
  $concat: [ML_ANALYSIS_RUNS_PREFIX, bind('runId'), ...rest],
});

function writeRoundTask(round: number) {
  return {
    taskId: writeRoundTaskId(round),
    name: `Record round ${String(round)} in memory`,
    goal: `Write round ${String(round)} to memory under this run: its plan, its result with the code and artefacts, its failure where it failed, its reflection and its gate decision.`,
    type: 'operation' as const,
    operation: 'memory.store.put',
    dependsOn: [gateTaskId(round)],
    ...roundWhen(round),
    optional: true,
    retryability: 'safe' as const,
    inputBindings: {
      runId: { kind: 'run_id' as const },
      plan: out(planTaskId(round), 'plan'),
      result: out(runTaskId(round), 'result'),
      failure: { kind: 'task_failure' as const, taskId: runTaskId(round) },
      rejectedCalls: out(vetTaskId(round), 'rejections'),
      reflection: out(reflectTaskId(round)),
      decision: out(gateTaskId(round), 'decision'),
      reason: out(gateTaskId(round), 'reason'),
    },
    context: ctx('memory.store.put'),
    inputTemplate: {
      path: runPath('/rounds/', String(round), '.json'),
      docType: 'json',
      mimeType: 'application/json',
      content: {
        inlineJson: {
          round,
          decision: bind('decision'),
          reason: bind('reason'),
          plan: bind('plan'),
          result: bind('result'),
          failure: bind('failure'),
          rejectedCalls: bind('rejectedCalls'),
          reflection: bind('reflection'),
        },
      },
      writeMode: 'upsert',
    },
  };
}

const decisionBinding = (round: number) => `decision${String(round)}`;
const metricBinding = (round: number) => `metric${String(round)}`;

const GOAL_ENDINGS = [
  { gate: 'met', decision: 'goal_met', goalMet: 1, reason: 'met the threshold under the protocol' },
  {
    gate: 'stopped',
    decision: 'stopped',
    goalMet: 0,
    reason: 'ended the loop: the reflection judged no round can move the metric',
  },
  {
    gate: 'budget_spent',
    decision: 'budget_spent',
    goalMet: 0,
    reason: 'spent the last round of the budget without meeting the threshold',
  },
] as const;

/** The final goal check: which round ended the loop, and how. */
export function goalCheckRules(): WorkflowRunDecideRule[] {
  return ROUNDS.flatMap((round) =>
    GOAL_ENDINGS.map((ending) => ({
      when: { expression: `state.${decisionBinding(round)} == '${ending.gate}'` },
      decision: ending.decision,
      reason: `Round ${String(round)} ${ending.reason}.`,
      value: { goalMet: ending.goalMet, round, metricValue: bind(metricBinding(round)) },
    })),
  );
}

const GOAL_CHECK_TASK = {
  taskId: GOAL_CHECK_TASK_ID,
  name: 'Check the goal',
  goal: 'Decide by rule how the loop ended: the goal met, the loop stopped, or the budget spent, and in which round. No model is asked.',
  type: 'operation' as const,
  operation: 'workflow.run.decide',
  dependsOn: ROUNDS.map(gateTaskId),
  retryability: 'safe' as const,
  maxAttempts: 1,
  inputBindings: Object.fromEntries(
    ROUNDS.flatMap((round): Array<[string, WorkflowTaskInputBinding]> => [
      [decisionBinding(round), out(gateTaskId(round), 'decision')],
      [metricBinding(round), out(gateTaskId(round), 'value.metricValue')],
    ]),
  ),
  context: ctx('workflow.run.decide'),
  inputTemplate: {
    state: Object.fromEntries(
      ROUNDS.map((round) => [decisionBinding(round), bind(decisionBinding(round))]),
    ),
    rules: goalCheckRules(),
    otherwise: {
      decision: 'unfinished',
      reason: 'No round ended the loop, so no metric was checked.',
      value: { goalMet: 0, round: 0 },
    },
  },
  outputProjection: {
    decision: { path: 'decision', onMissing: 'error' as const },
    reason: { path: 'reason', onMissing: 'error' as const },
    goalMet: { path: 'value.goalMet', onMissing: 'error' as const },
    endedAtRound: { path: 'value.round', onMissing: 'error' as const },
    metricValue: { path: 'value.metricValue', onMissing: 'null' as const },
  },
  promoteOutputs: [
    { kind: 'output_path' as const, path: 'decision', toState: 'outcome' },
    { kind: 'output_path' as const, path: 'goalMet', toState: 'goalMet' },
    { kind: 'output_path' as const, path: 'metricValue', toState: 'metricValue' },
  ],
};

const OUTCOME_BINDINGS = {
  outcome: out(GOAL_CHECK_TASK_ID, 'decision'),
  outcomeReason: out(GOAL_CHECK_TASK_ID, 'reason'),
  goalMet: out(GOAL_CHECK_TASK_ID, 'goalMet'),
  finalMetric: out(GOAL_CHECK_TASK_ID, 'metricValue'),
  endedAtRound: out(GOAL_CHECK_TASK_ID, 'endedAtRound'),
};

const REPORT_TASK = {
  taskId: REPORT_TASK_ID,
  name: 'Report the run',
  goal: mlReportGoal(ML_ANALYSIS_ROUNDS_MAX),
  type: 'agent' as const,
  dependsOn: [GOAL_CHECK_TASK_ID],
  inputBindings: {
    goal: runInput('goal'),
    frame: out(FRAME_TASK_ID),
    inventory: out(DISCOVER_TASK_ID),
    ...OUTCOME_BINDINGS,
    ...trajectoryBindings(ROUNDS),
    ...Object.fromEntries(
      ROUNDS.flatMap((round): Array<[string, WorkflowTaskInputBinding]> => [
        [`result${String(round)}`, out(runTaskId(round), 'result')],
        [`reflection${String(round)}`, out(reflectTaskId(round))],
        [`failure${String(round)}`, { kind: 'task_failure' as const, taskId: runTaskId(round) }],
      ]),
    ),
  },
  context: AGENT_CONTEXT,
  // The `learnings` shape is derived from record-learnings' workflow.learn input.
  outputContract: { schema: REPORT_SCHEMA },
  promoteOutputs: [{ kind: 'output_path' as const, path: 'headline', toState: 'headline' }],
};

const WRITE_REPORT_TASK = {
  taskId: WRITE_REPORT_TASK_ID,
  name: 'Record the report in memory',
  goal: 'Write the report to memory under this run: the frame, the inventory, the outcome, the metric trajectory with each round’s sources and the report, beside the round records.',
  type: 'operation' as const,
  operation: 'memory.store.put',
  dependsOn: [REPORT_TASK_ID],
  retryability: 'safe' as const,
  inputBindings: {
    runId: { kind: 'run_id' as const },
    goal: runInput('goal'),
    frame: out(FRAME_TASK_ID),
    inventory: out(DISCOVER_TASK_ID),
    ...OUTCOME_BINDINGS,
    ...trajectoryBindings(ROUNDS),
    headline: out(REPORT_TASK_ID, 'headline'),
    answer: out(REPORT_TASK_ID, 'answer'),
    classBalance: out(REPORT_TASK_ID, 'classBalance'),
    report: out(REPORT_TASK_ID, 'report'),
  },
  context: ctx('memory.store.put'),
  inputTemplate: {
    path: runPath('/report.json'),
    docType: 'json',
    mimeType: 'application/json',
    content: {
      inlineJson: {
        goal: bind('goal'),
        frame: bind('frame'),
        inventory: bind('inventory'),
        outcome: {
          decision: bind('outcome'),
          reason: bind('outcomeReason'),
          goalMet: bind('goalMet'),
          endedAtRound: bind('endedAtRound'),
          metricValue: bind('finalMetric'),
        },
        trajectory: ROUNDS.map((round) => bind(roundBinding(round))),
        headline: bind('headline'),
        answer: bind('answer'),
        classBalance: bind('classBalance'),
        report: bind('report'),
        rounds: runPath('/rounds/'),
      },
    },
    writeMode: 'upsert',
  },
  outputProjection: { path: { path: 'path', onMissing: 'error' as const } },
  promoteOutputs: [{ kind: 'output_path' as const, path: 'path', toState: 'reportPath' }],
};

const RECORD_LEARNINGS_TASK = {
  taskId: RECORD_LEARNINGS_TASK_ID,
  name: 'Record learnings',
  goal: 'Persist the report’s learnings, what each data choice yielded among them, to the skill’s ledger via workflow.learn. The next run reads them in its discover step, its frame, its rounds and its reflections.',
  type: 'operation' as const,
  operation: 'workflow.learn',
  dependsOn: [REPORT_TASK_ID],
  inputBindings: { learnings: out(REPORT_TASK_ID, 'learnings') },
};

export const ML_ANALYSIS_TASKS = [
  ...ML_ANALYSIS_DISCOVER_TASKS,
  FRAME_TASK,
  ...ROUNDS.flatMap((round) => [
    planTask(round),
    vetRoundTask(round),
    ...EXTRACTS.flatMap((n) => [extractTask(round, n), readExtractTask(round, n)]),
    runTask(round),
    reflectTask(round),
    gateTask(round),
    writeRoundTask(round),
  ]),
  GOAL_CHECK_TASK,
  REPORT_TASK,
  WRITE_REPORT_TASK,
  RECORD_LEARNINGS_TASK,
];

const stateVariable = (variableId: string, name: string, description: string) => ({
  variableId,
  name,
  description,
  required: false,
  sensitive: false,
  immutable: false,
});

const ML_ANALYSIS: SkillCatalogEntry = {
  catalogId: ML_ANALYSIS_SLUG,
  version: 1,
  name: 'ML Analysis',
  tagline:
    'Give a goal in words and access to data. The skill finds the data, frames a metric and iterates until it meets the goal or spends its budget.',
  description: `A generic analysis and machine-learning loop. Say what to calculate, estimate, predict or analyse, and give access to data. The skill finds what the data holds, frames the request as a fixed target, evaluation protocol and threshold, then works toward it in rounds and reports with its artefacts in memory.

**Access, not tables**: name the bound sources the run may read (\`sources\`, each an API id such as a warehouse or a specialised API). The run calls only those APIs, and only their read endpoints. **Leave \`sources\` out and the run calls no API at all**: its data then comes only from the memory document, the folder path and the machine-local tools the operator names. Where the goal needs data from outside those, the frame says so up front in \`accessWarning\`. Add a memory document (\`memoryPath\`), a folder path (\`dataPath\`) and notes on the tools signed in on the machine (\`accessNotes\`). Tables and fields are the skill's to find.

**Discover**: the harness surveys the folder and the machine's own tools. An agent surveys the bound APIs, and the API lane lands up to two small samples in memory. The discover step then writes a data inventory: each source with its shape, coverage and lane. The frame and every round read it, and every round extends it.

**Two lanes, credentials stay in bindings**: a bound source is called by the platform's API lane with its binding's credential, and its response lands in memory. A machine-local source is read by the harness with the operator's own tools. The harness receives data, never a bound credential.

**What is fixed and what may change**: the target, the evaluation protocol and the budget hold for the whole run. For a likelihood the protocol takes a ranking metric, ROC-AUC or PR-AUC, and the Brier score for calibration. Each round may choose its own sources, features and model, and its reflection plans the next. A round never reports a metric on the training fold, and it always reports the class balance.

**The loop**: each round runs on the machine's coding agent in a checkout of the connected folder. It declares its environment there, pinned to the platform's ML library set (pandas, numpy, scikit-learn, xgboost, lightgbm, CPU torch). A rule ends the loop when the metric meets the threshold under the protocol, when the reflection judges no round can move it, or when the rounds are spent. A failed validation or a failed round feeds the next round and never fails the run. No step inside the loop asks for approval.

**Budget**: \`maxRounds\` rounds (${String(ML_ANALYSIS_ROUNDS_DEFAULT)} unless named, at most ${String(ML_ANALYSIS_ROUNDS_MAX)}), each bounded by \`roundTimeoutMs\` (${String(ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS / 60_000)} minutes unless named).

**Report**: the frame, the inventory, the metric trajectory with each round's sources, the class balance, the answer and its limits, written to \`${ML_ANALYSIS_RUNS_PREFIX}{runId}/report.json\` beside the inventory and one record per round. One to three learnings go to the skill's ledger, what each data choice yielded among them, and the next run reads them.

**Prerequisites**: a paired machine with a connected folder that is a git repository, and a coding agent installed there.`,
  tags: ['ml', 'analysis', 'data', 'estimation', 'prediction'],
  bundle: {
    workflow: {
      slug: ML_ANALYSIS_SLUG,
      name: 'ML Analysis',
      description:
        'Discover the data a goal in words can use from the access given, frame a fixed target, protocol and threshold, then iterate plan, implement-and-run, validate and reflect on the harness until the goal is met or the budget is spent, and report with artefacts in memory.',
      usage: {
        whenToUse: [
          'The operator asks to calculate, estimate, predict or analyse something over data: start ml-analysis with { goal: their words, bindingId: the connected folder }, plus sources for every bound API the run may call, such as a warehouse, and memoryPath, dataPath or accessNotes where they gave them. Without sources the run calls no API.',
          'The operator gives access rather than tables: the discover step finds the sources, schemas and coverage.',
          'A likelihood over rare outcomes, such as which customers escalate a complaint: the protocol ranks with ROC-AUC or PR-AUC, calibrates with the Brier score and reports the class balance.',
        ],
        whenNotToUse: [
          'A Kaggle competition: that is kaggle-competition-optimizer, which submits to the leaderboard.',
          'A change to a codebase meant to land: that is commission-change.',
          'A question the conversation answers without running code over data.',
        ],
        next: [],
        pitfalls: [
          'The rounds run in a checkout of the folder at its last commit. A file in the folder that is not committed is not in the checkout, so name such data through memoryPath instead.',
          'A bound source reaches the rounds only as an extract of up to 1 MB that a plan names. Plan a query that aggregates or samples where a table is larger.',
          'The frame fixes the metric and the threshold from the words. Name the target in the goal, such as "AUC above 0.8", where it matters.',
          'An unmet goal is an answer, not a failure: the report gives the best validated result and how far it is from the threshold.',
        ],
      },
      goal: 'Turn a goal in words and access to data into a data inventory and a fixed target, protocol and threshold, then iterate plan, implement-and-run, validate and reflect until a round meets the threshold under the protocol or the budget is spent, and report the trajectory, the class balance and the artefacts in memory with learnings for the next run.',
      mode: 'process' as const,
      outcomes: [
        {
          id: 'goal-met',
          name: 'Goal met',
          evaluator: {
            type: 'threshold' as const,
            metric: 'goalMet',
            operator: 'gte' as const,
            target: 1,
          },
        },
      ],
      runInputs: ML_ANALYSIS_RUN_INPUTS,
      tasks: ML_ANALYSIS_TASKS,
      stateVariables: [
        stateVariable('goalStatement', 'Goal', 'The goal as the frame stated it.'),
        stateVariable(
          'accessWarning',
          'Access warning',
          'What the goal needs that the access given cannot reach, such as API data with no sources named. null when the access fits the goal.',
        ),
        stateVariable(
          'outcome',
          'Outcome',
          'How the loop ended: goal_met, stopped, budget_spent or unfinished.',
        ),
        stateVariable(
          'goalMet',
          'Goal met',
          '1 when a round met the threshold under the protocol.',
        ),
        stateVariable(
          'metricValue',
          'Final metric',
          'The metric of the round that ended the loop.',
        ),
        stateVariable('headline', 'Headline', 'The report’s one-sentence answer.'),
        stateVariable('reportPath', 'Report', 'The memory path of the report.'),
      ],
      output: {
        primary: 'headline',
        guidance:
          'Report accessWarning first where it is set. Then give the headline, the answer and the class balance, and the frame the run fixed: target, protocol and threshold. Give the outcome, the metric and the sources per round, and name reportPath for the report, inventory and round records. An unmet goal is reported as the best validated result and its distance from the threshold.',
      },
      iteration: { auto: false, maxConsecutiveRuns: 1, stopOnOutcomesMet: true, cooldownMs: 0 },
      budget: {
        maxDurationMs:
          ML_ANALYSIS_SURVEY_TIMEOUT_MS +
          ML_ANALYSIS_ROUNDS_MAX * ML_ANALYSIS_ROUND_TIMEOUT_MAX_MS +
          30 * 60_000,
      },
    },
    manifest: {
      skillId: ML_ANALYSIS_SLUG,
      name: 'ML Analysis',
      goal: {
        type: 'objective' as const,
        criteria: [
          {
            id: 'data-discovered',
            description:
              'The sources the access reaches are surveyed into an inventory with each source’s shape, coverage and lane.',
          },
          {
            id: 'goal-framed',
            description:
              'The operator’s words are framed as a fixed target, an evaluation protocol with one metric and its direction, and a success threshold, shown in the report.',
          },
          {
            id: 'honest-metric',
            description:
              'Every metric the report counts was measured off the training fold under the protocol, beside the class balance.',
          },
          {
            id: 'report-recorded',
            description:
              'The report, the inventory, the metric trajectory and each round with its code and artefacts are in memory, and the learnings are recorded.',
          },
        ],
      },
      mode: 'process' as const,
    },
    evalSuite: {
      goalCriteria: [],
      taskCriteria: {
        [DISCOVER_TASK_ID]: [
          {
            name: 'inventory-summarised',
            type: 'contains' as const,
            inField: 'summary',
            pattern: '\\S',
          },
        ],
        [FRAME_TASK_ID]: [
          {
            name: 'goal-stated',
            type: 'contains' as const,
            inField: 'goalStatement',
            pattern: '\\S',
          },
        ],
        [GOAL_CHECK_TASK_ID]: [
          {
            name: 'goal-met',
            type: 'threshold' as const,
            metric: 'goalMet',
            operator: 'gte' as const,
            target: 1,
          },
        ],
        [REPORT_TASK_ID]: [
          {
            name: 'answer-given',
            type: 'contains' as const,
            inField: 'answer',
            pattern: '\\S',
          },
          {
            name: 'class-balance-reported',
            type: 'contains' as const,
            inField: 'classBalance',
            pattern: '\\S',
          },
        ],
      },
      trajectoryCriteria: [],
      weights: { goal: 0, task: 1.0, trajectory: 0 },
      createdAt: CATALOG_EPOCH,
      updatedAt: CATALOG_EPOCH,
      createdBy: 'platform',
    },
    activation: {
      triggerPatterns: [
        'calculate',
        'estimate',
        'predict',
        'analyze',
        'analyse',
        'likelihood',
        'forecast',
        'train a model',
        'from this data',
        'on this dataset',
      ],
      activationHint:
        'The operator asks to calculate, estimate, predict or analyse something over data, giving access to a warehouse, APIs, a memory document or a folder. Start one run per question with goal, bindingId and the access given. The skill finds the data, fixes the metric and iterates until it meets the goal or spends maxRounds.',
      prerequisites: [],
      priority: 50,
    },
    rationale:
      'Rules resolve the access, every plan and every goal check, and no approval stands in the graph. The harness surveys machine sources and an agent surveys bound APIs. The API lane lands samples and extracts in memory, so credentials stay in bindings. One agent writes the inventory with each lane and one fixes target and protocol. Each round runs on the harness under an outputSchema, and a small agent reflects and plans the next. A failed round or validation feeds the next round. Only the goal check and the budget end the loop. Agent tasks name no model.',
  },
};

export { ML_ANALYSIS };
