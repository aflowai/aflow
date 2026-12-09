/**
 * A listing filtered to status=proposed returns every proposed item. The
 * store pages documents by path, which is the proposal's random id, so a cap
 * on documents read drops a random share of them. These tests fill a space
 * past one page with resolved proposals and count what comes back.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { configureLogging } from '@aflow/observability';
import {
  byProposedAtDesc,
  listStagedChanges,
  type StagedChangeDocLister,
} from './listStagedChanges.js';

const TENANT_ID = 'a0000000-0000-4000-8000-000000000001';
const SPACE_ID = '00000000-0000-4000-8000-000000000002';
const OTHER_SPACE_ID = '00000000-0000-4000-8000-000000000003';

beforeAll(() => {
  configureLogging({ service: 'test', level: 'silent' });
});

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function stagedChange(id: string, status: string, proposedAt: string): string {
  return JSON.stringify({
    id,
    kind: 'workflow_refinement',
    status,
    source: 'coach',
    authorityLevel: 'stage_for_review',
    resolutionRoute: 'tenant_ratification',
    rebaseState: 'clean',
    coachSessionId: '00000000-0000-4000-8000-0000000000b1',
    targetWorkflowSlug: 'wf',
    pinnedRevision: 1,
    proposal: {
      summary: 's',
      rationale: 'r',
      confidence: 'low',
      ops: [{ op: 'update_task_goal', taskId: 'a', newGoal: 'x' }],
    },
    evidence: { sourceSessionIds: ['00000000-0000-4000-8000-0000000000b2'] },
    proposedAt,
    expiresAt: '2027-01-01T00:00:00.000Z',
  });
}

/** An in-memory store that pages as the memory repository does: by path, after a cursor. */
function memoryLister(docs: Array<{ spaceId: string; path: string; content: string }>) {
  const reads: number[] = [];
  const fetched: string[] = [];
  const lister: StagedChangeDocLister = {
    list: async ({ pathPrefix, spaceId, limit, cursor, statuses }) => {
      const page = docs
        .filter((d) => d.spaceId === spaceId && d.path.startsWith(pathPrefix))
        .filter((d) => cursor === undefined || d.path > cursor)
        .filter((d) => {
          if (statuses === undefined) return true;
          const status = statusOf(d.content);
          return status === undefined || (statuses as readonly unknown[]).includes(status);
        })
        .sort((a, b) => a.path.localeCompare(b.path))
        .slice(0, limit)
        .map((d) => ({ id: `${d.spaceId}|${d.path}`, path: d.path }));
      reads.push(page.length);
      return page;
    },
    getById: async (id) => {
      fetched.push(id);
      const doc = docs.find((d) => `${d.spaceId}|${d.path}` === id);
      return doc ? { inlineContent: doc.content } : null;
    },
  };
  return { lister, reads, fetched };
}

/** The top-level status, or undefined for content that is not JSON, as the store reads it. */
function statusOf(content: string): unknown {
  try {
    return (JSON.parse(content) as { status?: unknown }).status;
  } catch {
    return undefined;
  }
}

const ctx = { tenantId: TENANT_ID, spaceId: SPACE_ID, reader: 'test' };
const proposedOnly = { statuses: ['proposed'] } as const;

describe('listStagedChanges', () => {
  it('returns every proposed item when resolved ones fill more than one page', async () => {
    const docs: Array<{ spaceId: string; path: string; content: string }> = [];
    const proposedIds: string[] = [];
    for (let n = 1; n <= 650; n++) {
      const id = uuid(n);
      // Every 13th is still proposed, so they sit on every page, the last included.
      const status = n % 13 === 0 ? 'proposed' : 'ratified';
      if (status === 'proposed') proposedIds.push(id);
      const at = new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
      docs.push({
        spaceId: SPACE_ID,
        path: `/coach/staged/${id}.json`,
        content: stagedChange(id, status, at),
      });
    }
    const platformIssue = uuid(9001);
    proposedIds.push(platformIssue);
    docs.push({
      spaceId: SPACE_ID,
      path: `/coach/platform-issues/${platformIssue}.json`,
      content: stagedChange(platformIssue, 'proposed', '2026-02-01T00:00:00.000Z'),
    });
    const { lister, fetched } = memoryLister(docs);

    const listed = await listStagedChanges(lister, ctx, proposedOnly);

    expect(listed.map((l) => l.staged.id).sort()).toEqual([...proposedIds].sort());
    expect(listed.every((l) => l.staged.status === 'proposed')).toBe(true);
    // The store drops the 600 resolved documents, so only proposed ones are read in full.
    expect(fetched).toHaveLength(proposedIds.length);
  });

  it('pages past full pages when no status is asked for', async () => {
    const docs = Array.from({ length: 650 }, (_, i) => {
      const id = uuid(i + 1);
      const status = i % 2 === 0 ? 'ratified' : 'proposed';
      return {
        spaceId: SPACE_ID,
        path: `/coach/staged/${id}.json`,
        content: stagedChange(id, status, '2026-01-01T00:00:00.000Z'),
      };
    });
    const { lister, reads } = memoryLister(docs);
    expect(await listStagedChanges(lister, ctx)).toHaveLength(650);
    // Four pages of the tenant folder, then the empty platform folder.
    expect(reads).toEqual([200, 200, 200, 50, 0]);
  });

  it('applies a further keep test after the status', async () => {
    const [kept, dropped] = [uuid(1), uuid(2)];
    const { lister } = memoryLister(
      [kept, dropped].map((id) => ({
        spaceId: SPACE_ID,
        path: `/coach/staged/${id}.json`,
        content: stagedChange(id, 'proposed', '2026-01-01T00:00:00.000Z'),
      })),
    );
    const listed = await listStagedChanges(lister, ctx, {
      statuses: ['proposed'],
      keep: (sc) => sc.id === kept,
    });
    expect(listed.map((l) => l.staged.id)).toEqual([kept]);
  });

  it('reads past a page that is exactly full', async () => {
    const docs = Array.from({ length: 400 }, (_, i) => {
      const id = uuid(i + 1);
      return {
        spaceId: SPACE_ID,
        path: `/coach/staged/${id}.json`,
        content: stagedChange(id, 'proposed', '2026-01-01T00:00:00.000Z'),
      };
    });
    const { lister } = memoryLister(docs);
    expect(await listStagedChanges(lister, ctx, proposedOnly)).toHaveLength(400);
  });

  it('skips another space, a sibling folder and a document that does not parse', async () => {
    const mine = uuid(1);
    const { lister } = memoryLister([
      {
        spaceId: SPACE_ID,
        path: `/coach/staged/${mine}.json`,
        content: stagedChange(mine, 'proposed', '2026-01-01T00:00:00.000Z'),
      },
      {
        spaceId: OTHER_SPACE_ID,
        path: `/coach/staged/${uuid(2)}.json`,
        content: stagedChange(uuid(2), 'proposed', '2026-01-01T00:00:00.000Z'),
      },
      {
        spaceId: SPACE_ID,
        path: `/coach/staged-old/${uuid(3)}.json`,
        content: stagedChange(uuid(3), 'proposed', '2026-01-01T00:00:00.000Z'),
      },
      { spaceId: SPACE_ID, path: `/coach/staged/${uuid(4)}.json`, content: '{not json' },
    ]);
    const listed = await listStagedChanges(lister, ctx, proposedOnly);
    expect(listed.map((l) => l.staged.id)).toEqual([mine]);
  });

  it('orders most recent first by proposedAt', async () => {
    const [older, newer] = [uuid(1), uuid(2)];
    const { lister } = memoryLister([
      {
        spaceId: SPACE_ID,
        path: `/coach/staged/${older}.json`,
        content: stagedChange(older, 'proposed', '2026-01-01T00:00:00.000Z'),
      },
      {
        spaceId: SPACE_ID,
        path: `/coach/staged/${newer}.json`,
        content: stagedChange(newer, 'proposed', '2026-03-01T00:00:00.000Z'),
      },
    ]);
    const listed = (await listStagedChanges(lister, ctx))
      .map((l) => l.staged)
      .sort(byProposedAtDesc);
    expect(listed.map((sc) => sc.id)).toEqual([newer, older]);
  });
});
