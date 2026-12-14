import {
  AGENT_LINK_ASK_OPERATION_ID,
  agentLinkHalfIdOf,
  agentLinkLiveness,
  agentLinkToolSpec,
  buildVirtualToolSpec,
  type AgentToolSpec,
  type IntegrationToolDescriptor,
  type TenantId,
} from '@aflow/schemas';
import type { AgentLinkHalfWithPeer } from '@aflow/database';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

/**
 * The one tool of a live link, from the descriptor `readIntegrations` gives.
 * Promotion prices it against the schema budget. It is never cached: the turn
 * builds each link's spec afresh from the peer's row (D3).
 */
export function buildAgentLinkToolSpec(desc: IntegrationToolDescriptor): AgentToolSpec {
  return buildVirtualToolSpec({
    operationId: desc.toolId,
    stepType: 'agent',
    name: desc.name,
    description: desc.description,
    inputSchema: desc.inputSchema,
    source: 'discovered',
    lowering: 'agent_link',
    callName: desc.callName,
  });
}

/** This turn's link tools, split by the tier that holds them (Plan 351 D2). */
export interface AgentLinkTurnSpecs {
  /** Links the operator pinned, on the surface every turn. */
  pinned: AgentToolSpec[];
  /** Links the agent promoted, admitted with the other promoted tools. */
  promoted: AgentToolSpec[];
}

/**
 * The link tools a turn carries, each carded from the peer space's row as it
 * reads now. No card is cached between turns, so an edit to the peer's
 * description shows on the next turn (D3). A link that is no longer live
 * drops off the surface. One read covers every link of the space.
 */
export async function resolveAgentLinkToolSpecs(args: {
  tenantId: string;
  spaceId: string | undefined;
  pinnedHalfIds: ReadonlySet<string>;
  promotedToolIds: readonly string[];
}): Promise<AgentLinkTurnSpecs> {
  const promotedHalfIds = new Set(
    args.promotedToolIds.map(agentLinkHalfIdOf).filter((id): id is string => id !== null),
  );
  if (args.spaceId === undefined || (args.pinnedHalfIds.size === 0 && promotedHalfIds.size === 0))
    return { pinned: [], promoted: [] };

  let halves: AgentLinkHalfWithPeer[];
  try {
    const { getDatabase, listAgentLinkHalves } = await import('@aflow/database');
    halves = await listAgentLinkHalves(getDatabase(), args.tenantId as TenantId, args.spaceId);
  } catch (err) {
    getOrchestratorLogger().warn(
      `[agentLinkTools] link halves unreadable: ${String(err)} — no link tool this turn.`,
    );
    return { pinned: [], promoted: [] };
  }

  const turn: AgentLinkTurnSpecs = { pinned: [], promoted: [] };
  for (const { half, peer, peerHalf } of halves) {
    const pinned = args.pinnedHalfIds.has(half.id);
    const promoted = promotedHalfIds.has(half.id);
    if (!pinned && !promoted) continue;
    if (!agentLinkLiveness(half, peerHalf).live) continue;
    const spec = agentLinkToolSpec(half.id, peer);
    // A link both pinned and promoted sits in both lists. The surface skips the
    // promoted copy while the pinned one holds, and keeps it if the cap drops that.
    if (pinned) turn.pinned.push(spec);
    if (promoted) turn.promoted.push(spec);
  }
  return turn;
}

export { AGENT_LINK_ASK_OPERATION_ID };
