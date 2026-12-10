import { z } from 'zod';
import { SkillValiditySchema } from '../../cybernetic/skillValidity.js';
import { SkillDiscoveryReadinessSchema } from '../../cybernetic/skillDiscovery.js';
import { ProcedureActivationSchema } from '../../cybernetic/context.js';
import { WorkflowModeSchema, WorkflowRunStatusSchema, WorkflowStatusSchema } from './enums.js';
import { OutcomeSchema } from './outcome.js';
import { WorkflowRunInputSchema } from './runInput.js';
import { WorkflowStateVariableSchema } from './stateVariable.js';
import { assertAuthoredTask } from './taskContract.js';
import { WorkflowTaskSchema } from './task.js';
import {
  IterationPolicySchema,
  SkillUsageSchema,
  WORKFLOW_TASKS_MAX,
  WorkflowBudgetSchema,
  WorkflowSchema,
} from './definition.js';
import { WorkflowOutputDeclarationSchema } from './runResult.js';
import { ActiveLearningSchema } from '../../cybernetic/activeLearning.js';
import { WorkflowLedgerEntrySchema, WorkflowTrajectoryRowSchema } from './ledger.js';

// ============================================================================
// Operation Input/Output Schemas
// ============================================================================

// --- workflow.manage.put ---
// Creates a workflow as a draft. Changing an existing workflow is
// workflow.manage.patch, whose definition changes become a proposal the
// operator ratifies; approving a workflow is the operator's.

/**
 * Fields a writer might send that are not the writer's to set. Refused by
 * name, so the caller learns which path does what it wanted.
 */
const PUT_FIELDS_NOT_THE_WRITERS: Readonly<Record<string, string>> = {
  writeMode:
    'workflow.manage.put only creates. Change an existing workflow with workflow.manage.patch; a definition change becomes a proposal the operator ratifies.',
  expectedRevision:
    'workflow.manage.put only creates, so there is no revision to expect. Change an existing workflow with workflow.manage.patch.',
  status:
    'A workflow written by an agent starts as a draft; the operator approves it. Omit status.',
  origin: 'Origin is recorded by the platform, not claimed by the writer. Omit origin.',
};

export const WorkflowPutInputSchema = z
  .object(
    {
      slug: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/)
        .min(3)
        .max(64),
      name: z.string().min(1).max(120),
      description: z.string().max(2000).optional(),
      usage: SkillUsageSchema.optional(),
      outcomes: z.array(OutcomeSchema).min(1).max(10),
      mode: WorkflowModeSchema,
      tasks: z.array(WorkflowTaskSchema).min(1).max(WORKFLOW_TASKS_MAX),
      /** 104j §6.1: Workflow-level state variable declarations. */
      stateVariables: z.array(WorkflowStateVariableSchema).max(20).default([]),
      /** Declared run-input contract — declaration only; enforcement lands later. */
      runInputs: z.array(WorkflowRunInputSchema).max(20).default([]),
      output: WorkflowOutputDeclarationSchema.optional().describe(
        'Primary + guidance only; values derive from stateVariables × promoteOutputs',
      ),
      iteration: IterationPolicySchema.optional(),
      budget: WorkflowBudgetSchema.optional(),
      assignedAgent: z.string().optional(),
      taskAssignments: z.record(z.string()).optional(),
      activation: ProcedureActivationSchema.optional(),
    },
    {
      errorMap: (issue, ctx) =>
        issue.code === z.ZodIssueCode.unrecognized_keys
          ? {
              message: issue.keys
                .map(
                  (key) =>
                    `${key}: ${PUT_FIELDS_NOT_THE_WRITERS[key] ?? 'not a field of workflow.manage.put.'}`,
                )
                .join(' '),
            }
          : { message: ctx.defaultError },
    },
  )
  .strict()
  .superRefine((data, ctx) => {
    for (let i = 0; i < data.tasks.length; i++) {
      const task = data.tasks[i];
      if (task) assertAuthoredTask(task, ctx, ['tasks', i]);
    }
  });
export type WorkflowPutInput = z.infer<typeof WorkflowPutInputSchema>;

export const WorkflowPutOutputSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  revision: z.number().int(),
  status: z.literal('draft').describe('It runs once the operator approves it from the skill page.'),
  path: z.string(),
});
export type WorkflowPutOutput = z.infer<typeof WorkflowPutOutputSchema>;

// --- workflow.manage.patch ---
// Partial edit via RFC 6902 JSON Patch. Use for small, targeted config changes
// such as bumping `maxRuns`, flipping `status`, or tweaking a single task.

const WorkflowPatchOperationSchema = z.object({
  op: z.enum(['add', 'remove', 'replace', 'move', 'copy', 'test']),
  path: z.string().min(1),
  value: z.unknown().optional(),
  from: z.string().optional(),
});

/** A definition patch stores `why` as its proposal's rationale, which holds 8000 characters. */
export const WORKFLOW_PATCH_WHY_MAX = 8000;

export const WorkflowPatchInputSchema = z
  .object({
    slug: z.string().min(1).max(64),
    operations: z
      .array(WorkflowPatchOperationSchema)
      .max(50)
      .default([])
      .describe(
        'RFC 6902 ops, applied together to a copy of the workflow. The result is validated as a whole, so an op may leave the workflow invalid until a later op completes the change.',
      ),
    recompose: z
      .object({
        // Parsed against RecomposeDraftTaskSchema by the handler: the compose IR
        // imports this module, so referencing it here would be an import cycle.
        task: z
          .record(z.unknown())
          .describe(
            'One compose-skill draft task, as draft-task-graph writes it: { type: "agent" | "operation" | "human", taskId, goal or operationId or pauseInstruction, dependsOn, consumes, produces, … }. Its taskId names a task the skill holds. It is lowered as compose-skill lowers it, against the producers the skill holds, and replaces that task.',
          ),
      })
      .optional()
      .describe(
        'Recompose one task of this skill instead of rewiring it. It joins the operations of this patch and is validated with them.',
      ),
    why: z
      .string()
      .regex(/\S/, 'Say why you are making this change.')
      .max(WORKFLOW_PATCH_WHY_MAX)
      .describe(
        'Your reason for this change, in your own words, for a reader who has not seen this conversation. A definition patch becomes a proposal, and the operator reads this as its Reason. A metadata patch applies at once, and its result returns this.',
      ),
    /** Optimistic concurrency — if provided, patch fails when the current revision differs. */
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.operations.length === 0 && data.recompose === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['operations'],
        message: 'The patch holds no change. Pass operations, recompose, or both.',
      });
    }
  });
export type WorkflowPatchInput = z.infer<typeof WorkflowPatchInputSchema>;

export const WorkflowPatchOutputSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  revision: z.number().int(),
  status: WorkflowStatusSchema,
  /** The operations that were successfully applied (same order as input). */
  applied: z.array(
    z.object({
      op: z.string(),
      path: z.string(),
    }),
  ),
  /** Non-fatal advisory — e.g. "a run is currently active; edits apply to the next run". */
  warning: z.string().optional(),
  /** The reason the call gave, returned by a metadata patch, which stages no proposal to hold it. */
  why: z.string().optional(),
  carriedEvalCriterionRemovals: z
    .array(z.string())
    .optional()
    .describe(
      'The eval criteria the proposal removes with the campaign fields it drops, by name. Each one reads a field the contract would no longer declare. Ratifying the proposal removes them from the eval suite. Absent when the patch drops no field a criterion reads.',
    ),
});
export type WorkflowPatchOutput = z.infer<typeof WorkflowPatchOutputSchema>;

// --- workflow.manage.get ---

export const WorkflowGetInputSchema = z.object({
  view: z
    .enum(['full', 'invocation'])
    .default('full')
    .describe(
      'Use invocation for compact activation details and input contracts; full includes the workflow graph.',
    ),
  slug: z.string().min(1).max(64),
  includeLedgerSummary: z.boolean().default(true),
  ledgerMaxEntries: z.number().int().min(0).max(20).default(5),
  campaignId: z.string().uuid().optional(),
  includeRecentEntries: z.boolean().default(false),
  before: z.string().max(128).optional(),
});
export type WorkflowGetInput = z.infer<typeof WorkflowGetInputSchema>;

/**
 * Summary of a workflow's run-budget status. Derived at read time so callers
 * never need to compute `workflow.budget.maxRuns − ledger.entries.length`
 * themselves.
 */
export const WorkflowBudgetSummarySchema = z.object({
  /** From `workflow.budget.maxRuns`; undefined if the workflow has no run cap. */
  maxRuns: z.number().int().positive().optional(),
  /** Count of ledger entries (any status) — how many runs have been consumed. */
  runsUsed: z.number().int().nonnegative(),
  /** `maxRuns − runsUsed`, floored at 0. Undefined when `maxRuns` is absent. */
  runsRemaining: z.number().int().nonnegative().optional(),
  /** True iff `maxRuns` is set and `runsUsed >= maxRuns`. */
  exceeded: z.boolean(),
});
export type WorkflowBudgetSummary = z.infer<typeof WorkflowBudgetSummarySchema>;

export const PausedRunContextSchema = z.object({
  runId: z.string().uuid(),
  pauseVersion: z.number().int().nonnegative(),
  pausedReason: z.string().nullable(),
  resumeAttemptCount: z.number().int().nonnegative(),
  startedAt: z.string().datetime(),
  /**
   * Driver session ID for this run. Required for the HUMAN-task / no-contract
   * resume path: a fresh Helmsman session calls
   * `agent.control.resume(childSessionId=sessionId, message=...)` to wake
   * the Driver, hand it the user's input, and let it interpret + complete
   * the task. Bypassing the Driver via `workflow.run.resume` would leave
   * the Driver session stranded in PAUSED with no way to advance.
   */
  sessionId: z.string().uuid().nullable(),
  /** Absent when no structured contract is attached (legacy/HUMAN-task pause). */
  resumeContract: z.record(z.unknown()).optional(),
});
export type PausedRunContext = z.infer<typeof PausedRunContextSchema>;

const WorkflowGetFullOutputSchema = z.object({
  workflow: WorkflowSchema,
  ledgerSummary: z
    .object({
      totalRuns: z.number().int(),
      lastRunStatus: WorkflowRunStatusSchema.optional(),
      bestScore: z.number().optional(),
      trajectory: z.array(WorkflowTrajectoryRowSchema),
      recentEntries: z.array(WorkflowLedgerEntrySchema),
      activeLearnings: z.array(ActiveLearningSchema),
      /** Entries dropped by `learningPolicy.activeSetBudget` — never silent. */
      omittedDueToBudget: z.number().int().nonnegative(),
      /** True when the durable tier alone exceeds the budget — consolidation is due. */
      consolidationDue: z.boolean(),
      budget: WorkflowBudgetSummarySchema,
      nextCursor: z.string().max(128).optional(),
    })
    .optional(),
  pausedRuns: z.array(PausedRunContextSchema).optional(),
  firstTaskInputContract: z.record(z.unknown()).optional(),
  /**
   * Present only for a campaign-contracted skill: the JSON Schema of the
   * campaign config fields (same shape `CAMPAIGN_REQUIRED` error details carry
   * and a `<SchemaForm>` renders). Lets a caller collect the right config —
   * field names, enums — BEFORE calling workflow.run.start, instead of
   * discovering it by failing the gate.
   */
  campaignContract: z.record(z.unknown()).optional(),
});
export const WorkflowGetOutputSchema = z.union([
  WorkflowGetFullOutputSchema,
  z.object({
    view: z.literal('invocation'),
    readiness: SkillDiscoveryReadinessSchema,
    workflow: WorkflowSchema.pick({
      slug: true,
      name: true,
      description: true,
      usage: true,
      mode: true,
      status: true,
      revision: true,
    }),
    contractValidity: SkillValiditySchema,
    firstTaskInputContract: z.record(z.unknown()).optional(),
    campaignContract: z.record(z.unknown()).optional(),
    guidance: z.string(),
  }),
]);
export type WorkflowGetOutput = z.infer<typeof WorkflowGetOutputSchema>;

// --- workflow.manage.list ---

export const WorkflowListInputSchema = z.object({
  status: WorkflowStatusSchema.optional(),
  mode: WorkflowModeSchema.optional(),
  limit: z.number().int().min(1).max(50).default(20),
});
export type WorkflowListInput = z.infer<typeof WorkflowListInputSchema>;

export const WorkflowListOutputSchema = z.object({
  workflows: z.array(
    z.object({
      id: z.string().uuid(),
      slug: z.string(),
      name: z.string(),
      mode: WorkflowModeSchema,
      status: WorkflowStatusSchema,
      revision: z.number().int(),
      totalRuns: z.number().int(),
      lastRunStatus: WorkflowRunStatusSchema.optional(),
      bestScore: z.number().optional(),
    }),
  ),
  total: z.number().int(),
});
export type WorkflowListOutput = z.infer<typeof WorkflowListOutputSchema>;
