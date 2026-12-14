/**
 * Agent link halves (Plan 351 D1): each space binds its own half, and a call
 * reads both halves every time it is made.
 */
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { agentLinkBindSwitches, type TenantId } from '@aflow/schemas';
import type { Database } from '../database.js';
import { createTenantContext } from '../tenant/context.js';
import { withTenantSchema } from '../tenant/queries.js';
import { agentLinkHalves, type AgentLinkHalfRow } from '../schema/tenant/agentLinks.js';
import { spaces } from '../schema/tenant/spaces.js';

/** What a link reads of a space: enough to name it, card it and run as it. */
export interface AgentLinkSpace {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  ownerId: string | null;
  createdBy: string | null;
  defaultTargetKind: 'platform-role' | 'custom-agent' | null;
  defaultTargetSystemRole: string | null;
  defaultTargetAgentId: string | null;
}

const SPACE_COLUMNS = {
  id: spaces.id,
  name: spaces.name,
  slug: spaces.slug,
  description: spaces.description,
  ownerId: spaces.ownerId,
  createdBy: spaces.createdBy,
  defaultTargetKind: spaces.defaultTargetKind,
  defaultTargetSystemRole: spaces.defaultTargetSystemRole,
  defaultTargetAgentId: spaces.defaultTargetAgentId,
};

/** One half the holding space holds, with its peer and the peer's half back. */
export interface AgentLinkHalfWithPeer {
  half: AgentLinkHalfRow;
  peer: AgentLinkSpace;
  /** The peer's half naming the holding space, or null when it has bound none. */
  peerHalf: AgentLinkHalfRow | null;
}

/**
 * Every half `spaceId` holds whose peer still exists and is not archived, with
 * the peer's half back. A half naming an archived space is left out: nobody
 * answers there.
 */
export async function listAgentLinkHalves(
  db: Database,
  tenantId: TenantId,
  spaceId: string,
): Promise<AgentLinkHalfWithPeer[]> {
  return withTenantSchema(db, createTenantContext(tenantId), async (tx) => {
    const halves = await tx
      .select()
      .from(agentLinkHalves)
      .where(eq(agentLinkHalves.spaceId, spaceId));
    if (halves.length === 0) return [];
    const peerIds = [...new Set(halves.map((h) => h.peerSpaceId))];
    const [peers, peerHalves] = await Promise.all([
      tx
        .select(SPACE_COLUMNS)
        .from(spaces)
        .where(and(inArray(spaces.id, peerIds), isNull(spaces.archivedAt))),
      tx
        .select()
        .from(agentLinkHalves)
        .where(
          and(inArray(agentLinkHalves.spaceId, peerIds), eq(agentLinkHalves.peerSpaceId, spaceId)),
        ),
    ]);
    const peerById = new Map(peers.map((p) => [p.id, p]));
    const peerHalfBySpace = new Map(peerHalves.map((h) => [h.spaceId, h]));
    const out: AgentLinkHalfWithPeer[] = [];
    for (const half of halves) {
      const peer = peerById.get(half.peerSpaceId);
      if (!peer) continue;
      out.push({ half, peer, peerHalf: peerHalfBySpace.get(half.peerSpaceId) ?? null });
    }
    return out;
  });
}

/** Both halves of a call over `halfId`, read together, with both spaces. */
export interface AgentLinkPair {
  /** The half `halfId` names. */
  half: AgentLinkHalfRow;
  /** The peer's half naming the half's holding space, or null. */
  peerHalf: AgentLinkHalfRow | null;
  holder: AgentLinkSpace;
  peer: AgentLinkSpace;
}

/**
 * The half `halfId` and the peer's half back, read in one transaction. Null
 * when the half is gone or either space is gone or archived.
 */
export async function readAgentLinkPair(
  db: Database,
  tenantId: TenantId,
  halfId: string,
): Promise<AgentLinkPair | null> {
  return withTenantSchema(db, createTenantContext(tenantId), async (tx) => {
    const [half] = await tx
      .select()
      .from(agentLinkHalves)
      .where(eq(agentLinkHalves.id, halfId))
      .limit(1);
    if (!half) return null;
    const [spaceRows, peerHalves] = await Promise.all([
      tx
        .select(SPACE_COLUMNS)
        .from(spaces)
        .where(
          and(
            or(eq(spaces.id, half.spaceId), eq(spaces.id, half.peerSpaceId)),
            isNull(spaces.archivedAt),
          ),
        ),
      tx
        .select()
        .from(agentLinkHalves)
        .where(
          and(
            eq(agentLinkHalves.spaceId, half.peerSpaceId),
            eq(agentLinkHalves.peerSpaceId, half.spaceId),
          ),
        )
        .limit(1),
    ]);
    const holder = spaceRows.find((s) => s.id === half.spaceId);
    const peer = spaceRows.find((s) => s.id === half.peerSpaceId);
    if (!holder || !peer) return null;
    return {
      half,
      peerHalf: peerHalves[0] ?? null,
      holder: holder,
      peer: peer,
    };
  });
}

/** Read one space of this tenant, archived or not, for a bind's checks. */
export async function readAgentLinkSpace(
  db: Database,
  tenantId: TenantId,
  spaceId: string,
): Promise<(AgentLinkSpace & { archived: boolean }) | null> {
  return withTenantSchema(db, createTenantContext(tenantId), async (tx) => {
    const [row] = await tx
      .select({ ...SPACE_COLUMNS, archivedAt: spaces.archivedAt })
      .from(spaces)
      .where(eq(spaces.id, spaceId))
      .limit(1);
    if (!row) return null;
    const { archivedAt, ...space } = row;
    return { ...space, archived: archivedAt !== null };
  });
}

/**
 * Bind the half `spaceId` holds naming `peerSpaceId`, or set its switches when
 * it is bound already. A first bind turns on each switch it does not name. A
 * re-bind sets only the switches it names and keeps the others as stored.
 * One space's half is written, never the peer's.
 */
export async function upsertAgentLinkHalf(
  db: Database,
  tenantId: TenantId,
  params: {
    spaceId: string;
    peerSpaceId: string;
    ask?: boolean | undefined;
    answer?: boolean | undefined;
    createdBy?: string | undefined;
  },
): Promise<AgentLinkHalfRow> {
  const switches = agentLinkBindSwitches(params);
  return withTenantSchema(db, createTenantContext(tenantId), async (tx) => {
    const [row] = await tx
      .insert(agentLinkHalves)
      .values({
        spaceId: params.spaceId,
        peerSpaceId: params.peerSpaceId,
        ...switches.create,
        ...(params.createdBy !== undefined ? { createdBy: params.createdBy } : {}),
      })
      .onConflictDoUpdate({
        target: [agentLinkHalves.spaceId, agentLinkHalves.peerSpaceId],
        set: { ...switches.update, updatedAt: new Date() },
      })
      .returning();
    if (!row) throw new Error('The link half was not written.');
    return row;
  });
}

/** Remove a half `spaceId` holds. False when it holds no half by that id. */
export async function deleteAgentLinkHalf(
  db: Database,
  tenantId: TenantId,
  spaceId: string,
  halfId: string,
): Promise<boolean> {
  return withTenantSchema(db, createTenantContext(tenantId), async (tx) => {
    const removed = await tx
      .delete(agentLinkHalves)
      .where(and(eq(agentLinkHalves.id, halfId), eq(agentLinkHalves.spaceId, spaceId)))
      .returning({ id: agentLinkHalves.id });
    return removed.length > 0;
  });
}
