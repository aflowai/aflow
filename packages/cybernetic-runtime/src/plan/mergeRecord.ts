import { noteWithPlanNodeMerge, type PlanNodeMerge } from './mergeLine.js';
import { updatePlanNode, type PlanWriteContext } from './operations.js';

/** How many reads of the node a merge line is written against before a moving revision wins. */
export const PLAN_NODE_MERGE_APPEND_ATTEMPTS = 3;

export type PlanNodeMergeAppend =
  | { outcome: 'appended'; revision: number }
  | { outcome: 'recorded' }
  | { outcome: 'no_room'; length: number }
  | { outcome: 'not_found' }
  | { outcome: 'stale'; attempts: number }
  | { outcome: 'refused'; code: string; message: string };

/**
 * Appends the merge's line to a node's note through `updatePlanNode`, the
 * compare-and-set on the node's revision every note write takes. A write
 * refused as stale reads the node again and appends to the note as it now
 * stands, so the line never replaces what another writer put there.
 */
export async function appendPlanNodeMerge(
  ctx: PlanWriteContext,
  nodeId: string,
  merge: PlanNodeMerge,
): Promise<PlanNodeMergeAppend> {
  for (let attempt = 1; attempt <= PLAN_NODE_MERGE_APPEND_ATTEMPTS; attempt += 1) {
    const current = await ctx.store.find(ctx.spaceId, nodeId);
    if (!current) return { outcome: 'not_found' };
    const next = noteWithPlanNodeMerge(current.note, merge);
    if (next.outcome !== 'appended') return next;
    const written = await updatePlanNode(ctx, {
      nodeId,
      expectedRevision: current.revision,
      note: next.note,
    });
    if (written.ok) return { outcome: 'appended', revision: written.node.revision };
    if (written.code === 'PLAN_NODE_NOT_FOUND') return { outcome: 'not_found' };
    if (written.code !== 'PLAN_NODE_STALE') {
      return { outcome: 'refused', code: written.code, message: written.message };
    }
  }
  return { outcome: 'stale', attempts: PLAN_NODE_MERGE_APPEND_ATTEMPTS };
}
