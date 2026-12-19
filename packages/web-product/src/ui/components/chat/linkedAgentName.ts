/**
 * The name a chat shows for a message, and the kind its cluster header names.
 * A message from the other side of an agent link names its agent with its
 * space when that space is not the one being viewed, from the party the
 * engine stamped (`Message.linkParty`). Every other message keeps its sender.
 */
import { agentLinkPartyLabel } from '@aflow/schemas';
import type { Message } from '../../lib/types.js';

export function messageSenderName(
  msg: Pick<Message, 'senderName' | 'linkParty'>,
  viewedSpaceId: string | null,
): string | undefined {
  return msg.linkParty ? agentLinkPartyLabel(msg.linkParty, viewedSpaceId) : msg.senderName;
}

/** The cluster header's label: the linked agent's name, else the delegate's stamped label. */
export function messageSubflowLabel(
  msg: Pick<Message, 'subflowLabel' | 'linkParty'>,
  viewedSpaceId: string | null,
): string | undefined {
  return msg.linkParty ? agentLinkPartyLabel(msg.linkParty, viewedSpaceId) : msg.subflowLabel;
}

/** A question a linked session received: written by the asking agent, not by a person here. */
export function isLinkedQuestion(msg: Pick<Message, 'role' | 'linkParty'>): boolean {
  return msg.role === 'user' && msg.linkParty !== undefined;
}
