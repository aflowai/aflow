import {
  deepEqual,
  isUsableJsonSchema,
  type TaskInputContract,
  type TaskInputContractBinding,
  type Workflow,
  type WorkflowTaskInputBinding,
} from '@aflow/schemas';
import { deriveInputContract } from './assembleWorkflow.js';

type WorkflowTask = Workflow['tasks'][number];

export type DerivedContracts =
  { ok: true; tasks: WorkflowTask[] } | { ok: false; reasons: string[] };

/** Compare two JSON values as stored, so an absent key and an undefined one read the same. */
export function sameJson(a: unknown, b: unknown): boolean {
  return deepEqual(normalize(a), normalize(b));
}

function normalize(value: unknown): unknown {
  return value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as unknown);
}

/**
 * Derive every task's inputContract on the patched copy of a workflow.
 *
 * Only the assembler writes an inputContract, so a workflow whose tasks carry
 * one is composed, and its contracts are derived data: a contract the patch
 * wrote is replaced by the derived one. A task carries a derived contract when
 * it carried one before, or when the patch added it or changed its bindings.
 *
 * A run_input entry with no binding of the same name is a declaration, not
 * derived data: an entry task declares there every run input a caller may
 * pass, including one only a later task reads. It stays as the patched task
 * holds it, so the patch sees the surface the start check reads.
 *
 * A binding whose shape the patch left alone carries its old contract entry
 * forward. It is still checked against the patched graph each time: its
 * producer must exist, and a producer that declares ports must declare its
 * port. A producer whose ports the patch changed gives its port's shape afresh.
 */
export function deriveTaskContracts(before: Workflow, after: Workflow): DerivedContracts {
  const composed = before.tasks.some((t) => t.inputContract !== undefined);
  const beforeById = new Map(before.tasks.map((t) => [t.taskId, t] as const));
  if (!composed) {
    return {
      ok: true,
      tasks: after.tasks.map((t) => withContract(t, beforeById.get(t.taskId)?.inputContract)),
    };
  }

  const afterById = new Map(after.tasks.map((t) => [t.taskId, t] as const));
  const changedPorts = new Set(
    after.tasks
      .filter((t) => !sameJson(beforeById.get(t.taskId)?.produces, t.produces))
      .map((t) => t.taskId),
  );

  const reasons: string[] = [];
  const tasks = after.tasks.map((task) => {
    const prior = beforeById.get(task.taskId);
    const bindingsChanged =
      prior === undefined || !sameJson(prior.inputBindings ?? {}, task.inputBindings ?? {});
    if (
      prior?.inputContract === undefined &&
      !bindingsChanged &&
      Object.keys(declaredRunInputs(task, prior)).length === 0
    ) {
      return withContract(task, undefined);
    }
    const derived = deriveOne(task, prior, afterById, changedPorts);
    if (!derived.ok) {
      reasons.push(...derived.reasons);
      return task;
    }
    return withContract(task, derived.contract);
  });
  return reasons.length > 0 ? { ok: false, reasons } : { ok: true, tasks };
}

export function withoutContract(task: WorkflowTask): WorkflowTask {
  const { inputContract: _contract, ...rest } = task;
  void _contract;
  return rest;
}

function withContract(task: WorkflowTask, contract: TaskInputContract | undefined): WorkflowTask {
  const rest = withoutContract(task);
  return contract ? { ...rest, inputContract: contract } : rest;
}

type DeriveOneResult =
  { ok: true; contract: TaskInputContract | undefined } | { ok: false; reasons: string[] };

function deriveOne(
  task: WorkflowTask,
  prior: WorkflowTask | undefined,
  tasksById: ReadonlyMap<string, WorkflowTask>,
  changedPorts: ReadonlySet<string>,
): DeriveOneResult {
  const entries = Object.entries(task.inputBindings ?? {});
  const declared = declaredRunInputs(task, prior);
  if (entries.length === 0 && Object.keys(declared).length === 0) {
    return { ok: true, contract: undefined };
  }

  const bindings: Record<string, TaskInputContractBinding> = { ...declared };
  const reasons: string[] = [];
  for (const [bindAs, binding] of entries) {
    const carried = prior?.inputContract?.bindings[bindAs];
    const unchanged = carried !== undefined && sameJson(prior?.inputBindings?.[bindAs], binding);

    if (binding.kind !== 'task_output') {
      if (unchanged) {
        bindings[bindAs] = carried;
        continue;
      }
      const entry = deriveInputContract(task.taskId, { [bindAs]: binding }, new Map())?.bindings[
        bindAs
      ];
      if (entry) bindings[bindAs] = entry;
      continue;
    }

    // A whole-output binding names no port, so the contract holds no entry for it.
    if (!binding.path) continue;
    const resolved = resolveTaskOutputSchema(
      task.taskId,
      bindAs,
      binding,
      tasksById,
      unchanged ? carried : undefined,
      changedPorts.has(binding.taskId),
    );
    if (!resolved.ok) {
      reasons.push(resolved.reason);
      continue;
    }
    bindings[bindAs] = {
      kind: 'task_output',
      bindAs,
      taskId: binding.taskId,
      outputKey: binding.path,
      schema: resolved.schema,
    };
  }
  return reasons.length > 0 ? { ok: false, reasons } : { ok: true, contract: { bindings } };
}

/**
 * The run_input entries of a task's contract that no input binding of the same
 * name derives, before or after the patch. An entry whose binding the patch
 * removed was derived from it, so it goes with the binding.
 */
function declaredRunInputs(
  task: WorkflowTask,
  prior: WorkflowTask | undefined,
): Record<string, TaskInputContractBinding> {
  const bound = new Set([
    ...Object.keys(task.inputBindings ?? {}),
    ...Object.keys(prior?.inputBindings ?? {}),
  ]);
  return Object.fromEntries(
    Object.entries(task.inputContract?.bindings ?? {}).filter(
      ([bindAs, entry]) => entry.kind === 'run_input' && !bound.has(bindAs),
    ),
  );
}

function resolveTaskOutputSchema(
  consumerId: string,
  bindAs: string,
  binding: Extract<WorkflowTaskInputBinding, { kind: 'task_output' }>,
  tasksById: ReadonlyMap<string, WorkflowTask>,
  carried: TaskInputContractBinding | undefined,
  portsChanged: boolean,
): { ok: true; schema: Record<string, unknown> } | { ok: false; reason: string } {
  const key = binding.path ?? '';
  const subject = `Task "${consumerId}" input "${bindAs}" binds to "${binding.taskId}".${key}, so its inputContract cannot be derived:`;
  const producer = tasksById.get(binding.taskId);
  if (!producer) {
    return {
      ok: false,
      reason: `${subject} the patched workflow holds no task "${binding.taskId}". Point the binding at a task the workflow holds, or add that task in this patch.`,
    };
  }

  const ports = producer.produces ?? [];
  const port = ports.find((p) => p.key === key);
  if (ports.length > 0 && !port) {
    return {
      ok: false,
      reason:
        `${subject} producer task "${producer.taskId}" declares no port "${key}". Its ports are ${ports.map((p) => p.key).join(', ')}. ` +
        `Add the port to "${producer.taskId}" in this patch with the shape it holds: { "op": "add", "path": "/tasks/${producer.taskId}/produces/-", "value": { "key": "${key}", "shape": { "type": "object" }, "semantics": "data" } }.`,
    };
  }
  if (port && (portsChanged || !carried)) return { ok: true, schema: port.shape };
  if (carried) return { ok: true, schema: carried.schema };

  const field = outputSchemaField(producer, key);
  if (field) return { ok: true, schema: field };

  return {
    ok: false,
    reason:
      `${subject} producer task "${producer.taskId}" declares no produces[] port "${key}", and its outputContract.schema has no property "${key}". ` +
      `Add the port to "${producer.taskId}" in this patch with the shape it holds: { "op": "add", "path": "/tasks/${producer.taskId}/produces", "value": [{ "key": "${key}", "shape": { "type": "object" }, "semantics": "data" }] }.`,
  };
}

/** The schema of one top-level field of a producer's declared output, when it declares one. */
function outputSchemaField(
  producer: WorkflowTask,
  key: string,
): Record<string, unknown> | undefined {
  const properties = producer.outputContract?.schema?.['properties'];
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return undefined;
  const field = (properties as Record<string, unknown>)[key];
  return isUsableJsonSchema(field) ? field : undefined;
}
