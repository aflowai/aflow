/**
 * A start that writes the plan node among `inputs` serves that node, on the
 * skills whose usage names it: the commission and its publication.
 */
import { describe, expect, it } from 'vitest';
import {
  materializeSkillTasks,
  selectFirstTaskForParentInputs,
  validateParentTaskInputs,
} from '@aflow/cybernetic-runtime';
import { getSkillCatalogEntry } from '@aflow/platform-artifacts';
import type { WorkflowTask } from '@aflow/schemas';
import { liftPlanNodeIdFromInputs } from '../workflowCrud/run/planNodeInputs.js';

const NODE_ID = '7b0c4b52-58a4-4c39-9a51-0d3f3c0b8a11';
const OTHER_NODE_ID = '8c1d5c63-69b5-4d4a-8b62-1e4f4d1c9b22';

const SKILLS = [
  {
    catalogId: 'commission-change',
    inputs: { bindingId: 'binding-1', task: 'Make the empty cart say why it is empty.' },
  },
  {
    catalogId: 'publish-local-changes',
    inputs: { bindingId: 'binding-1', branch: 'fix/empty-cart', patchRef: 'gs://p/t/patch/r' },
  },
] as const;

function skill(catalogId: string) {
  const workflow = getSkillCatalogEntry(catalogId)?.bundle.workflow;
  if (workflow === undefined) throw new Error(`no catalog skill ${catalogId}`);
  const tasks = materializeSkillTasks(workflow.tasks);
  const entry = selectFirstTaskForParentInputs({ slug: workflow.slug, tasks });
  if (!entry.ok) throw new Error(entry.message);
  return { slug: workflow.slug, tasks, entry: entry.task, runInputs: workflow.runInputs };
}

describe.each(SKILLS)(
  'workflow.run.start of $catalogId for a plan node',
  ({ catalogId, inputs }) => {
    const { slug, tasks, entry, runInputs } = skill(catalogId);

    it('declares no planNodeId input, so the node among inputs alone is refused', () => {
      const refused = validateParentTaskInputs(
        entry,
        { ...inputs, planNodeId: NODE_ID },
        runInputs,
      );
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.issues).toEqual([
          expect.objectContaining({ bindAs: 'planNodeId', code: 'UNKNOWN_BINDAS' }),
        ]);
      }
    });

    it('serves the node named among inputs, and validates the inputs left', () => {
      const served = liftPlanNodeIdFromInputs(
        { slug, inputs: { ...inputs, planNodeId: NODE_ID } },
        tasks,
      );
      expect(served).toEqual({ ok: true, planNodeId: NODE_ID, inputs });
      if (!served.ok) return;
      expect(validateParentTaskInputs(entry, served.inputs ?? {}, runInputs)).toMatchObject({
        ok: true,
      });
    });

    it('serves the node named beside inputs as it did', () => {
      expect(liftPlanNodeIdFromInputs({ slug, planNodeId: NODE_ID, inputs }, tasks)).toEqual({
        ok: true,
        planNodeId: NODE_ID,
        inputs,
      });
    });

    it('changes nothing for a start that names no node', () => {
      const served = liftPlanNodeIdFromInputs({ slug, inputs }, tasks);
      expect(served).toEqual({ ok: true, inputs });
      expect(served.ok && served.inputs).toBe(inputs);
      expect(liftPlanNodeIdFromInputs({ slug }, tasks)).toEqual({ ok: true });
    });

    it('takes one node named in both places', () => {
      expect(
        liftPlanNodeIdFromInputs(
          { slug, planNodeId: NODE_ID, inputs: { ...inputs, planNodeId: NODE_ID } },
          tasks,
        ),
      ).toEqual({ ok: true, planNodeId: NODE_ID, inputs });
    });

    it('refuses two different nodes', () => {
      expect(
        liftPlanNodeIdFromInputs(
          { slug, planNodeId: NODE_ID, inputs: { ...inputs, planNodeId: OTHER_NODE_ID } },
          tasks,
        ),
      ).toMatchObject({ ok: false, code: 'PLAN_NODE_ID_CONFLICT' });
    });

    it('refuses a value that is not a node id', () => {
      expect(
        liftPlanNodeIdFromInputs({ slug, inputs: { ...inputs, planNodeId: 'node 3' } }, tasks),
      ).toMatchObject({ ok: false, code: 'PLAN_NODE_ID_INVALID' });
    });
  },
);

describe('a skill that declares its own planNodeId input', () => {
  it('keeps the value among its inputs', () => {
    const tasks = [
      {
        taskId: 'entry',
        name: 'Entry',
        goal: 'g',
        inputBindings: { planNodeId: { kind: 'run_input', path: 'planNodeId' } },
      },
    ] as unknown as WorkflowTask[];
    const inputs = { planNodeId: NODE_ID };
    expect(liftPlanNodeIdFromInputs({ slug: 'own', inputs }, tasks)).toEqual({ ok: true, inputs });
  });
});
