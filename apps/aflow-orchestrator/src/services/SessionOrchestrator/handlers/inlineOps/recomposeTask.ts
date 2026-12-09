import type { ZodIssue } from 'zod';
import {
  RecomposeDraftTaskSchema,
  TASK_GOAL_MAX_CHARS,
  isTaskOutputConsume,
  isUsableJsonSchema,
  type TaskGraphDraftTask,
  type Workflow,
  type WorkflowPatchInput,
  type WorkflowTaskOutputPort,
} from '@aflow/schemas';
import { describeZodIssues } from '@aflow/cybernetic-runtime';
import { lowerTask } from './assembleWorkflow.js';
import { withoutContract } from './deriveTaskContracts.js';

type PatchOp = WorkflowPatchInput['operations'][number];

export type RecomposeResult = { ok: true; op: PatchOp } | { ok: false; reason: string };

/**
 * Recompose one task of an existing skill: lower a compose-skill draft task
 * the way the assembler lowers it, against the producers the skill already
 * holds, and express the result as one replace of that task. The op joins the
 * patch it came with, so it is staged and validated with the rest of the patch
 * as a whole. The contract it carries is derived again there.
 */
export function recomposeTaskOp(rawTask: unknown, workflow: Workflow): RecomposeResult {
  const parsed = RecomposeDraftTaskSchema.safeParse(rawTask);
  if (!parsed.success) {
    return { ok: false, reason: describeRefusal(rawTask, parsed.error.issues) };
  }
  const draft = parsed.data;
  if (draft.type === 'decision') {
    return {
      ok: false,
      reason:
        'recompose.task is a decision task, which compose-skill expands into an operation task and its routes. Write that task and its routes with operations instead.',
    };
  }

  const index = workflow.tasks.findIndex((t) => t.taskId === draft.taskId);
  const existing = workflow.tasks[index];
  if (!existing) {
    return {
      ok: false,
      reason: `recompose.task names task "${draft.taskId}", which the skill does not hold. Recompose replaces one task the skill holds. Add a new task with an add /tasks/- operation.`,
    };
  }

  const ports = producerPorts(workflow, draft);
  const missing = missingProducers(draft, workflow, ports);
  if (missing.length > 0) return { ok: false, reason: missing.join('\n') };

  let lowered;
  try {
    lowered = lowerTask(draft, {
      producedKeys: new Set(ports.keys()),
      producerPortIndex: ports,
    });
  } catch (err) {
    return {
      ok: false,
      reason: `recompose.task "${draft.taskId}" cannot be lowered: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return {
    ok: true,
    op: {
      op: 'replace',
      path: `/tasks/${String(index)}`,
      value: { ...withoutContract(lowered), name: existing.name },
    },
  };
}

/**
 * Name every schema issue of the draft in one refusal, so one round surfaces
 * them all. A too-long goal is named with its length and limits.
 */
function describeRefusal(rawTask: unknown, issues: readonly ZodIssue[]): string {
  const goalIssue = issues.find(isTooLongGoal);
  const tooLong = goalIssue ? tooLongGoal(rawTask) : undefined;
  if (!tooLong) {
    return `recompose.task is not a compose-skill draft task: ${describeZodIssues(issues)}`;
  }
  const rest = issues.filter((i) => i !== goalIssue);
  if (rest.length === 0) return tooLong;
  return `${tooLong} It is also not a compose-skill draft task: ${describeZodIssues(rest)}`;
}

function isTooLongGoal(issue: ZodIssue): boolean {
  return (
    issue.code === 'too_big' &&
    issue.type === 'string' &&
    issue.path.length === 1 &&
    issue.path[0] === 'goal'
  );
}

/**
 * Name a goal longer than a stored task goal holds. Recompose takes as much as
 * storage does, so the stored limit is the recompose limit.
 */
function tooLongGoal(rawTask: unknown): string | undefined {
  if (rawTask === null || typeof rawTask !== 'object') return undefined;
  const { taskId, goal } = rawTask as Record<string, unknown>;
  if (typeof goal !== 'string') return undefined;
  const subject = typeof taskId === 'string' ? `recompose.task "${taskId}"` : 'recompose.task';
  const limit = String(TASK_GOAL_MAX_CHARS);
  return (
    `${subject} sets goal to ${String(goal.length)} characters. ` +
    `Its stored limit is ${limit} characters, and the recompose limit is the same ${limit}. ` +
    `Shorten it to ${limit} characters or fewer.`
  );
}

/**
 * Every output another task offers, keyed `<taskId>::<key>`: its declared
 * ports, and each top-level field its output contract declares. A composed
 * skill's operation tasks often declare their output only as a contract.
 */
function producerPorts(
  workflow: Workflow,
  draft: TaskGraphDraftTask,
): Map<string, WorkflowTaskOutputPort> {
  const out = new Map<string, WorkflowTaskOutputPort>();
  for (const task of workflow.tasks) {
    if (task.taskId === draft.taskId) continue;
    const properties = task.outputContract?.schema?.['properties'];
    if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
      for (const [key, shape] of Object.entries(properties as Record<string, unknown>)) {
        if (isUsableJsonSchema(shape)) {
          out.set(`${task.taskId}::${key}`, { key, shape, semantics: 'data' });
        }
      }
    }
    for (const port of task.produces ?? []) out.set(`${task.taskId}::${port.key}`, port);
  }
  for (const port of draft.produces) {
    if (isUsableJsonSchema(port.shape)) {
      out.set(`${draft.taskId}::${port.key}`, {
        key: port.key,
        shape: port.shape,
        semantics: port.semantics,
      });
    }
  }
  return out;
}

function missingProducers(
  draft: TaskGraphDraftTask,
  workflow: Workflow,
  ports: ReadonlyMap<string, WorkflowTaskOutputPort>,
): string[] {
  if (draft.type === 'human') return [];
  const reasons: string[] = [];
  for (const consume of draft.consumes) {
    if (!isTaskOutputConsume(consume)) continue;
    if (ports.has(`${consume.taskId}::${consume.outputKey}`)) continue;
    const subject = `recompose.task "${draft.taskId}" consumes "${consume.taskId}".${consume.outputKey}`;
    const producer = workflow.tasks.find((t) => t.taskId === consume.taskId);
    if (!producer) {
      reasons.push(`${subject}, and the skill holds no task "${consume.taskId}".`);
      continue;
    }
    const port = `{ "key": "${consume.outputKey}", "shape": { "type": "object" }, "semantics": "data" }`;
    const add =
      (producer.produces ?? []).length > 0
        ? `{ "op": "add", "path": "/tasks/${producer.taskId}/produces/-", "value": ${port} }`
        : `{ "op": "add", "path": "/tasks/${producer.taskId}/produces", "value": [${port}] }`;
    reasons.push(
      `${subject}, and producer task "${producer.taskId}" declares no port or output field "${consume.outputKey}". Add the port with the shape it holds in the operations of this patch: ${add}.`,
    );
  }
  return reasons;
}
