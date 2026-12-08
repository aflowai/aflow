import { describe, expect, it } from 'vitest';
import type { Workflow, WorkflowTaskRoute } from '@aflow/schemas';
import { convertWorkflowPatchToStagedOps } from '../workflowPatchToStagedOps.js';

const BILLING: WorkflowTaskRoute = {
  when: { expression: "output.answers.team.value == 'billing'" },
  enable: ['billing'],
};
const REFUND: WorkflowTaskRoute = {
  when: { expression: "output.answers.team.value == 'refund'" },
  enable: ['refund'],
};

const existing = {
  id: '00000000-0000-0000-0000-0000000000aa',
  slug: 'triage',
  name: 'Triage',
  description: '',
  mode: 'process',
  revision: 1,
  status: 'approved',
  tasks: [
    {
      taskId: 'triage',
      name: 'Triage',
      goal: 'Name the team the ticket belongs to.',
      type: 'agent',
      outputContract: {
        schema: {
          type: 'object',
          required: ['answers'],
          properties: {
            answers: {
              type: 'object',
              properties: {
                team: {
                  type: 'object',
                  properties: { value: { type: 'string', enum: ['billing', 'refund'] } },
                },
              },
            },
          },
        },
      },
      routes: [BILLING],
    },
    { taskId: 'billing', name: 'Billing', goal: 'Handle billing.', type: 'agent' },
  ],
  outcomes: [{ id: 'done', name: 'Done', evaluator: { type: 'manual', instruction: 'ok' } }],
  iteration: { auto: false, maxConsecutiveRuns: 1, stopOnOutcomesMet: true, cooldownMs: 0 },
  stateVariables: [],
  createdAt: '2026-10-16T00:00:00.000Z',
  updatedAt: '2026-10-16T00:00:00.000Z',
} as Workflow;

const refundTask = { taskId: 'refund', name: 'Refund', goal: 'Handle refunds.', type: 'agent' };

describe('a patch under a task’s routes is staged as its routes', () => {
  it('adds a branch as one task and one route', () => {
    const out = convertWorkflowPatchToStagedOps(
      [
        { op: 'add', path: '/tasks/-', value: refundTask },
        { op: 'add', path: '/tasks/0/routes/-', value: REFUND },
      ],
      existing,
    );
    expect(out.ok && out.ops).toEqual([
      { op: 'add_task', task: refundTask, source: true },
      { op: 'update_task_routes', taskId: 'triage', routes: [BILLING, REFUND] },
    ]);
  });

  it('extends what one route enables', () => {
    const withRefund = { ...existing, tasks: [...existing.tasks, refundTask] } as Workflow;
    const out = convertWorkflowPatchToStagedOps(
      [{ op: 'add', path: '/tasks/0/routes/0/enable/-', value: 'refund' }],
      withRefund,
    );
    expect(out.ok && out.ops).toEqual([
      {
        op: 'update_task_routes',
        taskId: 'triage',
        routes: [{ ...BILLING, enable: ['billing', 'refund'] }],
      },
    ]);
  });

  it('stages an empty list when the routes are removed', () => {
    const out = convertWorkflowPatchToStagedOps(
      [
        { op: 'remove', path: '/tasks/0/routes' },
        { op: 'add', path: '/tasks/1/dependsOn', value: ['triage'] },
      ],
      existing,
    );
    expect(out.ok && out.ops).toEqual([
      { op: 'update_task_routes', taskId: 'triage', routes: [] },
      { op: 'update_task_dependencies', taskId: 'billing', dependsOn: ['triage'] },
    ]);
  });

  it('refuses a route that is not a route, naming where it fails', () => {
    const out = convertWorkflowPatchToStagedOps(
      [{ op: 'add', path: '/tasks/0/routes/-', value: { when: 'x', enable: [] } }],
      existing,
    );
    expect(out.ok).toBe(false);
    expect(!out.ok && out.reason).toContain('tasks.0.routes.1');
  });
});
