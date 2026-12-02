import { describe, expect, it } from 'vitest';
import { outputContractViolations, runSkillTasks } from '@aflow/cybernetic-runtime';
import { getValidator, type WorkflowTask } from '@aflow/schemas';
import { STRATEGY_DESK } from '../skillCatalog/strategyDesk.js';
import { DAILY_TRADING_CYCLE } from '../skillCatalog/dailyTradingCycle.js';
import {
  approvedThesesIssues,
  deskTallyDerivation,
  type ApprovedSetSource,
} from '../skillCatalog/dailyTradingCycleApproved.js';
import { type DeskFinding } from '../skillCatalog/strategyDeskReview.js';

const TRADING_DAY = '2026-07-14';
const DESK_RUN_ID = 'desk-1';
const deskTasks = STRATEGY_DESK.bundle.workflow.tasks;
const deskRun = deskTasks.find((task) => task.taskId === 'desk-run')!;

interface Candidate {
  candidateId: string;
  instrument: string;
  direction: 'long' | 'short';
  hypothesisId: string;
  hypothesis: string;
  entryLevel: number;
  invalidationLevel: number;
  confirmationLevel: number;
  entryPlan: string;
  sizePct: number;
  horizonTradingDays: number;
  evidence: Array<{ claim: string; source: string }>;
}
interface DeskResult {
  candidates: Candidate[];
  findings: DeskFinding[];
  memo: string;
}

/** The desk-run's whole output contract: its JSON Schema, then every validatorRef it names. */
function contractIssues(output: unknown): string[] {
  const schema = outputContractViolations(deskRun.outputContract!.schema!, output);
  const gate = (deskRun.outputContract!.validatorRefs ?? []).flatMap((ref) => {
    const validator = getValidator(ref);
    if (!validator) throw new Error(`validatorRef ${ref} is not registered`);
    const result = validator.safeParse(output);
    return result.success
      ? []
      : result.error.issues.map((issue) => `${issue.path.join('/')}: ${issue.message}`);
  });
  return [...schema, ...gate];
}

const PROPOSAL: Candidate = {
  candidateId: 'spy-breakout',
  instrument: 'SPY',
  direction: 'short',
  hypothesisId: 'breakout',
  hypothesis: 'A failed breakout reverses.',
  entryLevel: 100,
  invalidationLevel: 106,
  confirmationLevel: 95,
  entryPlan: 'Enter below 100.',
  sizePct: 5,
  horizonTradingDays: 2,
  evidence: [{ claim: 'Price failed at resistance.', source: 'daily bars' }],
};

const BLOCKING: DeskFinding = {
  candidateId: PROPOSAL.candidateId,
  lens: 'risk',
  severity: 'major',
  status: 'open',
  finding: 'An invalidation at 106 risks 6% on a two-day horizon.',
  resolution: 'Not yet resolved.',
};

const ADVISORY: DeskFinding = {
  candidateId: PROPOSAL.candidateId,
  lens: 'macro',
  severity: 'minor',
  status: 'skipped',
  finding: 'A report is due next week.',
  resolution: 'Skipped: the horizon ends before the report.',
};

/**
 * One desk session, as the agent works it: it proposes, submits, reads what
 * the contract refused and revises until the contract accepts. The stub
 * decides nothing about the gate. Every verdict comes from the real contract.
 */
function deskSession() {
  const attempts: Array<{ output: DeskResult; issues: string[] }> = [];
  let output: DeskResult = {
    candidates: [PROPOSAL],
    findings: [BLOCKING, ADVISORY],
    memo: 'One failed-breakout short on SPY.',
  };
  for (let turn = 0; turn < 4; turn += 1) {
    const issues = contractIssues(output);
    attempts.push({ output, issues });
    if (issues.length === 0) return { attempts, result: output };
    // The refusal names the finding by its index, so the agent revises that candidate.
    const refused = issues
      .map((issue) => /^findings\/(\d+)\/status/.exec(issue)?.[1])
      .filter((index): index is string => index !== undefined)
      .map(Number);
    output = {
      ...output,
      candidates: output.candidates.map((c) =>
        refused.some((i) => output.findings[i]!.candidateId === c.candidateId)
          ? { ...c, invalidationLevel: 102 }
          : c,
      ),
      findings: output.findings.map((f, i) =>
        refused.includes(i)
          ? { ...f, status: 'revised', resolution: 'Revised the invalidation to 102.' }
          : f,
      ),
    };
  }
  throw new Error('The desk session did not settle.');
}

function runDesk(answerDesk: () => DeskResult | 'fail') {
  const campaign = { regimeName: 'momentum-1', universe: ['SPY'] };
  return runSkillTasks(
    deskTasks,
    { bindingId: 'desk', tradingDay: TRADING_DAY, campaign },
    (taskId, input) => {
      if (taskId === 'read-strategy') return { data: 'Trade failed breakouts.' };
      if (taskId === 'desk-run') {
        expect(input['strategy']).toBe('Trade failed breakouts.');
        expect(input['campaign']).toEqual(campaign);
        const result = answerDesk();
        return result === 'fail' ? 'fail' : { ...result };
      }
      if (taskId === 'write-set') return { path: input['path'] };
      return 'fail';
    },
    STRATEGY_DESK.bundle.workflow.stateVariables,
    { runId: DESK_RUN_ID },
  );
}

const writtenSet = (run: ReturnType<typeof runDesk>) =>
  (run.inputs.get('write-set')!['content'] as { inlineJson: Record<string, unknown> }).inlineJson;

/** The cycle's decide and execute-orders, fed the tally of the set the desk wrote. */
function runCycle(tally: Record<string, unknown>) {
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
  const run = runSkillTasks(cycleTasks, {}, (taskId, input) => {
    switch (taskId) {
      case 'resolve-theses':
        return {
          tradingDay: TRADING_DAY,
          slot: 'pre_market',
          slotIndex: null,
          resolutions: [],
          repairCloses: [],
          orphanFlattens: [],
        };
      case 'tally-set':
        return tally;
      case 'ingest-clock':
        return { isOpen: false };
      case 'ingest-account':
        return { equity: 100000, buyingPower: 100000 };
      case 'ingest-account-config':
        return { fractionalTrading: true };
      case 'decide': {
        // The agent trades every approved candidate it is handed, at the candidate's size.
        const approved = (input['approvedCandidates'] ?? []) as Candidate[];
        return {
          tradingDay: TRADING_DAY,
          approvedSetFault: null,
          theses: approved.map((c, i) => ({
            thesisId: `${c.candidateId}-${String(i + 1)}`,
            approvedId: c.candidateId,
            hypothesisId: c.hypothesisId,
            instrument: c.instrument,
            direction: c.direction,
            sizePct: c.sizePct,
            invalidationLevel: c.invalidationLevel,
          })),
        };
      }
      case 'execute-orders':
        return {
          orderResults: (input['theses'] as Array<{ approvedId: string }>).map((t) => ({
            approvedId: t.approvedId,
            disposition: 'deferred',
          })),
        };
      default:
        return {};
    }
  });
  return { run, execute };
}

/** decide's own validator, reading the set the desk run wrote. */
function setSource(set: unknown): ApprovedSetSource {
  return {
    spaceId: 'space-1',
    read: () =>
      Promise.resolve({
        status: 'found',
        content: set,
        writer: {
          kind: 'session',
          sessionId: 'session-desk',
          stepExecutionId: 'step-write-set',
          drivenRuns: [],
          runs: [
            {
              runId: DESK_RUN_ID,
              workflowSlug: 'strategy-desk',
              status: 'completed',
              spaceId: 'space-1',
            },
          ],
        },
      }),
    readLedger: () => Promise.resolve([]),
  };
}

describe('Strategy Desk to Daily Trading Cycle', () => {
  it('loops a blocking finding back to the desk, skips the advisory one and executes the revision', async () => {
    const session = deskSession();
    const desk = runDesk(() => session.result);

    // Propose: the first submission carries the open major finding, and the contract refuses it.
    expect(session.attempts).toHaveLength(2);
    const [proposed, revised] = session.attempts;
    expect(proposed!.output.candidates[0]!.invalidationLevel).toBe(106);
    expect(proposed!.issues).toHaveLength(1);
    expect(proposed!.issues[0]).toMatch(/^findings\/0\/status: Candidate spy-breakout carries/);
    expect(proposed!.issues[0]).toContain('unresolved major finding from the risk lens');
    // The advisory minor is never refused, in either submission.
    expect(proposed!.issues.join('\n')).not.toContain('findings/1');
    // Revise, then approve: the second submission passes the whole contract.
    expect(revised!.issues).toEqual([]);

    expect(desk.ran).toEqual(['read-strategy', 'desk-run', 'write-set']);
    const set = writtenSet(desk);
    expect(set).toMatchObject({
      tradingDay: TRADING_DAY,
      reviewRunId: DESK_RUN_ID,
      candidates: [{ candidateId: 'spy-breakout', invalidationLevel: 102 }],
      findings: [
        { lens: 'risk', severity: 'major', status: 'revised' },
        { lens: 'macro', severity: 'minor', status: 'skipped', resolution: ADVISORY.resolution },
      ],
    });

    // The cycle's tally approves the revision, and the advisory skip turns nothing down.
    const derived = deskTallyDerivation({ set });
    if (!derived.ok) throw new Error(derived.message);
    expect(derived.value.approved).toEqual([
      expect.objectContaining({ candidateId: 'spy-breakout', invalidationLevel: 102 }),
    ]);
    expect(derived.value.turnedDown).toEqual([]);

    // Execution maps the approved candidate to a thesis and defers it while the market is closed.
    const { run: cycle, execute } = runCycle({ ...derived.value });
    const decided = cycle.outputs.get('decide')!;
    expect(await approvedThesesIssues(decided, setSource(set))).toEqual([]);
    expect(cycle.inputs.get('execute-orders')).toMatchObject({
      marketIsOpen: false,
      fractionalTrading: true,
      theses: [{ approvedId: 'spy-breakout', direction: 'short', sizePct: 5 }],
    });
    expect(execute.goal).toContain('Rule 0 — the clock gates every submission');
    expect(cycle.outputs.get('execute-orders')).toMatchObject({
      orderResults: [{ approvedId: 'spy-breakout', disposition: 'deferred' }],
    });
  });

  it('turns down a candidate whose blocking finding is still open, whoever wrote the set', async () => {
    const set = {
      tradingDay: TRADING_DAY,
      reviewRunId: DESK_RUN_ID,
      candidates: [PROPOSAL],
      findings: [BLOCKING, ADVISORY],
      memo: 'Written past the desk contract.',
    };
    const derived = deskTallyDerivation({ set });
    if (!derived.ok) throw new Error(derived.message);
    expect(derived.value.approved).toEqual([]);
    expect(derived.value.turnedDown).toEqual([
      {
        candidateId: 'spy-breakout',
        why: expect.stringContaining('unresolved major finding from the risk lens') as string,
      },
    ]);
    // decide is handed nothing to trade, so execution submits nothing.
    const { run: cycle } = runCycle({ ...derived.value });
    expect(cycle.inputs.get('execute-orders')).toMatchObject({ theses: [] });
    // A thesis that cites the turned-down candidate anyway is refused by decide's validator.
    const cited = {
      tradingDay: TRADING_DAY,
      approvedSetFault: null,
      theses: [
        {
          thesisId: 'spy-1',
          approvedId: 'spy-breakout',
          hypothesisId: 'breakout',
          instrument: 'SPY',
          direction: 'short',
        },
      ],
    };
    const issues = await approvedThesesIssues(cited, setSource(set));
    expect(issues.map((i) => i.path.join('.'))).toEqual(['theses.0.approvedId']);
    expect(issues[0]!.message).toContain('is turned down');
  });

  it('never lets a blocking finding pass as an advisory skip', () => {
    const skipped = {
      candidates: [PROPOSAL],
      findings: [{ ...BLOCKING, status: 'skipped', resolution: 'Skipped.' }],
      memo: 'm',
    };
    expect(contractIssues(skipped).length).toBeGreaterThan(0);
    // A blocking finding on a candidate the desk dropped stays open and passes.
    expect(contractIssues({ candidates: [], findings: [BLOCKING], memo: 'm' })).toEqual([]);
  });

  it('does not write a set when the desk session fails', () => {
    const run = runDesk(() => 'fail');
    expect(run.statuses.get('desk-run')).toBe('failed');
    expect(run.ran).not.toContain('write-set');
  });
});
