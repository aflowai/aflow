import {
  CAPABILITY_AWARENESS_TOKEN_BUDGET,
  estimateStringTokens,
  type OperationCatalogEntry,
} from '@aflow/schemas';

export type IndexedOperation = Pick<OperationCatalogEntry, 'operationId' | 'groupId'>;

/**
 * The awareness block's id index (Plan 352 §3.3, S4): every on-demand platform
 * operation, listed by group as `group: verb, verb`, so the agent promotes by id
 * with no search. That makes an on-demand tool two turns away, promote and
 * call, rather than three.
 *
 * Only ids are listed. A description per id would cost several times the index,
 * and `catalog.tool.search` returns one when the agent needs it. Integration
 * endpoints are never listed: a space may bind hundreds, so they stay behind
 * search.
 *
 * Returns `undefined` when the index would pass the awareness budget, so a
 * ceiling an operator has widened falls back to the step-type rollup.
 */
export function buildOnDemandIdIndex(
  operations: readonly IndexedOperation[],
  coreToolCount: number,
): string | undefined {
  if (operations.length === 0) return undefined;

  const groups = new Map<string, Set<string>>();
  for (const op of operations) {
    const prefix = `${op.groupId}.`;
    const verb = op.operationId.startsWith(prefix)
      ? op.operationId.slice(prefix.length)
      : op.operationId;
    const verbs = groups.get(op.groupId) ?? new Set<string>();
    verbs.add(verb);
    groups.set(op.groupId, verbs);
  }

  const lines = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, verbs]) => `- ${group}: ${[...verbs].sort().join(', ')}`);

  const markdown = [
    '## On-demand operations',
    `${String(coreToolCount)} tools are loaded. The ${String(operations.length)} operations below are not, listed by group. An id is its group, a dot and a verb: plan.node with get is plan.node.get.`,
    'Promote ids with catalog.tool.promote({toolIds: [...]}), with no search first. They become callable on your next turn, so promote in the same turn as the call that shows the need, such as workflow.manage.get beside catalog.skill.search.',
    ...lines,
    'Bound API and MCP tools are not listed. Find them with catalog.tool.search({query: "your intent"}).',
  ].join('\n');

  return estimateStringTokens(markdown) <= CAPABILITY_AWARENESS_TOKEN_BUDGET ? markdown : undefined;
}
