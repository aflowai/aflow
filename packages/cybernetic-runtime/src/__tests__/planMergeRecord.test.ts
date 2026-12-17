/**
 * A merge of a publication's pull request is one line on the note of the node
 * the publication serves, written alike by the shepherd pass that merged it
 * and by the resident close GitHub attests it on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import type { PlanNode } from '@aflow/schemas';
import {
  createPlanNode,
  linkPlanNode,
  updatePlanNode,
  type PlanWriteContext,
} from '../plan/operations.js';
import { planNodeMergeLine, type PlanNodeMerge } from '../plan/mergeLine.js';
import { appendPlanNodeMerge, PLAN_NODE_MERGE_APPEND_ATTEMPTS } from '../plan/mergeRecord.js';
import { InMemoryPlanNodeStore } from './planStoreFake.js';

vi.mock('../logger.js', () => ({ logCyberneticError: vi.fn() }));

const TENANT = 'a0000000-0000-4000-8000-000000000361';
const SPACE = '5e1d0000-0000-4000-8000-000000000361';
const PR = 'https://github.com/aflowai/aflow/pull/512';
const SQUASH = '3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f';
const PUBLICATION = '0b7c1d2e-3f40-4a51-8b62-7c83d94ea5f6';
const SHEPHERD = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

const MERGE: PlanNodeMerge = {
  pullRequestNumber: 512,
  mergedAt: new Date('2026-12-17T10:42:07.318Z'),
  squashSha: SQUASH,
  publicationRunId: PUBLICATION,
  shepherdRunId: SHEPHERD,
};
const LINE = `PR 512 MERGED 2026-12-17T10:42:07Z (squash ${SQUASH}, publication ${PUBLICATION}, shepherd ${SHEPHERD})`;

let store: InMemoryPlanNodeStore;
let redis: RedisType;

function session(): PlanWriteContext {
  return {
    store,
    redis,
    tenantId: TENANT,
    spaceId: SPACE,
    createdBy: 'operator',
    actorKind: 'human',
  };
}

function wake(merge: Omit<PlanNodeMerge, 'shepherdRunId'>): PlanWriteContext {
  return {
    ...session(),
    actorKind: 'agent',
    resident: true,
    readMergedPullRequest: () =>
      Promise.resolve({
        merged: true,
        reason: 'The merge delivers the recorded commit or branch.',
        evidence: '',
        merge,
      }),
  };
}

async function created(note?: string): Promise<PlanNode> {
  const result = await createPlanNode(session(), {
    kind: 'execute',
    title: 'Record a shepherd merge on the plan node',
    goal: 'The node says which merge delivered it.',
    criteria: 'One merge line on the note.',
    ...(note !== undefined ? { note } : {}),
  });
  if (!result.ok) throw new Error(result.message);
  return result.node;
}

async function current(nodeId: string): Promise<PlanNode> {
  const node = await store.find(SPACE, nodeId);
  if (!node) throw new Error(`no node ${nodeId}`);
  return node;
}

beforeEach(async () => {
  store = new InMemoryPlanNodeStore();
  redis = new Redis() as unknown as RedisType;
  await redis.flushall();
});

describe('planNodeMergeLine', () => {
  it('names the pull request, the second it merged, the squash, the publication and the shepherd pass', () => {
    expect(planNodeMergeLine(MERGE)).toBe(LINE);
  });
});

describe('appendPlanNodeMerge', () => {
  it('appends the line below the note as it stands, keeping its earlier content', async () => {
    const node = await created('Commissioned from the plan.\nReviewed clean.');
    expect(await appendPlanNodeMerge(session(), node.nodeId, MERGE)).toEqual({
      outcome: 'appended',
      revision: node.revision + 1,
    });
    expect((await current(node.nodeId)).note).toBe(
      `Commissioned from the plan.\nReviewed clean.\n${LINE}`,
    );
  });

  it('reads the node again when another writer moves its revision, and keeps what that writer wrote', async () => {
    const node = await created('Commissioned from the plan.');
    const write = store.updateAtRevision.bind(store);
    let raced = false;
    store.updateAtRevision = async (spaceId, nodeId, expectedRevision, patch) => {
      if (!raced) {
        raced = true;
        await write(spaceId, nodeId, expectedRevision, {
          note: 'Commissioned from the plan.\nThe operator wrote meanwhile.',
        });
      }
      return write(spaceId, nodeId, expectedRevision, patch);
    };

    expect(await appendPlanNodeMerge(session(), node.nodeId, MERGE)).toMatchObject({
      outcome: 'appended',
    });
    expect((await current(node.nodeId)).note).toBe(
      `Commissioned from the plan.\nThe operator wrote meanwhile.\n${LINE}`,
    );
  });

  it('gives up as stale once the revision has moved under every attempt', async () => {
    const node = await created();
    const write = store.updateAtRevision.bind(store);
    store.updateAtRevision = async (spaceId, nodeId, expectedRevision, patch) => {
      await write(spaceId, nodeId, expectedRevision, {
        goal: `moved at ${String(expectedRevision)}`,
      });
      return write(spaceId, nodeId, expectedRevision, patch);
    };
    expect(await appendPlanNodeMerge(session(), node.nodeId, MERGE)).toEqual({
      outcome: 'stale',
      attempts: PLAN_NODE_MERGE_APPEND_ATTEMPTS,
    });
    expect((await current(node.nodeId)).note).toBeUndefined();
  });

  it('writes nothing where the note already records the merge of that pull request', async () => {
    const node = await created();
    await appendPlanNodeMerge(session(), node.nodeId, MERGE);
    const once = await current(node.nodeId);
    expect(await appendPlanNodeMerge(session(), node.nodeId, MERGE)).toEqual({
      outcome: 'recorded',
    });
    expect(await current(node.nodeId)).toEqual(once);
  });
});

describe('the resident close GitHub attests', () => {
  it('appends the same line, through the same helper, in the write that closes the node', async () => {
    const node = await created('Commissioned from the plan.');
    await linkPlanNode(session(), { nodeId: node.nodeId, kind: 'pull_request', ref: PR });
    const { shepherdRunId: _pass, ...attested } = MERGE;
    const closed = await updatePlanNode(wake(attested), {
      nodeId: node.nodeId,
      expectedRevision: (await current(node.nodeId)).revision,
      status: 'done',
      outcome: 'Met by the merge.',
    });
    expect(closed).toMatchObject({ ok: true, node: { status: 'done' } });
    expect((await current(node.nodeId)).note).toBe(
      `Commissioned from the plan.\n${planNodeMergeLine(attested)}`,
    );
  });

  it('keeps the shepherd pass line where the pass recorded the merge first', async () => {
    const node = await created('Commissioned from the plan.');
    await linkPlanNode(session(), { nodeId: node.nodeId, kind: 'pull_request', ref: PR });
    await appendPlanNodeMerge(session(), node.nodeId, MERGE);
    const { shepherdRunId: _pass, ...attested } = MERGE;
    await updatePlanNode(wake(attested), {
      nodeId: node.nodeId,
      expectedRevision: (await current(node.nodeId)).revision,
      status: 'done',
      outcome: 'Met by the merge.',
    });
    expect(await current(node.nodeId)).toMatchObject({
      status: 'done',
      note: `Commissioned from the plan.\n${LINE}`,
    });
  });
});
