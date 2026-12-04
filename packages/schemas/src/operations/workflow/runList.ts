import { z } from 'zod';
import { parsePullRequestRef } from '../../runtime/waits.js';
import { WorkflowRunStatusSchema } from './enums.js';

// --- workflow.run.list ---

/** The statuses of a run that can still act: paused among them, since a paused run resumes. */
export const WORKFLOW_RUN_NON_TERMINAL_STATUSES = ['running', 'paused'] as const;

export const WORKFLOW_RUN_LIST_LIMIT_DEFAULT = 25;
export const WORKFLOW_RUN_LIST_LIMIT_MAX = 100;

export const WorkflowRunListStatusSchema = WorkflowRunStatusSchema.extract([
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
]);
export type WorkflowRunListStatus = z.infer<typeof WorkflowRunListStatusSchema>;

export const WORKFLOW_RUN_LIST_SELECTOR_MESSAGE =
  'Name what the runs are selected by: `slug` with `input` — one workflow’s runs started with that input, narrowed by `succeeded` where it is named — or `servingNodeOfPullRequest` alone — the runs serving the plan node that pull request is linked to.';

/** The most tasks one read names in `succeeded`. */
export const WORKFLOW_RUN_LIST_SUCCEEDED_MAX = 4;

const RunListOutputPathSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*|\[\d+\])*$/, {
    message: 'An output path is dotted keys and indexes: `commit.sha`, `jobs[0].id`.',
  });

/** The most values one run input's or recorded output's `oneOf` names. */
export const WORKFLOW_RUN_LIST_ONE_OF_MAX = 8;

const RunInputValueSchema = z.union([z.string().max(512), z.number(), z.boolean()]);
const OneOfValueSchema = z.union([RunInputValueSchema, z.null()]);

/** The most run inputs, or output paths, one combined comparison names. */
export const WORKFLOW_RUN_LIST_COMBINED_MAX = 4;

const COMBINATION_MESSAGE =
  'Each combination in `oneOf` lists one value for every field or path it is compared with, in the same order.';

function combinationsSchema(description: string) {
  return z
    .array(z.array(OneOfValueSchema).min(2).max(WORKFLOW_RUN_LIST_COMBINED_MAX))
    .min(1)
    .max(WORKFLOW_RUN_LIST_ONE_OF_MAX)
    .describe(description);
}

function combinationsFit(
  names: readonly string[],
  combinations: ReadonlyArray<readonly unknown[]>,
) {
  return combinations.every((values) => values.length === names.length);
}

export const WorkflowRunListSucceededTaskSchema = z
  .object({
    taskId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/, { message: 'A task id is letters, digits, `-` and `_`.' })
      .describe('A task of that workflow, by id — `push`.'),
    output: z
      .union([
        z
          .object({
            path: RunListOutputPathSchema.describe(
              'A path into the output the task recorded — `commit.sha`.',
            ),
            equals: RunInputValueSchema.optional().describe(
              'The value the output must hold there.',
            ),
            oneOf: z
              .array(OneOfValueSchema)
              .min(1)
              .max(WORKFLOW_RUN_LIST_ONE_OF_MAX)
              .optional()
              .describe(
                'The values the output may hold there, any one of them. A `null` among them lists a run whose output holds nothing there as well.',
              ),
          })
          .strict()
          .refine((output) => (output.equals === undefined) !== (output.oneOf === undefined), {
            message: 'Name what the output must hold: `equals` one value or `oneOf` a list.',
          }),
        z
          .object({
            paths: z
              .array(RunListOutputPathSchema)
              .min(2)
              .max(WORKFLOW_RUN_LIST_COMBINED_MAX)
              .describe(
                'Paths into the output the task recorded, compared together — `reviewed.depth` and `reviewed.maxTurns`.',
              ),
            oneOf: combinationsSchema(
              'The values the output may hold at those paths together, any one combination of them, each listing one value per path in order. A `null` matches an output that holds nothing at that path.',
            ),
          })
          .strict()
          .refine((output) => combinationsFit(output.paths, output.oneOf), {
            message: COMBINATION_MESSAGE,
          }),
      ])
      .optional()
      .describe(
        'What the task must have recorded as well. Absent, its success alone is asked for.',
      ),
  })
  .strict();
export type WorkflowRunListSucceededTask = z.infer<typeof WorkflowRunListSucceededTaskSchema>;

/** The most run inputs one read names. */
export const WORKFLOW_RUN_LIST_INPUTS_MAX = 4;

const InputFieldSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, {
    message: 'An input field is a run input id: letters, digits and underscores.',
  });

const WorkflowRunListOneInputSchema = z
  .object({
    field: InputFieldSchema.describe('A run input of that workflow, by id — `branch`.'),
    equals: RunInputValueSchema.optional().describe(
      'The value that input must have been started with. A run started without that input is not listed.',
    ),
    oneOf: z
      .array(z.union([RunInputValueSchema, z.null()]))
      .min(1)
      .max(WORKFLOW_RUN_LIST_ONE_OF_MAX)
      .optional()
      .describe(
        'The values that input may have been started with, any one of them. A `null` among them lists a run started without that input as well.',
      ),
  })
  .strict()
  .refine((condition) => (condition.equals === undefined) !== (condition.oneOf === undefined), {
    message: 'Name what the run input must hold: `equals` one value or `oneOf` a list.',
  });

/**
 * Several run inputs compared together, where what one may hold depends on
 * another: a review's turn budget, which its depth sizes.
 */
const WorkflowRunListCombinedInputsSchema = z
  .object({
    fields: z
      .array(InputFieldSchema)
      .min(2)
      .max(WORKFLOW_RUN_LIST_COMBINED_MAX)
      .describe('Run inputs of that workflow, by id, compared together — `depth` and `maxTurns`.'),
    oneOf: combinationsSchema(
      'The values those inputs may have been started with together, any one combination of them, each listing one value per field in order. A `null` matches an input the run was started without.',
    ),
  })
  .strict()
  .refine((condition) => combinationsFit(condition.fields, condition.oneOf), {
    message: COMBINATION_MESSAGE,
  });

export const WorkflowRunListInputConditionSchema = z.union([
  WorkflowRunListOneInputSchema,
  WorkflowRunListCombinedInputsSchema,
]);
export type WorkflowRunListInputCondition = z.infer<typeof WorkflowRunListInputConditionSchema>;

export const WorkflowRunListInputSchema = z
  .object({
    slug: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe(
        'The workflow whose runs are listed, by slug — `publish-local-changes`. Named with `input`.',
      ),
    servingNodeOfPullRequest: z
      .string()
      .url()
      .max(2000)
      .optional()
      .describe(
        'A pull request’s URL, as GitHub’s `html_url` gives it. Lists the runs of any workflow serving the plan node that pull request is linked to, or any node under it — named instead of `slug` and `input`.',
      ),
    input: z
      .union([
        WorkflowRunListInputConditionSchema,
        z.array(WorkflowRunListInputConditionSchema).min(1).max(WORKFLOW_RUN_LIST_INPUTS_MAX),
      ])
      .optional()
      .describe(
        `The run input a listed run was started with, and the value it must hold — or a list of up to ${String(WORKFLOW_RUN_LIST_INPUTS_MAX)} such inputs, every one of which must hold. Named with \`slug\`.`,
      ),
    succeeded: z
      .array(WorkflowRunListSucceededTaskSchema)
      .min(1)
      .max(WORKFLOW_RUN_LIST_SUCCEEDED_MAX)
      .optional()
      .describe(
        `Tasks every listed run succeeded in — and, where \`output\` is named, recorded that value at that path: a publication that pushed one commit is \`[{ taskId: 'push' }, { taskId: 'commit', output: { path: 'commit.sha', equals: <sha> } }]\`. Where any names \`output\`, the newest ${String(WORKFLOW_RUN_LIST_LIMIT_MAX)} runs that succeeded in every named task are read for it, and \`hasMore\` says where more were not. Named with \`slug\` and \`input\`.`,
      ),
    startedByActingOwnerOf: z
      .string()
      .min(1)
      .max(2000)
      .refine((ref) => parsePullRequestRef(ref) !== null, {
        message: 'Name the pull request as owner/repo#number or by its GitHub link.',
      })
      .optional()
      .describe(
        'A pull request, as owner/repo#number or by its GitHub link. Lists only the runs started by the conversation the loop records as its owner, and only while that conversation can act — it has neither ended nor failed. None where the loop records no owner. Named with `slug` and `input`.',
      ),
    status: z
      .array(WorkflowRunListStatusSchema)
      .min(1)
      .max(5)
      .default([...WORKFLOW_RUN_NON_TERMINAL_STATUSES])
      .describe(
        'The statuses listed. Absent, the runs still in flight — `running` and `paused`: a paused run resumes, so it is as much in flight as a running one.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(WORKFLOW_RUN_LIST_LIMIT_MAX)
      .default(WORKFLOW_RUN_LIST_LIMIT_DEFAULT)
      .describe(
        `How many runs at most, newest first. Default ${String(WORKFLOW_RUN_LIST_LIMIT_DEFAULT)}, max ${String(WORKFLOW_RUN_LIST_LIMIT_MAX)}; one page, and no cursor past it.`,
      ),
  })
  .superRefine((query, ctx) => {
    const byInput = query.slug !== undefined && query.input !== undefined;
    const byNode = query.servingNodeOfPullRequest !== undefined;
    const partial = (query.slug === undefined) !== (query.input === undefined);
    const byNodeWithInputFilter =
      byNode && (query.succeeded !== undefined || query.startedByActingOwnerOf !== undefined);
    if (byInput === byNode || partial || byNodeWithInputFilter) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: WORKFLOW_RUN_LIST_SELECTOR_MESSAGE });
    }
  });
export type WorkflowRunListInput = z.infer<typeof WorkflowRunListInputSchema>;

/** The run inputs a query names, as a list: one condition or several, every one of which holds. */
export function runListInputConditions(
  input: WorkflowRunListInput['input'],
): readonly WorkflowRunListInputCondition[] {
  if (input === undefined) return [];
  return Array.isArray(input) ? input : [input];
}

export const WorkflowRunListItemSchema = z.object({
  id: z.string().uuid().describe('The run id, as workflow.run.detail takes it.'),
  status: WorkflowRunListStatusSchema,
  startedAt: z.string().datetime(),
  own: z
    .boolean()
    .describe(
      "Whether the run is the reading conversation's — one it drove, one under a plan root it has taken up, or one no conversation holds. `false` is another conversation's run: in flight all the same, and that conversation's to act on.",
    ),
});
export type WorkflowRunListItem = z.infer<typeof WorkflowRunListItemSchema>;

export const WorkflowRunListOutputSchema = z.object({
  runs: z
    .array(WorkflowRunListItemSchema)
    .describe('The matching runs of the whole space, whoever started them, newest first.'),
  hasMore: z
    .boolean()
    .describe('More runs match than the page holds. The read is one page by design.'),
  planNodeIds: z
    .array(z.string().uuid())
    .optional()
    .describe(
      'With `servingNodeOfPullRequest`: the plan nodes that pull request is linked to — none where no node holds it.',
    ),
  complete: z
    .boolean()
    .optional()
    .describe(
      'With `servingNodeOfPullRequest`: every node under those nodes was read. `false` means the plan below them passed the bounds of one read, so runs serving the nodes past them are not listed — treat the work as unknown, not as none.',
    ),
});
export type WorkflowRunListOutput = z.infer<typeof WorkflowRunListOutputSchema>;
