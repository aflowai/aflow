import type { WorkflowRunDecideRule } from '@aflow/schemas';
import { REMEDY } from './localPrShepherdRemedies.js';
import {
  REMEDY_TAKEN_OTHERWISE,
  REMEDY_TAKEN_RULES,
  RERUN_STARTED_NOTHING,
} from './localPrShepherdRules.js';
import {
  bind,
  ctx,
  DECIDED_FIX,
  FORGE,
  handoffBindings,
  handoffValue,
  LEASE_TAKERS,
  out,
  REPOSITORY,
  SKIP,
} from './localPrShepherdWiring.js';

// --- The re-run of the failed jobs ------------------------------------------

export const RERUN_TASK = 'rerun-jobs';
export const RERUN_READ_TASK = 'read-rerun';
export const RERUN_JUDGE_TASK = 'judge-rerun';

/** The one read of the run after the re-run is a quick look, not a wait. */
export const RERUN_READ_TIMEOUT_MS = 10_000;

const FAILING_RUN = { ...REPOSITORY, runId: out('read-pr-checks', 'data.firstFailing.runId') };
const FAILING_RUN_ARGS = { owner: bind('owner'), repo: bind('repo'), run: bind('runId') };

/** The re-run call has ended, whether GitHub answered it or not. */
const RERUN_RAN = [
  `tasks.${RERUN_TASK}.status == 'succeeded'`,
  `tasks.${RERUN_TASK}.status == 'failed'`,
];

/**
 * A re-run that started no new attempt is still the act on this check run,
 * and its outcome. Sending it again would repeat an unsafe call that may
 * never start anything.
 */
const STARTED_NOTHING = `The re-run is recorded as acted on, as \`${RERUN_STARTED_NOTHING}\`, and counts against the budget. The next pass does not send it again: it hands this check run to the Helmsman.`;

/**
 * The re-run call may have started an attempt wherever GitHub did not refuse
 * it: an accepted call, and one that timed out or lost its answer. The run is
 * read after each, and the read decides.
 */
const RERUN_MAY_HAVE_STARTED = {
  anyOf: [
    FORGE.rerun.accepted(`tasks.${RERUN_TASK}.output`),
    `tasks.${RERUN_TASK}.status == 'failed'`,
    `tasks.${RERUN_TASK}.output.statusCode == null`,
  ],
  onMissingRef: SKIP,
};

/**
 * A re-run counts as started only once the run read after it shows a new
 * attempt. A refusal, a call with no answer whose run shows no new attempt,
 * and an accepted re-run whose run shows none are each a wait. Each is
 * recorded as acted on all the same.
 */
export const RERUN_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: {
      allOf: ['state.rerun.statusCode != null', FORGE.rerun.refused('state.rerun')],
    },
    decision: 'wait',
    reason: `GitHub refused to re-run the failed jobs, so no new attempt started. The handoff names the status code and the words it answered. ${STARTED_NOTHING}`,
  },
  {
    when: { allOf: [...FORGE.rerun.newAttempt('state.run')] },
    decision: 'fix',
    reason: 'GitHub started a new attempt of the run, and the failed jobs run again in it.',
  },
  {
    when: { expression: 'state.rerun.statusCode == null' },
    decision: 'wait',
    reason: `The call to re-run the failed jobs got no answer from GitHub, and the run read once after it shows no new attempt. ${STARTED_NOTHING}`,
  },
];

export const RERUN_OTHERWISE = {
  decision: 'wait',
  reason: `GitHub accepted the re-run of the failed jobs, but the run read once after it shows no new attempt. ${STARTED_NOTHING}`,
};

export const RERUN_TASKS = [
  {
    taskId: RERUN_TASK,
    name: 'Re-run the failed jobs',
    goal: 'Re-run the failed jobs of the Actions run the failing check belongs to, as a new attempt on the same commit, for a failure that was the machine and not the change.',
    type: 'operation' as const,
    operation: 'api.http.call',
    dependsOn: [...LEASE_TAKERS],
    optional: true,
    retryability: 'unsafe' as const,
    maxAttempts: 1,
    inputBindings: FAILING_RUN,
    context: ctx('api.http.call'),
    inputTemplate: FORGE.rerunFailedJobs(FAILING_RUN_ARGS),
  },

  {
    taskId: RERUN_READ_TASK,
    name: 'Read the run once after the re-run',
    goal: 'Read the Actions run once, with a short timeout, after GitHub accepted the re-run of its failed jobs or the call got no answer. An accepted answer names no attempt, and a lost one may hide an attempt that started, so this read is what shows a new attempt started.',
    type: 'operation' as const,
    operation: 'api.http.call',
    dependsOn: [RERUN_TASK],
    when: RERUN_MAY_HAVE_STARTED,
    // A read that fails leaves the run unread, which the judgement reads as no new attempt.
    optional: true,
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings: FAILING_RUN,
    context: ctx('api.http.call'),
    inputTemplate: { ...FORGE.readCiRun(FAILING_RUN_ARGS), timeoutMs: RERUN_READ_TIMEOUT_MS },
    outputProjection: FORGE.rerun.runProjection,
  },

  {
    taskId: RERUN_JUDGE_TASK,
    name: 'Judge whether the re-run started',
    goal: 'Say whether the re-run of the failed jobs started a new attempt of the run. GitHub may refuse it, or the run read after it may show no new attempt, whether GitHub accepted the call or gave no answer. Each of those is a wait with its reason, and the re-run is recorded as acted on with that outcome.',
    type: 'operation' as const,
    operation: 'workflow.run.decide',
    dependsOn: [RERUN_TASK, RERUN_READ_TASK],
    when: { anyOf: RERUN_RAN, onMissingRef: SKIP },
    retryability: 'safe' as const,
    inputBindings: {
      statusCode: out(RERUN_TASK, 'statusCode'),
      message: out(RERUN_TASK, FORGE.refusalMessagePath),
      run: out(RERUN_READ_TASK),
    },
    context: ctx('workflow.run.decide'),
    inputTemplate: {
      state: {
        rerun: { statusCode: bind('statusCode'), message: bind('message') },
        run: bind('run'),
      },
      rules: RERUN_RULES,
      otherwise: RERUN_OTHERWISE,
    },
    outputProjection: {
      decision: { path: 'decision', onMissing: 'error' as const },
      reason: { path: 'reason', onMissing: 'error' as const },
      read: { fromInput: 'state' },
    },
    promoteOutputs: [
      { kind: 'output_path' as const, path: 'decision', toState: 'remedyDecision' },
      { kind: 'output_path' as const, path: 'reason', toState: 'remedyReason' },
    ],
  },
];

// --- The record of the remedy taken -----------------------------------------

/**
 * The two records of a remedy taken, of which at most one runs: every remedy
 * but the re-run is recorded once its route is taken, and the re-run once
 * GitHub's answer to it is judged. The record is what counts the failure as
 * acted on. A re-run that started no new attempt is recorded and counted too,
 * as {@link RERUN_STARTED_NOTHING}, so no later pass sends it again.
 */
export const RECORD_TASKS = ['record-remedy', 'record-rerun'] as const;

/** The re-run's record names its outcome before the remedy the routes took. */
const RERUN_RECORD_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: "state.rerun != 'fix'" },
    decision: RERUN_STARTED_NOTHING,
    reason:
      'The failed jobs were sent to run again, and GitHub started no new attempt: it refused, gave no answer, or the run read after it showed none.',
  },
  ...REMEDY_TAKEN_RULES,
];

function recordTask(
  taskId: (typeof RECORD_TASKS)[number],
  when:
    | { expression: string; onMissingRef: typeof SKIP }
    | { anyOf: string[]; onMissingRef: typeof SKIP }
    | { allOf: string[]; onMissingRef: typeof SKIP },
  dependsOn: string[],
) {
  const rerun = taskId === 'record-rerun';
  return {
    taskId,
    name: rerun ? 'Record the re-run and its outcome' : 'Record which remedy was taken',
    goal: rerun
      ? 'Name the re-run of the failed jobs as the remedy taken, with its outcome — a new attempt started, or none did — and the check run and the base it was taken against, for the handoff and its pin to record.'
      : 'Name the remedy taken — the one the routes took from the remedy question’s answer: fix, bump, merge round, or a wait on CI; or, where the base moved after the last remedy, the merge round — with the check run and the base it was taken against, for the handoff and its pin to record, so the next round is briefed with it.',
    type: 'operation' as const,
    operation: 'workflow.run.decide',
    when,
    dependsOn,
    retryability: 'safe' as const,
    inputBindings: {
      answer: out('classify-failure', REMEDY),
      rule: out('decide', 'rule'),
      baseSha: out('read-base', 'sha'),
      checkRunId: out('read-pr-checks', 'data.firstFailing.id'),
      ...handoffBindings('attempt', 'data.nextAttemptCount'),
      ...(rerun ? { rerun: out(RERUN_JUDGE_TASK, 'decision') } : {}),
    },
    context: ctx('workflow.run.decide'),
    inputTemplate: {
      state: {
        answer: bind('answer'),
        rule: bind('rule'),
        // Empty where the base was not read: the pin then records no
        // base known, which no later pass reads as a base that moved.
        baseSha: { $firstOf: [bind('baseSha'), ''] },
        checkRunId: bind('checkRunId'),
        attempt: handoffValue('attempt'),
        ...(rerun ? { rerun: bind('rerun') } : {}),
      },
      rules: rerun ? RERUN_RECORD_RULES : REMEDY_TAKEN_RULES,
      otherwise: REMEDY_TAKEN_OTHERWISE,
    },
    // The round this remedy is, read back by the handoff: only a remedy taken
    // makes this record, so only it counts as a failure acted on.
    outputProjection: {
      decision: { path: 'decision', onMissing: 'error' as const },
      reason: { path: 'reason', onMissing: 'error' as const },
      round: { fromInput: 'state' },
    },
  };
}

export const RECORD_REMEDY_TASKS = [
  recordTask(
    'record-remedy',
    {
      allOf: [DECIDED_FIX.expression, `tasks.${RERUN_TASK}.status == 'skipped'`],
      onMissingRef: SKIP,
    },
    ['classify-failure', RERUN_TASK],
  ),
  recordTask(
    'record-rerun',
    {
      anyOf: [
        `tasks.${RERUN_JUDGE_TASK}.output.decision == 'fix'`,
        `tasks.${RERUN_JUDGE_TASK}.output.decision == 'wait'`,
      ],
      onMissingRef: SKIP,
    },
    [RERUN_JUDGE_TASK],
  ),
];

/** One binding per record, under `name`, of its output at `path`. */
export function recordBindings(name: string, path: string) {
  return Object.fromEntries(
    RECORD_TASKS.map((taskId) => [`${name}_${taskId.replace(/-/g, '_')}`, out(taskId, path)]),
  );
}

/** The record's value as text, from whichever record ran: absent where none did. */
export function recordText(name: string) {
  return {
    $firstOf: RECORD_TASKS.map((taskId) => ({
      $text: [bind(`${name}_${taskId.replace(/-/g, '_')}`)],
    })),
  };
}
