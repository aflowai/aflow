// The web app uses a hand-written mirror of `ActionCenterItem` in
// `use-action-center-types` (kept slim to avoid pulling the full
// `@aflow/schemas` build into the client bundle). Match the
// hook's import so the partition's output type is assignment-
// compatible with the consumer — Zod's inferred type has
// `readonly relatesTo` which doesn't widen to the mirror's
// mutable shape.
import type { WithheldActionCenterItem } from '@aflow/schemas';
import type { ActionCenterItem } from './use-action-center-types.js';

export interface ActionCenterLanes {
  approvals: ActionCenterItem[];
  coachProposals: ActionCenterItem[];
  inputs: ActionCenterItem[];
  platformIssues: ActionCenterItem[];
  connections: ActionCenterItem[];
  /** Told, not asked. Rendered apart from anything that claims attention. */
  notices: ActionCenterItem[];
  /**
   * Open items whose work has ended without them — a cancelled run, paused
   * schedules. Still answerable and dismissable, never counted.
   */
  stale: ActionCenterItem[];
}

export function partitionLanes(items: readonly ActionCenterItem[]): ActionCenterLanes {
  const approvals: ActionCenterItem[] = [];
  const coachProposals: ActionCenterItem[] = [];
  const inputs: ActionCenterItem[] = [];
  const platformIssues: ActionCenterItem[] = [];
  const connections: ActionCenterItem[] = [];
  const notices: ActionCenterItem[] = [];
  const stale: ActionCenterItem[] = [];
  for (const it of items) {
    if (it.stale) {
      stale.push(it);
      continue;
    }
    switch (it.kind) {
      case 'human_input':
        inputs.push(it);
        break;
      case 'human_approval':
        approvals.push(it);
        break;
      case 'ratification':
        coachProposals.push(it);
        break;
      case 'platform_issue':
        platformIssues.push(it);
        break;
      case 'needs_oauth_consent':
        connections.push(it);
        break;
      case 'write_approval':
        approvals.push(it);
        break;
      case 'session_invitation':
        approvals.push(it);
        break;
      case 'browser_handoff':
        // A person is needed at the window, not a decision.
        inputs.push(it);
        break;
      case 'coach_activity':
        // No Action Center lane — coach activity surfaces elsewhere (see ActionCenterPanel).
        break;
      case 'trigger_armed':
        // Told, not asked. There is nothing to approve, so it goes to a lane
        // that renders apart from the attention count rather than into an
        // approval lane, where an ordinary event would read as a decision.
        notices.push(it);
        break;
      default: {
        // Exhaustiveness: a new item kind must be routed to a lane explicitly,
        // never silently dropped (the write_approval card was unreachable for
        // exactly this reason).
        const _exhaustive: never = it.kind;
        void _exhaustive;
        break;
      }
    }
  }
  return { approvals, coachProposals, inputs, platformIssues, connections, notices, stale };
}

/**
 * A proposal the Coach made. The server names the requester from the
 * proposal's source, so a Helmsman patch or an operator's own proposal is
 * not one of these.
 */
export function isCoachProposal(item: ActionCenterItem): boolean {
  return item.origin.type === 'proposal' && item.requestedBy.kind === 'coach';
}

/** Open Coach proposals, the ones the attention count leaves out. */
export function coachProposalCount(lanes: Pick<ActionCenterLanes, 'coachProposals'>): number {
  return lanes.coachProposals.filter(isCoachProposal).length;
}

/**
 * The attention badge's count, which the bell, the Chat entry and the
 * Workbench badges show.
 * Coach proposals stay in their lane and in the Workbench but do not count:
 * the operator does not use the Coach and does not want its proposals counted
 * as their attention.
 */
export function attentionCount(lanes: ActionCenterLanes): number {
  return (
    lanes.approvals.length +
    lanes.inputs.length +
    lanes.connections.length +
    lanes.coachProposals.length -
    coachProposalCount(lanes)
  );
}

/**
 * The kinds a withheld entry counts as: the ones `partitionLanes` routes to
 * the approvals, inputs and connections lanes, which Pending holds. A
 * withheld approval or input may still hold a run paused, so it waits on
 * someone although no card shows it. A withheld proposal is left out, because
 * its entry does not say whether the Coach made it.
 */
const WITHHELD_ATTENTION_KINDS: ReadonlySet<string> = new Set([
  'human_input',
  'human_approval',
  'write_approval',
  'session_invitation',
  'browser_handoff',
  'needs_oauth_consent',
]);

/** The withheld entries the attention badges and the Pending badge count. */
export function withheldAttentionCount(withheld: readonly WithheldActionCenterItem[]): number {
  return withheld.filter((entry) => WITHHELD_ATTENTION_KINDS.has(entry.kind)).length;
}
