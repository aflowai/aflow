import { AFTER_REVIEW_DECISIONS, type DecisionChoiceQuestionSchema } from '@aflow/schemas';
import type { z } from 'zod';
import { REVIEW_SEVERITY_ONTOLOGY } from './reviewLocalChanges.js';

/**
 * The judgements Publish Local Changes is measured on — what follows a failed
 * check, and whether a review's findings are worth a fix round — as the
 * questions a decision model is asked. Defined once, here, so the measurement
 * of decision quality on the loop's own history (`yarn decisions:measure-loop`,
 * Plan 316 §7) asks them the same way each time.
 *
 * A failed check fails the run, and its question is asked by the measurement
 * alone until it has labelled `operator_install_mismatch` cases (Plan 316 §7).
 * The decision after a review is the rounds rule's table where a row covers
 * the case (`ROUNDS_RULE`, `@aflow/schemas`). The skill asks the review's
 * question only of a case no row covers, at the bar measured on Jev.
 */
export const AFTER_CHECK_MIN_CONFIDENCE = 0.8;
export const AFTER_REVIEW_MIN_CONFIDENCE = 0.8;
export const REVIEW_FAILURE_MIN_CONFIDENCE = 0.8;

export const AFTER_CHECK_ROUTES = [
  'recheck_on_timeout',
  'fix_commission',
  'operator_install_mismatch',
] as const;
export type AfterCheckRoute = (typeof AFTER_CHECK_ROUTES)[number];

/** The answers the after-review question offers: the decisions the pull request records. */
export const AFTER_REVIEW_ROUTES = AFTER_REVIEW_DECISIONS;
export type AfterReviewRoute = (typeof AFTER_REVIEW_ROUTES)[number];

/** The question name each decision's answer is read under: `answers.<name>`. */
export const AFTER_CHECK_QUESTION_NAME = 'next_step';
export const AFTER_REVIEW_QUESTION_NAME = 'after_review';

export const AFTER_CHECK_QUESTION = {
  type: 'choice',
  instructions:
    "The folder's checks did not pass on this publication's commit. From what they printed, what follows: running them again, a fix to the change, or the operator putting the machine right.",
  options: {
    recheck_on_timeout:
      "Nothing failed but time: tests ran out of their time under a loaded machine, or the checks were still running when the folder's time ran out, and nothing printed is an assertion, a type error, a lint finding or a guard refusing the change. Run on the same commit again, they are expected to pass.",
    fix_commission:
      'The checks found something wrong in the change itself — a failing assertion, a type error, a lint or format finding, a guard the change trips — which a coding agent can put right in the repository from what they printed.',
    operator_install_mismatch:
      'The checks could not run as the folder declares them on this machine — a missing tool or dependency, a version out of step with the lockfile, a sandbox or permission refusal, a service the checks reach that is not there — which only the operator can put right on the machine.',
  },
  minConfidence: AFTER_CHECK_MIN_CONFIDENCE,
} as const satisfies z.input<typeof DecisionChoiceQuestionSchema>;

/**
 * The cases the measurement asks it of: a review that did not approve,
 * whatever it found, and an approving one with a minor or worse among its
 * findings. The skill asks it only of a case the rounds rule's table leaves
 * open. The table covers every finished review today, so the skill asks it of
 * none until a row is narrowed. Its wording is
 * unchanged from when the skill first asked it, so a new measurement compares
 * with the old.
 */
export const AFTER_REVIEW_QUESTION = {
  type: 'choice',
  instructions: `These are the verdict and the findings of the review of a branch about to be published. Whether they are fixed on this branch before it merges, or it merges as it stands with them recorded. Each finding carries a severity, which means — ${REVIEW_SEVERITY_ONTOLOGY} Either the review did not approve, or at least one of these findings is a minor or worse: an approving review whose findings are all nits, or none, ends the rounds and is never asked.`,
  options: {
    fix_before_merge:
      'At least one of them should not merge as it is: a fix round on this branch is worth its cost before the branch merges.',
    publish_as_is:
      'They are narrow enough to merge as they stand and be fixed later, if at all; the pull request records them.',
  },
} as const satisfies z.input<typeof DecisionChoiceQuestionSchema>;

/** Where what stopped a review that could not judge its range lies: the answers its question offers. */
export const REVIEW_FAILURE_ROUTES = ['change', 'environment'] as const;
export type ReviewFailureRoute = (typeof REVIEW_FAILURE_ROUTES)[number];

export const REVIEW_FAILURE_QUESTION_NAME = 'failure_lies';

/**
 * Asked only of a review that finished without approving and named no defect
 * of the change. The publication's own rules read the answer beside the
 * checks that ran, and decide the push, a fix round or a hold from both.
 */
export const REVIEW_FAILURE_QUESTION = {
  type: 'choice',
  instructions:
    "This review of a branch about to be published finished without approving and named no defect of the change, so it could not judge the range. Its summary says which checks it ran and how each ended. The folder's own checks ran on the same commit, and their account is beside it. From both, say where what stopped the review lies.",
  options: {
    change:
      'In the change itself: a build, a type check, a test or a lint the review ran fails on code the range changes. A fix on the branch can put it right.',
    environment:
      "Outside the change: a tool, a dependency, a service, a permission or the machine failed the review's checks, its harness stopped, or its turn budget ran out first. Nothing it read points at the change.",
  },
  minConfidence: REVIEW_FAILURE_MIN_CONFIDENCE,
} as const satisfies z.input<typeof DecisionChoiceQuestionSchema>;
