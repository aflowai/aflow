import { StagedChangeOpSchema, type StagedChangeOp, type Workflow } from '@aflow/schemas';
import { describeZodIssues } from '@aflow/cybernetic-runtime';
import { sameJson, withoutContract } from './deriveTaskContracts.js';

type WorkflowTask = Workflow['tasks'][number];

export interface StagedDiff {
  ops: StagedChangeOp[];
  /** Each change the staged vocabulary holds no op for, or an op the store refuses, named. */
  unstageable: string[];
}

/** Fields a metadata patch writes at once, which never reach a proposal. */
const METADATA_FIELDS = new Set([
  'name',
  'description',
  'assignedAgent',
  'taskAssignments',
  'budget',
  'status',
]);

/** Fields the platform stamps, which no patch stages. */
const STAMPED_FIELDS = new Set(['id', 'slug', 'revision', 'createdAt', 'updatedAt']);

/** Fields lowered below, each to its own op. */
const STAGED_FIELDS = new Set([
  'tasks',
  'outcomes',
  'iteration',
  'stateVariables',
  'output',
  'runInputs',
]);

/** Task fields that each have an op narrower than replacing the whole task. */
const NARROW_TASK_FIELDS = new Set(['goal', 'dependsOn', 'context', 'routes']);

/**
 * Lower the difference between a workflow and its patched copy into the ops a
 * proposal stores. The copy has already been validated whole, so this only
 * expresses it: it compares the result, never the edits that led there.
 *
 * Ratification applies the ops in order and validates the result once, so
 * added tasks come first, then the edits, then removals, then the order.
 */
export function stageWorkflowDiff(before: Workflow, after: Workflow): StagedDiff {
  const unstageable = otherDefinitionChanges(before, after);
  const ops: StagedChangeOp[] = [
    ...taskOps(before, after),
    ...outcomeOps(before, after, unstageable),
    ...iterationOps(before, after, unstageable),
    ...contractOps(before, after),
  ];
  // Each op must take what the field it writes stores. One that refuses a
  // value storage accepts is a gap to surface, never to hide behind replace_task.
  for (const op of ops) {
    const stored = StagedChangeOpSchema.safeParse(op);
    if (!stored.success) {
      unstageable.push(
        `The patch lowers to a ${op.op} op the proposal store refuses: ${describeZodIssues(stored.error.issues)}`,
      );
    }
  }
  return { ops, unstageable };
}

function otherDefinitionChanges(before: Workflow, after: Workflow): string[] {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: string[] = [];
  for (const field of fields) {
    if (METADATA_FIELDS.has(field) || STAMPED_FIELDS.has(field) || STAGED_FIELDS.has(field)) {
      continue;
    }
    const a = (before as Record<string, unknown>)[field];
    const b = (after as Record<string, unknown>)[field];
    if (!sameJson(a, b)) {
      out.push(
        `The patch changes /${field}, and a proposal holds no op for it. A proposal stages tasks, routes, outcome thresholds, stateVariables, output, runInputs and the iteration policy. Leave /${field} as it is.`,
      );
    }
  }
  return out;
}

function taskOps(before: Workflow, after: Workflow): StagedChangeOp[] {
  const beforeById = new Map(before.tasks.map((t) => [t.taskId, t] as const));
  const afterIds = new Set(after.tasks.map((t) => t.taskId));

  const added = orderAdded(after.tasks.filter((t) => !beforeById.has(t.taskId)));
  const adds: StagedChangeOp[] = [];
  for (const task of added) {
    const authored = withoutContract(task);
    adds.push({
      op: 'add_task',
      task: authored,
      ...((task.dependsOn ?? []).length === 0 ? { source: true } : {}),
    });
    // A stored add_task holds the authored form only, so the derived fields follow it.
    if (!sameJson(authored, task)) adds.push({ op: 'replace_task', taskId: task.taskId, task });
  }

  const edits: StagedChangeOp[] = [];
  for (const task of after.tasks) {
    const prior = beforeById.get(task.taskId);
    if (prior && !sameJson(prior, task)) edits.push(...editOps(prior, task));
  }

  const removes: StagedChangeOp[] = before.tasks
    .filter((t) => !afterIds.has(t.taskId))
    .map((t) => ({ op: 'remove_task', taskId: t.taskId }));

  // Adds append, so the order ratification produces is the survivors, then the adds.
  const produced = [
    ...before.tasks.filter((t) => afterIds.has(t.taskId)).map((t) => t.taskId),
    ...added.map((t) => t.taskId),
  ];
  const wanted = after.tasks.map((t) => t.taskId);
  const reorder: StagedChangeOp[] = sameJson(produced, wanted)
    ? []
    : [{ op: 'reorder_tasks', taskIds: wanted }];

  return [...adds, ...edits, ...removes, ...reorder];
}

/** An added task waits for the added tasks it depends on, since add_task needs them present. */
function orderAdded(tasks: WorkflowTask[]): WorkflowTask[] {
  const pending = new Map(tasks.map((t) => [t.taskId, t] as const));
  const out: WorkflowTask[] = [];
  while (pending.size > 0) {
    const ready = [...pending.values()].filter((t) =>
      (t.dependsOn ?? []).every((dep) => !pending.has(dep) || dep === t.taskId),
    );
    // A cycle among added tasks is the graph check's to refuse. Stage them as written.
    const next = ready.length > 0 ? ready : [...pending.values()];
    for (const task of next) {
      out.push(task);
      pending.delete(task.taskId);
    }
  }
  return out;
}

/**
 * Each system_feedback binding the patch adds or sets, named. The platform
 * injects that binding on a rerunnable producer, so no author writes one. A
 * binding the workflow already stores, left as it is, is not the patch's.
 */
export function authoredSystemFeedback(before: Workflow, after: Workflow): string[] {
  const beforeById = new Map(before.tasks.map((t) => [t.taskId, t] as const));
  const out: string[] = [];
  for (const task of after.tasks) {
    for (const [bindAs, binding] of Object.entries(task.inputBindings ?? {})) {
      if (binding.kind !== 'system_feedback') continue;
      if (sameJson(beforeById.get(task.taskId)?.inputBindings?.[bindAs], binding)) continue;
      out.push(
        `The patch sets task "${task.taskId}" input "${bindAs}" to a system_feedback binding. system_feedback is a platform-injected binding kind, emitted by assembleWorkflow on rerunnable producers, and it must not be authored directly. Remove that binding from the patch.`,
      );
    }
  }
  return out;
}

function editOps(prior: WorkflowTask, task: WorkflowTask): StagedChangeOp[] {
  const fields = new Set([...Object.keys(prior), ...Object.keys(task)]);
  const changed = [...fields].filter(
    (f) => !sameJson((prior as Record<string, unknown>)[f], (task as Record<string, unknown>)[f]),
  );
  const narrow =
    changed.every((f) => NARROW_TASK_FIELDS.has(f)) &&
    (!changed.includes('context') || task.context !== undefined);
  if (!narrow) return [{ op: 'replace_task', taskId: task.taskId, task }];

  const ops: StagedChangeOp[] = [];
  for (const field of changed) {
    if (field === 'goal') {
      ops.push({ op: 'update_task_goal', taskId: task.taskId, newGoal: task.goal });
    } else if (field === 'dependsOn') {
      const dependsOn = task.dependsOn ?? [];
      ops.push({
        op: 'update_task_dependencies',
        taskId: task.taskId,
        dependsOn,
        ...(dependsOn.length === 0 ? { source: true } : {}),
      });
    } else if (field === 'context' && task.context) {
      ops.push({ op: 'update_task_context_spec', taskId: task.taskId, contextSpec: task.context });
    } else if (field === 'routes') {
      ops.push({ op: 'update_task_routes', taskId: task.taskId, routes: task.routes ?? [] });
    }
  }
  return ops;
}

function outcomeOps(before: Workflow, after: Workflow, unstageable: string[]): StagedChangeOp[] {
  if (sameJson(before.outcomes, after.outcomes)) return [];
  const sameShape =
    before.outcomes.length === after.outcomes.length &&
    before.outcomes.every((o, i) => {
      const next = after.outcomes[i];
      if (next?.id !== o.id) return false;
      const { target: _a, ...restBefore } = o.evaluator as Record<string, unknown>;
      const { target: _b, ...restAfter } = next.evaluator as Record<string, unknown>;
      void _a;
      void _b;
      return sameJson({ ...o, evaluator: restBefore }, { ...next, evaluator: restAfter });
    });
  if (!sameShape) {
    unstageable.push(
      'The patch changes /outcomes beyond an evaluator target, and a proposal holds an op only for /outcomes/{i}/evaluator/target. Change the threshold alone.',
    );
    return [];
  }
  const ops: StagedChangeOp[] = [];
  after.outcomes.forEach((o, i) => {
    const target = (o.evaluator as Record<string, unknown>)['target'];
    const priorTarget = (before.outcomes[i]?.evaluator as Record<string, unknown>)['target'];
    if (sameJson(target, priorTarget)) return;
    if (typeof target !== 'number') {
      unstageable.push(
        `The patch sets outcome "${o.id}" target to a value that is not a number, and a proposal stages a numeric threshold only.`,
      );
      return;
    }
    ops.push({ op: 'update_outcome_threshold', outcomeId: o.id, newTarget: target });
  });
  return ops;
}

function iterationOps(before: Workflow, after: Workflow, unstageable: string[]): StagedChangeOp[] {
  if (sameJson(before.iteration, after.iteration)) return [];
  const prior = before.iteration as Record<string, unknown>;
  const next = after.iteration as Record<string, unknown>;
  if (prior['auto'] !== next['auto']) {
    unstageable.push(
      'The patch changes /iteration/auto. Whether a workflow re-runs on its own is the operator’s decision. Leave auto as it is and change the other iteration fields, or ask the operator.',
    );
    return [];
  }
  const staged = ['maxConsecutiveRuns', 'cooldownMs', 'stopOnOutcomesMet'];
  const other = Object.keys({ ...prior, ...next }).filter(
    (k) => k !== 'auto' && !staged.includes(k) && !sameJson(prior[k], next[k]),
  );
  if (other.length > 0) {
    unstageable.push(
      `The patch changes /iteration/${other.join(', /iteration/')}, and a proposal stages only maxConsecutiveRuns, cooldownMs and stopOnOutcomesMet.`,
    );
    return [];
  }
  const it = after.iteration;
  return [
    {
      op: 'update_iteration_policy',
      ...(sameJson(prior['maxConsecutiveRuns'], next['maxConsecutiveRuns'])
        ? {}
        : { maxConsecutiveRuns: it.maxConsecutiveRuns }),
      ...(sameJson(prior['cooldownMs'], next['cooldownMs']) ? {} : { cooldownMs: it.cooldownMs }),
      ...(sameJson(prior['stopOnOutcomesMet'], next['stopOnOutcomesMet'])
        ? {}
        : { stopOnOutcomesMet: it.stopOnOutcomesMet }),
    },
  ];
}

function contractOps(before: Workflow, after: Workflow): StagedChangeOp[] {
  const stateChanged = !sameJson(before.stateVariables, after.stateVariables);
  const outputChanged = !sameJson(before.output, after.output);
  const runInputsChanged = !sameJson(before.runInputs, after.runInputs);
  if (!stateChanged && !outputChanged && !runInputsChanged) return [];
  return [
    {
      op: 'update_workflow_contract',
      ...(stateChanged ? { stateVariables: after.stateVariables } : {}),
      ...(outputChanged ? { output: after.output ?? null } : {}),
      ...(runInputsChanged ? { runInputs: after.runInputs } : {}),
    },
  ];
}
