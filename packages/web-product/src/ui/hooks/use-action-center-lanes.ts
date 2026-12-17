// The web app uses a hand-written mirror of `ActionCenterItem` in
// `use-action-center-types` (kept slim to avoid pulling the full
// `@aflow/schemas` build into the client bundle). Match the
// hook's import so the partition's output type is assignment-
// compatible with the consumer — Zod's inferred type has
// `readonly relatesTo` which doesn't widen to the mirror's
// mutable shape.
import type { WithheldActionCenterItem } from '@aflow/schemas';
import type { ActionCenterItem, ActionCenterItemKind } from './use-action-center-types.js';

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

type LaneName = Exclude<keyof ActionCenterLanes, 'stale'>;

/**
 * The lane each kind goes to when it is not stale. Keyed by every kind, so a
 * new kind does not compile until it is routed, never silently dropped (the
 * write_approval card was unreachable for exactly this reason).
 */
const LANE_OF_KIND: Readonly<Record<ActionCenterItemKind, LaneName | null>> = {
  human_input: 'inputs',
  human_approval: 'approvals',
  ratification: 'coachProposals',
  platform_issue: 'platformIssues',
  needs_oauth_consent: 'connections',
  write_approval: 'approvals',
  session_invitation: 'approvals',
  // A person is needed at the window, not a decision.
  browser_handoff: 'inputs',
  // No Action Center lane — coach activity surfaces elsewhere (see ActionCenterPanel).
  coach_activity: null,
  // Told, not asked. There is nothing to approve, so it goes to a lane that
  // renders apart from the attention count rather than into an approval lane,
  // where an ordinary event would read as a decision.
  trigger_armed: 'notices',
};

function laneOf(kind: string | undefined): LaneName | null {
  return kind !== undefined && Object.hasOwn(LANE_OF_KIND, kind)
    ? LANE_OF_KIND[kind as ActionCenterItemKind]
    : null;
}

export function partitionLanes(items: readonly ActionCenterItem[]): ActionCenterLanes {
  const lanes: ActionCenterLanes = {
    approvals: [],
    coachProposals: [],
    inputs: [],
    platformIssues: [],
    connections: [],
    notices: [],
    stale: [],
  };
  for (const it of items) {
    const lane = it.stale ? 'stale' : laneOf(it.kind);
    if (lane !== null) lanes[lane].push(it);
  }
  return lanes;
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

/** The lanes whose withheld entries the attention badges and the Pending badge count. */
const WITHHELD_ATTENTION_LANES: ReadonlySet<LaneName> = new Set([
  'approvals',
  'inputs',
  'connections',
]);

/**
 * The withheld entries the attention badges and the Pending badge count: the
 * ones whose kind `partitionLanes` routes to a lane Pending holds. No card
 * shows them, but a withheld approval or input may still hold a run paused.
 * A withheld proposal is left out, because its entry does not say whether the
 * Coach made it. An entry with no known kind is left out too. The audience and
 * staleness rules of the served cards apply as well: an entry addressed to
 * someone else, or whose work has ended, is left out. An entry that does not
 * say its audience or its staleness is left out, because no card here can
 * clear the count it would add.
 */
export function withheldAttentionCount(withheld: readonly WithheldActionCenterItem[]): number {
  return withheld.filter((entry) => {
    if (entry.audience === undefined || entry.audience === 'someone_else') return false;
    if (entry.stale !== false) return false;
    const lane = laneOf(entry.kind);
    return lane !== null && WITHHELD_ATTENTION_LANES.has(lane);
  }).length;
}
