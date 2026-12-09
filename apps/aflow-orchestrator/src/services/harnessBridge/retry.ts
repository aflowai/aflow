import type { Redis } from 'ioredis';
import type { Database } from '@aflow/database';
import type { PayloadStore } from '@aflow/payload-store';
import { getRunAccessGrant, type SessionHotState } from '@aflow/redis';
import type {
  HarnessBridgeJob,
  HarnessIntegrationDeclaration,
  StepDefinition,
  TimerItem,
} from '@aflow/schemas';
import {
  decideHarnessBridgeGating,
  harnessRunCapabilities,
  HOST_HARNESS_RUN_OPERATION_ID,
  readHarnessRunParent,
} from '../gates/harnessBridgeGating.js';
import {
  GrantRenewalRefused,
  renewRunAccessGrant,
  resolveGrantRenewalSource,
} from '../gates/grantRenewal.js';
import { bridgeGrantsOf } from './surface.js';
import { loadBridgeSurfaceInputs } from './loadInputs.js';
import { openHarnessBridgeAtDispatch } from './dispatch.js';
import { fetchAgentDef } from '../SessionOrchestrator/helpers/fetchAgentDef.js';

/**
 * The `harnessIntegrations` of the run's flow. It bounds a step no agent
 * called and narrows one an agent called. A definition that cannot be read
 * declares nothing, so the gate refuses the retry rather than widen it.
 */
async function flowHarnessIntegrations(
  deps: { readonly db: Database; readonly payloadStore: PayloadStore },
  tenantId: string,
  runState: SessionHotState | null | undefined,
): Promise<HarnessIntegrationDeclaration[] | undefined> {
  if (!runState) return [];
  try {
    const agentDef = await fetchAgentDef(
      deps.db,
      deps.payloadStore,
      tenantId,
      runState.target,
      runState.agentVersion,
    );
    return agentDef.harnessIntegrations;
  } catch (err) {
    console.warn(
      `[harnessBridge] The flow of run ${runState.sessionId} could not be read for its harnessIntegrations:`,
      err instanceof Error ? err.message : String(err),
    );
    return [];
  }
}

export type HarnessBridgeRetryDecision =
  | { readonly kind: 'none' }
  | { readonly kind: 'open'; readonly bridge: HarnessBridgeJob }
  | { readonly kind: 'refused'; readonly reason: string };

/**
 * The bridge of a harness run that a retry timer dispatches again (Plan 328
 * D2). The failed attempt's terminal transition revoked its token. So the
 * retry is judged again against the run's grant, the same `capabilities`
 * input and the step's own tags, which the timer carries. An allowed retry
 * gets a fresh token and the surface judged now. A refusal fails the step
 * with the gate's own reason, and no job reaches the host without its bridge.
 */
export async function reopenHarnessBridgeForRetry(
  deps: { readonly db: Database; readonly redis: Redis; readonly payloadStore: PayloadStore },
  timer: TimerItem,
  runState: SessionHotState | null | undefined,
): Promise<HarnessBridgeRetryDecision> {
  if (timer.operationId !== HOST_HARNESS_RUN_OPERATION_ID || timer.sessionId === undefined) {
    return { kind: 'none' };
  }
  const resolvedInput = await deps.payloadStore.retrieve(timer.inputRef);
  const read = harnessRunCapabilities(resolvedInput);
  if (read.ok) {
    const { integrations, operations } = bridgeGrantsOf(read.capabilities);
    if (integrations.length === 0 && operations.length === 0) return { kind: 'none' };
  }

  const tenantId = timer.tenantId;
  let grant = await getRunAccessGrant(deps.redis, tenantId, timer.sessionId);
  const renewalSource = resolveGrantRenewalSource(grant, runState);
  if (renewalSource) {
    try {
      grant = await renewRunAccessGrant(deps.db, deps.redis, {
        tenantId,
        runId: timer.sessionId,
        source: renewalSource,
      });
    } catch (renewErr) {
      // The grant stays as it was, and the gate below refuses the run on it.
      if (renewErr instanceof GrantRenewalRefused) grant = null;
    }
  }

  const stepDef: StepDefinition = {
    stepId: timer.stepId,
    stepType: timer.stepType,
    operation: timer.operationId,
    config: {},
    tags: timer.harnessStepTags ?? [],
    optional: false,
    onSuccess: { next: [] },
    onFailure: { next: [] },
  };
  const spaceId = runState?.spaceId ?? timer.spaceId;
  const decision = await decideHarnessBridgeGating({
    stepDef,
    grant,
    resolvedInput,
    spaceId,
    runtimeState: runState?.runtimeState,
    parent: await readHarnessRunParent(deps.redis, tenantId, stepDef, timer.parentStepExecutionId),
    harnessIntegrations: await flowHarnessIntegrations(deps, tenantId, runState),
    loadInputs: async (space, apiIds, bindingIds) =>
      await loadBridgeSurfaceInputs(timer.tenantId, space, apiIds, bindingIds),
  });
  if (!decision.allowed) return { kind: 'refused', reason: decision.reason };
  if (decision.surface === null || spaceId === undefined) return { kind: 'none' };
  const bridge = await openHarnessBridgeAtDispatch(deps, {
    tenantId: timer.tenantId,
    sessionId: timer.sessionId,
    spaceId,
    harnessStepExecutionId: timer.stepExecutionId,
    harnessStepId: timer.stepId,
    surface: decision.surface,
  });
  return { kind: 'open', bridge };
}
