import { WorkflowRunStartInputSchema, type WorkflowTask } from '@aflow/schemas';

const PLAN_NODE_ID = 'planNodeId';

export type StartPlanNodeResult =
  | { ok: true; planNodeId?: string; inputs?: Record<string, unknown> }
  | {
      ok: false;
      code: 'PLAN_NODE_ID_INVALID' | 'PLAN_NODE_ID_CONFLICT';
      message: string;
    };

function declaresPlanNodeIdInput(task: WorkflowTask): boolean {
  return (
    Object.prototype.hasOwnProperty.call(task.inputContract?.bindings ?? {}, PLAN_NODE_ID) ||
    Object.prototype.hasOwnProperty.call(task.inputBindings ?? {}, PLAN_NODE_ID)
  );
}

/**
 * The plan node a workflow.run.start serves is its `planNodeId`, beside
 * `inputs`. A caller that writes it among `inputs` instead, for a skill whose
 * entry task declares no input of that name, has it lifted beside them: refused
 * as an unknown input, the start was retried without it and served no node.
 */
export function liftPlanNodeIdFromInputs(
  start: {
    slug: string;
    planNodeId?: string | undefined;
    inputs?: Record<string, unknown> | undefined;
  },
  tasks: readonly WorkflowTask[],
): StartPlanNodeResult {
  const kept = {
    ok: true as const,
    ...(start.planNodeId !== undefined ? { planNodeId: start.planNodeId } : {}),
    ...(start.inputs !== undefined ? { inputs: start.inputs } : {}),
  };
  const inputs = start.inputs;
  if (inputs === undefined || !Object.prototype.hasOwnProperty.call(inputs, PLAN_NODE_ID)) {
    return kept;
  }
  const entryTasks = tasks.filter((t) => !t.dependsOn || t.dependsOn.length === 0);
  if (entryTasks.some(declaresPlanNodeIdInput)) return kept;

  const value = inputs[PLAN_NODE_ID];
  const parsed = WorkflowRunStartInputSchema.shape.planNodeId.safeParse(value);
  if (value === undefined || !parsed.success || parsed.data === undefined) {
    return {
      ok: false,
      code: 'PLAN_NODE_ID_INVALID',
      message: `inputs.planNodeId for "${start.slug}" is not a plan node id: pass the node's id as \`planNodeId\` beside \`inputs\`. Nothing was started.`,
    };
  }
  if (start.planNodeId !== undefined && start.planNodeId !== parsed.data) {
    return {
      ok: false,
      code: 'PLAN_NODE_ID_CONFLICT',
      message: `The start of "${start.slug}" names plan node "${start.planNodeId}" as \`planNodeId\` and "${parsed.data}" in \`inputs\`. Pass one node as \`planNodeId\` beside \`inputs\`. Nothing was started.`,
    };
  }
  const { [PLAN_NODE_ID]: _lifted, ...rest } = inputs;
  return {
    ok: true,
    planNodeId: parsed.data,
    ...(Object.keys(rest).length > 0 ? { inputs: rest } : {}),
  };
}
