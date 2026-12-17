/**
 * What a plan step's rail tells the operator before they act: whether the
 * step needs them, and what each button on it does. The audience is read from
 * the step's own state — its status, its kind, where the board places it, its
 * card's `waitsOn` and the merge-wait flag the Action Center lists it by. It is
 * never read from other text an agent writes.
 * Pure, so it is tested without rendering.
 */
import {
  isMergeWaitPlanNode,
  PLAN_NODE_LIVE_CHECK_HEAD,
  type PlanNeedsYouReason,
  type PlanNodeKind,
  type PlanNodeStatus,
  type PlanNodeWaitsOn,
} from '@aflow/schemas';

/** Who a step is for: the operator, nobody yet, or nobody any more. */
export type PlanNodeAudience =
  | { audience: 'needs_you'; label: 'Needs you'; action: string; decision?: string }
  | { audience: 'fyi'; label: 'FYI'; line: string }
  | { audience: 'closed'; label: 'Done' | 'Dropped'; line: string };

export const PLAN_AUDIENCE_FYI_LINE = 'The agents handle this step. Nothing is needed from you.';
export const PLAN_AUDIENCE_DONE_LINE = 'This step is done. Nothing is needed from you.';
export const PLAN_AUDIENCE_DROPPED_LINE = 'This step was dropped. Nothing is needed from you.';
export const PLAN_AUDIENCE_STRANDED_ACTION =
  'A step above it is closed, so the agents never reach it. Reopen that step or drop this one.';
export const PLAN_AUDIENCE_DECIDE_ACTION =
  'Make this decision. Read the card, then record your choice with Decide.';
export const PLAN_AUDIENCE_BLOCKED_ACTION =
  'This step is blocked until you act. Read Now, then choose an action below.';
export const PLAN_AUDIENCE_MERGE_WAIT_ACTION =
  'You are asked to judge this merge. Mark the step done once you accept it, or drop it.';

/** The action a blocked step's card asks of the operator, one sentence for each reason. */
export const PLAN_AUDIENCE_WAIT_ACTION: Record<PlanNodeWaitsOn['reason'], string> = {
  design_decision: 'You are asked for a design decision.',
  design_approval: 'You are asked to read and approve a merged design document.',
  decision_change: 'You are asked to approve a change to a decision in a plan document.',
  authority:
    'You are asked to approve work that touches policy, egress, write authority or confinement.',
  operator_question: 'You are asked to answer a question.',
};

/**
 * The step's audience. A closed step says so. An open step needs the operator
 * where it waits on a person: it is `blocked`, it is a `decide` step, a closed
 * step above it keeps the agents from it, or it waits on a merge judgement by
 * the rule the Action Center lists it by. On a blocked step, its card's
 * `waitsOn` names the action. Every other open step is FYI.
 */
export function planNodeAudience(node: {
  status: PlanNodeStatus;
  kind: PlanNodeKind;
  mergeWait?: boolean | undefined;
  reason?: PlanNeedsYouReason | undefined;
  waitsOn?: PlanNodeWaitsOn | undefined;
}): PlanNodeAudience {
  if (node.status === 'done') {
    return { audience: 'closed', label: 'Done', line: PLAN_AUDIENCE_DONE_LINE };
  }
  if (node.status === 'dropped') {
    return { audience: 'closed', label: 'Dropped', line: PLAN_AUDIENCE_DROPPED_LINE };
  }
  if (node.reason === 'stranded') {
    return { audience: 'needs_you', label: 'Needs you', action: PLAN_AUDIENCE_STRANDED_ACTION };
  }
  if (node.status === 'blocked' && node.waitsOn !== undefined) {
    return {
      audience: 'needs_you',
      label: 'Needs you',
      action: PLAN_AUDIENCE_WAIT_ACTION[node.waitsOn.reason],
      decision: node.waitsOn.decision,
    };
  }
  if (node.kind === 'decide' || node.reason === 'decide') {
    return { audience: 'needs_you', label: 'Needs you', action: PLAN_AUDIENCE_DECIDE_ACTION };
  }
  if (node.status === 'blocked') {
    return { audience: 'needs_you', label: 'Needs you', action: PLAN_AUDIENCE_BLOCKED_ACTION };
  }
  if (isMergeWaitPlanNode(node)) {
    return { audience: 'needs_you', label: 'Needs you', action: PLAN_AUDIENCE_MERGE_WAIT_ACTION };
  }
  return { audience: 'fyi', label: 'FYI', line: PLAN_AUDIENCE_FYI_LINE };
}

/** Every action button on a step's rail, by what it does. */
export type PlanNodeAction =
  | 'mark_done'
  | 'decide'
  | 'drop'
  | 'drop_branch'
  | 'approve'
  | 'approve_answers'
  | 'approve_live_check'
  | 'resume'
  | 'revise'
  | 'reopen'
  | 'reopen_live_check'
  | 'reopen_above'
  | 'reopen_above_live_check'
  | 'cancel'
  | 'discuss';

/**
 * Reopen on a closed step: a live check goes back to blocked and waits on a
 * person, and every other step goes back to the agents.
 */
export function planReopenAction(note: string | undefined): 'reopen' | 'reopen_live_check' {
  return note?.includes(PLAN_NODE_LIVE_CHECK_HEAD) === true ? 'reopen_live_check' : 'reopen';
}

/**
 * Reopen on the closed step above a stranded step. A live check there goes
 * back to blocked, so the agents reach the stranded step only once a person
 * approves the check.
 */
export function planReopenAboveAction(
  note: string | undefined,
): 'reopen_above' | 'reopen_above_live_check' {
  return planReopenAction(note) === 'reopen_live_check'
    ? 'reopen_above_live_check'
    : 'reopen_above';
}

/** What happens when the operator presses each button, one line each. */
export const PLAN_ACTION_CONSEQUENCE: Record<PlanNodeAction, string> = {
  mark_done: 'Closes the step as met, with your outcome. The agents stop work on it.',
  decide: 'Records your choice as the outcome and closes the step.',
  drop: 'Closes the step without doing it. The agents stop work on it.',
  drop_branch:
    'Closes the step and every open step under it without doing them. The agents stop work on them.',
  approve: 'Starts the work. Its brief opens with your instructions.',
  approve_answers: 'Starts the work. Its brief opens with your answers, then your instructions.',
  approve_live_check: 'Records that you read the folder head, and closes the check as done.',
  resume:
    'Unblocks the step. The agents start work again, and the brief opens with your instructions.',
  revise: 'Keeps the step blocked. The Helmsman rewrites it from your instructions.',
  reopen: 'Opens the step again. The agents start work on it again.',
  reopen_live_check:
    'Opens the check again as blocked. It waits for a person to read the folder head again.',
  reopen_above: 'Opens the closed step above this one again. The agents then reach this step.',
  reopen_above_live_check:
    'Opens the closed check above this one again as blocked. The agents reach this step once a person approves the check.',
  cancel: 'Closes this form. Nothing changes.',
  discuss: 'Opens the space chat about this step. Nothing changes on the step.',
};
