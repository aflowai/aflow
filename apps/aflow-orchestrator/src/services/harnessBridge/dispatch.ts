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
  MAX_INLINE_PAYLOAD_BYTES,
  type PayloadRef,
  type TenantId,
} from '@aflow/schemas';
import { bindHarnessBridge, harnessBridgeTokenHash, mintHarnessBridgeToken } from '@aflow/redis';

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
