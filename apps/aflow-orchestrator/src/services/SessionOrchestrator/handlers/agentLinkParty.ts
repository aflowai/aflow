/**
 * The two sides of an agent link as a chat names them (Plan 351 P7). Each side
 * takes the name the chat shows for its agent in its own space: a platform
 * role reads its role label, never its flow's name. The Helmsman's flow is
 * named "Workspace Agent", and no chat shows that name.
 */
import {
  agentLinkPartyLabel,
  platformRoleLabel,
  type AgentLinkParty,
  type PersistentAgentTarget,
  type SessionAgentTarget,
  type TenantId,
} from '@aflow/schemas';
import { loadAgentTargetDefinition, type AgentLinkSpace, type Database } from '@aflow/database';

/** The space's default agent answers: the Helmsman unless the space names another. */
export function agentLinkTargetOf(peer: AgentLinkSpace): PersistentAgentTarget {
  if (peer.defaultTargetKind === 'custom-agent' && peer.defaultTargetAgentId) {
    return { kind: 'custom-agent', agentId: peer.defaultTargetAgentId } as PersistentAgentTarget;
  }
  return {
    kind: 'platform-role',
    systemRole: peer.defaultTargetSystemRole ?? 'helmsman',
  } as PersistentAgentTarget;
}

/** The answering agent's version, and its name as the chat of its own space shows it. */
export async function resolveAgentLinkTarget(
  db: Database,
  tenantId: TenantId,
  target: PersistentAgentTarget,
): Promise<{ agentVersion: string; agentName: string }> {
  if (target.kind === 'platform-role') {
    return { agentVersion: '1', agentName: platformRoleLabel(target.systemRole) };
  }
  const resolved = await loadAgentTargetDefinition(db, tenantId, target, 'latest');
  return { agentVersion: resolved.version, agentName: resolved.definition.metadata.name };
}

/**
 * The asking agent's name, as the chat of its own space shows it: the role
 * label for a platform role, else the name of the flow it runs.
 */
export function askingAgentName(
  target: SessionAgentTarget | undefined,
  flowName: string | undefined,
): string {
  if (target?.kind === 'platform-role') return platformRoleLabel(target.systemRole);
  return flowName !== undefined && flowName.length > 0 ? flowName : 'agent';
}

/** The step name of a question over a link whose answering side cannot be read. */
export const AGENT_LINK_STEP_FALLBACK_NAME = '↪ Ask a linked agent';

/**
 * The name of the step that asks over the half `halfId`: the answering agent
 * with its space, read from the link's own rows, as the asking space reads it.
 * The half's id never names the step, because no reader can tell whose agent
 * an id is. The call itself refuses a half it cannot read, so a fallback name
 * here hides no failure.
 */
export async function agentLinkStepName(tenantId: string, halfId: string): Promise<string> {
  try {
    const { getDatabase, readAgentLinkPair } = await import('@aflow/database');
    const db = getDatabase();
    const pair = await readAgentLinkPair(db, tenantId as TenantId, halfId);
    if (pair === null) return AGENT_LINK_STEP_FALLBACK_NAME;
    const { agentName } = await resolveAgentLinkTarget(
      db,
      tenantId as TenantId,
      agentLinkTargetOf(pair.peer),
    );
    const answeredBy: AgentLinkParty = {
      spaceId: pair.peer.id,
      spaceName: pair.peer.name,
      agentName,
    };
    return `↪ ${agentLinkPartyLabel(answeredBy, pair.holder.id)}`;
  } catch {
    return AGENT_LINK_STEP_FALLBACK_NAME;
  }
}
