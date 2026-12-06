import type { WorkflowRunDecideRule } from '@aflow/schemas';
import { out, type SKIP } from './localPrShepherdWiring.js';
import {
  DECIDE_INCOMPLETE_REVIEW_TASK_ID,
  REVIEW_REFUSED,
} from './publishLocalChangesIncompleteReview.js';
import {
  REVIEW_FINISHED_TASK_ID,
  REVIEW_TASK_IDS,
  reviewBindings,
  reviewValue,
} from './publishLocalChangesReview.js';

/**
 * Publish Local Changes' push gate, as ordered rules over what the run read
 * (Plan 315 D22): the first that holds decides whether the push goes without
 * asking (`push`), waits for the operator (`ask`), or stays on the machine
 * (`keep_local`). It runs once the pull request's text is composed, since the
 * decision on the review's findings is recorded there — an override included.
 *
 * An override the run refused, or a record naming an authority it did not
 * verify, keeps the branch local before anything else is read. Then the scan
 * and the posture, so no decision ever stands in for a range the scan did not
 * clear or for a folder that asks before every push.
 * Past them, under `unless-unreviewed`, the decision on the findings stands
 * in for the verdict: a review that finished is followed by what the rounds
 * rule decided on its findings (`publishLocalChangesAfterReview.ts`). The
 * decision stands in for an approving verdict only up to the severities it
 * covers: over a blocker or a major the operator is asked whatever was
 * decided, an override's `publish_as_is` included. `fix_before_merge` never
 * asks: it keeps the branch local and the run completes with the decision and
 * findings recorded.
 * A review that could not finish asks no operator. It ended without a result
 * after its one retry, or finished without approving and named no defect. The
 * publication's own decision on it is followed
 * (`publishLocalChangesIncompleteReview.ts`): `push` pushes, `fix` keeps the
 * branch for a fix round, and `hold` keeps it local. The pull request records
 * that decision, and the merge still waits for CI. A review the platform
 * refused asks, since a refusal is no environmental failure: an edited copy
 * of the review, a capability the run lacks, or another start it refused. So
 * does a review a person cancelled.
 * An override pushes only on
 * an authority the run verified (`publishLocalChangesOverride.ts`), and the
 * operator's word only through the operator's own approval. A path through a
 * read that did not happen reads as null, which is why every rule that clears
 * a push compares equal to what clears it.
 *
 * Under the space's autonomy `full` (Plan 345 C) the asks that are not about a
 * secret, the folder's own `always` or the operator's own word become a
 * decision: the branch stays local, and the Helmsman decides what comes next.
 */
export const INCOMPLETE_PUSH_REASON =
  "The review could not finish, and the publication's own decision on it is `push`, asking no operator. Its reason is the run's `incompleteReviewReason`, and the pull request records it. The merge waits for the pull request's CI.";

export const INCOMPLETE_FIX_GATE_REASON =
  "The review could not finish, and the publication's own decision on it is `fix`: what stopped it lies in the change. Nothing is pushed, and the branch stays on the machine for the fix round, briefed from the review run's summary.";

export const INCOMPLETE_HOLD_REASON =
  "The review could not finish, and the publication's own decision on it is `hold`: the evidence does not clear the push. Nothing is pushed, and the run's `incompleteReviewReason` says why. Publish the branch as it stands to review it again.";

export const REVIEW_REFUSED_GATE_REASON =
  'The platform refused the review, or the review stopped for what only an operator can supply. Its run, or the review task, names the refusal. A refusal is no environmental failure, so the publication does not decide past it: the operator decides whether the push goes.';

export const REVIEW_REFUSED_GATE_REASON_FULL =
  "The platform refused the review, or the review stopped for what only an operator can supply, and the space's autonomy is `full`: nothing is pushed. The Helmsman puts right what the refusal names, then publishes the branch again.";

const FULL_AUTONOMY = "state.autonomy.autonomy == 'full'";

/**
 * The value a rule that keeps the branch local for a fix round hands on, so
 * the fix-round tasks read one output rather than each cause again.
 */
export const FIX_ROUND_WANTED = 'fix_round';

/** What every fix-round reason ends with: the record the round starts from. */
const FIX_ROUND_RECORD =
  "The run's `fixRound` names the branch, its head, whether `origin`'s base moved past it, the review run and the findings, and the Commission Change inputs the round starts from: `base` the branch's name, never `origin/main`, which does not hold it — and `mergeFrom: origin/<base>` where the base moved.";

export const PUSH_GATE_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: "state.overrideCheck == 'refused'" },
    decision: 'keep_local',
    reason:
      "The override names an authority the run could not verify: nothing is pushed, the decision on the review's findings stands, and the run stops on the refusal.",
  },
  {
    when: { allOf: ['state.overrideBy != null', 'state.overrideBy != state.overrideCheck'] },
    decision: 'keep_local',
    reason:
      "The pull request's record sets the decision aside on an authority the run did not verify, so nothing is pushed.",
  },
  {
    when: { expression: 'state.scanClean != true' },
    decision: 'ask',
    reason:
      'The scan did not clear everything the push would add — a file it could not read whole, or a line marked allowed — so the operator reads it before anything leaves, whatever the posture.',
  },
  {
    when: { expression: "state.posture == 'always'" },
    decision: 'ask',
    reason: "The folder's push approval is `always`: it asks before every push.",
  },
  {
    when: { expression: "state.posture == 'never'" },
    decision: 'push',
    reason: "The folder's push approval is `never`, over a range the scan cleared.",
  },
  {
    when: { expression: 'state.posture == null' },
    decision: 'keep_local',
    reason:
      'The folder declares no publish prefix, so no push from it is allowed: the branch stays on the machine.',
  },
  {
    when: { expression: "state.afterReview == 'fix_before_merge'" },
    decision: 'keep_local',
    reason: `The decision on the review's findings is \`fix_before_merge\`: nothing is pushed, and the branch stays on the machine for the fix round, briefed from the review run's findings less any of kind \`needs_setup\`, setup on the machine that no fix on the branch settles. ${FIX_ROUND_RECORD}`,
    value: FIX_ROUND_WANTED,
  },
  {
    when: { expression: "state.overrideBy == 'operator'" },
    decision: 'ask',
    reason:
      "The decision was set aside on the operator's word, which the run takes only from the operator: their approval of this push is that word on record, and a decline pushes nothing.",
  },
  // A review that could not finish is the publication's to decide, under any
  // autonomy: none of these asks.
  {
    when: { expression: "state.incompleteReview == 'fix'" },
    decision: 'keep_local',
    reason: `${INCOMPLETE_FIX_GATE_REASON} ${FIX_ROUND_RECORD}`,
    value: FIX_ROUND_WANTED,
  },
  {
    when: { expression: "state.incompleteReview == 'push'" },
    decision: 'push',
    reason: INCOMPLETE_PUSH_REASON,
  },
  {
    when: { expression: "state.incompleteReview == 'hold'" },
    decision: 'keep_local',
    reason: INCOMPLETE_HOLD_REASON,
  },
  // A review the platform refused is no environmental failure: it keeps the
  // ask, which the space's autonomy `full` turns into a branch kept local.
  {
    when: { allOf: [FULL_AUTONOMY, `state.reviewEnded == '${REVIEW_REFUSED}'`] },
    decision: 'keep_local',
    reason: REVIEW_REFUSED_GATE_REASON_FULL,
  },
  {
    when: { expression: `state.reviewEnded == '${REVIEW_REFUSED}'` },
    decision: 'ask',
    reason: REVIEW_REFUSED_GATE_REASON,
  },
  // Under the space's autonomy `full` (Plan 345 C) no ask below waits on the
  // operator: each keeps the branch local for the Helmsman to decide on.
  // Written `== 'full'`, so an autonomy that was not read asks as before.
  ...(['blocker', 'major'] as const).map((severity) => ({
    when: { allOf: [FULL_AUTONOMY, `state.severest == '${severity}'`] },
    decision: 'keep_local',
    reason: `The review found a ${severity}, and the space's autonomy is \`full\`: nothing is pushed, and the branch stays on the machine for a fix round the Helmsman commissions from the review run's findings. ${FIX_ROUND_RECORD}`,
    value: FIX_ROUND_WANTED,
  })),
  {
    when: { anyOf: ["state.severest == 'blocker'", "state.severest == 'major'"] },
    decision: 'ask',
    reason:
      'The review found a blocker or a major: a decision on its findings stands in for an approving verdict only over minor findings and nits, so the operator decides whether the push goes.',
  },
  {
    when: { expression: "state.afterReview == 'publish_as_is'" },
    decision: 'push',
    reason:
      "The decision on the review's findings is `publish_as_is`, over findings no more severe than minor: it stands in for an approving verdict, and the pull request lists the findings it leaves open.",
  },
  {
    when: { expression: FULL_AUTONOMY },
    decision: 'keep_local',
    reason:
      "A person cancelled the review, and the space's autonomy is `full`: nothing is pushed. The Helmsman reads the review run and publishes the branch again.",
  },
];

export const PUSH_GATE_OTHERWISE = {
  decision: 'ask',
  reason:
    'A person cancelled the review, which is their answer and no result. Nothing was decided on its findings, so the operator decides whether the push goes.',
};

/**
 * The gate as the publication's task: after the composition, which records
 * the decision on the findings and any override of it — that record is what
 * is followed — and after the check of the override, which it reads beside
 * the record. `checksCleared` is the publication's own guard.
 */
export function decidePushTask(checksCleared: { anyOf: string[]; onMissingRef: typeof SKIP }) {
  return {
    taskId: 'decide-push',
    name: 'Decide whether the push asks',
    goal: "Decide, by rules over what the run read, whether the push goes without asking, waits for the operator, or stays on the machine: an uncleared scan or an `always` folder asks; a `never` folder pushes; under `unless-unreviewed` an override the run could not verify keeps the branch local, and otherwise the decision on the review's findings — `fix_before_merge` keeps the branch local, `publish_as_is` pushes over findings no more severe than minor and asks over a blocker or a major, or where the operator's word set the decision aside. A review that could not finish follows the publication's own decision on it, `push`, `fix` or `hold`, and asks no operator. A review the platform refused asks, and so does a review a person cancelled. Under the space's autonomy `full`, every ask but the scan's, the `always` folder's and the operator's own word keeps the branch local for the Helmsman instead.",
    type: 'operation' as const,
    operation: 'workflow.run.decide',
    dependsOn: [
      'read-repository',
      'scan-commit',
      'read-push-approval',
      ...REVIEW_TASK_IDS,
      REVIEW_FINISHED_TASK_ID,
      DECIDE_INCOMPLETE_REVIEW_TASK_ID,
      'verify-override',
      'describe-pr',
    ],
    when: checksCleared,
    retryability: 'safe' as const,
    maxAttempts: 1,
    inputBindings: {
      scanClean: { kind: 'task_output' as const, taskId: 'scan-commit', path: 'clean' },
      posture: {
        kind: 'task_output' as const,
        taskId: 'read-push-approval',
        path: 'branchPolicy.pushApproval',
      },
      ...reviewBindings('verdict', 'verdict'),
      reviewEnded: out(REVIEW_FINISHED_TASK_ID, 'decision'),
      incompleteReview: out(DECIDE_INCOMPLETE_REVIEW_TASK_ID, 'decision'),
      afterReview: {
        kind: 'task_output' as const,
        taskId: 'describe-pr',
        path: 'afterReview',
      },
      overrideBy: {
        kind: 'task_output' as const,
        taskId: 'describe-pr',
        path: 'afterReviewOverride.by',
      },
      severest: { kind: 'task_output' as const, taskId: 'describe-pr', path: 'severest' },
      overrideCheck: {
        kind: 'task_output' as const,
        taskId: 'verify-override',
        path: 'decision',
      },
      autonomy: { kind: 'space_autonomy' as const },
    },
    context: {
      strategy: 'scoped' as const,
      contextPolicy: 'auto-optimize' as const,
      learnings: 'none' as const,
      capabilities: {
        operations: ['workflow.run.decide'],
        integrations: [],
      },
    },
    inputTemplate: {
      state: {
        scanClean: { $bind: 'scanClean' },
        posture: { $bind: 'posture' },
        verdict: reviewValue('verdict'),
        reviewEnded: { $bind: 'reviewEnded' },
        incompleteReview: { $bind: 'incompleteReview' },
        afterReview: { $bind: 'afterReview' },
        overrideBy: { $bind: 'overrideBy' },
        severest: { $bind: 'severest' },
        overrideCheck: { $bind: 'overrideCheck' },
        autonomy: { $bind: 'autonomy' },
      },
      rules: PUSH_GATE_RULES,
      otherwise: PUSH_GATE_OTHERWISE,
    },
    outputProjection: {
      decision: { path: 'decision', onMissing: 'error' as const },
      reason: { path: 'reason', onMissing: 'error' as const },
      fixRound: { path: 'value', onMissing: 'null' as const },
    },
    promoteOutputs: [
      { kind: 'output_path' as const, path: 'decision', toState: 'pushDecision' },
      { kind: 'output_path' as const, path: 'reason', toState: 'pushReason' },
    ],
  };
}
