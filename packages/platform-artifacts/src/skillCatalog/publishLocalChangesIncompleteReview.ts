import type { IncompleteReviewDecision, WorkflowRunDecideRule } from '@aflow/schemas';
import { bind, ctx, out, SKIP } from './localPrShepherdWiring.js';
import { GRADE_FINDINGS_TASK_ID } from './publishLocalChangesAfterReview.js';
import {
  REVIEW_FAILURE_QUESTION,
  REVIEW_FAILURE_QUESTION_NAME,
} from './publishLocalChangesDecisions.js';
import {
  RETRY_REVIEW_TASK_ID,
  REVIEW_FINISHED,
  REVIEW_FINISHED_TASK_ID,
  REVIEW_RUNS,
  REVIEW_TASK_ID,
  REVIEW_TASK_IDS,
  reviewBindings,
  reviewValue,
} from './publishLocalChangesReview.js';

/**
 * A review that could not finish is decided by the publication itself, never
 * by the operator. It ended without a result after its one retry, or
 * finished without approving and named no defect of the change.
 * `decide-review-finished` names which. `locate-review-failure` asks the
 * space's decision model where a review that could not judge the range was
 * stopped: in the change or in the environment. `decide-incomplete-review`
 * rules push, fix or hold from that answer and from which checks ran. The
 * pull request and the run record the decision and its reason, and the merge
 * still waits for the pull request's CI.
 *
 * A review a person cancelled is their answer, not a failure, and still asks.
 * So does a review the platform refused. It refused the review's start, over
 * an edited copy or a capability the run lacks among other reasons, or the
 * review stopped for what only an operator can supply. A refusal names a
 * fault of the setup, not of the environment, so the publication does not
 * decide past it.
 */
export const LOCATE_REVIEW_FAILURE_TASK_ID = 'locate-review-failure';
export const DECIDE_INCOMPLETE_REVIEW_TASK_ID = 'decide-incomplete-review';

/** How the review that counts ended, as `decide-review-finished` names it, beside `REVIEW_FINISHED`. */
export const REVIEW_UNJUDGED = 'unjudged';
export const REVIEW_UNFINISHED = 'unfinished';
export const REVIEW_CANCELLED = 'cancelled';
export const REVIEW_REFUSED = 'refused';

export const REVIEW_APPROVED_REASON =
  'The review approved, so the rounds rule decides on its findings.';
export const REVIEW_FOUND_DEFECT_REASON =
  'The review named a defect of the change, so the rounds rule decides on its findings.';
export const REVIEW_UNJUDGED_REASON =
  'The review finished without approving and named no defect of the change, so it could not judge the range. The publication decides from the evidence and asks no operator.';
export const REVIEW_CANCELLED_REASON =
  'A person cancelled the review. That is their answer, not a result, so the operator decides whether the push goes.';
export const REVIEW_REFUSED_REASON =
  'The platform refused the review, or the review stopped for what only an operator can supply. A refused start names its reason, an edited copy or a missing capability among them. A refusal is no environmental failure, so the operator decides whether the push goes.';
export const REVIEW_UNFINISHED_REASON =
  'The review ended without a result after its one retry. The publication decides from the evidence and asks no operator.';

/** The severities of a defect of the change: any of them sends the review to the rounds rule. */
const DEFECT_SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const;

export const REVIEW_FINISHED_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: "state.verdict == 'approve'" },
    decision: REVIEW_FINISHED,
    reason: REVIEW_APPROVED_REASON,
  },
  {
    when: { anyOf: DEFECT_SEVERITIES.map((severity) => `state.severest == '${severity}'`) },
    decision: REVIEW_FINISHED,
    reason: REVIEW_FOUND_DEFECT_REASON,
  },
  {
    when: { expression: 'state.verdict != null' },
    decision: REVIEW_UNJUDGED,
    reason: REVIEW_UNJUDGED_REASON,
  },
  {
    when: { expression: `state.outcome == '${REVIEW_CANCELLED}'` },
    decision: REVIEW_CANCELLED,
    reason: REVIEW_CANCELLED_REASON,
  },
  // A start the platform refused fails the review task itself, so it has no
  // outcome: its recorded failure tells it from a run that ended. A run that
  // paused was stopped for an operator's input and cancelled.
  {
    when: {
      anyOf: ['state.refusal != null', 'state.retryRefusal != null', "state.outcome == 'paused'"],
    },
    decision: REVIEW_REFUSED,
    reason: REVIEW_REFUSED_REASON,
  },
];

export const REVIEW_FINISHED_OTHERWISE = {
  decision: REVIEW_UNFINISHED,
  reason: REVIEW_UNFINISHED_REASON,
};

export const REVIEW_FINISHED_TASK = {
  taskId: REVIEW_FINISHED_TASK_ID,
  name: 'Decide whether the review finished',
  goal: 'Name how the review that counts ended. `finished`: it approved, or named a defect of the change, and the rounds rule decides. `unjudged`: it finished without approving and named no defect. `cancelled`: a person cancelled it. `refused`: the platform refused its start, over an edited copy or a missing capability among other reasons, or it stopped for what only an operator can supply. `unfinished`: it ended without a result after its one retry. No model is asked.',
  type: 'operation' as const,
  operation: 'workflow.run.decide',
  dependsOn: ['read-push-approval', 'scan-commit', ...REVIEW_TASK_IDS, GRADE_FINDINGS_TASK_ID],
  when: { allOf: REVIEW_RUNS, onMissingRef: SKIP },
  retryability: 'safe' as const,
  maxAttempts: 1,
  inputBindings: {
    ...reviewBindings('verdict', 'verdict'),
    ...reviewBindings('outcome', 'outcome'),
    severest: out(GRADE_FINDINGS_TASK_ID, 'decision'),
    refusal: { kind: 'task_failure' as const, taskId: REVIEW_TASK_ID },
    retryRefusal: { kind: 'task_failure' as const, taskId: RETRY_REVIEW_TASK_ID },
  },
  context: ctx('workflow.run.decide'),
  inputTemplate: {
    state: {
      verdict: reviewValue('verdict'),
      outcome: reviewValue('outcome'),
      severest: bind('severest'),
      refusal: bind('refusal'),
      retryRefusal: bind('retryRefusal'),
    },
    rules: REVIEW_FINISHED_RULES,
    otherwise: REVIEW_FINISHED_OTHERWISE,
  },
  outputProjection: {
    decision: { path: 'decision', onMissing: 'error' as const },
    reason: { path: 'reason', onMissing: 'error' as const },
  },
};

const finishedAs = (decision: string) =>
  `tasks.${REVIEW_FINISHED_TASK_ID}.output.decision == '${decision}'`;

export const LOCATE_REVIEW_FAILURE_TASK = {
  taskId: LOCATE_REVIEW_FAILURE_TASK_ID,
  name: 'Ask the decision model where the review was stopped',
  goal: "Where the review finished without approving and named no defect, ask the space's decision model whether what stopped it lies in the change or in the environment. It reads the review's verdict, summary and findings beside the folder's own checks. An answer below its bar places nothing.",
  type: 'operation' as const,
  operation: 'ai.decision.decide',
  dependsOn: [REVIEW_FINISHED_TASK_ID, ...REVIEW_TASK_IDS, 'check-commit', 'recheck-commit'],
  when: { expression: finishedAs(REVIEW_UNJUDGED), onMissingRef: SKIP },
  // A step that could not answer places nothing, and the branch is held.
  optional: true,
  retryability: 'safe' as const,
  maxAttempts: 2,
  inputBindings: {
    ...reviewBindings('verdict', 'verdict'),
    ...reviewBindings('reviewSummary', 'reviewSummary'),
    ...reviewBindings('findings', 'findings'),
    checkSummary: out('check-commit', 'summary'),
    checkTail: out('check-commit', 'tail'),
    recheckSummary: out('recheck-commit', 'summary'),
    recheckTail: out('recheck-commit', 'tail'),
  },
  context: ctx('ai.decision.decide'),
  // No model is named: the space's decision model answers.
  inputTemplate: {
    state: {
      review: {
        verdict: reviewValue('verdict'),
        summary: reviewValue('reviewSummary'),
        findings: reviewValue('findings'),
      },
      folderChecks: {
        summary: bind('checkSummary'),
        tail: bind('checkTail'),
        rerunSummary: bind('recheckSummary'),
        rerunTail: bind('recheckTail'),
      },
    },
    questions: { [REVIEW_FAILURE_QUESTION_NAME]: REVIEW_FAILURE_QUESTION },
  },
};

export const INCOMPLETE_FIX_REASON =
  "The decision model placed what stopped the review in the change. The branch stays local for a fix round, briefed from the review run's summary.";
export const INCOMPLETE_NO_CHECKS_REASON =
  'The review could not finish, and the folder declares no checks, so nothing on the machine built or tested the change. The branch stays local, and nothing is pushed.';
export const INCOMPLETE_UNFINISHED_PUSH_REASON =
  "The review ended without a result after its one retry. That lies in the environment, not the change. The folder's checks ran and passed on this commit, so the branch is pushed.";
export const INCOMPLETE_ENVIRONMENT_PUSH_REASON =
  "The decision model placed what stopped the review outside the change. The folder's checks ran and passed on this commit, so the branch is pushed.";
export const INCOMPLETE_UNPLACED_REASON =
  'The decision model could not place what stopped the review above its bar, or gave no answer. The branch stays local, and nothing is pushed.';

/**
 * Push, fix or hold, from the evidence. A failure the model places in the
 * change takes a fix round. Nothing is pushed where no check of the folder's
 * ran, since nothing then built the change. Otherwise a review that ended
 * without a result, or one the model places outside the change, pushes: the
 * folder's checks passed, or no task after them would run, and the merge
 * waits for CI. An answer below the bar holds.
 */
export const INCOMPLETE_REVIEW_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: "state.failureLies == 'change'" },
    decision: 'fix' satisfies IncompleteReviewDecision['decision'],
    reason: INCOMPLETE_FIX_REASON,
  },
  {
    when: { expression: 'state.checksSkipped == true' },
    decision: 'hold' satisfies IncompleteReviewDecision['decision'],
    reason: INCOMPLETE_NO_CHECKS_REASON,
  },
  {
    when: { expression: `state.review == '${REVIEW_UNFINISHED}'` },
    decision: 'push' satisfies IncompleteReviewDecision['decision'],
    reason: INCOMPLETE_UNFINISHED_PUSH_REASON,
  },
  {
    when: { expression: "state.failureLies == 'environment'" },
    decision: 'push' satisfies IncompleteReviewDecision['decision'],
    reason: INCOMPLETE_ENVIRONMENT_PUSH_REASON,
  },
];

export const INCOMPLETE_REVIEW_OTHERWISE = {
  decision: 'hold' satisfies IncompleteReviewDecision['decision'],
  reason: INCOMPLETE_UNPLACED_REASON,
};

export const DECIDE_INCOMPLETE_REVIEW_TASK = {
  taskId: DECIDE_INCOMPLETE_REVIEW_TASK_ID,
  name: 'Decide a review that could not finish',
  goal: "Where the review could not finish, rule push, fix or hold from the evidence, and ask no operator. A failure placed in the change takes a fix round. A folder that declares no checks holds. A review with no result, or one stopped outside the change, pushes on the folder's passed checks. The decision and its reason go on the pull request and the run.",
  type: 'operation' as const,
  operation: 'workflow.run.decide',
  dependsOn: [
    REVIEW_FINISHED_TASK_ID,
    LOCATE_REVIEW_FAILURE_TASK_ID,
    'check-commit',
    'recheck-commit',
  ],
  when: {
    anyOf: [finishedAs(REVIEW_UNJUDGED), finishedAs(REVIEW_UNFINISHED)],
    onMissingRef: SKIP,
  },
  retryability: 'safe' as const,
  maxAttempts: 1,
  inputBindings: {
    review: out(REVIEW_FINISHED_TASK_ID, 'decision'),
    failureLies: out(
      LOCATE_REVIEW_FAILURE_TASK_ID,
      `answers.${REVIEW_FAILURE_QUESTION_NAME}.decidedValue`,
    ),
    checksSkipped: out('check-commit', 'skipped'),
  },
  context: ctx('workflow.run.decide'),
  inputTemplate: {
    state: {
      review: bind('review'),
      failureLies: bind('failureLies'),
      checksSkipped: bind('checksSkipped'),
    },
    rules: INCOMPLETE_REVIEW_RULES,
    otherwise: INCOMPLETE_REVIEW_OTHERWISE,
  },
  outputProjection: {
    decision: { path: 'decision', onMissing: 'error' as const },
    reason: { path: 'reason', onMissing: 'error' as const },
  },
  promoteOutputs: [
    { kind: 'output_path' as const, path: 'decision', toState: 'incompleteReview' },
    { kind: 'output_path' as const, path: 'reason', toState: 'incompleteReviewReason' },
  ],
};

/** Every task of the decision on a review that could not finish, in the order they run. */
export const INCOMPLETE_REVIEW_TASKS = [
  REVIEW_FINISHED_TASK,
  LOCATE_REVIEW_FAILURE_TASK,
  DECIDE_INCOMPLETE_REVIEW_TASK,
];

/** The decision whole, as the pull request records it; absent where the review finished. */
export const INCOMPLETE_REVIEW_BINDINGS = {
  incompleteReview: out(DECIDE_INCOMPLETE_REVIEW_TASK_ID),
};
export const INCOMPLETE_REVIEW_VALUE = bind('incompleteReview');
