import { describe, expect, it } from 'vitest';
import { STRATEGY_DESK_TASKS } from '../skillCatalog/strategyDesk.js';
import { DESK_STRATEGIST_TASK } from '../skillCatalog/strategyDeskProse.js';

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
});
