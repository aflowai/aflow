/**
 * `GET /v1/spaces/:spaceId/action-center` serialises the whole listing against
 * one schema, so one item over a ceiling must not take every card down.
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_CENTER_SUMMARY_MAX_CHARS, type ActionCenterItem } from '@aflow/schemas';
import type { ActionCenterAggregator } from '../services/actionCenter/aggregator.js';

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
  const aggregator = { list: vi.fn(async () => items) } as unknown as ActionCenterAggregator;
  await app.register(actionCenterRoutes, { prefix: '/v1/spaces', aggregator });
  await app.ready();
  return app.inject({ url: `/v1/spaces/${SPACE_ID}/action-center` });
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
      { id: 'broken', kind: 'human_approval', reason: expect.stringContaining('title') },
    ]);
  });
});
