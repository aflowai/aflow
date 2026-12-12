/**
 * `GET /v1/spaces/:spaceId/action-center` serialises the whole listing against
 * one schema, so one item over a ceiling must not take every card down.
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_CENTER_LIST_LIMIT,
  ACTION_CENTER_SUMMARY_MAX_CHARS,
  actionCenterIdKey,
  type ActionCenterItem,
} from '@aflow/schemas';
import type { ActionCenterAggregator } from '../services/actionCenter/aggregator.js';
import { ActionCenterResolveError } from '../services/actionCenter/types.js';
import {
  WITHHELD_LIST_MAX_ENTRIES,
  fitActionCenterItems,
} from '../services/actionCenter/responseGuard.js';

const SPACE_ID = '00000000-0000-0000-0000-000000000002';
const RUN_ID = '9d6e31bb-0000-4000-8000-000000000010';

vi.mock('../services/actionCenter/resolveActorContext.js', () => ({
  resolveActionCenterActorContext: vi.fn(async () => ({
    tenantId: 'tenant-1',
    spaceId: SPACE_ID,
    actorUserId: 'user-1',
    actorSpaceRole: 'admin',
    actorIsTenantAdmin: true,
  })),
}));

const { actionCenterRoutes } = await import('./action-center.js');

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function item(id: string, over: Partial<ActionCenterItem> = {}): ActionCenterItem {
  return {
    id,
    spaceId: SPACE_ID,
    kind: 'human_approval',
    origin: { type: 'workflow_task', runId: RUN_ID, taskId: id, pauseVersion: 1 },
    title: `Card ${id}`,
    summary: 'Approve it.',
    requestedAt: '2026-12-11T23:25:00.000Z',
    requestedBy: { kind: 'workflow', label: 'Workflow: publish-local-changes' },
    priority: 'normal',
    relatesTo: [],
    allowedActions: [],
    audience: 'anyone',
    status: 'open',
    ...over,
  };
}

async function list(items: ActionCenterItem[]) {
  await mount({ list: vi.fn(async () => items) });
  return app!.inject({ url: `/v1/spaces/${SPACE_ID}/action-center` });
}

async function mount(aggregatorFns: Record<string, unknown>): Promise<FastifyInstance> {
  app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { appContext: unknown }).appContext = { db: {}, redis: null };
  app.decorate('authenticate', async (request: FastifyRequest) => {
    (request as unknown as { authUser: { userId: string } }).authUser = { userId: 'user-1' };
    (request as unknown as { requireTenant: () => Promise<unknown> }).requireTenant = async () => ({
      tenantId: 'tenant-1',
      isAdmin: true,
    });
  });
  const aggregator = aggregatorFns as unknown as ActionCenterAggregator;
  await app.register(actionCenterRoutes, { prefix: '/v1/spaces', aggregator });
  await app.ready();
  return app;
}

const LONG_SUMMARY = 's'.repeat(ACTION_CENTER_SUMMARY_MAX_CHARS + 500);

async function resolveItem(
  current: ActionCenterItem,
  resolved: ActionCenterItem | Error,
  claimedOrigin: ActionCenterItem['origin'] = current.origin,
) {
  const resolve = vi.fn(async () => {
    if (resolved instanceof Error) throw resolved;
    return { item: resolved };
  });
  const server = await mount({ get: vi.fn(async () => current), resolve });
  const response = await server.inject({
    method: 'POST',
    url: `/v1/spaces/${SPACE_ID}/action-center/${current.id}/resolve`,
    payload: { origin: claimedOrigin, resolution: { kind: 'approve' } },
  });
  return { response, resolve };
}

describe('GET /v1/spaces/:spaceId/action-center', () => {
  it('serves an item whose summary is over the old 2000-character cap, unclamped', async () => {
    const summary = 'p'.repeat(2_703);
    const response = await list([item('approve-push', { summary }), item('other')]);

    expect(response.statusCode).toBe(200);
    const body = response.json<{ items: ActionCenterItem[]; withheld?: unknown }>();
    expect(body.items.map((i) => i.id)).toEqual(['approve-push', 'other']);
    expect(body.items[0]!.summary).toBe(summary);
    expect(body.items[0]!.clampedFields).toBeUndefined();
    expect(body.withheld).toBeUndefined();
  });

  it('cuts an item over the raised ceiling to a marked card and serves the rest', async () => {
    const response = await list([
      item('first'),
      item('too-long', { summary: 's'.repeat(ACTION_CENTER_SUMMARY_MAX_CHARS + 500) }),
      item('last'),
    ]);

    expect(response.statusCode).toBe(200);
    const body = response.json<{ items: ActionCenterItem[] }>();
    expect(body.items.map((i) => i.id)).toEqual(['first', 'too-long', 'last']);
    const cut = body.items[1]!;
    expect(cut.summary).toHaveLength(ACTION_CENTER_SUMMARY_MAX_CHARS);
    expect(cut.summary.endsWith('…')).toBe(true);
    expect(cut.clampedFields).toEqual(['summary']);
    expect(body.items[0]!.clampedFields).toBeUndefined();
  });

  it('names an item no cut can fit in withheld and serves the rest', async () => {
    const response = await list([item('kept'), item('broken', { title: '' })]);

    expect(response.statusCode).toBe(200);
    const body = response.json<{
      items: ActionCenterItem[];
      withheld: { id: string; kind: string; reason: string }[];
    }>();
    expect(body.items.map((i) => i.id)).toEqual(['kept']);
    expect(body.withheld).toEqual([
      {
        id: 'broken',
        kind: 'human_approval',
        audience: 'anyone',
        stale: false,
        reason: expect.stringContaining('title'),
      },
    ]);
  });

  it('serves a whole limit of items when a withheld item comes before the cut', async () => {
    const served = Array.from({ length: ACTION_CENTER_LIST_LIMIT + 1 }, (_, i) => item(`i-${i}`));
    const response = await list([item('broken', { title: '' }), ...served]);

    const body = response.json<{ items: ActionCenterItem[]; withheld: { id: string }[] }>();
    expect(body.items).toHaveLength(ACTION_CENTER_LIST_LIMIT);
    expect(body.items.at(-1)!.id).toBe(`i-${ACTION_CENTER_LIST_LIMIT - 1}`);
    expect(body.withheld.map((w) => w.id)).toEqual(['broken']);
  });

  it('applies a requested limit to the served items only', async () => {
    await mount({
      list: vi.fn(async () => [item('a'), item('broken', { title: '' }), item('b'), item('c')]),
    });
    const response = await app!.inject({
      url: `/v1/spaces/${SPACE_ID}/action-center?limit=2`,
    });

    const body = response.json<{ items: ActionCenterItem[]; withheld: { id: string }[] }>();
    expect(body.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(body.withheld.map((w) => w.id)).toEqual(['broken']);
  });

  it('names no withheld item past the cut', async () => {
    await mount({ list: vi.fn(async () => [item('a'), item('b'), item('broken', { title: '' })]) });
    const response = await app!.inject({
      url: `/v1/spaces/${SPACE_ID}/action-center?limit=2`,
    });

    const body = response.json<{ items: ActionCenterItem[]; withheld?: unknown }>();
    expect(body.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(body.withheld).toBeUndefined();
  });
});

describe('the identity and compare-and-set fields of an item', () => {
  it('withholds an item whose origin taskId is over its ceiling rather than cutting it', async () => {
    const longTask = item('task', {
      origin: { type: 'workflow_task', runId: RUN_ID, taskId: 't'.repeat(80), pauseVersion: 1 },
    });
    const response = await list([item('kept'), longTask]);

    const body = response.json<{
      items: ActionCenterItem[];
      withheld: { id?: string; kind: string; reason: string }[];
    }>();
    expect(body.items.map((i) => i.id)).toEqual(['kept']);
    expect(body.withheld).toEqual([
      {
        id: 'task',
        kind: 'human_approval',
        audience: 'anyone',
        stale: false,
        reason: expect.stringContaining('origin.taskId'),
      },
    ]);
  });

  it('withholds an item whose pauseToken is over its ceiling, even beside a long summary', async () => {
    const stepItem = item('step:s-1', {
      summary: LONG_SUMMARY,
      origin: {
        type: 'step',
        runId: RUN_ID,
        stepExecutionId: 's-1',
        sessionId: RUN_ID,
        pauseVersion: 1,
        pauseToken: 'p'.repeat(65),
        operationId: 'user.interaction.approve',
      },
    });
    const response = await list([stepItem]);

    const body = response.json<{ items: ActionCenterItem[]; withheld: { reason: string }[] }>();
    expect(body.items).toEqual([]);
    expect(body.withheld[0]!.reason).toContain('origin.pauseToken');
  });

  it('names a withheld item by its id key when its own id is over its ceiling', async () => {
    const response = await list([item('i'.repeat(300)), item('j'.repeat(300))]);

    const body = response.json<{
      items: ActionCenterItem[];
      withheld: { id?: string; idKey?: string }[];
    }>();
    expect(body.items).toEqual([]);
    expect(body.withheld.map((w) => w.id)).toEqual([undefined, undefined]);
    expect(body.withheld.map((w) => w.idKey)).toEqual([
      actionCenterIdKey('i'.repeat(300)),
      actionCenterIdKey('j'.repeat(300)),
    ]);
    expect(actionCenterIdKey('i'.repeat(300))).not.toBe(actionCenterIdKey('j'.repeat(300)));
  });

  it('withholds an item whose id or kind is missing or not a string, with what identity it has', async () => {
    const noId = { ...item('x'), id: undefined } as unknown as ActionCenterItem;
    const numericKind = { ...item('numeric-kind'), kind: 7 } as unknown as ActionCenterItem;
    const bare = { title: 'Neither' } as unknown as ActionCenterItem;
    const response = await list([item('kept'), noId, numericKind, bare]);

    expect(response.statusCode).toBe(200);
    const body = response.json<{
      items: ActionCenterItem[];
      withheld: { id?: string; idKey?: string; kind?: string; reason: string }[];
    }>();
    expect(body.items.map((i) => i.id)).toEqual(['kept']);
    expect(body.withheld).toEqual([
      {
        kind: 'human_approval',
        audience: 'anyone',
        stale: false,
        reason: expect.stringContaining('id'),
      },
      {
        id: 'numeric-kind',
        audience: 'anyone',
        stale: false,
        reason: expect.stringContaining('kind'),
      },
      { stale: false, reason: expect.any(String) },
    ]);
  });

  it('carries the audience and staleness of a withheld item, and leaves out what it cannot read', async () => {
    const theirs = item('theirs', { title: '', audience: 'someone_else' });
    const ended = item('ended', { title: '', stale: { reason: 'The run was cancelled.' } });
    const oddAudience = { ...item('odd', { title: '' }), audience: 'everyone' };
    const oddStale = { ...item('odd-stale', { title: '' }), stale: 'yes' };
    const response = await list([
      theirs,
      ended,
      oddAudience as unknown as ActionCenterItem,
      oddStale as unknown as ActionCenterItem,
    ]);

    const body = response.json<{
      withheld: { id: string; audience?: string; stale?: boolean }[];
    }>();
    expect(body.withheld.map(({ id, audience, stale }) => ({ id, audience, stale }))).toEqual([
      { id: 'theirs', audience: 'someone_else', stale: false },
      { id: 'ended', audience: 'anyone', stale: true },
      { id: 'odd', audience: undefined, stale: false },
      { id: 'odd-stale', audience: 'anyone', stale: undefined },
    ]);
  });

  it('withholds an item the guard cannot read instead of failing the listing', async () => {
    const unreadable = item('unreadable');
    Object.defineProperty(unreadable, 'summary', {
      enumerable: true,
      get() {
        throw new Error('summary read failed');
      },
    });
    const response = await list([item('kept'), unreadable]);

    expect(response.statusCode).toBe(200);
    const body = response.json<{ items: ActionCenterItem[]; withheld: unknown[] }>();
    expect(body.items.map((i) => i.id)).toEqual(['kept']);
    expect(body.withheld).toEqual([
      {
        id: 'unreadable',
        kind: 'human_approval',
        audience: 'anyone',
        stale: false,
        reason: expect.stringContaining('summary read failed'),
      },
    ]);
  });

  it('names at most a bounded number of withheld items and counts the rest', async () => {
    const broken = Array.from({ length: WITHHELD_LIST_MAX_ENTRIES + 30 }, (_, i) =>
      item(`broken-${i}`, { title: '' }),
    );
    const response = await list([...broken, item('kept')]);

    expect(response.statusCode).toBe(200);
    const body = response.json<{
      items: ActionCenterItem[];
      withheld: { id: string }[];
      withheldOmitted: number;
    }>();
    expect(body.items.map((i) => i.id)).toEqual(['kept']);
    expect(body.withheld).toHaveLength(WITHHELD_LIST_MAX_ENTRIES);
    expect(body.withheld.at(-1)!.id).toBe(`broken-${WITHHELD_LIST_MAX_ENTRIES - 1}`);
    expect(body.withheldOmitted).toBe(30);
  });

  it('sends no omitted count when every withheld item is named', async () => {
    const response = await list([item('kept'), item('broken', { title: '' })]);

    const body = response.json<{ withheld: unknown[]; withheldOmitted?: number }>();
    expect(body.withheld).toHaveLength(1);
    expect(body.withheldOmitted).toBeUndefined();
  });
});

describe('fitActionCenterItems withheld bound', () => {
  it('stops naming withheld items once their reasons pass the character budget', () => {
    const broken = [item('a', { title: '' }), item('b', { title: '' }), item('c', { title: '' })];
    const one = fitActionCenterItems([broken[0]!]).withheld[0]!.reason.length;

    const fitted = fitActionCenterItems([...broken, item('kept')], Number.POSITIVE_INFINITY, {
      entries: 10,
      reasonChars: one * 2 + 1,
    });

    expect(fitted.items.map((i) => i.id)).toEqual(['kept']);
    expect(fitted.withheld.map((w) => w.id)).toEqual(['a', 'b']);
    expect(fitted.withheldOmitted).toBe(1);
  });

  it('counts no withheld item past the served cut', () => {
    const fitted = fitActionCenterItems(
      [item('a', { title: '' }), item('b'), item('c', { title: '' })],
      1,
      { entries: 0, reasonChars: 0 },
    );

    expect(fitted.items.map((i) => i.id)).toEqual(['b']);
    expect(fitted.withheld).toEqual([]);
    expect(fitted.withheldOmitted).toBe(1);
  });
});

describe('GET /v1/spaces/:spaceId/action-center/:itemId', () => {
  it('serves an item over a display ceiling as the same marked card the listing serves', async () => {
    const server = await mount({ get: vi.fn(async () => item('long', { summary: LONG_SUMMARY })) });
    const response = await server.inject({ url: `/v1/spaces/${SPACE_ID}/action-center/long` });

    expect(response.statusCode).toBe(200);
    const body = response.json<ActionCenterItem>();
    expect(body.summary).toHaveLength(ACTION_CENTER_SUMMARY_MAX_CHARS);
    expect(body.clampedFields).toEqual(['summary']);
  });

  it('answers 422 with the reason for an item no cut can fit', async () => {
    const server = await mount({ get: vi.fn(async () => item('broken', { title: '' })) });
    const response = await server.inject({ url: `/v1/spaces/${SPACE_ID}/action-center/broken` });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      error: 'ACTION_CENTER_ITEM_WITHHELD',
      detail: expect.stringContaining('title'),
    });
  });
});

describe('POST /v1/spaces/:spaceId/action-center/:itemId/resolve', () => {
  it('commits the decision once and answers with the marked card', async () => {
    const long = item('long', { summary: LONG_SUMMARY });
    const { response, resolve } = await resolveItem(long, { ...long, status: 'resolved' });

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(response.statusCode).toBe(200);
    const body = response.json<{ item: ActionCenterItem }>();
    expect(body.item.clampedFields).toEqual(['summary']);
    expect(body.item.status).toBe('resolved');
  });

  it('commits the decision once and names the resolved item it cannot carry', async () => {
    const current = item('broken');
    const { response, resolve } = await resolveItem(current, { ...current, title: '' });

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(response.statusCode).toBe(200);
    const body = response.json<{ item?: unknown; withheld: { id: string; reason: string } }>();
    expect(body.item).toBeUndefined();
    expect(body.withheld).toMatchObject({ id: 'broken', reason: expect.stringContaining('title') });
  });

  it('sends the marked card as latestItem on a compare-and-set mismatch', async () => {
    const long = item('long', { summary: LONG_SUMMARY });
    const stale = {
      type: 'workflow_task' as const,
      runId: RUN_ID,
      taskId: 'long',
      pauseVersion: 0,
    };
    const { response, resolve } = await resolveItem(long, long, stale);

    expect(resolve).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(409);
    const body = response.json<{ latestItem: ActionCenterItem }>();
    expect(body.latestItem.clampedFields).toEqual(['summary']);
  });

  it('sends the marked card as latestItem when the source reports the item stale', async () => {
    const long = item('long', { summary: LONG_SUMMARY });
    const sourceItem = { ...long, resolverAuthority: { kind: 'space' as const } };
    const error = new ActionCenterResolveError(
      'STALE_ACTION_CENTER_ITEM',
      'Moved on.',
      'stale_target',
      undefined,
      sourceItem,
    );
    const { response } = await resolveItem(long, error);

    expect(response.statusCode).toBe(409);
    const body = response.json<{ latestItem: ActionCenterItem }>();
    expect(body.latestItem.clampedFields).toEqual(['summary']);
  });
});
