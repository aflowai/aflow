import { describe, it, expect } from 'vitest';
import { TASK_GOAL_MAX_CHARS, type StagedChangeOp, type Workflow } from '@aflow/schemas';
import { applyOpsToSnapshot } from '@aflow/cybernetic-runtime';
import { getSkillCatalogEntry } from '@aflow/platform-artifacts';
import {
  convertWorkflowPatchToStagedOps,
  convertManifestPatchToStagedOps,
  isManifestPatchOp,
  type ManifestPatchDoc,
} from '../workflowPatchToStagedOps.js';
import { stageWorkflowDiff } from '../stageWorkflowDiff.js';

function makeWorkflow(): Workflow {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    slug: 'propose-and-execute-trade',
    name: 'Propose and Execute Trade',
    description: '',
    outcomes: [
      {
        id: 'order-submitted',
        name: 'Order Submitted',
        evaluator: {
          type: 'threshold',
          metric: 'success',
          operator: 'gte',
          target: 1,
        },
      },
    ],
    mode: 'process',
    tasks: [
      { taskId: 'hydrate', name: 'Hydrate', goal: 'Hydrate inputs.', type: 'agent' },
      {
        taskId: 'submit-order',
        name: 'Submit Order',
        goal: 'Submit the order.',
        type: 'agent',
        dependsOn: ['hydrate'],
        context: {
          strategy: 'scoped',
          capabilities: {
            integrations: [
              {
                capabilityId: 'kaggle',
                binding: { kind: 'binding' as const, bindingId: 'kaggle-binding' },
                sourceKind: 'api',
                integrationId: 'kaggle',
                toolNames: [{ toolName: 'download_file' }],
              },
            ],
          },
        },
      },
    ],
    iteration: { auto: false, maxConsecutiveRuns: 1, stopOnOutcomesMet: true, cooldownMs: 0 },
    stateVariables: [],
    revision: 1,
    status: 'approved',
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
  };
}

type Outcome = ReturnType<typeof convertWorkflowPatchToStagedOps>;

function staged(out: Outcome): StagedChangeOp[] {
  if (!out.ok) throw new Error(`${out.code}: ${out.reason}`);
  return out.ops;
}

function refused(out: Outcome): Extract<Outcome, { ok: false }> {
  if (out.ok) throw new Error(`expected a refusal, got ${JSON.stringify(out.ops)}`);
  return out;
}

describe('convertWorkflowPatchToStagedOps lowers the patched workflow, not each op', () => {
  it('stages a goal change as update_task_goal', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/1/goal', value: 'Fixed goal text.' }],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      { op: 'update_task_goal', taskId: 'submit-order', newGoal: 'Fixed goal text.' },
    ]);
  });

  it('marks emptied dependsOn as a source-task promotion, staged before the removal', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'replace', path: '/tasks/1/dependsOn', value: [] },
          { op: 'remove', path: '/tasks/0' },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      { op: 'update_task_dependencies', taskId: 'submit-order', dependsOn: [], source: true },
      { op: 'remove_task', taskId: 'hydrate' },
    ]);
  });

  it('stages an added task before the dependency that names it', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'replace', path: '/tasks/1/dependsOn', value: ['analyze'] },
          {
            op: 'add',
            path: '/tasks/1',
            value: {
              taskId: 'analyze',
              name: 'Analyze',
              goal: 'Analyze.',
              type: 'agent',
              dependsOn: ['hydrate'],
            },
          },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops.map((op) => op.op)).toEqual([
      'add_task',
      'update_task_dependencies',
      'reorder_tasks',
    ]);
    expect(ops[2]).toEqual({
      op: 'reorder_tasks',
      taskIds: ['hydrate', 'analyze', 'submit-order'],
    });
  });

  it('stages a removed task as remove_task', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps([{ op: 'remove', path: '/tasks/1' }], makeWorkflow()),
    );
    expect(ops).toEqual([{ op: 'remove_task', taskId: 'submit-order' }]);
  });

  it('stages an appended task as add_task', () => {
    const task = {
      taskId: 'analyze',
      name: 'Analyze',
      goal: 'Analyze inputs.market.',
      type: 'agent',
      dependsOn: ['hydrate'],
    };
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'add', path: '/tasks/-', value: task }],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([{ op: 'add_task', task }]);
  });

  it('stages an outcome threshold as update_outcome_threshold', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/outcomes/0/evaluator/target', value: 0.95 }],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      { op: 'update_outcome_threshold', outcomeId: 'order-submitted', newTarget: 0.95 },
    ]);
  });

  it('stages the iteration fields that changed as update_iteration_policy', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'replace',
            path: '/iteration',
            value: {
              auto: false,
              maxConsecutiveRuns: 5,
              stopOnOutcomesMet: false,
              cooldownMs: 1000,
            },
          },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      {
        op: 'update_iteration_policy',
        maxConsecutiveRuns: 5,
        cooldownMs: 1000,
        stopOnOutcomesMet: false,
      },
    ]);
  });

  it('refuses an iteration auto flip, which is the operator’s decision', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/iteration/auto', value: true }],
        makeWorkflow(),
      ),
    );
    expect(out.code).toBe('WORKFLOW_PATCH_UNSUPPORTED');
    expect(out.reason).toContain('operator’s decision');
  });

  it('stages a nested context edit as update_task_context_spec with the whole context', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'add',
            path: '/tasks/1/context/capabilities/integrations/0/toolNames/-',
            value: { toolName: 'submit_blob_url' },
          },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      {
        op: 'update_task_context_spec',
        taskId: 'submit-order',
        contextSpec: {
          strategy: 'scoped',
          contextPolicy: 'auto-optimize',
          learnings: 'active',
          capabilities: {
            operations: [],
            integrations: [
              {
                capabilityId: 'kaggle',
                binding: { kind: 'binding' as const, bindingId: 'kaggle-binding' },
                sourceKind: 'api',
                integrationId: 'kaggle',
                allTools: false,
                toolNames: [{ toolName: 'download_file' }, { toolName: 'submit_blob_url' }],
              },
            ],
          },
        },
      },
    ]);
  });

  it('refuses a context the result leaves invalid, naming the field', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'replace',
            path: '/tasks/1/context/capabilities/integrations/0/sourceKind',
            value: 'ftp',
          },
        ],
        makeWorkflow(),
      ),
    );
    expect(out.code).toBe('WORKFLOW_PATCH_INVALID');
    expect(out.reason).toContain('sourceKind');
  });

  it('stages a deep task edit as replace_task with the whole patched task', () => {
    const schema = {
      type: 'object',
      properties: { submissionUrl: { type: 'string' } },
      required: ['submissionUrl'],
      additionalProperties: false,
    };
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'add', path: '/tasks/1/outputContract', value: { schema } }],
        makeWorkflow(),
      ),
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      op: 'replace_task',
      taskId: 'submit-order',
      task: { taskId: 'submit-order', outputContract: { schema } },
    });
  });

  it('stages output and state variable edits as update_workflow_contract', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'add',
            path: '/stateVariables/-',
            value: { variableId: 'submissionUrl', name: 'Submission URL' },
          },
          { op: 'add', path: '/output', value: { primary: 'submissionUrl' } },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      {
        op: 'update_workflow_contract',
        stateVariables: [
          {
            variableId: 'submissionUrl',
            name: 'Submission URL',
            required: false,
            sensitive: false,
            immutable: false,
          },
        ],
        output: { primary: 'submissionUrl' },
      },
    ]);
  });

  it('stages a renamed task as a removal and an addition', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/1/taskId', value: 'place-order' }],
        makeWorkflow(),
      ),
    );
    expect(ops.map((op) => op.op)).toEqual(['add_task', 'remove_task']);
    expect(ops[0]).toMatchObject({ task: { taskId: 'place-order' } });
  });

  it('refuses move, copy and test ops', () => {
    for (const op of [
      { op: 'move' as const, path: '/tasks/1', from: '/tasks/0' },
      { op: 'copy' as const, path: '/tasks/-', from: '/tasks/0' },
      { op: 'test' as const, path: '/tasks/0/goal', value: 'whatever' },
    ]) {
      const out = refused(convertWorkflowPatchToStagedOps([op], makeWorkflow()));
      expect(out.reason).toContain(op.op);
    }
  });

  it('refuses a patch whose op does not apply, naming the op', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/99/goal', value: 'whatever' }],
        makeWorkflow(),
      ),
    );
    expect(out.code).toBe('WORKFLOW_PATCH_INVALID');
    expect(out.reason).toContain('/tasks/99/goal');
  });

  it('refuses a result the workflow schema refuses, as a whole', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'replace', path: '/tasks/0/goal', value: 'Fixed goal.' },
          { op: 'add', path: '/tasks/-', value: { taskId: 'foo' } },
        ],
        makeWorkflow(),
      ),
    );
    expect(out.code).toBe('WORKFLOW_PATCH_INVALID');
    expect(out.reason).toContain('refused as a whole');
  });

  it('refuses a change to the workflow slug', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/slug', value: 'renamed-workflow' }],
        makeWorkflow(),
      ),
    );
    expect(out.reason).toContain('slug or id');
  });

  it('refuses a field no proposal op holds, without pointing at workflow.manage.put', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/mode', value: 'project' }],
        makeWorkflow(),
      ),
    );
    expect(out.code).toBe('WORKFLOW_PATCH_UNSUPPORTED');
    expect(out.reason).toContain('/mode');
    expect(out.reason).not.toContain('workflow.manage.put');
  });

  it('resolves later indexed ops against the document earlier ops left', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'remove', path: '/tasks/1' },
          { op: 'replace', path: '/tasks/0/goal', value: 'Updated hydrate goal.' },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      { op: 'update_task_goal', taskId: 'hydrate', newGoal: 'Updated hydrate goal.' },
      { op: 'remove_task', taskId: 'submit-order' },
    ]);
  });

  it('stages an appended task with the edits later ops made to it', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'add',
            path: '/tasks/-',
            value: {
              taskId: 'analyze',
              name: 'Analyze',
              goal: 'Analyze.',
              type: 'agent',
              dependsOn: ['hydrate'],
            },
          },
          { op: 'replace', path: '/tasks/2/goal', value: 'Refined analyze goal.' },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      {
        op: 'add_task',
        task: {
          taskId: 'analyze',
          name: 'Analyze',
          goal: 'Refined analyze goal.',
          type: 'agent',
          dependsOn: ['hydrate'],
        },
      },
    ]);
  });

  it('refuses a system_feedback binding the patch writes, naming the task and the binding', () => {
    const rename = { op: 'replace' as const, path: '/tasks/1/name', value: 'Place the order' };
    const feedback = {
      op: 'add' as const,
      path: '/tasks/1/inputBindings',
      value: { feedback: { kind: 'system_feedback' } },
    };
    const out = refused(convertWorkflowPatchToStagedOps([rename, feedback], makeWorkflow()));
    expect(out.code).toBe('WORKFLOW_PATCH_INVALID');
    expect(out.reason).toContain('task "submit-order" input "feedback"');
    expect(out.reason).toContain('must not be authored directly');

    const ops = staged(convertWorkflowPatchToStagedOps([rename], makeWorkflow()));
    expect(ops).toEqual([
      {
        op: 'replace_task',
        taskId: 'submit-order',
        task: expect.objectContaining({ name: 'Place the order' }),
      },
    ]);
  });

  it('refuses a system_feedback binding on a task the patch adds', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'add',
            path: '/tasks/-',
            value: {
              taskId: 'extra',
              name: 'Extra',
              goal: 'Do more.',
              type: 'agent',
              dependsOn: ['hydrate'],
              inputBindings: { feedback: { kind: 'system_feedback' } },
            },
          },
        ],
        makeWorkflow(),
      ),
    );
    expect(out.reason).toContain('task "extra" input "feedback"');
  });

  it('keeps a system_feedback binding the workflow already stores', () => {
    const workflow = makeWorkflow();
    workflow.tasks[1]!.inputBindings = { feedback: { kind: 'system_feedback' } };
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/1/name', value: 'Place the order' }],
        workflow,
      ),
    );
    expect(ops).toEqual([
      {
        op: 'replace_task',
        taskId: 'submit-order',
        task: expect.objectContaining({
          name: 'Place the order',
          inputBindings: { feedback: { kind: 'system_feedback' } },
        }),
      },
    ]);
  });

  it('drops an inputContract an added task declares, since the platform derives it', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'add',
            path: '/tasks/-',
            value: {
              taskId: 'extra',
              name: 'Extra',
              goal: 'Do more.',
              type: 'agent',
              dependsOn: ['hydrate'],
              inputContract: { bindings: {} },
            },
          },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ op: 'add_task' });
    expect((ops[0] as { task: Record<string, unknown> }).task['inputContract']).toBeUndefined();
  });
});

describe('a patch takes a field as long as the workflow stores it', () => {
  /** Near the 11,821-character goal compose wrote for resolve-theses. */
  const longGoal = `Resolve the day’s theses. ${'Hold each rule as written. '.repeat(440)}`.slice(
    0,
    11_900,
  );

  it('stages a goal of nearly 12,000 characters as update_task_goal', () => {
    expect(longGoal.length).toBe(11_900);
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/0/goal', value: longGoal }],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([{ op: 'update_task_goal', taskId: 'hydrate', newGoal: longGoal }]);
  });

  it('stages a task carrying a goal of nearly 12,000 characters as replace_task', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'replace', path: '/tasks/0/goal', value: longGoal },
          { op: 'replace', path: '/tasks/0/name', value: 'Resolve the theses' },
        ],
        makeWorkflow(),
      ),
    );
    expect(ops).toEqual([
      {
        op: 'replace_task',
        taskId: 'hydrate',
        task: expect.objectContaining({ name: 'Resolve the theses', goal: longGoal }),
      },
    ]);
  });

  it('edits another field of a task whose stored goal is past 4,000 characters', () => {
    const workflow = makeWorkflow();
    workflow.tasks[0]!.goal = longGoal;
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/0/name', value: 'Resolve the theses' }],
        workflow,
      ),
    );
    expect(ops).toEqual([
      {
        op: 'replace_task',
        taskId: 'hydrate',
        task: expect.objectContaining({ goal: longGoal }),
      },
    ]);
  });

  it('ratifies the long goal it staged', () => {
    const out = convertWorkflowPatchToStagedOps(
      [{ op: 'replace', path: '/tasks/0/goal', value: longGoal }],
      makeWorkflow(),
    );
    if (!out.ok) throw new Error(out.reason);
    const ratified = applyOpsToSnapshot({
      workflow: makeWorkflow(),
      evalSuites: new Map(),
      ops: out.ops,
    });
    if (!ratified.ok) throw new Error(ratified.failureDetail);
    expect(ratified.candidateWorkflow?.tasks[0]?.goal).toBe(longGoal);
  });

  it('refuses a narrow op past its cap, naming the op and the error, and stages no replace_task', () => {
    // A copy no schema has read, so only the op's own cap stands between it and the store.
    const before = makeWorkflow();
    const after = makeWorkflow();
    after.tasks[0]!.goal = 'g'.repeat(TASK_GOAL_MAX_CHARS + 1);
    const diff = stageWorkflowDiff(before, after);
    expect(diff.unstageable).toHaveLength(1);
    expect(diff.unstageable[0]).toContain('update_task_goal op the proposal store refuses');
    expect(diff.unstageable[0]).toContain('newGoal');
    expect(diff.ops.some((op) => op.op === 'replace_task')).toBe(false);
  });

  it('refuses a goal past the stored limit, naming the field and both limits', () => {
    const tooLong = `${longGoal}${'x'.repeat(200)}`;
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/0/goal', value: tooLong }],
        makeWorkflow(),
      ),
    );
    expect(out.code).toBe('WORKFLOW_FIELD_TOO_LONG');
    expect(out.reason).toContain('/tasks/hydrate/goal');
    expect(out.reason).toContain(`${String(tooLong.length)} characters`);
    expect(out.reason).toContain('stored limit is 12000 characters');
    expect(out.reason).toContain('patch limit is the same 12000');
  });
});

function makeManifestDoc(): ManifestPatchDoc {
  return {
    goal: { type: 'subjective', rubric: ['Output is clear'] },
    campaign: {
      fields: {
        competitionSlug: {
          schema: { type: 'string', minLength: 1 },
          identity: true,
          label: 'Competition slug',
        },
        targetScore: { schema: { type: 'number' }, label: 'Target score' },
      },
    },
  };
}

describe('isManifestPatchOp', () => {
  it('classifies /goal and /campaign paths as manifest, others as workflow', () => {
    expect(isManifestPatchOp({ op: 'replace', path: '/goal', value: {} })).toBe(true);
    expect(isManifestPatchOp({ op: 'add', path: '/campaign/fields/x', value: {} })).toBe(true);
    expect(isManifestPatchOp({ op: 'replace', path: '/tasks/0/goal', value: 'x' })).toBe(false);
    expect(isManifestPatchOp({ op: 'replace', path: '/status', value: 'approved' })).toBe(false);
  });
});

describe('convertManifestPatchToStagedOps', () => {
  it('replace /goal lowers to update_goal', () => {
    const nextGoal = { type: 'subjective', rubric: ['Maximize F1'] };
    const out = convertManifestPatchToStagedOps(
      [{ op: 'replace', path: '/goal', value: nextGoal }],
      makeManifestDoc(),
    );
    expect(out.unsupported).toEqual([]);
    expect(out.ops).toEqual([{ op: 'update_goal', goal: nextGoal }]);
  });

  it('nested /goal patch re-emits the whole goal', () => {
    const out = convertManifestPatchToStagedOps(
      [{ op: 'replace', path: '/goal/rubric/0', value: 'Sharper rubric' }],
      makeManifestDoc(),
    );
    expect(out.unsupported).toEqual([]);
    expect(out.ops).toEqual([
      { op: 'update_goal', goal: { type: 'subjective', rubric: ['Sharper rubric'] } },
    ]);
  });

  it('refuses to remove the goal', () => {
    const out = convertManifestPatchToStagedOps(
      [{ op: 'remove', path: '/goal' }],
      makeManifestDoc(),
    );
    expect(out.ops).toEqual([]);
    expect(out.unsupported[0]).toMatch(/must always have a goal/);
  });

  it('add a new /campaign/fields key lowers to campaign.field.add', () => {
    const field = { schema: { type: 'number' }, label: 'Max runtime' };
    const out = convertManifestPatchToStagedOps(
      [{ op: 'add', path: '/campaign/fields/maxRuntime', value: field }],
      makeManifestDoc(),
    );
    expect(out.unsupported).toEqual([]);
    expect(out.ops).toEqual([{ op: 'campaign.field.add', fieldKey: 'maxRuntime', field }]);
  });

  it('replace an existing field lowers to campaign.field.update; remove to campaign.field.remove', () => {
    const field = { schema: { type: 'integer' }, label: 'Target score' };
    const out = convertManifestPatchToStagedOps(
      [
        { op: 'replace', path: '/campaign/fields/targetScore', value: field },
        { op: 'remove', path: '/campaign/fields/targetScore' },
      ],
      makeManifestDoc(),
    );
    expect(out.unsupported).toEqual([]);
    expect(out.ops).toEqual([
      { op: 'campaign.field.update', fieldKey: 'targetScore', field },
      { op: 'campaign.field.remove', fieldKey: 'targetScore' },
    ]);
  });

  it('nested field patch re-emits the whole field as campaign.field.update', () => {
    const out = convertManifestPatchToStagedOps(
      [{ op: 'replace', path: '/campaign/fields/targetScore/label', value: 'Goal score' }],
      makeManifestDoc(),
    );
    expect(out.unsupported).toEqual([]);
    expect(out.ops).toEqual([
      {
        op: 'campaign.field.update',
        fieldKey: 'targetScore',
        field: { schema: { type: 'number' }, label: 'Goal score' },
      },
    ]);
  });

  it('adds the FIRST field to a contract-less skill', () => {
    const field = { schema: { type: 'string' }, label: 'Competition' };
    const out = convertManifestPatchToStagedOps(
      [{ op: 'add', path: '/campaign/fields/competition', value: field }],
      { goal: { type: 'subjective', rubric: ['x'] } },
    );
    expect(out.unsupported).toEqual([]);
    expect(out.ops).toEqual([{ op: 'campaign.field.add', fieldKey: 'competition', field }]);
  });

  it('rejects an unsupported manifest path', () => {
    const out = convertManifestPatchToStagedOps(
      [{ op: 'replace', path: '/campaign/somethingElse', value: 1 }],
      makeManifestDoc(),
    );
    expect(out.ops).toEqual([]);
    expect(out.unsupported[0]).toMatch(/not supported for goal\/campaign/);
  });
});

/**
 * A composed skill as the assembler stores it, shaped like the daily cycle: an
 * operation task that declares its output only through a projection, and
 * consumers carrying the inputContract the assembler derived.
 */
function composedCycle(): Workflow {
  const calendarSchema = { type: 'object', properties: { kind: { type: 'string' } } };
  const tradingDayContract = {
    bindings: {
      tradingDay: {
        kind: 'task_output',
        bindAs: 'tradingDay',
        taskId: 'resolve',
        outputKey: 'tradingDay',
        schema: { type: 'string' },
      },
    },
  };
  return {
    ...makeWorkflow(),
    slug: 'daily-trading-cycle',
    tasks: [
      {
        taskId: 'resolve',
        name: 'Resolve the day',
        goal: 'Resolve the trading day.',
        type: 'agent',
        inputBindings: { day: { kind: 'run_input', path: 'day' } },
        inputContract: {
          bindings: { day: { kind: 'run_input', bindAs: 'day', path: 'day', schema: {} } },
        },
      },
      {
        taskId: 'ingest-calendar',
        name: 'Ingest the calendar',
        goal: 'Read the day’s calendar.',
        type: 'operation',
        operation: 'api.http.call',
        dependsOn: ['resolve'],
        optional: true,
        retryability: 'safe',
        maxAttempts: 1,
        inputBindings: {
          tradingDay: { kind: 'task_output', taskId: 'resolve', path: 'tradingDay' },
        },
        inputContract: tradingDayContract,
        inputTemplate: {
          apiId: 'calendar-source',
          endpointId: 'day',
          params: { date: { $bind: 'tradingDay' } },
          response: { format: 'json' },
        },
        outputProjection: { calendar: { path: 'data', onMissing: 'error' } },
        outputContract: {
          schema: {
            type: 'object',
            required: ['calendar'],
            additionalProperties: false,
            properties: { calendar: calendarSchema },
          },
        },
      },
      {
        taskId: 'run-desk',
        name: 'Run the Strategy Desk',
        goal: 'Start the Strategy Desk and wait for its set.',
        type: 'operation',
        operation: 'workflow.run.start',
        dependsOn: ['resolve'],
        optional: true,
        inputBindings: {
          tradingDay: { kind: 'task_output', taskId: 'resolve', path: 'tradingDay' },
        },
        inputContract: tradingDayContract,
        inputTemplate: {
          slug: 'strategy-desk',
          inputs: { tradingDay: { $bind: 'tradingDay' } },
          wait: 'until_complete',
        },
        outputProjection: { deskRunId: { path: 'runId', onMissing: 'null' } },
      },
      {
        taskId: 'decide',
        name: 'Decide',
        goal: 'Decide the day’s trades.',
        type: 'agent',
        dependsOn: ['ingest-calendar', 'run-desk'],
        inputBindings: {
          calendar: { kind: 'task_output', taskId: 'ingest-calendar', path: 'calendar' },
        },
        inputContract: {
          bindings: {
            calendar: {
              kind: 'task_output',
              bindAs: 'calendar',
              taskId: 'ingest-calendar',
              outputKey: 'calendar',
              schema: calendarSchema,
            },
          },
        },
      },
    ],
  } as Workflow;
}

function onlyReplacedTask(out: Outcome, taskId: string) {
  const ops = staged(out);
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({ op: 'replace_task', taskId });
  return (ops[0] as Extract<StagedChangeOp, { op: 'replace_task' }>).task;
}

describe('a composed skill is rewired by one patch, validated by its outcome', () => {
  const bindDecideToResolve = {
    op: 'add' as const,
    path: '/tasks/3/inputBindings/day',
    value: { kind: 'task_output', taskId: 'resolve', path: 'tradingDay' },
  };

  it('refuses a binding to a producer that declares no ports, naming the producer and the port', () => {
    const out = refused(convertWorkflowPatchToStagedOps([bindDecideToResolve], composedCycle()));
    expect(out.code).toBe('WORKFLOW_CONTRACT_UNDERIVABLE');
    expect(out.reason).toContain('producer task "resolve"');
    expect(out.reason).toContain('port "tradingDay"');
    expect(out.reason).toContain('/tasks/resolve/produces');
    expect(out.reason).not.toMatch(/recompose the skill/i);
  });

  it('applies the same binding once the patch also adds the port', () => {
    const ops = staged(
      convertWorkflowPatchToStagedOps(
        [
          bindDecideToResolve,
          {
            op: 'add',
            path: '/tasks/0/produces',
            value: [
              { key: 'tradingDay', shape: { type: 'string', format: 'date' }, semantics: 'data' },
            ],
          },
        ],
        composedCycle(),
      ),
    );
    // Every consumer of the port follows its shape, and nothing else is staged.
    expect(ops.map((op) => op.op === 'replace_task' && op.taskId)).toEqual([
      'resolve',
      'ingest-calendar',
      'run-desk',
      'decide',
    ]);
    const task = (ops[3] as Extract<StagedChangeOp, { op: 'replace_task' }>).task;
    expect(task.inputContract?.bindings['day']).toEqual({
      kind: 'task_output',
      bindAs: 'day',
      taskId: 'resolve',
      outputKey: 'tradingDay',
      schema: { type: 'string', format: 'date' },
    });
    expect(task.inputContract?.bindings['calendar']).toBeDefined();
  });

  it('re-points run-desk to another skill as one task, leaving the other tasks alone', () => {
    const task = onlyReplacedTask(
      convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/2/inputTemplate/slug', value: 'desk-strategy' }],
        composedCycle(),
      ),
      'run-desk',
    );
    expect(task.inputTemplate).toMatchObject({ slug: 'desk-strategy' });
    expect(task.inputContract).toEqual(composedCycle().tasks[2]!.inputContract);
  });

  it('turns an operation task into a task that reads two documents, applying the fields as a whole', () => {
    const task = onlyReplacedTask(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'replace', path: '/tasks/1/type', value: 'agent' },
          { op: 'remove', path: '/tasks/1/operation' },
          { op: 'remove', path: '/tasks/1/inputTemplate' },
          { op: 'remove', path: '/tasks/1/outputProjection' },
          { op: 'replace', path: '/tasks/1/goal', value: 'Read the calendar and the macro notes.' },
          {
            op: 'add',
            path: '/tasks/1/context',
            value: {
              strategy: 'static',
              staticRefs: ['/research/calendar.json', '/research/macro-releases.json'],
            },
          },
        ],
        composedCycle(),
      ),
      'ingest-calendar',
    );
    expect(task.type).toBe('agent');
    expect(task.operation).toBeUndefined();
    expect(task.inputTemplate).toBeUndefined();
    expect(task.outputProjection).toBeUndefined();
    expect(task.context?.staticRefs).toEqual([
      '/research/calendar.json',
      '/research/macro-releases.json',
    ]);
  });

  it('accepts a patch whose ops are each invalid alone when the result is valid', () => {
    // Setting the type while operation fields remain is invalid alone, and so
    // is removing them while the type is still operation. The result is valid.
    const task = onlyReplacedTask(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'replace', path: '/tasks/2/type', value: 'agent' },
          { op: 'remove', path: '/tasks/2/outputProjection' },
          { op: 'remove', path: '/tasks/2/inputTemplate' },
          { op: 'remove', path: '/tasks/2/operation' },
        ],
        composedCycle(),
      ),
      'run-desk',
    );
    expect(task.type).toBe('agent');
  });

  it('refuses a patch whose result fails graph validation, as a whole and with the reason', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [
          { op: 'replace', path: '/tasks/2/inputTemplate/slug', value: 'desk-strategy' },
          { op: 'replace', path: '/tasks/3/dependsOn', value: ['run-desk'] },
        ],
        composedCycle(),
      ),
    );
    expect(out.code).toBe('GRAPH_INVALID');
    expect(out.reason).toContain('refused as a whole');
    expect(out.reason).toContain('ingest-calendar');
    expect(out.diagnostics?.length).toBeGreaterThan(0);
  });

  it('re-checks a carried-forward contract against the patched graph', () => {
    const out = refused(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'add',
            path: '/tasks/1/produces',
            value: [{ key: 'events', shape: { type: 'array' }, semantics: 'data' }],
          },
        ],
        composedCycle(),
      ),
    );
    expect(out.code).toBe('WORKFLOW_CONTRACT_UNDERIVABLE');
    expect(out.reason).toContain('producer task "ingest-calendar" declares no port "calendar"');
  });

  it('derives the contract of a changed binding from the producer’s declared output field', () => {
    const task = onlyReplacedTask(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'add',
            path: '/tasks/3/inputBindings/calendarAgain',
            value: { kind: 'task_output', taskId: 'ingest-calendar', path: 'calendar' },
          },
        ],
        composedCycle(),
      ),
      'decide',
    );
    expect(task.inputContract?.bindings['calendarAgain']).toMatchObject({
      outputKey: 'calendar',
      schema: { type: 'object', properties: { kind: { type: 'string' } } },
    });
  });

  it('derives a replaced run_input binding, not the old one', () => {
    const task = onlyReplacedTask(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'replace',
            path: '/tasks/0/inputBindings/day',
            value: { kind: 'run_input', path: 'date' },
          },
        ],
        composedCycle(),
      ),
      'resolve',
    );
    expect(task.inputContract).toEqual({
      bindings: { day: { kind: 'run_input', bindAs: 'day', path: 'date', schema: {} } },
    });
  });

  it('drops the contract when the patch removes every binding', () => {
    const task = onlyReplacedTask(
      convertWorkflowPatchToStagedOps(
        [{ op: 'remove', path: '/tasks/0/inputBindings/day' }],
        composedCycle(),
      ),
      'resolve',
    );
    expect(task.inputBindings).toEqual({});
    expect(task.inputContract).toBeUndefined();
  });

  it('ratifies the staged ops of each live rewire into the workflow the patch validated', () => {
    const rewires = [
      [{ op: 'replace' as const, path: '/tasks/2/inputTemplate/slug', value: 'desk-strategy' }],
      [
        { op: 'replace' as const, path: '/tasks/1/type', value: 'agent' },
        { op: 'remove' as const, path: '/tasks/1/operation' },
        { op: 'remove' as const, path: '/tasks/1/inputTemplate' },
        { op: 'remove' as const, path: '/tasks/1/outputProjection' },
        {
          op: 'add' as const,
          path: '/tasks/1/context',
          value: { strategy: 'static', staticRefs: ['/research/a.json', '/research/b.json'] },
        },
      ],
    ];
    for (const operations of rewires) {
      const out = convertWorkflowPatchToStagedOps(operations, composedCycle());
      if (!out.ok) throw new Error(out.reason);
      const ratified = applyOpsToSnapshot({
        workflow: composedCycle(),
        evalSuites: new Map(),
        ops: out.ops,
      });
      if (!ratified.ok) throw new Error(ratified.failureDetail);
      expect(ratified.candidateWorkflow?.tasks).toEqual(out.materializedTasks);
    }
  });

  describe('a run input the entry task declares and a later task reads', () => {
    const branchEntry = {
      kind: 'run_input' as const,
      bindAs: 'branch',
      path: 'branch',
      schema: { type: 'string' },
    };

    function declaringCycle(): Workflow {
      const base = composedCycle();
      const [resolve, ingest, runDesk, decide] = base.tasks;
      return {
        ...base,
        runInputs: [
          { id: 'day', required: true },
          { id: 'branch', required: true },
        ],
        tasks: [
          {
            ...resolve!,
            inputContract: {
              bindings: { ...resolve!.inputContract!.bindings, branch: branchEntry },
            },
          },
          ingest!,
          runDesk!,
          {
            ...decide!,
            inputBindings: {
              ...decide!.inputBindings,
              branch: { kind: 'run_input', path: 'branch' },
            },
            inputContract: {
              bindings: { ...decide!.inputContract!.bindings, branch: branchEntry },
            },
          },
        ],
      };
    }

    function unreachable(out: Outcome): string[] {
      if (out.ok) return [];
      return (out.diagnostics ?? [])
        .filter((d) => d.code === 'run_input_unreachable')
        .map((d) => d.detail);
    }

    it('stages a patch to the entry task with the declaration kept', () => {
      const out = convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/0/name', value: 'Resolve' }],
        declaringCycle(),
      );
      expect(unreachable(out)).toEqual([]);
      const task = onlyReplacedTask(out, 'resolve');
      expect(task.inputContract?.bindings['branch']).toEqual(branchEntry);
      expect(task.inputContract?.bindings['day']).toBeDefined();
    });

    it('stages a patch to a later task, leaving the entry task alone', () => {
      const out = convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/3/goal', value: 'Decide the day’s trades on the branch.' }],
        declaringCycle(),
      );
      expect(unreachable(out)).toEqual([]);
      expect(staged(out)).toEqual([
        expect.objectContaining({ op: 'update_task_goal', taskId: 'decide' }),
      ]);
    });

    it('stages a patch to publish-local-changes, whose entry task declares bindingId and branch', () => {
      const entry = getSkillCatalogEntry('publish-local-changes');
      if (!entry) throw new Error('publish-local-changes is not in the catalog');
      const workflow = {
        ...makeWorkflow(),
        ...entry.bundle.workflow,
        id: makeWorkflow().id,
      } as Workflow;
      const out = convertWorkflowPatchToStagedOps(
        [{ op: 'replace', path: '/tasks/0/name', value: 'Choose the commit message source' }],
        workflow,
      );
      expect(unreachable(out)).toEqual([]);
      expect(out.ok).toBe(true);
    });

    it('stages the declaration the fixHint prescribes when the patch adds it', () => {
      const withoutDeclaration = declaringCycle();
      const entry = withoutDeclaration.tasks[0]!;
      withoutDeclaration.tasks[0] = {
        ...entry,
        inputContract: { bindings: composedCycle().tasks[0]!.inputContract!.bindings },
      };
      const before = refused(
        convertWorkflowPatchToStagedOps(
          [{ op: 'replace', path: '/tasks/0/name', value: 'Resolve' }],
          withoutDeclaration,
        ),
      );
      expect(unreachable(before)).toHaveLength(1);

      const task = onlyReplacedTask(
        convertWorkflowPatchToStagedOps(
          [{ op: 'add', path: '/tasks/0/inputContract/bindings/branch', value: branchEntry }],
          withoutDeclaration,
        ),
        'resolve',
      );
      expect(task.inputContract?.bindings['branch']).toEqual(branchEntry);
    });
  });

  it('stages several edits of one task as that task once', () => {
    const task = onlyReplacedTask(
      convertWorkflowPatchToStagedOps(
        [
          {
            op: 'replace',
            path: '/tasks/0/inputBindings/day',
            value: { kind: 'run_input', path: 'date' },
          },
          { op: 'replace', path: '/tasks/0/name', value: 'Resolve' },
        ],
        composedCycle(),
      ),
      'resolve',
    );
    expect(task.name).toBe('Resolve');
    expect(task.inputContract?.bindings['day']).toMatchObject({ path: 'date' });
  });
});
