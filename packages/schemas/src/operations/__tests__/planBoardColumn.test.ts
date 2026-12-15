/**
 * The board's column rule (Plan 332 D4): every row of its order, first match
 * deciding, and the walk that tells it whether a closed node lies above.
 */
import { describe, expect, it } from 'vitest';
import {
  planBoardCards,
  planBoardColumn,
  planNoteRecordsMerge,
  type PlanNodeActivity,
  type PlanNodeKind,
  type PlanNodeStatus,
  type PlanTreeNode,
} from '../../index.js';

function at(
  status: PlanNodeStatus,
  activity: PlanNodeActivity = 'idle',
  kind: PlanNodeKind = 'execute',
) {
  return { kind, status, activity };
}

const open = { closedAncestor: false };
const stranded = { closedAncestor: true };

describe('planBoardColumn', () => {
  it('reads done and dropped as their own columns, whatever lies above or runs', () => {
    expect(planBoardColumn(at('done', 'in_flight'), stranded)).toEqual({ column: 'done' });
    expect(planBoardColumn(at('dropped'), stranded)).toEqual({ column: 'dropped' });
    expect(planBoardColumn(at('done', 'idle', 'decide'), open)).toEqual({ column: 'done' });
  });

  it('reads an open step under a closed ancestor as Needs you, stranded, before anything else', () => {
    for (const status of ['active', 'blocked', 'waiting'] as const) {
      expect(planBoardColumn(at(status), stranded)).toEqual({
        column: 'needs_you',
        reason: 'stranded',
      });
    }
    expect(planBoardColumn(at('active', 'in_flight', 'decide'), stranded)).toEqual({
      column: 'needs_you',
      reason: 'stranded',
    });
  });

  it('reads an open decide node as Needs you, a decision, even with a child running', () => {
    expect(planBoardColumn(at('active', 'idle', 'decide'), open)).toEqual({
      column: 'needs_you',
      reason: 'decide',
    });
    expect(planBoardColumn(at('active', 'in_flight', 'decide'), open)).toEqual({
      column: 'needs_you',
      reason: 'decide',
    });
  });

  it('reads a blocked step as Needs you, blocked, even with a run in flight', () => {
    expect(planBoardColumn(at('blocked'), open)).toEqual({
      column: 'needs_you',
      reason: 'blocked',
    });
    expect(planBoardColumn(at('blocked', 'in_flight'), open)).toEqual({
      column: 'needs_you',
      reason: 'blocked',
    });
  });

  it('reads a blocked step whose note records its merge by its activity, never as Needs you', () => {
    const merged = { noteHead: 'Merged as PR #451' };
    expect(planBoardColumn({ ...at('blocked'), ...merged }, open)).toEqual({ column: 'up_next' });
    expect(planBoardColumn({ ...at('blocked', 'in_flight'), ...merged }, open)).toEqual({
      column: 'in_flight',
    });
    expect(planBoardColumn({ ...at('blocked'), noteHead: 'Merge PR #451 next' }, open)).toEqual({
      column: 'needs_you',
      reason: 'blocked',
    });
    // A stranded step still asks for its closed step to be reopened.
    expect(planBoardColumn({ ...at('blocked'), ...merged }, stranded)).toEqual({
      column: 'needs_you',
      reason: 'stranded',
    });
  });

  it('reads a waiting step as In flight with or without a run, and an active one with a run', () => {
    expect(planBoardColumn(at('waiting'), open)).toEqual({ column: 'in_flight' });
    expect(planBoardColumn(at('waiting', 'in_flight'), open)).toEqual({ column: 'in_flight' });
    expect(planBoardColumn(at('active', 'in_flight'), open)).toEqual({ column: 'in_flight' });
  });

  it('reads an idle active step as Up next', () => {
    expect(planBoardColumn(at('active'), open)).toEqual({ column: 'up_next' });
  });
});

function node(nodeId: string, extra: Partial<PlanTreeNode> = {}): PlanTreeNode {
  return {
    nodeId,
    parentId: null,
    kind: 'execute',
    title: nodeId,
    status: 'active',
    revision: 1,
    position: 0,
    createdAt: '2026-10-05T08:00:00.000Z',
    updatedAt: '2026-10-05T08:00:00.000Z',
    goalHead: '',
    counts: { runs: 0, pullRequests: 0, findings: 0, documents: 0, inFlightRuns: 0 },
    rounds: 0,
    activity: 'idle',
    children: [],
    ...extra,
  };
}

describe('planBoardCards', () => {
  it('places every node under the root in walk order, an open step two levels under a closed one stranded', () => {
    const root = node('root', {
      children: [
        node('P6', {
          status: 'done',
          children: [
            node('P6.a', {
              children: [node('P6.a.1', { status: 'blocked' })],
            }),
          ],
        }),
        node('P7', {
          activity: 'in_flight',
          children: [node('decide', { kind: 'decide', activity: 'in_flight' }), node('queued')],
        }),
      ],
    });

    expect(
      planBoardCards(root).map((c) => [c.node.nodeId, c.column, c.reason, c.phase?.nodeId]),
    ).toEqual([
      ['P6', 'done', undefined, undefined],
      ['P6.a', 'needs_you', 'stranded', 'P6'],
      ['P6.a.1', 'needs_you', 'stranded', 'P6'],
      ['P7', 'in_flight', undefined, undefined],
      ['decide', 'needs_you', 'decide', 'P7'],
      ['queued', 'up_next', undefined, 'P7'],
    ]);
  });

  it('reads every open step under a closed root as stranded', () => {
    const root = node('root', { status: 'done', children: [node('left open')] });

    expect(planBoardCards(root).map((c) => [c.column, c.reason])).toEqual([
      ['needs_you', 'stranded'],
    ]);
  });
});

describe('planNoteRecordsMerge', () => {
  const PR = 'https://github.com/aflowai/aflow/pull/451';

  it('reads a first line that opens with Merged and names a pull request', () => {
    expect(planNoteRecordsMerge('Merged as PR #451')).toBe(true);
    expect(planNoteRecordsMerge(`Merged ${PR} at abc1234\nmore`)).toBe(true);
    expect(planNoteRecordsMerge('merged as #449 by the shepherd')).toBe(true);
  });

  it('reads no merge in a note that names none at its head, or only below it', () => {
    expect(planNoteRecordsMerge(undefined)).toBe(false);
    expect(planNoteRecordsMerge('Merge PR #451 once it is green')).toBe(false);
    expect(planNoteRecordsMerge('Merged nothing yet')).toBe(false);
    expect(planNoteRecordsMerge('Waiting on you: approve it\nMerged as PR #451')).toBe(false);
  });

  it('given a pull request, reads its merge only where the line names that number', () => {
    expect(planNoteRecordsMerge('Merged as PR #451', PR)).toBe(true);
    expect(planNoteRecordsMerge(`Merged ${PR}/ at abc1234`, PR)).toBe(true);
    expect(planNoteRecordsMerge('Merged as PR #45', PR)).toBe(false);
    expect(planNoteRecordsMerge('Merged as PR #4512', PR)).toBe(false);
  });
});
