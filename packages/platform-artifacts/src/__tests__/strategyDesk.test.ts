import { describe, expect, it } from 'vitest';
import { STRATEGY_DESK_TASKS } from '../skillCatalog/strategyDesk.js';
import { DESK_STRATEGIST_TASK } from '../skillCatalog/strategyDeskProse.js';
import { DESK_APPROVAL_VALIDATOR_REF } from '../skillCatalog/strategyDeskRules.js';
import { SEED_STRATEGY_DOC } from '../skillCatalog/tradingStrategyDoc.js';
import { lookupValidator } from '@aflow/schemas';
import '@aflow/cybernetic-runtime';

describe('Strategy Desk', () => {
  it('reads the strategy before one desk session and writes its set', () => {
    expect(STRATEGY_DESK_TASKS.map((task) => task.taskId)).toEqual([
      'read-strategy',
      'desk-run',
      'write-set',
    ]);
    expect(STRATEGY_DESK_TASKS[1].dependsOn).toEqual(['read-strategy']);
    expect(STRATEGY_DESK_TASKS[2].dependsOn).toEqual(['desk-run']);
    expect(STRATEGY_DESK_TASKS[1].context?.capabilities.operations).toContain(
      'workflow.campaign.list',
    );
    expect(STRATEGY_DESK_TASKS[1].inputBindings.campaign).toEqual({
      kind: 'run_input',
      path: 'campaign',
    });
    expect(DESK_STRATEGIST_TASK).toContain('campaign with workflow.campaign.list');
    expect(DESK_STRATEGIST_TASK).not.toMatch(/maxPositionSizePct|maxGrossExposurePct|regimeCaps/);
  });
  it('treats blocking and advisory findings separately', () => {
    expect(DESK_STRATEGIST_TASK).toContain('A finding above minor blocks approval');
    expect(DESK_STRATEGIST_TASK).toContain('Minor and nit findings are advisory');
    expect(DESK_STRATEGIST_TASK).toContain('The run budget is the only limit');
  });
  it('gates the desk-run output on its blocking findings through a registered validator', () => {
    expect(STRATEGY_DESK_TASKS[1].outputContract.validatorRefs).toEqual([
      DESK_APPROVAL_VALIDATOR_REF,
    ]);
    expect(lookupValidator(DESK_APPROVAL_VALIDATOR_REF)?.kind).toBe('pure');
  });
  it('seeds a strategy whose tradeable set is the campaign universe, as the desk reads it', () => {
    expect(SEED_STRATEGY_DOC).toContain(
      "The campaign's universe is the tradeable set for this campaign",
    );
    expect(SEED_STRATEGY_DOC).not.toMatch(/Any US-listed|No list fixes the instruments/);
    expect(DESK_STRATEGIST_TASK).toContain('universe');
  });
});
