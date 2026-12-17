import { describe, expect, it } from 'vitest';
import { StagedChangeOpSchema } from '../cybernetic/stagedChange.js';
import { ProcedureActivationSchema } from '../cybernetic/context.js';
import { WORKFLOW_TASKS_MAX } from '../operations/workflow/definition.js';
import { TASK_GOAL_MAX_CHARS, WorkflowTaskSchema } from '../operations/workflow/task.js';

/**
 * A staged op writes one stored field. Each op must take every value the
 * stored field takes, so no patch is refused for a length storage accepts.
 */
describe('a staged op takes what the field it writes stores', () => {
  const task = { taskId: 'resolve-theses', name: 'Resolve', type: 'agent' as const };

  it('takes a task goal up to the stored goal limit, and refuses one past it', () => {
    const atLimit = 'g'.repeat(TASK_GOAL_MAX_CHARS);
    expect(WorkflowTaskSchema.safeParse({ ...task, goal: atLimit }).success).toBe(true);
    for (const op of [
      { op: 'update_task_goal', taskId: task.taskId, newGoal: atLimit },
      { op: 'replace_task', taskId: task.taskId, task: { ...task, goal: atLimit } },
    ]) {
      expect(StagedChangeOpSchema.safeParse(op).success).toBe(true);
    }
    const pastLimit = `${atLimit}g`;
    expect(WorkflowTaskSchema.safeParse({ ...task, goal: pastLimit }).success).toBe(false);
    expect(
      StagedChangeOpSchema.safeParse({
        op: 'update_task_goal',
        taskId: task.taskId,
        newGoal: pastLimit,
      }).success,
    ).toBe(false);
  });

  it('takes as many dependencies as a workflow holds tasks', () => {
    const dependsOn = Array.from({ length: WORKFLOW_TASKS_MAX }, (_, i) =>
      `t${String(i)}`.padEnd(64, 'x'),
    );
    expect(WorkflowTaskSchema.safeParse({ ...task, goal: 'g', dependsOn }).success).toBe(true);
    expect(
      StagedChangeOpSchema.safeParse({
        op: 'update_task_dependencies',
        taskId: task.taskId,
        dependsOn,
      }).success,
    ).toBe(true);
  });

  it('takes an activation hint and a trigger pattern as long as an activation stores', () => {
    const activationHint = 'h'.repeat(500);
    const pattern = 'p'.repeat(200);
    expect(
      ProcedureActivationSchema.safeParse({ triggerPatterns: [pattern], activationHint }).success,
    ).toBe(true);
    expect(
      StagedChangeOpSchema.safeParse({ op: 'update_activation_hint', newHint: activationHint })
        .success,
    ).toBe(true);
    expect(StagedChangeOpSchema.safeParse({ op: 'add_trigger_pattern', pattern }).success).toBe(
      true,
    );
  });
});
