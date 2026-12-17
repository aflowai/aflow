import {
  TERMINAL_RUN_STATUSES,
  type HostPushApproval,
  type WorkflowRunDecideRule,
} from '@aflow/schemas';
import { bind, ctx, out, runInput, SKIP, text } from './localPrShepherdWiring.js';
import {
  BRIEF_MAX_TURNS,
  REVIEW_FINDING_SCHEMA,
  REVIEW_LOCAL_CHANGES,
} from './reviewLocalChanges.js';

/**
 * Publish Local Changes' review of what its push adds (Plan 315 D22): how
 * deep it reads, decided by rules from the commit's shape, and the review
 * itself — retried once, as a task of its own, where it ended without a
 * result. Every task after it reads the review that counts: the retry's,
 * where it ran, the first one's otherwise, and the approving review on record
 * for the head where a publication of its branch as it stands reused one.
 */

export const REVIEW_TASK_ID = 'review-commit';
export const RETRY_REVIEW_TASK_ID = 'retry-review';
export const REVIEW_DEPTH_TASK_ID = 'decide-review-depth';
export const FIND_REVIEWED_HEAD_TASK_ID = 'find-reviewed-head';
export const REUSE_REVIEW_TASK_ID = 'reuse-review';
export const DECIDE_REVIEW_REUSE_TASK_ID = 'decide-review-reuse';
export const FIND_REVIEWED_RANGE_TASK_ID = 'find-reviewed-range';
export const REUSE_RANGE_REVIEW_TASK_ID = 'reuse-range-review';
export const REQUIRED_DEPTH_TASK_ID = 'decide-required-depth';
/** Whether the review that counts finished: read by the rounds rule and by the decision where it did not. */
export const REVIEW_FINISHED_TASK_ID = 'decide-review-finished';
/** Its decision where the review approved or named a defect of the change. */
export const REVIEW_FINISHED = 'finished';

/**
 * The slug of the publication itself, whose earlier runs hold the review
 * records a publication of a branch as it stands reuses. Written out rather
 * than imported, since the skill imports this module; a test holds the two equal.
 */
export const PUBLICATION_SLUG = 'publish-local-changes';

/**
 * The skill whose verdict on the commit, or the decision on whose findings,
 * can stand in for the operator's approval — named by its catalog entry, so
 * only that skill as the Store installed it may skip the approval, never
 * whatever holds its slug.
 */
const REVIEW_SKILL = {
  catalogId: REVIEW_LOCAL_CHANGES.catalogId,
  slug: REVIEW_LOCAL_CHANGES.bundle.workflow.slug,
};

/** The Local Code Review's own task, whose output names the commit its review stood on. */
export const REVIEW_SKILL_TASK_ID =
  REVIEW_LOCAL_CHANGES.bundle.workflow.tasks.find((task) => task.operation === 'host.harness.run')
    ?.taskId ?? 'review';

/**
 * The query for a Local Code Review run of exactly one range, whoever started
 * it, as the run recorded that range: started `from` the base, its review
 * standing on the head's sha as the host resolved its `at`, and approving.
 * The shepherd reads a review on record by the same query, so the publication
 * and the merge accept one review for one range. `startedWith` names further
 * run inputs the run must have been started with, such as the publication's
 * folder and the depth and turn budget pairs that satisfy it.
 */
export function reviewRunOfRange(
  base: unknown,
  head: unknown,
  startedWith: ReadonlyArray<Record<string, unknown>> = [],
) {
  return reviewRunStartedFrom({ field: 'from', equals: base }, head, startedWith);
}

/**
 * The same query where the range may start at any one of `bases`, each a
 * range that ends at the head. A base that resolves absent drops out of the
 * list, so the list never matches a run started without `from`, which
 * reviewed the head commit alone.
 */
export function reviewRunOfRanges(
  bases: readonly unknown[],
  head: unknown,
  startedWith: ReadonlyArray<Record<string, unknown>> = [],
) {
  return reviewRunStartedFrom({ field: 'from', oneOf: bases }, head, startedWith);
}

function reviewRunStartedFrom(
  from: Record<string, unknown>,
  head: unknown,
  startedWith: ReadonlyArray<Record<string, unknown>>,
) {
  return {
    slug: REVIEW_SKILL.slug,
    input: startedWith.length === 0 ? from : [from, ...startedWith],
    succeeded: [
      { taskId: REVIEW_SKILL_TASK_ID, output: { path: 'baseSha', equals: head } },
      { taskId: REVIEW_SKILL_TASK_ID, output: { path: 'result.verdict', equals: 'approve' } },
    ],
    status: ['completed'],
    limit: 1,
  };
}

/**
 * The review run inputs a reused review is pinned by together, in the order
 * each pair of `depthBudgetsSatisfying` lists them: the depth a review was
 * started at, and the turn budget it was capped at.
 */
export const DEPTH_BUDGET_INPUTS = ['depth', 'maxTurns'] as const;

/** The same two, as the publication's review task records the inputs it started its review with. */
const REVIEWED_DEPTH_BUDGET = DEPTH_BUDGET_INPUTS.map((input) => `reviewed.${input}`);

/** The one posture under which the publication reviews its commit to decide whether to ask. */
const REVIEW_GATED_POSTURE: HostPushApproval = 'unless-unreviewed';

/**
 * Only the posture that depends on a review starts one, so a verdict always
 * belongs to a run whose approval it decides — and only over a range the
 * scan cleared, since an unread file or a line marked allowed may hold what
 * the coding agent's provider must not see, and the approval is asked for
 * such a range whatever a review says.
 */
export const REVIEW_RUNS = [
  `tasks.read-push-approval.output.branchPolicy.pushApproval == '${REVIEW_GATED_POSTURE}'`,
  'tasks.scan-commit.output.clean == true',
];

/**
 * Where the publication runs a review of its own: wherever a review runs at
 * all, unless it reuses the approving review on record for the exact range it
 * publishes as it stands. A commit made by this run is always reviewed.
 */
const FRESH_REVIEW_RUNS = [
  ...REVIEW_RUNS,
  `tasks.${DECIDE_REVIEW_REUSE_TASK_ID}.output.decision == 'review'`,
];

// --- How deep the review reads -----------------------------------------------

/**
 * The areas the commit task counts what the push changes within. `deep`
 * covers the contracts every service reads, the orchestrator, the executor
 * that runs on the operator's machine, the database's migrations, and agent
 * instruction files at any depth;
 * `light` is documentation and tests.
 */
export const REVIEW_DEPTH_AREAS = {
  deep: [
    '**/CLAUDE.md',
    '**/AGENTS.md',
    'packages/schemas/**',
    'apps/aflow-orchestrator/**',
    'apps/aflow-executor-host/**',
    'packages/database/src/migrations/**',
    'packages/database/src/tenant/migrations/**',
  ],
  light: ['docs/**', '**/*.md', '**/__tests__/**', '**/*.test.*', '**/*.spec.*'],
};

/**
 * Fewer changed lines than this, added and removed together, is a small change.
 * The commit task counts a binary file at `HOST_BINARY_FILE_LINES`; this stays
 * at or below that floor, so a push of binaries alone is never small.
 */
export const SMALL_CHANGE_LINES = 30;

export const UNMEASURED_REASON =
  'The commit task did not report what the push changes, so the review reads at `standard`, the depth it read at before its shape was measured.';
export const DEEP_REASON =
  "The push changes agent instructions, a schema, the orchestrator, the host executor or a database migration: the review reads at `deep`, running the project's own checks over what it touches.";
export const DOCS_TESTS_REASON =
  'The push changes documentation and tests alone: the review reads at `brief`.';
export const SMALL_CHANGE_REASON = `The push changes fewer than ${String(SMALL_CHANGE_LINES)} lines, none of them under the schemas, the orchestrator, the host executor or a database migration: the review reads at \`brief\`.`;
export const STANDARD_REASON = `The push changes code outside the sensitive paths, in ${String(SMALL_CHANGE_LINES)} lines or more: the review reads at \`standard\`.`;

/**
 * The depth, by the commit's shape. Deep is read first, so it takes
 * precedence over brief: a one-line change to a schema, a migration, the
 * orchestrator or the host executor is read deep, because a small change there
 * reaches every service or the operator's machine, and the size of a diff says
 * nothing about the size of what it can break. That ordering is the choice to
 * argue with. A shape the commit did not report reads `standard`, never
 * `brief`: an unmeasured change is not a small one.
 *
 * The turn budget travels as the rule's value. `brief` takes
 * `BRIEF_MAX_TURNS`, the budget Local Code Review sizes a brief review by;
 * `standard` and `deep` take none, as Local Code Review has them — its
 * `maxTurns` admits no more than the brief budget, and those depths read the
 * range through, bounded by the review's own timeout.
 */
export const REVIEW_DEPTH_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: 'state.changes == null' },
    decision: 'standard',
    reason: UNMEASURED_REASON,
  },
  {
    when: { expression: 'state.changes.areas.deep.files > 0' },
    decision: 'deep',
    reason: DEEP_REASON,
  },
  {
    when: { expression: 'state.changes.areas.light.files == state.changes.files' },
    decision: 'brief',
    reason: DOCS_TESTS_REASON,
    value: BRIEF_MAX_TURNS,
  },
  {
    when: { expression: `state.changes.lines < ${String(SMALL_CHANGE_LINES)}` },
    decision: 'brief',
    reason: SMALL_CHANGE_REASON,
    value: BRIEF_MAX_TURNS,
  },
];

export const REVIEW_DEPTH_OTHERWISE = { decision: 'standard', reason: STANDARD_REASON };

export const DECIDE_REVIEW_DEPTH_TASK = {
  taskId: REVIEW_DEPTH_TASK_ID,
  name: 'Decide how deep the review reads',
  goal: "Decide, by rules over what the commit task counted of the push's changes, the depth the review reads at and the turns it is given: `deep` where any file is under the schemas, the orchestrator, the host executor or a database migration, however small the change; `brief` where only documentation and tests change, or fewer than 30 lines; `standard` otherwise. No model is asked.",
  type: 'operation' as const,
  operation: 'workflow.run.decide',
  dependsOn: ['commit', 'read-push-approval', 'scan-commit', DECIDE_REVIEW_REUSE_TASK_ID],
  when: { allOf: FRESH_REVIEW_RUNS, onMissingRef: SKIP },
  retryability: 'safe' as const,
  maxAttempts: 1,
  inputBindings: { changes: out('commit', 'commit.pushChanges') },
  context: ctx('workflow.run.decide'),
  inputTemplate: {
    state: { changes: bind('changes') },
    rules: REVIEW_DEPTH_RULES,
    otherwise: REVIEW_DEPTH_OTHERWISE,
  },
  // Unprojected: `value`, the turn budget, is absent where the depth takes
  // none, so the review's `maxTurns` is dropped rather than handed a null.
};

// --- The review, and its one retry -------------------------------------------

const REVIEW_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['verdict', 'reviewSummary', 'findings', 'outcome', 'reviewRunId', 'reviewed'],
  additionalProperties: false,
  properties: {
    reviewed: {
      type: 'object',
      required: ['from', 'at'],
      properties: {
        from: { type: 'string', minLength: 1 },
        at: { type: 'string', minLength: 1 },
      },
      description:
        'What the review was started on: `from..at`, where `at` is the commit this run pushes — the sha `verdict` is for.',
    },
    verdict: {
      type: ['string', 'null'],
      description:
        'What the review of this commit returned: approve, request_changes or comment; null when it did not complete.',
    },
    reviewSummary: {
      type: ['string', 'null'],
      description:
        "The review's own account — every finding by severity and `file:line`, and the checks it ran — which the pull request carries; null when it did not complete.",
    },
    findings: {
      type: ['array', 'null'],
      items: REVIEW_FINDING_SCHEMA,
      description:
        'Every finding as the review returned it — severity, file, line, claim, evidence, suggestion — which the decision after the review weighs and the pull request records; null when the review did not complete.',
    },
    outcome: {
      type: 'string',
      description:
        'How the review run ended: completed, failed or cancelled — or paused, when it stopped for something only an operator can supply and was cancelled.',
    },
    reviewRunId: { type: 'string', format: 'uuid' },
  },
};

// --- The publication's check, handed to the review --------------------------

/** The two tasks that run the folder's checks: the second runs only where the first lost tests to their time. */
export const CHECK_TASK_ID = 'check-commit';
export const RECHECK_TASK_ID = 'recheck-commit';

/**
 * What the review is handed of the check that counts, by the name each
 * projects it under. Each check task projects every one, a missing value as
 * null, so the second run's value is never mixed with the first's.
 */
export const HANDED_CHECK_FIELDS = [
  'passed',
  'checks',
  'summary',
  'tail',
  'durationMs',
  'skippedListenerTests',
  'failingGuard',
] as const;

const rechecked = (name: string) => prefixed('recheck', name);
const checked = (name: string) => prefixed('check', name);

/** Both check tasks' fields, and the commit each says it cleared, as bindings. */
export const HANDED_CHECK_BINDINGS = {
  ...Object.fromEntries(
    [...HANDED_CHECK_FIELDS, 'clearedSha'].flatMap((field) => [
      [checked(field), out(CHECK_TASK_ID, field)],
      [rechecked(field), out(RECHECK_TASK_ID, field)],
    ]),
  ),
  checkSkipped: out(CHECK_TASK_ID, 'skipped'),
};

/**
 * The check that counts, as the review takes it as `publicationCheck`: the
 * second run's where it ran, the first's otherwise. `sha` is the commit the
 * check says it cleared, else the commit this run checked and the review
 * stands on. The review reuses the check only where `sha` is its own `at`.
 */
export const HANDED_CHECK = {
  sha: {
    $firstOf: [
      { $text: [bind(rechecked('clearedSha'))] },
      { $text: [bind(checked('clearedSha'))] },
      bind('at'),
    ],
  },
  ...Object.fromEntries(
    HANDED_CHECK_FIELDS.map((field) => [
      field,
      { $firstOf: [bind(rechecked(field)), bind(checked(field))] },
    ]),
  ),
  skipped: bind('checkSkipped'),
};

function reviewTask(retry: boolean) {
  return {
    taskId: retry ? RETRY_REVIEW_TASK_ID : REVIEW_TASK_ID,
    name: retry ? 'Review the commit again, once' : 'Review the commit',
    goal: retry
      ? "Where the review ended without a result — its run failed, or its harness exited without writing one — run the same Local Code Review once more, as a run of its own with the same inputs, and wait for it to finish with its verdict. Only a second review without a result leaves the push to the publication's own decision on a review that could not finish."
      : "Run a Local Code Review of everything the push would add — this run's commit and every commit under it that `origin`'s base branch does not hold — as a run of its own, at the depth decided from the commit's shape, and wait for it to finish with its verdict. Hand it the folder's checks as this run ran them on the commit, so it does not run them again on the same commit.",
    type: 'operation' as const,
    operation: 'workflow.run.start',
    // After the scan as well: a commit carrying a secret is never handed to
    // a coding agent, whose provider would read it.
    dependsOn: retry
      ? [REVIEW_TASK_ID, REVIEW_DEPTH_TASK_ID]
      : ['read-push-approval', 'scan-commit', DECIDE_REVIEW_REUSE_TASK_ID, REVIEW_DEPTH_TASK_ID],
    // A run cancelled by a person is their answer, not a missing result.
    when: retry
      ? {
          allOf: [
            `tasks.${REVIEW_TASK_ID}.output.verdict == null`,
            `tasks.${REVIEW_TASK_ID}.output.outcome != 'cancelled'`,
          ],
          onMissingRef: SKIP,
        }
      : { allOf: FRESH_REVIEW_RUNS, onMissingRef: SKIP },
    // A review that could not run is no verdict, not a failed publication:
    // the decision on a review that could not finish reads its status.
    optional: true,
    // A second attempt starts a second review, and the one retry is its own
    // task so the run shows it happened.
    retryability: 'unsafe' as const,
    maxAttempts: 1,
    inputBindings: {
      bindingId: runInput('bindingId'),
      // `pushRange`'s two ends: the review builds the range from them, so it
      // reads exactly what the scan read. The tip is where its checkout
      // stands — not the folder's own HEAD, which is where the commission
      // started, since the commit lands on a branch nothing has checked out.
      from: out('commit', 'commit.pushBaseSha'),
      at: out('commit', 'commit.sha'),
      reviewHarness: runInput('reviewHarness'),
      depth: out(REVIEW_DEPTH_TASK_ID, 'decision'),
      maxTurns: out(REVIEW_DEPTH_TASK_ID, 'value'),
      findings: runInput('findings'),
      ...HANDED_CHECK_BINDINGS,
    },
    context: ctx('workflow.run.start'),
    inputTemplate: {
      slug: REVIEW_SKILL.slug,
      catalogId: REVIEW_SKILL.catalogId,
      inputs: {
        bindingId: bind('bindingId'),
        from: bind('from'),
        at: bind('at'),
        depth: bind('depth'),
        // Unset, each key is dropped: no turn budget, and the review's own default harness.
        maxTurns: bind('maxTurns'),
        harness: bind('reviewHarness'),
        // The earlier rounds' closed marks, which this round re-checks against its range.
        priorFindings: bind('findings'),
        // The folder's checks as this run ran them on `at`, so the review does not run them again.
        publicationCheck: HANDED_CHECK,
      },
      wait: 'until_complete',
    },
    // A review that failed, was cancelled or paused carries no promoted
    // output, so its verdict reads null.
    outputProjection: {
      verdict: { path: 'result.output.verdict', onMissing: 'null' as const },
      reviewSummary: { path: 'result.output.reviewSummary', onMissing: 'null' as const },
      findings: { path: 'result.output.findings', onMissing: 'null' as const },
      outcome: { path: 'outcome', onMissing: 'error' as const },
      reviewRunId: { path: 'runId', onMissing: 'error' as const },
      // The Local PR Shepherd trusts a verdict only for the head it reads
      // (Plan 321 D6): `reviewed.at` is the commit this push carries.
      reviewed: { fromInput: 'inputs' },
    },
    // The review run holds every finding whole, which is what a fix round is
    // briefed from; the run names it so whoever starts one can read it.
    promoteOutputs: [{ kind: 'output_path' as const, path: 'reviewRunId', toState: 'reviewRunId' }],
    outputContract: { schema: REVIEW_OUTPUT_SCHEMA },
  };
}

export const REVIEW_TASKS = [reviewTask(false), reviewTask(true)];

// --- Reusing the approving review on record for the head ---------------------

/**
 * A publication of a branch as it stands makes no commit, so its head may be
 * one an earlier publication already reviewed. Where a Local Code Review that
 * approved that exact sha is on record, the publication reuses it rather than
 * reviewing the same commit again. Its review then is that verdict, recorded
 * as `reuse-review` with the original review run's id, so the push gate and
 * the Local PR Shepherd's merge gate read one record. A nearby commit is never
 * reused: the record must name the head's own sha. Nor is a review of another
 * range: the record must have read from the base this run's review would read
 * from, `pushBaseSha`, since an approval of `a..head` says nothing of `b..head`.
 */
const AS_IT_STANDS = 'tasks.commit.output.commit.asItStands == true';

/**
 * The newest finished publication of this branch whose own review was of
 * exactly this head's range — from `pushBaseSha`, at the head's sha — and
 * approved it, as that review task recorded it. The
 * review task of a publication that reused a review records nothing, so the
 * record found is always the one a review run wrote. Its review must have run
 * on this run's own connected folder, at a depth that satisfies this
 * publication, with no turn budget smaller than that depth needs, as a review
 * run found for the range must. A record that fails any of these is not
 * found, and the range lookup runs.
 */
export const FIND_REVIEWED_HEAD_TASK = {
  taskId: FIND_REVIEWED_HEAD_TASK_ID,
  name: 'Find an approving review on record for this head',
  goal: "Where the branch is published as it stands, find the newest finished publication of this branch whose Local Code Review was of exactly this head's range — the same base, at the head's sha — and approved it, its review run on this publication's connected folder at a depth that satisfies this publication, with no turn budget smaller than that depth needs. Only the exact range counts, never a commit near the head, a review from another base or folder, a shallower review, or one cut short by its turn budget.",
  type: 'operation' as const,
  operation: 'workflow.run.list',
  dependsOn: ['commit', 'read-push-approval', 'scan-commit', REQUIRED_DEPTH_TASK_ID],
  when: { allOf: [...REVIEW_RUNS, AS_IT_STANDS], onMissingRef: SKIP },
  // A read that fails finds nothing to reuse, and the review runs.
  optional: true,
  retryability: 'safe' as const,
  maxAttempts: 2,
  inputBindings: {
    branch: out('commit', 'commit.branch'),
    headSha: out('commit', 'commit.sha'),
    pushBaseSha: out('commit', 'commit.pushBaseSha'),
    bindingId: runInput('bindingId'),
    depthBudgets: out(REQUIRED_DEPTH_TASK_ID, 'value.depthBudgets'),
  },
  context: ctx('workflow.run.list'),
  inputTemplate: {
    slug: PUBLICATION_SLUG,
    // As text: the list compares a bounded string, which a sha and a branch name are.
    // A publication's review ran on the folder the publication was started on.
    input: [
      { field: 'branch', equals: text('branch') },
      { field: 'bindingId', equals: text('bindingId') },
    ],
    succeeded: [
      { taskId: REVIEW_TASK_ID, output: { path: 'reviewed.at', equals: text('headSha') } },
      { taskId: REVIEW_TASK_ID, output: { path: 'reviewed.from', equals: text('pushBaseSha') } },
      { taskId: REVIEW_TASK_ID, output: { path: 'verdict', equals: 'approve' } },
      {
        taskId: REVIEW_TASK_ID,
        output: {
          paths: [...REVIEWED_DEPTH_BUDGET],
          oneOf: bind('depthBudgets'),
        },
      },
    ],
    status: [...TERMINAL_RUN_STATUSES],
    limit: 1,
  },
};

const REUSED_REVIEW_OUTPUT_SCHEMA = {
  ...REVIEW_OUTPUT_SCHEMA,
  required: [...REVIEW_OUTPUT_SCHEMA.required, 'reusedFrom'],
  properties: {
    ...REVIEW_OUTPUT_SCHEMA.properties,
    reviewRunId: {
      type: 'string',
      format: 'uuid',
      description: 'The review run that wrote the verdict this publication reuses.',
    },
    reusedFrom: {
      type: 'string',
      format: 'uuid',
      description: "The earlier publication whose review task recorded that run's verdict.",
    },
  },
};

/**
 * The record the publication reuses, read from the earlier publication's own
 * review task as it stands — its final attempt, where the review was retried
 * in place. The same shape as a review this run started, so every task after
 * it reads either one alike, and the original review run's id travels with it.
 */
export const REUSE_REVIEW_TASK = {
  taskId: REUSE_REVIEW_TASK_ID,
  name: 'Read the approving review on record for this head',
  goal: "Read the review record the earlier publication holds for this head — the verdict, the findings, the commit reviewed and the review run that wrote them — as this publication's own review record, pointing at that run.",
  type: 'operation' as const,
  operation: 'workflow.run.detail',
  dependsOn: [FIND_REVIEWED_HEAD_TASK_ID],
  when: {
    expression: `tasks.${FIND_REVIEWED_HEAD_TASK_ID}.output.runs[0].id != null`,
    onMissingRef: SKIP,
  },
  // A record that cannot be read whole is not reused, and the review runs.
  optional: true,
  retryability: 'safe' as const,
  maxAttempts: 2,
  inputBindings: { runId: out(FIND_REVIEWED_HEAD_TASK_ID, 'runs[0].id') },
  context: ctx('workflow.run.detail'),
  inputTemplate: { runId: bind('runId'), compact: true, taskOutput: REVIEW_TASK_ID },
  outputProjection: {
    verdict: { path: 'taskOutput.output.verdict', onMissing: 'error' as const },
    reviewSummary: { path: 'taskOutput.output.reviewSummary', onMissing: 'null' as const },
    findings: { path: 'taskOutput.output.findings', onMissing: 'null' as const },
    outcome: { path: 'taskOutput.output.outcome', onMissing: 'error' as const },
    reviewRunId: { path: 'taskOutput.output.reviewRunId', onMissing: 'error' as const },
    reviewed: { path: 'taskOutput.output.reviewed', onMissing: 'error' as const },
    reusedFrom: { path: 'run.runId', onMissing: 'error' as const },
  },
  promoteOutputs: [
    { kind: 'output_path' as const, path: 'reviewRunId', toState: 'reviewRunId' },
    { kind: 'output_path' as const, path: 'reusedFrom', toState: 'reviewReusedFrom' },
  ],
  outputContract: { schema: REUSED_REVIEW_OUTPUT_SCHEMA },
};

/** Local Code Review's depths, shallowest first. */
export const REVIEW_DEPTHS = ['brief', 'standard', 'deep'] as const;

/** The depth Local Code Review reads at where it is started without one. */
const DEFAULT_REVIEW_DEPTH = 'standard';

/**
 * The `depth` inputs a review run may have been started with to satisfy a
 * publication that requires `depth`: that depth and every deeper one. A run
 * started without a depth read at the default, so it satisfies wherever the
 * default does, which `null` names.
 */
export function depthsSatisfying(depth: string): Array<string | null> {
  const rank = REVIEW_DEPTHS.findIndex((each) => each === depth);
  if (rank < 0) throw new Error(`No review depth is named '${depth}'`);
  const deeper: Array<string | null> = REVIEW_DEPTHS.slice(rank);
  return deeper.includes(DEFAULT_REVIEW_DEPTH) ? [...deeper, null] : deeper;
}

/**
 * The `depth` and `maxTurns` pairs a review run may have been started with to
 * satisfy a publication that requires `depth`. A depth counts only with a
 * turn budget no smaller than its own needs. `brief` is sized by
 * `BRIEF_MAX_TURNS`, and Local Code Review admits no larger cap. `standard`
 * and `deep` read the range through, so any cap at all cuts them short. A
 * `null` names an input the run was started without.
 */
export function depthBudgetsSatisfying(depth: string): Array<[string | null, number | null]> {
  return depthsSatisfying(depth).flatMap((each): Array<[string | null, number | null]> =>
    each === 'brief'
      ? [
          [each, null],
          [each, BRIEF_MAX_TURNS],
        ]
      : [[each, null]],
  );
}

/**
 * The depth this publication's own review would read at, by the rules it
 * would read it by, each handing on the depth and turn budget pairs that
 * satisfy it.
 */
export const REQUIRED_DEPTH_RULES: readonly WorkflowRunDecideRule[] = REVIEW_DEPTH_RULES.map(
  ({ when, decision, reason }) => ({
    when,
    decision,
    reason,
    value: { depthBudgets: depthBudgetsSatisfying(decision) },
  }),
);

/**
 * The run state the Local PR Shepherd pins its own find of a review run of
 * the pushed range by: the connected folder the publication pushed from, and
 * the depth and turn budget pairs `decide-required-depth` handed on.
 */
export const PUSH_BINDING_STATE = 'pushBindingId';
export const RANGE_REVIEW_DEPTH_BUDGETS_STATE = 'rangeReviewDepthBudgets';

export const REQUIRED_DEPTH_OTHERWISE = {
  ...REVIEW_DEPTH_OTHERWISE,
  value: { depthBudgets: depthBudgetsSatisfying(REVIEW_DEPTH_OTHERWISE.decision) },
};

export const DECIDE_REQUIRED_DEPTH_TASK = {
  taskId: REQUIRED_DEPTH_TASK_ID,
  name: 'Decide the review depth a reused review must have read at',
  goal: "Where the branch is published as it stands, decide by the review-depth rules the depth this publication's own review would read at, and hand on that depth and every deeper one, each with the turn budgets it reads through: none, or for `brief` its own brief budget. A publication's record or a review run found for the range counts only where its review was started with one of those pairs. No model is asked.",
  type: 'operation' as const,
  operation: 'workflow.run.decide',
  dependsOn: ['commit', 'read-push-approval', 'scan-commit'],
  when: { allOf: [...REVIEW_RUNS, AS_IT_STANDS], onMissingRef: SKIP },
  retryability: 'safe' as const,
  maxAttempts: 1,
  inputBindings: { changes: out('commit', 'commit.pushChanges') },
  context: ctx('workflow.run.decide'),
  inputTemplate: {
    state: { changes: bind('changes') },
    rules: REQUIRED_DEPTH_RULES,
    otherwise: REQUIRED_DEPTH_OTHERWISE,
  },
  promoteOutputs: [
    {
      kind: 'output_path' as const,
      path: 'value.depthBudgets',
      toState: RANGE_REVIEW_DEPTH_BUDGETS_STATE,
    },
  ],
};

/**
 * The Local Code Review run on record for this exact range, whoever started
 * it: a review an operator or an agent ran on its own, or one a publication
 * started. The ledger selects it by what the run recorded — started `from`
 * this run's `pushBaseSha` on this run's own connected folder, at a depth
 * that satisfies this publication with no turn budget smaller than that depth
 * needs, its review standing on the head's sha as the host resolved it, and
 * its verdict `approve`. So neither a review of another base or another
 * folder, nor a shallower review, nor one cut short by its turn budget, nor
 * one of a head that has since moved is found.
 */
export const FIND_REVIEWED_RANGE_TASK = {
  taskId: FIND_REVIEWED_RANGE_TASK_ID,
  name: 'Find an approving Local Code Review run of this range',
  goal: "Where the branch is published as it stands, find the newest completed Local Code Review run, whoever started it, that was started on this publication's connected folder from this head's base, at a depth that satisfies this publication with no turn budget smaller than that depth needs, and approved the head's own sha. Only the exact range counts, never a commit near the head, a review from another base or folder, a shallower review, or one cut short by its turn budget.",
  type: 'operation' as const,
  operation: 'workflow.run.list',
  dependsOn: ['commit', 'read-push-approval', 'scan-commit', REQUIRED_DEPTH_TASK_ID],
  when: { allOf: [...REVIEW_RUNS, AS_IT_STANDS], onMissingRef: SKIP },
  // A read that fails finds nothing to reuse, and the review runs.
  optional: true,
  retryability: 'safe' as const,
  maxAttempts: 2,
  inputBindings: {
    headSha: out('commit', 'commit.sha'),
    pushBaseSha: out('commit', 'commit.pushBaseSha'),
    bindingId: runInput('bindingId'),
    depthBudgets: out(REQUIRED_DEPTH_TASK_ID, 'value.depthBudgets'),
  },
  context: ctx('workflow.run.list'),
  inputTemplate: reviewRunOfRange(text('pushBaseSha'), text('headSha'), [
    { field: 'bindingId', equals: text('bindingId') },
    { fields: [...DEPTH_BUDGET_INPUTS], oneOf: bind('depthBudgets') },
  ]),
};

const REUSED_RANGE_REVIEW_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['verdict', 'reviewSummary', 'findings', 'outcome', 'reviewRunId', 'reviewedAt'],
  additionalProperties: false,
  properties: {
    ...REVIEW_OUTPUT_SCHEMA.properties,
    reviewRunId: {
      type: 'string',
      format: 'uuid',
      description: 'The Local Code Review run whose verdict this publication reuses.',
    },
    reviewedAt: {
      type: 'string',
      minLength: 1,
      description: 'The commit that review stood on, as the host resolved its `at`.',
    },
  },
};

/**
 * The review run found, read as the publication's own review reads one: its
 * verdict, summary and findings from the run's result, and the commit it
 * stood on from its review task. Read only where no publication's record was
 * reused, so one record is the review that counts.
 */
export const REUSE_RANGE_REVIEW_TASK = {
  taskId: REUSE_RANGE_REVIEW_TASK_ID,
  name: 'Read the approving Local Code Review run of this range',
  goal: "Read the Local Code Review run found for this exact range — its verdict, summary and findings, the commit it stood on and its run id — as this publication's own review record, pointing at that run. Not read where a publication's record of the head was read already.",
  type: 'operation' as const,
  operation: 'workflow.run.detail',
  dependsOn: [FIND_REVIEWED_RANGE_TASK_ID, REUSE_REVIEW_TASK_ID],
  when: {
    allOf: [
      `tasks.${FIND_REVIEWED_RANGE_TASK_ID}.output.runs[0].id != null`,
      `tasks.${REUSE_REVIEW_TASK_ID}.status != 'succeeded'`,
    ],
    onMissingRef: SKIP,
  },
  // A record that cannot be read whole is not reused, and the review runs.
  optional: true,
  retryability: 'safe' as const,
  maxAttempts: 2,
  inputBindings: { runId: out(FIND_REVIEWED_RANGE_TASK_ID, 'runs[0].id') },
  context: ctx('workflow.run.detail'),
  inputTemplate: { runId: bind('runId'), compact: true, taskOutput: REVIEW_SKILL_TASK_ID },
  outputProjection: {
    verdict: { path: 'result.output.verdict', onMissing: 'error' as const },
    reviewSummary: { path: 'result.output.reviewSummary', onMissing: 'null' as const },
    findings: { path: 'result.output.findings', onMissing: 'null' as const },
    outcome: { path: 'run.status', onMissing: 'error' as const },
    reviewRunId: { path: 'run.runId', onMissing: 'error' as const },
    reviewedAt: { path: 'taskOutput.output.baseSha', onMissing: 'error' as const },
  },
  promoteOutputs: [{ kind: 'output_path' as const, path: 'reviewRunId', toState: 'reviewRunId' }],
  outputContract: { schema: REUSED_RANGE_REVIEW_OUTPUT_SCHEMA },
};

export const REUSE_REASON =
  'An approving Local Code Review is on record for this exact range — the same base, at the head the branch is published at as it stands: it is reused, and no review runs.';
export const RANGE_REUSE_REASON =
  'An approving Local Code Review run is on record for this exact range — started on this folder from the same base, at a depth that satisfies this publication, standing on the head the branch is published at as it stands — whoever started it: it is reused, and no review runs.';
export const NEW_COMMIT_REASON =
  'The publication carries a commit of its own, so the review runs on everything the push adds.';
export const NO_RECORD_REASON =
  'No approving Local Code Review is on record for this exact range — the same base, at this head — so the review runs on everything the push adds, as for a new commit.';

/**
 * Reuse holds only where the branch stands as it was, the record approves,
 * names a review run and was of exactly the range this run's review would
 * read — the same base, at the head this run pushes. Both ends are compared
 * here again, so no record of another commit or another range is ever taken.
 */
export const REVIEW_REUSE_RULES: readonly WorkflowRunDecideRule[] = [
  {
    when: { expression: 'state.asItStands != true' },
    decision: 'review',
    reason: NEW_COMMIT_REASON,
  },
  {
    when: {
      allOf: [
        "state.verdict == 'approve'",
        'state.reviewRunId != null',
        'state.reviewedAt != null',
        'state.reviewedAt == state.head',
        'state.reviewedFrom != null',
        'state.reviewedFrom == state.base',
      ],
    },
    decision: 'reuse',
    reason: REUSE_REASON,
  },
  // The ledger found the run by its base, so only the head is left to compare.
  {
    when: {
      allOf: [
        "state.rangeVerdict == 'approve'",
        'state.rangeReviewRunId != null',
        'state.rangeReviewedAt != null',
        'state.rangeReviewedAt == state.head',
      ],
    },
    decision: 'reuse',
    reason: RANGE_REUSE_REASON,
  },
];

export const REVIEW_REUSE_OTHERWISE = { decision: 'review', reason: NO_RECORD_REASON };

export const DECIDE_REVIEW_REUSE_TASK = {
  taskId: DECIDE_REVIEW_REUSE_TASK_ID,
  name: 'Decide whether the review on record is reused',
  goal: "Decide, by rules, whether this publication reuses the approving review on record for its head or runs its own: `reuse` only for a branch published as it stands whose record approved exactly this range — the same base, at this head's sha; `review` otherwise, and always for a commit this run made. No model is asked.",
  type: 'operation' as const,
  operation: 'workflow.run.decide',
  dependsOn: [
    'commit',
    'read-push-approval',
    'scan-commit',
    REUSE_REVIEW_TASK_ID,
    REUSE_RANGE_REVIEW_TASK_ID,
  ],
  when: { allOf: REVIEW_RUNS, onMissingRef: SKIP },
  retryability: 'safe' as const,
  maxAttempts: 1,
  inputBindings: {
    asItStands: out('commit', 'commit.asItStands'),
    head: out('commit', 'commit.sha'),
    base: out('commit', 'commit.pushBaseSha'),
    verdict: out(REUSE_REVIEW_TASK_ID, 'verdict'),
    reviewRunId: out(REUSE_REVIEW_TASK_ID, 'reviewRunId'),
    reviewedAt: out(REUSE_REVIEW_TASK_ID, 'reviewed.at'),
    reviewedFrom: out(REUSE_REVIEW_TASK_ID, 'reviewed.from'),
    rangeVerdict: out(REUSE_RANGE_REVIEW_TASK_ID, 'verdict'),
    rangeReviewRunId: out(REUSE_RANGE_REVIEW_TASK_ID, 'reviewRunId'),
    rangeReviewedAt: out(REUSE_RANGE_REVIEW_TASK_ID, 'reviewedAt'),
  },
  context: ctx('workflow.run.decide'),
  inputTemplate: {
    state: {
      asItStands: bind('asItStands'),
      head: bind('head'),
      base: bind('base'),
      verdict: bind('verdict'),
      reviewRunId: bind('reviewRunId'),
      reviewedAt: bind('reviewedAt'),
      reviewedFrom: bind('reviewedFrom'),
      rangeVerdict: bind('rangeVerdict'),
      rangeReviewRunId: bind('rangeReviewRunId'),
      rangeReviewedAt: bind('rangeReviewedAt'),
    },
    rules: REVIEW_REUSE_RULES,
    otherwise: REVIEW_REUSE_OTHERWISE,
  },
  outputProjection: {
    decision: { path: 'decision', onMissing: 'error' as const },
    reason: { path: 'reason', onMissing: 'error' as const },
  },
};

/**
 * The reuse, in the order its tasks run: the depth a reused review must
 * satisfy first, which both lookups read, and before the depth a review of
 * its own reads at.
 */
export const REVIEW_REUSE_TASKS = [
  DECIDE_REQUIRED_DEPTH_TASK,
  FIND_REVIEWED_HEAD_TASK,
  REUSE_REVIEW_TASK,
  FIND_REVIEWED_RANGE_TASK,
  REUSE_RANGE_REVIEW_TASK,
  DECIDE_REVIEW_REUSE_TASK,
];

// --- The review that counts --------------------------------------------------

/** Every task that can hold the review that counts, for a task that reads it to wait on. */
export const REVIEW_TASK_IDS = [
  REVIEW_TASK_ID,
  RETRY_REVIEW_TASK_ID,
  REUSE_REVIEW_TASK_ID,
  REUSE_RANGE_REVIEW_TASK_ID,
];

function prefixed(prefix: string, name: string) {
  return `${prefix}${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}
const retried = (name: string) => prefixed('retried', name);
const reused = (name: string) => prefixed('reused', name);
const reusedRange = (name: string) => prefixed('reusedRange', name);

/**
 * One output of the review that counts, as bindings — the first review's
 * under `name`, the retry's and each reused record's beside it — that
 * `reviewValue(name)` reads in a template. `path` absent binds the whole output.
 */
export function reviewBindings(name: string, path?: string) {
  return {
    [name]: out(REVIEW_TASK_ID, path),
    [retried(name)]: out(RETRY_REVIEW_TASK_ID, path),
    [reused(name)]: out(REUSE_REVIEW_TASK_ID, path),
    [reusedRange(name)]: out(REUSE_RANGE_REVIEW_TASK_ID, path),
  };
}

/**
 * The retry's value where it ran, the first review's otherwise, and a reused
 * record's where this run started no review — a publication's record before
 * a review run's. A retry runs only where the first returned no verdict, so
 * its value — null included — is the one that counts. A review this run
 * started always outranks a record it read.
 */
export function reviewValue(name: string) {
  return {
    $firstOf: [bind(retried(name)), bind(name), bind(reused(name)), bind(reusedRange(name))],
  };
}

/** Holds where the review that counts has `path` — the first review's, the retry's or a reused record's. */
export function reviewHas(path: string) {
  return {
    anyOf: REVIEW_TASK_IDS.map((taskId) => `tasks.${taskId}.output.${path} != null`),
    onMissingRef: SKIP,
  };
}
