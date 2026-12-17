import {
  MAX_INLINE_PAYLOAD_BYTES,
  type HostContext,
  type SessionId,
  type StepExecutionId,
  type TenantId,
} from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';

/**
 * Store a message's host context as a payload ref (Plan 348 §5.2): inline up
 * to the inline cap, in the payload store above it. The route has already
 * held it to `HOST_CONTEXT_MAX_BYTES`.
 */
export async function encodeHostContext(
  payloadStore: PayloadStore | null,
  tenantId: TenantId,
  sessionId: SessionId,
  hostContext: HostContext,
): Promise<string> {
  const json = JSON.stringify(hostContext);
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes <= MAX_INLINE_PAYLOAD_BYTES) {
    return `inline:${Buffer.from(json).toString('base64')}`;
  }
  if (!payloadStore) {
    const err = new Error(
      `hostContext is ${String(bytes)} bytes, over the inline cap of ${String(MAX_INLINE_PAYLOAD_BYTES)}, ` +
        `and this server has no payload store to hold it. Send a smaller host context.`,
    );
    Object.assign(err, { statusCode: 400 });
    throw err;
  }
  // A fresh path per message: the payload path is deterministic per
  // (step, attempt, kind), and two messages must never share one.
  return payloadStore.store({
    tenantId,
    runId: sessionId,
    stepExecutionId: crypto.randomUUID() as StepExecutionId,
    attempt: 1,
    kind: 'input',
    data: hostContext,
  });
}

/**
 * The resume command's host-context field: the stored ref when the message
 * carried a host context, and nothing when it carried none.
 */
export async function hostContextDispatchFields(
  payloadStore: PayloadStore | null,
  request: { tenantId: TenantId; sessionId: SessionId; hostContext?: HostContext | undefined },
): Promise<{ hostContextRef?: string }> {
  if (!request.hostContext) return {};
  return {
    hostContextRef: await encodeHostContext(
      payloadStore,
      request.tenantId,
      request.sessionId,
      request.hostContext,
    ),
  };
}
