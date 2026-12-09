import { HostContextSchema, type HostContext } from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

/**
 * The session's host context after a resume (Plan 348 §5.4).
 *
 * A resume of an agent turn starts a reply cycle, so the session takes the
 * message's host context, or none when the message carried none. A resume of
 * another step, such as an answered approval, continues the cycle and keeps
 * the one it has unless the resume carries its own. `undefined` clears the
 * field, and `null` leaves it as it is.
 */
export function hostContextRefAfterResume(params: {
  targetOperation: string | undefined;
  hostContextRef: string | undefined;
}): { hostContextRef: string | undefined } | null {
  if (params.targetOperation === 'ai.agent.turn') {
    return { hostContextRef: params.hostContextRef };
  }
  return params.hostContextRef ? { hostContextRef: params.hostContextRef } : null;
}

/**
 * Read the host context a turn renders. A ref that cannot be read or parsed
 * leaves the turn without one: the message still reaches the agent, and the
 * failure is logged with the ref.
 */
export async function readHostContext(
  payloadStore: PayloadStore,
  hostContextRef: string | undefined,
): Promise<HostContext | undefined> {
  if (!hostContextRef) return undefined;
  try {
    const parsed = HostContextSchema.safeParse(await payloadStore.retrieve(hostContextRef));
    if (parsed.success) return parsed.data;
    getOrchestratorLogger().warn(
      `[hostContext] ${hostContextRef} is not a host context: ${parsed.error.message}`,
    );
  } catch (err) {
    getOrchestratorLogger().warn(
      `[hostContext] could not read ${hostContextRef}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return undefined;
}
