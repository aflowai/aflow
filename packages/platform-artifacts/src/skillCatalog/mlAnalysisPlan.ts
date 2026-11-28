import type { WorkflowRunDecideRule } from '@aflow/schemas';
import { bind, ctx, out, SKIP } from './localPrShepherdWiring.js';
import { API_LANE_PROJECTION, apiLaneCall, vetTask } from './mlAnalysisData.js';
import { ML_ANALYSIS_MEMORY_DATA_MAX_BYTES } from './mlAnalysisShape.js';

/**
 * The task ids of the ML Analysis loop, and the part of each round that may
 * change: which plan of data and model it uses, and the API-lane extracts
 * that plan names, landed in memory for the harness to read.
 */

export const FRAME_TASK_ID = 'frame';
export const GOAL_CHECK_TASK_ID = 'goal-check';
export const REPORT_TASK_ID = 'report';
export const WRITE_REPORT_TASK_ID = 'write-report';
export const RECORD_LEARNINGS_TASK_ID = 'record-learnings';

export const planTaskId = (round: number) => `plan-${String(round)}`;
export const vetTaskId = (round: number) => `vet-${String(round)}`;
export const extractTaskId = (round: number, n: number) => `extract-${String(round)}-${String(n)}`;
export const readExtractTaskId = (round: number, n: number) =>
  `read-extract-${String(round)}-${String(n)}`;
export const runTaskId = (round: number) => `run-${String(round)}`;
export const reflectTaskId = (round: number) => `reflect-${String(round)}`;
export const gateTaskId = (round: number) => `gate-${String(round)}`;
export const writeRoundTaskId = (round: number) => `write-round-${String(round)}`;

/** A later round runs only where the gate before it said continue. */
export function roundWhen(round: number) {
  return round === 1
    ? {}
    : {
        when: {
          expression: `tasks.${gateTaskId(round - 1)}.output.decision == 'continue'`,
          onMissingRef: SKIP,
        },
      };
}

/**
 * Which data and model a round uses, by rule: the plan the last reflection
 * wrote, else the plan the round before used, else the frame's first plan.
 * The target and the protocol never pass through here, so no round changes
 * them.
 */
export function planTask(round: number) {
  const previous = round - 1;
  const rules: WorkflowRunDecideRule[] =
    round === 1
      ? [
          {
            when: { expression: 'state.first != null' },
            decision: 'framed',
            reason: 'Round 1 uses the frame’s first plan.',
            value: { plan: bind('first') },
          },
        ]
      : [
          {
            when: { expression: 'state.next != null' },
            decision: 'reflected',
            reason: `Round ${String(round)} uses the plan the reflection on round ${String(previous)} wrote.`,
            value: { plan: bind('next') },
          },
          {
            when: { expression: 'state.kept != null' },
            decision: 'kept',
            reason: `No reflection wrote a plan, so round ${String(round)} keeps the plan of round ${String(previous)}.`,
            value: { plan: bind('kept') },
          },
        ];
  return {
    taskId: planTaskId(round),
    name: `Choose the plan of round ${String(round)}`,
    goal: 'Decide by rule which plan of data and model the round uses: the last reflection’s, else the one before, else the frame’s first plan. No model is asked.',
    type: 'operation' as const,
    operation: 'workflow.run.decide',
    dependsOn:
      round === 1
        ? [FRAME_TASK_ID]
        : [FRAME_TASK_ID, gateTaskId(previous), reflectTaskId(previous), planTaskId(previous)],
    ...roundWhen(round),
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings:
      round === 1
        ? { first: out(FRAME_TASK_ID, 'firstPlan') }
        : {
            next: out(reflectTaskId(previous), 'nextPlan'),
            kept: out(planTaskId(previous), 'plan'),
          },
    context: ctx('workflow.run.decide'),
    inputTemplate: {
      state: round === 1 ? { first: bind('first') } : { next: bind('next'), kept: bind('kept') },
      rules,
      otherwise: {
        decision: 'unplanned',
        reason: 'No plan reached the round, so it chooses its own data from the inventory.',
      },
    },
    outputProjection: {
      decision: { path: 'decision', onMissing: 'error' as const },
      plan: { path: 'value.plan', onMissing: 'null' as const },
    },
  };
}

/**
 * The allowlist over a round's planned extracts: the plan proposes, the rule
 * decides, and only an allowed call reaches the API lane.
 */
export function vetRoundTask(round: number) {
  return {
    ...vetTask({
      taskId: vetTaskId(round),
      name: `Allow the extracts of round ${String(round)}`,
      dependsOn: [planTaskId(round)],
      calls: out(planTaskId(round), 'plan.extracts'),
    }),
    ...roundWhen(round),
  };
}

const extractField = (round: number, n: number, field: string) =>
  out(vetTaskId(round), `calls[${String(n - 1)}].${field}`);

/** One API-lane extract of a round's plan, landed in memory under the run. */
export function extractTask(round: number, n: number) {
  return {
    taskId: extractTaskId(round, n),
    name: `Extract ${String(n)} of round ${String(round)}`,
    goal: 'Call the endpoint the round’s plan names and the allowlist allowed, through its binding in the space, and land the response in memory. The harness receives the landed data, never the credential.',
    type: 'operation' as const,
    operation: 'api.http.call',
    dependsOn: [vetTaskId(round)],
    when: {
      expression: `tasks.${vetTaskId(round)}.output.calls[${String(n - 1)}].apiId != null`,
      onMissingRef: SKIP,
    },
    // A failed extract is evidence for the round, never the end of the run.
    optional: true,
    retryability: 'safe' as const,
    inputBindings: {
      runId: { kind: 'run_id' as const },
      apiId: extractField(round, n, 'apiId'),
      endpointId: extractField(round, n, 'endpointId'),
      params: extractField(round, n, 'params'),
      callBindingId: extractField(round, n, 'bindingId'),
    },
    context: ctx('api.http.call'),
    inputTemplate: apiLaneCall(['/rounds/', String(round), '/extract-', String(n)]),
    outputProjection: API_LANE_PROJECTION,
  };
}

export function readExtractTask(round: number, n: number) {
  return {
    taskId: readExtractTaskId(round, n),
    name: `Read extract ${String(n)} of round ${String(round)}`,
    goal: 'Read the landed extract from memory, so the round receives it as data.',
    type: 'operation' as const,
    operation: 'memory.store.get',
    dependsOn: [extractTaskId(round, n)],
    when: {
      expression: `tasks.${extractTaskId(round, n)}.output.path != null`,
      onMissingRef: SKIP,
    },
    optional: true,
    retryability: 'safe' as const,
    inputBindings: { path: out(extractTaskId(round, n), 'path') },
    context: ctx('memory.store.get'),
    inputTemplate: {
      target: { path: bind('path') },
      view: 'content',
      maxBytes: ML_ANALYSIS_MEMORY_DATA_MAX_BYTES,
    },
    outputProjection: {
      path: { path: 'stat.path', onMissing: 'error' as const },
      content: { path: 'data', onMissing: 'null' as const },
      hasMore: { path: 'range.hasMore', onMissing: 'null' as const },
    },
  };
}
