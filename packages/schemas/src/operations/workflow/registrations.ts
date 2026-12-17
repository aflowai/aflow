import type { z } from 'zod';
import type { OperationRegistration } from '../../catalog/operationCatalog.js';
import { emittedPayloadField } from './emittedFieldBounds.js';
import type {
  WorkflowPutInputSchema as WorkflowPutInputSchemaT,
  WorkflowPutOutputSchema as WorkflowPutOutputSchemaT,
  WorkflowPatchInputSchema as WorkflowPatchInputSchemaT,
  WorkflowPatchOutputSchema as WorkflowPatchOutputSchemaT,
  WorkflowGetInputSchema as WorkflowGetInputSchemaT,
  WorkflowGetOutputSchema as WorkflowGetOutputSchemaT,
  WorkflowListInputSchema as WorkflowListInputSchemaT,
  WorkflowListOutputSchema as WorkflowListOutputSchemaT,
} from './manage.js';
import type {
  WorkflowRunStartInputSchema as WorkflowRunStartInputSchemaT,
  WorkflowRunStartOutputSchema as WorkflowRunStartOutputSchemaT,
} from './runStart.js';
import type {
  WorkflowRunResumeInputSchema as WorkflowRunResumeInputSchemaT,
  WorkflowRunResumeOutputSchema as WorkflowRunResumeOutputSchemaT,
} from './runResume.js';
import type {
  WorkflowRunCancelInputSchema as WorkflowRunCancelInputSchemaT,
  WorkflowRunCancelOutputSchema as WorkflowRunCancelOutputSchemaT,
} from './runCancelOp.js';
import type {
  WorkflowRunFailInputSchema as WorkflowRunFailInputSchemaT,
  WorkflowRunFailOutputSchema as WorkflowRunFailOutputSchemaT,
} from './runFailOp.js';
import type {
  WorkflowRunDetailInputSchema as WorkflowRunDetailInputSchemaT,
  WorkflowRunDetailOutputSchema as WorkflowRunDetailOutputSchemaT,
} from './runDetail.js';
import type {
  WorkflowRunListAttentionInputSchema as WorkflowRunListAttentionInputSchemaT,
  WorkflowRunListAttentionOutputSchema as WorkflowRunListAttentionOutputSchemaT,
} from './runAttention.js';
import type {
  WorkflowRunListInputSchema as WorkflowRunListInputSchemaT,
  WorkflowRunListOutputSchema as WorkflowRunListOutputSchemaT,
} from './runList.js';
import type {
  WorkflowRunDecideInputSchema as WorkflowRunDecideInputSchemaT,
  WorkflowRunDecideOutputSchema as WorkflowRunDecideOutputSchemaT,
} from './runDecide.js';
import type {
  WorkflowRunDeriveInputSchema as WorkflowRunDeriveInputSchemaT,
  WorkflowRunDeriveOutputSchema as WorkflowRunDeriveOutputSchemaT,
} from './runDerive.js';
import type {
  WorkflowEvaluateInputSchema as WorkflowEvaluateInputSchemaT,
  WorkflowEvaluateOutputSchema as WorkflowEvaluateOutputSchemaT,
} from './evaluate.js';
import type {
  WorkflowLearnInputSchema as WorkflowLearnInputSchemaT,
  WorkflowLearnOutputSchema as WorkflowLearnOutputSchemaT,
} from './learnOp.js';
import type {
  WorkflowLedgerGetInputSchema as WorkflowLedgerGetInputSchemaT,
  WorkflowLedgerGetOutputSchema as WorkflowLedgerGetOutputSchemaT,
} from './ledgerGet.js';
import type {
  WorkflowWaitInputSchema as WorkflowWaitInputSchemaT,
  WorkflowWaitOutputSchema as WorkflowWaitOutputSchemaT,
} from './wait.js';
import type {
  WorkflowCampaignStartInputSchema as WorkflowCampaignStartInputSchemaT,
  WorkflowCampaignStartOutputSchema as WorkflowCampaignStartOutputSchemaT,
  WorkflowCampaignGetInputSchema as WorkflowCampaignGetInputSchemaT,
  WorkflowCampaignGetOutputSchema as WorkflowCampaignGetOutputSchemaT,
  WorkflowCampaignListInputSchema as WorkflowCampaignListInputSchemaT,
  WorkflowCampaignListOutputSchema as WorkflowCampaignListOutputSchemaT,
  WorkflowCampaignUpdateInputSchema as WorkflowCampaignUpdateInputSchemaT,
  WorkflowCampaignUpdateOutputSchema as WorkflowCampaignUpdateOutputSchemaT,
  WorkflowCampaignEndInputSchema as WorkflowCampaignEndInputSchemaT,
  WorkflowCampaignEndOutputSchema as WorkflowCampaignEndOutputSchemaT,
  WorkflowCampaignRefreshInputSchema as WorkflowCampaignRefreshInputSchemaT,
  WorkflowCampaignRefreshOutputSchema as WorkflowCampaignRefreshOutputSchemaT,
  WorkflowCampaignReadInputSchema as WorkflowCampaignReadInputSchemaT,
  WorkflowCampaignReadOutputSchema as WorkflowCampaignReadOutputSchemaT,
} from './campaignOps.js';

interface WorkflowRegistrationSchemas {
  WorkflowPutInputSchema: typeof WorkflowPutInputSchemaT;
  WorkflowPutOutputSchema: typeof WorkflowPutOutputSchemaT;
  WorkflowPatchInputSchema: typeof WorkflowPatchInputSchemaT;
  WorkflowPatchOutputSchema: typeof WorkflowPatchOutputSchemaT;
  WorkflowGetInputSchema: typeof WorkflowGetInputSchemaT;
  WorkflowGetOutputSchema: typeof WorkflowGetOutputSchemaT;
  WorkflowListInputSchema: typeof WorkflowListInputSchemaT;
  WorkflowListOutputSchema: typeof WorkflowListOutputSchemaT;
  WorkflowRunStartInputSchema: typeof WorkflowRunStartInputSchemaT;
  WorkflowRunStartOutputSchema: typeof WorkflowRunStartOutputSchemaT;
  WorkflowRunResumeInputSchema: typeof WorkflowRunResumeInputSchemaT;
  WorkflowRunResumeOutputSchema: typeof WorkflowRunResumeOutputSchemaT;
  WorkflowRunCancelInputSchema: typeof WorkflowRunCancelInputSchemaT;
  WorkflowRunCancelOutputSchema: typeof WorkflowRunCancelOutputSchemaT;
  WorkflowRunFailInputSchema: typeof WorkflowRunFailInputSchemaT;
  WorkflowRunFailOutputSchema: typeof WorkflowRunFailOutputSchemaT;
  WorkflowRunDetailInputSchema: typeof WorkflowRunDetailInputSchemaT;
  WorkflowRunDetailOutputSchema: typeof WorkflowRunDetailOutputSchemaT;
  WorkflowRunListAttentionInputSchema: typeof WorkflowRunListAttentionInputSchemaT;
  WorkflowRunListAttentionOutputSchema: typeof WorkflowRunListAttentionOutputSchemaT;
  WorkflowRunListInputSchema: typeof WorkflowRunListInputSchemaT;
  WorkflowRunListOutputSchema: typeof WorkflowRunListOutputSchemaT;
  WorkflowRunDecideInputSchema: typeof WorkflowRunDecideInputSchemaT;
  WorkflowRunDecideOutputSchema: typeof WorkflowRunDecideOutputSchemaT;
  WorkflowRunDeriveInputSchema: typeof WorkflowRunDeriveInputSchemaT;
  WorkflowRunDeriveOutputSchema: typeof WorkflowRunDeriveOutputSchemaT;
  WorkflowEvaluateInputSchema: typeof WorkflowEvaluateInputSchemaT;
  WorkflowEvaluateOutputSchema: typeof WorkflowEvaluateOutputSchemaT;
  WorkflowLearnInputSchema: typeof WorkflowLearnInputSchemaT;
  WorkflowLearnOutputSchema: typeof WorkflowLearnOutputSchemaT;
  WorkflowLedgerGetInputSchema: typeof WorkflowLedgerGetInputSchemaT;
  WorkflowLedgerGetOutputSchema: typeof WorkflowLedgerGetOutputSchemaT;
  WorkflowWaitInputSchema: typeof WorkflowWaitInputSchemaT;
  WorkflowWaitOutputSchema: typeof WorkflowWaitOutputSchemaT;
  WorkflowCampaignStartInputSchema: typeof WorkflowCampaignStartInputSchemaT;
  WorkflowCampaignStartOutputSchema: typeof WorkflowCampaignStartOutputSchemaT;
  WorkflowCampaignGetInputSchema: typeof WorkflowCampaignGetInputSchemaT;
  WorkflowCampaignGetOutputSchema: typeof WorkflowCampaignGetOutputSchemaT;
  WorkflowCampaignListInputSchema: typeof WorkflowCampaignListInputSchemaT;
  WorkflowCampaignListOutputSchema: typeof WorkflowCampaignListOutputSchemaT;
  WorkflowCampaignUpdateInputSchema: typeof WorkflowCampaignUpdateInputSchemaT;
  WorkflowCampaignUpdateOutputSchema: typeof WorkflowCampaignUpdateOutputSchemaT;
  WorkflowCampaignEndInputSchema: typeof WorkflowCampaignEndInputSchemaT;
  WorkflowCampaignEndOutputSchema: typeof WorkflowCampaignEndOutputSchemaT;
  WorkflowCampaignRefreshInputSchema: typeof WorkflowCampaignRefreshInputSchemaT;
  WorkflowCampaignRefreshOutputSchema: typeof WorkflowCampaignRefreshOutputSchemaT;
  WorkflowCampaignReadInputSchema: typeof WorkflowCampaignReadInputSchemaT;
  WorkflowCampaignReadOutputSchema: typeof WorkflowCampaignReadOutputSchemaT;
}

export function createWorkflowOperationRegistrations(
  schemas: WorkflowRegistrationSchemas,
): OperationRegistration[] {
  const {
    WorkflowPutInputSchema,
    WorkflowPutOutputSchema,
    WorkflowPatchInputSchema,
    WorkflowPatchOutputSchema,
    WorkflowGetInputSchema,
    WorkflowGetOutputSchema,
    WorkflowListInputSchema,
    WorkflowListOutputSchema,
    WorkflowRunStartInputSchema,
    WorkflowRunStartOutputSchema,
    WorkflowRunResumeInputSchema,
    WorkflowRunResumeOutputSchema,
    WorkflowRunCancelInputSchema,
    WorkflowRunCancelOutputSchema,
    WorkflowRunFailInputSchema,
    WorkflowRunFailOutputSchema,
    WorkflowRunDetailInputSchema,
    WorkflowRunDetailOutputSchema,
    WorkflowRunListAttentionInputSchema,
    WorkflowRunListAttentionOutputSchema,
    WorkflowRunListInputSchema,
    WorkflowRunListOutputSchema,
    WorkflowRunDecideInputSchema,
    WorkflowRunDecideOutputSchema,
    WorkflowRunDeriveInputSchema,
    WorkflowRunDeriveOutputSchema,
    WorkflowEvaluateInputSchema,
    WorkflowEvaluateOutputSchema,
    WorkflowLearnInputSchema,
    WorkflowLearnOutputSchema,
    WorkflowLedgerGetInputSchema,
    WorkflowLedgerGetOutputSchema,
    WorkflowWaitInputSchema,
    WorkflowWaitOutputSchema,
    WorkflowCampaignStartInputSchema,
    WorkflowCampaignStartOutputSchema,
    WorkflowCampaignGetInputSchema,
    WorkflowCampaignGetOutputSchema,
    WorkflowCampaignListInputSchema,
    WorkflowCampaignListOutputSchema,
    WorkflowCampaignUpdateInputSchema,
    WorkflowCampaignUpdateOutputSchema,
    WorkflowCampaignEndInputSchema,
    WorkflowCampaignEndOutputSchema,
    WorkflowCampaignRefreshInputSchema,
    WorkflowCampaignRefreshOutputSchema,
    WorkflowCampaignReadInputSchema,
    WorkflowCampaignReadOutputSchema,
  } = schemas;

  return [
    // --- workflow.manage.* ---
    {
      stepType: 'workflow',
      group: 'manage',
      verb: 'put',
      name: 'Create Workflow',
      actionLabel: 'Creating workflow\u2026',
      semanticDescription:
        'Create a workflow as a draft. It runs once the operator approves it; changes to an existing workflow go through workflow.manage.patch. ' +
        'A workflow is a complete unit combining outcomes, tasks, iteration policy, and learnings. ' +
        'Workflows support three modes: optimization (same tasks, improve via learnings), ' +
        'process (different input each run), and project (one-shot).',
      tags: ['workflow', 'manage'],
      groupDisplayName: 'Workflow Management',
      groupDescription:
        'Create, read, update, and list workflows — structured iterative work units with outcomes, tasks, and learnings.',
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Create a workflow as a draft for the operator to approve.',
        whenToUse: [
          'Setting up an optimization loop (ML tuning, prompt engineering)',
          'Defining a recurring process with quality outcomes',
          'Planning a complex multi-step project',
        ],
        whenNotToUse: [
          'Simple one-off task — just run a flow directly',
          'Changing a workflow that already exists — use workflow.manage.patch; a definition change becomes a proposal',
        ],
        pitfalls: [
          'Slug must be URL-safe lowercase (a-z, 0-9, hyphens)',
          'Each task needs either an agent or an operation to execute',
          'Fails if the slug already exists — there is no replace',
          'The workflow is created as a draft; the operator approves it, and it cannot run until then',
        ],
        minimalExampleInput: {
          slug: 'lead-scoring-optimizer',
          name: 'Lead Scoring Optimizer',
          outcomes: [
            {
              id: 'target-f1',
              name: 'Target F1 Score',
              evaluator: { type: 'threshold', metric: 'f1_score', operator: 'gt', target: 0.85 },
            },
          ],
          mode: 'optimization',
          tasks: [
            {
              taskId: 'prepare-data',
              name: 'Prepare Data',
              goal: 'Clean and prepare the labeled examples',
              type: 'agent',
            },
            {
              taskId: 'train-model',
              name: 'Train Model',
              goal: 'Train and evaluate the scoring model',
              type: 'agent',
              dependsOn: ['prepare-data'],
            },
            {
              taskId: 'record-results',
              name: 'Record Results',
              goal: 'Store metrics and recommendations for the next run',
              type: 'agent',
              dependsOn: ['train-model'],
            },
          ],
        },
      },
      accessMode: 'write',
      inputZod: WorkflowPutInputSchema,
      outputZod: WorkflowPutOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'manage',
      verb: 'patch',
      name: 'Patch Workflow',
      actionLabel: 'Patching skill\u2026',
      semanticDescription:
        'Apply a targeted change to an existing skill via RFC 6902 JSON Patch. ' +
        'Use for bumping the run budget, retiring a skill (status completed or abandoned), renaming, ' +
        'tweaking a single task, or changing the skill goal / campaign contract via ' +
        '`/goal` and `/campaign/fields/{key}` paths. Definition-touching patches (tasks, ' +
        'outcomes, goal, campaign) are staged as a workflow_refinement proposal for operator ' +
        'review; metadata patches (budget, name, a status other than approved) apply directly. ' +
        'The ops apply together to a copy, and the result is validated as a whole. ' +
        'Approving a skill is the operator\u2019s, never a patch.',
      tags: ['workflow', 'manage', 'patch'],
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Patch a skill with RFC 6902 ops (budget, status, task, goal, campaign field).',
        whenToUse: [
          'Bumping budget.maxRuns when the agent hits the cap mid-optimization',
          'Renaming or retuning a single task without touching the rest',
          'Changing the skill goal (replace /goal) or a campaign field (/campaign/fields/{key})',
          'Adding a branch to a fork: add the task, then add /tasks/{source}/routes/- with { when: "output.<path> == <literal>", enable: [<new task>] }',
          'Redesigning one task of a composed skill: pass recompose.task, a compose-skill draft task with that taskId, alone or with operations',
          'Making a skill call an API directly: add an operation task { type: "operation", operation: "api.http.call", inputBindings: { a: { kind: "run_input", path: "a" }, …six run inputs }, inputTemplate: { apiId, bindingId, url, method: "POST", body: { a: { "$bind": "a" }, … } } }',
        ],
        whenNotToUse: [
          'Initial creation — use workflow.manage.put',
          'Approving a skill — the operator approves it from the skill page',
        ],
        pitfalls: [
          'why is required on every patch. Say what you saw and what the change fixes. A definition patch shows it to the operator as the proposal\u2019s Reason. A metadata patch applies at once, stages no proposal, and returns it in the result',
          'Patch paths must start with "/" (e.g., "/budget/maxRuns"); a task may be addressed as /tasks/{taskId} or /tasks/{index} — a segment of digits is always an index',
          'Use expectedRevision to guard against concurrent writers',
          'A refused definition patch names the task and the port or field it lacks. Add it in the same patch and send the whole patch again',
          'A definition patch this conversation staged can be withdrawn with learner.propose.withdraw while it is still proposed. A proposal another conversation staged is refused',
          'A single patch may not mix metadata (budget/status) with definition (tasks/goal/campaign)',
          'Identity campaign fields are immutable — their schema cannot be reshaped, only relabeled',
          'A task a route enables gets its guard and its dependency on the source from that route; give it no when of its own, and remove its route before removing it',
          'Several inputs feeding one request body go through inputTemplate, not inputs: each input is an inputBindings entry and the template places it with { "$bind": "<key>" } (also $concat, $firstOf, $text, $length, $jsonBytes, $join, $json, $truncate); the substituted template is exactly the op input, and a $bind naming neither an inputBindings entry nor an inputs key is refused',
          'Operations that run only as workflow steps, such as ai.decision.decide, are found with catalog.tool.search workflowSteps: true; a when that reads tasks.<id>.output.<path> is refused when the producer does not emit that path',
        ],
        minimalExampleInput: {
          slug: 'lead-scoring-optimizer',
          operations: [{ op: 'replace', path: '/budget/maxRuns', value: 30 }],
          why: 'The campaign used its 20 runs before the score levelled off, so it needs 10 more.',
        },
      },
      accessMode: 'write',
      inputZod: WorkflowPatchInputSchema,
      outputZod: WorkflowPatchOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'manage',
      verb: 'get',
      name: 'Get Workflow',
      actionLabel: 'Loading workflow\u2026',
      semanticDescription:
        'Get a workflow by slug, with its status, run budget, and ledger in one read. ' +
        'Returns the workflow definition plus a ledger summary. The summary holds totalRuns, ' +
        'lastRunStatus, bestScore, active learnings, a budget block, and a compact per-run ' +
        'trajectory (the git-log view: runId, status, timing, learningCount, costCents, score). ' +
        'The heavy recentEntries (full taskResults + evaluation + learnings per run) are opt-in ' +
        'via includeRecentEntries. Page back through older runs with the before / nextCursor cursor. ' +
        'Read this before you decide whether to start another run or adjust config via ' +
        'workflow.manage.patch.',
      tags: ['workflow', 'read'],
      outputSemanticType: 'workflow_overview',
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine: 'Get a workflow with a compact run trajectory, budget, and learnings in one call.',
        whenToUse: [
          'Understanding the current state of a workflow before running it',
          'Checking how many runs remain against the budget',
          'Reviewing accumulated learnings and the last run status',
          'Scanning the run history (trajectory). Page older runs with before=nextCursor',
        ],
        whenNotToUse: ['Listing all workflows — use workflow.manage.list'],
        pitfalls: [
          'The default response is compact: recentEntries is empty unless includeRecentEntries=true. For one run’s full detail prefer workflow.run.detail({ runId }).',
          'Page back with before = the previous response’s ledgerSummary.nextCursor (pass it verbatim — it is an opaque cursor, not a timestamp).',
        ],
        minimalExampleInput: { slug: 'lead-scoring-optimizer' },
      },
      accessMode: 'read',
      inputZod: WorkflowGetInputSchema,
      outputZod: WorkflowGetOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'manage',
      verb: 'list',
      name: 'List Workflows',
      actionLabel: 'Listing workflows\u2026',
      semanticDescription:
        'List workflows in the workspace, optionally filtered by status or mode. ' +
        'Returns summary info including run counts and best scores.',
      tags: ['workflow', 'list'],
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine: 'List workflows in the workspace with status and progress.',
        whenToUse: [
          'Discovering what workflows exist in the workspace',
          'Checking which workflows are active, completed, or abandoned',
        ],
        whenNotToUse: ['Need detailed info — use workflow.manage.get'],
        pitfalls: [],
        minimalExampleInput: {},
      },
      accessMode: 'read',
      inputZod: WorkflowListInputSchema,
      outputZod: WorkflowListOutputSchema,
    },

    // --- workflow.run.* ---
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'start',
      name: 'Start Workflow Run',
      actionLabel: 'Starting workflow run\u2026',
      agentCollapsedFields: {
        simulationRunInput:
          'Optional simulation pinning keyed by simulationId. Read catalog.tool.list for workflow.run.start before supplying the complete object.',
      },
      semanticDescription:
        'Start a new run of a workflow. The harness owns task dispatch — agent and ' +
        'operation tasks are scheduled, executed, and finalized by the workflow run ' +
        'harness, not by the calling agent. By default the caller parks until the run terminates ' +
        '(or pauses for input); with `wait: "none"` it returns the run id at once and the outcome ' +
        'arrives later as an event on the conversation. The outcome carries a structured `result` ' +
        'block — promoted output values (`result.output`, headline key in ' +
        '`result.primaryOutput`), the goal-metric score with target check ' +
        '(`result.score`), deterministic outcome checks, the closing task summary, a ' +
        'pointer to any rendered UI artifact, the skill\u2019s `result.guidance` for ' +
        'what to do next, and `result.stoppedBy` naming the task that stopped a run short of ' +
        'its headline — so a follow-up workflow.run.detail is usually unnecessary. ' +
        'The workflow must be "approved".',
      tags: ['workflow', 'run', 'execute'],
      outputSemanticType: 'workflow_run_status',
      groupDisplayName: 'Workflow Execution',
      groupDescription: 'Start, resume, evaluate, and learn from workflow runs.',
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Start a workflow run — the harness owns task dispatch and lifecycle.',
        whenToUse: [
          'Starting a skill the operator asked for or catalog.skill.search found, after inspecting it',
          'Beginning the next optimization iteration',
          'Starting a process run with new input',
          'Launching a project workflow',
          'With `wait: "none"`, a run that will pause for an operator (an approval) or take long — ' +
            'the conversation stays free while it runs, and its outcome arrives as an event here',
          'With `dryRun: true`, testing a skill end to end with real agents before it fires live: ' +
            'every write is held, and the run detail lists what each held write would have written',
        ],
        whenNotToUse: ['Workflow is still in draft — approve it first via workflow.manage.patch'],
        pitfalls: [
          'Workflow must be in "approved" status',
          'By default returns when the run terminates or pauses; the calling agent does not invoke per-task tools.',
          'With `wait: "none"` the call returns `{ status: "started", runId }` at once. Do not poll ' +
            'workflow.run.detail for the outcome: it arrives as an event on this conversation when the ' +
            'run pauses or ends.',
          'Read the terminal `result` block first (output values, score vs target, summary, guidance) — ' +
            'only call workflow.run.detail when you need per-task forensics beyond it.',
          'When the skill declares run inputs (workflow.manage.get with view=invocation returns `firstTaskInputContract`), pass their values as structured `inputs` keyed by the ' +
            'same field names — NOT as free-form `instructions`. A missing required input is rejected at ' +
            'start (PARENT_INPUTS_INVALID) naming the field; putting it in `instructions` still fails.',
        ],
        minimalExampleInput: { slug: 'lead-scoring-optimizer' },
      },
      accessMode: 'write',
      inputZod: WorkflowRunStartInputSchema,
      outputZod: WorkflowRunStartOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'resume',
      name: 'Resume Workflow Run',
      actionLabel: 'Resuming workflow run\u2026',
      semanticDescription:
        'Resume a paused workflow run. Always start from the `suggestedResumeCall` ' +
        'embedded in the pause contract — it carries the correct `pauseVersion` and ' +
        'pre-selects the right `resolution.mode` for the pause cause. Only add ' +
        'free-text fields (`instructions`, `remediationConfirmed`, `reason`) on top; ' +
        'never reconstruct the call from scratch. `resolution.mode` must be one of ' +
        'the `allowedResumeModes` listed in the contract — attempting an unlisted mode ' +
        'is rejected immediately.',
      tags: ['workflow', 'run', 'resume'],
      // The seven-branch union was 1,578 chars of the emitted schema and carried
      // no descriptions — every branch repeated the same discriminator wrapper.
      // `mode` stays a real enum, because that is the part that constrains
      // generation. Every payload field of every branch is declared beside it,
      // read from `inputZod`: a provider that decodes arguments against the
      // declared schema cannot emit an undeclared property, so a field left to
      // prose never reaches validation. The retry_failed_task CAS fields keep
      // the bounds `inputZod` sets, so the tool gate refuses every value
      // dispatch would refuse. Declaring a field does not make it present: each
      // stays optional here because only some modes need it, and `inputZod`
      // refuses a call that omits one its mode requires. The
      // authoritative shape for a given
      // pause is `pause.pausedTaskInputContract`, delivered with the envelope
      // at the point of use, and the description above already tells the agent
      // to start from `suggestedResumeCall` rather than compose this by hand.
      agentCollapsedFields: {
        resolution: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: [
                'replace_output',
                're_execute',
                'acknowledge',
                'provide_input',
                'fail',
                'reject',
                'retry_failed_task',
              ],
            },
            ...resolutionPayloadFields(WorkflowRunResumeInputSchema),
          },
          required: ['mode'],
          description:
            "Copy from `pause.suggestedResumeCall.args.resolution`, or from a failed task row's " +
            '`suggestedAction.args.resolution`, then add the payload its mode takes. ' +
            'replace_output: output. ' +
            're_execute: instructions?, correctedInput?, remediationConfirmed?. ' +
            'acknowledge: none. ' +
            'provide_input: taskId, inputs keyed by bindAs. ' +
            'fail: reason. ' +
            'reject: comment?. ' +
            'retry_failed_task: taskId, failedAt and attempt copied verbatim from the failed task row, ' +
            'plus remediationNote? and remediationConfirmed?.',
        },
      },
      outputSemanticType: 'workflow_run_status',
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Resume a paused workflow run — copy suggestedResumeCall, add free-text, call.',
        whenToUse: [
          'Operator supplied missing input / confirmed side-effect remediation (`re_execute`)',
          'Data was unavailable and has now been populated — retry the paused task (`re_execute`)',
          'Accepting / acknowledging a paused notification (`acknowledge`)',
          'Providing required input to an input-gated task (`provide_input`)',
          "Patching a task's output when re-execution isn't possible (`replace_output`)",
          'Marking a paused task as failed / rejecting an approval (`fail`)',
        ],
        whenNotToUse: [
          'Starting a fresh run — use workflow.run.start',
          'Retrying a FAILED (terminal) run — use resolution.mode `retry_failed_task` instead',
        ],
        pitfalls: [
          'Always use `suggestedResumeCall` from the surfaced pause contract as your template — ' +
            'it pre-fills `pauseVersion` and selects the right mode. Never construct the call ' +
            'from scratch; `pauseVersion` is a stale-snapshot guard that must match the live ' +
            'run row or the call is rejected with STALE_PAUSE_VERSION.',
          '`resolution.mode` must be one of `allowedResumeModes` from the contract. If only ' +
            "`fail` is advertised, the task's retry budget is exhausted (attempt >= maxAttempts). " +
            'To enable `re_execute`, the skill author must raise `maxAttempts` on the task definition.',
          '`re_execute` requires `remediationConfirmed: true` in the resolution when ' +
            '`retryability` is `unknown` or `unsafe` — the suggested call deliberately omits it ' +
            'so you must explicitly assert that any prior side-effects have been remediated.',
          'Use mode `fail` to mark a paused task as failed (e.g., operator rejected an approval). ' +
            'The harness routes through applyFailureMode — descendant tasks are blocked per the ' +
            "human task's failureMode: 'isolate' | 'cancel_siblings'.",
          'Resolving a pause does NOT displace sessions already waiting on the run — pass ' +
            '`takeOver: true` only when you intend to take over driving it; released waiters ' +
            'wake with outcome `handed_off` and stop observing the run. `takeOver` applies ' +
            'only to paused-run resolution, not retry_failed_task or stalled-run recovery.',
        ],
        minimalExampleInput: {
          runId: '00000000-0000-0000-0000-000000000000',
          pauseVersion: 1,
          resolution: { mode: 'acknowledge' },
        },
      },
      accessMode: 'write',
      inputZod: WorkflowRunResumeInputSchema,
      outputZod: WorkflowRunResumeOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'cancel',
      name: 'Cancel Workflow Run',
      actionLabel: 'Cancelling workflow run…',
      semanticDescription:
        'Cancel an in-flight or paused workflow run. Interrupts every Runner session bound to a ' +
        'non-terminal task, marks remaining task rows cancelled (preserving completed tasks as ' +
        'evidence), wakes any Helmsman parked on the run with outcome="cancelled", and writes an ' +
        'attention item. The harness owns terminal transitions; cancel is the only agent-callable terminal op.',
      tags: ['workflow', 'run', 'cancel'],
      outputSemanticType: 'workflow_run_status',
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Cancel a running or paused workflow run.',
        whenToUse: [
          'User wants to stop a stuck or unwanted run',
          'A run is blocked on input that will not arrive',
          'Replacing an in-flight run with a fresh start',
        ],
        whenNotToUse: ['The run is already terminal (completed/failed/cancelled)'],
        pitfalls: [
          'Completed task rows are preserved — only non-terminal rows transition to cancelled.',
        ],
        minimalExampleInput: { runId: '00000000-0000-0000-0000-000000000000' },
      },
      accessMode: 'write',
      inputZod: WorkflowRunCancelInputSchema,
      outputZod: WorkflowRunCancelOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'fail',
      name: 'Fail Workflow Run',
      agentTool: false,
      actionLabel: 'Stopping the run\u2026',
      semanticDescription:
        'Fail the run this task belongs to, with a stated reason, where the skill decided that ' +
        'what an earlier task returned ends it — the branch a decision takes when it cannot go ' +
        'on, written once in the skill. The step always fails, non-retryable, with the reason as ' +
        'its message and the task\u2019s failureInstruction beside it, so the run ends as one whose ' +
        'task failed and wakes whoever started it.',
      tags: ['workflow', 'run', 'fail'],
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine: 'End the run as failed, with a reason bound from what decided it.',
        whenToUse: [
          'A decision task routed to a branch that cannot be recovered within the skill',
          'A decision abstained, and the case is one a person or an agent outside the run must take',
        ],
        whenNotToUse: [
          'An operation that fails on its own already fails the run — bind nothing to restate it',
          'Stopping another run — use workflow.run.cancel',
        ],
        pitfalls: [
          'Gate it with a when: unconditioned, it fails every run that reaches it',
          'The reason is read by whoever is woken; bind it from the output that decided, not a fixed sentence',
        ],
        minimalExampleInput: { reason: 'The checks failed: tsc apps/x/tsconfig.json.' },
      },
      accessMode: 'read',
      inputZod: WorkflowRunFailInputSchema,
      outputZod: WorkflowRunFailOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'detail',
      name: 'Workflow Run Detail',
      actionLabel: 'Loading workflow run detail…',
      semanticDescription:
        'Read the current state of a workflow run. Returns the run row, all task rows, the active ' +
        'waiter set, and (if paused) the live resume contract with a freshly-injected pauseVersion. ' +
        'Pure read, cross-session: any Helmsman in the run’s space can call to pick up an ' +
        'in-flight or paused run. Pass `present: true` to ALSO show the user a live run card inline ' +
        'in chat (without starting or resuming anything) — you still receive the run data.',
      tags: ['workflow', 'run', 'detail', 'observe'],
      outputSemanticType: 'workflow_run_status',
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine: 'Load the live state of a workflow run, including the resume contract if paused.',
        whenToUse: [
          'Picking up a paused run started by another session',
          'Inspecting progress / which tasks are running',
          'Checking the live pauseVersion before a resume call',
          'Showing the user a run — pass `present: true` to render a live card inline',
          'Reading the output of one task, by id, with `taskOutput` — the findings, the diff, ' +
            "the checks a review or a harness task returned. Read it only when the run's " +
            'promoted result is not enough; it can be large.',
        ],
        whenNotToUse: ['Listing runs across a workflow — use a workflow.list-style op'],
        pitfalls: [
          'pauseVersion in the contract is freshly injected; always call detail before resume.',
          'A terminal run that ended without its primary output names the task that stopped it in ' +
            '`result.stoppedBy`, with its status and detail. A null `taskId` there means the run ' +
            'failed or was cancelled on its own account. Read that before any task row.',
          'Only pass `present: true` when you intend to show the user; bare observation calls should omit it to avoid card spam.',
        ],
        minimalExampleInput: { runId: '00000000-0000-0000-0000-000000000000' },
      },
      accessMode: 'read',
      inputZod: WorkflowRunDetailInputSchema,
      outputZod: WorkflowRunDetailOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'list_attention',
      name: 'List Workflow Run Attention',
      actionLabel: 'Listing pending attention items…',
      semanticDescription:
        'List the attention items written by the workflow harness on terminal/pause/cancel events that ' +
        "are this conversation's: about runs it drove, runs under the plan roots it has taken up, and " +
        "runs no conversation owns — the same items its attention block shows it. `scope: 'space'` adds " +
        "every other conversation's, each marked `own: false`. Filterable by kind; pending-only by " +
        'default, and `includeConsumed` adds the consumed ones, each with its `consumedAt`.',
      tags: ['workflow', 'run', 'attention', 'observe'],
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine:
          "List this conversation's attention items for workflow runs (paused/completed/failed/cancelled).",
        whenToUse: [
          'Surfacing paused runs that may need user follow-up',
          'Reporting recent completions / failures to the user',
        ],
        whenNotToUse: ['Subscribing to live run events — this is poll-only'],
        pitfalls: [
          "An item is read once: the turn whose attention block shows it consumes it, and a run's next pause or its end consumes its earlier pause. Pass `includeConsumed: true` to read those again.",
          "An item marked `own: false` is another conversation's to act on. Report it if the operator asks; do not resume, approve or focus its run.",
          'A page can come back short with `hasMore: true` and `truncated` set: the read stopped at its bound before filling it. Pass the returned `cursor` to read on; `hasMore` alone does not mean the page is full.',
        ],
        minimalExampleInput: {},
      },
      accessMode: 'read',
      inputZod: WorkflowRunListAttentionInputSchema,
      outputZod: WorkflowRunListAttentionOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'list',
      name: 'List Workflow Runs',
      actionLabel: 'Listing workflow runs…',
      semanticDescription:
        "List one workflow's runs across the whole space whose start named one run input with a " +
        'given value — the publications of a branch, the commissions based on it — by status, ' +
        "in flight by default with `paused` among them, newest first — or, with `servingNodeOfPullRequest`, every workflow's runs serving the plan node a pull request is linked to and the nodes under it. Each run says whether it is the reading conversation's (`own`). " +
        'With `succeeded`, only the runs that succeeded in named tasks and recorded a value there — the publication that pushed one commit. ' +
        'One bounded page: the question it answers is whether any such run is in flight, or which one did a thing, not every run there was.',
      tags: ['workflow', 'run', 'observe'],
      idempotency: 'idempotent',
      mutates: false,
      opTaskOnly: true,
      usage: {
        oneLine: 'List the runs of a workflow started with the input values a query names.',
        whenToUse: [
          'Asking whether work on a branch is in flight before starting more on it — a publication whose `branch` is the branch, a commission whose `base` is',
          'Finding runs another conversation started on the same thing, whoever started them',
          'Asking whether a pull request’s plan node has work in flight — `servingNodeOfPullRequest`, read through the run ledger, since a skill never reads the plan through plan.*',
          'Finding the run that did one thing — the publication that pushed a commit: `succeeded` names the task that pushed and the task whose output names the commit',
          'Finding a run started with several inputs at once — a review of one folder from one base: `input` as a list, every condition of which must hold',
        ],
        whenNotToUse: [
          'Reading what one run did — workflow.run.detail',
          'Following what this conversation is waiting on — workflow.run.list_attention',
          'Ad-hoc selection from an agent’s tool surface — this op is opTaskOnly and must be an explicit workflow operation task.',
        ],
        pitfalls: [
          'The value is compared as the run was started with it: a branch given as `refs/heads/x` is not `x`.',
          'A run input started absent holds no value, even where the workflow declares a default: name `null` in `oneOf` to list such a run as well.',
          "A run marked `own: false` is another conversation's. It is in flight all the same; leave it to that conversation.",
          'One page at most: `hasMore` says more match, and there is no cursor — narrow the status instead.',
          'An output named in `succeeded` is compared as it was recorded, with no conversion: a number is not its text.',
          'An output may name `oneOf` in place of `equals`. A `null` among its values lists a run whose output holds nothing at that path as well.',
          'Where what one input may hold depends on another, compare them together: `fields` (or `paths` for an output) with `oneOf` listing one value per field in each combination. Two separate conditions accept every pairing of their values.',
        ],
        minimalExampleInput: {
          slug: 'publish-local-changes',
          input: { field: 'branch', equals: 'aflow/fix-flaky-test' },
        },
      },
      accessMode: 'read',
      inputZod: WorkflowRunListInputSchema,
      outputZod: WorkflowRunListOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'decide',
      name: 'Decide by Rules',
      agentTool: false,
      actionLabel: 'Deciding by rules…',
      semanticDescription:
        "Decide a run's branch from ordered rules over a state bound from earlier tasks: the first " +
        'rule whose comparisons hold gives the decision and its reason, and `otherwise` gives them ' +
        'where none holds. The comparisons are the ones a `when` makes, and one may compare two ' +
        'values of the state. No model reads anything: the same state always decides the same way.',
      tags: ['workflow', 'run', 'decide', 'rules'],
      idempotency: 'idempotent',
      mutates: false,
      opTaskOnly: true,
      usage: {
        oneLine:
          'Pick a decision and its reason from ordered rules over bound data, without a model.',
        whenToUse: [
          'A skill whose branch is a rule over several reads — a check run already acted on, a budget spent, a label — and whose decision and reason are recorded as well as acted on',
        ],
        whenNotToUse: [
          'A judgement no rule over the data can make — reading a log, a ticket — which is ai.decision.decide',
          'Gating one task on one output — a `when` on that task',
          'Ad-hoc selection from an agent’s tool surface — this op is opTaskOnly and must be an explicit workflow operation task.',
        ],
        pitfalls: [
          'Rules are read in order and the first that holds wins: put the narrower rule first.',
          'A path through a value the state does not hold reads as null, and null `!=` any value holds — so a rule that must not fire on a missing read names the value it fires on with `==`, or, where only `!=` will do, checks the read is present first: `allOf: [<path> != null, <path> != <expected>]`.',
          'Ordering comparisons (`>`, `>=`, `<`, `<=`) hold only between numbers.',
        ],
        minimalExampleInput: {
          state: { checks: { state: 'passing' } },
          rules: [
            {
              when: { expression: "state.checks.state == 'passing'" },
              decision: 'leave',
              reason: 'CI passes.',
            },
          ],
          otherwise: { decision: 'fix', reason: 'CI fails.' },
        },
      },
      accessMode: 'read',
      inputZod: WorkflowRunDecideInputSchema,
      outputZod: WorkflowRunDecideOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'run',
      verb: 'derive',
      name: 'Derive by Rule',
      agentTool: false,
      actionLabel: 'Deriving by rule…',
      semanticDescription:
        'Compute a value from arguments bound from earlier tasks, through a deriver registered by ' +
        'name. The deriver is a pure function: the same arguments always give the same value, and ' +
        'no model reads anything. A deriver that refuses its arguments fails the task.',
      tags: ['workflow', 'run', 'derive', 'rules'],
      idempotency: 'idempotent',
      mutates: false,
      opTaskOnly: true,
      usage: {
        oneLine: 'Compute a value from bound outputs through a named deriver, without a model.',
        whenToUse: [
          'A skill task whose output follows from earlier outputs by arithmetic or rule, such as statistics over the bars a read returned',
        ],
        whenNotToUse: [
          'Picking one labelled branch from ordered comparisons — workflow.run.decide',
          'A judgement no rule over the data can make — an agent task',
          'Ad-hoc selection from an agent’s tool surface — this op is opTaskOnly and must be an explicit workflow operation task.',
        ],
        pitfalls: [
          'A task that names an unregistered deriver fails skill validation. One bound from an earlier output is read at run time, and an unregistered one fails the task.',
          'An argument bound from an optional task that failed is absent, so the deriver refuses it and the task fails.',
        ],
        minimalExampleInput: { deriver: 'example.sum', args: { values: [1, 2, 3] } },
      },
      accessMode: 'read',
      inputZod: WorkflowRunDeriveInputSchema,
      outputZod: WorkflowRunDeriveOutputSchema,
    },

    {
      stepType: 'workflow',
      group: 'campaign',
      verb: 'start',
      name: 'Start Campaign',
      actionLabel: 'Starting campaign…',
      semanticDescription:
        'Create (or idempotently return) the active campaign for a skill — the operator-facing ' +
        'instance of the skill: (skill × identity × config). For campaign-contracted skills, ' +
        '`config` is validated field-by-field against the manifest contract (the schema rides ' +
        '`workflow.run.start`’s CAMPAIGN_REQUIRED error details). Identity fields partition the ' +
        'ledger: different identity values are a different campaign. Idempotent on identity — an ' +
        'existing active campaign with identical config is returned as-is; differing non-identity ' +
        'config is rejected with a pointer at workflow.campaign.update (no silent overwrite).',
      tags: ['workflow', 'campaign', 'instance'],
      groupDisplayName: 'Campaign Management',
      groupDescription:
        'Create, read, update, and end campaigns — the operator-facing skill instances that carry ' +
        'typed config, identity, and the goal target across runs.',
      idempotency: 'idempotent',
      mutates: true,
      usage: {
        oneLine: 'Create the skill instance (campaign) once; every later run just selects it.',
        whenToUse: [
          'workflow.run.start rejected with CAMPAIGN_REQUIRED — collect the contract fields and start the campaign',
          'Starting work on a NEW instance (e.g. a second Kaggle competition on the same skill)',
        ],
        whenNotToUse: [
          'Changing config on an existing campaign — use workflow.campaign.update',
          'Per-run values — pass them as workflow.run.start inputs, not campaign config',
        ],
        pitfalls: [
          'config must cover every declared contract field (all are required); values are JSON-Schema validated per field',
          'Identity fields are immutable — to work on a different instance, start another campaign',
          'A skill whose contract names startMigrations runs them when this call creates the campaign, and `migrations` reports every doc each one moved. Tell the operator what moved.',
          'A skill whose contract names startChecks runs them first. A CAMPAIGN_START_CHECK_REFUSED created no campaign: its message names what the space or the config lacks, so tell the operator, fix the config and call again.',
        ],
        minimalExampleInput: {
          slug: 'kaggle-competition-optimizer',
          config: { competitionSlug: 'titanic' },
        },
      },
      accessMode: 'write',
      inputZod: WorkflowCampaignStartInputSchema,
      outputZod: WorkflowCampaignStartOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'campaign',
      verb: 'get',
      name: 'Get Campaign',
      actionLabel: 'Loading campaign…',
      semanticDescription:
        'Read one campaign by id: identity, config, status, a direction-aware score summary ' +
        '(best/latest), and the recent score series. Use before workflow.campaign.update to see ' +
        'the current config, or to inspect trajectory for one instance.',
      tags: ['workflow', 'campaign', 'read'],
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine: 'Read a campaign with config, status, and score summary.',
        whenToUse: [
          'Inspecting one instance’s config and trajectory',
          'Checking current values before a config update',
        ],
        whenNotToUse: ['Discovering which campaigns exist — use workflow.campaign.list'],
        pitfalls: [],
        minimalExampleInput: { campaignId: '00000000-0000-0000-0000-000000000000' },
      },
      accessMode: 'read',
      inputZod: WorkflowCampaignGetInputSchema,
      outputZod: WorkflowCampaignGetOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'campaign',
      verb: 'list',
      name: 'List Campaigns',
      actionLabel: 'Listing campaigns…',
      semanticDescription:
        'List campaigns in the space, optionally filtered by skill slug and status ' +
        '(default: active only). Each entry carries the campaign (identity, config, status) plus ' +
        'a compact score summary. Use this to pick a campaignId when workflow.run.start reports ' +
        'CAMPAIGN_AMBIGUOUS.',
      tags: ['workflow', 'campaign', 'list'],
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine: 'List campaigns (skill instances) with config and score summaries.',
        whenToUse: [
          'Resolving CAMPAIGN_AMBIGUOUS — show the candidates, pick a campaignId',
          'Reviewing which instances of a skill are active',
        ],
        whenNotToUse: ['Need the full score series for one campaign — use workflow.campaign.get'],
        pitfalls: [
          'Default status filter is "active"; pass status: "all" to include ended campaigns',
        ],
        minimalExampleInput: { slug: 'kaggle-competition-optimizer' },
      },
      accessMode: 'read',
      inputZod: WorkflowCampaignListInputSchema,
      outputZod: WorkflowCampaignListOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'campaign',
      verb: 'update',
      name: 'Update Campaign',
      actionLabel: 'Updating campaign…',
      semanticDescription:
        'Mutate `mutable` non-identity config fields on an active campaign (e.g. raise ' +
        'targetScore). Identity fields are rejected — different identity values are a different ' +
        'campaign (start one instead). Each change is ledger-stamped on the campaign ' +
        '(configHistory) so trajectory readers can annotate the moved bar.',
      tags: ['workflow', 'campaign', 'update'],
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Change mutable campaign config (the bar moves; the campaign does not restart).',
        whenToUse: [
          'Raising or lowering the goal target mid-campaign',
          'Adjusting non-identity config a setup task consumes',
        ],
        whenNotToUse: ['Changing an identity field (e.g. the competition) — start a new campaign'],
        pitfalls: [
          'Only declared, mutable, non-identity fields are accepted; values are JSON-Schema validated',
          'The campaign must be active — ended campaigns are immutable history',
        ],
        minimalExampleInput: {
          campaignId: '00000000-0000-0000-0000-000000000000',
          config: { targetScore: 0.82 },
        },
      },
      accessMode: 'write',
      inputZod: WorkflowCampaignUpdateInputSchema,
      outputZod: WorkflowCampaignUpdateOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'campaign',
      verb: 'end',
      name: 'End Campaign',
      actionLabel: 'Ending campaign…',
      semanticDescription:
        'End an active campaign (status → ended, with a reason). The score series and ledger ' +
        'remain readable; a later run for the same instance starts a fresh campaign. Idempotent: ' +
        'ending an already-ended campaign returns it unchanged.',
      tags: ['workflow', 'campaign', 'end'],
      idempotency: 'idempotent',
      mutates: true,
      usage: {
        oneLine: 'Close out a skill instance (goal met, abandoned, or superseded).',
        whenToUse: [
          'The operator is done with this instance',
          'Re-baselining: end the old campaign before starting a fresh pursuit',
        ],
        whenNotToUse: [
          'Pausing iteration — campaigns carry no scheduling; just stop starting runs',
        ],
        pitfalls: [],
        minimalExampleInput: { campaignId: '00000000-0000-0000-0000-000000000000' },
      },
      accessMode: 'write',
      inputZod: WorkflowCampaignEndInputSchema,
      outputZod: WorkflowCampaignEndOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'campaign',
      verb: 'refresh',
      name: 'Refresh Campaign',
      actionLabel: 'Refreshing campaign…',
      semanticDescription:
        'Clear campaign-scoped memo entries so once-per-campaign setup tasks (memo: "campaign") ' +
        're-execute on the next run — e.g. re-download competition data. Pass taskIds to clear ' +
        'selectively; omit to clear all. Target the campaign by id, or by slug when exactly one ' +
        'campaign is active for the skill.',
      tags: ['workflow', 'campaign', 'refresh'],
      idempotency: 'idempotent',
      mutates: true,
      usage: {
        oneLine: 'Force campaign-scoped setup tasks to re-execute on the next run.',
        whenToUse: [
          'Underlying per-campaign state went stale (data updated upstream)',
          'A setup task’s replayed output is suspected wrong',
        ],
        whenNotToUse: [
          'Changing config — workflow.campaign.update already invalidates affected memos',
        ],
        pitfalls: [
          'Clearing is idempotent — refreshing a campaign with no memo entries is a no-op',
        ],
        minimalExampleInput: { slug: 'kaggle-competition-optimizer' },
      },
      accessMode: 'write',
      inputZod: WorkflowCampaignRefreshInputSchema,
      outputZod: WorkflowCampaignRefreshOutputSchema,
    },
    {
      stepType: 'workflow',
      group: 'campaign',
      verb: 'read',
      name: 'Read Campaign Records',
      agentTool: false,
      actionLabel: 'Reading campaign records…',
      semanticDescription:
        "Read what a campaign's runs stored in the space through a reader registered by name, " +
        'and give its value. The reader reads every stored doc it needs, so a skill binds the ' +
        'records as stored and no agent copies them. It changes nothing.',
      tags: ['workflow', 'campaign', 'read'],
      idempotency: 'idempotent',
      mutates: false,
      opTaskOnly: true,
      usage: {
        oneLine: "Read a campaign's stored records through a named reader, without a model.",
        whenToUse: [
          "A skill task that needs a campaign's stored records whole, however many its window holds",
        ],
        whenNotToUse: [
          'Reading one doc by path — memory.store.get',
          "Ad-hoc selection from an agent's tool surface — this op is opTaskOnly and must be an explicit workflow operation task.",
        ],
        pitfalls: [
          'An unknown reader, or a campaign of another space, fails the read and gives nothing.',
        ],
        minimalExampleInput: {
          campaignId: '8c1f2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
          reader: 'trading.review-period',
          args: { periodStart: '2026-11-23', periodEnd: '2026-11-27' },
        },
      },
      accessMode: 'read',
      inputZod: WorkflowCampaignReadInputSchema,
      outputZod: WorkflowCampaignReadOutputSchema,
    },

    // --- workflow.evaluate ---
    {
      stepType: 'workflow',
      group: null,
      verb: 'evaluate',
      name: 'Evaluate Workflow',
      actionLabel: 'Evaluating outcomes\u2026',
      semanticDescription:
        'Evaluate workflow outcomes against collected metrics. Records evaluation on the ledger ' +
        'entry if runId is provided. If all outcomes are met, also finalizes the run as completed.',
      tags: ['workflow', 'evaluate'],
      outputSemanticType: 'workflow_evaluation',
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Evaluate workflow outcomes against collected metrics.',
        whenToUse: [
          'After all tasks complete to check if outcomes are met',
          'Mid-run checkpoint to assess progress',
        ],
        whenNotToUse: ['Adding learnings — use workflow.learn'],
        pitfalls: ['Provide all relevant metrics in the input — only declared metrics are checked'],
        minimalExampleInput: {
          slug: 'lead-scoring-optimizer',
          metrics: { f1_score: 0.86 },
        },
      },
      accessMode: 'read',
      inputZod: WorkflowEvaluateInputSchema,
      outputZod: WorkflowEvaluateOutputSchema,
    },

    // --- workflow.learn ---
    {
      stepType: 'workflow',
      group: null,
      verb: 'learn',
      name: 'Record Learnings',
      actionLabel: 'Recording learnings\u2026',
      semanticDescription:
        'Record structured learnings from a workflow run into the ledger. Learnings are ' +
        'injected into future runs to guide iteration. Categories: worked, failed, ' +
        'discovered, platform, hypothesis, and workflow_adjustment (structural changes).',
      tags: ['workflow', 'learn', 'knowledge'],
      idempotency: 'non_idempotent',
      mutates: true,
      usage: {
        oneLine: 'Record structured learnings from a workflow run.',
        whenToUse: [
          'After completing a run — capture what worked and what failed',
          'Adding hypotheses for the next iteration',
          'Suggesting workflow structural changes (workflow_adjustment category)',
        ],
        whenNotToUse: ['Simple one-off insight — just note it in the chat'],
        pitfalls: [
          'Observation is capped at 300 chars — be concise',
          'Include runId to ground learnings to a specific run',
        ],
        minimalExampleInput: {
          slug: 'lead-scoring-optimizer',
          runId: '00000000-0000-0000-0000-000000000000',
          learnings: [
            {
              id: 'l-001',
              category: 'worked',
              kind: 'search_heuristic',
              observation: 'Calibrated probabilities improved F1 by 0.03',
              confidence: 'high',
              source: 'agent',
            },
          ],
        },
      },
      accessMode: 'write',
      inputZod: WorkflowLearnInputSchema,
      outputZod: WorkflowLearnOutputSchema,
    },

    // --- workflow.ledger.get ---
    {
      stepType: 'workflow',
      group: 'ledger',
      verb: 'get',
      name: 'Get Workflow Ledger',
      actionLabel: 'Loading ledger\u2026',
      semanticDescription:
        'Get the run history and learnings for a workflow. By default it returns a compact per-run ' +
        'trajectory (runId, status, timing, learningCount, costCents, score) plus active learnings. ' +
        'The heavy entries (full taskResults + evaluation + learnings per run) are opt-in via ' +
        'includeEntries. Page back through older runs with the before / nextCursor cursor. ' +
        'Use this to review what has been tried and learned.',
      tags: ['workflow', 'ledger', 'history', 'learnings'],
      outputSemanticType: 'workflow_ledger',
      groupDisplayName: 'Workflow Ledger',
      groupDescription: 'Read-only access to workflow run history and accumulated learnings.',
      idempotency: 'idempotent',
      mutates: false,
      usage: {
        oneLine: 'Get a compact run trajectory (entries opt-in) and learnings for a workflow.',
        whenToUse: [
          'Reviewing what has been tried and what was learned',
          'Preparing context for the next iteration',
          'Analyzing metric trends across runs (the trajectory carries per-run score)',
        ],
        whenNotToUse: ['Need quick status — workflow.manage.get includes a ledger summary'],
        pitfalls: [
          'The default response is compact: entries is empty unless includeEntries=true. For one run’s full detail prefer workflow.run.detail({ runId }).',
          'Page back with before = the previous response’s nextCursor (pass it verbatim — it is an opaque cursor, not a timestamp).',
        ],
        minimalExampleInput: { slug: 'lead-scoring-optimizer' },
      },
      accessMode: 'read',
      inputZod: WorkflowLedgerGetInputSchema,
      outputZod: WorkflowLedgerGetOutputSchema,
    },

    // --- workflow.wait (Plan 339 D1) ---
    {
      stepType: 'workflow',
      group: null,
      verb: 'wait',
      name: 'Wait on an Event',
      actionLabel: 'Waiting on an event\u2026',
      semanticDescription:
        'Wait on one event and be woken by it. Name its kind, its subject and a window, never a ' +
        'cadence. You are woken when the event arrives or the window closes, and told which.',
      tags: ['workflow', 'wait', 'event'],
      idempotency: 'non_idempotent',
      mutates: false,
      usage: {
        oneLine: 'Wait on an event by its kind and subject, and be woken by it.',
        whenToUse: [
          'You expect a signal — a pull request green, merged or conflicting, a node moving, a gate resolved — and would otherwise ask again later',
          'A pull request the loop opened: kind pull_request.changed, subject owner/repo#number, since the time its publication ended',
        ],
        whenNotToUse: [
          'A run you start yourself: workflow.run.start already wakes you when it ends',
          'Polling on a cadence: a schedule asks again whether or not anything happened, and a wait does not',
        ],
        pitfalls: [
          'Without since, only an event after the declaration ends the wait, and each event fires once, on a change: one that may have fired since you last read the subject is missed unless you pass since, the time you last read it',
          'state ended means the event had fired already: act on outcome now rather than end the turn',
          'A window that closes with no event wakes you too: read the subject yourself before you act',
          'The wait delivers the event and decides nothing: act on it by your own rules',
        ],
        minimalExampleInput: {
          kind: 'pull_request.changed',
          subject: 'aflowai/aflow#276',
          windowSeconds: 3600,
        },
      },
      accessMode: 'read',
      inputZod: WorkflowWaitInputSchema,
      outputZod: WorkflowWaitOutputSchema,
    },
  ];
}

/** The retry_failed_task branch of the resume input's resolution union. */
export function retryFailedTaskResolutionBranch(
  resumeInput: typeof WorkflowRunResumeInputSchemaT,
): z.AnyZodObject {
  const branch = resumeInput
    .innerType()
    .shape.resolution.innerType()
    .optionsMap.get('retry_failed_task');
  if (branch === undefined) {
    throw new Error('workflow.run.resume: the resolution union has no retry_failed_task branch');
  }
  return branch;
}

/**
 * The emitted JSON Schema of every payload field the resolution union
 * declares, `mode` aside, read from `inputZod`. The retry_failed_task CAS
 * fields carry the bounds `inputZod` sets on them. A field two modes share
 * must declare one schema, or this throws.
 */
export function resolutionPayloadFields(
  resumeInput: typeof WorkflowRunResumeInputSchemaT,
): Record<string, Record<string, unknown>> {
  const union = resumeInput.innerType().shape.resolution.innerType();
  const fields: Record<string, Record<string, unknown>> = {};
  for (const branch of union.options) {
    for (const [key, field] of Object.entries(branch.shape as Record<string, z.ZodTypeAny>)) {
      if (key === 'mode') continue;
      const emitted = emittedPayloadField(field);
      const prior = fields[key];
      if (prior !== undefined && JSON.stringify(prior) !== JSON.stringify(emitted)) {
        throw new Error(
          `workflow.run.resume: resolution field "${key}" declares two schemas across modes`,
        );
      }
      fields[key] = emitted;
    }
  }
  return fields;
}
