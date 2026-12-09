import { HostContextSchema, hostContextAfterResume, type HostContext } from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

/**
 * The session's host-context ref after a resume, by `hostContextAfterResume`.
 *
 * A message starts a reply cycle: a resume of an agent turn, or a message
 * queued while the session waits on a workflow run. The session then takes
 * the message's ref, or none. A resume of another step, such as an answered
 * approval, continues the cycle and keeps the ref it has. A host context it
 * carries is ignored and logged. `undefined` clears the field.
 */
export function hostContextRefAfterResume(params: {
  startsReplyCycle: boolean;
  currentRef: string | undefined;
  carriedRef: string | undefined;
  runId: string;
}): { hostContextRef: string | undefined } {
  if (!params.startsReplyCycle && params.carriedRef) {
    getOrchestratorLogger().warn(
      `[hostContext] run ${params.runId}: ignored ${params.carriedRef}, carried mid-cycle. ` +
        `A host context cannot change during a reply cycle.`,
    );
  }
  return {
    hostContextRef: hostContextAfterResume({
      startsReplyCycle: params.startsReplyCycle,
      current: params.currentRef,
      carried: params.carriedRef,
    }),
  };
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
