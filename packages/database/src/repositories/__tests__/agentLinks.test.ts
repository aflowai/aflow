/**
 * Plan 351 D1 — a re-bind sets only the switches its body names. An admin who
 * switched `answer` off and later re-binds with `ask: false` alone keeps the
 * space closed to the peer's questions. A first bind turns both switches on.
 *
 * The insert runs against an in-memory table that applies `ON CONFLICT DO
 * UPDATE` as Postgres does: the row's stored columns, with `set` laid over them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown> & { spaceId: string; peerSpaceId: string };
const table = new Map<string, Row>();

vi.mock('../../tenant/queries.js', () => ({
  withTenantSchema: (_db: unknown, _ctx: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      insert: () => ({
        values: (values: Row) => ({
          onConflictDoUpdate: ({ set }: { set: Record<string, unknown> }) => ({
            returning: () => {
              const key = `${values.spaceId}:${values.peerSpaceId}`;
              const stored = table.get(key);
              const row = stored ? { ...stored, ...set } : { id: key, ...values };
              table.set(key, row);
              return Promise.resolve([row]);
            },
          }),
        }),
      }),
    }),
}));

import { upsertAgentLinkHalf } from '../agentLinks.js';

const TENANT = 'a0000000-0000-0000-0000-000000000001' as never;
const TJ = '11111111-1111-4111-8111-111111111111';
const FC = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  table.clear();
});

describe('upsertAgentLinkHalf', () => {
  it('turns both switches on for a first bind that names neither', async () => {
    const row = await upsertAgentLinkHalf({} as never, TENANT, { spaceId: TJ, peerSpaceId: FC });
    expect(row).toMatchObject({ ask: true, answer: true });
  });

  it('keeps answer off when a re-bind names only ask', async () => {
    await upsertAgentLinkHalf({} as never, TENANT, { spaceId: TJ, peerSpaceId: FC });
    await upsertAgentLinkHalf({} as never, TENANT, {
      spaceId: TJ,
      peerSpaceId: FC,
      answer: false,
    });

    const row = await upsertAgentLinkHalf({} as never, TENANT, {
      spaceId: TJ,
      peerSpaceId: FC,
      ask: false,
    });

    expect(row).toMatchObject({ ask: false, answer: false });
  });

  it('leaves both switches as stored when a re-bind names neither', async () => {
    await upsertAgentLinkHalf({} as never, TENANT, {
      spaceId: TJ,
      peerSpaceId: FC,
      ask: false,
      answer: false,
    });

    const row = await upsertAgentLinkHalf({} as never, TENANT, { spaceId: TJ, peerSpaceId: FC });

    expect(row).toMatchObject({ ask: false, answer: false });
  });
});
