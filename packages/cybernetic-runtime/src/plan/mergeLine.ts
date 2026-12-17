import { PLAN_NODE_PROSE_MAX_CHARS } from '@aflow/schemas';

/** A merge of a publication's pull request, as a plan node's note records it. */
export interface PlanNodeMerge {
  pullRequestNumber: number;
  mergedAt: Date;
  squashSha: string;
  publicationRunId: string;
  /** The Local PR Shepherd pass that merged it. A merge GitHub attests that no pass made names none. */
  shepherdRunId?: string;
}

const mergeLineHead = (pullRequestNumber: number) => `PR ${String(pullRequestNumber)} MERGED `;

export function planNodeMergeLine(merge: PlanNodeMerge): string {
  const at = merge.mergedAt.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const shepherd = merge.shepherdRunId !== undefined ? `, shepherd ${merge.shepherdRunId}` : '';
  return `${mergeLineHead(merge.pullRequestNumber)}${at} (squash ${merge.squashSha}, publication ${merge.publicationRunId}${shepherd})`;
}

export type PlanNodeMergeNote =
  | { outcome: 'appended'; note: string }
  | { outcome: 'recorded' }
  | { outcome: 'no_room'; length: number };

/**
 * The note with the merge's line appended below what it holds. Both merge
 * paths — the shepherd pass's end and the resident's attested close — write
 * through here, so a pull request's merge is recorded once whichever lands
 * first, and the other finds its line `recorded`.
 */
export function noteWithPlanNodeMerge(
  note: string | null | undefined,
  merge: PlanNodeMerge,
): PlanNodeMergeNote {
  const head = mergeLineHead(merge.pullRequestNumber);
  if (note?.split('\n').some((line) => line.startsWith(head)) === true) {
    return { outcome: 'recorded' };
  }
  const line = planNodeMergeLine(merge);
  const appended = note ? `${note}\n${line}` : line;
  return appended.length <= PLAN_NODE_PROSE_MAX_CHARS
    ? { outcome: 'appended', note: appended }
    : { outcome: 'no_room', length: appended.length };
}
