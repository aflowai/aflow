import type { WorkflowTaskInputBinding } from '@aflow/schemas';
import { entryContract } from './localBrowserRule.js';
import { bind, ctx, out, runInput, SKIP } from './localPrShepherdWiring.js';
import {
  ML_DISCOVER_GOAL,
  ML_SURVEY_APIS_GOAL,
  ML_SURVEY_MACHINE_TASK,
} from './mlAnalysisProse.js';
import {
  API_SURVEY_SCHEMA,
  INVENTORY_SCHEMA,
  MACHINE_SURVEY_SCHEMA,
  ML_ANALYSIS_MEMORY_DATA_MAX_BYTES,
  ML_ANALYSIS_PREVIEW_BYTES,
  ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS,
  ML_ANALYSIS_ROUND_TIMEOUT_MAX_MS,
  ML_ANALYSIS_ROUND_TIMEOUT_MIN_MS,
  ML_ANALYSIS_ROUNDS_DEFAULT,
  ML_ANALYSIS_ROUNDS_MAX,
  ML_ANALYSIS_RUNS_PREFIX,
  ML_ANALYSIS_SAMPLES_MAX,
  ML_ANALYSIS_SOURCES_MAX,
  ML_ANALYSIS_SURVEY_TIMEOUT_MS,
} from './mlAnalysisShape.js';
import { ML_ANALYSIS_VET_DERIVER } from './mlAnalysisVet.js';

/**
 * The ML Analysis skill's input surface and its discover step. The operator
 * gives access, not tables: bound sources, a memory document, a folder. The
 * harness surveys the folder and the machine's own tools, an agent surveys
 * the bound APIs, the API lane lands small samples in memory, and a last
 * agent writes the data inventory with the lane of every source.
 */

export const RESOLVE_ACCESS_TASK_ID = 'resolve-access';
export const READ_MEMORY_TASK_ID = 'read-memory';
export const PEEK_MEMORY_TASK_ID = 'peek-memory';
export const LIST_FOLDER_TASK_ID = 'list-folder';
export const SURVEY_MACHINE_TASK_ID = 'survey-machine';
export const SURVEY_APIS_TASK_ID = 'survey-apis';
export const DISCOVER_TASK_ID = 'discover';
export const WRITE_INVENTORY_TASK_ID = 'write-inventory';
export const READ_DEFINITIONS_TASK_ID = 'read-definitions';
export const VET_SAMPLES_TASK_ID = 'vet-samples';

export const sampleTaskId = (n: number) => `sample-${String(n)}`;
export const readSampleTaskId = (n: number) => `read-sample-${String(n)}`;

const SAMPLES = Array.from({ length: ML_ANALYSIS_SAMPLES_MAX }, (_, i) => i + 1);

export const ML_ANALYSIS_RUN_INPUTS = [
  {
    id: 'goal',
    required: true,
    description:
      'What to calculate, estimate, predict or analyse, in the operator’s words. A target such as "AUC above 0.8" becomes the threshold.',
    schema: { type: 'string', minLength: 1, maxLength: 8000 },
  },
  {
    id: 'bindingId',
    required: true,
    description:
      'The connected folder each round works in, a git repository. The harness surveys it and the machine’s own tools, and every round declares its environment there.',
    schema: { type: 'string', minLength: 1, maxLength: 128 },
  },
  {
    id: 'sources',
    required: false,
    description:
      'Bound sources the operator gives access to, such as a warehouse or a specialised API, each by its API id. The run calls only these APIs, and only their read endpoints: GET or HEAD, or an endpoint listed in readEndpoints, such as a warehouse query sent as POST. Absent, the run calls no API. Tables and fields are found by the discover step.',
    schema: {
      type: 'array',
      maxItems: ML_ANALYSIS_SOURCES_MAX,
      items: {
        type: 'object',
        required: ['apiId'],
        additionalProperties: false,
        properties: {
          apiId: { type: 'string', minLength: 1, maxLength: 128 },
          bindingId: { type: 'string', minLength: 1, maxLength: 128 },
          readEndpoints: {
            type: 'array',
            maxItems: 20,
            items: { type: 'string', minLength: 1, maxLength: 128 },
            description:
              'Endpoints that only read although their method is not GET or HEAD, such as a query endpoint.',
          },
          note: { type: 'string', maxLength: 1000 },
        },
      },
    },
  },
  {
    id: 'accessNotes',
    required: false,
    description:
      'What the operator says about their access, such as a project or a tool signed in on the machine. The surveys read it.',
    schema: { type: 'string', minLength: 1, maxLength: 4000 },
  },
  {
    id: 'memoryPath',
    required: false,
    description: `A memory document holding data as text, up to ${String(ML_ANALYSIS_MEMORY_DATA_MAX_BYTES)} bytes.`,
    schema: { type: 'string', minLength: 1, maxLength: 1024 },
  },
  {
    id: 'dataPath',
    required: false,
    description:
      'Where data sits in the folder, relative to its root. Absent, the folder root. A round sees what the last commit holds.',
    schema: { type: 'string', minLength: 1, maxLength: 1024 },
  },
  {
    id: 'maxRounds',
    required: false,
    description: `The turn budget: how many implement-and-run rounds the run may spend, at most ${String(ML_ANALYSIS_ROUNDS_MAX)}. Absent, ${String(ML_ANALYSIS_ROUNDS_DEFAULT)}.`,
    schema: { type: 'integer', minimum: 1, maximum: ML_ANALYSIS_ROUNDS_MAX },
  },
  {
    id: 'roundTimeoutMs',
    required: false,
    description: `The wall-clock budget of one round, in milliseconds. Absent, ${String(ML_ANALYSIS_ROUND_TIMEOUT_DEFAULT_MS / 60_000)} minutes.`,
    schema: {
      type: 'integer',
      minimum: ML_ANALYSIS_ROUND_TIMEOUT_MIN_MS,
      maximum: ML_ANALYSIS_ROUND_TIMEOUT_MAX_MS,
    },
  },
  {
    id: 'harness',
    required: false,
    description:
      'Which coding agent runs the survey and the rounds. Absent, the space’s preferred coding agent, else the machine’s default.',
    schema: { type: 'string', minLength: 1 },
  },
  {
    id: 'model',
    required: false,
    description:
      'The model the harness runs, as the harness names it. Absent, the model configured on the machine.',
    schema: { type: 'string', minLength: 1 },
  },
];

const RESOLVE_ACCESS_TASK = {
  taskId: RESOLVE_ACCESS_TASK_ID,
  name: 'Resolve the access given',
  goal: 'Decide by rule whether the operator named a memory document, so its read runs. The bound sources and the folder are surveyed either way. No model is asked.',
  type: 'operation' as const,
  operation: 'workflow.run.decide',
  retryability: 'safe' as const,
  maxAttempts: 1,
  // The entry task's contract is the skill's input surface.
  inputContract: entryContract(ML_ANALYSIS_RUN_INPUTS),
  inputBindings: { memoryPath: runInput('memoryPath') },
  context: ctx('workflow.run.decide'),
  inputTemplate: {
    state: { memoryPath: bind('memoryPath') },
    rules: [
      {
        when: { expression: 'state.memoryPath != null' },
        decision: 'memory_given',
        reason: 'A memory document is named, so the run reads it.',
      },
    ],
    otherwise: {
      decision: 'no_memory',
      reason: 'No memory document is named.',
    },
  },
  outputProjection: {
    decision: { path: 'decision', onMissing: 'error' as const },
  },
};

const MEMORY_GIVEN = {
  expression: `tasks.${RESOLVE_ACCESS_TASK_ID}.output.decision == 'memory_given'`,
  onMissingRef: SKIP,
};

const READ_MEMORY_TASK = {
  taskId: READ_MEMORY_TASK_ID,
  name: 'Read the memory document',
  goal: 'Read the memory document the operator named, so each round receives it as data.',
  type: 'operation' as const,
  operation: 'memory.store.get',
  dependsOn: [RESOLVE_ACCESS_TASK_ID],
  when: MEMORY_GIVEN,
  retryability: 'safe' as const,
  inputBindings: { memoryPath: runInput('memoryPath') },
  context: ctx('memory.store.get'),
  inputTemplate: {
    target: { path: bind('memoryPath') },
    view: 'content',
    maxBytes: ML_ANALYSIS_MEMORY_DATA_MAX_BYTES,
  },
  outputProjection: {
    path: { path: 'stat.path', onMissing: 'error' as const },
    content: { path: 'data', onMissing: 'null' as const },
    sizeBytes: { path: 'stat.sizeBytes', onMissing: 'null' as const },
    hasMore: { path: 'range.hasMore', onMissing: 'null' as const },
  },
};

/** The head of a memory document, as the discover step reads it. */
function headRead(path: Record<string, unknown>) {
  return {
    target: { path },
    view: 'content',
    byteRange: { start: 0, end: ML_ANALYSIS_PREVIEW_BYTES },
  };
}

const HEAD_PROJECTION = {
  path: { path: 'stat.path', onMissing: 'error' as const },
  head: { path: 'data', onMissing: 'null' as const },
  sizeBytes: { path: 'stat.sizeBytes', onMissing: 'null' as const },
};

const PEEK_MEMORY_TASK = {
  taskId: PEEK_MEMORY_TASK_ID,
  name: 'Read the head of the memory document',
  goal: `Read the first ${String(ML_ANALYSIS_PREVIEW_BYTES)} bytes of the memory document, so the discover step sees its columns without the whole of it.`,
  type: 'operation' as const,
  operation: 'memory.store.get',
  dependsOn: [READ_MEMORY_TASK_ID],
  when: MEMORY_GIVEN,
  optional: true,
  retryability: 'safe' as const,
  inputBindings: { path: out(READ_MEMORY_TASK_ID, 'path') },
  context: ctx('memory.store.get'),
  inputTemplate: headRead(bind('path')),
  outputProjection: HEAD_PROJECTION,
};

const LIST_FOLDER_TASK = {
  taskId: LIST_FOLDER_TASK_ID,
  name: 'List the data folder',
  goal: 'List the files under the data path of the connected folder, so the surveys see what the folder holds. A failed listing leaves them without it.',
  type: 'operation' as const,
  operation: 'host.file.list',
  dependsOn: [RESOLVE_ACCESS_TASK_ID],
  optional: true,
  retryability: 'safe' as const,
  inputBindings: { bindingId: runInput('bindingId'), dataPath: runInput('dataPath') },
  context: ctx('host.file.list'),
  inputTemplate: {
    bindingId: bind('bindingId'),
    path: { $firstOf: [bind('dataPath'), '.'] },
    recursive: true,
    limit: 200,
  },
  outputProjection: {
    entries: { path: 'entries', onMissing: 'error' as const },
    truncated: { path: 'truncated', onMissing: 'error' as const },
  },
};

const SURVEY_MACHINE_TASK = {
  taskId: SURVEY_MACHINE_TASK_ID,
  name: 'Survey the folder and the machine’s tools',
  goal: 'Run the harness over the folder to survey the machine-local sources: the folder’s data files and the tools the operator has signed in to. It reads schemas and heads, and returns each source with lane harness.',
  type: 'operation' as const,
  operation: 'host.harness.run',
  dependsOn: [RESOLVE_ACCESS_TASK_ID],
  // A failed survey leaves the inventory without machine sources, never the run without an inventory.
  optional: true,
  retryability: 'safe' as const,
  maxAttempts: 1,
  inputBindings: {
    bindingId: runInput('bindingId'),
    harness: runInput('harness'),
    model: runInput('model'),
    goal: runInput('goal'),
    dataPath: runInput('dataPath'),
    accessNotes: runInput('accessNotes'),
  },
  context: ctx('host.harness.run'),
  inputTemplate: {
    bindingId: bind('bindingId'),
    harness: bind('harness'),
    model: bind('model'),
    task: ML_SURVEY_MACHINE_TASK,
    inputs: {
      goal: bind('goal'),
      folderPath: { $firstOf: [bind('dataPath'), '.'] },
      accessNotes: bind('accessNotes'),
    },
    outputSchema: MACHINE_SURVEY_SCHEMA,
    resultRetries: 2,
    timeoutMs: ML_ANALYSIS_SURVEY_TIMEOUT_MS,
  },
  outputProjection: {
    sources: { path: 'result.sources', onMissing: 'error' as const },
    notes: { path: 'result.notes', onMissing: 'error' as const },
  },
};

const SURVEY_APIS_TASK = {
  taskId: SURVEY_APIS_TASK_ID,
  name: 'Survey the bound API sources',
  goal: ML_SURVEY_APIS_GOAL,
  type: 'agent' as const,
  dependsOn: [RESOLVE_ACCESS_TASK_ID],
  optional: true,
  inputBindings: {
    goal: runInput('goal'),
    sources: runInput('sources'),
    accessNotes: runInput('accessNotes'),
  },
  context: {
    strategy: 'scoped' as const,
    contextPolicy: 'auto-optimize' as const,
    learnings: 'active' as const,
    // Definitions and bindings carry no credential. The calls go through the API lane below.
    capabilities: {
      operations: ['api.definition.list', 'api.definition.get', 'api.binding.list'],
      integrations: [],
    },
  },
  outputContract: { schema: API_SURVEY_SCHEMA },
};

/**
 * The space's API definitions with each endpoint's method, read once by
 * rule, so the allowlist can tell a read endpoint from one that may write.
 */
const READ_DEFINITIONS_TASK = {
  taskId: READ_DEFINITIONS_TASK_ID,
  name: 'Read the API definitions',
  goal: 'Read the API definitions the space binds, with the method of every endpoint, so the allowlist can tell which endpoints read. A failed read leaves the allowlist rejecting every call.',
  type: 'operation' as const,
  operation: 'api.definition.list',
  dependsOn: [RESOLVE_ACCESS_TASK_ID],
  optional: true,
  retryability: 'safe' as const,
  context: ctx('api.definition.list'),
  inputTemplate: { enabledOnly: true },
  outputProjection: { apis: { path: 'apis', onMissing: 'error' as const } },
};

/**
 * The allowlist over a list of proposed API-lane calls, by rule: only an API
 * the operator named in `sources`, and only a read endpoint. A rejected
 * call stays in its position as null, and its reason goes on to the agents
 * that read the outcome.
 */
export function vetTask(args: {
  taskId: string;
  name: string;
  dependsOn: string[];
  calls: WorkflowTaskInputBinding;
  when?: { expression: string; onMissingRef: typeof SKIP };
}) {
  return {
    taskId: args.taskId,
    name: args.name,
    goal: 'Decide by rule which proposed API calls the run may make: only an API the operator named in sources, through the binding they named, and only a read endpoint. A rejected call is never made, and its reason goes to the agents that read the outcome. No model is asked.',
    type: 'operation' as const,
    operation: 'workflow.run.derive',
    dependsOn: [...args.dependsOn, READ_DEFINITIONS_TASK_ID],
    ...(args.when !== undefined ? { when: args.when } : {}),
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings: {
      calls: args.calls,
      sources: runInput('sources'),
      apis: out(READ_DEFINITIONS_TASK_ID, 'apis'),
    },
    context: ctx('workflow.run.derive'),
    inputTemplate: {
      deriver: ML_ANALYSIS_VET_DERIVER,
      args: { calls: bind('calls'), sources: bind('sources'), apis: bind('apis') },
    },
    outputProjection: {
      calls: { path: 'value.calls', onMissing: 'error' as const },
      rejections: { path: 'value.rejections', onMissing: 'error' as const },
    },
  };
}

const VET_SAMPLES_TASK = vetTask({
  taskId: VET_SAMPLES_TASK_ID,
  name: 'Allow the sample calls',
  dependsOn: [SURVEY_APIS_TASK_ID],
  calls: out(SURVEY_APIS_TASK_ID, 'sampleCalls'),
});

const sampleCall = (n: number, field: string) =>
  out(VET_SAMPLES_TASK_ID, `calls[${String(n - 1)}].${field}`);

const samplePlanned = (n: number) => ({
  expression: `tasks.${VET_SAMPLES_TASK_ID}.output.calls[${String(n - 1)}].apiId != null`,
  onMissingRef: SKIP,
});

/**
 * An API-lane call that lands its response in memory: the binding holds the
 * credential, and only the landed data travels on.
 */
export function apiLaneCall(path: unknown[]) {
  return {
    apiId: bind('apiId'),
    endpointId: bind('endpointId'),
    params: bind('params'),
    bindingId: { $text: [bind('callBindingId')] },
    response: {
      saveTo: {
        path: { $concat: [ML_ANALYSIS_RUNS_PREFIX, bind('runId'), ...path] },
        indexing: 'disabled',
      },
    },
  };
}

export const API_LANE_PROJECTION = {
  path: { path: 'savedTo', onMissing: 'error' as const },
  sizeBytes: { path: 'sizeBytes', onMissing: 'null' as const },
};

function sampleTask(n: number) {
  return {
    taskId: sampleTaskId(n),
    name: `Land API sample ${String(n)}`,
    goal: 'Call one small read endpoint the API survey chose and the allowlist allowed, through its binding, and land the response in memory for the discover step to inspect.',
    type: 'operation' as const,
    operation: 'api.http.call',
    dependsOn: [VET_SAMPLES_TASK_ID],
    when: samplePlanned(n),
    optional: true,
    retryability: 'safe' as const,
    inputBindings: {
      runId: { kind: 'run_id' as const },
      apiId: sampleCall(n, 'apiId'),
      endpointId: sampleCall(n, 'endpointId'),
      params: sampleCall(n, 'params'),
      callBindingId: sampleCall(n, 'bindingId'),
    },
    context: ctx('api.http.call'),
    inputTemplate: apiLaneCall(['/samples/', String(n)]),
    outputProjection: API_LANE_PROJECTION,
  };
}

function readSampleTask(n: number) {
  return {
    taskId: readSampleTaskId(n),
    name: `Read the head of API sample ${String(n)}`,
    goal: `Read the first ${String(ML_ANALYSIS_PREVIEW_BYTES)} bytes of the landed sample, so the discover step sees the fields the response carries.`,
    type: 'operation' as const,
    operation: 'memory.store.get',
    dependsOn: [sampleTaskId(n)],
    when: samplePlanned(n),
    optional: true,
    retryability: 'safe' as const,
    inputBindings: { path: out(sampleTaskId(n), 'path') },
    context: ctx('memory.store.get'),
    inputTemplate: headRead(bind('path')),
    outputProjection: HEAD_PROJECTION,
  };
}

const failure = (taskId: string) => ({ kind: 'task_failure' as const, taskId });

const DISCOVER_TASK = {
  taskId: DISCOVER_TASK_ID,
  name: 'Discover the data',
  goal: ML_DISCOVER_GOAL,
  type: 'agent' as const,
  dependsOn: [
    SURVEY_MACHINE_TASK_ID,
    SURVEY_APIS_TASK_ID,
    PEEK_MEMORY_TASK_ID,
    LIST_FOLDER_TASK_ID,
    VET_SAMPLES_TASK_ID,
    ...SAMPLES.map(readSampleTaskId),
  ],
  inputBindings: {
    goal: runInput('goal'),
    apiSurvey: out(SURVEY_APIS_TASK_ID),
    machineSurvey: out(SURVEY_MACHINE_TASK_ID),
    memoryPreview: out(PEEK_MEMORY_TASK_ID),
    folderEntries: out(LIST_FOLDER_TASK_ID, 'entries'),
    ...Object.fromEntries(
      SAMPLES.map((n): [string, WorkflowTaskInputBinding] => [
        `sample${String(n)}`,
        out(readSampleTaskId(n)),
      ]),
    ),
    sampleRejections: out(VET_SAMPLES_TASK_ID, 'rejections'),
    surveyMachineFailure: failure(SURVEY_MACHINE_TASK_ID),
    surveyApisFailure: failure(SURVEY_APIS_TASK_ID),
    ...Object.fromEntries(
      SAMPLES.map((n): [string, WorkflowTaskInputBinding] => [
        `sample${String(n)}Failure`,
        failure(sampleTaskId(n)),
      ]),
    ),
  },
  context: {
    strategy: 'scoped' as const,
    contextPolicy: 'auto-optimize' as const,
    learnings: 'active' as const,
    capabilities: { operations: [], integrations: [] },
  },
  outputContract: { schema: INVENTORY_SCHEMA },
};

const WRITE_INVENTORY_TASK = {
  taskId: WRITE_INVENTORY_TASK_ID,
  name: 'Write the inventory to memory',
  goal: 'Write the data inventory to memory under this run, beside the samples it was drawn from.',
  type: 'operation' as const,
  operation: 'memory.store.put',
  dependsOn: [DISCOVER_TASK_ID],
  optional: true,
  retryability: 'safe' as const,
  inputBindings: { runId: { kind: 'run_id' as const }, inventory: out(DISCOVER_TASK_ID) },
  context: ctx('memory.store.put'),
  inputTemplate: {
    path: { $concat: [ML_ANALYSIS_RUNS_PREFIX, bind('runId'), '/inventory.json'] },
    docType: 'json',
    mimeType: 'application/json',
    content: { inlineJson: bind('inventory') },
    writeMode: 'upsert',
  },
};

/** The discover step's tasks, in the order they run. */
export const ML_ANALYSIS_DISCOVER_TASKS = [
  RESOLVE_ACCESS_TASK,
  READ_MEMORY_TASK,
  PEEK_MEMORY_TASK,
  LIST_FOLDER_TASK,
  SURVEY_MACHINE_TASK,
  SURVEY_APIS_TASK,
  READ_DEFINITIONS_TASK,
  VET_SAMPLES_TASK,
  ...SAMPLES.flatMap((n) => [sampleTask(n), readSampleTask(n)]),
  DISCOVER_TASK,
  WRITE_INVENTORY_TASK,
];
