/**
 * An unreachable mark belongs to the binding it was left on. Deleting the
 * binding, alone or with its server, drops the mark, so a binding created
 * again under the same id reads as reachable until a call to it fails.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis-mock';
import type { Redis as RedisType } from 'ioredis';
import { markMcpBindingUnreachable, readMcpUnreachable } from '@aflow/redis';
import { StreamKeys } from '@aflow/schemas';

const TENANT = 'a0000000-0000-4000-8000-000000000352';
const SPACE = '3c940000-0000-4000-8000-000000000352';

const rows = vi.hoisted(() => ({ bindings: new Map<string, string>() }));

vi.mock('@aflow/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/database')>();
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            const serverId = rows.bindings.get('planner-default');
            return serverId === undefined ? [] : [{ serverId }];
          },
        }),
      }),
    }),
    execute: async () => {
      rows.bindings.delete('planner-default');
      return [];
    },
  };
  return {
    ...actual,
    withTenantSchema: async (_db: unknown, _ctx: unknown, fn: (t: unknown) => unknown) => fn(tx),
  };
});

vi.mock('../store/connectorUninstall.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/connectorUninstall.js')>();
  return {
    ...actual,
    deleteMcpIntegration: async () => {
      const bindingIds = [...rows.bindings.keys()];
      rows.bindings.clear();
      return { bindingIds };
    },
  };
});

const { deleteMcpServerBinding, deleteMcpServerDefinition } =
  await import('../mcpIntegrationAdmin.js');

const MARK = {
  cause: 'connection_refused' as const,
  detail: 'fetch failed: connect ECONNREFUSED 10.1.2.3:443',
  at: '2026-12-16T09:00:00.000Z',
};

describe('deleting an MCP binding drops its unreachable mark', () => {
  let redis: RedisType;
  const scope = () => ({ db: {} as never, tenantId: TENANT, spaceId: SPACE, redis });

  beforeEach(async () => {
    redis = new Redis() as unknown as RedisType;
    await redis.flushall();
    rows.bindings = new Map([
      ['planner-default', 'planner'],
      ['planner-backup', 'planner'],
    ]);
    await markMcpBindingUnreachable(redis, TENANT, SPACE, 'planner-default', MARK);
    await markMcpBindingUnreachable(redis, TENANT, SPACE, 'planner-backup', MARK);
  });

  it('reads a binding created again under a deleted id as reachable', async () => {
    expect(await deleteMcpServerBinding({ ...scope(), bindingId: 'planner-default' })).toEqual({
      serverId: 'planner',
    });
    rows.bindings.set('planner-default', 'planner');

    const marks = await readMcpUnreachable(redis, TENANT, SPACE);
    expect(marks.has('planner-default')).toBe(false);
    expect(marks.has('planner-backup'), 'another binding keeps its mark').toBe(true);
    expect(await redis.get(StreamKeys.spaceContextGenKey(TENANT, SPACE))).toBe('3');
  });

  it('drops the marks of every binding deleted with its server', async () => {
    await deleteMcpServerDefinition({
      ...scope(),
      serverId: 'planner',
      actor: { actorId: null, actorKind: 'system' },
    });

    expect((await readMcpUnreachable(redis, TENANT, SPACE)).size).toBe(0);
  });
});
