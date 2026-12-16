import {
  foldSpaceContextForModel,
  SPACE_CONTEXT_OUTPUT_ID,
  SPACE_CONTEXT_OUTPUT_OPERATION,
  type SpaceContext,
  type SpaceContextView,
  type TenantId,
} from '@aflow/schemas';
import { contentAddressForJson, type PayloadStore } from '@aflow/payload-store';
import { TOOL_OUTPUT_INDEX_KEY } from '@aflow/input-resolution';
import type { ToolOutputEntry, ToolOutputIndex } from '@aflow/memory-paths';
import type { SessionHotState } from '@aflow/redis';
import { readInlineVar } from './runtimeState.js';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

/**
 * Store the model-facing space context where its fold opens, and return the
 * folded block that points into it (Plan 352 S5).
 *
 * The context is stored at its content address and indexed in the run's
 * `_tool_outputs` under {@link SPACE_CONTEXT_OUTPUT_ID}, so every `open` path
 * reads back through the `/run/outputs` path a stored tool result uses. It is
 * written on every turn that renders the fold: an unchanged context keeps its
 * address, and the write renews a backend's expiry. When the store refuses,
 * the turn carries the whole context instead, because a fold nobody can open
 * would hide detail rather than fold it.
 */
export async function foldSpaceContextForTurn(params: {
  readonly payloadStore: PayloadStore | undefined;
  readonly tenantId: string;
  readonly runtimeState: RuntimeState;
  readonly projected: SpaceContext;
  readonly nowMs?: number;
}): Promise<SpaceContextView | SpaceContext> {
  const { payloadStore, tenantId, runtimeState, projected } = params;
  if (!payloadStore) return projected;
  let ref: string;
  try {
    ref = await payloadStore.storeContentAddressed({
      tenantId: tenantId as TenantId,
      contentHash: contentAddressForJson(projected),
      kind: 'output',
      data: projected,
    });
  } catch (err) {
    getOrchestratorLogger().warn(
      `[spaceContext] fold store failed, sending the whole context: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return projected;
  }
  recordSpaceContextFold(
    runtimeState,
    {
      ref,
      stepId: SPACE_CONTEXT_OUTPUT_ID,
      operation: SPACE_CONTEXT_OUTPUT_OPERATION,
      fields: Object.keys(projected),
    },
    params.nowMs ?? Date.now(),
  );
  return foldSpaceContextForModel(projected);
}

/**
 * The SpaceContext block one role's turn carries. Plan 352 S5 folds the
 * Helmsman's block only, and names the space's agents and skills there only.
 * Every other role keeps the whole context it carried before S5, until the
 * plan measures and covers that role's turn.
 */
export async function spaceContextBlockForTurn(params: {
  readonly helmsman: boolean;
  readonly payloadStore: PayloadStore | undefined;
  readonly tenantId: string;
  readonly runtimeState: RuntimeState;
  readonly projected: SpaceContext;
}): Promise<SpaceContextView | SpaceContext> {
  const { helmsman, ...fold } = params;
  if (helmsman) return foldSpaceContextForTurn(fold);
  const { agents: _agents, ...whole } = params.projected;
  if (!whole.skills) return whole;
  const { items: _items, ...skills } = whole.skills;
  return { ...whole, skills };
}

/** Index the stored context in the turn's local `_tool_outputs`, beside the run's results. */
export function recordSpaceContextFold(
  runtimeState: RuntimeState,
  entry: ToolOutputEntry,
  nowMs: number,
): void {
  const index = readInlineVar<ToolOutputIndex>(runtimeState, TOOL_OUTPUT_INDEX_KEY, {});
  runtimeState.variables[TOOL_OUTPUT_INDEX_KEY] = {
    ref: { kind: 'inline', value: { ...index, [SPACE_CONTEXT_OUTPUT_ID]: entry } },
    updatedAtMs: nowMs,
    updatedBy: { stepId: SPACE_CONTEXT_OUTPUT_ID, actor: 'orchestrator' as const },
  };
}

/** The fold entry this turn recorded, if any — what the scheduler persists. */
export function readSpaceContextFoldEntry(
  runtimeState: SessionHotState['runtimeState'],
): ToolOutputEntry | undefined {
  if (!runtimeState) return undefined;
  const index = readInlineVar<ToolOutputIndex>(runtimeState, TOOL_OUTPUT_INDEX_KEY, {});
  const entry = index[SPACE_CONTEXT_OUTPUT_ID];
  return typeof entry === 'object' ? entry : undefined;
}
