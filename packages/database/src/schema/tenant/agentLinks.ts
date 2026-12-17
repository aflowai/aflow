import { pgTable, uuid, boolean, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';

/**
 * One half of an agent link between two spaces of this tenant (Plan 351 D1).
 * The holding space's admin binds it, and it names one peer space. `ask` lets
 * the holding space's agents ask the peer, and `answer` lets the peer's agents
 * ask the holding space. A call is live only while the caller's half asks and
 * the peer's half answers, so each space keeps its own say.
 */
export const agentLinkHalves = pgTable(
  'agent_link_halves',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    spaceId: uuid('space_id').notNull(),
    peerSpaceId: uuid('peer_space_id').notNull(),
    ask: boolean('ask').notNull().default(true),
    answer: boolean('answer').notNull().default(true),
    /** The admin who bound it (internal UserId). */
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pairUnique: uniqueIndex('agent_link_halves_pair').on(t.spaceId, t.peerSpaceId),
    peerIdx: index('agent_link_halves_peer').on(t.peerSpaceId),
  }),
);

export type AgentLinkHalfRow = typeof agentLinkHalves.$inferSelect;
