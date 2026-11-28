import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  deriveOpBoundProducerShapes,
  materializeAndValidateSkillConfig,
  outputContractViolations,
  runSkillTasks,
  validateAgentOpTaskOnlyTools,
  validateWhenExpression,
  validateWorkflowGraph,
  type TaskAnswer,
} from '@aflow/cybernetic-runtime';
import {
  getOperation,
  inferTaskType,
  predicateExpressions,
  SkillComposeBundleSchema,
  toJsonSchemaSync,
  type WorkflowTask,
} from '@aflow/schemas';
import { getSkillCatalogEntry } from '../skillCatalog.js';
import {
  extractTaskId,
  FRAME_TASK_ID,
  gateTaskId,
  GOAL_CHECK_TASK_ID,
  ML_ANALYSIS,
  planTaskId,
  RECORD_LEARNINGS_TASK_ID,
  reflectTaskId,
  REPORT_TASK_ID,
  runTaskId,
  WRITE_REPORT_TASK_ID,
  vetTaskId,
  writeRoundTaskId,
} from '../skillCatalog/mlAnalysis.js';
import {
  DISCOVER_TASK_ID,
  readSampleTaskId,
  sampleTaskId,
  SURVEY_APIS_TASK_ID,
  SURVEY_MACHINE_TASK_ID,
  WRITE_INVENTORY_TASK_ID,
  VET_SAMPLES_TASK_ID,
} from '../skillCatalog/mlAnalysisData.js';
import { vetApiCalls } from '../skillCatalog/mlAnalysisVet.js';
import {
  ML_ANALYSIS_ENVIRONMENT,
  ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS,
  ML_ANALYSIS_ROUNDS_MAX,
  ML_ANALYSIS_RUNS_PREFIX,
  ML_ANALYSIS_SLUG,
  ROUND_RESULT_SCHEMA,
} from '../skillCatalog/mlAnalysisShape.js';

const wf = ML_ANALYSIS.bundle.workflow;
const tasks = deriveOpBoundProducerShapes(wf.tasks as unknown as WorkflowTask[]);
const byId = new Map(tasks.map((t) => [t.taskId, t] as const));
const ROUNDS = Array.from({ length: ML_ANALYSIS_ROUNDS_MAX }, (_, i) => i + 1);

const RUN_ID = '3f2b1c4d-5e6f-4a70-8b9c-0d1e2f3a4b5c';
const SAMPLE_CSV = readFileSync(
  new URL('./fixtures/mlAnalysisSample.csv', import.meta.url),
  'utf8',
);
const MEMORY_PATH = '/data/customers.csv';
const runDir = `${ML_ANALYSIS_RUNS_PREFIX}${RUN_ID}`;

describe('ML Analysis is a valid skill bundle', () => {
  it('is registered in the skill catalog', () => {
    const entry = getSkillCatalogEntry(ML_ANALYSIS_SLUG);
    expect(entry?.bundle.workflow.slug).toBe(ML_ANALYSIS_SLUG);
    expect(entry?.bundle.manifest.skillId).toBe(ML_ANALYSIS_SLUG);
  });

  it('parses as a SkillComposeBundle', () => {
    const parsed = SkillComposeBundleSchema.safeParse(ML_ANALYSIS.bundle);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues.slice(0, 5), null, 2));
  });

  it('passes the validation its install runs, with no advisory', () => {
    const bundle = ML_ANALYSIS.bundle;
    const { validity } = materializeAndValidateSkillConfig({
      tasks: wf.tasks,
      stateVariables: wf.stateVariables,
      output: wf.output,
      runInputs: wf.runInputs,
      mode: wf.mode,
      bundle: { taskCriteria: bundle.evalSuite?.taskCriteria, evalSuite: bundle.evalSuite },
      campaign: {
        goal: bundle.manifest.goal,
        outcomes: wf.outcomes,
        goalCriteria: bundle.evalSuite?.goalCriteria,
      },
    });
    expect(validity.diagnostics.map((d) => `${d.code}: ${d.detail}`)).toEqual([]);
    expect(validity.advisories.map((d) => `${d.code}: ${d.detail}`)).toEqual([]);
    expect(validity.status).toBe('valid');
  });

  it('passes validateWorkflowGraph after derivation', () => {
    expect(validateWorkflowGraph(tasks, wf.stateVariables, wf.output)).toEqual([]);
  });

  it('writes every when clause in the supported grammar', () => {
    for (const t of wf.tasks) {
      if (!t.when) continue;
      for (const expression of predicateExpressions(t.when)) {
        expect(validateWhenExpression(expression), t.taskId).toBeNull();
      }
    }
  });

  it('derives the report learnings from workflow.learn', () => {
    const report = byId.get(REPORT_TASK_ID)!;
    const learnings = (report.outputContract?.schema as { properties: { learnings: unknown } })
      .properties.learnings;
    const opLearnings = (
      toJsonSchemaSync(getOperation('workflow.learn')!.inputZod) as {
        properties: { learnings: unknown };
      }
    ).properties.learnings;
    expect(learnings).toEqual(opLearnings);
  });

  it('gives agents no operation-task-only tool, no pinned model and only read tools', () => {
    expect(validateAgentOpTaskOnlyTools(wf.tasks)).toBeNull();
    const agents = wf.tasks.filter((t) => inferTaskType(t) === 'agent');
    expect(agents.map((t) => t.taskId)).toEqual([
      SURVEY_APIS_TASK_ID,
      DISCOVER_TASK_ID,
      FRAME_TASK_ID,
      ...ROUNDS.map(reflectTaskId),
      REPORT_TASK_ID,
    ]);
    for (const agent of agents) {
      expect(agent.model, agent.taskId).toBeUndefined();
      const operations = agent.context?.capabilities?.operations ?? [];
      expect(operations, agent.taskId).toEqual(
        agent.taskId === SURVEY_APIS_TASK_ID
          ? ['api.definition.list', 'api.definition.get', 'api.binding.list']
          : [],
      );
      for (const op of operations) expect(getOperation(op)?.accessMode, op).toBe('read');
    }
  });

  it('holds no approval and no human task', () => {
    expect(wf.tasks.filter((t) => inferTaskType(t) === 'human')).toEqual([]);
  });

  it('implements every round on host.harness.run with the round outputSchema, optional', () => {
    for (const round of ROUNDS) {
      const run = byId.get(runTaskId(round))!;
      expect(run.operation).toBe('host.harness.run');
      expect(run.optional).toBe(true);
      const template = run.inputTemplate as Record<string, unknown>;
      expect(template['outputSchema']).toEqual(ROUND_RESULT_SCHEMA);
      expect((template['inputs'] as Record<string, unknown>)['environment']).toEqual(
        ML_ANALYSIS_ENVIRONMENT,
      );
    }
    expect(wf.tasks.some((t) => t.operation?.startsWith('compute.'))).toBe(false);
  });

  it('hands the harness data only: no harness task reads an API-lane call directly', () => {
    const harnessTasks = wf.tasks.filter((t) => t.operation === 'host.harness.run');
    expect(harnessTasks.map((t) => t.taskId)).toEqual([
      SURVEY_MACHINE_TASK_ID,
      ...ROUNDS.map(runTaskId),
    ]);
    for (const task of harnessTasks) {
      for (const [name, binding] of Object.entries(task.inputBindings ?? {})) {
        expect(['connection_binding', 'artifact_binding'], name).not.toContain(binding.kind);
        if (binding.kind !== 'task_output') continue;
        expect(byId.get(binding.taskId)?.operation ?? '', `${task.taskId}.${name}`).not.toMatch(
          /^api\.http\./,
        );
      }
    }
    const apiLane = wf.tasks.filter((t) => t.operation?.startsWith('api.http.'));
    for (const task of apiLane) {
      expect(inferTaskType(task), task.taskId).toBe('operation');
      const saveTo = (task.inputTemplate as { response?: { saveTo?: unknown } }).response?.saveTo;
      expect(saveTo, task.taskId).toBeDefined();
    }
  });

  it('measures nowhere on the training fold, and reports the class balance', () => {
    const props = ROUND_RESULT_SCHEMA.properties;
    expect(props.evaluatedOn.enum).not.toContain('train');
    expect(props.evaluatedOn.enum.some((e) => e.includes('train'))).toBe(false);
    expect(ROUND_RESULT_SCHEMA.required).toContain('classBalance');
    expect(byId.get(REPORT_TASK_ID)?.outputContract?.schema?.['required']).toContain(
      'classBalance',
    );
  });

  it('pins the reference library set of the ML image', () => {
    const dockerfile = readFileSync(
      new URL('../../../../docker/Dockerfile.python-ml', import.meta.url),
      'utf8',
    );
    for (const [name, version] of Object.entries(ML_ANALYSIS_ENVIRONMENT.packages)) {
      expect(dockerfile, name).toContain(`${name}==${version}`);
    }
  });

  it('declares the budget, the access inputs and the activation', () => {
    expect(wf.budget?.maxDurationMs).toBeGreaterThan(0);
    const ids = (wf.runInputs ?? []).map((i) => i.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'goal',
        'bindingId',
        'sources',
        'accessNotes',
        'memoryPath',
        'dataPath',
        'maxRounds',
        'roundTimeoutMs',
      ]),
    );
    for (const verb of ['calculate', 'estimate', 'predict', 'analyze', 'likelihood']) {
      expect(ML_ANALYSIS.bundle.activation?.triggerPatterns).toContain(verb);
    }
  });
});

// --- The smoke run: the graph end to end on a mock harness and API lane -----

type Row = Record<string, number>;

function parseCsv(content: string): Row[] {
  const [header, ...lines] = content.trim().split('\n');
  const columns = header!.split(',');
  return lines.map((line) => {
    const values = line.split(',').map(Number);
    return Object.fromEntries(columns.map((c, i) => [c, values[i]!]));
  });
}

function auc(rows: Row[], feature: string): number {
  const pos = rows.filter((r) => r['escalated'] === 1);
  const neg = rows.filter((r) => r['escalated'] === 0);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const p of pos) {
    for (const n of neg)
      wins += p[feature]! > n[feature]! ? 1 : p[feature] === n[feature] ? 0.5 : 0;
  }
  return wins / (pos.length * neg.length);
}

/**
 * A mock harness. It reads the round's first landed extract, ranks the
 * customers by the plan's feature, and measures on the held-out quarter.
 */
function mockHarness(
  input: Record<string, unknown>,
  options: { validated?: boolean; heldOutRows?: (rows: Row[]) => Row[] } = {},
): Record<string, unknown> {
  const inputs = input['inputs'] as Record<string, unknown>;
  const data = inputs['data'] as {
    extracts: Array<{ content: string }>;
    memory?: { content: string };
  };
  const content = data.extracts[0]?.content ?? data.memory?.content ?? SAMPLE_CSV;
  const rows = parseCsv(content);
  const feature =
    (inputs['plan'] as { features?: string } | undefined)?.features ?? 'tenure_months';
  const train = rows.filter((_, i) => i % 4 !== 3);
  const heldOut = (options.heldOutRows ?? ((r: Row[]) => r.filter((_, i) => i % 4 === 3)))(rows);
  const max = Math.max(...train.map((r) => r[feature]!));
  const brier =
    heldOut.reduce((s, r) => s + (r[feature]! / max - r['escalated']!) ** 2, 0) / heldOut.length;
  const metricValue = auc(heldOut, feature);
  const count = (rs: Row[]) => ({
    positives: rs.filter((r) => r['escalated'] === 1).length,
    total: rs.length,
  });
  return {
    result: {
      approach: `rank by ${feature}`,
      dataUsed: [`${String(rows.length)} rows`],
      metricValue,
      metrics: { 'ROC-AUC': metricValue, 'PR-AUC': metricValue * 0.9, Brier: brier },
      evaluatedOn: 'held_out',
      classBalance: { train: count(train), heldOut: count(heldOut) },
      validation: {
        method: 'held-out quarter of the customers',
        passed: options.validated ?? true,
        detail: `AUC ${metricValue.toFixed(3)} on ${String(heldOut.length)} rows`,
      },
      findings: `${feature} ranks escalation with AUC ${metricValue.toFixed(2)}.`,
      inventoryAdditions: [],
      environment: 'requirements.txt pins pandas==2.2.3 and scikit-learn==1.6.1',
      code: `score = df["${feature}"]`,
      artefacts: [{ name: 'metrics', kind: 'table', content: `auc,${metricValue.toFixed(3)}` }],
      problems: [],
    },
    harness: { id: 'claude' },
  };
}

const source = (id: string, lane: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: lane === 'harness' ? 'file' : 'api',
  lane,
  access: `${id} access`,
  apiId: null,
  bindingId: null,
  endpointIds: [],
  shape: 'customer_id, tenure_months, prior_complaints, escalated',
  coverage: 'Every customer of the last year.',
  ...extra,
});

const COMPLAINTS = source('complaints-api', 'api', {
  apiId: 'complaints',
  bindingId: 'complaints-prod',
  endpointIds: ['export'],
});
const WAREHOUSE = source('warehouse', 'api', {
  kind: 'warehouse',
  apiId: 'bigquery',
  endpointIds: ['jobs_query'],
});
const FOLDER = source('folder-csv', 'harness', { access: 'data/customers.csv' });

const COMPLAINTS_CALL = {
  sourceId: 'complaints-api',
  apiId: 'complaints',
  endpointId: 'export',
  params: { limit: 20 },
  bindingId: 'complaints-prod',
  purpose: 'Read the complaint export fields.',
};
const WAREHOUSE_CALL = {
  sourceId: 'warehouse',
  apiId: 'bigquery',
  endpointId: 'jobs_query',
  params: {
    body: { query: 'SELECT customer_id, prior_complaints, escalated FROM bank.customers' },
  },
  bindingId: null,
  purpose: 'Read the prior complaint count per customer.',
};

/** The APIs the operator grants this run. The warehouse query is a POST that only reads. */
const SOURCES = [
  { apiId: 'complaints', bindingId: 'complaints-prod' },
  { apiId: 'bigquery', readEndpoints: ['jobs_query'] },
];

const endpoint = (endpointId: string, method: string) => ({
  endpointId,
  name: endpointId,
  method,
  pathTemplate: `/${endpointId}`,
  params: [],
  tags: [],
});

/** The space's definitions, as api.definition.list gives them, with one API the operator did not grant. */
const DEFINITIONS = [
  {
    apiId: 'complaints',
    name: 'Complaints',
    version: '1',
    endpoints: [endpoint('export', 'GET'), endpoint('delete_case', 'DELETE')],
    tags: [],
  },
  {
    apiId: 'bigquery',
    name: 'BigQuery',
    version: '2',
    endpoints: [endpoint('jobs_query', 'POST'), endpoint('insert_rows', 'POST')],
    tags: [],
  },
  {
    apiId: 'payments',
    name: 'Payments',
    version: '1',
    endpoints: [endpoint('list_payments', 'GET')],
    tags: [],
  },
];

const API_SURVEY = {
  sources: [COMPLAINTS, WAREHOUSE],
  sampleCalls: [COMPLAINTS_CALL],
  notes: 'Two bound APIs bear on complaints.',
};

const INVENTORY = {
  sources: [COMPLAINTS, WAREHOUSE, FOLDER],
  gaps: ['No regulator outcome per complaint.'],
  summary: 'Complaints, prior complaint counts and tenure per customer.',
};

const FRAME = {
  goalStatement: 'Rank customers by the likelihood they escalate a complaint to the central bank.',
  question: 'Which customers are likely to escalate a complaint?',
  kind: 'likelihood',
  target: {
    definition: 'escalated = 1 where a complaint reached the central bank.',
    population: 'Every customer with a complaint in the last year.',
    positive: 'Escalated to the central bank.',
  },
  protocol: {
    split: 'Hold out every fourth customer, so the held-out data holds positives.',
    metric: {
      name: 'ROC-AUC',
      definition: 'ROC-AUC of the score on the held-out customers.',
      direction: 'maximize',
      threshold: 0.9,
    },
    secondaryMetrics: ['PR-AUC', 'Brier'],
  },
  firstPlan: {
    sources: ['complaints-api'],
    extracts: [COMPLAINTS_CALL],
    features: 'tenure_months',
    model: 'rank by one feature',
    rationale: 'Start from the complaint export.',
  },
  assumptions: ['The operator named no threshold, so 0.9 is the frame’s choice.'],
  accessWarning: null,
};

const NEXT_PLAN = {
  sources: ['warehouse', 'complaints-api'],
  extracts: [WAREHOUSE_CALL, COMPLAINTS_CALL],
  features: 'prior_complaints',
  model: 'rank by one feature',
  rationale: 'Tenure ranked weakly. Prior complaints sit in the warehouse.',
};

const reflection = (stop = false) => ({
  assessment: 'The metric misses the threshold.',
  worked: ['The held-out split held four positives.'],
  failed: ['Tenure alone ranks weakly.'],
  dataYield: 'complaints-api tenure_months gave AUC 0.77.',
  nextPlan: NEXT_PLAN,
  stop,
});

const LEARNINGS = [
  {
    id: 'prior-complaints-rank',
    category: 'worked',
    kind: 'search_heuristic',
    observation:
      'Warehouse prior_complaints ranked escalation at AUC 1.0, against 0.77 for tenure.',
    recommendation: 'Start from the warehouse prior complaint count.',
    confidence: 'medium',
    source: 'agent',
  },
];

const REPORT = {
  headline: 'Prior complaints rank escalation within the threshold: AUC 1.0.',
  answer: 'Customers with three or more prior complaints escalate. Held-out AUC 1.0.',
  classBalance: 'Train 4 of 60 positive. Held out 4 of 20 positive.',
  report:
    '# Report\n\n| round | sources | AUC |\n| 1 | complaints-api | 0.77 |\n| 2 | warehouse | 1.0 |',
  runSummary: 'Tenure missed the threshold. Prior complaints from the warehouse met it in round 2.',
  learnings: LEARNINGS,
};

/** An agent fixture is held to its task's output contract, as the orchestrator holds it. */
function agentAnswer(taskId: string, output: Record<string, unknown>): Record<string, unknown> {
  const schema = byId.get(taskId)?.outputContract?.schema;
  if (schema) expect(outputContractViolations(schema, output), taskId).toEqual([]);
  return output;
}

/** A harness fixture is held to the outputSchema its task hands the harness lane. */
function harnessAnswer(
  task: string,
  input: Record<string, unknown>,
  answer: Record<string, unknown>,
) {
  const schema = input['outputSchema'] as Record<string, unknown>;
  expect(outputContractViolations(schema, answer['result']), task).toEqual([]);
  return answer;
}

type Overrides = Record<string, (input: Record<string, unknown>) => TaskAnswer>;

function smoke(inputs: Record<string, unknown> = {}, overrides: Overrides = {}) {
  const apiCalls: Array<Record<string, unknown>> = [];
  const run = runSkillTasks(
    tasks,
    {
      goal: 'likelihood a customer escalates a complaint to the central bank',
      bindingId: 'hb_lab',
      sources: SOURCES,
      ...inputs,
    },
    (taskId, input) => {
      const override = overrides[taskId];
      if (override) return override(input);
      const task = byId.get(taskId)!;
      if (task.operation === 'api.definition.list') {
        return { apis: DEFINITIONS, count: DEFINITIONS.length };
      }
      if (task.operation === 'api.http.call') {
        apiCalls.push(input);
        const saveTo = (input['response'] as { saveTo: { path: string } }).saveTo.path;
        return { statusCode: 200, savedTo: saveTo, sizeBytes: SAMPLE_CSV.length };
      }
      if (task.operation === 'memory.store.get') {
        const target = input['target'] as { path: string };
        const head = input['byteRange'] !== undefined;
        return {
          stat: { path: target.path, sizeBytes: SAMPLE_CSV.length },
          data: head ? SAMPLE_CSV.slice(0, 8192) : SAMPLE_CSV,
        };
      }
      if (taskId === 'list-folder') {
        return { entries: [{ path: 'data/customers.csv', kind: 'file' }], truncated: false };
      }
      if (taskId === SURVEY_MACHINE_TASK_ID) {
        return harnessAnswer(taskId, input, {
          result: {
            sources: [FOLDER],
            notes: 'Read data/customers.csv. No signed-in tool answered.',
          },
          harness: { id: 'claude' },
        });
      }
      if (taskId === SURVEY_APIS_TASK_ID) return agentAnswer(taskId, API_SURVEY);
      if (taskId === DISCOVER_TASK_ID) return agentAnswer(taskId, INVENTORY);
      if (taskId === FRAME_TASK_ID) return agentAnswer(taskId, FRAME);
      if (taskId.startsWith('run-')) return harnessAnswer(taskId, input, mockHarness(input));
      if (taskId.startsWith('reflect-')) return agentAnswer(taskId, reflection());
      if (taskId === REPORT_TASK_ID) return agentAnswer(taskId, REPORT);
      if (task.operation === 'memory.store.put') return { path: input['path'], version: 1 };
      if (taskId === RECORD_LEARNINGS_TASK_ID) {
        return { recorded: LEARNINGS.length, totalRecordedLearnings: LEARNINGS.length };
      }
      return 'fail';
    },
    wf.stateVariables,
    { runId: RUN_ID },
  );
  return { ...run, apiCalls };
}

type Smoke = ReturnType<typeof smoke>;
const status = (run: Smoke, taskId: string) => run.statuses.get(taskId);
const failedRequired = (run: Smoke) =>
  [...run.statuses].filter(([id, s]) => s === 'failed' && byId.get(id)?.optional !== true);
const harnessInputs = (run: Smoke, round: number) =>
  run.inputs.get(runTaskId(round))!['inputs'] as Record<string, unknown>;

describe('ML Analysis discovers the data before it frames the goal', () => {
  it('surveys both lanes, lands a sample by the API lane and writes the inventory', () => {
    const run = smoke();
    expect(failedRequired(run)).toEqual([]);
    const order = (id: string) => run.ran.indexOf(id);
    for (const survey of [SURVEY_MACHINE_TASK_ID, SURVEY_APIS_TASK_ID]) {
      expect(status(run, survey)).toBe('succeeded');
      expect(order(survey)).toBeLessThan(order(DISCOVER_TASK_ID));
    }
    expect(order(VET_SAMPLES_TASK_ID)).toBeLessThan(order(sampleTaskId(1)));
    expect(order(readSampleTaskId(1))).toBeLessThan(order(DISCOVER_TASK_ID));
    expect(order(DISCOVER_TASK_ID)).toBeLessThan(order(FRAME_TASK_ID));
    expect(status(run, sampleTaskId(2))).toBe('skipped');

    expect(run.inputs.get(sampleTaskId(1))).toEqual({
      apiId: 'complaints',
      endpointId: 'export',
      params: { limit: 20 },
      bindingId: 'complaints-prod',
      response: { saveTo: { path: `${runDir}/samples/1`, indexing: 'disabled' } },
    });
    expect(run.inputs.get(DISCOVER_TASK_ID)?.['sample1']).toMatchObject({
      path: `${runDir}/samples/1`,
      head: SAMPLE_CSV,
    });
    expect(run.inputs.get(DISCOVER_TASK_ID)?.['machineSurvey']).toMatchObject({
      sources: [FOLDER],
    });

    const inventory = run.inputs.get(WRITE_INVENTORY_TASK_ID)!;
    expect(inventory['path']).toBe(`${runDir}/inventory.json`);
    expect(inventory['content']).toEqual({ inlineJson: INVENTORY });
    expect(run.inputs.get(FRAME_TASK_ID)?.['inventory']).toEqual(INVENTORY);
    expect(harnessInputs(run, 1)['inventory']).toEqual(INVENTORY);
  });

  it('records the lane of every source in the inventory', () => {
    const run = smoke();
    const lanes = Object.fromEntries(
      (run.outputs.get(DISCOVER_TASK_ID)!['sources'] as Array<{ id: string; lane: string }>).map(
        (s) => [s.id, s.lane],
      ),
    );
    expect(lanes).toEqual({ 'complaints-api': 'api', warehouse: 'api', 'folder-csv': 'harness' });
  });

  it('goes on to frame and iterate where both surveys fail', () => {
    const run = smoke(
      {},
      { [SURVEY_MACHINE_TASK_ID]: () => 'fail', [SURVEY_APIS_TASK_ID]: () => 'fail' },
    );
    expect(failedRequired(run)).toEqual([]);
    expect(status(run, sampleTaskId(1))).toBe('skipped');
    expect(run.inputs.get(DISCOVER_TASK_ID)).toMatchObject({
      surveyMachineFailure: 'the survey-machine task failed',
      surveyApisFailure: 'the survey-apis task failed',
    });
    expect(status(run, FRAME_TASK_ID)).toBe('succeeded');
    expect(status(run, REPORT_TASK_ID)).toBe('succeeded');
  });
});

describe('ML Analysis iterates on a mock harness and a mock API lane', () => {
  it('frames, iterates until a round meets the goal under the protocol, reports and learns', () => {
    const run = smoke();
    expect(failedRequired(run)).toEqual([]);
    const order = (id: string) => run.ran.indexOf(id);
    expect(order(FRAME_TASK_ID)).toBeLessThan(order(planTaskId(1)));
    expect(order(extractTaskId(1, 1))).toBeLessThan(order(runTaskId(1)));
    expect(order(gateTaskId(1))).toBeLessThan(order(runTaskId(2)));
    expect(run.outputs.get(gateTaskId(1))?.['decision']).toBe('continue');
    expect(run.outputs.get(gateTaskId(2))?.['decision']).toBe('met');
    for (const round of [3, 4, 5]) expect(status(run, runTaskId(round))).toBe('skipped');
    expect(run.outputs.get(GOAL_CHECK_TASK_ID)).toMatchObject({
      decision: 'goal_met',
      goalMet: 1,
      endedAtRound: 2,
    });
    expect(status(run, RECORD_LEARNINGS_TASK_ID)).toBe('succeeded');
    expect(run.inputs.get(RECORD_LEARNINGS_TASK_ID)).toEqual({ learnings: LEARNINGS });
    expect(run.state).toMatchObject({ goalMet: 1, outcome: 'goal_met' });
  });

  it('lets each round choose its sources while the target, protocol and budget stay fixed', () => {
    const run = smoke();
    expect(run.outputs.get(planTaskId(1))?.['decision']).toBe('framed');
    expect(run.outputs.get(planTaskId(2))?.['decision']).toBe('reflected');
    expect((harnessInputs(run, 1)['plan'] as { sources: string[] }).sources).toEqual([
      'complaints-api',
    ]);
    expect((harnessInputs(run, 2)['plan'] as { sources: string[] }).sources).toEqual([
      'warehouse',
      'complaints-api',
    ]);
    const fixed = {
      target: FRAME.target,
      protocol: FRAME.protocol,
      budget: { maxRounds: 3, roundTimeoutMs: ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS },
    };
    expect(harnessInputs(run, 1)['fixed']).toEqual(fixed);
    expect(harnessInputs(run, 2)['fixed']).toEqual(fixed);

    // The warehouse call names no binding, so the space's binding is used.
    expect(run.inputs.get(extractTaskId(2, 1))).toEqual({
      apiId: 'bigquery',
      endpointId: 'jobs_query',
      params: WAREHOUSE_CALL.params,
      response: { saveTo: { path: `${runDir}/rounds/2/extract-1`, indexing: 'disabled' } },
    });
    expect(status(run, extractTaskId(1, 2))).toBe('skipped');
    expect(status(run, extractTaskId(2, 2))).toBe('succeeded');
  });

  it('hands the harness the landed data, never a call to make', () => {
    const run = smoke();
    const data = harnessInputs(run, 2)['data'] as { extracts: unknown[] };
    expect(data.extracts).toMatchObject([
      { path: `${runDir}/rounds/2/extract-1`, content: SAMPLE_CSV },
      { path: `${runDir}/rounds/2/extract-2`, content: SAMPLE_CSV },
    ]);
    // Every bound call went through the API lane: one sample and three extracts.
    expect(
      run.apiCalls.map((c) => (c['response'] as { saveTo: { path: string } }).saveTo.path),
    ).toEqual([
      `${runDir}/samples/1`,
      `${runDir}/rounds/1/extract-1`,
      `${runDir}/rounds/2/extract-1`,
      `${runDir}/rounds/2/extract-2`,
    ]);
  });

  it('writes each round, the class balance and the trajectory with its sources to memory', () => {
    const run = smoke();
    const round1 = run.inputs.get(writeRoundTaskId(1))!;
    expect(round1['path']).toBe(`${runDir}/rounds/1.json`);
    expect(round1['content']).toMatchObject({
      inlineJson: {
        round: 1,
        decision: 'continue',
        plan: FRAME.firstPlan,
        result: { classBalance: { heldOut: { positives: 4, total: 20 } } },
      },
    });
    const report = run.inputs.get(WRITE_REPORT_TASK_ID)!;
    expect(report['path']).toBe(`${runDir}/report.json`);
    const doc = (report['content'] as { inlineJson: Record<string, unknown> }).inlineJson;
    expect(doc['trajectory']).toEqual([
      { round: 1, metricValue: 0.765625, validated: true, sources: ['complaints-api'] },
      { round: 2, metricValue: 1, validated: true, sources: ['warehouse', 'complaints-api'] },
    ]);
    expect(doc).toMatchObject({
      frame: FRAME,
      inventory: INVENTORY,
      classBalance: REPORT.classBalance,
      outcome: { decision: 'goal_met', goalMet: 1, endedAtRound: 2 },
    });
    expect(run.state['reportPath']).toBe(report['path']);
  });

  it('does not meet the goal on a metric measured with no held-out positives', () => {
    const run = smoke(
      {},
      {
        // A metric over the threshold, measured where the held-out data holds no positive.
        [runTaskId(1)]: (input) => {
          const answer = mockHarness(input, {
            heldOutRows: (rows) => rows.filter((r, i) => i % 4 === 3 && r['escalated'] === 0),
          });
          (answer['result'] as Record<string, unknown>)['metricValue'] = 0.95;
          return answer;
        },
      },
    );
    expect(run.outputs.get(runTaskId(1))?.['heldOutPositives']).toBe(0);
    expect(run.outputs.get(gateTaskId(1))?.['decision']).toBe('continue');
    expect(run.outputs.get(gateTaskId(2))?.['decision']).toBe('met');
  });

  it('feeds a failed validation to the next round instead of failing or ending the run', () => {
    const run = smoke(
      {},
      {
        [runTaskId(1)]: (input) =>
          mockHarness(
            { ...input, inputs: { ...(input['inputs'] as object), plan: NEXT_PLAN } },
            { validated: false },
          ),
      },
    );
    expect(failedRequired(run)).toEqual([]);
    expect(run.outputs.get(gateTaskId(1))?.['decision']).toBe('continue');
    expect(run.outputs.get(GOAL_CHECK_TASK_ID)?.['decision']).toBe('goal_met');
  });

  it('feeds a failed round and a failed extract to the reflection and the next round', () => {
    const run = smoke({}, { [extractTaskId(1, 1)]: () => 'fail', [runTaskId(1)]: () => 'fail' });
    expect(failedRequired(run)).toEqual([]);
    expect(status(run, runTaskId(1))).toBe('failed');
    expect(run.inputs.get(reflectTaskId(1))?.['runFailure']).toBe('the run-1 task failed');
    expect(run.outputs.get(gateTaskId(1))?.['decision']).toBe('continue');
    expect(harnessInputs(run, 2)['previous']).toMatchObject({
      round: 1,
      failure: 'the run-1 task failed',
    });
    expect(status(run, REPORT_TASK_ID)).toBe('succeeded');
  });

  it('keeps the last plan where a reflection fails', () => {
    const run = smoke({}, { [reflectTaskId(1)]: () => 'fail' });
    expect(run.outputs.get(planTaskId(2))?.['decision']).toBe('kept');
    expect(harnessInputs(run, 2)['plan']).toEqual(FRAME.firstPlan);
  });

  it('ends on the turn budget, then still reports and records learnings', () => {
    const run = smoke(
      { maxRounds: 2 },
      {
        [reflectTaskId(1)]: () =>
          agentAnswer(reflectTaskId(1), { ...reflection(), nextPlan: FRAME.firstPlan }),
      },
    );
    expect(failedRequired(run)).toEqual([]);
    expect(run.outputs.get(gateTaskId(2))?.['decision']).toBe('budget_spent');
    expect(status(run, runTaskId(3))).toBe('skipped');
    expect(run.outputs.get(GOAL_CHECK_TASK_ID)).toMatchObject({
      decision: 'budget_spent',
      goalMet: 0,
      endedAtRound: 2,
    });
    expect(status(run, RECORD_LEARNINGS_TASK_ID)).toBe('succeeded');
  });

  it('ends where the reflection judges no round can move the metric', () => {
    const run = smoke(
      {},
      { [reflectTaskId(1)]: () => agentAnswer(reflectTaskId(1), reflection(true)) },
    );
    expect(run.outputs.get(gateTaskId(1))?.['decision']).toBe('stopped');
    expect(status(run, runTaskId(2))).toBe('skipped');
    expect(run.outputs.get(GOAL_CHECK_TASK_ID)).toMatchObject({ decision: 'stopped', goalMet: 0 });
  });

  it('reads a named memory document and hands it to every round as data', () => {
    const run = smoke({ memoryPath: MEMORY_PATH });
    expect(status(run, 'read-memory')).toBe('succeeded');
    expect(run.inputs.get(DISCOVER_TASK_ID)?.['memoryPreview']).toMatchObject({
      path: MEMORY_PATH,
    });
    expect((harnessInputs(run, 1)['data'] as Record<string, unknown>)['memory']).toMatchObject({
      path: MEMORY_PATH,
      content: SAMPLE_CSV,
    });
    const noMemory = smoke();
    expect(status(noMemory, 'read-memory')).toBe('skipped');
    expect(
      (harnessInputs(noMemory, 1)['data'] as Record<string, unknown>)['memory'],
    ).toBeUndefined();
  });

  it('surveys the folder path the operator named', () => {
    const run = smoke({ dataPath: 'data', accessNotes: 'gcloud is signed in to project bank-ml' });
    expect(run.inputs.get('list-folder')).toMatchObject({ bindingId: 'hb_lab', path: 'data' });
    expect(run.inputs.get(SURVEY_MACHINE_TASK_ID)?.['inputs']).toMatchObject({
      folderPath: 'data',
      accessNotes: 'gcloud is signed in to project bank-ml',
    });
    expect((harnessInputs(run, 1)['data'] as Record<string, unknown>)['folderPath']).toBe('data');
  });
});

const PAYMENTS_CALL = {
  sourceId: 'payments-api',
  apiId: 'payments',
  endpointId: 'list_payments',
  params: {},
  bindingId: null,
  purpose: 'Read the payments.',
};

/** Round 1 reflects a plan whose first extract the allowlist must reject. */
function planWith(first: Record<string, unknown>) {
  return {
    [reflectTaskId(1)]: () =>
      agentAnswer(reflectTaskId(1), {
        ...reflection(),
        nextPlan: { ...NEXT_PLAN, extracts: [first, WAREHOUSE_CALL] },
      }),
  };
}

type Rejection = { index: number; apiId: string; endpointId: string; reason: string };

describe('ML Analysis keeps the API lane to the APIs granted and their read endpoints', () => {
  it.each([
    ['an API the operator did not name', PAYMENTS_CALL, /not among the sources the operator named/],
    [
      'a write endpoint on a named API',
      { ...COMPLAINTS_CALL, endpointId: 'delete_case' },
      /DELETE endpoint.*may write/,
    ],
    [
      'a POST endpoint the operator did not list as a read',
      { ...WAREHOUSE_CALL, endpointId: 'insert_rows' },
      /POST endpoint.*may write/,
    ],
  ])('rejects %s, never calls it, and routes the rejection to reflection', (_, call, reason) => {
    const run = smoke({}, planWith(call));
    expect(failedRequired(run)).toEqual([]);
    const rejections = run.outputs.get(vetTaskId(2))?.['rejections'] as Rejection[];
    expect(rejections).toHaveLength(1);
    expect(rejections[0]).toMatchObject({
      index: 0,
      apiId: call.apiId,
      endpointId: call.endpointId,
    });
    expect(rejections[0]!.reason).toMatch(reason);
    expect(status(run, extractTaskId(2, 1))).toBe('skipped');
    expect(status(run, extractTaskId(2, 2))).toBe('succeeded');
    const called = run.apiCalls.map((c) => `${String(c['apiId'])}/${String(c['endpointId'])}`);
    expect(called).not.toContain(`${call.apiId}/${call.endpointId}`);
    expect(run.inputs.get(reflectTaskId(2))?.['rejectedCalls']).toEqual(rejections);
    expect((harnessInputs(run, 2)['data'] as Record<string, unknown>)['rejected']).toEqual(
      rejections,
    );
    expect(run.outputs.get(GOAL_CHECK_TASK_ID)?.['decision']).toBe('goal_met');
  });

  it('allows a non-GET endpoint the operator listed as a read, through the binding they named', () => {
    const run = smoke();
    expect(run.outputs.get(vetTaskId(2))?.['rejections']).toEqual([]);
    expect(run.inputs.get(extractTaskId(1, 1))).toMatchObject({ bindingId: 'complaints-prod' });
  });

  it('tells the operator plainly that a run without sources calls no API', () => {
    const guidance = [ML_ANALYSIS.description, ...(wf.usage?.whenToUse ?? [])].join('\n');
    expect(guidance).not.toMatch(/every API bound in the space is a candidate/);
    expect(ML_ANALYSIS.description).toMatch(
      /Leave \`sources\` out and the run calls no API at all/,
    );
    const sourcesInput = wf.runInputs?.find((i) => i.id === 'sources');
    expect(sourcesInput?.description).toMatch(/Absent, the run calls no API/);
  });

  it('warns up front from the frame where the goal needs an API and no source is named', () => {
    const WARNING =
      'The goal names complaint data from the bank’s warehouse, and no sources entry grants it. Add { apiId: "bigquery" } to sources.';
    const run = smoke(
      { sources: undefined },
      { [FRAME_TASK_ID]: () => agentAnswer(FRAME_TASK_ID, { ...FRAME, accessWarning: WARNING }) },
    );
    expect(run.inputs.get(FRAME_TASK_ID)).not.toHaveProperty('sources');
    expect(smoke().inputs.get(FRAME_TASK_ID)?.['sources']).toEqual(SOURCES);
    expect(run.state['accessWarning']).toBe(WARNING);
    expect(run.inputs.get(REPORT_TASK_ID)?.['frame']).toMatchObject({ accessWarning: WARNING });
    expect(status(run, REPORT_TASK_ID)).toBe('succeeded');
  });

  it('calls no API where the operator named no source', () => {
    const run = smoke({ sources: undefined });
    expect(failedRequired(run)).toEqual([]);
    expect(run.apiCalls).toEqual([]);
    expect(status(run, sampleTaskId(1))).toBe('skipped');
    expect(run.inputs.get(DISCOVER_TASK_ID)?.['sampleRejections']).toHaveLength(1);
    expect(status(run, REPORT_TASK_ID)).toBe('succeeded');
  });

  it('rejects every call where the definitions could not be read', () => {
    const run = smoke({}, { 'read-definitions': () => 'fail' });
    expect(failedRequired(run)).toEqual([]);
    expect(run.apiCalls).toEqual([]);
    expect(status(run, REPORT_TASK_ID)).toBe('succeeded');
  });

  it('rejects a call through a binding other than the one the operator named', () => {
    const vetted = vetApiCalls({
      calls: [{ ...COMPLAINTS_CALL, bindingId: 'complaints-other' }],
      sources: SOURCES,
      apis: DEFINITIONS,
    });
    expect(vetted).toMatchObject({ ok: true, value: { calls: [null], allowed: 0 } });
  });
});

describe('ML Analysis meets a class goal only on a counted held-out balance', () => {
  it('does not meet the goal on a round that reports no class balance', () => {
    const run = smoke(
      {},
      {
        [runTaskId(1)]: (input) => {
          const answer = mockHarness({
            ...input,
            inputs: { ...(input['inputs'] as object), plan: NEXT_PLAN },
          });
          (answer['result'] as Record<string, unknown>)['classBalance'] = null;
          return harnessAnswer(runTaskId(1), input, answer);
        },
      },
    );
    expect(run.outputs.get(runTaskId(1))).toMatchObject({ metricValue: 1, validated: true });
    expect(run.outputs.get(runTaskId(1))?.['heldOutPositives']).toBeNull();
    expect(run.outputs.get(gateTaskId(1))?.['decision']).toBe('continue');
    expect(status(run, reflectTaskId(1))).toBe('succeeded');
    expect(run.outputs.get(gateTaskId(2))?.['decision']).toBe('met');
  });

  it('meets the goal without a class balance where the target is not a class', () => {
    const run = smoke(
      {},
      {
        [FRAME_TASK_ID]: () =>
          agentAnswer(FRAME_TASK_ID, {
            ...FRAME,
            kind: 'estimate',
            target: { ...FRAME.target, positive: null },
          }),
        [runTaskId(1)]: (input) => {
          const answer = mockHarness({
            ...input,
            inputs: { ...(input['inputs'] as object), plan: NEXT_PLAN },
          });
          (answer['result'] as Record<string, unknown>)['classBalance'] = null;
          return answer;
        },
      },
    );
    expect(run.outputs.get(gateTaskId(1))?.['decision']).toBe('met');
  });
});
