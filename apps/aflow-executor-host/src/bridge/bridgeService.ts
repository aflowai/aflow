/**
 * The bridge's road to the platform, on the host identity's own grant: its
 * shard's results stream to send a call, the read-only call records to read
 * an answer, and the `aflow:pubsub:*` channels for the wake. Nothing here can
 * write an answer, and nothing carries a credential.
 */
import type { Redis } from 'ioredis';
import {
  contentAddressForJson,
  encodeInlinePayloadRef,
  type PayloadStore,
} from '@aflow/payload-store';
import { addHarnessBridgeCall, readHarnessBridgeCallRecord } from '@aflow/redis';
import { MAX_INLINE_PAYLOAD_BYTES, StreamKeys, type TenantId } from '@aflow/schemas';
import type { HarnessBridgeService } from './harnessBridge.js';

export function redisHarnessBridgeService(deps: {
  readonly redis: Redis;
  /** A connection in subscriber mode, shared with the executor's other channels. */
  readonly subscriber: Redis;
  readonly payloadStore: PayloadStore;
  /** How long one call is held before it answers `running`, from `BRIDGE_CALL_HOLD_ENV`. */
  readonly holdMs: number;
}): HarnessBridgeService {
  return {
    holdMs: deps.holdMs,
    sendCall: async (call) => {
      await addHarnessBridgeCall(deps.redis, call);
    },
    readRecord: async (tenantId, harnessStepExecutionId, callId) =>
      await readHarnessBridgeCallRecord(deps.redis, tenantId, harnessStepExecutionId, callId),
    onWake: async (harnessStepExecutionId, listener) => {
      const channel = StreamKeys.harnessBridgeWakeChannel(harnessStepExecutionId);
      const heard = (from: string): void => {
        if (from === channel) listener();
      };
      deps.subscriber.on('message', heard);
      await deps.subscriber.subscribe(channel);
      return async () => {
        deps.subscriber.off('message', heard);
        await deps.subscriber.unsubscribe(channel).catch(() => undefined);
      };
    },
    storeArguments: async (tenantId, args) => {
      if (Buffer.byteLength(JSON.stringify(args), 'utf8') <= MAX_INLINE_PAYLOAD_BYTES) {
        return encodeInlinePayloadRef(args);
      }
      // At its content's address: one harness step sends any number of calls,
      // and a step's own payload path holds one per kind.
      return await deps.payloadStore.storeContentAddressed({
        tenantId: tenantId as TenantId,
        contentHash: contentAddressForJson(args),
        kind: 'input',
        data: args,
      });
    },
    readOutput: async (ref) => await deps.payloadStore.retrieve(ref),
  };
}
