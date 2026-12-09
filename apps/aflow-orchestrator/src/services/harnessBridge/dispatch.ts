import type { Redis } from 'ioredis';
import {
  contentAddressForJson,
  encodeInlinePayloadRef,
  type PayloadStore,
} from '@aflow/payload-store';
import {
  harnessBridgeManifest,
  type HarnessBridgeJob,
  type HarnessBridgeSurface,
  type HarnessIntegrationDeclaration,
  MAX_INLINE_PAYLOAD_BYTES,
  type PayloadRef,
  type RunAccessGrant,
  type StepDefinition,
  type TenantId,
} from '@aflow/schemas';
import {
  bindHarnessBridge,
  harnessBridgeTokenHash,
  mintHarnessBridgeToken,
  type SessionHotState,
} from '@aflow/redis';
import {
  decideHarnessBridgeGating,
  type HarnessRunParent,
  HOST_HARNESS_RUN_OPERATION_ID,
} from '../gates/harnessBridgeGating.js';
import type { BridgeSurfaceDecision } from './surface.js';
import { loadBridgeSurfaceInputs } from './loadInputs.js';

/** A bridge payload by reference: inline when it fits, else at its content's address. */
export async function storeBridgePayload(
  payloadStore: PayloadStore,
  tenantId: string,
  data: unknown,
): Promise<PayloadRef> {
  if (Buffer.byteLength(JSON.stringify(data), 'utf8') <= MAX_INLINE_PAYLOAD_BYTES) {
    return encodeInlinePayloadRef(data);
  }
  return await payloadStore.storeContentAddressed({
    tenantId: tenantId as TenantId,
    contentHash: contentAddressForJson(data),
    kind: 'input',
    data,
  });
}

/**
 * Opens a harness step's bridge as it is dispatched (Plan 328 D2,
 * `docs/dev/harness-integration-bridge.md` §3.3): mints the step token,
 * records its hash with the judged surface, and stores the manifest the host
 * reads. Returns what the job carries. The token is returned once, here, and
 * kept nowhere but on the job.
 */
export async function openHarnessBridgeAtDispatch(
  deps: { readonly redis: Redis; readonly payloadStore: PayloadStore },
  args: {
    readonly tenantId: string;
    readonly sessionId: string;
    readonly spaceId: string;
    readonly harnessStepExecutionId: string;
    readonly harnessStepId: string;
    readonly surface: HarnessBridgeSurface;
  },
): Promise<HarnessBridgeJob> {
  const token = mintHarnessBridgeToken();
  const surfaceRef = await storeBridgePayload(
    deps.payloadStore,
    args.tenantId,
    harnessBridgeManifest(args.surface),
  );
  await bindHarnessBridge(deps.redis, args.tenantId, args.harnessStepExecutionId, {
    tokenHash: harnessBridgeTokenHash(token),
    sessionId: args.sessionId,
    spaceId: args.spaceId,
    harnessStepId: args.harnessStepId,
    surface: args.surface,
  });
  return { surfaceRef, token };
}

export type HarnessBridgeDispatch =
  | { readonly kind: 'none' }
  | { readonly kind: 'open'; readonly bridge: HarnessBridgeJob }
  | { readonly kind: 'refused'; readonly reason: string };

/** The error a refused bridge fails its step with, and its inline ref. */
export function harnessBridgeRefusalError(reason: string): {
  error: {
    code: 'GRANT_DENIED';
    message: string;
    classification: 'permission';
    retryable: false;
    timestamp: string;
  };
  errorRef: string;
} {
  const error = {
    code: 'GRANT_DENIED' as const,
    message: reason,
    classification: 'permission' as const,
    retryable: false as const,
    timestamp: new Date().toISOString(),
  };
  return { error, errorRef: `inline:${Buffer.from(JSON.stringify(error)).toString('base64')}` };
}

/**
 * Judges a harness step's bridge on the input the host will receive, and
 * opens it. The start step, a scheduled step and a timer each dispatch
 * through here. A flow step names `capabilities` in its config, so only the
 * resolved input carries them, and the input judged is that one. An admitted
 * surface is bound here and rides the job. A refusal carries the gate's
 * reason, and nothing is bound. A judgment or a bind that throws is a refusal
 * too, so the caller fails the step instead of leaving the run without a job.
 */
export async function bridgeHarnessStepAtDispatch(
  deps: { readonly redis: Redis; readonly payloadStore: PayloadStore },
  args: {
    readonly tenantId: string;
    readonly sessionId: string;
    readonly harnessStepExecutionId: string;
    readonly stepDef: StepDefinition;
    /** The step's resolved input, read only for a harness step. */
    readonly readInput: () => Promise<unknown>;
    readonly grant: RunAccessGrant | null;
    readonly spaceId: string | undefined;
    readonly runtimeState: SessionHotState['runtimeState'] | undefined;
    readonly parent: HarnessRunParent;
    readonly harnessIntegrations: readonly HarnessIntegrationDeclaration[] | undefined;
    readonly allSteps?: readonly StepDefinition[];
  },
): Promise<HarnessBridgeDispatch> {
  if (args.stepDef.operation !== HOST_HARNESS_RUN_OPERATION_ID) return { kind: 'none' };
  let decision: BridgeSurfaceDecision;
  try {
    decision = await decideHarnessBridgeGating({
      stepDef: args.stepDef,
      grant: args.grant,
      resolvedInput: await args.readInput(),
      spaceId: args.spaceId,
      runtimeState: args.runtimeState,
      parent: args.parent,
      harnessIntegrations: args.harnessIntegrations,
      ...(args.allSteps !== undefined ? { allSteps: args.allSteps } : {}),
      loadInputs: async (spaceId, apiIds, bindingIds) =>
        await loadBridgeSurfaceInputs(args.tenantId, spaceId, apiIds, bindingIds),
    });
  } catch (err) {
    return {
      kind: 'refused',
      reason:
        'host.harness.run with `capabilities` could not be judged, so it was refused: ' +
        (err instanceof Error ? err.message : String(err)),
    };
  }
  if (!decision.allowed) return { kind: 'refused', reason: decision.reason };
  if (decision.surface === null || args.spaceId === undefined) return { kind: 'none' };
  // Each caller has committed the step's state by now, so a bind that throws
  // must still fail the step through its refusal, or the run waits on no job.
  try {
    const bridge = await openHarnessBridgeAtDispatch(deps, {
      tenantId: args.tenantId,
      sessionId: args.sessionId,
      spaceId: args.spaceId,
      harnessStepExecutionId: args.harnessStepExecutionId,
      harnessStepId: args.stepDef.stepId,
      surface: decision.surface,
    });
    return { kind: 'open', bridge };
  } catch (err) {
    return {
      kind: 'refused',
      reason:
        'host.harness.run could not bind its integration bridge, so it was refused: ' +
        (err instanceof Error ? err.message : String(err)),
    };
  }
}
