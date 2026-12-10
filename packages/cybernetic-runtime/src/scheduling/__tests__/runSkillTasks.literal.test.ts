import { describe, expect, it } from 'vitest';
import type { WorkflowTask } from '@aflow/schemas';
import { runSkillTasks } from '../runSkillTasks.js';

describe('runSkillTasks — literal binding', () => {
  it('hands a literal binding its fixed value, null included', () => {
    const tasks = [
      {
        taskId: 'size',
        name: 'size',
        goal: 'size the order',
        operation: 'api.broker.size',
        inputBindings: {
          symbol: { kind: 'literal', value: 'SPY' },
          limits: { kind: 'literal', value: { maxShares: 10 } },
          note: { kind: 'literal', value: null },
        },
      },
    ] as unknown as WorkflowTask[];

    const run = runSkillTasks(tasks, {}, () => ({ ok: true }));

    expect(run.ran).toEqual(['size']);
    expect(run.inputs.get('size')).toEqual({
      symbol: 'SPY',
      limits: { maxShares: 10 },
      note: null,
    });
  });
});
