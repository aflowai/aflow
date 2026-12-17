import AjvModule from 'ajv';
import { describe, it, expect } from 'vitest';
import {
  computeReadyTasksWithWhen,
  failedChildRunOf,
  decideByRules,
  computeRejectedApprovalSkipSet,
  evaluateWhen,
  materializeAndValidateSkillConfig,
  projectTaskOutput,
  readOutputPath,
  renderParentInputsValidationFailure,
  resolvePromotedRunMetrics,
  runSkillTasks,
  selectFirstTaskForParentInputs,
  taskOutputFromCompletedRun,
  validateParentTaskInputs,
} from '@aflow/cybernetic-runtime';
import {
  AfterReviewOverrideSchema,
  AiDecideInputSchema,
  AiDecideOutputSchema,
  HOST_CHECKS_TIMEOUT_DEFAULT_MS,
  HOST_HARNESS_CONCURRENCY_DEFAULT,
  HOST_KEEP_AWAKE_DEFAULT,
  HOST_MERGE_POSTURE_DEFAULT,
  HOST_PUSH_APPROVAL_DEFAULT,
  HOST_SANDBOX_POSTURE_DEFAULT,
  HostApprovedPushSchema,
  HostBindingInspectOutputSchema,
  HostProcessExecInputSchema,
  HostCommitCheckInputSchema,
  HostCommitCheckOutputSchema,
  HostCommitScanInputSchema,
  HostCommitScanOutputSchema,
  type HostPushApproval,
  type WorkflowRunListInput,
  type WorkflowRunListInputCondition,
  type WorkflowRunListSucceededTask,
  type WorkflowTask,
  WorkflowRunDecideInputSchema,
  WorkflowRunDetailInputSchema,
  WorkflowRunListInputSchema,
  WorkflowRunListOutputSchema,
  runListInputConditions,
  WorkflowRunStartInputSchema,
  WorkflowRunWakeupEnvelopeSchema,
  HostCommitDescribeInputSchema,
  HostCommitDescribeOutputSchema,
  HostFilePatchInputSchema,
  HostFilePatchOutputSchema,
  HostPatchConflictRemedySchema,
  type HostPatchConflictRemedy,
  HostPushAreasSchema,
  HOST_BINARY_FILE_LINES,
  isEvalPlaneOperation,
  NEEDS_SETUP_FINDING_KIND,
  LoopPullRequestsSchema,
  ShepherdHandoffReadSchema,
  MAX_PARENT_INPUTS_SERIALIZED_BYTES,
  MAX_WORKFLOW_RUN_DEPTH,
  PAUSE_INSTRUCTION_MAX_CHARS,
  HANDED_ON_FINDINGS_MAX_COUNT,
  PullRequestFindingsSchema,
  PullRequestGapsSchema,
  pullRequestReviewRecord,
  ROUNDS_RULE_MAJOR_REASON,
  ROUNDS_RULE_MINORS_REASON,
  ROUNDS_RULE_NOTHING_REASON,
  roundsRuleRound,
  roundsRuleRow,
  roundsRuleSeverest,
  RUN_PULL_REQUEST_URL_OUTPUT,
  substituteTemplateBinds,
  toJsonSchemaSync,
} from '@aflow/schemas';
import { COMMISSION_CHANGE, COMMISSION_RESULT_SCHEMA } from './commissionChange.js';
import { PUBLISH_LOCAL_CHANGES } from './publishLocalChanges.js';
import {
  FIX_ROUND_WANTED,
  INCOMPLETE_FIX_GATE_REASON,
  INCOMPLETE_HOLD_REASON,
  INCOMPLETE_PUSH_REASON,
  PUSH_GATE_OTHERWISE,
  PUSH_GATE_RULES,
  REVIEW_REFUSED_GATE_REASON,
  REVIEW_REFUSED_GATE_REASON_FULL,
} from './publishLocalChangesGate.js';
import {
  DECIDE_INCOMPLETE_REVIEW_TASK_ID,
  INCOMPLETE_ENVIRONMENT_PUSH_REASON,
  INCOMPLETE_FIX_REASON,
  INCOMPLETE_NO_CHECKS_REASON,
  INCOMPLETE_UNFINISHED_PUSH_REASON,
  INCOMPLETE_UNPLACED_REASON,
  LOCATE_REVIEW_FAILURE_TASK_ID,
  REVIEW_CANCELLED,
  REVIEW_REFUSED,
  REVIEW_UNFINISHED,
  REVIEW_UNJUDGED,
} from './publishLocalChangesIncompleteReview.js';
import {
  DEEP_REASON,
  depthBudgetsSatisfying,
  depthsSatisfying,
  DOCS_TESTS_REASON,
  HANDED_CHECK_BINDINGS,
  HANDED_CHECK_FIELDS,
  NEW_COMMIT_REASON,
  NO_RECORD_REASON,
  PUBLICATION_SLUG,
  RANGE_REUSE_REASON,
  REUSE_REASON,
  REVIEW_DEPTH_AREAS,
  REVIEW_DEPTH_OTHERWISE,
  REVIEW_DEPTH_RULES,
  REVIEW_FINISHED,
  REVIEW_FINISHED_TASK_ID,
  REVIEW_REUSE_OTHERWISE,
  REVIEW_REUSE_RULES,
  REQUIRED_DEPTH_RULES,
  REVIEW_SKILL_TASK_ID,
  SMALL_CHANGE_REASON,
  STANDARD_REASON,
  UNMEASURED_REASON,
} from './publishLocalChangesReview.js';
import {
  COMMIT_CONFLICT,
  COMMIT_DROPPED,
  COMMIT_DROPPED_TASK_ID,
  COMMIT_EMPTY,
  CONFLICT_REMEDIES,
} from './publishLocalChangesCommitStops.js';
import {
  PUBLISH_AS_IT_STANDS,
  PUBLISH_PITFALLS,
  publishAsItStands,
} from './publishLocalChangesProse.js';
import { FIX_ROUND_BRIEF_FINDINGS } from './publishLocalChangesFixRound.js';
import { REPOSITORY_UNKNOWN_FAILURE } from './publishLocalChangesRepository.js';
import {
  AFTER_REVIEW_QUESTION,
  AFTER_REVIEW_QUESTION_NAME,
  AFTER_REVIEW_ROUTES,
  type AfterReviewRoute,
  REVIEW_FAILURE_QUESTION,
  REVIEW_FAILURE_QUESTION_NAME,
  type ReviewFailureRoute,
} from './publishLocalChangesDecisions.js';
import { SKILL_CATALOG } from './index.js';
import { LOCAL_PR_SHEPHERD } from './localPrShepherd.js';
import { HANDOFF_PIN_PATH } from './localPrShepherdHandoff.js';
import {
  AFTER_REVIEW_SETTLE_OTHERWISE,
  AFTER_REVIEW_SETTLE_RULES,
  DECIDE_AFTER_REVIEW_TASK_ID,
  GRADE_FINDINGS_OTHERWISE,
  GRADE_FINDINGS_RULES,
  GRADE_FINDINGS_TASK_ID,
  MODEL_FIX_REASON,
  MODEL_PUBLISH_REASON,
  MODEL_UNDECIDED_REASON,
  ROUNDS_RULE_DECIDE_RULES,
  RULE_AFTER_REVIEW_OTHERWISE,
  RULE_AFTER_REVIEW_TASK_ID,
} from './publishLocalChangesAfterReview.js';
import {
  BRIEF_MAX_TURNS,
  CHECKS_REUSED,
  CHECKS_RUN,
  DECIDE_CHECKS_TASK_ID,
  PUBLICATION_CHECK_SCHEMA,
  REVIEW_CHECKS_REUSED,
  REVIEW_FINDINGS_MAX,
  REVIEW_LOCAL_CHANGES,
  REVIEW_SEVERITIES,
  REVIEW_SUITE_CHECKS,
} from './reviewLocalChanges.js';
import { skillGuidance } from '../__tests__/skillGuidance.js';

const AjvCtor = (AjvModule as unknown as { default: typeof AjvModule }).default ?? AjvModule;

const wf = PUBLISH_LOCAL_CHANGES.bundle.workflow;
const taskById = new Map(wf.tasks.map((task) => [task.taskId, task]));

const BASE = 'a'.repeat(40);
const HEAD = 'c'.repeat(40);
/** Where `origin/<base>` is, behind `BASE` by the folder's own unpushed commits. */
const ORIGIN_BASE = 'e'.repeat(40);

/** The commit an applied patch reports, as `host.file.patch` returns it. */
const COMMIT = {
  branch: 'aflow/x',
  sha: HEAD,
  message: 'The change',
  baseSha: BASE,
  appended: false,
  range: `${BASE}..${HEAD}`,
  pushRange: `${ORIGIN_BASE}..${HEAD}`,
  pushBaseSha: ORIGIN_BASE,
  pushRefspec: `${HEAD}:refs/heads/aflow/x`,
};

/** A commit an earlier publication made on `aflow/x` and never pushed. */
const STRANDED = 'd'.repeat(40);

/** The run of the review a publication starts. */
/** The repository and base as every task after the folder read binds them. */
const SETTLED_OWNER = {
  kind: 'task_output',
  taskId: 'resolve-repository',
  path: 'repository.owner',
};
const SETTLED_REPO = { kind: 'task_output', taskId: 'resolve-repository', path: 'repository.repo' };
const SETTLED_BASE = { kind: 'task_output', taskId: 'resolve-repository', path: 'repository.base' };

const REVIEW_RUN_ID = '0a0b0c0d-1111-4222-8333-444455556666';
/** The run of the review's one retry, where the first ended without a result. */
const RETRY_RUN_ID = '0a0b0c0d-1111-4222-8333-777788889999';

/** The branch's head as `host.file.patch` reports it when published as it stands. */
const AS_IT_STANDS = {
  branch: 'aflow/x',
  sha: STRANDED,
  message: 'The change\n\nWhat it does.',
  body: 'What it does.',
  baseSha: HEAD,
  appended: false,
  asItStands: true,
  range: `${HEAD}..${STRANDED}`,
  pushRange: `${ORIGIN_BASE}..${STRANDED}`,
  pushBaseSha: ORIGIN_BASE,
  pushRefspec: `${STRANDED}:refs/heads/aflow/x`,
};

function taskOrThrow(taskId: string) {
  const task = taskById.get(taskId);
  if (!task) throw new Error(`task "${taskId}" must exist`);
  return task;
}

function runInputOrThrow(id: string) {
  const input = (wf.runInputs ?? []).find((i) => i.id === id);
  if (!input) throw new Error(`run input "${id}" must exist`);
  return input;
}

/** Every command argv any task hands to a shell, after substitution. */
function materializedCommands(): string[][] {
  const commands: string[][] = [];
  for (const task of wf.tasks) {
    const template = task.inputTemplate;
    if (template === undefined || !('command' in template)) continue;
    const declared = new Set(Object.keys(task.inputBindings ?? {}));
    const resolved: Record<string, unknown> = {
      bindingId: 'folder-1',
      refspec: COMMIT.pushRefspec,
      base: 'main',
    };
    const substituted = substituteTemplateBinds(template, resolved, declared);
    commands.push(substituted['command'] as string[]);
  }
  return commands;
}

describe('Publish Local Changes — the patch becomes a branch, then a pull request', () => {
  it('has a valid contract', () => {
    const bundle = PUBLISH_LOCAL_CHANGES.bundle;
    const { validity } = materializeAndValidateSkillConfig({
      tasks: wf.tasks,
      stateVariables: wf.stateVariables,
      output: wf.output,
      runInputs: wf.runInputs,
      mode: wf.mode,
      bundle: {
        uiOutput: bundle.manifest.uiOutput,
        taskCriteria: bundle.evalSuite?.taskCriteria,
        evalSuite: bundle.evalSuite,
      },
      campaign: {
        contract: bundle.manifest.campaign,
        goal: bundle.manifest.goal,
        outcomes: wf.outcomes,
        goalCriteria: bundle.evalSuite?.goalCriteria,
      },
    });
    expect(validity.diagnostics.map((d) => `${d.code}: ${d.detail}`)).toEqual([]);
    expect(validity.status).toBe('valid');
  });

  it("is fifty tasks — where the commit message comes from, the commission found, a named one checked against it and the stop on one that differs, its summary read, the folder read, the repository settled and the stop where none is, commit, the stops on a patch that does not apply, on one that touches no file and on a named change published as it stands, check, the stop on a failed check, scan, what decides the approval, the approving review on record for a head as it stands found and read, as a publication recorded it and as a review run of its range at a depth that satisfies it, and decided on, the review's depth, the review and its one retry, its findings graded, looked up in the rounds rule, asked of the decision model only where no row covers them and recorded, whether the review finished and, where it could not, where it was stopped and the publication's own decision on it, the check of an override and the stop on its refusal, the pull request composed, the push gate, the fix round handed its branch, approve, push, the pull request found, rewritten or opened, and the review read back", () => {
    expect(wf.tasks.map((t) => t.taskId)).toEqual([
      'message-from',
      'find-commission',
      'check-commission',
      'commission-refused',
      'read-commission',
      'read-folder',
      'resolve-repository',
      'repository-unknown',
      'commit',
      'commit-conflict',
      'commit-empty',
      'commit-dropped',
      'check-commit',
      'checks-failed',
      'recheck-commit',
      'scan-commit',
      'read-repository',
      'read-push-approval',
      'decide-required-depth',
      'find-reviewed-head',
      'reuse-review',
      'find-reviewed-range',
      'reuse-range-review',
      'decide-review-reuse',
      'decide-review-depth',
      'review-commit',
      'retry-review',
      'grade-findings',
      'rule-after-review',
      'decide-after-review',
      'settle-after-review',
      'decide-review-finished',
      'locate-review-failure',
      'decide-incomplete-review',
      'claim-override',
      'read-override-pr',
      'read-override-pin',
      'read-override-handoff',
      'verify-override',
      'override-refused',
      'describe-pr',
      'decide-push',
      'hand-fix-round',
      'hand-fix-round-merging',
      'approve-push',
      'push',
      'find-pr',
      'update-pr',
      'open-pr',
      'read-review',
    ]);
    expect(wf.tasks.filter((t) => t.type !== 'operation').map((t) => t.taskId)).toEqual([
      'approve-push',
    ]);
    expect(Object.fromEntries(wf.tasks.map((t) => [t.taskId, t.dependsOn ?? []]))).toEqual({
      'message-from': [],
      'find-commission': ['message-from'],
      'check-commission': ['message-from', 'find-commission'],
      'commission-refused': ['check-commission'],
      'read-commission': [
        'message-from',
        'find-commission',
        'check-commission',
        'commission-refused',
      ],
      'read-folder': ['message-from'],
      'resolve-repository': ['read-folder'],
      'repository-unknown': ['resolve-repository'],
      commit: [
        'message-from',
        'find-commission',
        'read-commission',
        'resolve-repository',
        'repository-unknown',
      ],
      'commit-conflict': ['commit'],
      'commit-empty': ['commit'],
      'commit-dropped': ['message-from', 'commit'],
      'check-commit': ['commit', 'commit-dropped'],
      'checks-failed': ['check-commit'],
      'recheck-commit': ['commit', 'check-commit'],
      'scan-commit': ['commit', 'check-commit', 'recheck-commit'],
      'read-repository': ['commit', 'check-commit', 'recheck-commit'],
      'read-push-approval': ['commit', 'scan-commit'],
      'decide-required-depth': ['commit', 'read-push-approval', 'scan-commit'],
      'find-reviewed-head': [
        'commit',
        'read-push-approval',
        'scan-commit',
        'decide-required-depth',
      ],
      'reuse-review': ['find-reviewed-head'],
      'find-reviewed-range': [
        'commit',
        'read-push-approval',
        'scan-commit',
        'decide-required-depth',
      ],
      'reuse-range-review': ['find-reviewed-range', 'reuse-review'],
      'decide-review-reuse': [
        'commit',
        'read-push-approval',
        'scan-commit',
        'reuse-review',
        'reuse-range-review',
      ],
      'decide-review-depth': ['commit', 'read-push-approval', 'scan-commit', 'decide-review-reuse'],
      'review-commit': [
        'read-push-approval',
        'scan-commit',
        'decide-review-reuse',
        'decide-review-depth',
      ],
      'retry-review': ['review-commit', 'decide-review-depth'],
      'grade-findings': ['review-commit', 'retry-review', 'reuse-review', 'reuse-range-review'],
      'rule-after-review': [
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'grade-findings',
        'decide-review-finished',
      ],
      'decide-after-review': [
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'rule-after-review',
      ],
      'settle-after-review': [
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'grade-findings',
        'rule-after-review',
        'decide-after-review',
      ],
      'decide-review-finished': [
        'read-push-approval',
        'scan-commit',
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'grade-findings',
      ],
      'locate-review-failure': [
        'decide-review-finished',
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'check-commit',
        'recheck-commit',
      ],
      'decide-incomplete-review': [
        'decide-review-finished',
        'locate-review-failure',
        'check-commit',
        'recheck-commit',
      ],
      'claim-override': [
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'settle-after-review',
      ],
      'read-override-pr': ['claim-override', 'read-push-approval'],
      'read-override-pin': ['read-override-pr'],
      'read-override-handoff': ['read-override-pr', 'read-override-pin'],
      'verify-override': [
        'claim-override',
        'read-override-pr',
        'read-override-pin',
        'read-override-handoff',
      ],
      'override-refused': ['verify-override'],
      'describe-pr': [
        'commit',
        'check-commit',
        'recheck-commit',
        'scan-commit',
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'settle-after-review',
        'decide-incomplete-review',
        'verify-override',
      ],
      'decide-push': [
        'read-repository',
        'scan-commit',
        'read-push-approval',
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'decide-review-finished',
        'decide-incomplete-review',
        'verify-override',
        'describe-pr',
      ],
      'hand-fix-round': [
        'commit',
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'describe-pr',
        'decide-push',
      ],
      'hand-fix-round-merging': [
        'commit',
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'describe-pr',
        'decide-push',
      ],
      'approve-push': ['read-repository', 'scan-commit', 'decide-push'],
      push: [
        'approve-push',
        'decide-push',
        'scan-commit',
        'check-commit',
        'recheck-commit',
        'describe-pr',
      ],
      'find-pr': ['push', 'decide-push'],
      'update-pr': ['find-pr', 'describe-pr'],
      'open-pr': ['find-pr', 'describe-pr'],
      'read-review': [
        'review-commit',
        'retry-review',
        'reuse-review',
        'reuse-range-review',
        'push',
      ],
    });
    // Only the repository read asks for the default branch, which may ask
    // `origin` over the network; the posture read stays a local one.
    expect(
      wf.tasks
        .filter((t) => t.operation === 'host.binding.inspect')
        .map((t) => [t.taskId, (t.inputTemplate as { defaultBranch?: unknown }).defaultBranch]),
    ).toEqual([
      ['read-folder', true],
      ['read-push-approval', undefined],
    ]);
    expect(Object.fromEntries(wf.tasks.map((t) => [t.taskId, t.operation]))).toEqual({
      'message-from': 'workflow.run.decide',
      'find-commission': 'workflow.run.list',
      'check-commission': 'workflow.run.decide',
      'commission-refused': 'workflow.run.fail',
      'read-commission': 'workflow.run.detail',
      'read-folder': 'host.binding.inspect',
      'resolve-repository': 'workflow.run.decide',
      'repository-unknown': 'workflow.run.fail',
      commit: 'host.file.patch',
      'commit-conflict': 'workflow.run.fail',
      'commit-empty': 'workflow.run.fail',
      'commit-dropped': 'workflow.run.fail',
      'check-commit': 'host.commit.check',
      'checks-failed': 'workflow.run.fail',
      'recheck-commit': 'host.commit.check',
      'scan-commit': 'host.commit.scan',
      'read-repository': 'api.http.call',
      'read-push-approval': 'host.binding.inspect',
      'find-reviewed-head': 'workflow.run.list',
      'reuse-review': 'workflow.run.detail',
      'decide-required-depth': 'workflow.run.decide',
      'find-reviewed-range': 'workflow.run.list',
      'reuse-range-review': 'workflow.run.detail',
      'decide-review-reuse': 'workflow.run.decide',
      'decide-review-depth': 'workflow.run.decide',
      'review-commit': 'workflow.run.start',
      'retry-review': 'workflow.run.start',
      'grade-findings': 'workflow.run.decide',
      'rule-after-review': 'workflow.run.decide',
      'decide-after-review': 'ai.decision.decide',
      'settle-after-review': 'workflow.run.decide',
      'decide-review-finished': 'workflow.run.decide',
      'locate-review-failure': 'ai.decision.decide',
      'decide-incomplete-review': 'workflow.run.decide',
      'claim-override': 'workflow.run.decide',
      'read-override-pr': 'api.http.call',
      'read-override-pin': 'memory.store.get',
      'read-override-handoff': 'api.http.call',
      'verify-override': 'workflow.run.decide',
      'override-refused': 'workflow.run.fail',
      'describe-pr': 'host.commit.describe',
      'decide-push': 'workflow.run.decide',
      'hand-fix-round': 'workflow.run.decide',
      'hand-fix-round-merging': 'workflow.run.decide',
      'approve-push': undefined,
      push: 'host.process.exec',
      'find-pr': 'api.http.call',
      'update-pr': 'api.http.call',
      'open-pr': 'api.http.call',
      'read-review': 'workflow.run.detail',
    });
  });

  it('reads the repository on the same GitHub binding the pull request uses, before the approval', () => {
    const read = taskOrThrow('read-repository');
    const openPr = taskOrThrow('open-pr');
    expect(read.inputTemplate).toEqual({
      apiId: 'github',
      endpointId: 'getRepository',
      params: { owner: { $bind: 'owner' }, repo: { $bind: 'repo' } },
      response: { format: 'json' },
    });
    const openPrParams = (openPr.inputTemplate as { params: Record<string, unknown> }).params;
    expect(openPrParams['owner']).toEqual({ $bind: 'owner' });
    expect(openPrParams['repo']).toEqual({ $bind: 'repo' });
    expect(read.inputBindings).toEqual({
      owner: SETTLED_OWNER,
      repo: SETTLED_REPO,
    });
    const kinds = Object.values(read.inputBindings ?? {}).map((b) => b.kind);
    expect(kinds).not.toContain('connection_binding');
    // Only once the checks cleared the commit: a failed check reads nothing more.
    expect(read.when).toEqual({
      anyOf: [
        'tasks.check-commit.output.passed == true',
        'tasks.recheck-commit.output.passed == true',
      ],
      onMissingRef: 'skip',
    });
  });

  it('fails the run at the read when the repository cannot be seen, saying what to check', () => {
    const read = taskOrThrow('read-repository');
    // A 404 comes back as a call that answered: the projection is what fails,
    // and with one attempt and no output contract there is nothing to resume.
    expect(read.outputProjection).toEqual({
      repository: { path: 'data.full_name', onMissing: 'error' },
    });
    expect(read.outputContract).toBeUndefined();
    expect(read.maxAttempts).toBe(1);
    // The failure path reads the task's failure instruction, never its goal.
    const failure = read.failureInstruction ?? '';
    expect(failure).toContain(
      'The GitHub credential bound to this space cannot see `owner`/`repo`',
    );
    expect(failure).toContain(
      'GitHub answers 404 for a private repository the token has no access to',
    );
    expect(failure).toContain("that credential's repository access is the thing to check");
    expect(failure).toContain('Nothing has been pushed');
    expect(read.goal).not.toContain('credential');
    for (const prose of [
      skillGuidance(PUBLISH_LOCAL_CHANGES),
      taskOrThrow('approve-push').pauseInstruction ?? '',
      wf.output?.guidance ?? '',
    ]) {
      expect(prose).not.toContain('404');
    }
  });

  it('commits the patch onto its branch, carrying the base it was made against', () => {
    const commit = taskOrThrow('commit');
    expect(commit.inputTemplate).toEqual({
      bindingId: { $bind: 'bindingId' },
      patchRef: { $bind: 'patchRef' },
      patch: { $bind: 'patch' },
      mode: 'clean',
      commit: {
        branch: { $bind: 'branch' },
        message: {
          $firstOf: [
            { $bind: 'commitMessage' },
            { $concat: [{ $bind: 'summaryTitle' }, '\n\n', { $bind: 'summaryParagraph' }] },
          ],
        },
        baseSha: { $bind: 'baseSha' },
        mergeFrom: { $bind: 'mergeFrom' },
        pushBase: { $bind: 'base' },
        pushAreas: REVIEW_DEPTH_AREAS,
      },
    });
    expect(commit.inputBindings?.['base']).toEqual(SETTLED_BASE);
    // A commit is not replayable — after the first attempt the branch exists
    // or has moved, and the operation refuses what no longer matches.
    expect(commit.retryability).toBe('unsafe');
  });

  it('binds the base only when the caller passed one, and names how a branch is reused', () => {
    const commit = taskOrThrow('commit');
    const template = commit.inputTemplate;
    if (template === undefined) throw new Error('the commit task must carry a template');
    const declared = new Set(Object.keys(commit.inputBindings ?? {}));
    const inputs = {
      bindingId: 'folder-1',
      patch: 'diff',
      branch: 'feat/x',
      commitMessage: 'm',
      base: 'main',
    };
    const fresh = substituteTemplateBinds(template, inputs, declared);
    expect(fresh['commit']).toEqual({
      branch: 'feat/x',
      message: 'm',
      pushBase: 'main',
      pushAreas: REVIEW_DEPTH_AREAS,
    });
    const appended = substituteTemplateBinds(
      template,
      { ...inputs, baseSha: 'a'.repeat(40) },
      declared,
    );
    expect(appended['commit']).toEqual({
      branch: 'feat/x',
      message: 'm',
      baseSha: 'a'.repeat(40),
      pushBase: 'main',
      pushAreas: REVIEW_DEPTH_AREAS,
    });
    expect(HostFilePatchInputSchema.safeParse({ ...appended, mode: 'clean' }).success).toBe(true);

    const baseSha = (wf.runInputs ?? []).find((i) => i.id === 'baseSha');
    expect(baseSha?.required).toBe(false);
    // Refused at the start as it would be at the commit: a branch name is not a sha.
    const shaPattern = new RegExp((baseSha?.schema as { pattern: string }).pattern);
    expect(shaPattern.test('a'.repeat(40))).toBe(true);
    expect(shaPattern.test('feat/x')).toBe(false);
    expect(
      HostFilePatchInputSchema.safeParse({
        ...appended,
        mode: 'clean',
        commit: { ...(appended['commit'] as object), baseSha: 'feat/x' },
      }).success,
    ).toBe(false);
    expect(taskOrThrow('message-from').inputContract?.bindings['baseSha']?.schema).toEqual(
      baseSha?.schema,
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'a branch is reused only that way, and a fresh change takes a fresh branch',
    );
  });

  it("briefs a fix round from the branch's head, by its name, never from the earlier baseSha", () => {
    const description = skillGuidance(PUBLISH_LOCAL_CHANGES);
    expect(description).toContain(
      "`commissionInputs` — `base` the branch's name, and `mergeFrom: origin/<base>` where the base moved",
    );
    expect(description).toContain(
      "never `base: origin/main` or the earlier commission's `baseSha`: the branch was never pushed, so a checkout of `origin/main` cannot reach it and the fix comes back with no files changed",
    );
    expect(description).toContain('then publish again with its `patchRef`, `baseSha`');
    expect(description).toContain("the commission's `baseSha` — the branch's head — as `baseSha`");
    expect(wf.output?.guidance).toContain(
      'start Commission Change with fixRound.commissionInputs as they stand — never base origin/main',
    );
    const afterReview = wf.stateVariables.find((v) => v.variableId === 'afterReview');
    expect(afterReview?.description).toContain('takes `fixRound`');
    const fixRound = wf.stateVariables.find((v) => v.variableId === 'fixRound');
    expect(fixRound?.description).toContain('Never base it on `origin/main`');
    expect(
      PUSH_GATE_RULES.find(
        (rule) =>
          'expression' in rule.when &&
          rule.when.expression === "state.afterReview == 'fix_before_merge'",
      )?.reason,
    ).toContain("`base` the branch's name, never `origin/main`");
    // The commit still refuses a patch made against anything but the branch's head.
    const baseSha = (wf.runInputs ?? []).find((i) => i.id === 'baseSha');
    expect(baseSha?.description).toContain("it must be that branch's head");
  });

  it('carries the commit a commission merged in, only when the caller passed one', () => {
    const commit = taskOrThrow('commit');
    const template = commit.inputTemplate;
    if (template === undefined) throw new Error('the commit task must carry a template');
    const declared = new Set(Object.keys(commit.inputBindings ?? {}));
    expect(commit.inputBindings?.['mergeFrom']).toEqual({ kind: 'run_input', path: 'mergeFrom' });
    const inputs = {
      bindingId: 'folder-1',
      patch: 'diff',
      branch: 'feat/x',
      commitMessage: 'm',
      base: 'main',
      baseSha: 'a'.repeat(40),
    };
    expect(substituteTemplateBinds(template, inputs, declared)['commit']).not.toHaveProperty(
      'mergeFrom',
    );
    const merged = substituteTemplateBinds(
      template,
      { ...inputs, mergeFrom: 'b'.repeat(40) },
      declared,
    );
    expect(merged['commit']).toEqual({
      branch: 'feat/x',
      message: 'm',
      baseSha: 'a'.repeat(40),
      mergeFrom: 'b'.repeat(40),
      pushBase: 'main',
      pushAreas: REVIEW_DEPTH_AREAS,
    });
    expect(HostFilePatchInputSchema.safeParse({ ...merged, mode: 'clean' }).success).toBe(true);

    const mergeFrom = (wf.runInputs ?? []).find((i) => i.id === 'mergeFrom');
    expect(mergeFrom?.required).toBe(false);
    const shaPattern = new RegExp((mergeFrom?.schema as { pattern: string }).pattern);
    expect(shaPattern.test('b'.repeat(40))).toBe(true);
    expect(shaPattern.test('origin/main')).toBe(false);
    expect(taskOrThrow('message-from').inputContract?.bindings['mergeFrom']?.schema).toEqual(
      mergeFrom?.schema,
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'is commissioned with `mergeFrom: origin/<base>` as well',
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'published with the sha the commission reported in `merge.from` as `mergeFrom`: the branch then carries one merge commit holding the fix',
    );
  });

  it("takes a commission's change by reference, and the commit takes exactly one of the pair", () => {
    const commit = taskOrThrow('commit');
    const template = commit.inputTemplate;
    if (template === undefined) throw new Error('the commit task must carry a template');
    const declared = new Set(Object.keys(commit.inputBindings ?? {}));
    const ref = 'gs://file-store/tenants/t_1/runs/r_1/steps/s_1/attempt/1/patch.json';
    const inputs = { bindingId: 'folder-1', branch: 'feat/x', commitMessage: 'm' };

    const byRef = substituteTemplateBinds(template, { ...inputs, patchRef: ref }, declared);
    expect(byRef['patchRef']).toBe(ref);
    expect(byRef).not.toHaveProperty('patch');
    expect(HostFilePatchInputSchema.safeParse(byRef).success).toBe(true);

    const byText = substituteTemplateBinds(template, { ...inputs, patch: 'diff' }, declared);
    expect(byText).not.toHaveProperty('patchRef');
    expect(HostFilePatchInputSchema.safeParse(byText).success).toBe(true);

    // Neither and both reach the commit and are refused there, with a message
    // that says which to pass.
    const neither = HostFilePatchInputSchema.safeParse(
      substituteTemplateBinds(template, inputs, declared),
    );
    expect(neither.success).toBe(false);
    expect(neither.error?.issues[0]?.message).toContain('`patchRef` for the change a commission');
    const both = HostFilePatchInputSchema.safeParse(
      substituteTemplateBinds(template, { ...inputs, patch: 'diff', patchRef: ref }, declared),
    );
    expect(both.success).toBe(false);
    expect(both.error?.issues[0]?.message).toContain('not both');
    expect(both.error?.issues[0]?.message).toContain(
      "A publication that passes the run's `patchRef` value as `patchRef` drops `patch`",
    );
    // The run's `patchRef` bound into both inputs: the refusal keeps `patchRef`.
    const bothRefs = HostFilePatchInputSchema.safeParse(
      substituteTemplateBinds(template, { ...inputs, patch: ref, patchRef: ref }, declared),
    );
    expect(bothRefs.success).toBe(false);
    expect(bothRefs.error?.issues[0]?.message).toContain(
      'Both hold a stored reference, so keep `patchRef`',
    );
    // A merge alone is a change: published with `mergeFrom` and neither.
    const mergeOnly = substituteTemplateBinds(
      template,
      { ...inputs, baseSha: 'a'.repeat(40), mergeFrom: 'b'.repeat(40) },
      declared,
    );
    expect(mergeOnly).not.toHaveProperty('patchRef');
    expect(mergeOnly).not.toHaveProperty('patch');
    expect(HostFilePatchInputSchema.safeParse(mergeOnly).success).toBe(true);
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'it is published with `mergeFrom` and neither `patchRef` nor `patch`',
    );

    const runInput = (id: string) => (wf.runInputs ?? []).find((i) => i.id === id);
    expect(runInput('patchRef')?.required).toBe(false);
    expect(runInput('patch')?.required).toBe(false);
    for (const id of ['patchRef', 'patch']) {
      expect(taskOrThrow('message-from').inputContract?.bindings[id]?.schema, id).toEqual(
        runInput(id)?.schema,
      );
    }
    // A stored ref only: an inline one is the diff's bytes in the run input again.
    const refPattern = new RegExp((runInput('patchRef')?.schema as { pattern: string }).pattern);
    expect(refPattern.test(ref)).toBe(true);
    expect(refPattern.test('inline:ZGlmZg==')).toBe(false);
    // The operation holds the same line, so the skill and a direct call agree.
    const inline = HostFilePatchInputSchema.safeParse({ ...byRef, patchRef: 'inline:ZGlmZg==' });
    expect(inline.success).toBe(false);
    expect(inline.error?.issues[0]?.message).toContain('A stored reference only');
    // A literal reference is this publication's path. A `$ref` resolves to the
    // diff text, so the refusal and both fields send a flow's `$ref` to
    // `patch`. patchApply.test.ts runs that path end to end.
    const refusal = inline.error?.issues[0]?.message ?? '';
    expect(refusal).toContain('A `$ref` given as `patchRef` resolves to the diff text');
    expect(refusal).toContain(
      "A flow holding the run's result in a state variable gives `patch` a `$ref` to that result's `patchRef`",
    );
    const fields = HostFilePatchInputSchema.innerType().shape;
    const refField = fields.patchRef.description ?? '';
    expect(refField).toContain('never an `inline:` one');
    expect(refField).toContain("A publication passes the run's `patchRef` value here as it is");
    expect(refField).toContain('Never give this a `$ref`');
    const patchField = fields.patch.description ?? '';
    expect(patchField).toContain("give a `$ref` to that result's `patchRef`");
    expect(patchField).toContain('Never copy the `patch` text a commission returns');
    for (const text of [refusal, refField, patchField]) {
      expect(text).not.toMatch(/state\.[A-Za-z_]+\//);
    }
    expect(runInput('patchRef')?.description).toContain('the `patchRef` its result reports');
    expect(runInput('patch')?.description).toContain('must stay small');
    // Text can be no longer than the run's inputs carry together, and the
    // schema says so where a refused value is reported.
    const patchSchema = runInput('patch')?.schema as { maxLength: number; description: string };
    expect(patchSchema.maxLength).toBe(MAX_PARENT_INPUTS_SERIALIZED_BYTES);
    expect(patchSchema.description).toContain("32 KB a run's inputs carry together");
    expect(patchSchema.description).toContain('`patchRef`');
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      "Never pass a commission's `patch` text.",
    );
  });

  it('takes the owner and the repository as names, never a URL or `owner/repo`', () => {
    const entry = taskOrThrow('message-from').inputContract?.bindings ?? {};
    for (const id of ['owner', 'repo']) {
      const declared = (wf.runInputs ?? []).find((i) => i.id === id);
      const schema = declared?.schema as { pattern?: string; description?: string } | undefined;
      expect(schema?.pattern, id).toBeDefined();
      // The entry task's contract is what a start is checked against.
      expect(entry[id]?.schema, id).toEqual(declared?.schema);
      expect(schema?.description, id).toContain('not a URL or `owner/repo`');
      expect(declared?.description, id).toContain('not a URL or `owner/repo`');

      const accepts = new RegExp(schema?.pattern ?? '');
      for (const name of ['aflowai', 'aflow', 'my-repo-2']) {
        expect(accepts.test(name), `${id} ${name}`).toBe(true);
      }
      for (const name of [
        'https://github.com/aflowai/aflow',
        'github.com/aflowai/aflow',
        'aflowai/aflow',
        'git@github.com:aflowai/aflow.git',
        'two words',
      ]) {
        expect(accepts.test(name), `${id} ${name}`).toBe(false);
      }
    }
  });

  it("holds the owner and the repository to GitHub's own naming rules", () => {
    const schemaOf = (id: string) =>
      (wf.runInputs ?? []).find((i) => i.id === id)?.schema as {
        pattern: string;
        maxLength: number;
        description: string;
      };
    const owner = schemaOf('owner');
    const repo = schemaOf('repo');
    const ownerOk = (name: string) =>
      new RegExp(owner.pattern).test(name) && name.length <= owner.maxLength;
    const repoOk = (name: string) =>
      new RegExp(repo.pattern).test(name) && name.length <= repo.maxLength;

    for (const name of ['a', 'aflowai', 'aflow-ai', 'a1-b2-c3', 'x'.repeat(39)]) {
      expect(ownerOk(name), `owner ${name}`).toBe(true);
    }
    for (const name of ['-aflow', 'aflow-', 'af--low', 'af.low', 'af_low', '.', 'x'.repeat(40)]) {
      expect(ownerOk(name), `owner ${name}`).toBe(false);
    }
    expect(owner.maxLength).toBe(39);
    expect(owner.description).toContain('single hyphens between them, 1 to 39 characters');

    for (const name of ['a', '.github', 'my.repo', '..x', '-repo', 'my_repo', 'x'.repeat(100)]) {
      expect(repoOk(name), `repo ${name}`).toBe(true);
    }
    for (const name of ['.', '..', 'x'.repeat(101), 'a b']) {
      expect(repoOk(name), `repo ${name}`).toBe(false);
    }
    expect(repo.maxLength).toBe(100);
    expect(repo.description).toContain('1 to 100 characters, and neither `.` nor `..`');
  });

  it('pushes the commit by its sha onto its branch, never the branch by name', () => {
    const push = taskOrThrow('push');
    expect(push.inputBindings).toEqual({
      bindingId: { kind: 'run_input', path: 'bindingId' },
      refspec: { kind: 'task_output', taskId: 'commit', path: 'commit.pushRefspec' },
      base: SETTLED_BASE,
      receipt: { kind: 'task_output', taskId: 'scan-commit', path: 'receipt' },
      checkReceipt: { kind: 'task_output', taskId: 'check-commit', path: 'receipt' },
      recheckReceipt: { kind: 'task_output', taskId: 'recheck-commit', path: 'receipt' },
    });
    const [pushCommand, ...rest] = materializedCommands();
    expect(rest).toEqual([]);
    // No `--set-upstream`: it tracks a local branch named as the source, and
    // the source here is a sha.
    // Tags and submodule commits are left behind whatever the operator's
    // `push.followTags` and `push.recurseSubmodules` say: neither was scanned.
    expect(pushCommand).toEqual([
      'git',
      'push',
      '--no-follow-tags',
      '--no-recurse-submodules',
      'origin',
      `${HEAD}:refs/heads/aflow/x`,
    ]);
    // The source side is the sha the commit task reported, so a branch that
    // moved after the commit sends nothing it gained since.
    expect(pushCommand?.at(-1)?.split(':')[0]).toBe(HEAD);
  });

  it('carries no force anywhere in any command it runs', () => {
    for (const command of materializedCommands()) {
      for (const argument of command) {
        expect(argument).not.toMatch(/^(-f|--force|--force-with-lease|--mirror|--delete)$/);
        expect(argument).not.toContain('+');
      }
    }
  });

  it('puts the approval between the commit and anything leaving the machine', () => {
    const approve = taskOrThrow('approve-push');
    expect(approve.type).toBe('human');
    expect(approve.intent).toBe('approve');
    expect(approve.approves).toEqual(['commit']);
    expect(taskOrThrow('push').maxAttempts).toBe(1);
    expect(approve.pauseInstruction).toContain('nothing has left the machine');
    expect(approve.actionPreview?.op).toBe('host.process.exec');
  });

  it('shows the commit being approved, read from the commit task', () => {
    expect(taskOrThrow('approve-push').actionPreview?.inputBindings).toEqual({
      bindingId: { kind: 'run_input', path: 'bindingId' },
      branch: { kind: 'run_input', path: 'branch' },
      unscanned: { kind: 'task_output', taskId: 'scan-commit', path: 'unscanned' },
      allowed: { kind: 'task_output', taskId: 'scan-commit', path: 'allowed' },
      scanSummary: { kind: 'task_output', taskId: 'scan-commit', path: 'summary' },
      commitSha: { kind: 'task_output', taskId: 'commit', path: 'commit.sha' },
      receipt: { kind: 'task_output', taskId: 'scan-commit', path: 'receipt' },
      refspec: { kind: 'task_output', taskId: 'commit', path: 'commit.pushRefspec' },
      pushRange: { kind: 'task_output', taskId: 'commit', path: 'commit.pushRange' },
      commitBranch: { kind: 'task_output', taskId: 'commit', path: 'commit.branch' },
      commitMessage: { kind: 'task_output', taskId: 'commit', path: 'commit.message' },
      filesChanged: { kind: 'task_output', taskId: 'commit', path: 'filesChanged' },
    });
    // Every path is one the patch operation returns for an applied commit, so
    // the preview resolves — an unresolved one refuses the approval itself.
    // Nothing binds the review, which a folder that always asks never runs,
    // nor the posture, which is not read over a range the scan did not clear.
    const applied = HostFilePatchOutputSchema.parse({
      state: 'applied',
      filesChanged: 2,
      files: ['a.ts', 'b.ts'],
      conflicts: [],
      commit: COMMIT,
    });
    expect(applied.commit?.message).toBe('The change');
    expect(applied.commit?.pushRefspec).toBe(`${HEAD}:refs/heads/aflow/x`);
    expect(applied.commit?.pushRange).toBe(`${ORIGIN_BASE}..${HEAD}`);
    expect(applied.filesChanged).toBe(2);
  });

  it('lets any number of publications wait at their approvals at once', () => {
    expect(PUBLISH_LOCAL_CHANGES.bundle.manifest.concurrency?.maxConcurrentRuns).toBe('unlimited');
  });

  it('opens the pull request on the space’s own GitHub connection, only where the pushed branch has none', () => {
    const findPr = taskOrThrow('find-pr');
    const openPr = taskOrThrow('open-pr');
    expect(findPr.when).toEqual({
      allOf: [
        'tasks.push.output.exitCode == 0',
        "tasks.decide-push.output.decision != 'keep_local'",
      ],
      onMissingRef: 'skip',
    });
    expect(openPr.when).toEqual({
      allOf: [
        'tasks.find-pr.output.prNumber == null',
        "tasks.decide-push.output.decision != 'keep_local'",
      ],
      onMissingRef: 'skip',
    });
    expect(openPr.inputTemplate).toEqual({
      apiId: 'github',
      endpointId: 'createPullRequest',
      params: {
        owner: { $bind: 'owner' },
        repo: { $bind: 'repo' },
        body: {
          title: { $bind: 'title' },
          head: { $bind: 'branch' },
          base: { $bind: 'base' },
          body: { $bind: 'body' },
          draft: false,
        },
      },
      response: { format: 'json' },
    });
    // No `connection_binding`: that binding resolves the connection a coding
    // run pinned from its repo designation, and this skill designates no repo
    // — it would throw at dispatch on every run. The space's GitHub binding
    // resolves the call instead, which is what the capability hint asks the
    // operator to create.
    for (const task of [findPr, openPr, taskOrThrow('update-pr')]) {
      const kinds = Object.values(task.inputBindings ?? {}).map((b) => b.kind);
      expect(kinds, task.taskId).not.toContain('connection_binding');
    }
    for (const task of [findPr, openPr]) {
      expect(task.promoteOutputs?.map((p) => ('toState' in p ? p.toState : ''))).toEqual([
        'prUrl',
        'prNumber',
      ]);
    }
    expect(PUBLISH_LOCAL_CHANGES.capabilityHints?.[0]?.requiredEndpoints).toEqual([
      'getRepository',
      'listPullRequests',
      // The shepherd's pinned record, read only to verify an override by its rule.
      'getIssueComment',
      'createPullRequest',
      'updatePullRequest',
    ]);
    expect(wf.output?.primary).toBe('prUrl');
  });

  it('promotes its pull request under the output a run serving a plan node is linked by', () => {
    // The harness links the pull request to the node from this output when the
    // run ends (Plan 322 D5); a rename here would end those links silently.
    expect(wf.stateVariables.map((v) => v.variableId)).toContain(RUN_PULL_REQUEST_URL_OUTPUT);
    const promoters = wf.tasks.filter((task) =>
      task.promoteOutputs?.some((p) => 'toState' in p && p.toState === RUN_PULL_REQUEST_URL_OUTPUT),
    );
    expect(promoters.map((task) => task.taskId).sort()).toEqual(['find-pr', 'open-pr']);
    expect(
      wf.stateVariables.find((v) => v.variableId === RUN_PULL_REQUEST_URL_OUTPUT)?.sensitive,
    ).toBe(false);
  });

  it("asks GitHub for the branch's open pull request by `owner:branch` and the base", () => {
    const findPr = taskOrThrow('find-pr');
    const template = findPr.inputTemplate;
    if (template === undefined) throw new Error('find-pr must carry a template');
    const declared = new Set(Object.keys(findPr.inputBindings ?? {}));
    expect(findPr.inputBindings?.['base']).toEqual(SETTLED_BASE);
    expect(
      substituteTemplateBinds(
        template,
        { owner: 'aflowai', repo: 'aflow', branch: 'aflow/x', base: 'main' },
        declared,
      ),
    ).toEqual({
      apiId: 'github',
      endpointId: 'listPullRequests',
      params: {
        owner: 'aflowai',
        repo: 'aflow',
        head: 'aflowai:aflow/x',
        base: 'main',
        state: 'open',
      },
      response: { format: 'json' },
    });
    // A read: a second attempt asks again and changes nothing.
    expect(findPr.retryability).toBe('safe');
    expect(findPr.failureInstruction).toContain('The push went through');
  });

  it('opens and rewrites the pull request only with the text composed from the whole range', () => {
    const describe = taskOrThrow('describe-pr');
    expect(describe.inputBindings?.['range']).toEqual({
      kind: 'task_output',
      taskId: 'commit',
      path: 'commit.pushRange',
    });
    const composed = { kind: 'task_output', taskId: 'describe-pr' };
    expect(taskOrThrow('open-pr').inputBindings).toMatchObject({
      title: { ...composed, path: 'title' },
      body: { ...composed, path: 'body' },
    });
    expect(taskOrThrow('update-pr').inputBindings).toMatchObject({
      body: { ...composed, path: 'body' },
      prNumber: { kind: 'task_output', taskId: 'find-pr', path: 'prNumber' },
    });
    // What a brief passes reaches GitHub only through the composition, which
    // reads it for secrets with the rest — the title of an existing pull
    // request apart, rewritten only where a person passed `retitle`.
    const briefInputs = new Set(['summary', 'findings', 'gaps']);
    for (const taskId of ['find-pr', 'update-pr', 'open-pr']) {
      const fromBrief = Object.values(taskOrThrow(taskId).inputBindings ?? {}).filter(
        (b) => b.kind === 'run_input' && briefInputs.has(b.path),
      );
      expect(fromBrief, taskId).toEqual([]);
    }
    expect(taskOrThrow('update-pr').inputBindings?.['title']).toEqual({
      kind: 'run_input',
      path: 'retitle',
    });
    expect(runInputOrThrow('title').required).toBe(false);
    expect(runInputOrThrow('retitle').required).toBe(false);
    expect(runInputOrThrow('summary').required).toBe(false);
  });

  it('can be passed every run input it declares', () => {
    const { validity } = materializeAndValidateSkillConfig({
      tasks: wf.tasks,
      stateVariables: wf.stateVariables,
      output: wf.output,
      runInputs: wf.runInputs,
    });
    const unreachable = [...validity.diagnostics, ...validity.advisories]
      .filter((d) => d.code === 'run_input_unreachable')
      .map((d) => d.detail);
    expect(unreachable).toEqual([]);
    const required = (wf.runInputs ?? []).filter((i) => i.required).map((i) => i.id);
    // The commit message is a change's: a branch published as it stands keeps its head's.
    // The pull request's title is the slice's unless a person gives their own.
    // The repository and the base are the folder's, unless the caller overrides them.
    expect(required).toEqual(['bindingId', 'branch']);
  });

  it('references no eval-plane operation', () => {
    const operations = wf.tasks.flatMap((t) => [
      ...(t.operation ? [t.operation] : []),
      ...(t.context?.capabilities?.operations ?? []),
    ]);
    expect(operations.filter((op) => isEvalPlaneOperation(op))).toEqual([]);
  });
});

// ── The push approval, run through the scheduler's own predicates ──────────

/**
 * What the review this run starts comes back with: a verdict, a run that did
 * not complete, or — `not-started` — no run at all, the platform refusing its
 * start and the task itself failing (the review missing, edited or refused).
 */
type Review =
  'approve' | 'request_changes' | 'comment' | 'failed' | 'cancelled' | 'paused' | 'not-started';
type Decision = 'approved' | 'declined';

/** The failure a review task records where the platform refused to start the review. */
const REVIEW_START_REFUSAL =
  '"review-local-changes" in this space has been edited since the Store installed it from "review-local-changes", so it is no longer that skill. Update it from the Store, replacing the edits.';

/**
 * The review run's ending as the waiter delivers it to the task: the run's
 * promoted output only when it completed.
 */
function reviewEnding(
  review: Exclude<Review, 'not-started'>,
  findings: readonly Finding[] = [],
): Record<string, unknown> {
  const completed = review !== 'failed' && review !== 'cancelled' && review !== 'paused';
  return WorkflowRunWakeupEnvelopeSchema.parse({
    runId: REVIEW_RUN_ID,
    outcome: completed ? 'completed' : review,
    waiterId: 'waiter-1',
    ...(completed
      ? { result: { output: { verdict: review, reviewSummary: summaryOf(findings), findings } } }
      : {}),
  });
}

/** The review's summary, which names every finding inline, as the review skill asks it to. */
function summaryOf(findings: readonly Finding[]): string {
  if (findings.length === 0) return 'Read.';
  return findings
    .map(
      (f) =>
        `${f.severity} ${f.file}${f.line === undefined ? '' : `:${String(f.line)}`} — ${f.claim}`,
    )
    .join('\n');
}

/** A finding as Local Code Review returns it. */
interface Finding {
  severity: 'blocker' | 'major' | 'minor' | 'nit';
  file: string;
  line?: number;
  claim: string;
  evidence: string;
}

type Scan = 'clean' | 'finding' | 'unscanned' | 'allowed';

/** What `host.commit.scan` returns for each scan, before the task's own projection. */
/** What the executor that scanned returns for each range it found no secret in. */
const RECEIPT = {
  clean: 'receipt-clean',
  unscanned: 'receipt-unscanned',
  allowed: 'receipt-allowed',
} as const;

function scanResult(scan: Scan): Record<string, unknown> {
  switch (scan) {
    case 'finding':
      return HostCommitScanOutputSchema.parse({
        clean: false,
        findings: [{ file: 'a.ts', line: 3, pattern: 'github-token' }],
        unscanned: [],
        allowed: [],
        summary: 'What looks like a secret is in 1 place: a.ts line 3 (github-token).',
      });
    case 'unscanned':
      return HostCommitScanOutputSchema.parse({
        clean: false,
        findings: [],
        unscanned: [{ file: 'bundle.js', reason: 'too-large' }],
        allowed: [],
        summary: 'No secret found in the lines read, but not every file was read.',
        unflaggedRange: COMMIT.pushRange,
        receipt: RECEIPT.unscanned,
      });
    case 'allowed':
      return HostCommitScanOutputSchema.parse({
        clean: false,
        findings: [],
        unscanned: [],
        allowed: [{ file: 'fixture.ts', line: 4, pattern: 'secret-assignment' }],
        summary: 'No secret found, apart from lines marked allowed.',
        unflaggedRange: COMMIT.pushRange,
        receipt: RECEIPT.allowed,
      });
    case 'clean':
      return HostCommitScanOutputSchema.parse({
        clean: true,
        findings: [],
        unscanned: [],
        allowed: [],
        summary: 'No secret found.',
        unflaggedRange: COMMIT.pushRange,
        clearedRange: COMMIT.pushRange,
        receipt: RECEIPT.clean,
      });
  }
}

/**
 * How the folder's checks end: `timed-out` stopped at the folder's own time,
 * `test-timeouts` exiting on their own with nothing failed but tests that ran
 * out of theirs.
 */
type Check = 'passed' | 'failed' | 'timed-out' | 'test-timeouts' | 'skipped';

const CHECK_ARGV = ['node', 'scripts/verify-commit.mjs'];

/** The receipt `host.commit.check` returns where the checks ran, by how they ended. */
const CHECK_RECEIPT = {
  passed: 'check-receipt-passed',
  failed: 'check-receipt-failed',
} as const;
/** The test a check under load names as having run out of its time. */
const TIMED_OUT_TEST =
  'apps/aflow-executor-api/src/handlers/api/saveResponse.test.ts › a saveTo download allows a body above the inline default';
const CHECK_TAIL =
  'ok   large-files guard (2.0 s)\nFAIL tsc apps/aflow-executor-host/tsconfig.json (41.3 s)\n';
/** How a check asked to wait for a quiet machine waited: four minutes, until the load fell. */
const QUIET_WAIT = { waitedMs: 240_000, quiet: true, loadAverage: 7.2, cores: 10 };

/** What the executor adds to a check's result where the input asked it to wait first. */
function asWaited(
  output: Record<string, unknown>,
  input: Record<string, unknown>,
): Record<string, unknown> {
  return input['waitForQuiet'] === true
    ? HostCommitCheckOutputSchema.parse({ ...output, quietWait: QUIET_WAIT })
    : output;
}

/** What `host.commit.check` returns for each ending, before the task's own projection. */
function checkResult(check: Check): Record<string, unknown> {
  switch (check) {
    case 'skipped':
      return HostCommitCheckOutputSchema.parse({
        passed: true,
        skipped: true,
        exitCode: null,
        durationMs: 0,
        tail: '',
        summary: '`hb_app` declares no checks, so none ran.',
        clearedSha: HEAD,
      });
    case 'passed':
      return HostCommitCheckOutputSchema.parse({
        passed: true,
        checks: CHECK_ARGV,
        exitCode: 0,
        durationMs: 90_000,
        outputRef: 'payload:check-output',
        tail: 'ok   prettier (3 files) (1.2 s)\n',
        summary: '`node scripts/verify-commit.mjs` passed.',
        clearedSha: HEAD,
        receipt: CHECK_RECEIPT.passed,
      });
    case 'failed':
      return HostCommitCheckOutputSchema.parse({
        passed: false,
        checks: CHECK_ARGV,
        exitCode: 1,
        durationMs: 45_000,
        outputRef: 'payload:check-output',
        tail: CHECK_TAIL,
        summary: `\`node scripts/verify-commit.mjs\` exited 1: the check failed. The last of what it printed:\n${CHECK_TAIL}`,
        receipt: CHECK_RECEIPT.failed,
      });
    case 'test-timeouts':
      return HostCommitCheckOutputSchema.parse({
        passed: false,
        checks: CHECK_ARGV,
        exitCode: 1,
        durationMs: 570_000,
        outputRef: 'payload:check-output',
        tail: CHECK_TAIL,
        summary:
          '`node scripts/verify-commit.mjs` exited 1, and nothing failed but 1 test running out of time.',
        testTimeouts: [TIMED_OUT_TEST],
        receipt: CHECK_RECEIPT.failed,
      });
    case 'timed-out':
      return HostCommitCheckOutputSchema.parse({
        passed: false,
        checks: CHECK_ARGV,
        timedOut: true,
        exitCode: null,
        durationMs: HOST_CHECKS_TIMEOUT_DEFAULT_MS,
        outputRef: 'payload:check-output',
        tail: CHECK_TAIL,
        summary:
          "`node scripts/verify-commit.mjs` was still running when the folder's `checksTimeoutMs` ran out.",
        receipt: CHECK_RECEIPT.failed,
      });
  }
}

/** One earlier publication's review record, as its `review-commit` task recorded it. */
interface ReviewOnRecord {
  publicationRunId: string;
  reviewRunId: string;
  at: string;
  /** The base the review read from; absent, the one this run's review would read from. */
  from?: string;
  /** The folder the publication and its review ran on; absent is `RUN_INPUTS.bindingId`. */
  bindingId?: string;
  /** The depth its review read at; absent is `standard`, and null a review started without one. */
  depth?: string | null;
  /** The turn budget its review was capped at; absent is none. */
  maxTurns?: number;
  verdict: string | null;
  findings?: readonly Finding[];
}

/** The review run an earlier publication of the branch started on the head it published. */
const ON_RECORD_REVIEW_RUN = '1c212149-0000-4000-8000-0000000000aa';
const ON_RECORD_PUBLICATION = '1caafc28-0000-4000-8000-0000000000bb';

/** What that publication's review task recorded: the shape `review-commit` projects. */
function recordedReview(record: ReviewOnRecord): Record<string, unknown> {
  return {
    verdict: record.verdict,
    reviewSummary: 'Read the range through.',
    findings: record.findings ?? [],
    outcome: 'completed',
    reviewRunId: record.reviewRunId,
    reviewed: {
      bindingId: record.bindingId ?? RUN_INPUTS['bindingId'],
      from: record.from ?? ORIGIN_BASE,
      at: record.at,
      ...(record.depth === null ? {} : { depth: record.depth ?? 'standard' }),
      ...(record.maxTurns === undefined ? {} : { maxTurns: record.maxTurns }),
    },
  };
}

/**
 * One Local Code Review run on record, whoever started it, as the ledger
 * keeps it: the `from`, folder, depth and turn budget it was started with,
 * the commit its review task stood on, and its result.
 */
interface ReviewRunOnRecord {
  runId: string;
  from: string;
  /** The folder it was started on; absent is the publication's own, `RUN_INPUTS.bindingId`. */
  bindingId?: string;
  /** The depth it was started with; absent is `standard`, and null a run started without one. */
  depth?: string | null;
  /** The turn budget it was started with; absent is none. */
  maxTurns?: number;
  baseSha: string;
  verdict: string;
  status?: 'completed' | 'failed';
  findings?: readonly Finding[];
}

/** A Local Code Review an agent ran on its own over the head's range, outside any publication. */
const STANDALONE_REVIEW_RUN = 'b344b465-0000-4000-8000-0000000000cc';

/** A second Local Code Review run of the same range, newer than that one, that differs in one input. */
const OTHER_REVIEW_RUN = 'b344b465-0000-4000-8000-0000000000dd';

/** Whether a query names exactly one run input, `field`, equal to `value`. */
function isEqualsInput(
  input: WorkflowRunListInput['input'],
  field: string,
  value: unknown,
): boolean {
  const conditions = runListInputConditions(input);
  return (
    conditions.length === 1 &&
    conditions[0] !== undefined &&
    'field' in conditions[0] &&
    conditions[0].field === field &&
    conditions[0].equals === value
  );
}

/** The inputs that earlier publication was started with. */
function publicationInputs(record: ReviewOnRecord): Record<string, unknown> {
  return { branch: 'aflow/x', bindingId: record.bindingId ?? RUN_INPUTS['bindingId'] };
}

/** One recorded value against one a query names, a null matching nothing there. */
function holdsValue(recorded: unknown, value: unknown): boolean {
  return value === null ? recorded === undefined || recorded === null : recorded === value;
}

/**
 * A recorded output as the ledger compares it: `equals`, or any one of
 * `oneOf`, or with `paths` any one combination of `oneOf` across them.
 */
function recordedOutputHolds(
  recorded: unknown,
  output: NonNullable<WorkflowRunListSucceededTask['output']>,
): boolean {
  if ('paths' in output) {
    return output.oneOf.some((values) =>
      output.paths.every((path, index) =>
        holdsValue(readOutputPath(recorded, path), values[index] ?? null),
      ),
    );
  }
  const held = readOutputPath(recorded, output.path);
  if (output.oneOf === undefined) return held === output.equals;
  return output.oneOf.some((value) => holdsValue(held, value));
}

/** The run inputs a query names, as the ledger compares them with the inputs a run was started with. */
function startedWithHolds(
  started: Record<string, unknown>,
  condition: WorkflowRunListInputCondition,
): boolean {
  if ('fields' in condition) {
    return condition.oneOf.some((values) =>
      condition.fields.every((field, index) => holdsValue(started[field], values[index] ?? null)),
    );
  }
  if (condition.oneOf !== undefined)
    return condition.oneOf.some((value) => holdsValue(started[condition.field], value));
  return started[condition.field] !== undefined && started[condition.field] === condition.equals;
}

/** The inputs that run was started with, as its start recorded them: an absent depth or budget has no key. */
function reviewRunInputs(record: ReviewRunOnRecord): Record<string, unknown> {
  const depth = record.depth === undefined ? 'standard' : record.depth;
  return {
    bindingId: record.bindingId ?? (RUN_INPUTS['bindingId'] as string),
    from: record.from,
    at: record.baseSha,
    ...(depth !== null ? { depth } : {}),
    ...(record.maxTurns !== undefined ? { maxTurns: record.maxTurns } : {}),
  };
}

/** What that run's review task recorded: the harness output, its result whole. */
function reviewRunTaskOutput(record: ReviewRunOnRecord): Record<string, unknown> {
  return {
    baseSha: record.baseSha,
    result: {
      verdict: record.verdict,
      summary: 'Read the range through.',
      findings: record.findings ?? [],
    },
  };
}

interface Scenario {
  pushApproval: HostPushApproval | 'no-prefix';
  /**
   * The `origin` the folder's inspection reports; absent is `FOLDER_ORIGIN`, and
   * null a folder whose `origin` is not on GitHub.
   */
  folderOrigin?: Record<string, unknown> | null;
  review: Review;
  /** How the one retry of a review that ended without a result ends; absent, as the first did. */
  retryReview?: Review;
  decision: Decision;
  committed?: boolean;
  /** How the folder's checks ended on the commit; absent is passed. */
  check?: Check;
  /** How their second run ends, where the first lost only to time; absent is passed. */
  recheck?: Check;
  /** What the scan of the commit found; absent is clean. */
  scan?: Scan;
  /**
   * How a decline is recorded: `skip`, as the harness does, skipping the gated
   * branch; or `answer`, the decision alone, so the push's own predicate is
   * what refuses it.
   */
  declineAs?: 'skip' | 'answer';
  /**
   * Whether `origin`'s base moved on from where the scanned range starts: the
   * push then scans the range it sends and goes ahead where the commit still
   * merges into the moved base cleanly, and is refused where it conflicts.
   */
  baseMoved?: 'cleanly' | 'conflicting';
  /** A publication of the branch as it stands: no change, its head as `baseSha`. */
  asItStands?: boolean;
  /**
   * The earlier publications of the branch whose own review task recorded a
   * review, newest first, as the ledger keeps them: the head it reviewed, its
   * verdict and the review run that wrote them. Absent is none.
   */
  reviewsOnRecord?: readonly ReviewOnRecord[];
  /** The Local Code Review runs on record, whoever started them, newest first. Absent is none. */
  reviewRunsOnRecord?: readonly ReviewRunOnRecord[];
  /** The ledger read for a review on record fails, as an unreachable list would. */
  ledgerReadFails?: boolean;
  /** The receipt the approval records, where not the one its preview resolves to. */
  approvalOf?: string;
  /** The base of the pull request the branch already has open when the push lands, where it has one. */
  existingPrInto?: string;
  /** The commit as `host.file.patch` reports it, where not `COMMIT`. */
  commit?: Record<string, unknown>;
  /** What `host.file.patch` returns, whole, where the patch made no commit: a `conflict` or `empty` ending. */
  commitEnding?: Record<string, unknown>;
  /** Run inputs beside the ones every publication is started with. */
  inputs?: Record<string, unknown>;
  /** The composed text holds what looks like a secret, so the composition is refused. */
  describeRefused?: boolean;
  /** The findings a completed review returns; absent is none. */
  findings?: readonly Finding[];
  /** What an override's checks read of the branch's pull request; absent is an unlabelled one with no shepherd record. */
  onGitHub?: OnGitHub;
  /** The Commission Change that made the change, as its run holds it; absent is none to be found. */
  commission?: { runId: string; patchRef: string; summary: unknown; bindingId?: string };
  /**
   * How the review run stands when the publication reads it back, where not as
   * it first ended — a review that failed and was retried in place.
   */
  reviewNow?: Review;
  /**
   * What the decision model answers about a review the rounds rule leaves
   * open, and how sure it is; `fails`, a decision step that fails. Absent is
   * an answer below the bar.
   */
  afterReviewAnswer?: { value: AfterReviewRoute; confidence: number } | 'fails';
  /**
   * What the decision model answers about where a review that could not
   * judge its range was stopped, and how sure it is; `fails`, a decision
   * step that fails. Absent is an answer below the bar.
   */
  reviewFailureAnswer?: { value: ReviewFailureRoute; confidence: number } | 'fails';
  /** The space's autonomy, as the `space_autonomy` binding resolves it; absent is none read. */
  autonomy?: 'full' | 'ratify';
}

/** The decision model's answer, as `ai.decision.decide` returns it for the question it was asked. */
function modelAnswer(
  answer: Scenario['afterReviewAnswer'] | Scenario['reviewFailureAnswer'],
  input: Record<string, unknown>,
  questionName: string = AFTER_REVIEW_QUESTION_NAME,
): Record<string, unknown> {
  const asked = AiDecideInputSchema.parse(input);
  const question = asked.questions?.[questionName];
  if (question?.type !== 'choice' || question.minConfidence === undefined) {
    throw new Error(`the ${questionName} question is a choice with a bar`);
  }
  const { value, confidence } =
    answer === undefined || answer === 'fails'
      ? { value: Object.keys(question.options)[0]!, confidence: 0.5 }
      : answer;
  const decided = confidence >= question.minConfidence;
  return AiDecideOutputSchema.parse({
    answers: {
      [questionName]: {
        type: 'choice',
        value,
        decidedValue: decided ? value : null,
        confidence,
        probabilities: { [value]: confidence },
        decided,
      },
    },
    model: 'jev-1',
    calibration: 'calibrated',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    latencyMs: 1,
  });
}

/**
 * The branch's pull request as an override's checks read it: GitHub's answer
 * for the loop's open pull request of the branch, its `hands-off` label, the
 * handoff the shepherd pinned for it, the decision that record holds and the
 * login it was written as.
 */
interface OnGitHub {
  /** GitHub refusing the read of the pull request. */
  refused?: boolean;
  /** The branch has no open pull request of the loop's into the base. */
  noPullRequest?: boolean;
  handsOff?: boolean;
  /** Whether the shepherd pinned a handoff for it; absent is pinned. */
  pinned?: boolean;
  /** The decision the shepherd's record holds; absent is no record. */
  shepherdDecision?: string;
  /** The login the record was written as; absent is the one it was pinned as. */
  recordAuthor?: string;
}

/** The login the shepherd's handoff was pinned as, and so the only author whose record is trusted. */
const PINNED_AUTHOR = 'aflow-pr-agent[bot]';

/** `listPullRequests` for the branch, shaped by the `loop_pulls` preset. */
function overridePullRequest(onGitHub: OnGitHub | undefined): Record<string, unknown> {
  if (onGitHub?.refused === true) return { statusCode: 502, data: { message: 'Bad gateway' } };
  const pullRequests =
    onGitHub?.noPullRequest === true
      ? []
      : [
          {
            number: 5,
            title: SLICE_TITLE,
            headRef: 'aflow/x',
            headSha: HEAD,
            baseRef: 'main',
            updatedAt: '2026-10-18T12:00:00Z',
            handsOff: onGitHub?.handsOff === true,
          },
        ];
  return {
    statusCode: 200,
    data: LoopPullRequestsSchema.parse({ pullRequests, count: pullRequests.length }),
  };
}

/**
 * `getIssueComment` on the pinned comment, shaped by the `loop_handoff` preset
 * the task names: a record is taken only from the login it names.
 */
function overrideHandoff(
  onGitHub: OnGitHub | undefined,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const preset = String((input['response'] as { transformPresetId?: unknown }).transformPresetId);
  const trusted = preset.split(':')[1];
  const decision = onGitHub?.shepherdDecision;
  const found = decision !== undefined && (onGitHub?.recordAuthor ?? PINNED_AUTHOR) === trusted;
  return {
    statusCode: 200,
    data: ShepherdHandoffReadSchema.parse(
      found
        ? {
            found,
            commentId: 41,
            attemptCount: 3,
            nextAttemptCount: 4,
            decision,
            trust: 'verified',
          }
        : { found, attemptCount: 0, nextAttemptCount: 1, trust: 'verified' },
    ),
  };
}

interface Outcome {
  asked: boolean;
  pushed: boolean;
  ran: string[];
  /** What each task that ran was handed, its template resolved. */
  inputs: Map<string, Record<string, unknown>>;
  /** The run's state as its tasks' promoted outputs make it. */
  state: Record<string, unknown>;
  /** How each task ended, and what each that succeeded recorded. */
  statuses: Map<string, string>;
  outputs: Map<string, Record<string, unknown>>;
}

/** The subject of the branch's first commit: the slice's title. */
const SLICE_TITLE = 'The slice';

/**
 * What `host.commit.describe` returns, standing in for the composition the
 * host executor's own tests prove: the title given or the slice's, a body
 * naming the range it was composed from, so a test can tell whose it is, and
 * the review record the executor computes, through the same function.
 */
function describedPullRequest(input: Record<string, unknown>): Record<string, unknown> {
  const { title, summary, range } = input;
  return HostCommitDescribeOutputSchema.parse({
    title: typeof title === 'string' ? title : SLICE_TITLE,
    body: typeof summary === 'string' ? summary : `Composed from \`${String(range)}\`.`,
    commits: [{ sha: HEAD, subject: SLICE_TITLE }],
    ...pullRequestReviewRecord(HostCommitDescribeInputSchema.parse(input)),
  });
}

/**
 * What each operation returns in a scenario, before the task's own projection,
 * given the input the task's template resolved to.
 */
function rawOutput(
  taskId: string,
  scenario: Scenario,
  input: Record<string, unknown>,
): Record<string, unknown> {
  switch (taskId) {
    case 'commit':
      if (scenario.commitEnding !== undefined) return scenario.commitEnding;
      if (scenario.asItStands === true) {
        return HostFilePatchOutputSchema.parse({
          state: 'applied',
          filesChanged: 0,
          files: [],
          conflicts: [],
          commit: scenario.commit ?? AS_IT_STANDS,
        });
      }
      return scenario.committed === false
        ? { state: 'conflict', filesChanged: 0, files: [], conflicts: ['a.ts'] }
        : {
            state: 'applied',
            filesChanged: 1,
            files: ['a.ts'],
            conflicts: [],
            commit: scenario.commit ?? COMMIT,
          };
    case 'check-commit':
      return asWaited(checkResult(scenario.check ?? 'passed'), input);
    case 'recheck-commit':
      return asWaited(checkResult(scenario.recheck ?? 'passed'), input);
    case 'scan-commit':
      return scanResult(scenario.scan ?? 'clean');
    case 'read-folder':
      return HostBindingInspectOutputSchema.parse({
        id: 'hb_app',
        sandbox: HOST_SANDBOX_POSTURE_DEFAULT,
        maxConcurrentHarnessRuns: HOST_HARNESS_CONCURRENCY_DEFAULT,
        keepAwake: HOST_KEEP_AWAKE_DEFAULT,
        ...(scenario.folderOrigin === null
          ? {}
          : { origin: scenario.folderOrigin ?? FOLDER_ORIGIN }),
      });
    case 'read-repository':
      return { statusCode: 200, data: { full_name: 'aflowai/aflow' } };
    case 'read-push-approval':
      return HostBindingInspectOutputSchema.parse({
        id: 'hb_app',
        sandbox: HOST_SANDBOX_POSTURE_DEFAULT,
        maxConcurrentHarnessRuns: HOST_HARNESS_CONCURRENCY_DEFAULT,
        keepAwake: HOST_KEEP_AWAKE_DEFAULT,
        ...(scenario.pushApproval === 'no-prefix'
          ? {}
          : {
              branchPolicy: {
                branchPrefix: 'aflow/',
                pushApproval: scenario.pushApproval,
                mergePosture: HOST_MERGE_POSTURE_DEFAULT,
                checksTimeoutMs: HOST_CHECKS_TIMEOUT_DEFAULT_MS,
              },
            }),
      });
    case 'review-commit':
      if (scenario.review === 'not-started')
        throw new Error('a review that did not start has no output');
      return reviewEnding(scenario.review, scenario.findings);
    case 'retry-review': {
      const retried = scenario.retryReview ?? scenario.review;
      if (retried === 'not-started') throw new Error('a review that did not start has no output');
      return { ...reviewEnding(retried, scenario.findings), runId: RETRY_RUN_ID };
    }
    // As the ledger selects: newest first, only the publications of this
    // branch whose review task recorded each value the query names.
    case 'find-reviewed-head': {
      const query = WorkflowRunListInputSchema.parse(input);
      const selected = (scenario.reviewsOnRecord ?? []).filter(
        (record) =>
          query.slug === PUBLISH_LOCAL_CHANGES.bundle.workflow.slug &&
          runListInputConditions(query.input).length > 0 &&
          runListInputConditions(query.input).every((condition) =>
            startedWithHolds(publicationInputs(record), condition),
          ) &&
          (query.succeeded ?? []).every(
            (task) =>
              task.taskId === 'review-commit' &&
              task.output !== undefined &&
              recordedOutputHolds(recordedReview(record), task.output),
          ),
      );
      return WorkflowRunListOutputSchema.parse({
        runs: selected.slice(0, query.limit).map((record) => ({
          id: record.publicationRunId,
          status: 'failed',
          startedAt: '2026-12-02T09:00:00.000Z',
          own: true,
        })),
        hasMore: selected.length > query.limit,
      });
    }
    case 'reuse-review': {
      const { runId, taskOutput } = WorkflowRunDetailInputSchema.parse(input);
      const record = (scenario.reviewsOnRecord ?? []).find((r) => r.publicationRunId === runId);
      return {
        run: { runId, workflowSlug: PUBLISH_LOCAL_CHANGES.bundle.workflow.slug, status: 'failed' },
        ...(record !== undefined && taskOutput === 'review-commit'
          ? { taskOutput: { taskId: taskOutput, output: recordedReview(record) } }
          : {}),
      };
    }
    // As the ledger selects: newest first, only the Local Code Review runs
    // started with every input the query names whose review task recorded
    // each value it names, in a status it lists.
    case 'find-reviewed-range': {
      const query = WorkflowRunListInputSchema.parse(input);
      const selected = (scenario.reviewRunsOnRecord ?? []).filter(
        (record) =>
          query.slug === REVIEW_LOCAL_CHANGES.bundle.workflow.slug &&
          runListInputConditions(query.input).length > 0 &&
          runListInputConditions(query.input).every((condition) =>
            startedWithHolds(reviewRunInputs(record), condition),
          ) &&
          query.status.includes(record.status ?? 'completed') &&
          (query.succeeded ?? []).every(
            (task) =>
              task.taskId === REVIEW_SKILL_TASK_ID &&
              task.output !== undefined &&
              recordedOutputHolds(reviewRunTaskOutput(record), task.output),
          ),
      );
      return WorkflowRunListOutputSchema.parse({
        runs: selected.slice(0, query.limit).map((record) => ({
          id: record.runId,
          status: record.status ?? 'completed',
          startedAt: '2026-12-04T09:00:00.000Z',
          own: false,
        })),
        hasMore: selected.length > query.limit,
      });
    }
    case 'reuse-range-review': {
      const { runId, taskOutput } = WorkflowRunDetailInputSchema.parse(input);
      const record = (scenario.reviewRunsOnRecord ?? []).find((r) => r.runId === runId);
      if (record === undefined) return { run: { runId, status: 'completed' } };
      const recorded = reviewRunTaskOutput(record);
      const result = recorded['result'] as { verdict: string; summary: string; findings: unknown };
      return {
        run: {
          runId,
          workflowSlug: REVIEW_LOCAL_CHANGES.bundle.workflow.slug,
          status: record.status ?? 'completed',
        },
        result: {
          output: {
            verdict: result.verdict,
            reviewSummary: result.summary,
            findings: result.findings,
          },
        },
        ...(taskOutput === REVIEW_SKILL_TASK_ID
          ? { taskOutput: { taskId: taskOutput, output: recorded } }
          : {}),
      };
    }
    case 'push':
      return { exitCode: 0 };
    case 'find-pr': {
      // As GitHub filters: a `base` the request names excludes a pull request into any other.
      const { base } = input['params'] as { base?: unknown };
      const open =
        scenario.existingPrInto !== undefined &&
        (base === undefined || base === scenario.existingPrInto);
      return {
        statusCode: 200,
        data: open ? [{ number: 5, html_url: 'https://github.com/aflowai/aflow/pull/5' }] : [],
      };
    }
    case 'describe-pr':
      return scenario.describeRefused === true ? {} : describedPullRequest(input);
    // The rules each decision is handed, decided as the orchestrator decides them.
    case 'message-from':
    case 'resolve-repository':
    case 'check-commission':
    case 'decide-review-reuse':
    case 'decide-review-depth':
    case 'decide-required-depth':
    case 'grade-findings':
    case 'rule-after-review':
    case 'settle-after-review':
    case 'claim-override':
    case 'verify-override':
    case 'decide-push':
    case 'hand-fix-round':
    case 'hand-fix-round-merging':
    case REVIEW_FINISHED_TASK_ID:
    case DECIDE_INCOMPLETE_REVIEW_TASK_ID:
      return { ...decideByRules(WorkflowRunDecideInputSchema.parse(input)) };
    case 'decide-after-review':
      return modelAnswer(scenario.afterReviewAnswer, input);
    case LOCATE_REVIEW_FAILURE_TASK_ID:
      return modelAnswer(scenario.reviewFailureAnswer, input, REVIEW_FAILURE_QUESTION_NAME);
    case 'find-commission': {
      const query = WorkflowRunListInputSchema.parse(input);
      const recorded = query.succeeded?.[0]?.output?.equals;
      const found =
        scenario.commission !== undefined &&
        recorded === scenario.commission.patchRef &&
        isEqualsInput(
          query.input,
          'bindingId',
          scenario.commission.bindingId ?? RUN_INPUTS['bindingId'],
        );
      return WorkflowRunListOutputSchema.parse({
        runs: found
          ? [
              {
                id: scenario.commission?.runId,
                status: 'completed',
                startedAt: '2026-10-25T09:00:00.000Z',
                own: true,
              },
            ]
          : [],
        hasMore: false,
      });
    }
    case 'read-commission': {
      const { runId } = WorkflowRunDetailInputSchema.parse(input);
      const named = scenario.commission !== undefined && runId === scenario.commission.runId;
      return {
        run: { runId, workflowSlug: 'commission-change', status: 'completed' },
        ...(named ? { result: { output: { summary: scenario.commission?.summary } } } : {}),
      };
    }
    // The review run as it stands when the publication reads it back.
    case 'read-review': {
      const { runId } = WorkflowRunDetailInputSchema.parse(input);
      const now = scenario.reviewNow ?? scenario.review;
      const completed = now === 'approve' || now === 'request_changes' || now === 'comment';
      return {
        run: { runId, workflowSlug: REVIEW_LOCAL_CHANGES.bundle.workflow.slug, status: now },
        ...(completed ? { result: { output: { verdict: now } } } : {}),
      };
    }
    case 'read-override-pr':
      return overridePullRequest(scenario.onGitHub);
    case 'read-override-pin':
      return scenario.onGitHub?.pinned === false
        ? { found: false }
        : { found: true, dataJson: { commentId: 41, author: PINNED_AUTHOR } };
    case 'read-override-handoff':
      return overrideHandoff(scenario.onGitHub, input);
    case 'update-pr': {
      const { pull_number: number } = input['params'] as { pull_number?: unknown };
      return {
        statusCode: 200,
        data: { number, html_url: `https://github.com/aflowai/aflow/pull/${String(number)}` },
      };
    }
    case 'open-pr':
      return {
        statusCode: 201,
        data: { number: 7, html_url: 'https://github.com/aflowai/aflow/pull/7' },
      };
    default:
      return {};
  }
}

/** A dot path into a task's output, as a binding reads it — `[n]` an index into an array. */
function readOutput(
  outputs: ReadonlyMap<string, Record<string, unknown>>,
  taskId: string,
  path: string | undefined,
): unknown {
  let value: unknown = outputs.get(taskId);
  for (const key of path?.replace(/\[(\d+)\]/g, '.$1').split('.') ?? []) {
    value =
      value !== null && typeof value === 'object'
        ? (value as Record<string, unknown>)[key]
        : undefined;
  }
  return value;
}

/** The repository the folder's `origin` fetches from, and the branch its HEAD names. */
const FOLDER_ORIGIN = { owner: 'aflowai', repo: 'aflow', defaultBranch: 'main' };

/** The run's own inputs, as a publication is started with them: the repository and base are the folder's. */
const RUN_INPUTS: Readonly<Record<string, unknown>> = {
  bindingId: 'folder-1',
  branch: 'aflow/x',
};

/** A publication of the branch as it stands: its head named, and no change, merge or message. */
const AS_IT_STANDS_INPUTS: Readonly<Record<string, unknown>> = {
  ...RUN_INPUTS,
  baseSha: STRANDED,
  title: 'The change',
  owner: 'aflowai',
  repo: 'aflow',
};

/** What a task's run-input, `task_output` and `space_autonomy` bindings resolve to, absent ones left out. */
function boundOutputs(
  bindings: WorkflowTask['inputBindings'],
  outputs: ReadonlyMap<string, Record<string, unknown>>,
  runInputs: Readonly<Record<string, unknown>> = RUN_INPUTS,
  autonomy?: Scenario['autonomy'],
  failures: ReadonlyMap<string, string> = new Map(),
): Record<string, unknown> {
  const bound: Record<string, unknown> = {};
  for (const [name, binding] of Object.entries(bindings ?? {})) {
    const value =
      binding.kind === 'task_output'
        ? readOutput(outputs, binding.taskId, binding.path)
        : binding.kind === 'run_input'
          ? runInputs[binding.path]
          : binding.kind === 'space_autonomy' && autonomy !== undefined
            ? { autonomy, storeUpdates: 'follow-catalog' }
            : binding.kind === 'task_failure'
              ? failures.get(binding.taskId)
              : undefined;
    if (value !== undefined) bound[name] = value;
  }
  return bound;
}

/** The push a grant is minted for: the hash's three fields, standing in for the hash. */
function grantKey(push: unknown): string | undefined {
  const parsed = HostApprovedPushSchema.safeParse(push);
  return parsed.success
    ? JSON.stringify([parsed.data.bindingId, parsed.data.refspec, parsed.data.receipt])
    : undefined;
}

/**
 * The executor's gate on the push, over what the push's bindings carry: the
 * base it measures from and the scan's receipt always; the receipt of the
 * checks passing where the folder declares checks, and none where it does not;
 * and for a range the scan did not clear a grant the operator's approval
 * minted for exactly this push. Nothing the push's own input says stands in
 * for the grant.
 */
function receiptAccepted(
  push: WorkflowTask,
  outputs: ReadonlyMap<string, Record<string, unknown>>,
  grants: ReadonlySet<string>,
  runInputs: Readonly<Record<string, unknown>>,
): boolean {
  const bound = boundOutputs(push.inputBindings, outputs, runInputs);
  const { bindingId, refspec, base, receipt } = bound;
  if (typeof receipt !== 'string' || typeof base !== 'string') return false;
  const checksDeclared = outputs.get('check-commit')?.['skipped'] !== true;
  // The check receipt as the push's own template carries it.
  const sent = substituteTemplateBinds(
    push.inputTemplate ?? {},
    bound,
    new Set(Object.keys(push.inputBindings ?? {})),
  );
  const carried = (sent['check'] as { receipt?: unknown } | undefined)?.receipt ?? undefined;
  if (carried !== (checksDeclared ? CHECK_RECEIPT.passed : undefined)) return false;
  if (outputs.get('scan-commit')?.['clean'] === true) return true;
  const key = grantKey({ bindingId, refspec, receipt });
  return key !== undefined && grants.has(key);
}

/**
 * Drive the graph the way the harness does: ready tasks run, false predicates
 * skip, a declined approval skips its gated branch, a projection that does not
 * resolve fails its task, and a failed task satisfies its dependents only where
 * it is optional. Only the outputs are scripted;
 * every decision is the skill's own.
 */
function publish(scenario: Scenario): Outcome {
  const tasks = wf.tasks as unknown as WorkflowTask[];
  const completed = new Set<string>();
  const skipped = new Set<string>();
  const failedOptional = new Set<string>();
  const failures = new Map<string, string>();
  const statuses = new Map<string, string>();
  const outputs = new Map<string, Record<string, unknown>>();
  const grants = new Set<string>();
  const ran: string[] = [];
  const inputs = new Map<string, Record<string, unknown>>();
  const runInputs = {
    ...(scenario.asItStands === true ? AS_IT_STANDS_INPUTS : RUN_INPUTS),
    ...scenario.inputs,
  };
  let asked = false;

  for (let round = 0; round < tasks.length + 1; round += 1) {
    const {
      ready,
      skipped: skip,
      errors,
    } = computeReadyTasksWithWhen(tasks, completed, skipped, { statuses, outputs }, failedOptional);
    expect(errors).toEqual([]);
    for (const { task } of skip) {
      skipped.add(task.taskId);
      statuses.set(task.taskId, 'skipped');
    }
    for (const task of ready) {
      if (ran.includes(task.taskId)) continue;
      ran.push(task.taskId);
      if (
        task.taskId === 'push' &&
        (scenario.baseMoved === 'conflicting' || !receiptAccepted(task, outputs, grants, runInputs))
      ) {
        statuses.set(task.taskId, 'failed');
        continue;
      }
      if (
        (task.taskId === 'review-commit' && scenario.review === 'not-started') ||
        (task.taskId === 'retry-review' &&
          (scenario.retryReview ?? scenario.review) === 'not-started')
      ) {
        statuses.set(task.taskId, 'failed');
        failures.set(task.taskId, REVIEW_START_REFUSAL);
        if (task.optional === true) failedOptional.add(task.taskId);
        continue;
      }
      if (task.taskId === 'find-reviewed-head' && scenario.ledgerReadFails === true) {
        statuses.set(task.taskId, 'failed');
        if (task.optional === true) failedOptional.add(task.taskId);
        continue;
      }
      if (
        (task.taskId === 'decide-after-review' && scenario.afterReviewAnswer === 'fails') ||
        (task.taskId === LOCATE_REVIEW_FAILURE_TASK_ID && scenario.reviewFailureAnswer === 'fails')
      ) {
        statuses.set(task.taskId, 'failed');
        if (task.optional === true) failedOptional.add(task.taskId);
        continue;
      }
      if (task.taskId === 'approve-push') {
        asked = true;
        if (scenario.decision === 'declined' && scenario.declineAs !== 'answer') {
          for (const id of computeRejectedApprovalSkipSet(tasks, task.taskId)) {
            skipped.add(id);
            statuses.set(id, 'skipped');
          }
          continue;
        }
        if (scenario.decision === 'declined') {
          outputs.set(task.taskId, { decision: 'rejected' });
        } else {
          // As the operator's resolve records an approval: with the call its
          // preview resolved to, and the grant for the push that call names.
          const input = boundOutputs(task.actionPreview?.inputBindings, outputs, runInputs);
          if (scenario.approvalOf !== undefined) input['receipt'] = scenario.approvalOf;
          outputs.set(task.taskId, {
            decision: 'approved',
            approvedCall: { op: task.actionPreview?.op, input },
          });
          const key = grantKey(input);
          if (task.actionPreview?.op === 'host.process.exec' && key !== undefined) grants.add(key);
        }
      } else {
        const input =
          task.inputTemplate === undefined
            ? {}
            : substituteTemplateBinds(
                task.inputTemplate,
                boundOutputs(task.inputBindings, outputs, runInputs, scenario.autonomy, failures),
                new Set(Object.keys(task.inputBindings ?? {})),
              );
        inputs.set(task.taskId, input);
        // `workflow.run.fail` fails its own task whatever it is handed.
        if (task.operation === 'workflow.run.fail') {
          statuses.set(task.taskId, 'failed');
          continue;
        }
        const raw = rawOutput(task.taskId, scenario, input);
        if (task.outputProjection !== undefined) {
          const projected = projectTaskOutput(task.outputProjection, raw, input);
          // A projection that fails with no resolution fails the task.
          if (!projected.ok) {
            statuses.set(task.taskId, 'failed');
            if (task.optional === true) failedOptional.add(task.taskId);
            continue;
          }
          outputs.set(task.taskId, projected.value);
        } else {
          outputs.set(task.taskId, raw);
        }
      }
      completed.add(task.taskId);
      statuses.set(task.taskId, 'succeeded');
    }
    if (ready.length === 0 && skip.length === 0) break;
  }

  const state = resolvePromotedRunMetrics(
    tasks,
    [...outputs].map(([taskId, output]) => ({
      taskId,
      status: statuses.get(taskId) ?? 'pending',
      output,
    })),
  );
  return {
    asked,
    pushed: statuses.get('push') === 'succeeded',
    ran,
    inputs,
    state,
    statuses,
    outputs,
  };
}

describe('Publish Local Changes — the folder decides whether the push asks', () => {
  const postures: HostPushApproval[] = ['always', 'never', 'unless-unreviewed'];
  const reviews: Review[] = [
    'approve',
    'request_changes',
    'comment',
    'failed',
    'cancelled',
    'paused',
    'not-started',
  ];
  const decisions: Decision[] = ['approved', 'declined'];

  for (const pushApproval of postures) {
    for (const review of reviews) {
      for (const decision of decisions) {
        const reviewed = pushApproval === 'unless-unreviewed';
        // A review that could not finish is the publication's to decide. One
        // short of approve that named nothing is held where the model cannot
        // place what stopped it, and one with no result pushes on the
        // folder's passed checks. A review a person cancelled asks, and so
        // does one the platform refused or that paused for an operator.
        const keptLocal = reviewed && (review === 'request_changes' || review === 'comment');
        const asks =
          pushApproval === 'always' ||
          (reviewed && (review === 'cancelled' || review === 'paused' || review === 'not-started'));
        const pushes = asks ? decision === 'approved' : !keptLocal;
        it(`${pushApproval}, review ${review}, operator ${decision}: ${asks ? 'asks' : 'does not ask'}, ${pushes ? 'pushes' : 'does not push'}`, () => {
          const outcome = publish({ pushApproval, review, decision });
          expect(outcome.asked).toBe(asks);
          expect(outcome.pushed).toBe(pushes);
          expect(outcome.ran.includes('open-pr')).toBe(pushes);
          expect(outcome.ran.includes('review-commit')).toBe(reviewed);
        });
      }
    }
  }

  it('pushes without asking on `approve` alone, and keeps the branch local on `comment` as on `request_changes`, asking nothing', () => {
    // Over no findings, neither judged the range: the publication decides it,
    // and holds it where the model cannot place what stopped the review.
    for (const review of ['comment', 'request_changes'] as const) {
      const outcome = publish({ pushApproval: 'unless-unreviewed', review, decision: 'approved' });
      expect(outcome).toMatchObject({ asked: false, pushed: false });
      expect(outcome.state).toMatchObject({
        incompleteReview: 'hold',
        pushDecision: 'keep_local',
      });
      // Nothing was decided on findings: the describe task records none.
      expect(outcome.state['afterReview']).toBeNull();
      expect(outcome.ran).not.toContain('settle-after-review');
    }
    const approved = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'declined',
    });
    expect(approved).toMatchObject({ asked: false, pushed: true });
    expect(approved.ran).not.toContain('approve-push');

    // The approval asks exactly where the gate decided to ask.
    expect(taskOrThrow('approve-push').when).toEqual({
      expression: "tasks.decide-push.output.decision == 'ask'",
      onMissingRef: 'skip',
    });
    // Every verdict the review can return either clears the push or asks.
    const review = REVIEW_LOCAL_CHANGES.bundle.workflow.tasks.find((t) => t.taskId === 'review')
      ?.inputTemplate as {
      outputSchema: { properties: { verdict: { enum: string[] } } };
    };
    expect(review.outputSchema.properties.verdict.enum.sort()).toEqual([
      'approve',
      'comment',
      'request_changes',
    ]);
  });

  it('reports the pull request a branch already has into the base, and opens none beside it', () => {
    for (const pushApproval of ['never', 'unless-unreviewed'] as const) {
      const existing = publish({
        pushApproval,
        review: 'approve',
        decision: 'approved',
        existingPrInto: 'main',
      });
      expect(existing.pushed).toBe(true);
      expect(existing.ran).toContain('find-pr');
      expect(existing.ran).not.toContain('open-pr');
      expect(existing.state).toMatchObject({
        prUrl: 'https://github.com/aflowai/aflow/pull/5',
        prNumber: 5,
      });

      const fresh = publish({ pushApproval, review: 'approve', decision: 'approved' });
      expect(fresh.ran.indexOf('find-pr')).toBeLessThan(fresh.ran.indexOf('open-pr'));
      expect(fresh.state).toMatchObject({
        prUrl: 'https://github.com/aflowai/aflow/pull/7',
        prNumber: 7,
      });

      // One open from the branch into another base is not this publication's.
      const elsewhere = publish({
        pushApproval,
        review: 'approve',
        decision: 'approved',
        existingPrInto: 'release',
      });
      expect(elsewhere.ran).toContain('open-pr');
      expect(elsewhere.state).toMatchObject({
        prUrl: 'https://github.com/aflowai/aflow/pull/7',
        prNumber: 7,
      });
    }
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'A branch that already has an open pull request into the base gets no second one: the run reports that one.',
    );
  });

  it('starts a review only where the posture depends on one, after the commit', () => {
    for (const pushApproval of ['always', 'never'] as const) {
      expect(publish({ pushApproval, review: 'approve', decision: 'approved' }).ran).not.toContain(
        'review-commit',
      );
    }
    const { ran } = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
    });
    expect(ran.indexOf('commit')).toBeLessThan(ran.indexOf('review-commit'));
    expect(ran.indexOf('review-commit')).toBeLessThan(ran.indexOf('decide-push'));
    expect(ran.indexOf('decide-push')).toBeLessThan(ran.indexOf('push'));
  });

  it('reads no verdict from a review that did not complete, whatever it promoted', () => {
    // The waiter hands a task the run's output only when the run completed; a
    // failed, cancelled or paused child's verdict therefore reads null, and
    // null is not `approve`.
    const review = taskOrThrow('review-commit');
    if (review.outputProjection === undefined) throw new Error('the review must project');
    const started = { inputs: { bindingId: 'hb_app', from: 'a'.repeat(40), at: 'b'.repeat(40) } };
    const reviewed = started.inputs;
    for (const outcome of ['failed', 'cancelled', 'paused'] as const) {
      const projected = projectTaskOutput(review.outputProjection, reviewEnding(outcome), started);
      expect(projected).toEqual({
        ok: true,
        value: {
          verdict: null,
          reviewSummary: null,
          findings: null,
          outcome,
          reviewRunId: REVIEW_RUN_ID,
          reviewed,
        },
      });
    }
    const approved = projectTaskOutput(review.outputProjection, reviewEnding('approve'), started);
    expect(approved).toEqual({
      ok: true,
      value: {
        verdict: 'approve',
        reviewSummary: 'Read.',
        findings: [],
        outcome: 'completed',
        reviewRunId: REVIEW_RUN_ID,
        reviewed,
      },
    });
  });

  // The Local PR Shepherd merges on a verdict only for the head it reads
  // (Plan 321 D6), so the verdict names the commit it is for: the one pushed.
  it('names, beside its verdict, the commit it reviewed — the one the push carries', () => {
    const outcome = publish({ pushApproval: 'unless-unreviewed', review: 'approve' });
    const review = outcome.outputs.get('review-commit') as { reviewed: { at: string } };
    expect(review.reviewed.at).toBe(
      (outcome.outputs.get('commit') as { commit: { sha: string } }).commit.sha,
    );
    const refspec = (outcome.outputs.get('commit') as { commit: { pushRefspec: string } }).commit
      .pushRefspec;
    expect(outcome.pushed).toBe(true);
    expect(refspec.startsWith(`${review.reviewed.at}:`)).toBe(true);
  });

  it('asks the operator when the platform refused to start the review: a refusal is no environmental failure', () => {
    // Optional, so its failure satisfies the decision's dependency instead of
    // blocking it; the publication's own rules then read the failure.
    expect(taskOrThrow('review-commit').optional).toBe(true);
    for (const decision of ['approved', 'declined'] as const) {
      const outcome = publish({
        pushApproval: 'unless-unreviewed',
        review: 'not-started',
        decision,
      });
      expect(outcome).toMatchObject({ asked: true, pushed: decision === 'approved' });
      expect(outcome.ran).not.toContain(DECIDE_INCOMPLETE_REVIEW_TASK_ID);
      expect(outcome.state['incompleteReview']).toBeUndefined();
      expect(outcome.state).toMatchObject({
        pushDecision: 'ask',
        pushReason: REVIEW_REFUSED_GATE_REASON,
      });
    }
  });

  it('asks nothing and pushes nothing when the patch did not commit', () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      committed: false,
    });
    expect(outcome).toMatchObject({
      asked: false,
      pushed: false,
      ran: ['message-from', 'read-folder', 'resolve-repository', 'commit', 'commit-conflict'],
      state: {},
    });
  });

  it('pushes nothing from a folder that declares no push at all', () => {
    const outcome = publish({ pushApproval: 'no-prefix', review: 'approve', decision: 'approved' });
    expect(outcome.asked).toBe(false);
    expect(outcome.pushed).toBe(false);
    expect(outcome.ran).not.toContain('review-commit');
  });

  // The harness skips the gated branch on a decline; the push's own predicate
  // must refuse it too, in case a decline is ever recorded as an answer rather
  // than a skip — under every posture, `never` included, wherever it asks.
  for (const pushApproval of ['always', 'never', 'unless-unreviewed'] as const) {
    for (const scan of ['clean', 'unscanned', 'allowed'] as const) {
      for (const review of reviews) {
        const asked = publish({ pushApproval, review, decision: 'approved', scan }).asked;
        if (!asked) continue;
        it(`${pushApproval}, scan ${scan}, review ${review}: a decline read from the decision alone pushes nothing`, () => {
          const outcome = publish({
            pushApproval,
            review,
            decision: 'declined',
            scan,
            declineAs: 'answer',
          });
          expect(outcome.asked).toBe(true);
          expect(outcome.pushed).toBe(false);
          expect(outcome.ran).not.toContain('open-pr');
        });
      }
    }
  }

  it('reviews the range the scan read — everything the push would add — and waits for the review to end', () => {
    const review = taskOrThrow('review-commit');
    const template = review.inputTemplate;
    if (template === undefined) throw new Error('the review must carry a template');
    expect(review.inputBindings).toEqual({
      bindingId: { kind: 'run_input', path: 'bindingId' },
      from: { kind: 'task_output', taskId: 'commit', path: 'commit.pushBaseSha' },
      at: { kind: 'task_output', taskId: 'commit', path: 'commit.sha' },
      reviewHarness: { kind: 'run_input', path: 'reviewHarness' },
      depth: { kind: 'task_output', taskId: 'decide-review-depth', path: 'decision' },
      maxTurns: { kind: 'task_output', taskId: 'decide-review-depth', path: 'value' },
      findings: { kind: 'run_input', path: 'findings' },
      ...HANDED_CHECK_BINDINGS,
    });
    // The retry is handed exactly what the first review was.
    expect(taskOrThrow('retry-review').inputBindings).toEqual(review.inputBindings);
    expect(taskOrThrow('retry-review').inputTemplate).toEqual(template);
    // The scan reads `pushRange`; the review is handed its two ends.
    expect(taskOrThrow('scan-commit').inputBindings?.['range']).toEqual({
      kind: 'task_output',
      taskId: 'commit',
      path: 'commit.pushRange',
    });
    expect(COMMIT.pushRange).toBe(`${COMMIT.pushBaseSha}..${COMMIT.sha}`);
    const declared = new Set(Object.keys(review.inputBindings ?? {}));
    const start = substituteTemplateBinds(
      template,
      { bindingId: 'folder-1', from: COMMIT.pushBaseSha, at: COMMIT.sha, depth: 'standard' },
      declared,
    );
    // Named by its catalog entry, so a space workflow merely holding the slug
    // is refused rather than trusted to decide the approval.
    expect(WorkflowRunStartInputSchema.parse(start)).toMatchObject({
      slug: REVIEW_LOCAL_CHANGES.bundle.workflow.slug,
      catalogId: REVIEW_LOCAL_CHANGES.catalogId,
      inputs: {
        bindingId: 'folder-1',
        from: ORIGIN_BASE,
        at: HEAD,
        depth: 'standard',
      },
      wait: 'until_complete',
    });
    // The review's checkout stands on the commit it judges — the range's tip —
    // never on the folder's HEAD, which is where the commission started: the
    // commit lands on a branch nothing has checked out, so a checkout at the
    // folder's HEAD reads every changed file as it was before the change.
    const inputs = (start as { inputs: { from: string; at: string } }).inputs;
    expect(inputs.at).toBe(COMMIT.sha);
    expect(inputs.at).not.toBe(COMMIT.baseSha);
    // Two shas and no branch name: the range still names this commit after
    // the branch moves.
    expect(JSON.stringify(start)).not.toContain('aflow/x');
    // Every input it passes is one the review declares.
    const accepted = new Set(
      (REVIEW_LOCAL_CHANGES.bundle.workflow.runInputs ?? []).map((i) => i.id),
    );
    for (const key of Object.keys((start as { inputs: Record<string, unknown> }).inputs)) {
      expect(accepted).toContain(key);
    }
    // A second attempt would start a second review.
    expect(review.retryability).toBe('unsafe');
    expect(review.maxAttempts).toBe(1);
  });

  it('runs the review on the harness `reviewHarness` names, and on the review’s default without it', () => {
    const review = taskOrThrow('review-commit');
    const template = review.inputTemplate;
    if (template === undefined) throw new Error('the review must carry a template');
    const declared = new Set(Object.keys(review.inputBindings ?? {}));
    const ends = {
      bindingId: 'folder-1',
      from: COMMIT.pushBaseSha,
      at: COMMIT.sha,
      depth: 'standard',
    };

    const named = WorkflowRunStartInputSchema.parse(
      substituteTemplateBinds(template, { ...ends, reviewHarness: 'codex' }, declared),
    ) as { inputs: Record<string, unknown> };
    expect(named.inputs['harness']).toBe('codex');

    // Unset, nothing is passed, so the review picks its harness exactly as a
    // standalone review does.
    const unset = WorkflowRunStartInputSchema.parse(
      substituteTemplateBinds(template, ends, declared),
    ) as { inputs: Record<string, unknown> };
    expect(unset.inputs).not.toHaveProperty('harness');
    const { publicationCheck: _check, ...unsetInputs } = unset.inputs;
    expect(unsetInputs).toEqual({
      bindingId: 'folder-1',
      from: COMMIT.pushBaseSha,
      at: COMMIT.sha,
      depth: 'standard',
    });

    // Optional, accepted at the start, and held to what the review itself accepts.
    const runInput = (wf.runInputs ?? []).find((i) => i.id === 'reviewHarness');
    expect(runInput?.required).toBe(false);
    const reviewHarness = (REVIEW_LOCAL_CHANGES.bundle.workflow.runInputs ?? []).find(
      (i) => i.id === 'harness',
    );
    expect(runInput?.schema).toEqual(reviewHarness?.schema);
    expect(taskOrThrow('message-from').inputContract?.bindings['reviewHarness']?.schema).toEqual(
      runInput?.schema,
    );
    expect(runInput?.description).toContain('passed to the review as its `harness`');
  });

  it('forwards `reviewHarness` through a whole publication to the review it starts', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
      inputs: { reviewHarness: 'codex' },
    });
    expect(outcome.inputs.get('review-commit')).toMatchObject({ inputs: { harness: 'codex' } });

    const without = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
    });
    expect(
      (without.inputs.get('review-commit') as { inputs: Record<string, unknown> }).inputs,
    ).not.toHaveProperty('harness');
  });

  describe("the folder's checks, handed to the review so one commit is checked once", () => {
    /** The inputs the publication started its review with. */
    const reviewInputs = (outcome: Outcome) =>
      (outcome.inputs.get('review-commit') as { inputs: Record<string, unknown> }).inputs;
    const reviewed = (check: Check, recheck?: Check) =>
      publish({
        pushApproval: 'unless-unreviewed',
        review: 'approve',
        decision: 'approved',
        check,
        ...(recheck !== undefined ? { recheck } : {}),
      });
    const validCheck = new AjvCtor({ strict: false }).compile(PUBLICATION_CHECK_SCHEMA);

    /** The review those inputs start, its folder read failing and its harness approving. */
    function reviewRun(inputs: Record<string, unknown>) {
      return runSkillTasks(REVIEW_LOCAL_CHANGES.bundle.workflow.tasks, inputs, (taskId) =>
        taskId === 'read-ui'
          ? 'fail'
          : { result: { verdict: 'approve', summary: 'Clean.', findings: [] } },
      );
    }

    it('records the check against the commit it ran on, with the command, the outcome and the step lines', () => {
      const inputs = reviewInputs(reviewed('passed'));
      expect(inputs['publicationCheck']).toEqual({
        sha: HEAD,
        passed: true,
        checks: CHECK_ARGV,
        summary: '`node scripts/verify-commit.mjs` passed.',
        tail: 'ok   prettier (3 files) (1.2 s)\n',
        durationMs: 90_000,
        skippedListenerTests: null,
        failingGuard: null,
        skipped: null,
      });
      expect(validCheck(inputs['publicationCheck'])).toBe(true);
      // The review stands on the very commit the check ran on.
      expect(inputs['at']).toBe(HEAD);
      // The receipt is the push's, never the reviewer's.
      expect(JSON.stringify(inputs)).not.toContain(CHECK_RECEIPT.passed);
    });

    it('hands over the second run where the first lost tests to their time, never a mix of the two', () => {
      const check = reviewInputs(reviewed('test-timeouts', 'passed'))['publicationCheck'];
      expect(check).toMatchObject({
        sha: HEAD,
        passed: true,
        summary: '`node scripts/verify-commit.mjs` passed.',
        durationMs: 90_000,
      });
      expect(check).not.toHaveProperty('testTimeouts');
      expect(validCheck(check)).toBe(true);
    });

    it('starts a review of the same commit that reports the check and runs no suite of its own', () => {
      const run = reviewRun(reviewInputs(reviewed('passed')));
      expect(run.outputs.get(DECIDE_CHECKS_TASK_ID)).toMatchObject({ decision: CHECKS_REUSED });
      const brief = String(run.inputs.get('review')?.['task']);
      expect(brief).toContain(REVIEW_CHECKS_REUSED);
      expect(brief).not.toContain(REVIEW_SUITE_CHECKS);
    });

    it('hands over a folder that declares no checks as skipped, so the review runs its own', () => {
      const inputs = reviewInputs(reviewed('skipped'));
      expect(inputs['publicationCheck']).toMatchObject({ sha: HEAD, passed: true, skipped: true });
      const run = reviewRun(inputs);
      expect(run.outputs.get(DECIDE_CHECKS_TASK_ID)).toMatchObject({ decision: CHECKS_RUN });
      expect(String(run.inputs.get('review')?.['task'])).toContain(REVIEW_SUITE_CHECKS);
    });

    it('passes each field of the check that counts from both check tasks, the second first', () => {
      for (const field of [...HANDED_CHECK_FIELDS, 'clearedSha']) {
        for (const taskId of ['check-commit', 'recheck-commit']) {
          expect(Object.keys(taskOrThrow(taskId).outputProjection ?? {})).toContain(field);
          expect(Object.values(HANDED_CHECK_BINDINGS)).toContainEqual({
            kind: 'task_output',
            taskId,
            path: field,
          });
        }
      }
    });
  });

  it('says which case it is asking in, a line each, and where the verdict is', () => {
    const lines = (taskOrThrow('approve-push').pauseInstruction ?? '').split('\n');
    expect(lines).toContain(
      "- `always`: the folder's push approval asks before every push, and no review ran.",
    );
    // A review that could not finish never asks: no line names one.
    expect(lines.some((line) => line.startsWith('- `unless-unreviewed`, no findings:'))).toBe(
      false,
    );
    expect(lines.some((line) => line.startsWith('- `unless-unreviewed`, no result'))).toBe(false);
    const cancelled = lines.find((line) =>
      line.startsWith('- `unless-unreviewed`, the review cancelled:'),
    );
    expect(cancelled).toContain("a person cancelled this run's Local Code Review of `pushRange`");
    // No decision asks: the rounds rule makes one every time, and the line
    // over a blocker or a major names the task that made it.
    expect(lines.some((line) => /undecided/.test(line))).toBe(false);
    const severe = lines.find((line) =>
      line.startsWith('- `unless-unreviewed`, a blocker or a major among the findings:'),
    );
    expect(severe).toContain(`"${taskOrThrow('settle-after-review').name}" task`);
  });

  it('names the three postures and the default in its description, and why it is the default', () => {
    expect(HOST_PUSH_APPROVAL_DEFAULT).toBe('unless-unreviewed');
    for (const phrase of [
      '`always`',
      '`never`',
      '`unless-unreviewed`',
      'is `unless-unreviewed`, the default',
    ]) {
      expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(phrase);
    }
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      "Whatever the posture, the run scans every line the push would add, the headers and message of every commit it carries, and the pull request's title and summary for secrets before any of this, and a finding stops it with nothing pushed — which is what lets a review stand in for the operator.",
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      "Once the run asks, the operator's answer decides: a declined push pushes nothing, whatever the posture.",
    );
  });
});

describe('Publish Local Changes — the commit is scanned for secrets before anything leaves', () => {
  it('scans everything the push would add, from the base on origin to the commit, by two shas', () => {
    const scan = taskOrThrow('scan-commit');
    expect(scan.inputBindings).toEqual({
      bindingId: { kind: 'run_input', path: 'bindingId' },
      range: { kind: 'task_output', taskId: 'commit', path: 'commit.pushRange' },
      title: { kind: 'run_input', path: 'title' },
      retitle: { kind: 'run_input', path: 'retitle' },
      summary: { kind: 'run_input', path: 'summary' },
    });
    const template = scan.inputTemplate;
    if (template === undefined) throw new Error('the scan must carry a template');
    const declared = new Set(Object.keys(scan.inputBindings ?? {}));
    const input = substituteTemplateBinds(
      template,
      { bindingId: 'folder-1', range: COMMIT.pushRange, title: 'Fix it', summary: 'Why.' },
      declared,
    );
    expect(HostCommitScanInputSchema.parse(input)).toEqual({
      bindingId: 'folder-1',
      range: `${ORIGIN_BASE}..${HEAD}`,
      texts: { 'pull request title': 'Fix it', 'pull request summary': 'Why.' },
    });
    // The summary is optional: absent, it is not scanned as an empty text.
    const untitled = substituteTemplateBinds(
      template,
      { bindingId: 'folder-1', range: COMMIT.pushRange, title: 'Fix it' },
      declared,
    );
    expect(HostCommitScanInputSchema.parse(untitled)).toEqual({
      bindingId: 'folder-1',
      range: `${ORIGIN_BASE}..${HEAD}`,
      texts: { 'pull request title': 'Fix it' },
    });
    // A new title for an open pull request goes out with the push too.
    const retitled = substituteTemplateBinds(
      template,
      { bindingId: 'folder-1', range: COMMIT.pushRange, retitle: 'Renamed' },
      declared,
    );
    expect(HostCommitScanInputSchema.parse(retitled)).toEqual({
      bindingId: 'folder-1',
      range: `${ORIGIN_BASE}..${HEAD}`,
      texts: { 'pull request new title': 'Renamed' },
    });
    // A commit the checks did not clear is never scanned: nothing after them runs.
    expect(scan.when).toEqual({
      anyOf: [
        'tasks.check-commit.output.passed == true',
        'tasks.recheck-commit.output.passed == true',
      ],
      onMissingRef: 'skip',
    });
  });

  it('fails at the scan on a finding, rather than pausing on a resolution that could clear it', () => {
    const scan = taskOrThrow('scan-commit');
    // The unflagged range exists only when nothing was found, so a finding is
    // a projection that does not resolve; one attempt and no output contract
    // leave nothing to resume with, and the run fails there.
    expect(scan.outputProjection).toEqual({
      unflaggedRange: { path: 'unflaggedRange', onMissing: 'error' },
      clean: { path: 'clean', onMissing: 'error' },
      unscanned: { path: 'unscanned', onMissing: 'error' },
      allowed: { path: 'allowed', onMissing: 'error' },
      summary: { path: 'summary', onMissing: 'error' },
      receipt: { path: 'receipt', onMissing: 'error' },
    });
    if (scan.outputProjection === undefined) throw new Error('the scan must project');
    expect(projectTaskOutput(scan.outputProjection, scanResult('finding'), null).ok).toBe(false);
    expect(projectTaskOutput(scan.outputProjection, scanResult('unscanned'), null)).toEqual({
      ok: true,
      value: {
        unflaggedRange: COMMIT.pushRange,
        clean: false,
        unscanned: [{ file: 'bundle.js', reason: 'too-large' }],
        allowed: [],
        summary: 'No secret found in the lines read, but not every file was read.',
        receipt: RECEIPT.unscanned,
      },
    });
    expect(projectTaskOutput(scan.outputProjection, scanResult('allowed'), null)).toEqual({
      ok: true,
      value: {
        unflaggedRange: COMMIT.pushRange,
        clean: false,
        unscanned: [],
        allowed: [{ file: 'fixture.ts', line: 4, pattern: 'secret-assignment' }],
        summary: 'No secret found, apart from lines marked allowed.',
        receipt: RECEIPT.allowed,
      },
    });
    expect(scan.outputContract).toBeUndefined();
    expect(scan.maxAttempts).toBe(1);
    expect(scan.optional).toBeUndefined();
    const failure = scan.failureInstruction ?? '';
    expect(failure).toContain('named above by file, line and rule');
    expect(failure).toContain(
      "`<sha> (headers)` or `<sha> (message)` for a commit's headers or message",
    );
    expect(failure).toContain(
      '`pull request title`, `pull request new title` or `pull request summary`',
    );
    expect(failure).toContain('never by its value');
    expect(failure).toContain('The branch stayed on the machine and nothing was pushed.');
    expect(failure).toContain('publish it on a fresh branch');
  });

  for (const pushApproval of ['always', 'never', 'unless-unreviewed'] as const) {
    it(`${pushApproval}: a finding asks nothing, reviews nothing and pushes nothing`, () => {
      const outcome = publish({
        pushApproval,
        review: 'approve',
        decision: 'approved',
        scan: 'finding',
      });
      expect(outcome).toMatchObject({ asked: false, pushed: false });
      expect(outcome.ran).toContain('scan-commit');
      for (const task of ['review-commit', 'approve-push', 'push', 'open-pr']) {
        expect(outcome.ran, task).not.toContain(task);
      }
    });
  }

  it('scans after the commit and before the review, the approval and the push', () => {
    // A review a person cancelled asks, so the approval runs too.
    const { ran } = publish({
      pushApproval: 'unless-unreviewed',
      review: 'cancelled',
      decision: 'approved',
    });
    expect(ran.indexOf('commit')).toBeLessThan(ran.indexOf('scan-commit'));
    for (const later of ['review-commit', 'approve-push', 'push']) {
      expect(ran, later).toContain(later);
      expect(ran.indexOf('scan-commit'), later).toBeLessThan(ran.indexOf(later));
    }
  });

  const uncleared = {
    unscanned: 'a file the scan could not read',
    allowed: 'a line marked allowed',
  };
  for (const pushApproval of ['always', 'never', 'unless-unreviewed'] as const) {
    for (const scan of ['unscanned', 'allowed'] as const) {
      for (const decision of ['approved', 'declined'] as const) {
        it(`${pushApproval}: ${uncleared[scan]} asks, reviews nothing, and the operator ${decision}`, () => {
          const outcome = publish({ pushApproval, review: 'approve', decision, scan });
          expect(outcome.asked).toBe(true);
          expect(outcome.pushed).toBe(decision === 'approved');
          expect(outcome.ran.includes('open-pr')).toBe(decision === 'approved');
          expect(outcome.ran).not.toContain('review-commit');
          // The posture decides only whether to ask, and this range asks
          // whatever it is.
          expect(outcome.ran).not.toContain('read-push-approval');
        });
      }
    }
  }

  it('lets only a range the scan cleared skip the approval', () => {
    for (const pushApproval of ['never', 'unless-unreviewed'] as const) {
      expect(
        publish({ pushApproval, review: 'approve', decision: 'declined' }),
        pushApproval,
      ).toMatchObject({ asked: false, pushed: true });
      for (const scan of ['unscanned', 'allowed'] as const) {
        expect(
          publish({ pushApproval, review: 'approve', decision: 'declined', scan }),
          `${pushApproval}, ${scan}`,
        ).toMatchObject({ asked: true, pushed: false });
      }
    }
  });

  it('reads the posture only over a range the scan cleared, and the push follows a decision it asked for', () => {
    expect(taskOrThrow('read-push-approval').when).toEqual({
      expression: 'tasks.scan-commit.output.clean == true',
      onMissingRef: 'skip',
    });
    // The second line holds only where the approval did not ask: it asks on `ask` alone.
    expect(taskOrThrow('push').when).toEqual({
      anyOf: [
        "tasks.approve-push.output.decision == 'approved'",
        "tasks.decide-push.output.decision == 'push'",
      ],
      onMissingRef: 'skip',
    });
  });

  it('reviews only a range the scan cleared', () => {
    const cleared = [
      "tasks.read-push-approval.output.branchPolicy.pushApproval == 'unless-unreviewed'",
      'tasks.scan-commit.output.clean == true',
    ];
    expect(taskOrThrow('review-commit').when).toEqual({
      allOf: [...cleared, "tasks.decide-review-reuse.output.decision == 'review'"],
      onMissingRef: 'skip',
    });
    // Nor does it look for a review on record to reuse over any other range.
    expect(taskOrThrow('decide-review-reuse').when).toEqual({
      allOf: cleared,
      onMissingRef: 'skip',
    });
    expect(taskOrThrow('find-reviewed-head').when).toEqual({
      allOf: [...cleared, 'tasks.commit.output.commit.asItStands == true'],
      onMissingRef: 'skip',
    });
  });

  it('says on the approval what the scan read, and names the lines marked allowed and the files it could not read', () => {
    const instruction = taskOrThrow('approve-push').pauseInstruction ?? '';
    expect(instruction).toContain('nothing has left the machine');
    expect(instruction).toContain(
      'The scan read them for secrets and found none outside the lines and files listed below',
    );
    const lines = instruction.split('\n');
    const allowed = lines.find((l) => l.startsWith('- Lines marked allowed, whatever the posture'));
    expect(allowed).toContain('`allowed` names each by file, line and rule');
    expect(allowed).toContain('whoever wrote the change could have written');
    expect(allowed).toContain('no review ran');
    const unread = lines.find((l) => l.startsWith('- Files, messages or texts the scan could not'));
    expect(unread).toContain('`unscanned` names each and why');
    expect(unread).toContain('a Git LFS pointer, whose content the push uploads');
    expect(unread).toContain('no review ran');
    expect(instruction).toContain(
      "Declining leaves the branch local whatever the folder's push approval says",
    );
    expect(instruction.length).toBeLessThanOrEqual(PAUSE_INSTRUCTION_MAX_CHARS);
    // The lines themselves are shown with the approval, as the scan reported them.
    expect(taskOrThrow('approve-push').actionPreview?.inputBindings?.['allowed']).toEqual({
      kind: 'task_output',
      taskId: 'scan-commit',
      path: 'allowed',
    });
  });

  it('reports a finding by file, line and rule, and never asks for the value', () => {
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'report each place and rule it names — never ask for or repeat the value',
    );
  });
});

describe("Publish Local Changes — the push checks origin's base and URL in its own step", () => {
  it('hands the push the base the commit measured against and the scan of the range it read', () => {
    const push = taskOrThrow('push');
    expect(push.inputBindings?.['base']).toEqual(taskOrThrow('commit').inputBindings?.['base']);
    // The scan read the range the commit reported, and its receipt is what the
    // push carries; the executor measures the base the range starts from itself.
    expect(taskOrThrow('scan-commit').inputBindings?.['range']).toEqual({
      kind: 'task_output',
      taskId: 'commit',
      path: 'commit.pushRange',
    });
    const template = push.inputTemplate;
    if (template === undefined) throw new Error('the push must carry a template');
    const input = HostProcessExecInputSchema.parse(
      substituteTemplateBinds(
        template,
        {
          bindingId: 'folder-1',
          refspec: COMMIT.pushRefspec,
          base: 'main',
          receipt: RECEIPT.unscanned,
          checkReceipt: CHECK_RECEIPT.passed,
        },
        new Set(Object.keys(push.inputBindings ?? {})),
      ),
    );
    expect(input.pushBase).toBe('main');
    expect(input.scan).toEqual({ receipt: RECEIPT.unscanned });
    expect(input.check).toEqual({ receipt: CHECK_RECEIPT.passed });
    expect(push.maxAttempts).toBe(1);
    expect(push.optional).toBeUndefined();
  });

  it('carries the push call as the approval\u2019s approvedCall, so the decision mints its grant', () => {
    const preview = taskOrThrow('approve-push').actionPreview;
    const push = taskOrThrow('push');
    expect(preview?.op).toBe(push.operation);
    // The three fields the grant's hash covers are bound exactly as the push binds them.
    for (const field of ['bindingId', 'refspec', 'receipt'] as const) {
      expect(preview?.inputBindings?.[field], field).toEqual(push.inputBindings?.[field]);
    }
    const asked = publish({ pushApproval: 'never', review: 'approve', decision: 'approved' });
    expect(asked.pushed).toBe(true);
  });

  for (const scan of ['unscanned', 'allowed'] as const) {
    it(`${scan}: the operator's approval is what lets the push through, and a decline mints nothing`, () => {
      const approved = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        scan,
      });
      expect(approved).toMatchObject({ asked: true, pushed: true });
      for (const declineAs of ['skip', 'answer'] as const) {
        const declined = publish({
          pushApproval: 'never',
          review: 'approve',
          decision: 'declined',
          declineAs,
          scan,
        });
        expect(declined.pushed, declineAs).toBe(false);
      }
    });

    it(`${scan}: an approval recorded for another scan pushes nothing`, () => {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        scan,
        approvalOf: RECEIPT.clean,
      });
      expect(outcome.asked).toBe(true);
      expect(outcome.ran).toContain('push');
      expect(outcome.pushed).toBe(false);
    });
  }

  it('runs no separate base check a moving base could slip past', () => {
    expect(wf.tasks.some((task) => task.operation === 'host.commit.check_base')).toBe(false);
    for (const pushApproval of ['always', 'never', 'unless-unreviewed'] as const) {
      const { ran } = publish({ pushApproval, review: 'approve', decision: 'approved' });
      // The review read back follows the push, where a review ran, and gates nothing.
      expect(ran.filter((id) => id !== 'read-review').slice(-3)).toEqual([
        'push',
        'find-pr',
        'open-pr',
      ]);
    }
  });

  for (const pushApproval of ['always', 'never', 'unless-unreviewed'] as const) {
    it(`${pushApproval}: a base that moved on since the scan is scanned again by the push, which goes ahead`, () => {
      const outcome = publish({
        pushApproval,
        review: 'approve',
        decision: 'approved',
        baseMoved: 'cleanly',
      });
      expect(outcome.ran.filter((id) => id !== 'read-review').slice(-3)).toEqual([
        'push',
        'find-pr',
        'open-pr',
      ]);
      expect(outcome.pushed).toBe(true);
      // One more scan, in the push's own step: no second scan task, and no round.
      expect(outcome.ran.filter((id) => id === 'scan-commit')).toHaveLength(1);
    });

    it(`${pushApproval}: a moved base the commit conflicts with pushes nothing and opens no pull request`, () => {
      const outcome = publish({
        pushApproval,
        review: 'approve',
        decision: 'approved',
        baseMoved: 'conflicting',
      });
      expect(outcome.ran).toContain('push');
      expect(outcome.pushed).toBe(false);
      expect(outcome.ran).not.toContain('open-pr');
    });
  }

  it('says on failure that nothing was pushed, why, and names the remedy for each refusal', () => {
    const failure = taskOrThrow('push').failureInstruction ?? '';
    expect(failure).toContain('Nothing was pushed, and the commit is still on its branch');
    // A move the commit conflicts with: the merge round, by name.
    expect(failure).toContain('no longer merges cleanly');
    expect(failure).toContain('the remedy is the merge round');
    expect(failure).toContain('`mergeFrom: origin/<base>`');
    // Every other refusal leaves the commit to be published as it stands, never stranded.
    expect(failure).toContain('pushes somewhere other than where it fetches from');
    expect(failure).toContain('publish this branch as it stands');
    expect(failure).toContain('no approval of this push is on record');
    expect(failure).not.toContain('fresh branch');
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'A refused push leaves the commit on its branch: report its message and the remedy the run names.',
    );
  });

  it('names, for a refusal the commit survives, the publication as it stands and the exact inputs it takes', () => {
    const failure = taskOrThrow('push').failureInstruction ?? '';
    // A check receipt lost to an executor restart is one such refusal.
    expect(failure).toContain('the executor restarted since the checks');
    expect(failure).toContain(PUBLISH_AS_IT_STANDS);
    expect(failure).toContain("Never publish the commission's patch again");

    const declared = new Set((wf.runInputs ?? []).map((input) => input.id));
    const carried = ['bindingId', 'owner', 'repo', 'base', 'round', 'findings'];
    const left = ['patchRef', 'patch', 'mergeFrom', 'commitMessage'];
    for (const id of [...carried, ...left, 'branch', 'baseSha']) {
      expect(declared.has(id), id).toBe(true);
      expect(PUBLISH_AS_IT_STANDS, id).toContain(`\`${id}\``);
    }
    expect(PUBLISH_AS_IT_STANDS).toContain(
      "`baseSha` the `commit.sha` this run's commit task reported",
    );
    expect(PUBLISH_AS_IT_STANDS).toContain(
      'no `patchRef`, `patch`, `mergeFrom` or `commitMessage`',
    );

    // The path exists: a run whose push was refused, followed by the run the text names.
    const refused = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
      baseMoved: 'conflicting',
    });
    expect(refused.pushed).toBe(false);
    const madeSha = readOutput(refused.outputs, 'commit', 'commit.sha');
    expect(madeSha).toBe(HEAD);
    // The same folder, repository and base as the refused run, which the scenario carries.
    const again = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
      asItStands: true,
      inputs: { branch: 'aflow/x', baseSha: madeSha },
    });
    expect((again.inputs.get('commit') ?? {})['commit']).toEqual({
      branch: 'aflow/x',
      baseSha: HEAD,
      pushBase: 'main',
      pushAreas: REVIEW_DEPTH_AREAS,
    });
    for (const task of ['check-commit', 'scan-commit', 'review-commit', 'push']) {
      expect(again.statuses.get(task), task).toBe('succeeded');
    }
    expect(again.pushed).toBe(true);
  });
});

describe('Publish Local Changes — a branch is published as it stands', () => {
  it('takes no change: neither patch input, no merge and no commit message', () => {
    const runInput = (id: string) => (wf.runInputs ?? []).find((i) => i.id === id);
    for (const id of ['patchRef', 'patch', 'mergeFrom', 'commitMessage']) {
      expect(runInput(id)?.required, id).toBe(false);
    }
    expect(runInput('patchRef')?.description).toContain(
      'Omit both, `mergeFrom` and `commitMessage` to publish `branch` as it stands',
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain('A branch as it stands:');
  });

  it('runs check, scan, review and push on the branch head, with no patch input', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
      asItStands: true,
    });
    expect(outcome.ran).toEqual([
      'message-from',
      'read-folder',
      'resolve-repository',
      'commit',
      'check-commit',
      'scan-commit',
      'read-repository',
      'read-push-approval',
      'decide-required-depth',
      'find-reviewed-head',
      'find-reviewed-range',
      'decide-review-reuse',
      'decide-review-depth',
      'review-commit',
      'grade-findings',
      'decide-review-finished',
      'rule-after-review',
      'settle-after-review',
      'claim-override',
      'verify-override',
      'describe-pr',
      'decide-push',
      'push',
      'find-pr',
      'read-review',
      'open-pr',
    ]);
    expect(outcome.pushed).toBe(true);
    expect(outcome.asked).toBe(false);
    // No approving review is on record for the head, so it is reviewed as a new commit is.
    expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
      decision: 'review',
      reason: NO_RECORD_REASON,
    });
    expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
    expect(outcome.state['reviewReusedFrom']).toBeUndefined();
    // Nothing is committed, so no message is derived: the head keeps its own.
    expect(outcome.outputs.get('message-from')?.['decision']).toBe('as_it_stands');

    // The commit is asked for the head as it stands, and the operation takes it so.
    const commit = outcome.inputs.get('commit') ?? {};
    expect(commit).not.toHaveProperty('patchRef');
    expect(commit).not.toHaveProperty('patch');
    expect(commit['commit']).toEqual({
      branch: 'aflow/x',
      baseSha: STRANDED,
      pushBase: 'main',
      pushAreas: REVIEW_DEPTH_AREAS,
    });
    expect(HostFilePatchInputSchema.safeParse(commit).success).toBe(true);

    // Everything after it reads that head, measured against where `origin`'s base is.
    expect(outcome.inputs.get('check-commit')).toMatchObject({ sha: STRANDED, base: ORIGIN_BASE });
    expect(outcome.inputs.get('scan-commit')).toMatchObject({
      range: `${ORIGIN_BASE}..${STRANDED}`,
    });
    expect(outcome.inputs.get('review-commit')).toMatchObject({
      inputs: { from: ORIGIN_BASE, at: STRANDED },
    });
    expect((outcome.inputs.get('push')?.['command'] as string[] | undefined)?.at(-1)).toBe(
      `${STRANDED}:refs/heads/aflow/x`,
    );
    expect(outcome.inputs.get('describe-pr')).toMatchObject({
      range: `${ORIGIN_BASE}..${STRANDED}`,
    });
  });

  it('publishes a committed branch that moved on from `baseSha` at its head, as it stands, with no new commit', () => {
    // The base a refused publication's patch was made against: the branch
    // has since gained that publication's commit, which is what goes.
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
      asItStands: true,
      inputs: { baseSha: HEAD },
    });
    expect(outcome.pushed).toBe(true);
    for (const task of ['commit', 'check-commit', 'scan-commit', 'review-commit', 'push']) {
      expect(outcome.statuses.get(task), task).toBe('succeeded');
    }

    // Asked with no change and no message, which the operation reads as nothing to make.
    const asked = outcome.inputs.get('commit') ?? {};
    expect(asked['commit']).toEqual({
      branch: 'aflow/x',
      baseSha: HEAD,
      pushBase: 'main',
      pushAreas: REVIEW_DEPTH_AREAS,
    });
    expect(asked).not.toHaveProperty('patchRef');
    expect(asked).not.toHaveProperty('patch');
    expect(HostFilePatchInputSchema.safeParse(asked).success).toBe(true);
    expect(outcome.outputs.get('commit')).toMatchObject({
      filesChanged: 0,
      commit: { sha: STRANDED, asItStands: true },
    });
    expect(
      wf.tasks.filter((task) => task.operation === 'host.file.patch').map((t) => t.taskId),
    ).toEqual(['commit']);

    // Every later task reads the head the branch stands at, not the sha it was named by.
    expect(outcome.inputs.get('check-commit')).toMatchObject({ sha: STRANDED, base: ORIGIN_BASE });
    expect(outcome.inputs.get('scan-commit')).toMatchObject({
      range: `${ORIGIN_BASE}..${STRANDED}`,
    });
    expect(outcome.inputs.get('review-commit')).toMatchObject({
      inputs: { from: ORIGIN_BASE, at: STRANDED },
    });
    expect((outcome.inputs.get('push')?.['command'] as string[] | undefined)?.at(-1)).toBe(
      `${STRANDED}:refs/heads/aflow/x`,
    );
  });

  describe('the approving review on record for the head', () => {
    const APPROVED_HEAD: ReviewOnRecord = {
      publicationRunId: ON_RECORD_PUBLICATION,
      reviewRunId: ON_RECORD_REVIEW_RUN,
      at: STRANDED,
      verdict: 'approve',
    };
    const asItStands = (reviewsOnRecord: readonly ReviewOnRecord[]) =>
      publish({
        pushApproval: 'unless-unreviewed',
        review: 'approve',
        // Declined, so a run that asked would push nothing.
        decision: 'declined',
        asItStands: true,
        reviewsOnRecord,
      });

    it('is reused: no review runs, the record points at its review run, and the push goes without asking', () => {
      const outcome = asItStands([APPROVED_HEAD]);
      for (const task of ['find-reviewed-head', 'reuse-review', 'decide-review-reuse']) {
        expect(outcome.statuses.get(task), task).toBe('succeeded');
      }
      for (const task of ['decide-review-depth', 'review-commit', 'retry-review']) {
        expect(outcome.statuses.get(task), task).toBe('skipped');
      }
      expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
        decision: 'reuse',
        reason: REUSE_REASON,
      });

      // The record is the earlier review's, whole, with the original review run's id.
      expect(outcome.outputs.get('reuse-review')).toEqual({
        ...recordedReview(APPROVED_HEAD),
        reusedFrom: ON_RECORD_PUBLICATION,
      });
      expect(outcome.state['reviewRunId']).toBe(ON_RECORD_REVIEW_RUN);
      expect(outcome.state['reviewReusedFrom']).toBe(ON_RECORD_PUBLICATION);
      expect(outcome.inputs.get('read-review')).toMatchObject({ runId: ON_RECORD_REVIEW_RUN });
      expect(outcome.state['verdict']).toBe('approve');

      // The decision after it is the one an approving review of this head takes.
      for (const task of ['grade-findings', 'rule-after-review', 'settle-after-review']) {
        expect(outcome.statuses.get(task), task).toBe('succeeded');
      }
      expect(outcome.inputs.get('rule-after-review')).toMatchObject({
        state: { verdict: 'approve', severest: 'none' },
      });
      expect(outcome.state['afterReview']).toBe('publish_as_is');
      expect(outcome.outputs.get('decide-push')?.['decision']).toBe('push');
      expect(outcome.asked).toBe(false);
      expect(outcome.pushed).toBe(true);
      expect(outcome.inputs.get('describe-pr')).toMatchObject({
        review: { verdict: 'approve', outcome: 'completed' },
      });
    });

    it('is looked for by the exact range, the head sha, an approving verdict, this folder and a satisfying depth, among this branch’s publications', () => {
      const outcome = asItStands([APPROVED_HEAD]);
      expect(PUBLICATION_SLUG).toBe(PUBLISH_LOCAL_CHANGES.bundle.workflow.slug);
      expect(taskOrThrow('find-reviewed-head').inputBindings).toMatchObject({
        bindingId: { kind: 'run_input', path: 'bindingId' },
      });
      expect(WorkflowRunListInputSchema.parse(outcome.inputs.get('find-reviewed-head'))).toEqual({
        slug: PUBLISH_LOCAL_CHANGES.bundle.workflow.slug,
        input: [
          { field: 'branch', equals: 'aflow/x' },
          { field: 'bindingId', equals: RUN_INPUTS['bindingId'] },
        ],
        succeeded: [
          { taskId: 'review-commit', output: { path: 'reviewed.at', equals: STRANDED } },
          { taskId: 'review-commit', output: { path: 'reviewed.from', equals: ORIGIN_BASE } },
          { taskId: 'review-commit', output: { path: 'verdict', equals: 'approve' } },
          {
            taskId: 'review-commit',
            output: {
              paths: ['reviewed.depth', 'reviewed.maxTurns'],
              oneOf: [
                ['standard', null],
                ['deep', null],
                [null, null],
              ],
            },
          },
        ],
        status: ['completed', 'failed', 'cancelled'],
        limit: 1,
      });
      expect(outcome.inputs.get('reuse-review')).toEqual({
        runId: ON_RECORD_PUBLICATION,
        compact: true,
        taskOutput: 'review-commit',
      });
    });

    it('is never a nearby commit’s: an approval of the head’s parent leaves the head reviewed', () => {
      const outcome = asItStands([{ ...APPROVED_HEAD, at: HEAD }]);
      expect(outcome.statuses.get('reuse-review')).toBe('skipped');
      expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
        decision: 'review',
        reason: NO_RECORD_REASON,
      });
      expect(outcome.statuses.get('review-commit')).toBe('succeeded');
      expect(outcome.inputs.get('review-commit')).toMatchObject({
        inputs: { from: ORIGIN_BASE, at: STRANDED },
      });
      expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
      expect(outcome.state['reviewReusedFrom']).toBeUndefined();
      expect(outcome.pushed).toBe(true);
    });

    it('is never an approval of another range: the head’s sha with another base leaves the head reviewed', () => {
      const outcome = asItStands([{ ...APPROVED_HEAD, from: HEAD }]);
      expect(outcome.statuses.get('reuse-review')).toBe('skipped');
      expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
        decision: 'review',
        reason: NO_RECORD_REASON,
      });
      expect(outcome.statuses.get('review-commit')).toBe('succeeded');
      expect(outcome.inputs.get('review-commit')).toMatchObject({
        inputs: { from: ORIGIN_BASE, at: STRANDED },
      });
      expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
      expect(outcome.state['reviewReusedFrom']).toBeUndefined();
    });

    const REVIEW_CHAIN = [
      'decide-review-depth',
      'review-commit',
      'grade-findings',
      'rule-after-review',
      'settle-after-review',
    ];

    /** The chain ran through a fresh review of the head, and no record stood in for it. */
    const expectHeadReviewed = (outcome: Outcome) => {
      for (const task of REVIEW_CHAIN) {
        expect(outcome.statuses.get(task), task).toBe('succeeded');
      }
      expect(outcome.statuses.get('reuse-review')).toBe('skipped');
      expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
        decision: 'review',
        reason: NO_RECORD_REASON,
      });
      expect(outcome.inputs.get('review-commit')).toMatchObject({
        inputs: { from: ORIGIN_BASE, at: STRANDED },
      });
      expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
      expect(outcome.state['reviewReusedFrom']).toBeUndefined();
      expect(outcome.state['afterReview']).toBe('publish_as_is');
      expect(outcome.asked).toBe(false);
      expect(outcome.pushed).toBe(true);
    };

    it('is absent from an empty ledger: the head runs the review chain through settle-after-review', () => {
      const outcome = asItStands([]);
      expect(outcome.statuses.get('find-reviewed-head')).toBe('succeeded');
      expect(outcome.outputs.get('find-reviewed-head')).toMatchObject({ runs: [] });
      expectHeadReviewed(outcome);
    });

    it('is absent where the ledger read fails: the head runs the review chain through settle-after-review', () => {
      const outcome = publish({
        pushApproval: 'unless-unreviewed',
        review: 'approve',
        decision: 'declined',
        asItStands: true,
        reviewsOnRecord: [APPROVED_HEAD],
        ledgerReadFails: true,
      });
      expect(outcome.statuses.get('find-reviewed-head')).toBe('failed');
      expectHeadReviewed(outcome);
    });

    it('is absent while the guard holds — unless-unreviewed and a cleared scan — and the review still runs', () => {
      const outcome = asItStands([]);
      // Both conditions of the shared guard hold on this run.
      expect(outcome.outputs.get('read-push-approval')).toMatchObject({
        branchPolicy: { pushApproval: 'unless-unreviewed' },
      });
      expect(outcome.outputs.get('scan-commit')?.['clean']).toBe(true);
      expect(outcome.outputs.get('commit')).toMatchObject({ commit: { asItStands: true } });
      // The guard runs the chain on them: each task's own predicate passes.
      for (const task of ['decide-review-reuse', 'decide-review-depth', 'review-commit']) {
        expect(
          evaluateWhen(taskOrThrow(task).when!, {
            statuses: outcome.statuses,
            outputs: outcome.outputs,
          }).outcome,
          task,
        ).toBe('pass');
      }
      expectHeadReviewed(outcome);
    });

    it('is not a review of the head that did not approve it: the head is reviewed again', () => {
      const outcome = asItStands([{ ...APPROVED_HEAD, verdict: 'request_changes' }]);
      expect(outcome.statuses.get('reuse-review')).toBe('skipped');
      expect(outcome.statuses.get('review-commit')).toBe('succeeded');
      expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
    });

    it('takes a blocker or a major among the reused findings as any review’s: the branch stays local', () => {
      const major: Finding = {
        severity: 'major',
        file: 'src/lock.ts',
        line: 9,
        claim: 'The lock is never released on the error path.',
        evidence: 'The catch returns before release().',
      };
      const outcome = asItStands([{ ...APPROVED_HEAD, findings: [major] }]);
      expect(outcome.outputs.get('decide-review-reuse')?.['decision']).toBe('reuse');
      expect(outcome.statuses.get('review-commit')).toBe('skipped');
      expect(outcome.state['afterReview']).toBe('fix_before_merge');
      expect(outcome.outputs.get('decide-push')?.['decision']).toBe('keep_local');
      expect(outcome.outputs.get('decide-push')?.['fixRound']).toBe(FIX_ROUND_WANTED);
      expect(outcome.pushed).toBe(false);
      // A fix round is briefed from the review run that found the major.
      expect(outcome.state['reviewRunId']).toBe(ON_RECORD_REVIEW_RUN);
    });

    it('is never looked for where the publication carries a commit of its own: that commit is reviewed', () => {
      const outcome = publish({
        pushApproval: 'unless-unreviewed',
        review: 'approve',
        decision: 'declined',
        reviewsOnRecord: [{ ...APPROVED_HEAD, at: HEAD }],
      });
      expect(outcome.statuses.get('find-reviewed-head')).toBe('skipped');
      expect(outcome.statuses.get('reuse-review')).toBe('skipped');
      expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
        decision: 'review',
        reason: NEW_COMMIT_REASON,
      });
      expect(outcome.statuses.get('review-commit')).toBe('succeeded');
      expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
    });

    it('compares the range the record reviewed with the head’s again, whatever the list returned', () => {
      const decide = (state: Record<string, unknown>) =>
        decideByRules({
          state,
          rules: [...REVIEW_REUSE_RULES],
          otherwise: REVIEW_REUSE_OTHERWISE,
        }).decision;
      const exact = {
        asItStands: true,
        head: STRANDED,
        base: ORIGIN_BASE,
        verdict: 'approve',
        reviewRunId: ON_RECORD_REVIEW_RUN,
        reviewedAt: STRANDED,
        reviewedFrom: ORIGIN_BASE,
      };
      expect(decide(exact)).toBe('reuse');
      expect(decide({ ...exact, reviewedAt: HEAD })).toBe('review');
      // The head's own sha over another range is not the review this run would run.
      expect(decide({ ...exact, reviewedFrom: HEAD })).toBe('review');
      expect(decide({ ...exact, reviewedFrom: null })).toBe('review');
      expect(decide({ ...exact, base: null })).toBe('review');
      expect(decide({ ...exact, reviewedAt: STRANDED.slice(0, 12) })).toBe('review');
      expect(decide({ ...exact, verdict: 'comment' })).toBe('review');
      expect(decide({ ...exact, reviewRunId: null })).toBe('review');
      expect(decide({ ...exact, asItStands: undefined })).toBe('review');
      expect(decide({ asItStands: true, head: STRANDED })).toBe('review');
    });

    it('is the record the shepherd’s merge gate reads for the head the publication pushed', () => {
      const reads = LOCAL_PR_SHEPHERD.bundle.workflow.tasks;
      const reusedRead = reads.find((task) => task.taskId === 'read-publication-reused-review');
      expect(reusedRead?.inputTemplate).toMatchObject({ taskOutput: 'reuse-review' });
      const ownRead = reads.find((task) => task.taskId === 'read-publication-review');
      expect(ownRead?.inputTemplate).toMatchObject({ taskOutput: 'review-commit' });
      // The fields the merge rules read are ones the reused record must hold.
      const contract = taskOrThrow('reuse-review').outputContract?.schema as {
        required: string[];
      };
      expect(contract.required).toEqual(
        expect.arrayContaining(['verdict', 'reviewed', 'reviewRunId', 'reusedFrom']),
      );
    });
  });

  describe('the approving Local Code Review run of the range, whoever started it', () => {
    /** Approved the head's own sha, started from the base this run's review would read from. */
    const STANDALONE: ReviewRunOnRecord = {
      runId: STANDALONE_REVIEW_RUN,
      from: ORIGIN_BASE,
      baseSha: STRANDED,
      verdict: 'approve',
    };
    /** Only what an agent may sign: the folder, the branch and its head — no round, summary, findings or override. */
    const AGENT_SIGNED = ['round', 'summary', 'findings', 'override'];
    const headAtBaseSha = (reviewRunsOnRecord: readonly ReviewRunOnRecord[]) =>
      publish({
        pushApproval: 'unless-unreviewed',
        review: 'approve',
        // Declined, so a run that asked would push nothing.
        decision: 'declined',
        asItStands: true,
        reviewRunsOnRecord,
      });

    it('is reused for a head that equals `baseSha`, with none of round, summary, findings or an override passed', () => {
      for (const input of AGENT_SIGNED)
        expect(AS_IT_STANDS_INPUTS, input).not.toHaveProperty(input);
      const outcome = headAtBaseSha([STANDALONE]);
      // The branch's head is the sha the caller named: nothing was committed on it.
      expect(outcome.outputs.get('commit')).toMatchObject({
        filesChanged: 0,
        commit: { sha: AS_IT_STANDS_INPUTS['baseSha'], asItStands: true },
      });
      expect(outcome.inputs.get('commit')).not.toHaveProperty('patchRef');
      expect(outcome.inputs.get('commit')).not.toHaveProperty('patch');
      expect(outcome.inputs.get('commit')?.['commit']).not.toHaveProperty('message');

      expect(WorkflowRunListInputSchema.parse(outcome.inputs.get('find-reviewed-range'))).toEqual({
        slug: REVIEW_LOCAL_CHANGES.bundle.workflow.slug,
        input: [
          { field: 'from', equals: ORIGIN_BASE },
          { field: 'bindingId', equals: RUN_INPUTS['bindingId'] },
          {
            fields: ['depth', 'maxTurns'],
            oneOf: [
              ['standard', null],
              ['deep', null],
              [null, null],
            ],
          },
        ],
        succeeded: [
          { taskId: REVIEW_SKILL_TASK_ID, output: { path: 'baseSha', equals: STRANDED } },
          { taskId: REVIEW_SKILL_TASK_ID, output: { path: 'result.verdict', equals: 'approve' } },
        ],
        status: ['completed'],
        limit: 1,
      });
      expect(outcome.statuses.get('reuse-review')).toBe('skipped');
      expect(outcome.outputs.get('reuse-range-review')).toEqual({
        verdict: 'approve',
        reviewSummary: 'Read the range through.',
        findings: [],
        outcome: 'completed',
        reviewRunId: STANDALONE_REVIEW_RUN,
        reviewedAt: STRANDED,
      });
      expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
        decision: 'reuse',
        reason: RANGE_REUSE_REASON,
      });
      for (const task of ['decide-review-depth', 'review-commit', 'retry-review']) {
        expect(outcome.statuses.get(task), task).toBe('skipped');
      }
      expect(outcome.state['reviewRunId']).toBe(STANDALONE_REVIEW_RUN);
      expect(outcome.state['reviewReusedFrom']).toBeUndefined();
      expect(outcome.state['verdict']).toBe('approve');
      expect(outcome.state['afterReview']).toBe('publish_as_is');
      expect(outcome.state['pushBaseSha']).toBe(ORIGIN_BASE);
      // The shepherd pins its own find of a review run of this range by these two.
      expect(outcome.state['pushBindingId']).toBe('hb_app');
      expect(outcome.state['rangeReviewDepthBudgets']).toEqual([
        ['standard', null],
        ['deep', null],
        [null, null],
      ]);
      expect(outcome.outputs.get('decide-push')?.['decision']).toBe('push');
      expect(outcome.asked).toBe(false);
      expect(outcome.pushed).toBe(true);
      // The scan's receipt still goes with the push: only the review was taken from the record.
      expect(outcome.statuses.get('scan-commit')).toBe('succeeded');
      expect(outcome.inputs.get('push')).toMatchObject({
        scan: { receipt: outcome.outputs.get('scan-commit')?.['receipt'] },
      });
    });

    it('stands behind a publication’s own record of the head, which is read first', () => {
      const outcome = publish({
        pushApproval: 'unless-unreviewed',
        review: 'approve',
        decision: 'declined',
        asItStands: true,
        reviewsOnRecord: [
          {
            publicationRunId: ON_RECORD_PUBLICATION,
            reviewRunId: ON_RECORD_REVIEW_RUN,
            at: STRANDED,
            verdict: 'approve',
          },
        ],
        reviewRunsOnRecord: [STANDALONE],
      });
      expect(outcome.statuses.get('reuse-review')).toBe('succeeded');
      expect(outcome.statuses.get('reuse-range-review')).toBe('skipped');
      expect(outcome.outputs.get('decide-review-reuse')?.['reason']).toBe(REUSE_REASON);
      expect(outcome.state['reviewRunId']).toBe(ON_RECORD_REVIEW_RUN);
    });

    it.each([
      ["of another connected folder's checkout", { bindingId: 'folder-2' }],
      ['shallower than the `standard` this publication requires', { depth: 'brief' }],
    ])(
      'is reused past a publication’s own record of the head %s, which is not found',
      (_why, differs) => {
        const outcome = publish({
          pushApproval: 'unless-unreviewed',
          review: 'approve',
          decision: 'declined',
          asItStands: true,
          reviewsOnRecord: [
            {
              publicationRunId: ON_RECORD_PUBLICATION,
              reviewRunId: ON_RECORD_REVIEW_RUN,
              at: STRANDED,
              verdict: 'approve',
              ...differs,
            },
          ],
          reviewRunsOnRecord: [STANDALONE],
        });
        expect(outcome.outputs.get('find-reviewed-head')).toMatchObject({ runs: [] });
        expect(outcome.statuses.get('reuse-review')).toBe('skipped');
        expect(outcome.statuses.get('reuse-range-review')).toBe('succeeded');
        expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
          decision: 'reuse',
          reason: RANGE_REUSE_REASON,
        });
        expect(outcome.statuses.get('review-commit')).toBe('skipped');
        expect(outcome.state['reviewRunId']).toBe(STANDALONE_REVIEW_RUN);
        expect(outcome.state['reviewReusedFrom']).toBeUndefined();
        expect(outcome.pushed).toBe(true);
      },
    );

    it.each([
      ['of a head that has since moved', { baseSha: HEAD }],
      ['from another base', { from: HEAD }],
      ['that did not approve', { verdict: 'request_changes' }],
      ['whose run did not complete', { status: 'failed' as const }],
      ["of another connected folder's checkout", { bindingId: 'folder-2' }],
      ['shallower than the `standard` this publication requires', { depth: 'brief' }],
    ])('is never a review run %s: the head is reviewed again', (_why, differs) => {
      const outcome = headAtBaseSha([{ ...STANDALONE, ...differs }]);
      expect(outcome.outputs.get('find-reviewed-range')).toMatchObject({ runs: [] });
      expect(outcome.statuses.get('reuse-range-review')).toBe('skipped');
      expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
        decision: 'review',
        reason: NO_RECORD_REASON,
      });
      expect(outcome.statuses.get('review-commit')).toBe('succeeded');
      expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
    });

    it('is looked for only on the folder this publication was started on, past a newer review of another folder', () => {
      expect(taskOrThrow('find-reviewed-range').inputBindings).toMatchObject({
        bindingId: { kind: 'run_input', path: 'bindingId' },
      });
      const otherFolder = { ...STANDALONE, runId: OTHER_REVIEW_RUN, bindingId: 'folder-2' };
      const outcome = headAtBaseSha([otherFolder, STANDALONE]);
      expect(outcome.outputs.get('find-reviewed-range')).toMatchObject({
        runs: [{ id: STANDALONE_REVIEW_RUN }],
      });
      expect(outcome.outputs.get('decide-review-reuse')?.['decision']).toBe('reuse');
      expect(outcome.state['reviewRunId']).toBe(STANDALONE_REVIEW_RUN);
    });

    it('takes a review at a deeper depth than required, or one started without a depth where `standard` is required', () => {
      for (const depth of ['deep', null]) {
        const outcome = headAtBaseSha([{ ...STANDALONE, depth }]);
        expect(outcome.outputs.get('decide-review-reuse')?.['decision'], String(depth)).toBe(
          'reuse',
        );
      }
    });

    describe('where a review was started with a turn budget', () => {
      /** A publication's own record of the head, which the range lookup stands behind. */
      const recordOfHead = (differs: Partial<ReviewOnRecord>): ReviewOnRecord => ({
        publicationRunId: ON_RECORD_PUBLICATION,
        reviewRunId: ON_RECORD_REVIEW_RUN,
        at: STRANDED,
        verdict: 'approve',
        ...differs,
      });
      const briefHead = (
        reviewRunsOnRecord: readonly ReviewRunOnRecord[],
        reviewsOnRecord: readonly ReviewOnRecord[] = [],
      ) =>
        publish({
          pushApproval: 'unless-unreviewed',
          review: 'approve',
          decision: 'declined',
          asItStands: true,
          // One line outside the sensitive paths: the publication requires `brief`.
          commit: { ...AS_IT_STANDS, pushChanges: changesOf({ files: 1, lines: 1 }) },
          reviewsOnRecord,
          reviewRunsOnRecord,
        });
      const CAPPED: ReadonlyArray<[string, Partial<ReviewRunOnRecord>]> = [
        ['`standard` capped at the brief budget', { depth: 'standard', maxTurns: BRIEF_MAX_TURNS }],
        ['`deep` capped at one turn', { depth: 'deep', maxTurns: 1 }],
        [
          'started without a depth, capped at the brief budget',
          { depth: null, maxTurns: BRIEF_MAX_TURNS },
        ],
      ];

      it.each(CAPPED)(
        'never takes a review run %s where `standard` is required: the head is reviewed again',
        (_why, differs) => {
          const outcome = headAtBaseSha([{ ...STANDALONE, ...differs }]);
          expect(outcome.outputs.get('find-reviewed-range')).toMatchObject({ runs: [] });
          expect(outcome.statuses.get('reuse-range-review')).toBe('skipped');
          expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
            decision: 'review',
            reason: NO_RECORD_REASON,
          });
          expect(outcome.statuses.get('review-commit')).toBe('succeeded');
          expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
        },
      );

      it.each(CAPPED)(
        'never takes a review run %s even where `brief` is required',
        (_why, differs) => {
          const outcome = briefHead([{ ...STANDALONE, ...differs }]);
          expect(outcome.outputs.get('decide-required-depth')?.['decision']).toBe('brief');
          expect(outcome.outputs.get('find-reviewed-range')).toMatchObject({ runs: [] });
          expect(outcome.outputs.get('decide-review-reuse')?.['decision']).toBe('review');
        },
      );

      it('takes an uncapped review run of the same depth, past a newer capped one', () => {
        for (const depth of ['standard', 'deep', null]) {
          const capped = { ...STANDALONE, runId: OTHER_REVIEW_RUN, depth, maxTurns: 1 };
          const outcome = headAtBaseSha([capped, { ...STANDALONE, depth }]);
          expect(outcome.outputs.get('find-reviewed-range'), String(depth)).toMatchObject({
            runs: [{ id: STANDALONE_REVIEW_RUN }],
          });
          expect(outcome.outputs.get('decide-review-reuse'), String(depth)).toMatchObject({
            decision: 'reuse',
            reason: RANGE_REUSE_REASON,
          });
          expect(outcome.state['reviewRunId'], String(depth)).toBe(STANDALONE_REVIEW_RUN);
        }
      });

      it('takes a `brief` review run at its own brief budget, or uncapped, where `brief` is required, and never one capped below it', () => {
        expect(
          WorkflowRunListInputSchema.parse(briefHead([]).inputs.get('find-reviewed-range')).input,
        ).toContainEqual({
          fields: ['depth', 'maxTurns'],
          oneOf: [
            ['brief', null],
            ['brief', BRIEF_MAX_TURNS],
            ['standard', null],
            ['deep', null],
            [null, null],
          ],
        });
        for (const maxTurns of [BRIEF_MAX_TURNS, undefined]) {
          const outcome = briefHead([
            { ...STANDALONE, depth: 'brief', ...(maxTurns === undefined ? {} : { maxTurns }) },
          ]);
          expect(outcome.outputs.get('decide-review-reuse')?.['decision'], String(maxTurns)).toBe(
            'reuse',
          );
        }
        const shortOfBrief = briefHead([
          { ...STANDALONE, depth: 'brief', maxTurns: BRIEF_MAX_TURNS - 1 },
        ]);
        expect(shortOfBrief.outputs.get('find-reviewed-range')).toMatchObject({ runs: [] });
        expect(shortOfBrief.outputs.get('decide-review-reuse')?.['decision']).toBe('review');
      });

      it.each(CAPPED)(
        'never takes a publication’s own record of a review %s, and takes the uncapped review run behind it',
        (_why, differs) => {
          const outcome = publish({
            pushApproval: 'unless-unreviewed',
            review: 'approve',
            decision: 'declined',
            asItStands: true,
            reviewsOnRecord: [
              recordOfHead({
                depth: differs.depth ?? null,
                ...(differs.maxTurns === undefined ? {} : { maxTurns: differs.maxTurns }),
              }),
            ],
            reviewRunsOnRecord: [STANDALONE],
          });
          expect(outcome.outputs.get('find-reviewed-head')).toMatchObject({ runs: [] });
          expect(outcome.statuses.get('reuse-review')).toBe('skipped');
          expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
            decision: 'reuse',
            reason: RANGE_REUSE_REASON,
          });
          expect(outcome.state['reviewRunId']).toBe(STANDALONE_REVIEW_RUN);
          expect(outcome.state['reviewReusedFrom']).toBeUndefined();
        },
      );

      it('takes a publication’s own uncapped record of the same depth, read first', () => {
        for (const depth of ['standard', 'deep', null]) {
          const outcome = publish({
            pushApproval: 'unless-unreviewed',
            review: 'approve',
            decision: 'declined',
            asItStands: true,
            reviewsOnRecord: [recordOfHead({ depth })],
            reviewRunsOnRecord: [STANDALONE],
          });
          expect(outcome.statuses.get('reuse-review'), String(depth)).toBe('succeeded');
          expect(outcome.outputs.get('decide-review-reuse')?.['reason'], String(depth)).toBe(
            REUSE_REASON,
          );
          expect(outcome.state['reviewRunId'], String(depth)).toBe(ON_RECORD_REVIEW_RUN);
        }
      });

      it('takes a publication’s own `brief` record at the brief budget its review was started with, where `brief` is required', () => {
        const outcome = briefHead(
          [],
          [recordOfHead({ depth: 'brief', maxTurns: BRIEF_MAX_TURNS })],
        );
        expect(outcome.statuses.get('reuse-review')).toBe('succeeded');
        expect(outcome.outputs.get('decide-review-reuse')?.['reason']).toBe(REUSE_REASON);
        const shortOfBrief = briefHead(
          [],
          [recordOfHead({ depth: 'brief', maxTurns: BRIEF_MAX_TURNS - 1 })],
        );
        expect(shortOfBrief.outputs.get('find-reviewed-head')).toMatchObject({ runs: [] });
        expect(shortOfBrief.outputs.get('decide-review-reuse')?.['decision']).toBe('review');
      });
    });

    describe('where the push changes a sensitive path, so the publication requires `deep`', () => {
      const deepHead = (reviewRunsOnRecord: readonly ReviewRunOnRecord[]) =>
        publish({
          pushApproval: 'unless-unreviewed',
          review: 'approve',
          decision: 'declined',
          asItStands: true,
          commit: {
            ...AS_IT_STANDS,
            pushChanges: changesOf({ files: 1, lines: 1 }, { files: 1, lines: 1 }),
          },
          reviewRunsOnRecord,
        });

      it.each([
        ['`standard`', 'standard'],
        ['`brief`', 'brief'],
        ['started without a depth, which reads at `standard`', null],
      ])('never takes a review %s: the head is reviewed again, at `deep`', (_why, depth) => {
        const outcome = deepHead([{ ...STANDALONE, depth }]);
        expect(outcome.outputs.get('decide-required-depth')).toMatchObject({
          decision: 'deep',
          value: { depthBudgets: [['deep', null]] },
        });
        expect(outcome.state['rangeReviewDepthBudgets']).toEqual([['deep', null]]);
        expect(outcome.outputs.get('find-reviewed-range')).toMatchObject({ runs: [] });
        expect(outcome.statuses.get('reuse-range-review')).toBe('skipped');
        expect(outcome.outputs.get('decide-review-reuse')?.['decision']).toBe('review');
        expect(
          WorkflowRunStartInputSchema.parse(outcome.inputs.get('review-commit')).inputs?.['depth'],
        ).toBe('deep');
      });

      it.each([
        ['`standard`', 'standard'],
        ['started without a depth, which reads at `standard`', null],
      ])(
        'never takes a publication’s own record of a review %s, and takes a `deep` review run of the range behind it',
        (_why, depth) => {
          const outcome = publish({
            pushApproval: 'unless-unreviewed',
            review: 'approve',
            decision: 'declined',
            asItStands: true,
            commit: {
              ...AS_IT_STANDS,
              pushChanges: changesOf({ files: 1, lines: 1 }, { files: 1, lines: 1 }),
            },
            reviewsOnRecord: [
              {
                publicationRunId: ON_RECORD_PUBLICATION,
                reviewRunId: ON_RECORD_REVIEW_RUN,
                at: STRANDED,
                verdict: 'approve',
                depth,
              },
            ],
            reviewRunsOnRecord: [{ ...STANDALONE, depth: 'deep' }],
          });
          expect(
            WorkflowRunListInputSchema.parse(outcome.inputs.get('find-reviewed-head')),
          ).toMatchObject({
            succeeded: expect.arrayContaining([
              {
                taskId: 'review-commit',
                output: {
                  paths: ['reviewed.depth', 'reviewed.maxTurns'],
                  oneOf: [['deep', null]],
                },
              },
            ]),
          });
          expect(outcome.outputs.get('find-reviewed-head')).toMatchObject({ runs: [] });
          expect(outcome.statuses.get('reuse-review')).toBe('skipped');
          expect(outcome.outputs.get('decide-review-reuse')).toMatchObject({
            decision: 'reuse',
            reason: RANGE_REUSE_REASON,
          });
          expect(outcome.state['reviewRunId']).toBe(STANDALONE_REVIEW_RUN);
        },
      );

      it('takes a publication’s own `deep` record of the head, read first', () => {
        const outcome = publish({
          pushApproval: 'unless-unreviewed',
          review: 'approve',
          decision: 'declined',
          asItStands: true,
          commit: {
            ...AS_IT_STANDS,
            pushChanges: changesOf({ files: 1, lines: 1 }, { files: 1, lines: 1 }),
          },
          reviewsOnRecord: [
            {
              publicationRunId: ON_RECORD_PUBLICATION,
              reviewRunId: ON_RECORD_REVIEW_RUN,
              at: STRANDED,
              verdict: 'approve',
              depth: 'deep',
            },
          ],
          reviewRunsOnRecord: [{ ...STANDALONE, depth: 'deep' }],
        });
        expect(outcome.statuses.get('reuse-review')).toBe('succeeded');
        expect(outcome.statuses.get('reuse-range-review')).toBe('skipped');
        expect(outcome.outputs.get('decide-review-reuse')?.['reason']).toBe(REUSE_REASON);
        expect(outcome.state['reviewRunId']).toBe(ON_RECORD_REVIEW_RUN);
      });

      it('takes a `deep` review of the range, past a newer shallower one', () => {
        const shallower = { ...STANDALONE, runId: OTHER_REVIEW_RUN, depth: 'standard' };
        const outcome = deepHead([shallower, { ...STANDALONE, depth: 'deep' }]);
        expect(outcome.outputs.get('find-reviewed-range')).toMatchObject({
          runs: [{ id: STANDALONE_REVIEW_RUN }],
        });
        expect(outcome.outputs.get('decide-review-reuse')?.['decision']).toBe('reuse');
      });

      it('never takes a `deep` review run capped at a turn budget, and takes an uncapped one past it', () => {
        const capped = { ...STANDALONE, depth: 'deep', maxTurns: BRIEF_MAX_TURNS };
        const alone = deepHead([capped]);
        expect(alone.outputs.get('find-reviewed-range')).toMatchObject({ runs: [] });
        expect(alone.outputs.get('decide-review-reuse')?.['decision']).toBe('review');
        const outcome = deepHead([
          { ...capped, runId: OTHER_REVIEW_RUN },
          { ...STANDALONE, depth: 'deep' },
        ]);
        expect(outcome.outputs.get('find-reviewed-range')).toMatchObject({
          runs: [{ id: STANDALONE_REVIEW_RUN }],
        });
        expect(outcome.outputs.get('decide-review-reuse')?.['decision']).toBe('reuse');
      });
    });

    it('requires the depth this publication’s own review would read at, or a deeper one, by the same rules', () => {
      expect(depthsSatisfying('brief')).toEqual(['brief', 'standard', 'deep', null]);
      expect(depthsSatisfying('standard')).toEqual(['standard', 'deep', null]);
      expect(depthsSatisfying('deep')).toEqual(['deep']);
      expect(() => depthsSatisfying('shallow')).toThrow();
      // A depth counts only uncapped, or for `brief` at the brief budget it is sized by.
      expect(depthBudgetsSatisfying('brief')).toEqual([
        ['brief', null],
        ['brief', BRIEF_MAX_TURNS],
        ['standard', null],
        ['deep', null],
        [null, null],
      ]);
      expect(depthBudgetsSatisfying('standard')).toEqual([
        ['standard', null],
        ['deep', null],
        [null, null],
      ]);
      expect(depthBudgetsSatisfying('deep')).toEqual([['deep', null]]);
      expect(REQUIRED_DEPTH_RULES.map(({ when, decision }) => ({ when, decision }))).toEqual(
        REVIEW_DEPTH_RULES.map(({ when, decision }) => ({ when, decision })),
      );
      expect(taskOrThrow('decide-required-depth').inputBindings).toEqual(
        taskOrThrow('decide-review-depth').inputBindings,
      );
    });

    it('compares the head the run’s review stood on with this head again, whatever the list returned', () => {
      const decide = (state: Record<string, unknown>) =>
        decideByRules({
          state,
          rules: [...REVIEW_REUSE_RULES],
          otherwise: REVIEW_REUSE_OTHERWISE,
        }).decision;
      const exact = {
        asItStands: true,
        head: STRANDED,
        base: ORIGIN_BASE,
        rangeVerdict: 'approve',
        rangeReviewRunId: STANDALONE_REVIEW_RUN,
        rangeReviewedAt: STRANDED,
      };
      expect(decide(exact)).toBe('reuse');
      expect(decide({ ...exact, rangeReviewedAt: HEAD })).toBe('review');
      expect(decide({ ...exact, rangeReviewedAt: null })).toBe('review');
      expect(decide({ ...exact, rangeVerdict: 'comment' })).toBe('review');
      expect(decide({ ...exact, rangeReviewRunId: null })).toBe('review');
      expect(decide({ ...exact, asItStands: undefined })).toBe('review');
    });

    it('is never looked for where the publication carries a commit of its own', () => {
      const outcome = publish({
        pushApproval: 'unless-unreviewed',
        review: 'approve',
        decision: 'declined',
        reviewRunsOnRecord: [{ ...STANDALONE, baseSha: HEAD }],
      });
      expect(outcome.statuses.get('find-reviewed-range')).toBe('skipped');
      expect(outcome.statuses.get('reuse-range-review')).toBe('skipped');
      expect(outcome.statuses.get('review-commit')).toBe('succeeded');
    });
  });

  it('is refused at the commit with a message, but no change, as two readings of one request', () => {
    const asked = HostFilePatchInputSchema.safeParse({
      bindingId: 'folder-1',
      commit: { branch: 'aflow/x', baseSha: STRANDED, message: 'm', pushBase: 'main' },
    });
    expect(asked.success).toBe(false);
    expect(asked.error?.issues[0]?.message).toContain('a branch as it stands');
  });
});

describe('Publish Local Changes — a commit that makes nothing fails the run, never completes it', () => {
  /** git's account where the branch's head already holds the patch, as the executor joins it. */
  const ALREADY_APPLIED =
    'error: src/a.ts: already exists in working directory; error: src/b.ts: patch does not apply';
  /** git's account where a hunk does not fit the commit the run named. */
  const HUNK_MISFIT = 'error: patch failed: src/b.ts:12; error: src/b.ts: patch does not apply';
  /** git's account where the patch edits a file the commit the run named lacks. */
  const FILE_MISSING = 'error: src/c.ts: No such file or directory';
  /** The executor's own account where git gave none. */
  const NO_GIT_ACCOUNT = 'The patch does not apply to the folder as it stands.';

  /** A `clean` apply with no `mergeFrom` marks no file, so it names no conflicts. */
  function conflict(
    detail?: string,
    remedy: HostPatchConflictRemedy = { kind: 'fit_branch_head', at: HEAD, branchExisted: true },
  ): Record<string, unknown> {
    return HostFilePatchOutputSchema.parse({
      state: 'conflict',
      filesChanged: 0,
      files: ['src/a.ts', 'src/b.ts'],
      conflicts: [],
      ...(detail === undefined ? {} : { detail }),
      remedy,
    });
  }

  const EMPTY = HostFilePatchOutputSchema.parse({
    state: 'empty',
    filesChanged: 0,
    files: [],
    conflicts: [],
  });

  /** A run completes only where every task that failed is optional. */
  function completed(outcome: Outcome): boolean {
    return [...outcome.statuses].every(
      ([taskId, status]) => status !== 'failed' || taskOrThrow(taskId).optional === true,
    );
  }

  function endingIn(commitEnding: Record<string, unknown>, extra: Partial<Scenario> = {}) {
    return publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      commitEnding,
      ...extra,
    });
  }

  it('routes every state of the commit task to a task, and each that makes no commit to a stop', () => {
    const gatedOn = (state: string) =>
      wf.tasks
        .filter((t) => {
          const when = t.when as { expression?: string } | undefined;
          return when?.expression === `tasks.commit.output.state == '${state}'`;
        })
        .map((t) => t.taskId);
    const states = HostFilePatchOutputSchema.shape.state.options;
    expect(states).toEqual(['applied', 'conflict', 'empty']);
    expect(gatedOn('applied')).toEqual(['check-commit']);
    expect(gatedOn('conflict')).toEqual(['commit-conflict']);
    expect(gatedOn('empty')).toEqual(['commit-empty']);
    for (const taskId of ['commit-conflict', 'commit-empty']) {
      const stop = taskOrThrow(taskId);
      expect(stop.operation, taskId).toBe('workflow.run.fail');
      expect(stop.optional, taskId).not.toBe(true);
      expect(stop.dependsOn, taskId).toEqual(['commit']);
      expect((stop.failureInstruction ?? '').length, taskId).toBeGreaterThan(0);
      expect((stop.failureInstruction ?? '').length, taskId).toBeLessThanOrEqual(4000);
    }
  });

  const endings: [string, Record<string, unknown>, string][] = [
    ['a conflict git gave no account of', conflict(), 'commit-conflict'],
    ['a patch the branch already holds', conflict(ALREADY_APPLIED), 'commit-conflict'],
    ['a hunk that does not fit the commit named', conflict(HUNK_MISFIT), 'commit-conflict'],
    ['a file the commit named lacks', conflict(FILE_MISSING), 'commit-conflict'],
    ["the executor's own account", conflict(NO_GIT_ACCOUNT), 'commit-conflict'],
    ['a change that touches no file', EMPTY, 'commit-empty'],
  ];
  for (const posture of ['always', 'never', 'unless-unreviewed'] as const) {
    for (const [what, ending, stop] of endings) {
      it(`${posture}, ${what}: fails the run at \`${stop}\`, and nothing after the commit runs`, () => {
        const outcome = endingIn(ending, { pushApproval: posture });
        expect(completed(outcome)).toBe(false);
        expect(outcome.statuses.get(stop)).toBe('failed');
        expect(outcome.ran).toEqual([
          'message-from',
          'read-folder',
          'resolve-repository',
          'commit',
          stop,
        ]);
        expect(outcome.asked).toBe(false);
        expect(outcome.pushed).toBe(false);
        expect(outcome.state).toEqual({});
      });
    }
  }

  const REMEDY_KINDS = HostPatchConflictRemedySchema.shape.kind.options;
  const remedyFor = (kind: HostPatchConflictRemedy['kind']): HostPatchConflictRemedy => ({
    kind,
    at: STRANDED,
    branchExisted: kind === 'publish_as_it_stands' || kind === 'fit_branch_head',
  });

  it("carries git's account and the executor's remedy into the reason", () => {
    expect(endingIn(conflict(ALREADY_APPLIED)).inputs.get('commit-conflict')).toEqual({
      reason: `The patch did not apply on \`aflow/x\`, and nothing was committed. git said: ${ALREADY_APPLIED} The remedy is \`fit_branch_head\`, at \`${HEAD}\`.`,
    });
    for (const kind of REMEDY_KINDS) {
      expect(endingIn(conflict(undefined, remedyFor(kind))).inputs.get('commit-conflict')).toEqual({
        reason: `The patch did not apply on \`aflow/x\`, and nothing was committed. git named nothing it could not place. The remedy is \`${kind}\`, at \`${STRANDED}\`.`,
      });
    }
    expect(endingIn(EMPTY).inputs.get('commit-empty')).toEqual({
      reason: 'The change touched no file, so nothing was committed on `aflow/x`.',
    });
  });

  for (const posture of ['always', 'never', 'unless-unreviewed'] as const) {
    for (const kind of REMEDY_KINDS) {
      it(`${posture}, remedy \`${kind}\`: fails the run at \`commit-conflict\``, () => {
        const outcome = endingIn(conflict(undefined, remedyFor(kind)), { pushApproval: posture });
        expect(completed(outcome)).toBe(false);
        expect(outcome.statuses.get('commit-conflict')).toBe('failed');
        expect(outcome.pushed).toBe(false);
      });
    }
  }

  it('answers every remedy kind the executor computes, and only those', () => {
    expect(Object.keys(CONFLICT_REMEDIES)).toEqual([...REMEDY_KINDS]);
    const failure = taskOrThrow('commit-conflict').failureInstruction ?? '';
    expect(failure).toBe(COMMIT_CONFLICT);
    expect(failure).toContain('nothing was committed and no branch was created or moved');
    for (const kind of REMEDY_KINDS) {
      expect(failure).toContain(`\`${kind}\`: ${CONFLICT_REMEDIES[kind]}`);
    }
    // Readings of git's text that the executor does not make are gone: the
    // remedy is the executor's, so the instruction reads no detail itself.
    expect(failure).not.toContain('already exists in the working directory');
    expect(failure).not.toContain('Re-decide from the detail');
    expect(failure).not.toContain("the commission's values");
  });

  it('publishes a branch whose head holds the change as it stands at that head, which the executor accepts', () => {
    const entry = CONFLICT_REMEDIES.publish_as_it_stands;
    expect(entry).toContain(publishAsItStands("`at`, the branch's head the reason names"));
    expect(entry).toContain('Never send the patch again');
    // A conflict reports no commit, so the remedy cannot name one.
    expect(conflict(ALREADY_APPLIED)['commit']).toBeUndefined();
    expect(entry).not.toContain('`commit.sha`');

    const resent = endingIn(conflict(ALREADY_APPLIED, remedyFor('publish_as_it_stands')), {
      inputs: { baseSha: STRANDED },
    });
    expect(completed(resent)).toBe(false);
    const again = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      asItStands: true,
      inputs: { branch: 'aflow/x', baseSha: STRANDED },
    });
    expect((again.inputs.get('commit') ?? {})['commit']).toEqual({
      branch: 'aflow/x',
      baseSha: STRANDED,
      pushBase: 'main',
      pushAreas: REVIEW_DEPTH_AREAS,
    });
    expect(completed(again)).toBe(true);
    expect(again.pushed).toBe(true);
  });

  it('never sends a run on an existing branch to another `baseSha`, which the executor refuses as `stale_base`', () => {
    const entry = CONFLICT_REMEDIES.fit_branch_head;
    expect(entry).toContain(
      'A new run on this branch naming a `baseSha` other than `at` is refused as `stale_base` before any apply.',
    );
    expect(entry).toContain('commission the change again from this branch');
    expect(entry).not.toContain('publish the same `patchRef` again with it');
    expect(entry).not.toContain('To publish this branch as it stands');
  });

  it('never offers a run that was making a new branch a publication as it stands, which the executor refuses', () => {
    for (const kind of ['nothing_to_commit', 'fit_another_base'] as const) {
      const entry = CONFLICT_REMEDIES[kind];
      expect(entry, kind).toContain('This run was making a new branch');
      expect(entry, kind).not.toContain('To publish this branch as it stands');
      // `mergeFrom` merges only into a branch that exists.
      expect(entry, kind).not.toContain('`mergeFrom`');
    }
    expect(CONFLICT_REMEDIES.nothing_to_commit).toContain(
      'No branch exists, so a publication of it as it stands is refused.',
    );
    expect(CONFLICT_REMEDIES.fit_another_base).toContain(
      'A new branch starts at any `baseSha` named',
    );
    for (const id of ['patchRef', 'baseSha']) expect(runInputOrThrow(id).id).toBe(id);
  });

  it('names, for a change that touches no file, the commission to read and the branch as it stands', () => {
    const failure = taskOrThrow('commit-empty').failureInstruction ?? '';
    expect(failure).toContain('nothing was committed and no branch was created or moved');
    expect(failure).toContain("Read the commission's result for why");
    expect(failure).toContain('commission it again');
    expect(failure).toContain('never send the patch again');
    expect(failure).toContain('no `patchRef`, `patch`, `mergeFrom` or `commitMessage`');
  });

  it('writes every stop to the house rules: no semicolon', () => {
    for (const text of [COMMIT_CONFLICT, COMMIT_EMPTY, COMMIT_DROPPED]) {
      expect(text.replace(/`[^`]*`/g, '')).not.toContain(';');
    }
  });
});

describe("Publish Local Changes — the folder's checks run before anything leaves", () => {
  const postures: HostPushApproval[] = ['always', 'never', 'unless-unreviewed'];

  it("runs the folder's checks on the commit it made, measured against `origin`'s base", () => {
    const check = taskOrThrow('check-commit');
    expect(check.inputBindings).toEqual({
      bindingId: { kind: 'run_input', path: 'bindingId' },
      sha: { kind: 'task_output', taskId: 'commit', path: 'commit.sha' },
      pushBaseSha: { kind: 'task_output', taskId: 'commit', path: 'commit.pushBaseSha' },
    });
    const outputs = new Map<string, Record<string, unknown>>([
      ['commit', { state: 'applied', commit: COMMIT }],
    ]);
    const input = substituteTemplateBinds(
      check.inputTemplate ?? {},
      boundOutputs(check.inputBindings, outputs),
      new Set(Object.keys(check.inputBindings ?? {})),
    );
    expect(HostCommitCheckInputSchema.parse(input)).toEqual({
      bindingId: 'folder-1',
      sha: HEAD,
      base: ORIGIN_BASE,
    });
    // The command is the folder's: nothing the run passes can name one. The
    // one other field says only when the checks start.
    expect(Object.keys(HostCommitCheckInputSchema.shape).sort()).toEqual([
      'base',
      'bindingId',
      'sha',
      'waitForQuiet',
    ]);
  });

  it('checks after the commit and before the scan, and so before the review, the approval and the push', () => {
    expect(taskOrThrow('check-commit').dependsOn).toEqual(['commit', 'commit-dropped']);
    expect(taskOrThrow('scan-commit').dependsOn).toContain('check-commit');
    const outcome = publish({ pushApproval: 'never', review: 'approve', decision: 'approved' });
    expect(outcome.ran.indexOf('check-commit')).toBeGreaterThan(outcome.ran.indexOf('commit'));
    expect(outcome.ran.indexOf('scan-commit')).toBeGreaterThan(outcome.ran.indexOf('check-commit'));
    expect(outcome.pushed).toBe(true);
  });

  it('records every ending of the first run, so the run itself chooses rerun or stop — and fails at the second', () => {
    for (const taskId of ['check-commit', 'recheck-commit']) {
      const check = taskOrThrow(taskId);
      expect(check.maxAttempts, taskId).toBe(1);
      expect(check.outputContract, taskId).toBeUndefined();
      expect(check.optional, taskId).not.toBe(true);
    }
    const projects = (taskId: string, ending: Check): boolean =>
      projectTaskOutput(taskOrThrow(taskId).outputProjection ?? {}, checkResult(ending), null).ok;
    for (const ending of ['passed', 'skipped', 'failed', 'timed-out', 'test-timeouts'] as const) {
      expect(projects('check-commit', ending), ending).toBe(true);
    }
    // The second run is the last: anything but passing fails it, and the run.
    const rechecks = (ending: Check): boolean =>
      projectTaskOutput(
        taskOrThrow('recheck-commit').outputProjection ?? {},
        asWaited(checkResult(ending), { waitForQuiet: true }),
        null,
      ).ok;
    for (const ending of ['failed', 'timed-out', 'test-timeouts'] as const) {
      expect(rechecks(ending), ending).toBe(false);
    }
    expect(rechecks('passed')).toBe(true);
    // A second run that records no wait did not wait, and is not taken as one.
    expect(projects('recheck-commit', 'passed')).toBe(false);
  });

  describe('a run of the checks lost only to tests running out of time', () => {
    const LATER = [
      'scan-commit',
      'read-push-approval',
      'review-commit',
      'approve-push',
      'push',
      'find-pr',
      'open-pr',
    ];
    const checkRuns = (ran: readonly string[]) =>
      ran.filter((taskId) => taskOrThrow(taskId).operation === 'host.commit.check');

    it('is run once more by the publication itself, which then goes on and pushes on the second run’s receipt', () => {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        check: 'test-timeouts',
      });
      expect(checkRuns(outcome.ran)).toEqual(['check-commit', 'recheck-commit']);
      expect(outcome.ran.indexOf('scan-commit')).toBeGreaterThan(
        outcome.ran.indexOf('recheck-commit'),
      );
      expect(outcome.inputs.get('check-commit')).toEqual({
        bindingId: 'folder-1',
        sha: HEAD,
        base: ORIGIN_BASE,
      });
      // The same commit and base, run again once the machine is quiet.
      expect(outcome.inputs.get('recheck-commit')).toEqual({
        bindingId: 'folder-1',
        sha: HEAD,
        base: ORIGIN_BASE,
        waitForQuiet: true,
      });
      expect(outcome.pushed).toBe(true);
      expect(outcome.inputs.get('push')?.['check']).toEqual({ receipt: CHECK_RECEIPT.passed });
    });

    it('is recorded on the run: the first check names the tests and did not pass, the second is its own task', () => {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        check: 'test-timeouts',
      });
      expect(outcome.statuses.get('check-commit')).toBe('succeeded');
      expect(outcome.outputs.get('check-commit')).toMatchObject({
        passed: false,
        testTimeouts: [TIMED_OUT_TEST],
        receipt: CHECK_RECEIPT.failed,
      });
      expect(outcome.statuses.get('recheck-commit')).toBe('succeeded');
      expect(outcome.outputs.get('recheck-commit')).toMatchObject({
        passed: true,
        clearedSha: HEAD,
        receipt: CHECK_RECEIPT.passed,
        quietWait: QUIET_WAIT,
      });
      expect(outcome.outputs.get('check-commit')).not.toHaveProperty('quietWait');
      expect(taskOrThrow('recheck-commit').name).toBe(
        "Run the folder's checks again, after tests ran out of time",
      );
    });

    for (const recheck of ['test-timeouts', 'failed', 'timed-out'] as const) {
      it(`is run exactly once: a second run that ${recheck === 'test-timeouts' ? 'loses to time again' : recheck === 'failed' ? 'fails' : 'runs out of the folder’s time'} fails the publication with nothing later run`, () => {
        const outcome = publish({
          pushApproval: 'never',
          review: 'approve',
          decision: 'approved',
          check: 'test-timeouts',
          recheck,
        });
        expect(checkRuns(outcome.ran)).toEqual(['check-commit', 'recheck-commit']);
        expect(outcome.statuses.get('recheck-commit')).toBe('failed');
        for (const later of LATER) expect(outcome.ran, later).not.toContain(later);
        expect(outcome.pushed).toBe(false);
      });
    }

    for (const check of ['passed', 'skipped', 'failed', 'timed-out'] as const) {
      it(`is not what a run that ${check === 'timed-out' ? 'ran out of the folder’s time' : check} is: no second run`, () => {
        const outcome = publish({
          pushApproval: 'never',
          review: 'approve',
          decision: 'approved',
          check,
        });
        expect(checkRuns(outcome.ran)).toEqual(['check-commit']);
      });
    }

    it('says on the second run’s failure that it was the second, and why there was one — never that the first failed only on time', () => {
      const failure = taskOrThrow('recheck-commit').failureInstruction ?? '';
      expect(failure).toContain('Nothing was scanned, reviewed or pushed');
      expect(failure).toContain('because tests ran out of their time on the first');
      expect(failure).toContain('this second run failed as well');
      expect(failure).not.toMatch(/failed only/);
    });

    it('is the only route to a second run: no decision sends a run there', () => {
      expect(taskOrThrow('recheck-commit').when).toEqual({
        expression: 'tasks.check-commit.output.testTimeouts != null',
        onMissingRef: 'skip',
      });
    });
  });

  for (const pushApproval of postures) {
    for (const check of ['failed', 'timed-out'] as const) {
      it(`${pushApproval}: checks that ${check === 'failed' ? 'fail' : 'run out of time'} scan nothing, review nothing, ask nothing and push nothing`, () => {
        const outcome = publish({ pushApproval, review: 'approve', decision: 'approved', check });
        expect(outcome.ran).toContain('check-commit');
        for (const later of [
          'scan-commit',
          'read-push-approval',
          'review-commit',
          'approve-push',
          'push',
          'find-pr',
          'open-pr',
        ]) {
          expect(outcome.ran).not.toContain(later);
        }
        expect(outcome.asked).toBe(false);
        expect(outcome.pushed).toBe(false);
        expect(outcome.state['prUrl']).toBeUndefined();
      });
    }
  }

  it('goes on as before where the folder declares no checks', () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      check: 'skipped',
    });
    expect(outcome.ran).toContain('scan-commit');
    expect(outcome.pushed).toBe(true);
  });

  it('checks nothing when the patch did not commit', () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      committed: false,
    });
    expect(outcome.ran).not.toContain('check-commit');
    expect(outcome.pushed).toBe(false);
  });

  it("carries the check's tail into the failure, and says nothing left the machine", () => {
    const failed = checkResult('failed');
    expect(String(failed['summary'])).toContain(CHECK_TAIL);
    expect(failed['outputRef']).toBeDefined();
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      check: 'failed',
    });
    expect(outcome.inputs.get('checks-failed')).toEqual({ reason: failed['summary'] });
    const failure = taskOrThrow('checks-failed').failureInstruction ?? '';
    expect(failure).toContain('Nothing was scanned, reviewed or pushed');
    expect(failure).toContain('`checksTimeoutMs`');
  });

  it("says in its description that the folder's checks run first, and that the pull request's remain the proof", () => {
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'run in a checkout of the commit before the scan, and nothing is scanned, reviewed or pushed until they pass',
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'any other failure stops the run with the end of what they printed.',
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain('the push needs their passing receipt.');
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      'A folder that declares none runs none.',
    );
    expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(
      "The pull request's own checks remain the proof.",
    );
  });

  it("binds the check's receipt into the push, and none where the folder declares no checks", () => {
    const push = taskOrThrow('push');
    expect(push.dependsOn).toContain('check-commit');
    expect(push.inputBindings?.['checkReceipt']).toEqual({
      kind: 'task_output',
      taskId: 'check-commit',
      path: 'receipt',
    });
    const template = push.inputTemplate;
    if (template === undefined) throw new Error('the push must carry a template');
    const declared = new Set(Object.keys(push.inputBindings ?? {}));
    const inputs = {
      bindingId: 'folder-1',
      refspec: COMMIT.pushRefspec,
      base: 'main',
      receipt: RECEIPT.clean,
    };
    for (const [check, expected] of [
      ['passed', CHECK_RECEIPT.passed],
      ['skipped', null],
    ] as const) {
      const projection = taskOrThrow('check-commit').outputProjection;
      if (projection === undefined) throw new Error('the check must project its output');
      const projected = projectTaskOutput(projection, checkResult(check), null);
      if (!projected.ok) throw new Error(`the ${check} check must project`);
      const input = HostProcessExecInputSchema.parse(
        substituteTemplateBinds(
          template,
          { ...inputs, checkReceipt: projected.value['receipt'] },
          declared,
        ),
      );
      expect(input.check, check).toEqual({ receipt: expected });
    }
  });

  it('pushes a commit whose checks passed only with their receipt, and one from a folder without checks with none', () => {
    for (const check of ['passed', 'skipped'] as const) {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        check,
      });
      expect(outcome.pushed, check).toBe(true);
    }
  });
});

describe('Publish Local Changes — the pull request describes the branch as a whole', () => {
  const GITHUB_INPUTS = { owner: 'aflowai', repo: 'aflow' };
  const FINDINGS = [
    {
      severity: 'major',
      file: 'src/cache.ts',
      line: 40,
      claim: 'The cache is never invalidated.',
      state: 'closed',
      closure: 'fixed',
      reason: 'Fixed by "Invalidate the cache on write".',
    },
    { severity: 'nit', file: 'src/cache.ts', claim: 'A name says what it was.', state: 'open' },
  ] as const;
  const GAPS = ['The cold path was not measured under load.'];

  /** What the composition was handed, read as `host.commit.describe` reads it. */
  function describedWith(outcome: Outcome) {
    return HostCommitDescribeInputSchema.parse(outcome.inputs.get('describe-pr'));
  }

  it("is handed the push's whole range, this run's review and checks, and the findings and gaps the brief passed", () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
      inputs: { ...GITHUB_INPUTS, findings: FINDINGS, gaps: GAPS },
    });
    expect(outcome.pushed).toBe(true);
    const described = describedWith(outcome);
    expect(described.range).toBe(COMMIT.pushRange);
    expect(described.findings).toEqual(FINDINGS);
    expect(described.gaps).toEqual(GAPS);
    expect(described.review).toEqual({
      verdict: 'approve',
      outcome: 'completed',
      reviewSummary: 'Read.',
      findings: [],
    });
    expect(described.check).toMatchObject({
      passed: true,
      summary: '`node scripts/verify-commit.mjs` passed.',
      tail: 'ok   prettier (3 files) (1.2 s)\n',
    });
    expect(described.recheck).toBeUndefined();
    // Neither a title nor a summary: both are the composition's.
    expect(described.title).toBeUndefined();
    expect(described.summary).toBeUndefined();

    expect(outcome.ran).toContain('open-pr');
    expect(outcome.inputs.get('open-pr')?.['params']).toMatchObject({
      body: { title: SLICE_TITLE, body: `Composed from \`${COMMIT.pushRange}\`.` },
    });
  });

  it('carries both runs of the checks where the first lost only to time, and no review where none finished', () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      check: 'test-timeouts',
    });
    const described = describedWith(outcome);
    expect(described.check?.passed).toBe(false);
    expect(described.recheck).toMatchObject({ passed: true });
    // Under `never` no review runs, and the composition is told none did.
    expect(described.review).toBeUndefined();

    const failed = describedWith(
      publish({ pushApproval: 'unless-unreviewed', review: 'failed', decision: 'approved' }),
    );
    expect(failed.review).toEqual({
      verdict: null,
      outcome: 'failed',
      reviewSummary: null,
      findings: null,
    });
  });

  it("passes a person's own title and summary to the composition, where they stand", () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      inputs: { ...GITHUB_INPUTS, title: 'Their title', summary: 'Their words.' },
    });
    expect(outcome.inputs.get('open-pr')?.['params']).toMatchObject({
      body: { title: 'Their title', body: 'Their words.' },
    });
  });

  it("rewrites an existing pull request's body on an appended push, rather than leaving the first publication's", () => {
    const previousHead = 'b'.repeat(40);
    const appended = {
      ...COMMIT,
      message: 'Fix the finding',
      baseSha: previousHead,
      appended: true,
      range: `${previousHead}..${HEAD}`,
    };
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      existingPrInto: 'main',
      commit: appended,
      inputs: GITHUB_INPUTS,
    });
    expect(outcome.pushed).toBe(true);
    expect(outcome.ran).toContain('update-pr');
    expect(outcome.ran).not.toContain('open-pr');
    // The whole branch from `origin`'s base, not the round that appended.
    expect(describedWith(outcome).range).toBe(`${ORIGIN_BASE}..${HEAD}`);
    expect(outcome.inputs.get('update-pr')).toEqual({
      apiId: 'github',
      endpointId: 'updatePullRequest',
      params: {
        owner: 'aflowai',
        repo: 'aflow',
        pull_number: 5,
        // No title passed: one edited on GitHub since stays.
        body: { body: `Composed from \`${ORIGIN_BASE}..${HEAD}\`.` },
      },
      response: { format: 'json' },
    });
    expect(outcome.statuses.get('update-pr')).toBe('succeeded');
    expect(outcome.state).toEqual({
      prUrl: 'https://github.com/aflowai/aflow/pull/5',
      prNumber: 5,
      findings: [],
      findingsLeftOut: null,
      afterReview: null,
      afterReviewOverride: null,
      overrideCheck: 'none',
      overrideCheckReason: "No override was passed: the decision on the review's findings stands.",
      pushBaseSha: ORIGIN_BASE,
      pushBindingId: 'hb_app',
      pushDecision: 'push',
      pushReason: "The folder's push approval is `never`, over a range the scan cleared.",
    });

    const retitled = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      existingPrInto: 'main',
      commit: appended,
      inputs: { ...GITHUB_INPUTS, round: 2, retitle: 'Their title' },
    });
    expect(retitled.inputs.get('update-pr')?.['params']).toMatchObject({
      body: { title: 'Their title', body: `Composed from \`${ORIGIN_BASE}..${HEAD}\`.` },
    });
  });

  it("keeps an existing pull request's title on a fix round, even where `title` is passed again", () => {
    const previousHead = 'b'.repeat(40);
    const appended = {
      ...COMMIT,
      message: 'Fix the finding',
      baseSha: previousHead,
      appended: true,
      range: `${previousHead}..${HEAD}`,
    };
    for (const inputs of [
      { ...GITHUB_INPUTS, round: 2 },
      { ...GITHUB_INPUTS, round: 2, title: 'Fix the finding' },
    ]) {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        existingPrInto: 'main',
        commit: appended,
        inputs,
      });
      expect(outcome.statuses.get('update-pr')).toBe('succeeded');
      expect(outcome.ran).not.toContain('open-pr');
      const params = outcome.inputs.get('update-pr')?.['params'] as
        { body: Record<string, unknown> } | undefined;
      expect(params?.body).toEqual({ body: `Composed from \`${ORIGIN_BASE}..${HEAD}\`.` });
    }
  });

  it('titles a first publication from the slice, or from the title passed, as it opens', () => {
    const slice = publish({ pushApproval: 'never', review: 'approve', decision: 'approved' });
    expect(slice.inputs.get('open-pr')?.['params']).toMatchObject({
      body: { title: SLICE_TITLE },
    });
    const titled = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      inputs: { ...GITHUB_INPUTS, title: 'Their title' },
    });
    expect(titled.inputs.get('open-pr')?.['params']).toMatchObject({
      body: { title: 'Their title' },
    });
  });

  it('opens a fresh pull request with no rewrite beside it', () => {
    const outcome = publish({ pushApproval: 'never', review: 'approve', decision: 'approved' });
    expect(outcome.ran).toContain('open-pr');
    expect(outcome.statuses.get('update-pr')).toBe('skipped');
  });

  it('pushes nothing where the composed text cannot go out', () => {
    for (const pushApproval of ['always', 'never', 'unless-unreviewed'] as const) {
      const outcome = publish({
        pushApproval,
        review: 'approve',
        decision: 'approved',
        describeRefused: true,
      });
      expect(outcome.statuses.get('describe-pr'), pushApproval).toBe('failed');
      expect(outcome.pushed, pushApproval).toBe(false);
      expect(outcome.ran, pushApproval).not.toContain('find-pr');
    }
    expect(taskOrThrow('describe-pr').failureInstruction).toContain('nothing was pushed');
    expect(taskOrThrow('update-pr').failureInstruction).toContain('The push went through');
  });

  it("derives the findings and gaps it takes from the composition's own schemas", () => {
    expect(runInputOrThrow('findings').schema).toEqual({
      ...toJsonSchemaSync(PullRequestFindingsSchema),
    });
    expect(runInputOrThrow('gaps').schema).toEqual({ ...toJsonSchemaSync(PullRequestGapsSchema) });
  });
});

// ── A failed check stops the run: no decision is asked of it ───────────────

describe('Publish Local Changes — a failed check stops the run, and no decision is asked of it', () => {
  /** Everything that only runs on a commit the checks cleared. */
  const CLEARED_ONLY = [
    'scan-commit',
    'read-repository',
    'read-push-approval',
    'review-commit',
    'describe-pr',
    'approve-push',
    'push',
    'find-pr',
    'open-pr',
  ];

  function checkedWith(check: Check, extra: Partial<Scenario> = {}): Outcome {
    return publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      check,
      inputs: { owner: 'aflowai', repo: 'aflow' },
      ...extra,
    });
  }

  it('asks a decision model nothing over the checks, only a review the rounds rule leaves open and where a review that could not judge was stopped', () => {
    expect(
      wf.tasks.filter((t) => t.operation === 'ai.decision.decide').map((t) => t.taskId),
    ).toEqual(['decide-after-review', LOCATE_REVIEW_FAILURE_TASK_ID]);
    for (const task of wf.tasks) {
      expect(JSON.stringify(task), task.taskId).not.toMatch(/decide-after-check|next_step/);
    }
  });

  for (const check of ['failed', 'timed-out'] as const) {
    it(`${check}: fails the publication at \`checks-failed\` with the checks' account as the reason, and nothing else runs`, () => {
      const outcome = checkedWith(check);
      expect(outcome.statuses.get('check-commit')).toBe('succeeded');
      expect(outcome.statuses.get('checks-failed')).toBe('failed');
      expect(outcome.inputs.get('checks-failed')).toEqual({
        reason: checkResult(check)['summary'],
      });
      for (const id of [...CLEARED_ONLY, 'recheck-commit']) {
        expect(outcome.ran, id).not.toContain(id);
      }
      expect(outcome.pushed).toBe(false);
      expect(outcome.state['prUrl']).toBeUndefined();
    });
  }

  for (const check of ['passed', 'skipped', 'test-timeouts'] as const) {
    it(`${check}: does not stop the run`, () => {
      const outcome = checkedWith(check);
      expect(outcome.ran).not.toContain('checks-failed');
      expect(outcome.pushed).toBe(true);
    });
  }

  it('says the checks did not pass and what was left untouched, and steers to no remedy their account has not named', () => {
    const stop = taskOrThrow('checks-failed');
    expect(stop.optional).not.toBe(true);
    const failure = stop.failureInstruction ?? '';
    expect(failure).toContain("The folder's checks did not pass on this run's commit");
    expect(failure).toContain('Nothing was scanned, reviewed or pushed');
    expect(failure).toContain('the change, or the machine the checks ran on');
    // A fault on the machine is not the change's, so no fix to the change is prescribed.
    expect(failure).not.toMatch(/[Cc]ommission/);
    expect(failure).not.toBe(taskOrThrow('check-commit').failureInstruction);
  });

  it('says, where the check step itself breaks, that the checks could not run — and prescribes no fix to the change', () => {
    // A run of the checks that did not pass succeeds and stops at `checks-failed`, so the first
    // run's own failure is only ever the step breaking: the executor, the checkout, the fetch.
    for (const check of ['failed', 'timed-out', 'test-timeouts'] as const) {
      expect(
        projectTaskOutput(
          taskOrThrow('check-commit').outputProjection ?? {},
          checkResult(check),
          null,
        ).ok,
        check,
      ).toBe(true);
    }
    const failure = taskOrThrow('check-commit').failureInstruction ?? '';
    expect(failure).toContain("The folder's checks could not be run on this run's commit");
    expect(failure).toContain('Nothing was scanned, reviewed or pushed');
    expect(failure).toContain('Nothing says the change is at fault');
    expect(failure).not.toMatch(/[Cc]ommission/);
    expect(failure).not.toContain('checks failed');
  });

  it('projects what the stop, the rerun, the push and the composition read, and nothing else', () => {
    expect(Object.keys(taskOrThrow('check-commit').outputProjection ?? {}).sort()).toEqual([
      'checks',
      'clearedSha',
      'durationMs',
      'failingGuard',
      'passed',
      'receipt',
      'skipped',
      'skippedListenerTests',
      'summary',
      'tail',
      'testTimeouts',
    ]);
  });
});

// ── No publication starts a publication, or a commission ──────────────────

describe('Publish Local Changes — no publication starts a publication', () => {
  /** What a task starts as a run of its own, by the catalog entry it names. */
  const startedBy = (task: WorkflowTask): string | undefined => {
    if (task.operation !== 'workflow.run.start') return undefined;
    const template = task.inputTemplate as { catalogId?: unknown; slug?: unknown } | undefined;
    return String(template?.catalogId ?? template?.slug);
  };

  it('starts the review of its commit — and that review once more, where it ended without a result — and no other skill', () => {
    const started = wf.tasks.flatMap((task) => {
      const skill = startedBy(task as WorkflowTask);
      return skill === undefined ? [] : [[task.taskId, skill]];
    });
    expect(started).toEqual([
      ['review-commit', REVIEW_LOCAL_CHANGES.catalogId],
      ['retry-review', REVIEW_LOCAL_CHANGES.catalogId],
    ]);
  });

  // Plan 321: the shepherd publishes its fixes through Local Publish, and the
  // review that publication starts must still be within the chain's depth, or
  // the shepherd's push would ask where the operator's own would not.
  it('is started only by the shepherd, which no skill starts, so its review stays within the run depth', () => {
    const starting = (catalogId: string) =>
      SKILL_CATALOG.filter((skill) =>
        skill.bundle.workflow.tasks.some((task) => {
          const template = task.inputTemplate as
            { catalogId?: unknown; slug?: unknown } | undefined;
          return (
            task.operation === 'workflow.run.start' &&
            [template?.catalogId, template?.slug].includes(catalogId)
          );
        }),
      ).map((skill) => skill.catalogId);
    expect(starting(PUBLISH_LOCAL_CHANGES.catalogId)).toEqual([LOCAL_PR_SHEPHERD.catalogId]);
    expect(starting(LOCAL_PR_SHEPHERD.catalogId)).toEqual([]);
    // The shepherd at 1, its publication at 2, that publication's review at 3.
    expect(MAX_WORKFLOW_RUN_DEPTH).toBeGreaterThanOrEqual(3);
  });

  it('commits once and pushes once: the fix round is the conversation’s, not a second commit or push of its own', () => {
    for (const operation of ['host.file.patch', 'host.process.exec']) {
      expect(
        wf.tasks.filter((task) => task.operation === operation).map((task) => task.taskId),
        operation,
      ).toHaveLength(1);
    }
  });
});

// ── What the run decides about a review's findings, by the rounds rule ─────

describe("Publish Local Changes — the rounds rule decides a review's findings, and the push gate follows it", () => {
  const LEAK: Finding = {
    severity: 'major',
    file: 'src/cache.ts',
    line: 40,
    claim: 'The cache is never invalidated after a write.',
    evidence:
      'put() writes the store and leaves the map entry; the test reads only before the write.',
  };
  const NAME: Finding = {
    severity: 'nit',
    file: 'src/cache.ts',
    claim: 'The name says what it was.',
    evidence: 'cacheOld',
  };
  const NIT_TOO: Finding = { ...NAME, file: 'src/lock.ts', claim: 'The comment says what.' };
  const RACE: Finding = {
    severity: 'blocker',
    file: 'src/lock.ts',
    line: 12,
    claim: 'Two writers can both take the lock.',
    evidence: 'The check and the set are two calls.',
  };
  const FINDINGS = [LEAK, NAME, RACE];
  const SLIP: Finding = {
    severity: 'minor',
    file: 'src/cache.ts',
    line: 52,
    claim: 'The miss counter counts a hit after a reload.',
    evidence: 'reload() increments misses before it reads the entry.',
  };
  const STALE: Finding = {
    severity: 'minor',
    file: 'src/cache.ts',
    line: 61,
    claim: 'The eviction log names the key after it is gone.',
    evidence: 'evict() deletes the entry, then formats the message from it.',
  };
  /** Findings no more severe than minor: the only ones a decision clears a push over. */
  const MINORS = [SLIP, NAME];
  /** An earlier round's finding the brief passed on, closed by a commit of the branch. */
  const EARLIER = {
    severity: 'minor',
    file: 'src/cache.ts',
    line: 12,
    claim: 'The size is read twice.',
    state: 'closed',
    closure: 'fixed',
    reason: 'Fixed by "Read the size once".',
  } as const;
  /** An earlier round's finding the branch still leaves as the review found it. */
  const EARLIER_OPEN = {
    severity: 'nit',
    file: 'src/cache.ts',
    claim: 'The constant is named for the old default.',
    state: 'open',
  } as const;
  const PR_TASKS = ['find-pr', 'update-pr', 'open-pr'];
  const nits = (count: number): Finding[] =>
    Array.from({ length: count }, (_, i) => ({ ...NAME, claim: `Nit ${String(i)}.` }));

  /** `round` as a publication is started with it; absent is the slice's first, as the default says. */
  type Round = number | 'absent';

  function reviewedWith(extra: Partial<Scenario> & { round?: Round }): Outcome {
    const { round = 'absent', ...scenario } = extra;
    return publish({
      pushApproval: 'unless-unreviewed',
      review: 'request_changes',
      decision: 'approved',
      findings: FINDINGS,
      ...scenario,
      inputs: {
        owner: 'aflowai',
        repo: 'aflow',
        findings: [EARLIER, EARLIER_OPEN],
        ...(round === 'absent' ? {} : { round }),
        ...scenario.inputs,
      },
    });
  }

  /** A run that ended completed: nothing failed, and every task ran or was skipped. */
  function endedCompleted(outcome: Outcome): void {
    expect([...outcome.statuses].filter(([, status]) => status === 'failed')).toEqual([]);
    expect(
      outcome.ran.length + [...outcome.statuses.values()].filter((s) => s === 'skipped').length,
    ).toBe(wf.tasks.length);
  }

  /** What the rounds rule settled, and that the gate followed it: the decision on the run and the pull request's record. */
  function expectSettled(outcome: Outcome, decision: string, reason: string, label: string): void {
    expect(outcome.outputs.get('settle-after-review'), label).toEqual({ decision, reason });
    expect(outcome.state['afterReview'], label).toBe(decision);
    expect(outcome.outputs.get('describe-pr')?.['afterReview'], label).toBe(decision);
  }

  /** `fix_before_merge`: no pause, nothing pushed, no pull request touched, and the run completed. */
  function expectKeptLocal(outcome: Outcome, label: string): void {
    expect(outcome, label).toMatchObject({ asked: false, pushed: false });
    expect(outcome.ran, label).not.toContain('approve-push');
    for (const taskId of PR_TASKS) expect(outcome.ran, label).not.toContain(taskId);
    endedCompleted(outcome);
    expect(outcome.state, label).toMatchObject({
      pushDecision: 'keep_local',
      reviewRunId: REVIEW_RUN_ID,
    });
    expect(outcome.state['pushReason'], label).toContain('`fix_before_merge`');
    expect(outcome.state['prUrl'], label).toBeUndefined();
  }

  /** Whether the run asked the decision model anything. */
  const askedModel = (outcome: Outcome) => outcome.ran.includes(DECIDE_AFTER_REVIEW_TASK_ID);

  describe('every row of the rule', () => {
    it('a blocker or a major is fix_before_merge at every round and under every verdict, with no model call', () => {
      for (const review of ['approve', 'comment', 'request_changes'] as const) {
        for (const [severity, findings] of [
          ['a blocker', [SLIP, RACE]],
          ['a major', [NAME, LEAK]],
        ] as const) {
          for (const round of ['absent', 1, 2, 5] as const) {
            const label = `${review}, ${severity}, round ${String(round)}`;
            const outcome = reviewedWith({ review, findings, round });
            expectSettled(outcome, 'fix_before_merge', ROUNDS_RULE_MAJOR_REASON, label);
            expectKeptLocal(outcome, label);
            expect(askedModel(outcome), label).toBe(false);
          }
        }
      }
    });

    it('round 1, severest minor, verdict approve decides publish_as_is: pushed with no ask, no override and no model call', () => {
      for (const round of ['absent', 1] as const) {
        const label = `round ${String(round)}`;
        const outcome = reviewedWith({ review: 'approve', findings: MINORS, round });
        expect(outcome.outputs.get(GRADE_FINDINGS_TASK_ID)?.['decision'], label).toBe('minor');
        expect(outcome.outputs.get(RULE_AFTER_REVIEW_TASK_ID), label).toEqual({
          decision: 'publish_as_is',
          reason: ROUNDS_RULE_MINORS_REASON,
        });
        expectSettled(outcome, 'publish_as_is', ROUNDS_RULE_MINORS_REASON, label);
        expect(askedModel(outcome), label).toBe(false);
        expect(outcome, label).toMatchObject({ asked: false, pushed: true });
        expect(outcome.ran, label).not.toContain('approve-push');
        expect(outcome.state, label).toMatchObject({
          pushDecision: 'push',
          overrideCheck: 'none',
          afterReviewOverride: null,
        });
        // The pull request lists the findings left open, the earlier round's closed one beside them.
        expect(outcome.state['findings'], label).toHaveLength(MINORS.length + 1);
        expect(outcome.state['findings'], label).toContainEqual(EARLIER);
      }
    });

    it('minors and nits alone are publish_as_is at every round, the first included, under every verdict, with no model call, and the pull request lists them open', () => {
      for (const review of ['approve', 'comment', 'request_changes'] as const) {
        for (const round of ['absent', 1, 2, 3, 7] as const) {
          const label = `${review}, round ${String(round)}`;
          const outcome = reviewedWith({ review, findings: [SLIP, STALE, NAME], round });
          expectSettled(outcome, 'publish_as_is', ROUNDS_RULE_MINORS_REASON, label);
          expect(askedModel(outcome), label).toBe(false);
          expect(outcome, label).toMatchObject({ asked: false, pushed: true });
          expect(outcome.state, label).toMatchObject({
            pushDecision: 'push',
            prUrl: 'https://github.com/aflowai/aflow/pull/7',
          });
          // Carried: the composition is handed every finding, records them open, and hands them on.
          const described = HostCommitDescribeInputSchema.parse(outcome.inputs.get('describe-pr'));
          expect(
            described.review?.findings?.map((f) => f.claim),
            label,
          ).toEqual([SLIP, STALE, NAME].map((f) => f.claim));
          const open = [SLIP, STALE, NAME].map(({ severity, file, line, claim }) => ({
            severity,
            file,
            ...(line === undefined ? {} : { line }),
            claim,
            state: 'open',
          }));
          // The earlier round's closed minor goes on after every open one.
          expect(PullRequestFindingsSchema.parse(outcome.state['findings']), label).toEqual([
            ...open,
            EARLIER,
          ]);
          const opened = outcome.inputs.get('open-pr') as { params: { body: { body: unknown } } };
          expect(opened.params.body.body, label).toBe(outcome.outputs.get('describe-pr')?.['body']);
        }
      }
    });

    it('aflow/ux-wait-notices: rounds 2 to 6 of `comment` reviews of minors and nits publish as they stand, where the model held them', () => {
      for (const [round, findings] of [
        [2, [SLIP, STALE, NAME]],
        [3, [SLIP, STALE, NAME]],
        [4, [NAME, NIT_TOO]],
        [5, [SLIP, NAME]],
        [6, [STALE]],
      ] as const) {
        const label = `round ${String(round)}`;
        const outcome = reviewedWith({ review: 'comment', findings, round });
        expectSettled(outcome, 'publish_as_is', ROUNDS_RULE_MINORS_REASON, label);
        expect(askedModel(outcome), label).toBe(false);
        expect(outcome, label).toMatchObject({ asked: false, pushed: true });
      }
    });

    it('aflow/ux-schedules: the majors held at round 3 are held at round 4 too, whatever the verdict, and only an override publishes them', () => {
      for (const [round, review] of [
        [3, 'request_changes'],
        [4, 'comment'],
        [4, 'request_changes'],
      ] as const) {
        const label = `round ${String(round)}, ${review}`;
        const outcome = reviewedWith({ review, findings: [LEAK, SLIP], round });
        expectSettled(outcome, 'fix_before_merge', ROUNDS_RULE_MAJOR_REASON, label);
        expectKeptLocal(outcome, label);
        expect(askedModel(outcome), label).toBe(false);
      }
    });

    it('approve over nothing, or over nits alone, is publish_as_is at every round: the approve path as it was', () => {
      for (const [found, findings, reason] of [
        ['nothing', [], ROUNDS_RULE_NOTHING_REASON],
        ['nits alone', [NAME, NIT_TOO], ROUNDS_RULE_MINORS_REASON],
        [
          'as many nits as a review can return',
          nits(REVIEW_FINDINGS_MAX),
          ROUNDS_RULE_MINORS_REASON,
        ],
      ] as const) {
        for (const round of ['absent', 1, 2, 5] as const) {
          const label = `${found}, round ${String(round)}`;
          const outcome = reviewedWith({ review: 'approve', findings, round });
          expectSettled(outcome, 'publish_as_is', reason, label);
          expect(askedModel(outcome), label).toBe(false);
          expect(outcome, label).toMatchObject({ asked: false, pushed: true });
          expect(outcome.state['pushDecision'], label).toBe('push');
        }
      }
    });

    it("never takes a fix round for the review's needs_setup finding, hands it on to none, and still takes one for a real major beside it (Plan 320 D21)", () => {
      const setup = {
        kind: NEEDS_SETUP_FINDING_KIND,
        severity: 'minor',
        file: 'src/web/Checkout.vue',
        claim: 'UI change not seen in a browser: the folder declares no preview',
        evidence: 'The range changes `src/web/Checkout.vue`, which matches the folder’s `uiPaths`.',
      } as Finding;
      const alone = reviewedWith({ review: 'approve', findings: [NAME, setup] });
      expectSettled(alone, 'publish_as_is', ROUNDS_RULE_MINORS_REASON, 'needs_setup alone');
      expect(alone.outputs.get(GRADE_FINDINGS_TASK_ID)?.['decision']).toBe('nit');
      expect(alone).toMatchObject({ asked: false, pushed: true });
      expect(alone.state['pushDecision']).toBe('push');
      expect(PullRequestFindingsSchema.parse(alone.state['findings']).map((f) => f.claim)).toEqual([
        NAME.claim,
        EARLIER.claim,
      ]);
      // The composition is handed it, and lists it as not seen in a browser.
      const described = HostCommitDescribeInputSchema.parse(alone.inputs.get('describe-pr'));
      expect(described.review?.findings?.at(-1)).toMatchObject({ kind: NEEDS_SETUP_FINDING_KIND });

      // A real minor beside it is graded a minor, and publishes as it stands.
      const minor = reviewedWith({ review: 'approve', findings: [SLIP, setup] });
      expect(minor.outputs.get(GRADE_FINDINGS_TASK_ID)?.['decision']).toBe('minor');
      expectSettled(minor, 'publish_as_is', ROUNDS_RULE_MINORS_REASON, 'a minor beside it');

      const beside = reviewedWith({ review: 'approve', findings: [LEAK, setup] });
      expectSettled(beside, 'fix_before_merge', ROUNDS_RULE_MAJOR_REASON, 'a major beside it');
      expect(PullRequestFindingsSchema.parse(beside.state['findings']).map((f) => f.claim)).toEqual(
        [LEAK.claim, EARLIER.claim],
      );
      // `fixRound.findings` is the composition's, so the round is handed the
      // change's own findings alone; whoever briefs it from the review run is
      // told to leave the setup one out.
      expect(
        PullRequestFindingsSchema.parse(beside.outputs.get('describe-pr')?.['findings']).map(
          (f) => f.claim,
        ),
      ).toEqual([LEAK.claim, EARLIER.claim]);
      const declared = (id: string) =>
        wf.stateVariables.find((v) => v.variableId === id)?.description ?? '';
      for (const told of [
        declared('fixRound'),
        declared('reviewRunId'),
        wf.output?.guidance ?? '',
        wf.usage?.next?.find((next) => next.skill === 'commission-change')?.when ?? '',
      ]) {
        expect(told).toContain(NEEDS_SETUP_FINDING_KIND);
      }
      expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain(FIX_ROUND_BRIEF_FINDINGS);
    });

    it('names the severest finding at every place a review can put one, a needs_setup minor counting as none', () => {
      const grade = (findings: readonly Record<string, unknown>[]) =>
        decideByRules({
          state: { findings },
          rules: [...GRADE_FINDINGS_RULES],
          otherwise: GRADE_FINDINGS_OTHERWISE,
        }).decision;
      for (const severity of ['minor', 'major', 'blocker'] as const) {
        for (const at of [0, REVIEW_FINDINGS_MAX - 1]) {
          const findings = nits(REVIEW_FINDINGS_MAX).map((nit, i) =>
            i === at ? { ...nit, severity } : nit,
          );
          expect(grade(findings), `${severity} at ${String(at)}`).toBe(severity);
          expect(roundsRuleSeverest(findings)).toBe(severity);
        }
      }
      const setupMinor = { ...SLIP, kind: NEEDS_SETUP_FINDING_KIND };
      for (const findings of [[], [NAME], [NAME, setupMinor], [setupMinor], [SLIP, LEAK, RACE]]) {
        expect(grade(findings), JSON.stringify(findings)).toBe(roundsRuleSeverest(findings));
      }
      expect(Object.keys(REVIEW_SEVERITIES)).toEqual(['blocker', 'major', 'minor', 'nit']);
    });
  });

  describe('a case no row covers reaches the decision model, and only such a case', () => {
    // The cases the model once decided on round 1, which the table now covers.
    const FORMERLY_UNCOVERED = [
      ['round 1, comment over nits', { review: 'comment', findings: [NAME], round: 1 }],
      ['round 1, request_changes over nits', { review: 'request_changes', findings: [NAME] }],
      ['round 1, request_changes over minors', { review: 'request_changes', findings: MINORS }],
    ] as const;

    it('asks the space’s decision model, named by no step, the review’s question at its bar', () => {
      const decide = taskOrThrow(DECIDE_AFTER_REVIEW_TASK_ID);
      expect(decide.operation).toBe('ai.decision.decide');
      expect(decide.optional).toBe(true);
      expect(decide.when).toEqual({
        expression: `tasks.${RULE_AFTER_REVIEW_TASK_ID}.output.decision == 'uncovered'`,
        onMissingRef: 'skip',
      });
      const template = decide.inputTemplate as Record<string, unknown>;
      expect(template).not.toHaveProperty('model');
      expect(template['questions']).toEqual({
        [AFTER_REVIEW_QUESTION_NAME]: { ...AFTER_REVIEW_QUESTION, minConfidence: 0.8 },
      });
      expect(JSON.stringify(PUSH_GATE_RULES)).not.toContain('undecided');
      const decisions = new Set([
        ...AFTER_REVIEW_SETTLE_RULES.map((rule) => rule.decision),
        AFTER_REVIEW_SETTLE_OTHERWISE.decision,
      ]);
      expect([...decisions].sort()).toEqual([...AFTER_REVIEW_ROUTES].sort());
    });

    for (const [name, scenario] of FORMERLY_UNCOVERED) {
      it(`${name}: the table decides publish_as_is, and the model is not asked`, () => {
        const outcome = reviewedWith({
          ...scenario,
          afterReviewAnswer: { value: 'fix_before_merge', confidence: 0.95 },
        });
        expect(outcome.outputs.get(RULE_AFTER_REVIEW_TASK_ID)?.['decision'], name).toBe(
          'publish_as_is',
        );
        expectSettled(outcome, 'publish_as_is', ROUNDS_RULE_MINORS_REASON, name);
        expect(askedModel(outcome), name).toBe(false);
        expect(outcome, name).toMatchObject({ asked: false, pushed: true });
      });
    }

    it("settles a case no row covers by the model's answer above its bar, and holds the branch below it or where the step fails", () => {
      // No finished review reaches this today: a review short of approve over
      // nothing is the publication's own decision. The rules are read as the
      // settle task reads them, over the one state the table leaves open.
      const uncovered = { verdict: 'comment', round: 1, severest: 'none' };
      const rule = (state: Record<string, unknown>) =>
        decideByRules({
          state,
          rules: [...ROUNDS_RULE_DECIDE_RULES],
          otherwise: RULE_AFTER_REVIEW_OTHERWISE,
        });
      expect(rule(uncovered).decision).toBe('uncovered');
      for (const [answer, decision, reason] of [
        ['publish_as_is', 'publish_as_is', MODEL_PUBLISH_REASON],
        ['fix_before_merge', 'fix_before_merge', MODEL_FIX_REASON],
        [null, 'fix_before_merge', MODEL_UNDECIDED_REASON],
      ] as const) {
        expect(
          decideByRules({
            state: { ...uncovered, answer },
            rules: [...AFTER_REVIEW_SETTLE_RULES],
            otherwise: AFTER_REVIEW_SETTLE_OTHERWISE,
          }),
          String(answer),
        ).toMatchObject({ decision, reason });
      }
    });

    it('never asks the rounds rule’s model over a review short of approve that named nothing, at any round', () => {
      for (const review of ['comment', 'request_changes'] as const) {
        for (const round of ['absent', 1, 3] as const) {
          const label = `${review} over nothing, round ${String(round)}`;
          const outcome = reviewedWith({
            review,
            findings: [],
            round,
            afterReviewAnswer: { value: 'publish_as_is', confidence: 0.95 },
          });
          expect(askedModel(outcome), label).toBe(false);
          expect(outcome.ran, label).not.toContain(RULE_AFTER_REVIEW_TASK_ID);
          expect(outcome.outputs.get(REVIEW_FINISHED_TASK_ID)?.['decision'], label).toBe(
            REVIEW_UNJUDGED,
          );
          expect(outcome.ran, label).toContain(DECIDE_INCOMPLETE_REVIEW_TASK_ID);
          expect(outcome.asked, label).toBe(false);
        }
      }
    });

    it('never asks the model of a case a row covers, at any round', () => {
      for (const review of ['approve', 'comment', 'request_changes'] as const) {
        for (const findings of [[], [NAME], MINORS, [SLIP, LEAK], FINDINGS]) {
          for (const round of ['absent', 1, 2, 4] as const) {
            const covered = roundsRuleRow({
              round: roundsRuleRound(round === 'absent' ? null : round),
              severest: roundsRuleSeverest(findings),
              verdict: review,
            });
            const outcome = reviewedWith({ review, findings, round });
            const label = `${review}, ${String(findings.length)} findings, round ${String(round)}`;
            // Short of approve over nothing, the review could not judge the
            // range, and the publication decides it without this model.
            const unjudged = review !== 'approve' && findings.length === 0;
            expect(askedModel(outcome), label).toBe(covered === null && !unjudged);
            if (covered !== null) {
              expectSettled(outcome, covered.decision, covered.reason, label);
            }
          }
        }
      }
    });
  });

  describe('the round is a fact the run is handed, never a guess', () => {
    it('is a declared run input — optional, a whole number from 1, defaulting to 1 — accepted at the start', () => {
      const round = runInputOrThrow('round');
      expect(round.required).toBe(false);
      expect(round.schema).toEqual({ type: 'integer', minimum: 1, maximum: 1000, default: 1 });
      expect(taskOrThrow('message-from').inputContract?.bindings['round']?.schema).toEqual(
        round.schema,
      );
      expect(round.description).toContain('1, the default');
      expect(skillGuidance(PUBLISH_LOCAL_CHANGES)).toContain('`round`');
    });

    it('reaches the table from the run input alone, beside the verdict and the severest finding, and reads a missing round as the first', () => {
      const facts = {
        verdict: { kind: 'task_output', taskId: 'review-commit', path: 'verdict' },
        retriedVerdict: { kind: 'task_output', taskId: 'retry-review', path: 'verdict' },
        reusedVerdict: { kind: 'task_output', taskId: 'reuse-review', path: 'verdict' },
        reusedRangeVerdict: { kind: 'task_output', taskId: 'reuse-range-review', path: 'verdict' },
        round: { kind: 'run_input', path: 'round' },
        severest: { kind: 'task_output', taskId: GRADE_FINDINGS_TASK_ID, path: 'decision' },
      };
      expect(taskOrThrow(RULE_AFTER_REVIEW_TASK_ID).inputBindings).toEqual(facts);
      expect(taskOrThrow('settle-after-review').inputBindings).toEqual({
        ...facts,
        answer: {
          kind: 'task_output',
          taskId: DECIDE_AFTER_REVIEW_TASK_ID,
          path: `answers.${AFTER_REVIEW_QUESTION_NAME}.decidedValue`,
        },
      });
      const outcome = reviewedWith({ review: 'approve', findings: MINORS, round: 2 });
      expect(outcome.inputs.get(RULE_AFTER_REVIEW_TASK_ID)).toMatchObject({
        state: { verdict: 'approve', severest: 'minor', round: 2 },
      });
      const first = reviewedWith({ review: 'approve', findings: MINORS });
      expect(first.inputs.get(RULE_AFTER_REVIEW_TASK_ID)).toMatchObject({
        state: { verdict: 'approve', severest: 'minor', round: 1 },
      });
    });
  });

  describe('the push gate follows the decision', () => {
    it('never pauses a cleared range under `unless-unreviewed` over findings no more severe than minor: every verdict, every round', () => {
      for (const review of ['approve', 'request_changes', 'comment'] as const) {
        for (const findings of [[], [NAME], MINORS, [SLIP, STALE]]) {
          for (const round of ['absent', 1, 2] as const) {
            const outcome = reviewedWith({ review, findings, round });
            const label = `${review}, ${String(findings.length)} findings, round ${String(round)}`;
            expect(outcome.asked, label).toBe(false);
            expect(outcome.ran, label).not.toContain('approve-push');
          }
        }
      }
    });

    for (const round of ['absent', 2] as const) {
      it(`posture always asks whatever the rule would decide (round ${String(round)}), and runs no review to decide on`, () => {
        const outcome = reviewedWith({ pushApproval: 'always', review: 'approve', round });
        expect(outcome.asked).toBe(true);
        expect(outcome.ran).not.toContain('review-commit');
        expect(outcome.state['pushDecision']).toBe('ask');
      });

      for (const scan of ['unscanned', 'allowed'] as const) {
        it(`an unclean scan (${scan}) asks whatever the rule would decide (round ${String(round)})`, () => {
          for (const pushApproval of ['never', 'unless-unreviewed'] as const) {
            const outcome = reviewedWith({ pushApproval, scan, review: 'approve', round });
            expect(outcome.asked, pushApproval).toBe(true);
            expect(outcome.ran, pushApproval).not.toContain('review-commit');
            expect(outcome.state['pushDecision'], pushApproval).toBe('ask');
          }
        });
      }
    }
  });

  describe('an override of the decision, taken only on an authority the run verifies', () => {
    const OPERATOR = {
      by: 'operator',
      reason: 'The operator said to publish it as it stands.',
    } as const;
    const LABEL = {
      by: 'hands_off_label',
      reason: 'A person labelled the pull request hands-off: they take the findings on.',
    } as const;
    const SHEPHERD = {
      by: 'shepherd_rule',
      reason: 'The shepherd reached this pull request’s attempt budget.',
    } as const;
    type Override = typeof OPERATOR | typeof LABEL | typeof SHEPHERD;
    const GITHUB_READS = ['read-override-pr', 'read-override-pin', 'read-override-handoff'];
    const BUDGET_SPENT: OnGitHub = { shepherdDecision: 'abandon' };

    /** Over a major from a review that did not approve: the rule's fix_before_merge, set aside. Only a blocker or a major is held, so the push still asks. */
    function overridden(
      override: Override,
      extra: Partial<Scenario> & { round?: Round } = {},
    ): Outcome {
      return reviewedWith({
        findings: [SLIP, LEAK],
        ...extra,
        inputs: { override, ...extra.inputs },
      });
    }

    /** Refused at the override: the run fails there with the reason it read, and nothing is composed, asked or pushed. */
    function expectRefused(outcome: Outcome, label: string): void {
      expect(outcome.statuses.get('override-refused'), label).toBe('failed');
      expect(outcome.inputs.get('override-refused'), label).toEqual({
        reason: outcome.state['overrideCheckReason'],
      });
      expect(outcome.state['overrideCheck'], label).toBe('refused');
      expect(outcome, label).toMatchObject({ asked: false, pushed: false });
      expect(outcome.ran, label).not.toContain('describe-pr');
      for (const taskId of PR_TASKS) expect(outcome.ran, label).not.toContain(taskId);
      expect(outcome.state['pushDecision'], label).toBe('keep_local');
    }

    it("claiming the operator over fix_before_merge: never taken on the claim — the push asks, and only the operator's approval in the run, their word on record, pushes it", () => {
      const approved = overridden(OPERATOR);
      expect(approved).toMatchObject({ asked: true, pushed: true });
      expect(approved.state).toMatchObject({
        overrideCheck: 'operator',
        afterReview: 'publish_as_is',
        afterReviewOverride: { ...OPERATOR, overrode: 'fix_before_merge' },
        pushDecision: 'ask',
      });
      expect(approved.state['pushReason']).toContain("the operator's word");
      for (const taskId of GITHUB_READS) expect(approved.ran).not.toContain(taskId);

      // No word of the operator's: the claim alone pushes nothing and opens nothing.
      const declined = overridden(OPERATOR, { decision: 'declined' });
      expect(declined).toMatchObject({ asked: true, pushed: false });
      for (const taskId of PR_TASKS) expect(declined.ran).not.toContain(taskId);
    });

    it("the hands-off label over fix_before_merge: the push asks over the major, and only where the branch's open pull request carries it", () => {
      const labelled = overridden(LABEL, { onGitHub: { handsOff: true } });
      expect(labelled).toMatchObject({ asked: true, pushed: true });
      expect(labelled.state).toMatchObject({
        overrideCheck: 'hands_off_label',
        afterReview: 'publish_as_is',
        afterReviewOverride: { ...LABEL, overrode: 'fix_before_merge' },
        pushDecision: 'ask',
      });
      expect(labelled.ran).not.toContain('read-override-pin');

      for (const [unverified, onGitHub] of [
        ['no label on it', { handsOff: false }],
        ['no open pull request of the branch', { noPullRequest: true }],
        ['GitHub refusing the read', { refused: true, handsOff: true }],
      ] as const) {
        expectRefused(overridden(LABEL, { onGitHub }), unverified);
      }
    });

    it("a shepherd rule over fix_before_merge: the push asks over the major, and only where the shepherd's own pinned record holds its budget spent", () => {
      const spent = overridden(SHEPHERD, { onGitHub: BUDGET_SPENT });
      expect(spent).toMatchObject({ asked: true, pushed: true });
      expect(spent.state).toMatchObject({
        overrideCheck: 'shepherd_rule',
        afterReview: 'publish_as_is',
        afterReviewOverride: { ...SHEPHERD, overrode: 'fix_before_merge' },
        pushDecision: 'ask',
      });
      // Read by the pinned id, and trusted only from the login it was pinned as.
      expect(spent.inputs.get('read-override-handoff')).toMatchObject({
        endpointId: 'getIssueComment',
        params: { comment_id: 41 },
        response: { transformPresetId: `loop_handoff:${PINNED_AUTHOR}:5` },
      });

      for (const [unverified, onGitHub] of [
        ['a record holding another decision', { shepherdDecision: 'wait' }],
        ['no record at all', {}],
        ['a record another login wrote', { ...BUDGET_SPENT, recordAuthor: 'someone-else' }],
        ['no handoff pinned', { ...BUDGET_SPENT, pinned: false }],
        ['no open pull request of the branch', { ...BUDGET_SPENT, noPullRequest: true }],
      ] as const) {
        expectRefused(overridden(SHEPHERD, { onGitHub }), unverified);
      }
    });

    it("reads the shepherd's pin at the one path the shepherd writes and reads it at: the same binding, not a copy of its spelling", () => {
      const pathOf = (task: WorkflowTask | undefined): unknown => {
        const template = task?.inputTemplate as
          { path?: unknown; target?: { path?: unknown } } | undefined;
        return template?.target?.path ?? template?.path;
      };
      const shepherdTasks = new Map(
        LOCAL_PR_SHEPHERD.bundle.workflow.tasks.map((task) => [task.taskId, task]),
      );
      expect(pathOf(taskById.get('read-override-pin'))).toBe(HANDOFF_PIN_PATH);
      expect(pathOf(shepherdTasks.get('remember-handoff'))).toBe(HANDOFF_PIN_PATH);
      expect(pathOf(shepherdTasks.get('read-handoff-pin'))).toBe(HANDOFF_PIN_PATH);
      // Bound from what the verification binds: the repository and the pull request's number.
      expect(Object.keys(taskById.get('read-override-pin')?.inputBindings ?? {}).sort()).toEqual([
        'number',
        'owner',
        'repo',
      ]);
    });

    it('verified, still asks over a blocker or a major: it sets the decision aside, not the severities', () => {
      const outcome = overridden(LABEL, { findings: FINDINGS, onGitHub: { handsOff: true } });
      expect(outcome.state).toMatchObject({
        overrideCheck: 'hands_off_label',
        afterReview: 'publish_as_is',
        pushDecision: 'ask',
      });
      expect(outcome.asked).toBe(true);
    });

    it('verified under the autonomy full, keeps the branch local over a blocker or a major and hands the fix round its record', () => {
      const outcome = overridden(LABEL, {
        findings: FINDINGS,
        onGitHub: { handsOff: true },
        autonomy: 'full',
        commit: { ...COMMIT, baseMoved: false },
      });
      expect(outcome.state).toMatchObject({
        overrideCheck: 'hands_off_label',
        afterReview: 'publish_as_is',
        pushDecision: 'keep_local',
      });
      expect(outcome).toMatchObject({ asked: false, pushed: false });
      expect(outcome.state['pushReason']).toContain('a fix round the Helmsman commissions');
      expect(outcome.state['fixRound']).toEqual({
        branch: COMMIT.branch,
        headSha: COMMIT.sha,
        baseMovedSince: false,
        reviewRunId: REVIEW_RUN_ID,
        findings: outcome.state['findings'],
        commissionInputs: { base: COMMIT.branch },
      });
    });

    it('over a review that found nothing and did not approve, sets nothing aside: that review could not judge the range, and the publication decides it', () => {
      const outcome = overridden(LABEL, {
        review: 'comment',
        findings: [],
        onGitHub: { handsOff: true },
        reviewFailureAnswer: { value: 'environment', confidence: 0.95 },
      });
      expect(outcome.state['overrideCheck']).toBe('none');
      for (const taskId of GITHUB_READS) expect(outcome.ran).not.toContain(taskId);
      expect(outcome.state).toMatchObject({
        afterReview: null,
        afterReviewOverride: null,
        incompleteReview: 'push',
        pushDecision: 'push',
      });
      expect(outcome.asked).toBe(false);
    });

    it('is neither checked nor recorded where it sets nothing aside — the decision already publish_as_is, or no findings', () => {
      for (const [label, extra] of [
        ['publish_as_is over minors on round 1', { review: 'approve', findings: MINORS, round: 1 }],
        ['no findings', { review: 'approve', findings: [] }],
      ] as const) {
        const outcome = overridden(LABEL, { ...extra, onGitHub: { handsOff: false } });
        expect(outcome.state['overrideCheck'], label).toBe('none');
        for (const taskId of GITHUB_READS) expect(outcome.ran, label).not.toContain(taskId);
        expect(outcome.state['afterReviewOverride'], label).toBeNull();
        expect(outcome.pushed, label).toBe(true);
      }
      expect(reviewedWith({}).state['afterReviewOverride']).toBeNull();
    });

    it('never stands in for an `always` folder or an unclean scan', () => {
      const onGitHub = { handsOff: true };
      expect(overridden(LABEL, { pushApproval: 'always', onGitHub }).asked).toBe(true);
      expect(overridden(LABEL, { scan: 'allowed', onGitHub }).asked).toBe(true);
    });

    it('pushes nothing where the record names an authority the check did not verify, whatever else holds', () => {
      const cleared = {
        scanClean: true,
        posture: 'unless-unreviewed',
        afterReview: 'publish_as_is',
        severest: 'minor',
      };
      const decide = (state: Record<string, unknown>) =>
        decideByRules({ state, rules: [...PUSH_GATE_RULES], otherwise: PUSH_GATE_OTHERWISE })
          .decision;
      expect(decide({ ...cleared, overrideBy: 'hands_off_label', overrideCheck: 'none' })).toBe(
        'keep_local',
      );
      expect(decide({ ...cleared, overrideBy: 'hands_off_label' })).toBe('keep_local');
      expect(decide({ ...cleared, posture: 'never', overrideCheck: 'refused' })).toBe('keep_local');
      expect(
        decide({ ...cleared, overrideBy: 'hands_off_label', overrideCheck: 'hands_off_label' }),
      ).toBe('push');
    });

    it('is taken only as the schema the composition reads it with — whose act, and a reason', () => {
      expect(runInputOrThrow('override').schema).toEqual({
        ...toJsonSchemaSync(AfterReviewOverrideSchema),
      });
      expect(runInputOrThrow('override').required).toBe(false);
    });
  });

  it('reads the decision as the composition records it — an override included — and every task that leaves the machine reads the gate', () => {
    expect(taskOrThrow('decide-push').inputBindings?.['afterReview']).toEqual({
      kind: 'task_output',
      taskId: 'describe-pr',
      path: 'afterReview',
    });
    expect(taskOrThrow('describe-pr').inputBindings?.['afterReview']).toEqual({
      kind: 'task_output',
      taskId: 'settle-after-review',
      path: 'decision',
    });
    expect(taskOrThrow('push').when).toEqual({
      anyOf: [
        "tasks.approve-push.output.decision == 'approved'",
        "tasks.decide-push.output.decision == 'push'",
      ],
      onMissingRef: 'skip',
    });
    for (const taskId of PR_TASKS) {
      expect(JSON.stringify(taskOrThrow(taskId).when), taskId).toContain(
        "tasks.decide-push.output.decision != 'keep_local'",
      );
    }
    // The scan and the posture are read before the decision, so no decision passes them.
    const order = PUSH_GATE_RULES.map((rule) => JSON.stringify(rule.when));
    const first = (needle: string) => order.findIndex((when) => when.includes(needle));
    for (const before of ['state.scanClean', "state.posture == 'always'"]) {
      expect(first(before), before).toBeLessThan(first('state.afterReview'));
    }
    // An override the run did not verify keeps the branch local before anything else is read.
    expect(first('state.overrideCheck')).toBe(0);
    expect(first('state.overrideBy != state.overrideCheck')).toBe(1);
    expect(PUSH_GATE_OTHERWISE.decision).toBe('ask');
  });

  it("hands on this review's findings as the open ones, replacing the earlier rounds' open ones and carrying their closed ones", () => {
    const outcome = reviewedWith({});
    const described = HostCommitDescribeInputSchema.parse(outcome.inputs.get('describe-pr'));
    expect(described.review?.findings?.map((f) => f.claim)).toEqual(FINDINGS.map((f) => f.claim));
    const record = outcome.outputs.get('describe-pr')?.['findings'];
    const open = [RACE, LEAK, NAME].map(({ severity, file, line, claim }) => ({
      severity,
      file,
      ...(line === undefined ? {} : { line }),
      claim,
      state: 'open',
    }));
    // Every open one first, the most severe first, so a bounded list keeps the
    // live ones. The earlier round's open nit is replaced, and its closed minor
    // goes on after this review's open nit.
    expect(PullRequestFindingsSchema.parse(record)).toEqual([...open, EARLIER]);
    expect(outcome.state['findings']).toEqual(record);
  });

  it('records no decision on findings where the review did not finish, and decides the push itself without asking', () => {
    for (const review of ['failed', 'not-started'] as const) {
      const outcome = reviewedWith({ review, findings: FINDINGS, round: 2 });
      expect(outcome.ran, review).not.toContain('settle-after-review');
      expect(outcome.state['afterReview'], review).toBeNull();
    }
    const died = reviewedWith({ review: 'failed', findings: FINDINGS, round: 2 });
    expect(died.state['incompleteReview']).toBe('push');
    expect(died.state['pushDecision']).toBe('push');
    expect(died.asked).toBe(false);
    // A review the platform refused is not decided past: the operator is asked.
    const refused = reviewedWith({ review: 'not-started', findings: FINDINGS, round: 2 });
    expect(refused.state['incompleteReview']).toBeUndefined();
    expect(refused.state['pushDecision']).toBe('ask');
  });

  it('names its review run, whose findings a fix round is briefed from, every one whole', () => {
    const outcome = reviewedWith({});
    expect(outcome.state['reviewRunId']).toBe(REVIEW_RUN_ID);
    expect(outcome.outputs.get('review-commit')?.['findings']).toEqual(FINDINGS);
  });

  it('says how many findings the bounded hand-on left out, and leaves it null where none', () => {
    const many: Finding[] = Array.from({ length: HANDED_ON_FINDINGS_MAX_COUNT + 3 }, (_, i) => ({
      severity: 'minor',
      file: `src/f${String(i)}.ts`,
      claim: `Finding ${String(i)}.`,
      evidence: 'Shown.',
    }));
    const bounded = reviewedWith({ findings: many });
    expect(bounded.state['findings']).toHaveLength(HANDED_ON_FINDINGS_MAX_COUNT);
    // The earlier round's closed minor is left out before any open minor.
    expect(bounded.state['findingsLeftOut']).toBe(4);
    expect(bounded.state['findings']).not.toContainEqual(EARLIER);
    // The review run itself still holds every one of them.
    expect(bounded.outputs.get('review-commit')?.['findings']).toHaveLength(many.length);
    expect(reviewedWith({}).state['findingsLeftOut']).toBeNull();
  });

  it('describes the hand-on as it is carried: open findings, then closed ones, in every output that holds it', () => {
    const described = (id: string) =>
      wf.stateVariables.find((v) => v.variableId === id)?.description ?? '';
    expect(described('findings')).toContain(
      "The latest review's open findings, then the earlier rounds' closed ones with their closures and reasons, less each `fixed` closure the review raised again",
    );
    expect(described('findingsLeftOut')).toContain(
      '`fixed` closures first, then `out_of_scope` rulings, then open ones, the least severe of each first',
    );
    expect(described('findingsLeftOut')).not.toContain('open findings');
    expect(described('fixRound')).toContain('`findings`, open ones first, then closed ones');
    expect(described('fixRound')).not.toContain('`findings`, the open ones;');
  });

  it('teaches the Helmsman the two closures: a fixed one is re-checked, an out-of-scope ruling holds and is listed', () => {
    const pitfall = PUBLISH_PITFALLS.find((p) => p.includes('closure'));
    expect(pitfall).toContain(
      "Mark each finding the fix closed `closed` with `closure: 'fixed'` and a `reason` naming the commit.",
    );
    expect(pitfall).toContain(
      'A fixed closure is a claim about the code: the next review re-checks it and raises it again where the defect remains.',
    );
    expect(pitfall).toContain(
      "Mark a finding `closure: 'out_of_scope'` only on the operator's word or a round's recorded decision",
    );
    expect(pitfall).toContain(
      'That ruling holds across rounds, and each pull request lists it again under its own heading.',
    );
    expect(pitfall).toContain('A reason never quiets a finding the fix left in place.');
    // No pitfall teaches a reason to silence the next review.
    expect(PUBLISH_PITFALLS.join('\n')).not.toMatch(/raises that finding no more/);
  });

  it('hands on only the closed ones where its review finished finding nothing, and every one it was given where none finished', () => {
    expect(reviewedWith({ review: 'approve', findings: [] }).state['findings']).toEqual([EARLIER]);
    for (const review of ['failed', 'not-started'] as const) {
      expect(reviewedWith({ review }).state['findings'], review).toEqual([EARLIER_OPEN, EARLIER]);
    }
  });

  it("keeps the measurement's question as the skill last asked it: the severity ontology, and the rule's two decisions as its only answers", () => {
    for (const [severity, meaning] of Object.entries(REVIEW_SEVERITIES)) {
      expect(AFTER_REVIEW_QUESTION.instructions).toContain(`${severity}: ${meaning}`);
    }
    expect(Object.keys(AFTER_REVIEW_QUESTION.options)).toEqual([
      'fix_before_merge',
      'publish_as_is',
    ]);
    expect(AFTER_REVIEW_ROUTES).toEqual(['fix_before_merge', 'publish_as_is']);
  });

  // A decline pushes nothing, however it is recorded: skipped, as the harness
  // does, or as the answer itself, which leaves the push to refuse on its own
  // predicate.
  for (const declineAs of ['skip', 'answer'] as const) {
    it(`a decline recorded as ${declineAs === 'skip' ? 'a skip' : 'an answer'} pushes nothing over a blocker the operator's word set aside`, () => {
      const outcome = reviewedWith({
        review: 'request_changes',
        round: 2,
        decision: 'declined',
        declineAs,
        inputs: { override: { by: 'operator', reason: 'The operator said to publish it.' } },
      });
      expect(outcome.state['afterReview']).toBe('publish_as_is');
      expect(outcome.asked).toBe(true);
      expect(outcome.pushed).toBe(false);
      expect(outcome.state['prUrl']).toBeUndefined();
    });
  }

  it('reads nothing a decision could steer into the scan or the posture', () => {
    // 316 D9: a decider can be steered by what it reads, so it is never the
    // only gate: the scan and the posture it never reaches stay ahead of it.
    const reads = (task: WorkflowTask) =>
      JSON.stringify([task.when, task.inputBindings, task.dependsOn]);
    for (const gate of ['read-push-approval', 'scan-commit']) {
      expect(reads(taskOrThrow(gate) as WorkflowTask), gate).not.toMatch(/decide-|describe-pr/);
    }
  });
});

// ── What a publication hands the next round ────────────────────────────────

describe("Publish Local Changes — the commit is made under the commission's summary when no message is passed", () => {
  const PATCH_REF = 'gs://file-store/tenants/t_1/runs/r_1/steps/s_1/attempt/1/patch.json';
  const COMMISSION_RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const SUMMARY = {
    title: "Derive a publication's commit message from its commission",
    paragraph:
      "A publication with no commitMessage now commits under the summary its commission's coding agent wrote, read from the commission's run, instead of failing at its commit task.",
  };
  const commission = { runId: COMMISSION_RUN_ID, patchRef: PATCH_REF, summary: SUMMARY };

  function committedMessage(outcome: Outcome): string {
    const commit = outcome.inputs.get('commit')?.['commit'] as { message?: unknown } | undefined;
    if (typeof commit?.message !== 'string') throw new Error('the commit carried no message');
    return commit.message;
  }

  function expectWellFormed(message: string): void {
    const lines = message.split('\n');
    expect(lines).toHaveLength(3);
    const [title = '', blank, paragraph = ''] = lines;
    expect(title.length).toBeLessThan(72);
    expect(title.trim()).toBe(title);
    expect(blank).toBe('');
    expect(paragraph.length).toBeGreaterThan(0);
  }

  for (const [how, inputs] of [
    ['names the commission run', { patchRef: PATCH_REF, commission: COMMISSION_RUN_ID }],
    ['passes only its patchRef', { patchRef: PATCH_REF }],
  ] as const) {
    it(`commits with a well-formed message derived from the summary when the caller ${how}`, () => {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        commission,
        inputs: { owner: 'aflowai', repo: 'aflow', ...inputs },
      });
      expect(outcome.statuses.get('commit')).toBe('succeeded');
      expect(outcome.pushed).toBe(true);
      const message = committedMessage(outcome);
      expect(message).toBe(`${SUMMARY.title}\n\n${SUMMARY.paragraph}`);
      expectWellFormed(message);
      // The operation takes it as a commit message like any other.
      expect(
        HostFilePatchInputSchema.safeParse(outcome.inputs.get('commit')).success,
        'host.file.patch input',
      ).toBe(true);
    });
  }

  it('commits under the message the caller passed, and reads no commission for it', () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      commission,
      inputs: {
        owner: 'aflowai',
        repo: 'aflow',
        patchRef: PATCH_REF,
        commitMessage: 'Mine\n\nWhy.',
      },
    });
    expect(committedMessage(outcome)).toBe('Mine\n\nWhy.');
    expect(outcome.ran).not.toContain('find-commission');
    expect(outcome.ran).not.toContain('read-commission');
  });

  it('fails before anything is committed where no commission reported the patchRef, saying what to pass', () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      inputs: { owner: 'aflowai', repo: 'aflow', patchRef: PATCH_REF },
    });
    expect(outcome.statuses.get('find-commission')).toBe('failed');
    expect(outcome.ran).not.toContain('commit');
    expect(taskOrThrow('find-commission').failureInstruction).toContain('`commitMessage`');
    expect(taskOrThrow('read-commission').failureInstruction).toContain('`commitMessage`');
  });

  it('refuses a named run that is not the commission which reported the patchRef, naming the one that did', () => {
    const OTHER_RUN_ID = '9b2f1c3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c';
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      commission,
      inputs: { owner: 'aflowai', repo: 'aflow', patchRef: PATCH_REF, commission: OTHER_RUN_ID },
    });
    expect(outcome.outputs.get('check-commission')?.['decision']).toBe('refused');
    expect(outcome.statuses.get('commission-refused')).toBe('failed');
    expect(outcome.ran).not.toContain('read-commission');
    expect(outcome.ran).not.toContain('commit');
    const reason = String(outcome.inputs.get('commission-refused')?.['reason']);
    expect(reason).toContain(OTHER_RUN_ID);
    expect(reason).toContain(COMMISSION_RUN_ID);
    expect(reason).toContain('nothing was committed');
  });

  it('reads the summary of the run that reported the patchRef once the named one is found to be it', () => {
    const outcome = publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      commission,
      inputs: {
        owner: 'aflowai',
        repo: 'aflow',
        patchRef: PATCH_REF,
        commission: COMMISSION_RUN_ID,
      },
    });
    expect(outcome.outputs.get('check-commission')?.['decision']).toBe('confirmed');
    expect(outcome.statuses.get('commission-refused')).toBe('skipped');
    expect(outcome.inputs.get('read-commission')).toEqual({
      runId: COMMISSION_RUN_ID,
      compact: true,
    });
  });

  it('finds no commission for a patchRef reported on another folder, named or not', () => {
    for (const named of [{}, { commission: COMMISSION_RUN_ID }]) {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        commission: { ...commission, bindingId: 'folder-2' },
        inputs: { owner: 'aflowai', repo: 'aflow', patchRef: PATCH_REF, ...named },
      });
      expect(outcome.statuses.get('find-commission'), JSON.stringify(named)).toBe('failed');
      expect(outcome.ran).not.toContain('commit');
    }
    // This folder's runs of the Commission Change that reported this patchRef.
    expect(taskOrThrow('find-commission').inputTemplate).toMatchObject({
      slug: COMMISSION_CHANGE.bundle.workflow.slug,
      input: { field: 'bindingId' },
      succeeded: [{ taskId: 'commission', output: { path: 'patchRef' } }],
      status: ['completed'],
    });
  });

  it("holds the commission's summary to a title under 72 characters and one paragraph", () => {
    const validate = new AjvCtor({ allErrors: true, strict: false }).compile(
      COMMISSION_RESULT_SCHEMA,
    );
    expect(validate({ summary: SUMMARY, checks: 'the brief’s own report' })).toBe(true);
    for (const summary of [
      { ...SUMMARY, title: 'x'.repeat(72) },
      { ...SUMMARY, title: 'Two\nlines' },
      { ...SUMMARY, paragraph: 'One paragraph.\n\nAnd a second.' },
      { title: SUMMARY.title },
    ]) {
      expect(validate({ summary }), JSON.stringify(summary)).toBe(false);
    }
    expect(validate({})).toBe(false);
  });

  describe('a fix round publishes its patch onto the branch head it was made on', () => {
    /** The branch's head after the fix's commit lands on `HEAD`, the round's `baseSha`. */
    const FIXED = 'f'.repeat(40);
    const APPENDED = {
      ...COMMIT,
      sha: FIXED,
      baseSha: HEAD,
      appended: true,
      range: `${HEAD}..${FIXED}`,
      pushRange: `${ORIGIN_BASE}..${FIXED}`,
      pushRefspec: `${FIXED}:refs/heads/aflow/x`,
    };
    const fixRound = (extra: Partial<Scenario>) =>
      publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        commission,
        ...extra,
        inputs: {
          owner: 'aflowai',
          repo: 'aflow',
          patchRef: PATCH_REF,
          commission: COMMISSION_RUN_ID,
          baseSha: HEAD,
          ...extra.inputs,
        },
      });

    it('hands the commit its patchRef, the head as baseSha and a message, and publishes the appended head', () => {
      const outcome = fixRound({ commit: APPENDED });
      const sent = HostFilePatchInputSchema.parse(outcome.inputs.get('commit'));
      expect(sent.patchRef).toBe(PATCH_REF);
      expect(sent.commit).toMatchObject({
        branch: 'aflow/x',
        baseSha: HEAD,
        message: `${SUMMARY.title}\n\n${SUMMARY.paragraph}`,
      });
      expect(outcome.outputs.get('commit')).toMatchObject({
        state: 'applied',
        filesChanged: 1,
        commit: { sha: FIXED, appended: true },
      });
      expect(outcome.statuses.get(COMMIT_DROPPED_TASK_ID)).toBe('skipped');
      expect(outcome.inputs.get('check-commit')).toMatchObject({ sha: FIXED });
      expect(outcome.pushed).toBe(true);
    });

    it('still publishes a branch as it stands for `baseSha` alone, with no patchRef', () => {
      const outcome = publish({
        pushApproval: 'never',
        review: 'approve',
        decision: 'approved',
        asItStands: true,
      });
      expect(outcome.outputs.get('message-from')?.['decision']).toBe('as_it_stands');
      expect(outcome.inputs.get('commit')).not.toHaveProperty('patchRef');
      expect(outcome.statuses.get(COMMIT_DROPPED_TASK_ID)).toBe('skipped');
      expect(outcome.ran).toContain('check-commit');
      expect(outcome.pushed).toBe(true);
    });

    it('fails the run, naming the contradiction, where a named patch comes back as the branch as it stands', () => {
      const outcome = fixRound({ asItStands: true });
      expect(outcome.statuses.get(COMMIT_DROPPED_TASK_ID)).toBe('failed');
      expect(outcome.inputs.get(COMMIT_DROPPED_TASK_ID)).toEqual({
        reason: `The run named a change, but \`aflow/x\` came back as it stands at \`${STRANDED}\` with no commit made, so the change was not committed and nothing was pushed.`,
      });
      expect(outcome.ran).not.toContain('check-commit');
      expect(outcome.ran).not.toContain('review-commit');
      expect(outcome.asked).toBe(false);
      expect(outcome.pushed).toBe(false);
      expect(taskOrThrow(COMMIT_DROPPED_TASK_ID).failureInstruction).toBe(COMMIT_DROPPED);
      expect(COMMIT_DROPPED).toContain('no `patchRef` or `patch`');
    });
  });
});

describe('Publish Local Changes — a change with no message and no commission is refused at the start', () => {
  const entry = taskOrThrow('message-from');
  const base = {
    bindingId: 'folder-1',
    branch: 'aflow/x',
    owner: 'aflowai',
    repo: 'aflow',
    base: 'main',
  };

  it('is refused at input validation, before the run exists, naming what to pass', () => {
    for (const change of [
      { patch: 'diff --git a/a b/a' },
      { baseSha: 'a'.repeat(40), mergeFrom: 'b'.repeat(40) },
      // A run id beside no `patchRef` has nothing its summary can be checked against.
      { patch: 'diff --git a/a b/a', commission: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
      {
        baseSha: 'a'.repeat(40),
        mergeFrom: 'b'.repeat(40),
        commission: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      },
    ]) {
      const result = validateParentTaskInputs(entry, { ...base, ...change }, wf.runInputs);
      expect(result.ok, JSON.stringify(change)).toBe(false);
      if (result.ok) continue;
      expect(result.issues).toEqual([
        expect.objectContaining({ bindAs: 'commitMessage', code: 'MISSING_BINDAS' }),
      ]);
      const message = renderParentInputsValidationFailure(
        entry.taskId,
        result.issues,
        result.populatableBindAs,
      );
      expect(message).toContain('Cannot start');
      expect(message).toContain('`commitMessage`');
      expect(message).toContain('`patchRef`');
    }
  });

  it("starts with a message, with a commission's patchRef to take one from, or with nothing to commit", () => {
    for (const inputs of [
      { patch: 'diff --git a/a b/a', commitMessage: 'Fix\n\nWhy.' },
      { patchRef: 'gs://file-store/x/patch.json' },
      {
        patchRef: 'gs://file-store/x/patch.json',
        commission: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      },
      { patchRef: 'gs://file-store/x/patch.json', mergeFrom: 'b'.repeat(40) },
      { baseSha: 'a'.repeat(40) },
    ]) {
      expect(
        validateParentTaskInputs(entry, { ...base, ...inputs }, wf.runInputs).ok,
        JSON.stringify(inputs),
      ).toBe(true);
    }
  });

  it('is the entry task, so the start checks every input against it', () => {
    expect(
      selectFirstTaskForParentInputs(wf).ok && selectFirstTaskForParentInputs(wf),
    ).toMatchObject({
      task: { taskId: 'message-from' },
    });
    expect(runInputOrThrow('commitMessage').required).toBe(false);
    expect(runInputOrThrow('commitMessage').requiredWhen).toMatchObject({
      anyGiven: ['patch', 'mergeFrom'],
      noneGiven: ['patchRef'],
    });
  });
});

describe('Publish Local Changes — fix_before_merge hands the fix round its branch and base', () => {
  const MAJOR: Finding = {
    severity: 'major',
    file: 'src/a.ts',
    line: 3,
    claim: 'An edge is unhandled.',
    evidence: 'a.ts:3',
  };

  function keptLocal(commit: Record<string, unknown>): Outcome {
    return publish({
      pushApproval: 'unless-unreviewed',
      review: 'request_changes',
      decision: 'approved',
      findings: [MAJOR],
      commit,
      inputs: { owner: 'aflowai', repo: 'aflow', base: 'main' },
    });
  }

  it('carries fixRound with the exact Commission Change inputs — base the branch — where the base has not moved', () => {
    const outcome = keptLocal({ ...COMMIT, baseMoved: false });
    expect(outcome.state['afterReview']).toBe('fix_before_merge');
    expect(outcome.state['pushDecision']).toBe('keep_local');
    expect(outcome.pushed).toBe(false);
    expect(outcome.state['fixRound']).toEqual({
      branch: COMMIT.branch,
      headSha: COMMIT.sha,
      baseMovedSince: false,
      reviewRunId: REVIEW_RUN_ID,
      findings: outcome.state['findings'],
      commissionInputs: { base: COMMIT.branch },
    });
    expect(outcome.ran).not.toContain('hand-fix-round-merging');
  });

  it('adds mergeFrom: origin/<base> to the Commission Change inputs where the base moved', () => {
    const outcome = keptLocal({ ...COMMIT, baseMoved: true });
    expect(outcome.state['fixRound']).toMatchObject({
      branch: COMMIT.branch,
      headSha: COMMIT.sha,
      baseMovedSince: true,
      reviewRunId: REVIEW_RUN_ID,
      commissionInputs: { base: COMMIT.branch, mergeFrom: 'origin/main' },
    });
    expect(outcome.ran).not.toContain('hand-fix-round');
  });

  it('hands Commission Change exactly the inputs its own base and mergeFrom take', () => {
    const commission = COMMISSION_CHANGE.bundle.workflow;
    for (const moved of [false, true]) {
      const { commissionInputs } = keptLocal({ ...COMMIT, baseMoved: moved }).state['fixRound'] as {
        commissionInputs: Record<string, unknown>;
      };
      for (const [id, value] of Object.entries(commissionInputs)) {
        const declared = commission.runInputs?.find((input) => input.id === id);
        expect(declared, id).toBeDefined();
        const validate = new AjvCtor({ strict: false }).compile(declared?.schema ?? {});
        expect(validate(value), `${id}=${String(value)}`).toBe(true);
      }
    }
  });

  it('records no fixRound where the branch was published', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
      commit: { ...COMMIT, baseMoved: true },
    });
    expect(outcome.pushed).toBe(true);
    expect(outcome.state['fixRound']).toBeUndefined();
  });
});

// ── How deep the review reads, by the commit's shape ────────────────────────

/** What `host.file.patch` counts of a push's changes, area by area. */
function changesOf(
  total: { files: number; lines: number },
  deep: { files: number; lines: number } = { files: 0, lines: 0 },
  light: { files: number; lines: number } = { files: 0, lines: 0 },
) {
  return { ...total, areas: { deep, light } };
}

describe("Publish Local Changes — the review reads as deep as the commit's shape asks", () => {
  const decideDepth = (changes: unknown) =>
    decideByRules(
      WorkflowRunDecideInputSchema.parse({
        state: changes === undefined ? {} : { changes },
        rules: REVIEW_DEPTH_RULES,
        otherwise: REVIEW_DEPTH_OTHERWISE,
      }),
    );

  it('deep: any file under the schemas, the orchestrator, the host executor or a migration — however small the change', () => {
    const oneLine = decideDepth(changesOf({ files: 1, lines: 1 }, { files: 1, lines: 1 }));
    expect(oneLine).toMatchObject({ decision: 'deep', reason: DEEP_REASON });
    // No turn budget: a deep review reads the range through.
    expect(oneLine).not.toHaveProperty('value');
    // A test under a sensitive path is both light and deep, and deep wins.
    expect(
      decideDepth(changesOf({ files: 1, lines: 4 }, { files: 1, lines: 4 }, { files: 1, lines: 4 }))
        .decision,
    ).toBe('deep');
    // Large changes there are deep as well.
    expect(
      decideDepth(changesOf({ files: 40, lines: 4000 }, { files: 1, lines: 10 })).decision,
    ).toBe('deep');
  });

  it('brief: documentation and tests alone, whatever their size, budgeted in turns', () => {
    const docsOnly = decideDepth(
      changesOf({ files: 3, lines: 900 }, undefined, { files: 3, lines: 900 }),
    );
    expect(docsOnly).toEqual({
      decision: 'brief',
      reason: DOCS_TESTS_REASON,
      rule: 2,
      value: BRIEF_MAX_TURNS,
    });
  });

  it('brief: fewer than 30 changed lines outside the sensitive paths — and 30 is standard', () => {
    expect(decideDepth(changesOf({ files: 2, lines: 29 }))).toEqual({
      decision: 'brief',
      reason: SMALL_CHANGE_REASON,
      rule: 3,
      value: BRIEF_MAX_TURNS,
    });
    expect(decideDepth(changesOf({ files: 2, lines: 30 })).decision).toBe('standard');
  });

  it('standard: one binary file outside the sensitive paths, counted at its floor, is not a small change', () => {
    expect(decideDepth(changesOf({ files: 1, lines: HOST_BINARY_FILE_LINES })).decision).toBe(
      'standard',
    );
  });

  it('standard otherwise — code outside the sensitive paths, in 30 lines or more — with no turn budget', () => {
    const standard = decideDepth(
      changesOf({ files: 4, lines: 200 }, undefined, { files: 1, lines: 20 }),
    );
    expect(standard).toEqual({ decision: 'standard', reason: STANDARD_REASON, rule: null });
  });

  it('standard where the commit task reported no shape: an unmeasured change is never read as a small one', () => {
    expect(decideDepth(undefined)).toMatchObject({
      decision: 'standard',
      reason: UNMEASURED_REASON,
    });
  });

  it('names the sensitive paths and the documentation and tests as areas the commit task takes', () => {
    expect(HostPushAreasSchema.safeParse(REVIEW_DEPTH_AREAS).success).toBe(true);
    expect(REVIEW_DEPTH_AREAS.deep).toEqual([
      '**/CLAUDE.md',
      '**/AGENTS.md',
      'packages/schemas/**',
      'apps/aflow-orchestrator/**',
      'apps/aflow-executor-host/**',
      'packages/database/src/migrations/**',
      'packages/database/src/tenant/migrations/**',
    ]);
    // The decision reads the shape the commit task already reported.
    expect(taskOrThrow('decide-review-depth').inputBindings).toEqual({
      changes: { kind: 'task_output', taskId: 'commit', path: 'commit.pushChanges' },
    });
    expect(HostFilePatchOutputSchema.shape.commit.unwrap().shape).toHaveProperty('pushChanges');
  });

  for (const [label, changes, depth, maxTurns] of [
    [
      'a one-line schema change',
      changesOf({ files: 1, lines: 1 }, { files: 1, lines: 1 }),
      'deep',
      undefined,
    ],
    [
      'a docs-only change',
      changesOf({ files: 2, lines: 300 }, undefined, { files: 2, lines: 300 }),
      'brief',
      BRIEF_MAX_TURNS,
    ],
    ['a small code change', changesOf({ files: 1, lines: 12 }), 'brief', BRIEF_MAX_TURNS],
    ['a larger code change', changesOf({ files: 6, lines: 240 }), 'standard', undefined],
  ] as const) {
    it(`${label}: the review is started at \`${depth}\`${maxTurns === undefined ? ' with no turn budget' : ` with ${String(maxTurns)} turns`}, and its retry the same`, () => {
      const outcome = publish({
        pushApproval: 'unless-unreviewed',
        review: 'failed',
        retryReview: 'approve',
        decision: 'approved',
        commit: { ...COMMIT, pushChanges: changes },
      });
      for (const taskId of ['review-commit', 'retry-review']) {
        const start = WorkflowRunStartInputSchema.parse(outcome.inputs.get(taskId));
        const inputs = start.inputs ?? {};
        expect(inputs['depth'], taskId).toBe(depth);
        if (maxTurns === undefined) expect(inputs, taskId).not.toHaveProperty('maxTurns');
        else expect(inputs['maxTurns'], taskId).toBe(maxTurns);
        // Every value is one the review's own inputs accept.
        for (const input of REVIEW_LOCAL_CHANGES.bundle.workflow.runInputs ?? []) {
          if (inputs[input.id] === undefined) continue;
          const validate = new AjvCtor({ strict: false }).compile(input.schema ?? {});
          expect(validate(inputs[input.id]), `${taskId} ${input.id}`).toBe(true);
        }
      }
    });
  }
});

// ── A review that ended without a result is retried once ────────────────────

describe('Publish Local Changes — a review that ended without a result is retried once before the publication decides', () => {
  it('runs the retry where the first review returned no verdict, as a task of its own with the same inputs', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'failed',
      retryReview: 'approve',
      decision: 'approved',
    });
    expect(outcome.ran.indexOf('review-commit')).toBeLessThan(outcome.ran.indexOf('retry-review'));
    expect(outcome.statuses.get('retry-review')).toBe('succeeded');
    expect(outcome.inputs.get('retry-review')).toEqual(outcome.inputs.get('review-commit'));
    const retry = taskOrThrow('retry-review');
    expect(retry.maxAttempts).toBe(1);
    expect(retry.retryability).toBe('unsafe');
    expect(retry.optional).toBe(true);
  });

  it('decides on the verdict the retry returned: an approving retry pushes without asking', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'failed',
      retryReview: 'approve',
      decision: 'approved',
    });
    expect(outcome.inputs.get('decide-push')).toMatchObject({ state: { verdict: 'approve' } });
    expect(outcome.outputs.get('settle-after-review')?.['decision']).toBe('publish_as_is');
    expect(outcome.asked).toBe(false);
    expect(outcome.pushed).toBe(true);
    // The run names the review that counts, whose findings a fix round would be briefed from.
    expect(outcome.state['reviewRunId']).toBe(RETRY_RUN_ID);
    expect(outcome.inputs.get('read-review')).toEqual({ runId: RETRY_RUN_ID, compact: true });
  });

  it('decides on a retry that requested changes as on a first review that did: the branch stays local', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'failed',
      retryReview: 'request_changes',
      findings: [{ severity: 'major', file: 'a.ts', line: 3, claim: 'Wrong.', evidence: 'Here.' }],
      decision: 'approved',
      commit: { ...COMMIT, baseMoved: false },
    });
    expect(outcome.outputs.get('settle-after-review')?.['decision']).toBe('fix_before_merge');
    expect(outcome.state['fixRound']).toMatchObject({ reviewRunId: RETRY_RUN_ID });
    expect(outcome.pushed).toBe(false);
  });

  it('decides on its own where the retry ended without a result as well, and asks no one', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'failed',
      retryReview: 'failed',
      decision: 'declined',
    });
    expect(outcome.ran).toContain('retry-review');
    expect(outcome.outputs.get(REVIEW_FINISHED_TASK_ID)?.['decision']).toBe(REVIEW_UNFINISHED);
    expect(outcome.outputs.get('decide-push')).toMatchObject({
      decision: 'push',
      reason: INCOMPLETE_PUSH_REASON,
    });
    expect(outcome).toMatchObject({ asked: false, pushed: true });
    expect(outcome.ran).not.toContain('approve-push');
    expect(taskOrThrow('retry-review').name).toBe('Review the commit again, once');
  });

  it('runs no retry after a verdict, after a cancelled review, or where no review ran', () => {
    for (const review of ['approve', 'request_changes', 'comment'] as const) {
      expect(
        publish({ pushApproval: 'unless-unreviewed', review, decision: 'approved' }).ran,
        review,
      ).not.toContain('retry-review');
    }
    // A person cancelling the review answered it.
    expect(
      publish({ pushApproval: 'unless-unreviewed', review: 'cancelled', decision: 'approved' }).ran,
    ).not.toContain('retry-review');
    // A review whose start the platform refused is no ending to retry, and
    // the operator is asked: a refusal is no environmental failure.
    const notStarted = publish({
      pushApproval: 'unless-unreviewed',
      review: 'not-started',
      decision: 'approved',
    });
    expect(notStarted.ran).not.toContain('retry-review');
    expect(notStarted.outputs.get(REVIEW_FINISHED_TASK_ID)?.['decision']).toBe(REVIEW_REFUSED);
    expect(notStarted.outputs.get('decide-push')).toMatchObject({
      decision: 'ask',
      reason: REVIEW_REFUSED_GATE_REASON,
    });
    for (const pushApproval of ['always', 'never'] as const) {
      expect(publish({ pushApproval, review: 'failed', decision: 'approved' }).ran).not.toContain(
        'retry-review',
      );
    }
  });
});

describe('Publish Local Changes — a review retried in place records its final verdict', () => {
  it('records approve where the review failed once and its retry in place approved', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'failed',
      reviewNow: 'approve',
      decision: 'approved',
    });
    // The publication heard the first ending — no verdict — and its one
    // retry's, no verdict either, and decided the push itself.
    expect(outcome.outputs.get('review-commit')?.['verdict']).toBeNull();
    expect(outcome.outputs.get('retry-review')?.['verdict']).toBeNull();
    expect(outcome.asked).toBe(false);
    expect(outcome.state['incompleteReview']).toBe('push');
    // Its output carries the verdict of the review that counts — the retry's
    // run — as that run stands: its final attempt.
    expect(outcome.state['verdict']).toBe('approve');
    expect(outcome.inputs.get('read-review')).toEqual({ runId: RETRY_RUN_ID, compact: true });
  });

  it('records the verdict a first pass returned exactly as a retry that returned it', () => {
    const first = publish({
      pushApproval: 'unless-unreviewed',
      review: 'approve',
      decision: 'approved',
    });
    expect(first.state['verdict']).toBe('approve');
  });

  it('records no verdict where the review run has not completed', () => {
    const outcome = publish({
      pushApproval: 'unless-unreviewed',
      review: 'failed',
      decision: 'approved',
    });
    expect(outcome.state['verdict']).toBeNull();
  });

  it("reads the shepherd's verdict from the same task, which the run read re-projects from the review run", () => {
    const review = taskOrThrow('review-commit');
    // A retried review, read back through the publication's own projection.
    const firstEnding = projectTaskOutput(review.outputProjection ?? {}, reviewEnding('failed'), {
      inputs: { at: HEAD, from: ORIGIN_BASE },
    });
    expect(firstEnding.ok && firstEnding.value['outcome']).toBe('failed');
    expect(failedChildRunOf(review, firstEnding.ok ? firstEnding.value : null)).toBe(REVIEW_RUN_ID);
    const finalAttempt = taskOutputFromCompletedRun(
      review,
      firstEnding.ok ? firstEnding.value : {},
      {
        runId: REVIEW_RUN_ID,
        result: { output: { verdict: 'approve', reviewSummary: 'Read.', findings: [] } } as never,
      },
      { inputs: { at: HEAD, from: ORIGIN_BASE } },
    );
    expect(finalAttempt).toMatchObject({
      verdict: 'approve',
      outcome: 'completed',
      reviewRunId: REVIEW_RUN_ID,
      reviewed: { at: HEAD },
    });
  });
});

describe("Publish Local Changes — the repository and base are the folder's unless the caller names them", () => {
  /** A start naming only what the folder cannot say. */
  const MINIMAL = {
    bindingId: 'hb_aflow',
    patchRef: 'gs://file-store/x/patch.json',
    branch: 'aflow/x',
    baseSha: BASE,
    commitMessage: 'Fix the thing\n\nWhy it was broken.',
  };
  const TRUNK = { owner: 'aflowai', repo: 'aflow', defaultBranch: 'trunk' };

  function opened(inputs: Record<string, unknown>, folderOrigin?: Record<string, unknown> | null) {
    return publish({
      pushApproval: 'never',
      review: 'approve',
      decision: 'approved',
      inputs,
      ...(folderOrigin !== undefined ? { folderOrigin } : {}),
    });
  }

  /** Where each task that names the repository or the base pointed. */
  function targets(outcome: Outcome) {
    const params = (taskId: string) =>
      (outcome.inputs.get(taskId)?.['params'] ?? {}) as Record<string, unknown>;
    const commit = outcome.inputs.get('commit')?.['commit'] as Record<string, unknown> | undefined;
    return {
      commitBase: commit?.['pushBase'],
      pushBase: outcome.inputs.get('push')?.['pushBase'],
      readRepository: params('read-repository'),
      findPr: params('find-pr'),
      openPr: params('open-pr'),
    };
  }

  it('starts with only the folder, the change, the branch, its base sha and the message', () => {
    const entry = taskOrThrow('message-from');
    const result = validateParentTaskInputs(entry, MINIMAL, wf.runInputs);
    expect(result.ok).toBe(true);
    for (const id of ['owner', 'repo', 'base']) {
      expect(runInputOrThrow(id).required, id).toBe(false);
      // A default would stand in for the folder's own branch, which is the guess this removes.
      expect((runInputOrThrow(id).schema as { default?: unknown }).default, id).toBeUndefined();
    }
  });

  it("opens the pull request in the folder's repository, against its default branch", () => {
    const outcome = opened(MINIMAL, TRUNK);
    expect(outcome.pushed).toBe(true);
    expect(outcome.ran).not.toContain('repository-unknown');
    expect(targets(outcome)).toEqual({
      commitBase: 'trunk',
      pushBase: 'trunk',
      readRepository: { owner: 'aflowai', repo: 'aflow' },
      findPr: {
        owner: 'aflowai',
        repo: 'aflow',
        head: 'aflowai:aflow/x',
        base: 'trunk',
        state: 'open',
      },
      openPr: expect.objectContaining({
        owner: 'aflowai',
        repo: 'aflow',
        body: expect.objectContaining({ head: 'aflow/x', base: 'trunk' }),
      }),
    });
    expect(outcome.state['prUrl']).toBe('https://github.com/aflowai/aflow/pull/7');
  });

  it("takes each of `owner`, `repo` and `base` the caller passes over the folder's", () => {
    const overridden = targets(
      opened({ ...MINIMAL, owner: 'fork-owner', repo: 'fork', base: 'release' }, TRUNK),
    );
    expect(overridden.commitBase).toBe('release');
    expect(overridden.pushBase).toBe('release');
    expect(overridden.readRepository).toEqual({ owner: 'fork-owner', repo: 'fork' });
    expect(overridden.openPr).toMatchObject({
      owner: 'fork-owner',
      repo: 'fork',
      body: { head: 'aflow/x', base: 'release' },
    });

    // One override alone leaves the other two the folder's.
    const baseOnly = targets(opened({ ...MINIMAL, base: 'release' }, TRUNK));
    expect(baseOnly.readRepository).toEqual({ owner: 'aflowai', repo: 'aflow' });
    expect(baseOnly.openPr).toMatchObject({ body: { base: 'release' } });
  });

  it('stops before committing where neither the caller nor the folder names them, saying what to pass', () => {
    for (const folderOrigin of [null, { owner: 'aflowai', repo: 'aflow' }]) {
      const outcome = opened(MINIMAL, folderOrigin);
      expect(outcome.ran, JSON.stringify(folderOrigin)).toContain('repository-unknown');
      expect(outcome.statuses.get('repository-unknown')).toBe('failed');
      expect(outcome.ran).not.toContain('commit');
      expect(outcome.pushed).toBe(false);
    }
    expect(taskOrThrow('repository-unknown').inputTemplate).toEqual({
      reason: REPOSITORY_UNKNOWN_FAILURE,
    });
    expect(REPOSITORY_UNKNOWN_FAILURE).toContain('Nothing was committed');
    expect(REPOSITORY_UNKNOWN_FAILURE).toContain('`owner` and `repo`');
    expect(REPOSITORY_UNKNOWN_FAILURE).toContain('`base` for the branch');

    // A folder off GitHub publishes once the caller names all three.
    const named = opened({ ...MINIMAL, owner: 'aflowai', repo: 'aflow', base: 'main' }, null);
    expect(named.ran).not.toContain('repository-unknown');
    expect(named.pushed).toBe(true);
  });
});

describe('Publish Local Changes — the push gate under the space autonomy full (Plan 345 C)', () => {
  const full = { autonomy: { autonomy: 'full', storeUpdates: 'follow-catalog' } };
  const reviewed = { scanClean: true, posture: 'unless-unreviewed', overrideCheck: 'none' };
  const decide = (state: Record<string, unknown>) =>
    decideByRules({ state, rules: [...PUSH_GATE_RULES], otherwise: PUSH_GATE_OTHERWISE }).decision;

  it.each<[string, Record<string, unknown>]>([
    ['a blocker', { afterReview: 'publish_as_is', severest: 'blocker', verdict: 'approve' }],
    ['a major', { afterReview: 'publish_as_is', severest: 'major', verdict: 'approve' }],
    ['a review a person cancelled', { verdict: null }],
  ])('keeps the branch local for the Helmsman over %s, where it asked before', (_why, review) => {
    expect(decide({ ...reviewed, ...review })).toBe('ask');
    expect(decide({ ...reviewed, ...review, ...full })).toBe('keep_local');
  });

  it.each([
    ['push', 'push'],
    ['fix', 'keep_local'],
    ['hold', 'keep_local'],
  ] as const)(
    'follows the decision %s on a review that could not finish alike under every autonomy, asking no one',
    (incompleteReview, decision) => {
      const state = { ...reviewed, verdict: null, incompleteReview };
      expect(decide(state)).toBe(decision);
      expect(decide({ ...state, ...full })).toBe(decision);
    },
  );

  it.each<[string, Record<string, unknown>]>([
    ['a scan that did not clear the range', { ...reviewed, scanClean: false }],
    ['an always folder', { ...reviewed, posture: 'always' }],
    [
      'the operator’s own word',
      {
        ...reviewed,
        afterReview: 'publish_as_is',
        overrideBy: 'operator',
        overrideCheck: 'operator',
      },
    ],
  ])('still asks over %s', (_why, state) => {
    expect(decide({ ...state, ...full })).toBe('ask');
  });

  it('pushes over minor findings as before', () => {
    expect(
      decide({
        ...reviewed,
        ...full,
        afterReview: 'publish_as_is',
        severest: 'minor',
        verdict: 'approve',
      }),
    ).toBe('push');
  });

  it('reads the autonomy from the space at dispatch', () => {
    expect(taskOrThrow('decide-push').inputBindings?.['autonomy']).toEqual({
      kind: 'space_autonomy',
    });
  });
});

// The operator's decision of 2026-12-05: where a review cannot finish, the
// publication decides, and the operator is not asked.
describe('Publish Local Changes — a review that could not finish is decided by the publication, never the operator', () => {
  const ENVIRONMENT = { value: 'environment', confidence: 0.95 } as const;
  const CHANGE = { value: 'change', confidence: 0.95 } as const;

  function published(extra: Partial<Scenario>): Outcome {
    return publish({
      pushApproval: 'unless-unreviewed',
      review: 'failed',
      decision: 'declined',
      inputs: { owner: 'aflowai', repo: 'aflow' },
      ...extra,
    });
  }

  /** No pause: the approval never ran, and its answer was never read. */
  function expectNoPause(outcome: Outcome, label: string): void {
    expect(outcome.asked, label).toBe(false);
    expect(outcome.ran, label).not.toContain('approve-push');
    expect(outcome.statuses.get('approve-push'), label).toBe('skipped');
  }

  /** The decision and its reason, as the pull request is handed them and the run records them. */
  function expectRecorded(
    outcome: Outcome,
    decision: string,
    reason: string,
    pushReason: string,
    label: string,
  ): void {
    expect(outcome.outputs.get(DECIDE_INCOMPLETE_REVIEW_TASK_ID), label).toEqual({
      decision,
      reason,
    });
    expect(outcome.inputs.get('describe-pr')?.['incompleteReview'], label).toEqual({
      decision,
      reason,
    });
    expect(
      HostCommitDescribeInputSchema.parse(outcome.inputs.get('describe-pr')).incompleteReview,
      label,
    ).toEqual({ decision, reason });
    expect(outcome.state, label).toMatchObject({
      incompleteReview: decision,
      incompleteReviewReason: reason,
      pushReason,
    });
  }

  it.each([
    ['the harness died on the review and on its retry', { review: 'failed' as const }],
    [
      "the review's build failed outside the change: it commented over nothing",
      { review: 'comment' as const, findings: [], reviewFailureAnswer: ENVIRONMENT },
    ],
    [
      "the review's checks failed outside the change: it requested changes over nothing",
      { review: 'request_changes' as const, findings: [], reviewFailureAnswer: ENVIRONMENT },
    ],
  ])(
    'pushes on its own decision where %s, with no approve-push pause',
    (label, scenario: Partial<Scenario>) => {
      for (const decision of ['approved', 'declined'] as const) {
        const outcome = published({ ...scenario, decision });
        expectNoPause(outcome, label);
        expect(outcome.pushed, label).toBe(true);
        expect(outcome.ran, label).toContain('open-pr');
        const reason =
          scenario.reviewFailureAnswer === undefined
            ? INCOMPLETE_UNFINISHED_PUSH_REASON
            : INCOMPLETE_ENVIRONMENT_PUSH_REASON;
        expectRecorded(outcome, 'push', reason, INCOMPLETE_PUSH_REASON, label);
        // The rounds rule weighed nothing: there were no findings of the change to weigh.
        expect(outcome.ran, label).not.toContain('settle-after-review');
        expect(outcome.state['afterReview'], label).toBeNull();
      }
    },
  );

  it('keeps the branch for a fix round, asking no one, where the model places the failure in the change', () => {
    const outcome = published({
      review: 'comment',
      findings: [],
      reviewFailureAnswer: CHANGE,
      commit: { ...COMMIT, baseMoved: false },
    });
    expectNoPause(outcome, 'change');
    expect(outcome.pushed).toBe(false);
    expect(outcome.ran).not.toContain('open-pr');
    expectRecorded(
      outcome,
      'fix',
      INCOMPLETE_FIX_REASON,
      expect.stringContaining(INCOMPLETE_FIX_GATE_REASON) as unknown as string,
      'change',
    );
    expect(outcome.outputs.get('decide-push')?.['fixRound']).toBe(FIX_ROUND_WANTED);
    expect(outcome.state['fixRound']).toMatchObject({
      reviewRunId: REVIEW_RUN_ID,
      commissionInputs: { base: 'aflow/x' },
    });
  });

  it.each<[string, Partial<Scenario>, string | null]>([
    ['the model answers below its bar', {}, null],
    ['the model step fails', { reviewFailureAnswer: 'fails' }, LOCATE_REVIEW_FAILURE_TASK_ID],
  ])('holds the branch, asking no one, where %s', (label, extra, failed) => {
    const outcome = published({ review: 'comment', findings: [], ...extra });
    expectNoPause(outcome, label);
    expect(outcome.pushed, label).toBe(false);
    expectRecorded(outcome, 'hold', INCOMPLETE_UNPLACED_REASON, INCOMPLETE_HOLD_REASON, label);
    if (failed !== null) {
      expect([...outcome.statuses].filter(([, s]) => s === 'failed')).toEqual([[failed, 'failed']]);
    }
  });

  it('holds the branch, asking no one, where the folder declares no checks: nothing on the machine built the change', () => {
    for (const review of ['failed', 'comment'] as const) {
      const outcome = published({ review, check: 'skipped' });
      expectNoPause(outcome, review);
      expect(outcome.pushed, review).toBe(false);
      expectRecorded(outcome, 'hold', INCOMPLETE_NO_CHECKS_REASON, INCOMPLETE_HOLD_REASON, review);
    }
  });

  it('decides from the evidence: which checks ran, what passed, and where the failure lies', () => {
    const outcome = published({
      review: 'comment',
      findings: [],
      reviewFailureAnswer: ENVIRONMENT,
    });
    const asked = AiDecideInputSchema.parse(outcome.inputs.get(LOCATE_REVIEW_FAILURE_TASK_ID));
    expect(asked.questions).toEqual({ [REVIEW_FAILURE_QUESTION_NAME]: REVIEW_FAILURE_QUESTION });
    expect(asked).not.toHaveProperty('model');
    expect(asked.state).toEqual({
      review: { verdict: 'comment', summary: 'Read.', findings: [] },
      folderChecks: {
        summary: checkResult('passed')['summary'],
        tail: checkResult('passed')['tail'],
      },
    });
    expect(outcome.inputs.get(DECIDE_INCOMPLETE_REVIEW_TASK_ID)).toMatchObject({
      // `skipped` is true only where the folder declares no checks; a run that passed leaves it null.
      state: { review: REVIEW_UNJUDGED, failureLies: 'environment', checksSkipped: null },
    });
    // A review with no result asks no model: its harness or run is the failure.
    const died = published({ review: 'failed' });
    expect(died.ran).not.toContain(LOCATE_REVIEW_FAILURE_TASK_ID);
    expect(died.inputs.get(DECIDE_INCOMPLETE_REVIEW_TASK_ID)).toMatchObject({
      state: { review: REVIEW_UNFINISHED, checksSkipped: null },
    });
  });

  it('never runs where the review finished: an approval or a defect stays the rounds rule’s', () => {
    for (const [review, findings] of [
      ['approve', []],
      [
        'request_changes',
        [{ severity: 'major', file: 'a.ts', line: 3, claim: 'Wrong.', evidence: 'Here.' }],
      ],
    ] as const) {
      const outcome = published({ review, findings });
      expect(outcome.outputs.get(REVIEW_FINISHED_TASK_ID)?.['decision'], review).toBe(
        REVIEW_FINISHED,
      );
      expect(outcome.statuses.get(DECIDE_INCOMPLETE_REVIEW_TASK_ID), review).toBe('skipped');
      expect(outcome.ran, review).toContain('settle-after-review');
      expect(outcome.state['incompleteReview'], review).toBeUndefined();
      expect(outcome.inputs.get('describe-pr'), review).not.toHaveProperty('incompleteReview');
    }
  });

  it.each<[string, Partial<Scenario>]>([
    ['the platform refused to start the review, an edited copy', { review: 'not-started' }],
    [
      'the platform refused to start the retry, after the harness died',
      { review: 'failed', retryReview: 'not-started' },
    ],
    ['the review paused for what only an operator can supply, twice', { review: 'paused' }],
  ])(
    'keeps the approve-push ask where %s, while an environmental failure decides on its own',
    (label, scenario) => {
      for (const decision of ['approved', 'declined'] as const) {
        const refused = published({ ...scenario, decision });
        expect(refused.outputs.get(REVIEW_FINISHED_TASK_ID)?.['decision'], label).toBe(
          REVIEW_REFUSED,
        );
        // The publication does not decide past a refusal: nothing of its own runs.
        expect(refused.ran, label).not.toContain(LOCATE_REVIEW_FAILURE_TASK_ID);
        expect(refused.statuses.get(DECIDE_INCOMPLETE_REVIEW_TASK_ID), label).toBe('skipped');
        expect(refused.state['incompleteReview'], label).toBeUndefined();
        expect(refused.ran, label).toContain('approve-push');
        expect(refused, label).toMatchObject({ asked: true, pushed: decision === 'approved' });
        expect(refused.state, label).toMatchObject({
          pushDecision: 'ask',
          pushReason: REVIEW_REFUSED_GATE_REASON,
        });
      }
      // Under the autonomy `full` the ask becomes a branch kept local, never a push.
      const full = published({ ...scenario, autonomy: 'full' });
      expect(full, label).toMatchObject({ asked: false, pushed: false });
      expect(full.state, label).toMatchObject({
        pushDecision: 'keep_local',
        pushReason: REVIEW_REFUSED_GATE_REASON_FULL,
      });
      // Beside it, a review whose harness died twice is an environmental
      // failure: the publication pushes on its own, asking no one.
      const died = published({ review: 'failed', decision: 'declined' });
      expectNoPause(died, label);
      expect(died.outputs.get(REVIEW_FINISHED_TASK_ID)?.['decision'], label).toBe(
        REVIEW_UNFINISHED,
      );
      expect(died, label).toMatchObject({ asked: false, pushed: true });
      expect(died.state['incompleteReview'], label).toBe('push');
    },
  );

  it('still asks over a review a person cancelled: that is their answer, not a failure', () => {
    const outcome = published({ review: 'cancelled', decision: 'approved' });
    expect(outcome.outputs.get(REVIEW_FINISHED_TASK_ID)?.['decision']).toBe(REVIEW_CANCELLED);
    expect(outcome.statuses.get(DECIDE_INCOMPLETE_REVIEW_TASK_ID)).toBe('skipped');
    expect(outcome).toMatchObject({ asked: true, pushed: true });
  });

  it.each(['unscanned', 'allowed'] as const)(
    'still stops at the approval where the scan left %s lines unread, whatever became of the review',
    (scan) => {
      for (const review of ['failed', 'not-started', 'comment'] as const) {
        const declined = published({ review, scan, findings: [], decision: 'declined' });
        expect(declined.asked, `${scan}, ${review}`).toBe(true);
        expect(declined.pushed, `${scan}, ${review}`).toBe(false);
        // No review runs over a range the scan did not clear, so nothing decides in its place.
        expect(declined.ran, `${scan}, ${review}`).not.toContain('review-commit');
        expect(declined.ran, `${scan}, ${review}`).not.toContain(DECIDE_INCOMPLETE_REVIEW_TASK_ID);
        expect(declined.state['pushDecision'], `${scan}, ${review}`).toBe('ask');
      }
    },
  );

  it('pushes only on the receipt of checks that passed on this commit: the merge waits for CI', () => {
    const outcome = published({ review: 'failed' });
    expect(outcome.pushed).toBe(true);
    const pushInput = outcome.inputs.get('push') as { check: { receipt: unknown } };
    expect(pushInput.check.receipt).toBe(CHECK_RECEIPT.passed);
    // A failed check stops the run before any review, so nothing decides over it.
    const red = published({ review: 'failed', check: 'failed' });
    expect(red.pushed).toBe(false);
    expect(red.ran).not.toContain('review-commit');
    expect(red.ran).not.toContain(DECIDE_INCOMPLETE_REVIEW_TASK_ID);
  });
});
