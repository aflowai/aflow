/**
 * A run serving a plan node leaves its record on the node as it ends (Plan
 * 322 D5): the run, and the pull request its promoted output names — through
 * the engine's `linkEndedRun`, with only the run's result and the store faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import { RUN_PULL_REQUEST_URL_OUTPUT, type PlanNode, type PlanNodeLink } from '@aflow/schemas';
import type { NewPlanNodeLink, WorkflowRunDetail } from '@aflow/cybernetic-runtime';

const NODE_ID = '7b0c4b52-58a4-4c39-9a51-0d3f3c0b8a11';
const SPACE = '00000000-0000-0000-0000-000000000002';
const TENANT = 'a0000000-0000-0000-0000-000000000001';
const PR = 'https://github.com/aflowai/aflow/pull/82';

/** `plan_node_links` for one node: keyed by kind and ref, as its primary key is. */
const links: PlanNodeLink[] = [];
/** The one node's row, written only at its revision, as `updateAtRevision` is. */
let node: PlanNode;
const mockBuildWorkflowRunResult = vi.fn();
const mockLoadTaskOutputs = vi.fn();
const mockLoadRunById = vi.fn();

vi.mock('@aflow/cybernetic-runtime', async () => {
  const actual = await vi.importActual<typeof import('@aflow/cybernetic-runtime')>(
    '@aflow/cybernetic-runtime',
  );
  return {
    ...actual,
    buildWorkflowRunResult: (...a: unknown[]) => mockBuildWorkflowRunResult(...a),
    loadTaskOutputs: (...a: unknown[]) => mockLoadTaskOutputs(...a),
    loadRunById: (...a: unknown[]) => mockLoadRunById(...a),
    createPlanNodeStore: () => ({
      find: (spaceId: string, nodeId: string) =>
        Promise.resolve(spaceId === SPACE && nodeId === NODE_ID ? structuredClone(node) : null),
      updateAtRevision: (
        spaceId: string,
        nodeId: string,
        expectedRevision: number,
        patch: { note?: string | null },
      ) => {
        if (spaceId !== SPACE || nodeId !== NODE_ID || node.revision !== expectedRevision) {
          return Promise.resolve(null);
        }
        const { note: _was, ...rest } = node;
        node = {
          ...rest,
          ...(typeof patch.note === 'string' ? { note: patch.note } : {}),
          revision: node.revision + 1,
        };
        return Promise.resolve(structuredClone(node));
      },
      insertLink: (spaceId: string, link: NewPlanNodeLink) => {
        if (spaceId !== SPACE || link.nodeId !== NODE_ID) {
          return Promise.resolve({ outcome: 'node_not_found' });
        }
        const held = links.find((l) => l.kind === link.kind && l.ref === link.ref);
        if (held) return Promise.resolve({ outcome: 'exists', link: held });
        const inserted = {
          nodeId: link.nodeId,
          kind: link.kind,
          ref: link.ref,
          ...(link.label !== null ? { label: link.label } : {}),
          createdAt: '2026-10-05T10:00:00.000Z',
        };
        links.push(inserted);
        return Promise.resolve({ outcome: 'inserted', link: inserted, revision: 1 });
      },
    }),
  };
});

const { linkEndedRunToPlanNode, recordShepherdMergeOnPlanNode } =
  await import('../harness/planLinks.js');

let redis: RedisType;

function deps() {
  return { db: {} as never, redis, payloadStore: {} as never };
}

function endedRun(over: Partial<WorkflowRunDetail> = {}): WorkflowRunDetail {
  return {
    id: 'row-1',
    spaceId: SPACE,
    workflowSlug: 'publish-local-changes',
    runId: '0b7c1d2e-3f40-4a51-8b62-7c83d94ea5f6',
    sessionId: null,
    status: 'running',
    workflowRevision: 21,
    startedAt: new Date('2026-10-05T09:00:00.000Z'),
    completedAt: null,
    totalCostCents: null,
    totalTokens: null,
    pausedReason: null,
    pausedPayloadRef: null,
    pauseVersion: 1,
    resumeAttemptCount: 1,
    cancelledBy: null,
    cancelReason: null,
    learningCount: 0,
    score: null,
    evalBatchId: null,
    planNodeId: NODE_ID,
    evaluationJson: null,
    failureJson: null,
    learningsJson: null,
    schedulerCursorAt: null,
    metadata: {},
    tasks: [],
    ...over,
  };
}

beforeEach(async () => {
  links.length = 0;
  node = {
    nodeId: NODE_ID,
    spaceId: SPACE,
    parentId: null,
    position: 0,
    kind: 'execute',
    title: 'Record a shepherd merge on the plan node',
    status: 'active',
    note: 'Commissioned from the plan.',
    revision: 4,
    createdAt: '2026-12-17T09:00:00.000Z',
    updatedAt: '2026-12-17T09:00:00.000Z',
  } as PlanNode;
  mockBuildWorkflowRunResult.mockReset();
  mockLoadTaskOutputs.mockReset();
  mockLoadRunById.mockReset();
  redis = new Redis() as unknown as RedisType;
  await redis.flushall();
});

describe('linkEndedRunToPlanNode', () => {
  it('leaves a publication started for a node, and the pull request it opened, linked to the node', async () => {
    mockBuildWorkflowRunResult.mockResolvedValue({
      output: { [RUN_PULL_REQUEST_URL_OUTPUT]: PR, prNumber: 82 },
    });

    await linkEndedRunToPlanNode(deps(), TENANT, endedRun(), 'completed');

    expect(links.map((l) => [l.kind, l.ref])).toEqual([
      ['run', '0b7c1d2e-3f40-4a51-8b62-7c83d94ea5f6'],
      ['pull_request', PR],
    ]);
    expect(links[0]?.label).toBe('publish-local-changes completed');
  });

  it('links a commission, which opens no pull request, as the run alone', async () => {
    mockBuildWorkflowRunResult.mockResolvedValue({ output: { patchRef: 'gs://b/p' } });
    await linkEndedRunToPlanNode(
      deps(),
      TENANT,
      endedRun({ workflowSlug: 'commission-change' }),
      'completed',
    );
    expect(links.map((l) => [l.kind, l.label])).toEqual([['run', 'commission-change completed']]);
  });

  it('takes no pull request from an output that is not a URL', async () => {
    mockBuildWorkflowRunResult.mockResolvedValue({ output: { [RUN_PULL_REQUEST_URL_OUTPUT]: 82 } });
    await linkEndedRunToPlanNode(deps(), TENANT, endedRun(), 'failed');
    expect(links.map((l) => l.kind)).toEqual(['run']);
  });

  it('does nothing for a run that serves no node', async () => {
    const { planNodeId: _served, ...servesNone } = endedRun();
    await linkEndedRunToPlanNode(deps(), TENANT, servesNone, 'completed');
    expect(mockBuildWorkflowRunResult).not.toHaveBeenCalled();
    expect(links).toHaveLength(0);
  });
});

describe('recordShepherdMergeOnPlanNode', () => {
  const PASS = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
  const PUBLICATION = '0b7c1d2e-3f40-4a51-8b62-7c83d94ea5f6';
  const SQUASH = '3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f';
  const MERGED_AT = new Date('2026-12-17T10:42:07.318Z');
  const LINE = `PR 82 MERGED 2026-12-17T10:42:07Z (squash ${SQUASH}, publication ${PUBLICATION}, shepherd ${PASS})`;

  /** A pass's task outputs as `loadTaskOutputs` decodes them: read the pull request, found its publication, merged. */
  function passOutputs(over: Record<string, Record<string, unknown>> = {}) {
    return new Map<string, Record<string, unknown>>(
      Object.entries({
        'read-pr': { statusCode: 200, data: { number: 82, headSha: 'f'.repeat(40) } },
        'read-publication': { runs: [{ id: PUBLICATION }] },
        merge: { statusCode: 200, data: { sha: SQUASH, merged: true } },
        'record-merge': { decision: 'merged', reason: 'GitHub merged the pull request by squash.' },
        ...over,
      }),
    );
  }

  function shepherdPass(): WorkflowRunDetail {
    const { planNodeId: _none, ...pass } = endedRun({
      workflowSlug: 'local-pr-shepherd',
      runId: PASS,
      tasks: [
        { taskId: 'merge', completedAt: MERGED_AT },
        { taskId: 'merge-again', completedAt: MERGED_AT },
      ] as WorkflowRunDetail['tasks'],
    });
    return pass;
  }

  it("appends the merge line to the note of the node the pass's publication serves", async () => {
    mockLoadTaskOutputs.mockResolvedValue(passOutputs());
    mockLoadRunById.mockResolvedValue(endedRun({ runId: PUBLICATION, status: 'completed' }));

    expect(await recordShepherdMergeOnPlanNode(deps(), TENANT, shepherdPass())).toEqual({
      outcome: 'appended',
      revision: 5,
      publicationRun: 'linked',
    });
    expect(mockLoadRunById).toHaveBeenCalledWith(expect.anything(), TENANT, SPACE, PUBLICATION);
    expect(node.note).toBe(`Commissioned from the plan.\n${LINE}`);
    expect(links).toEqual([
      expect.objectContaining({
        nodeId: NODE_ID,
        kind: 'run',
        ref: PUBLICATION,
        label: 'publish-local-changes completed',
      }),
    ]);
  });

  it('links the publication run where the note already holds the merge line', async () => {
    node = { ...node, note: `Commissioned from the plan.\n${LINE}` };
    mockLoadTaskOutputs.mockResolvedValue(passOutputs());
    mockLoadRunById.mockResolvedValue(endedRun({ runId: PUBLICATION, status: 'completed' }));

    expect(await recordShepherdMergeOnPlanNode(deps(), TENANT, shepherdPass())).toEqual({
      outcome: 'recorded',
      publicationRun: 'linked',
    });
    expect(links).toEqual([expect.objectContaining({ kind: 'run', ref: PUBLICATION })]);
  });

  it('leaves a publication run already linked as it stands', async () => {
    mockLoadTaskOutputs.mockResolvedValue(passOutputs());
    mockLoadRunById.mockResolvedValue(endedRun({ runId: PUBLICATION, status: 'completed' }));
    await linkEndedRunToPlanNode(
      deps(),
      TENANT,
      endedRun({ runId: PUBLICATION, status: 'completed' }),
      'completed',
    );

    expect(await recordShepherdMergeOnPlanNode(deps(), TENANT, shepherdPass())).toMatchObject({
      outcome: 'appended',
      publicationRun: 'already_linked',
    });
    expect(links.filter((l) => l.ref === PUBLICATION)).toHaveLength(1);
  });

  it('names the re-attempt that merged where the base moved under the first request', async () => {
    mockLoadTaskOutputs.mockResolvedValue(
      passOutputs({
        merge: { statusCode: 405, data: { message: 'Base branch was modified.' } },
        'merge-again': { statusCode: 200, data: { sha: SQUASH, merged: true } },
        'read-publication': { runs: [] },
        'read-merged-publication': { runs: [{ id: PUBLICATION }] },
      }),
    );
    mockLoadRunById.mockResolvedValue(endedRun({ runId: PUBLICATION, status: 'completed' }));
    await recordShepherdMergeOnPlanNode(deps(), TENANT, shepherdPass());
    expect(node.note).toContain(`PR 82 MERGED `);
    expect(node.note).toContain(`(squash ${SQUASH}, publication ${PUBLICATION}, shepherd ${PASS})`);
  });

  it('writes nothing where the publication serves no node', async () => {
    const before = structuredClone(node);
    mockLoadTaskOutputs.mockResolvedValue(passOutputs());
    const { planNodeId: _served, ...servesNone } = endedRun({ runId: PUBLICATION });
    mockLoadRunById.mockResolvedValue(servesNone);

    expect(await recordShepherdMergeOnPlanNode(deps(), TENANT, shepherdPass())).toBe(
      'publication_serves_no_node',
    );
    expect(node).toEqual(before);
  });

  it('writes nothing where the pass found no publication', async () => {
    const before = structuredClone(node);
    mockLoadTaskOutputs.mockResolvedValue(passOutputs({ 'read-publication': { runs: [] } }));
    expect(await recordShepherdMergeOnPlanNode(deps(), TENANT, shepherdPass())).toBe(
      'no_publication',
    );
    expect(mockLoadRunById).not.toHaveBeenCalled();
    expect(node).toEqual(before);
  });

  it.each([
    ['declined', { 'record-merge': { decision: 'merge_declined' } }],
    ['refused', { 'record-merge': { decision: 'merge_refused' } }],
    ['handed back', { 'record-merge': { decision: 'merge' } }],
  ])('writes nothing for a pass whose merge was %s', async (_label, over) => {
    const before = structuredClone(node);
    mockLoadTaskOutputs.mockResolvedValue(passOutputs(over));
    expect(await recordShepherdMergeOnPlanNode(deps(), TENANT, shepherdPass())).toBe(
      'not_a_shepherd_merge',
    );
    expect(node).toEqual(before);
  });

  it('reads nothing for a run that is not a shepherd pass', async () => {
    expect(await recordShepherdMergeOnPlanNode(deps(), TENANT, endedRun())).toBe(
      'not_a_shepherd_merge',
    );
    expect(mockLoadTaskOutputs).not.toHaveBeenCalled();
  });
});
