import { expect, it } from 'vitest';
import { outputContractViolations, runSkillTasks } from '@aflow/cybernetic-runtime';
import type { WorkflowTask } from '@aflow/schemas';
import { DESK_RESULT_SCHEMA } from '../skillCatalog/strategyDeskRules.js';
import { STRATEGY_DESK } from '../skillCatalog/strategyDesk.js';
import { DAILY_TRADING_CYCLE } from '../skillCatalog/dailyTradingCycle.js';
import { deskTallyDerivation } from '../skillCatalog/dailyTradingCycleApproved.js';

it('carries a revised desk proposal into the cycle execution input', () => {
  const events: string[] = [];
  const candidate = {
    candidateId: 'spy-breakout',
    instrument: 'SPY',
    direction: 'short',
    hypothesisId: 'breakout',
    hypothesis: 'A failed breakout reverses.',
    entryLevel: 100,
    invalidationLevel: 102,
    confirmationLevel: 95,
    entryPlan: 'Enter below 100.',
    sizePct: 5,
    horizonTradingDays: 2,
    evidence: [{ claim: 'Price failed at resistance.', source: 'daily bars' }],
  };
  const findings = [
    {
      candidateId: candidate.candidateId,
      lens: 'risk',
      severity: 'major',
      finding: 'The first invalidation is too wide.',
      resolution: 'Revised the invalidation to 102.',
    },
    {
      candidateId: candidate.candidateId,
      lens: 'macro',
      severity: 'minor',
      finding: 'A report is due next week.',
      resolution: 'Skipped: the horizon ends first.',
    },
  ];
  const campaign = { regimeName: 'momentum-1', universe: ['SPY'] };
  const desk = runSkillTasks(
    STRATEGY_DESK.bundle.workflow.tasks,
    { bindingId: 'desk', tradingDay: '2026-07-14', campaign },
    (taskId, input) => {
      if (taskId === 'read-strategy') return { data: 'Trade failed breakouts.' };
      if (taskId === 'desk-run') {
        expect(input['strategy']).toBe('Trade failed breakouts.');
        expect(input['campaign']).toEqual(campaign);
        events.push('propose', 'blocking finding', 'revise', 'approve', 'advisory skip');
        const result = { candidates: [candidate], findings, memo: 'The desk reviewed the setup.' };
        expect(outputContractViolations(DESK_RESULT_SCHEMA, result)).toEqual([]);
        return result;
      }
      if (taskId === 'write-set') return { path: input['path'] };
      return 'fail';
    },
    STRATEGY_DESK.bundle.workflow.stateVariables,
    { runId: 'desk-1' },
  );
  expect(desk.ran).toEqual(['read-strategy', 'desk-run', 'write-set']);
  const set = (desk.inputs.get('write-set')!['content'] as { inlineJson: unknown }).inlineJson;
  expect(set).toMatchObject({
    tradingDay: '2026-07-14',
    reviewRunId: 'desk-1',
    candidates: [candidate],
    findings,
  });
  const derived = deskTallyDerivation({ set });
  expect(derived.ok).toBe(true);
  if (!derived.ok) throw new Error(derived.message);
  const tasks = DAILY_TRADING_CYCLE.bundle.workflow.tasks;
  const decide = tasks.find((task) => task.taskId === 'decide')!;
  const execute = tasks.find((task) => task.taskId === 'execute-orders')!;
  const ids = new Set([
    'resolve-theses',
    'tally-set',
    'ingest-clock',
    'ingest-account',
    'ingest-account-config',
  ]);
  for (const task of [decide, execute]) {
    for (const binding of Object.values(task.inputBindings ?? {})) {
      if (binding.kind === 'task_output' && binding.taskId !== 'decide') ids.add(binding.taskId);
    }
  }
  const sources: WorkflowTask[] = [...ids].map(
    (taskId) =>
      ({
        taskId,
        name: taskId,
        goal: taskId,
        type: 'agent',
        dependsOn: [],
        context: { strategy: 'scoped' },
      }) as WorkflowTask,
  );
  const cycleTasks = [
    ...sources,
    { ...decide, dependsOn: sources.map((task) => task.taskId), when: undefined },
    { ...execute, dependsOn: ['decide'], when: undefined },
  ] as WorkflowTask[];
  const cycle = runSkillTasks(cycleTasks, {}, (taskId, input) => {
    switch (taskId) {
      case 'resolve-theses':
        return {
          tradingDay: '2026-07-14',
          slot: 'pre_market',
          slotIndex: null,
          resolutions: [],
          repairCloses: [],
          orphanFlattens: [],
        };
      case 'tally-set':
        return derived.value;
      case 'ingest-clock':
        return { isOpen: false };
      case 'ingest-account':
        return { equity: 100000, buyingPower: 100000 };
      case 'ingest-account-config':
        return { fractionalTrading: true };
      case 'decide': {
        const approved = (input['approvedCandidates'] as (typeof candidate)[])[0]!;
        return {
          theses: [
            {
              thesisId: 'spy-1',
              approvedId: approved.candidateId,
              instrument: approved.instrument,
              direction: approved.direction,
              sizePct: approved.sizePct,
            },
          ],
        };
      }
      case 'execute-orders':
        return {
          orderResults: [
            {
              approvedId: (input['theses'] as Array<{ approvedId: string }>)[0]!.approvedId,
              disposition: 'deferred',
            },
          ],
        };
      default:
        return {};
    }
  });
  expect(events).toEqual(['propose', 'blocking finding', 'revise', 'approve', 'advisory skip']);
  expect(cycle.inputs.get('execute-orders')).toMatchObject({
    marketIsOpen: false,
    fractionalTrading: true,
    theses: [{ approvedId: 'spy-breakout', direction: 'short', sizePct: 5 }],
  });
  expect(execute.goal).toContain('Rule 0 — the clock gates every submission');
  expect(execute.goal).toContain('fractionalTrading');
  expect(cycle.outputs.get('execute-orders')).toMatchObject({
    orderResults: [{ approvedId: 'spy-breakout', disposition: 'deferred' }],
  });
});

it('does not write a set when the desk session fails', () => {
  const run = runSkillTasks(
    STRATEGY_DESK.bundle.workflow.tasks,
    { bindingId: 'desk', tradingDay: '2026-07-14' },
    (taskId) => (taskId === 'read-strategy' ? { data: 'Trade failed breakouts.' } : 'fail'),
  );
  expect(run.statuses.get('desk-run')).toBe('failed');
  expect(run.ran).not.toContain('write-set');
});
