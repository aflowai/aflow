import { describe, it, expect } from 'vitest';
import type {
  SkillCampaignContract,
  SkillGoal,
  SkillManifest,
  StagedChangeOp,
  Workflow,
  WorkflowTask,
} from '@aflow/schemas';
import { applyOpsToSnapshot } from './applyOpsToSnapshot.js';
import { materializeAndValidateSkillConfig } from '../skillValidity/skillValidity.js';

/**
 * A skill whose goal moves to subjective while its tasks read campaign_input.
 * Staging refuses that move, and the repair (a literal in place of the
 * binding, the contract dropped) stages and ratifies.
 */

const CONTRACT: SkillCampaignContract = {
  fields: { symbol: { schema: { type: 'string' }, identity: true, label: 'Symbol' } },
};
const OBJECTIVE: SkillGoal = {
  type: 'objective',
  criteria: [{ id: 'cycle', description: 'The trading cycle completes.' }],
};
const SUBJECTIVE: SkillGoal = { type: 'subjective', rubric: ['The plan reads as sound.'] };

function sizeTask(binding: NonNullable<WorkflowTask['inputBindings']>[string]): WorkflowTask {
  return {
    taskId: 'size-position',
    name: 'Size position',
    goal: 'Size the position.',
    type: 'agent',
    inputBindings: { symbol: binding },
  };
}

function workflow(task: WorkflowTask): Workflow {
  return {
    id: '00000000-0000-0000-0000-0000000000bb',
    slug: 'daily-trading-cycle',
    name: 'Daily trading cycle',
    description: '',
    mode: 'process',
    revision: 4,
    status: 'approved',
    tasks: [task],
    outcomes: [{ id: 'done', name: 'Done', evaluator: { type: 'manual', instruction: 'ok' } }],
    iteration: { maxConsecutiveRuns: 5 } as never,
    stateVariables: [],
    runInputs: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as Workflow;
}

function manifest(goal: SkillGoal, campaign?: SkillCampaignContract): SkillManifest {
  return {
    schemaVersion: 2,
    skillId: 'daily-trading-cycle',
    name: 'Daily trading cycle',
    goal,
    ...(campaign ? { campaign } : {}),
    origin: 'operator',
    workflowSlug: 'daily-trading-cycle',
    requiredCapabilities: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as SkillManifest;
}

const CAMPAIGN_SYMBOL = { kind: 'campaign_input', path: 'symbol' } as const;

describe('staging refuses a subjective goal on a campaign-bound skill', () => {
  it('refuses update_goal to subjective while a contract and a campaign_input binding stand', () => {
    const result = applyOpsToSnapshot({
      workflow: workflow(sizeTask(CAMPAIGN_SYMBOL)),
      evalSuites: new Map(),
      manifest: manifest(OBJECTIVE, CONTRACT),
      ops: [{ op: 'update_goal', goal: SUBJECTIVE } as StagedChangeOp],
      targetSlug: 'daily-trading-cycle',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const codes = (result.diagnostics ?? []).map((d) => d.code);
    expect(codes).toContain('campaign_contract_subjective_goal');
    expect(codes).toContain('campaign_input_subjective_goal');
    expect(result.failureDetail).toContain('subjective goal');
  });

  it('refuses it on the binding alone, with no contract', () => {
    const { validity } = materializeAndValidateSkillConfig({
      tasks: [sizeTask(CAMPAIGN_SYMBOL)],
      campaign: { goal: SUBJECTIVE },
    });
    expect(validity.diagnostics.map((d) => d.code)).toEqual(['campaign_input_subjective_goal']);
  });

  it('stages update_goal to subjective on a skill with no contract and no campaign_input', () => {
    const result = applyOpsToSnapshot({
      workflow: workflow(sizeTask({ kind: 'literal', value: 'SPY' })),
      evalSuites: new Map(),
      manifest: manifest(OBJECTIVE),
      ops: [{ op: 'update_goal', goal: SUBJECTIVE } as StagedChangeOp],
      targetSlug: 'daily-trading-cycle',
    });
    expect(result.ok).toBe(true);
  });
});

describe('the repair of a skill left with a contract on a subjective goal ratifies', () => {
  it('a literal in place of the binding and the contract removed ratify together', () => {
    const result = applyOpsToSnapshot({
      workflow: workflow(sizeTask(CAMPAIGN_SYMBOL)),
      evalSuites: new Map(),
      manifest: manifest(SUBJECTIVE, CONTRACT),
      ops: [
        {
          op: 'replace_task',
          taskId: 'size-position',
          task: sizeTask({ kind: 'literal', value: 'SPY' }),
        } as StagedChangeOp,
        { op: 'campaign.field.remove', fieldKey: 'symbol' } as StagedChangeOp,
      ],
      targetSlug: 'daily-trading-cycle',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.candidateManifest?.campaign).toBeUndefined();
    expect(result.candidateWorkflow?.tasks[0]?.inputBindings?.['symbol']).toEqual({
      kind: 'literal',
      value: 'SPY',
    });
  });

  it('update_workflow_contract writes runInputs, so a binding can move to run_input', () => {
    const result = applyOpsToSnapshot({
      workflow: workflow(sizeTask(CAMPAIGN_SYMBOL)),
      evalSuites: new Map(),
      manifest: manifest(SUBJECTIVE, CONTRACT),
      ops: [
        {
          op: 'update_workflow_contract',
          runInputs: [{ id: 'symbol', required: true }],
        } as StagedChangeOp,
        {
          op: 'replace_task',
          taskId: 'size-position',
          task: sizeTask({ kind: 'run_input', path: 'symbol' }),
        } as StagedChangeOp,
        { op: 'campaign.field.remove', fieldKey: 'symbol' } as StagedChangeOp,
      ],
      targetSlug: 'daily-trading-cycle',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.candidateWorkflow?.runInputs).toEqual([{ id: 'symbol', required: true }]);
  });
});
