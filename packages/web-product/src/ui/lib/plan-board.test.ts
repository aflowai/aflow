/**
 * What the plan board derives from the tree (Plan 322 P3.3, Plan 332 D4):
 * each card's column, reason and phase in walk order, the header, the Phase
 * filter, and the Done column folded by day; and what the overview's lanes
 * derive from their rows (Plan 332 D7).
 */
import { describe, expect, it } from 'vitest';
import { PLAN_NODE_LIVE_CHECK_HEAD } from '@aflow/schemas';
import type {
  PlanLaneItem,
  PlanNode,
  PlanNodeCard,
  PlanOverviewLanes,
  PlanRootRow,
  PlanRootState,
  PlanTreeNode,
} from '@aflow/schemas';
import {
  NEEDS_YOU_REASON_LABEL,
  PLAN_BOARD_COLUMNS,
  addDays,
  doneCardsSince,
  doneGroupOf,
  phaseLabel,
  planBoardFiltered,
  planCardMatches,
  planCards,
  planDoneFolds,
  planDoneGroups,
  planHeader,
  planAge,
  planDetailRailNode,
  planLaneCount,
  planLaneMore,
  planLaneOf,
  planLaneRailNode,
  planTag,
  planListSections,
  planPhases,
  planRailOpen,
  planRowMoveTargets,
  planRowProgress,
  planViewQuery,
  showsPhaseFilter,
  waitingLine,
  pullRequestChipLabel,
  reviewRoundsLabel,
  runKindLabel,
  runsInFlightLabel,
  runLinkStatus,
  startOfDay,
} from './plan-board.js';

function node(nodeId: string, extra: Partial<PlanTreeNode> = {}): PlanTreeNode {
  return {
    nodeId,
    parentId: null,
    kind: 'execute',
    title: nodeId,
    status: 'active',
    revision: 1,
    position: 0,
    updatedAt: '2026-10-05T08:00:00.000Z',
    createdAt: '2026-10-05T08:00:00.000Z',
    goalHead: '',
    counts: { runs: 1, pullRequests: 0, findings: 0, documents: 0, inFlightRuns: 0 },
    rounds: 0,
    activity: 'idle',
    children: [],
    ...extra,
  };
}

/** A tally whose steps have not all closed. */
const OPEN_STEPS = { steps: 9, done: 1, dropped: 1 };

describe('planCards', () => {
  const root = node('root', {
    children: [
      node('P3 — board', {
        children: [
          node('waiting', { status: 'waiting' }),
          node('decide', { kind: 'decide' }),
          node('blocked', { status: 'blocked', activity: 'in_flight' }),
          node('done', { status: 'done', children: [node('left open')] }),
          node('dropped', { status: 'dropped' }),
          node('queued'),
        ],
      }),
      node('loose', { activity: 'in_flight' }),
    ],
  });

  it('lists every node under the root in walk order, never the root, with its column, reason and phase', () => {
    const cards = planCards(root, OPEN_STEPS);

    expect(cards.map((c) => [c.node.nodeId, c.column, c.reason, c.phase?.nodeId])).toEqual([
      ['P3 — board', 'up_next', undefined, undefined],
      ['waiting', 'in_flight', undefined, 'P3 — board'],
      ['decide', 'needs_you', 'decide', 'P3 — board'],
      ['blocked', 'needs_you', 'blocked', 'P3 — board'],
      ['done', 'done', undefined, 'P3 — board'],
      ['left open', 'needs_you', 'stranded', 'P3 — board'],
      ['dropped', 'dropped', undefined, 'P3 — board'],
      ['queued', 'up_next', undefined, 'P3 — board'],
      ['loose', 'in_flight', undefined, undefined],
    ]);
  });

  it('keeps a blocked step whose note opens with its merge under Pending approval, and its chip reads merged', () => {
    const url = 'https://github.com/aflowai/aflow/pull/451';
    const merged = node('merged', {
      status: 'blocked',
      noteHead: 'Merged as PR #451',
      pullRequest: { url, merged: true },
    });
    const cards = planCards(node('root', { children: [merged] }), OPEN_STEPS);

    expect(cards.map((c) => [c.node.nodeId, c.column, c.reason])).toEqual([
      ['merged', 'needs_you', 'blocked'],
    ]);
    expect(pullRequestChipLabel(cards[0]!.node.pullRequest!)).toBe('PR #451 · merged');
  });

  it('orders the columns by what they ask of the reader, Needs you first', () => {
    expect(PLAN_BOARD_COLUMNS.map((c) => [c.id, c.label])).toEqual([
      ['needs_you', 'Pending approval'],
      ['in_flight', 'Running'],
      ['up_next', 'Queued'],
      ['done', 'Done'],
      ['dropped', 'Dropped'],
    ]);
    expect(NEEDS_YOU_REASON_LABEL).toEqual({
      blocked: 'Approval',
      decide: 'Decision',
      stranded: 'Under a closed step',
    });
  });

  it('filters by phase — the phase and what sits under it', () => {
    const cards = planCards(root, OPEN_STEPS);
    const ids = (filters: Parameters<typeof planCardMatches>[1]) =>
      cards.filter((c) => planCardMatches(c, filters)).map((c) => c.node.nodeId);

    expect(ids({ phaseId: 'P3 — board' })).not.toContain('loose');
    expect(ids({ phaseId: 'P3 — board' })).toContain('P3 — board');
    expect(ids({})).toHaveLength(cards.length);
  });

  it('offers the Phase filter only where the plan has two or more phases', () => {
    expect(planPhases(root).map((p) => p.nodeId)).toEqual(['P3 — board']);
    expect(showsPhaseFilter(planPhases(root))).toBe(false);
    const two = node('root', {
      children: [...root.children, node('P4', { children: [node('x')] })],
    });
    expect(showsPhaseFilter(planPhases(two))).toBe(true);
  });

  it('says what holds a waiting step: its run, or the loop yet to advance it', () => {
    const counts = { runs: 1, pullRequests: 0, findings: 0, documents: 0, inFlightRuns: 0 };
    expect(waitingLine(node('w', { status: 'waiting', counts }))).toBe(
      'Its run ended; the loop advances it when it returns',
    );
    expect(
      waitingLine(node('w', { status: 'waiting', counts: { ...counts, inFlightRuns: 1 } })),
    ).toBe('A run is on it');
    expect(waitingLine(node('a'))).toBeUndefined();
  });

  it('names a run on an active step under a waiting step as what holds it, as the waiting rule counts it', () => {
    const counts = { runs: 0, pullRequests: 0, findings: 0, documents: 0, inFlightRuns: 0 };
    const running = { ...counts, inFlightRuns: 1 };
    const phase = (child: PlanTreeNode) =>
      node('phase', {
        status: 'waiting',
        counts,
        children: [node('wrapper', { children: [child] })],
      });

    expect(waitingLine(phase(node('step', { counts: running })))).toBe(
      'A run is on a step under it',
    );
    expect(
      waitingLine(
        node('phase', {
          status: 'waiting',
          counts: running,
          children: [node('step', { counts: running })],
        }),
      ),
    ).toBe('2 runs are on it and on steps under it');
    for (const status of ['blocked', 'waiting', 'done', 'dropped'] as const) {
      expect(waitingLine(phase(node('step', { status, counts: running })))).toBe(
        'Its run ended; the loop advances it when it returns',
      );
    }
  });
});

const NO_STEPS = { steps: 0, done: 0, dropped: 0 };

describe('a blocked root with no steps (Plan 338 D5)', () => {
  const root = node('proposal', { status: 'blocked' });

  it('stands in its own board’s Pending approval column, the only card', () => {
    expect(planCards(root, NO_STEPS).map((c) => [c.node.nodeId, c.column, c.reason])).toEqual([
      ['proposal', 'needs_you', 'blocked'],
    ]);
    expect(planCards(node('approved'), NO_STEPS).length).toBe(0);
  });

  it('reads Pending approval in the header, counted as 1 pending, with no step closed', () => {
    expect(
      planHeader({
        rootId: 'proposal',
        state: 'needs_you',
        steps: 0,
        needsYou: 1,
        inFlight: 0,
        upNext: 0,
        done: 0,
        dropped: 0,
        doneByDay: [],
      }),
    ).toEqual({
      state: 'Pending approval',
      progress: '0 of 0 closed',
      counts: [{ column: 'needs_you', label: '1 pending' }],
    });
  });
});

describe('a blocked root whose steps have all closed (Plan 339 D6)', () => {
  const root = node('proposal', {
    status: 'blocked',
    children: [node('shipped', { status: 'done' }), node('let go', { status: 'dropped' })],
  });
  const closed = { steps: 2, done: 1, dropped: 1 };

  it('stands in no Pending approval column: the root asks for nothing', () => {
    expect(planCards(root, closed).some((c) => c.node.nodeId === 'proposal')).toBe(false);
    expect(planCards(root, closed).every((c) => c.column !== 'needs_you')).toBe(true);
  });

  it('reads Finished in the header with no step pending, as a plan to close', () => {
    expect(
      planHeader({
        rootId: 'proposal',
        state: 'finished',
        steps: 2,
        needsYou: 0,
        inFlight: 0,
        upNext: 0,
        done: 1,
        dropped: 1,
        doneByDay: [],
      }),
    ).toMatchObject({ state: 'Finished', progress: '2 of 2 closed' });
  });

  it('still leads its column while a step under it is open', () => {
    expect(
      planCards(root, { steps: 3, done: 1, dropped: 1 }).map((c) => [c.node.nodeId, c.column]),
    ).toContainEqual(['proposal', 'needs_you']);
  });
});

describe('the rail’s Approve (Plan 339 D6)', () => {
  const waitsOn = {
    reason: 'design_approval',
    decision: 'Approve Plan 340’s design document.',
  } as const;
  const asking: PlanNodeCard = {
    change: { today: 'Today.', after: 'After.' },
    why: ['Why.'],
    affects: [],
    risks: [],
    questions: [],
    notDoing: [],
    waitsOn,
  };
  const { waitsOn: _none, ...silent } = asking;

  it('appears on a blocked step whose card names the decision, with that decision', () => {
    expect(planRailOpen('blocked', { status: 'blocked', card: asking })).toEqual({
      label: 'Approve',
      waitsOn,
    });
  });

  it('never appears on a step whose card names no waiting reason, which offers Resume', () => {
    expect(planRailOpen('blocked', { status: 'blocked', card: silent })).toEqual({
      label: 'Resume',
    });
    expect(planRailOpen('blocked', { status: 'blocked' })).toEqual({ label: 'Resume' });
    expect(planRailOpen('blocked', { status: 'blocked', note: 'Proposed: worth doing' })).toEqual({
      label: 'Resume',
    });
  });

  it('keeps Approve on a live check, whose open write closes it rather than resuming it', () => {
    const note = `${PLAN_NODE_LIVE_CHECK_HEAD}waits on a person to read the connected folder's head.`;
    expect(planRailOpen('blocked', { status: 'blocked', note })).toEqual({ label: 'Approve' });
    expect(planRailOpen('blocked', { status: 'blocked', note, card: silent })).toEqual({
      label: 'Approve',
    });
  });

  it('never appears off a blocked step, or before the step’s own read answers', () => {
    expect(planRailOpen('decide', { status: 'active', card: asking })).toBeUndefined();
    expect(planRailOpen('stranded', { status: 'blocked', card: asking })).toBeUndefined();
    expect(planRailOpen(undefined, { status: 'active', card: asking })).toBeUndefined();
    expect(planRailOpen('blocked', undefined)).toBeUndefined();
    // A read that finds the step open again offers neither.
    expect(planRailOpen('blocked', { status: 'active', card: asking })).toBeUndefined();
  });
});

describe('planHeader', () => {
  it('reads the steps closed of all, and only the columns that hold any', () => {
    expect(
      planHeader({
        rootId: 'r',
        state: 'needs_you',
        steps: 10,
        needsYou: 1,
        inFlight: 0,
        upNext: 4,
        done: 3,
        dropped: 2,
        doneByDay: [],
      }),
    ).toEqual({
      state: 'Pending approval',
      progress: '5 of 10 closed',
      counts: [
        { column: 'needs_you', label: '1 pending' },
        { column: 'up_next', label: '4 queued' },
        { column: 'done', label: '3 done' },
        { column: 'dropped', label: '2 dropped' },
      ],
    });
  });
});

describe('phaseLabel', () => {
  it('reads a phase by the code its title leads with, else its title cut short', () => {
    expect(phaseLabel('P3 — Seen by the operator')).toBe('P3');
    expect(phaseLabel('P2b the stream wakes itself')).toBe('P2b');
    expect(phaseLabel('P3.3: the board')).toBe('P3.3');
    expect(phaseLabel('Setup')).toBe('Setup');
    expect(phaseLabel('A phase with a long name')).toBe('A phase with…');
  });
});

describe('the Done column folded by day', () => {
  const today = '2026-10-22';
  const doneByDay = [
    { day: '2026-10-22', count: 2 },
    { day: '2026-10-21', count: 1 },
    { day: '2026-10-20', count: 30 },
    { day: '2026-10-05', count: 20 },
    { day: '2026-09-28', count: 3 },
    { day: '2026-09-03', count: 1 },
  ];

  it('folds today, yesterday, and each earlier month as one range with its count', () => {
    expect(planDoneGroups(doneByDay, today)).toEqual([
      { id: 'today', label: 'Today', count: 2, from: '2026-10-22', to: '2026-10-22' },
      { id: 'yesterday', label: 'Yesterday', count: 1, from: '2026-10-21', to: '2026-10-21' },
      { id: '2026-10', label: 'Oct 5 – 20', count: 50, from: '2026-10-05', to: '2026-10-20' },
      { id: '2026-09', label: 'Sep 3 – 28', count: 4, from: '2026-09-03', to: '2026-09-28' },
    ]);
  });

  it('folds nothing where nothing is done', () => {
    expect(planDoneGroups([], today)).toEqual([]);
  });

  it('reads done cards from the first day of the oldest fold open, today’s with none', () => {
    const groups = planDoneGroups(doneByDay, today);

    expect(doneCardsSince(groups, new Set(['today']), today)).toBe(today);
    expect(doneCardsSince(groups, new Set(['today', '2026-10']), today)).toBe('2026-10-05');
    expect(doneCardsSince(groups, new Set(), today)).toBe(today);
  });

  it('reads every fold’s done cards under a filter, open or not', () => {
    const groups = planDoneGroups(doneByDay, today);

    expect(doneCardsSince(groups, new Set(['today']), today, true)).toBe('2026-09-03');
    expect(doneCardsSince(groups, new Set(), today, true)).toBe('2026-09-03');
    expect(doneCardsSince(planDoneGroups([], today), new Set(), today, true)).toBe(today);
  });

  describe('a fold’s count', () => {
    const groups = planDoneGroups(doneByDay, today);
    const phases = { P1: node('P1'), P2: node('P2') };
    const closed = (id: string, at: Date, phase: keyof typeof phases) => ({
      node: node(id, { status: 'done', closedAt: at.toISOString() }),
      column: 'done' as const,
      phase: phases[phase],
    });
    const cards = [
      closed('a', new Date(2026, 9, 22, 9), 'P1'),
      closed('b', new Date(2026, 9, 22, 10), 'P2'),
      closed('c', new Date(2026, 9, 12, 10), 'P1'),
      closed('d', new Date(2026, 9, 6, 10), 'P1'),
      closed('e', new Date(2026, 8, 28, 10), 'P2'),
    ];
    const inP1 = cards.filter((c) => planCardMatches(c, { phaseId: 'P1' }));
    const shown = (folds: ReturnType<typeof planDoneFolds>) =>
      folds.map((f) => [f.id, f.shown, f.cards.map((c) => c.node.nodeId)]);

    it('is the plan’s own count unfiltered, whatever the tree holds', () => {
      expect(shown(planDoneFolds(groups, [], false, today))).toEqual([
        ['today', 2, []],
        ['yesterday', 1, []],
        ['2026-10', 50, []],
        ['2026-09', 4, []],
      ]);
    });

    it('counts the matching cards under a filter, not the unfiltered count and not zero', () => {
      expect(planBoardFiltered({})).toBe(false);
      expect(planBoardFiltered({ phaseId: 'p' })).toBe(true);

      expect(shown(planDoneFolds(groups, inP1, true, '2026-09-03'))).toEqual([
        ['today', 1, ['a']],
        ['yesterday', 0, []],
        ['2026-10', 2, ['c', 'd']],
        ['2026-09', 0, []],
      ]);
    });

    it('shows no count for a fold the tree on screen was not read far enough to hold', () => {
      const folds = planDoneFolds(groups, inP1, true, today);

      expect(folds.map((f) => f.shown)).toEqual([1, undefined, undefined, undefined]);
      expect(planDoneFolds(groups, inP1, true, undefined).every((f) => f.shown === undefined)).toBe(
        true,
      );
    });
  });

  it('places a done card in the fold of the reader’s day it closed', () => {
    const groups = planDoneGroups(doneByDay, today);
    const closed = (at: Date) => ({
      node: node('n', { status: 'done', closedAt: at.toISOString() }),
      column: 'done' as const,
    });

    expect(doneGroupOf(closed(new Date(2026, 9, 22, 0, 30)), groups)?.id).toBe('today');
    expect(doneGroupOf(closed(new Date(2026, 9, 12, 23, 30)), groups)?.id).toBe('2026-10');
    expect(doneGroupOf(closed(new Date(2026, 7, 1)), groups)).toBeUndefined();
  });

  it('moves days across a month and starts a day at the reader’s midnight', () => {
    expect(addDays('2026-11-01', -1)).toBe('2026-10-31');
    expect(addDays('2026-10-22', -6)).toBe('2026-10-16');
    expect(new Date(startOfDay('2026-10-22')).getHours()).toBe(0);
  });
});

describe('labels', () => {
  it('reads a pull request by its number and a run by its kind and status', () => {
    expect(
      pullRequestChipLabel({ url: 'https://github.com/aflowai/aflow/pull/181', merged: false }),
    ).toBe('PR #181 · open');
    expect(
      pullRequestChipLabel({ url: 'https://github.com/aflowai/aflow/pull/176', merged: true }),
    ).toBe('PR #176 · merged');
    expect(pullRequestChipLabel({ url: 'https://example.com/change', merged: false })).toBe(
      'Pull request · open',
    );
    expect(reviewRoundsLabel(1)).toBe('1 review round');
    expect(reviewRoundsLabel(14)).toBe('14 review rounds');
    expect(runsInFlightLabel(1)).toBe('1 run in flight');
    expect(runsInFlightLabel(3)).toBe('3 runs in flight');
    expect(runKindLabel('commission-change completed')).toBe('Commission');
    expect(runKindLabel('review-local-changes')).toBe('Review');
    expect(runKindLabel('my-skill failed')).toBe('my-skill');
    expect(runKindLabel(undefined)).toBe('Run');
    expect(runLinkStatus('publish-local-changes failed')).toBe('failed');
    expect(runLinkStatus(undefined)).toBeUndefined();
  });
});

function row(nodeId: string, state: PlanRootState, extra: Partial<PlanRootRow> = {}): PlanRootRow {
  return {
    nodeId,
    title: nodeId,
    status: state === 'closed' ? 'done' : 'active',
    position: 0,
    revision: 1,
    state,
    counts: { steps: 4, needsYou: 0, inFlight: 0, upNext: 0, done: 1, dropped: 1 },
    lastWrittenAt: '2026-10-05T08:00:00.000Z',
    ...extra,
  };
}

describe('the plan list (Plan 332 D2)', () => {
  const rows = [
    row('finished-first', 'finished'),
    row('closed', 'closed'),
    row('needs', 'needs_you'),
    row('empty', 'empty'),
    row('finished-second', 'finished'),
    row('queued', 'queued'),
  ];

  it('keeps open plans in position order and puts finished and closed ones below', () => {
    const sections = planListSections(rows);
    expect(sections.open.map((r) => r.nodeId)).toEqual(['needs', 'empty', 'queued']);
    expect(sections.finished.map((r) => r.nodeId)).toEqual(['finished-first', 'finished-second']);
    expect(sections.closed.map((r) => r.nodeId)).toEqual(['closed']);
  });

  it('reads progress as steps closed of all, and none on a plan whose steps are not counted', () => {
    expect(planRowProgress(row('a', 'queued'))).toBe('2/4');
    const { counts: _counts, ...closed } = row('c', 'closed');
    expect(planRowProgress(closed)).toBeUndefined();
  });

  it('keeps a finished row counted short among the open plans', () => {
    const short = row('short', 'finished', { truncated: { bound: 'nodes', value: 2000 } });
    const sections = planListSections([row('needs', 'needs_you'), short, row('f', 'finished')]);
    expect(sections.open.map((r) => r.nodeId)).toEqual(['needs', 'short']);
    expect(sections.finished.map((r) => r.nodeId)).toEqual(['f']);
  });

  it('moves an open plan past the open row beside it, and offers no way out of the ends', () => {
    const open = planListSections(rows).open;
    expect(planRowMoveTargets(open, 'needs')).toEqual({ below: open[1] });
    expect(planRowMoveTargets(open, 'empty')).toEqual({ above: open[0], below: open[2] });
    expect(planRowMoveTargets(open, 'queued')).toEqual({ above: open[1] });
    expect(planRowMoveTargets(open, 'finished-first')).toEqual({});
  });

  it('writes the plan and the step into the URL, keeping every other parameter', () => {
    expect(planViewQuery('', { plan: 'r1' })).toBe('plan=r1');
    expect(planViewQuery('plan=r1', { plan: 'r1', node: 'n2' })).toBe('plan=r1&node=n2');
    expect(planViewQuery('plan=r1&node=n2&x=1', { plan: 'r3' })).toBe('plan=r3&x=1');
    expect(planViewQuery('node=n2', {})).toBe('');
  });
});

describe('the overview’s lanes (Plan 332 D7)', () => {
  const item = (nodeId: string, extra: Partial<PlanLaneItem> = {}): PlanLaneItem => ({
    nodeId,
    title: nodeId,
    kind: 'execute',
    status: 'active',
    revision: 2,
    updatedAt: '2026-10-22T09:00:00.000Z',
    rootId: 'root',
    rootTitle: 'Plan 331 · the always-on Helmsman',
    ...extra,
  });
  const lanes: PlanOverviewLanes = {
    needsYou: { items: [item('stop', { status: 'blocked', reason: 'blocked' })], total: 52 },
    inFlight: { items: [item('busy')], total: 1 },
    upNext: { items: [item('next')], total: 1 },
  };

  it('finds the lane a step stands in, and none for a step no lane lists', () => {
    expect(planLaneOf(lanes, 'stop')).toEqual({ lane: 'needs_you', item: lanes.needsYou.items[0] });
    expect(planLaneOf(lanes, 'busy')?.lane).toBe('in_flight');
    expect(planLaneOf(lanes, 'next')?.lane).toBe('up_next');
    expect(planLaneOf(lanes, 'elsewhere')).toBeUndefined();
    expect(planLaneOf(lanes, undefined)).toBeUndefined();
  });

  it('says what a lane holds past its rows, and nothing where it lists them all', () => {
    expect(planLaneMore(lanes.needsYou)).toBe('and 51 more');
    expect(planLaneMore(lanes.inFlight)).toBeUndefined();
  });

  it('counts a lane as at least its total where a bound left steps unread', () => {
    expect(planLaneCount(lanes.needsYou, lanes)).toBe('52');
    expect(planLaneCount(lanes.needsYou, { truncated: { bound: 'nodes', value: 2000 } })).toBe(
      '52+',
    );
  });

  it('tags a row with its plan’s code, else its title cut as a phase chip', () => {
    expect(planTag('Plan 331 · the always-on Helmsman')).toBe('Plan 331');
    expect(planTag('Plan 320b — the browser')).toBe('Plan 320b');
    expect(planTag('Housekeeping')).toBe('Housekeeping');
    expect(planTag('A plan without any code at all')).toBe('A plan withou…');
  });

  it('says a row’s age in the largest whole unit', () => {
    const now = new Date('2026-10-22T12:00:00.000Z');
    expect(planAge('2026-10-22T11:59:40.000Z', now)).toBe('now');
    expect(planAge('2026-10-22T11:48:00.000Z', now)).toBe('12m');
    expect(planAge('2026-10-22T09:00:00.000Z', now)).toBe('3h');
    expect(planAge('2026-10-20T11:00:00.000Z', now)).toBe('2d');
  });

  it('opens the rail from a row with what the row carries, the rest left to the rail’s read', () => {
    const pr = { url: 'https://github.com/aflowai/aflow/pull/181', merged: false };
    expect(
      planLaneRailNode(item('stop', { noteHead: 'Awaits approval', pullRequest: pr })),
    ).toEqual({
      nodeId: 'stop',
      kind: 'execute',
      title: 'stop',
      status: 'active',
      revision: 2,
      noteHead: 'Awaits approval',
      pullRequest: pr,
      goalHead: '',
      rounds: 0,
      children: [],
      counts: { runs: 0 },
    });
  });

  it('places a step no lane holds by its own read: status, kind and the runs on it', () => {
    const full = (extra: Partial<PlanNode>): PlanNode => ({
      nodeId: 'n',
      spaceId: 's',
      parentId: 'p',
      kind: 'execute',
      title: 'A step',
      goal: 'Its goal.',
      criteria: 'Its criteria.',
      status: 'active',
      revision: 3,
      position: 0,
      createdAt: '2026-10-20T09:00:00.000Z',
      updatedAt: '2026-10-21T09:00:00.000Z',
      ...extra,
    });
    const read = (
      node: PlanNode,
      onIt = false,
      closedAncestor?: { nodeId: string; title: string },
    ) =>
      planDetailRailNode({
        ...(closedAncestor !== undefined ? { closedAncestor } : {}),
        node,
        children: [],
        childrenTotal: 0,
        links: [],
        linksTotal: 4,
        runs: onIt
          ? [
              {
                runId: 'r',
                slug: 'commission-change',
                status: 'running',
                nodeId: 'n',
                startedAt: '2026-10-21T09:00:00.000Z',
              },
            ]
          : [],
        runsTotal: onIt ? 1 : 0,
        activity: onIt ? 'in_flight' : 'idle',
      });

    expect(read(full({ status: 'done', closedAt: '2026-10-21T09:00:00.000Z' })).placement).toEqual({
      column: 'done',
    });
    expect(read(full({ status: 'blocked' })).placement).toEqual({
      column: 'needs_you',
      reason: 'blocked',
    });
    expect(
      read(full({ status: 'blocked', note: 'Merged as PR #451\nCriteria unmet.' })).placement,
    ).toEqual({ column: 'needs_you', reason: 'blocked' });
    expect(read(full({}), true).placement).toEqual({ column: 'in_flight' });
    expect(read(full({})).placement).toEqual({ column: 'up_next' });
    expect(read(full({})).closedAncestor).toBeUndefined();
    // Stranded under a closed phase, whatever its own status and runs say.
    const phase = { nodeId: 'phase', title: 'P6 — a phase' };
    expect(read(full({}), true, phase)).toMatchObject({
      placement: { column: 'needs_you', reason: 'stranded' },
      closedAncestor: phase,
    });
    expect(
      read(full({ status: 'done', closedAt: '2026-10-21T09:00:00.000Z' }), false, phase),
    ).toEqual(expect.objectContaining({ placement: { column: 'done' } }));
    expect(
      read(full({ status: 'done', closedAt: '2026-10-21T09:00:00.000Z' }), false, phase),
    ).not.toHaveProperty('closedAncestor');
    expect(read(full({ note: '  Now: waiting on review  \nMore.' })).node).toMatchObject({
      noteHead: 'Now: waiting on review',
      goalHead: 'Its goal.',
      counts: { runs: 4 },
    });
  });
});
