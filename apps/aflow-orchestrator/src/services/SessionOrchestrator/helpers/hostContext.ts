import { HostContextSchema, hostContextAfterResume, type HostContext } from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

/**
 * Paused steps a person answers with a message. The agent turn waits for the
 * next message, `user.interaction.ask` and `user.input.request` hold the
 * agent's question (`human.chat.ask` pauses on the first), and
 * `agent.control.signal_blocked` waits for word on what blocked it. An
 * answer to any of them is what the user says next, so it starts a reply
 * cycle. An approval's decision is not a message, and continues the cycle.
 */
const MESSAGE_ANSWERED_OPERATIONS: ReadonlySet<string> = new Set([
  'ai.agent.turn',
  'user.interaction.ask',
  'user.input.request',
  'agent.control.signal_blocked',
]);

/** Whether a resume of a step running `operation` starts a reply cycle. */
export function resumeStartsReplyCycle(operation: string | undefined): boolean {
  return operation !== undefined && MESSAGE_ANSWERED_OPERATIONS.has(operation);
}

/**
 * What a log line may say about a host-context ref: whether it is inline or
 * stored, and for an inline one its size and top-level key names. Never its
 * contents, because an inline ref is the host's untrusted data in base64.
 */
export function describeHostContextRef(ref: string): string {
  if (!ref.startsWith('inline:')) return 'a stored host context';
  const body = ref.slice('inline:'.length);
  const bytes = Buffer.from(body, 'base64');
  let keys = 'unreadable';
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      keys = `keys [${Object.keys(value).join(', ')}]`;
    } else {
      keys = 'not an object';
    }
  } catch {
    /* the shape says unreadable */
  }
  return `an inline host context of ${String(bytes.length)} bytes, ${keys}`;
}

/**
 * The session's host-context ref after a resume, by `hostContextAfterResume`.
 *
 * A message starts a reply cycle: an answer to a step in
 * `MESSAGE_ANSWERED_OPERATIONS`, or a message queued while the session waits
 * on a workflow run. The session then takes the message's ref, or none. A
 * resume of another step, such as an answered approval, continues the cycle
 * and keeps the ref it has. A host context it carries is ignored and logged by
 * its shape. `undefined` clears the field.
 */
export function hostContextRefAfterResume(params: {
  startsReplyCycle: boolean;
  currentRef: string | undefined;
  carriedRef: string | undefined;
  runId: string;
}): { hostContextRef: string | undefined } {
  if (!params.startsReplyCycle && params.carriedRef) {
    getOrchestratorLogger().warn(
      `[hostContext] run ${params.runId}: ignored ${describeHostContextRef(params.carriedRef)}, ` +
        `carried mid-cycle. ` +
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
 * failure is logged with the ref's shape.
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
      `[hostContext] ${describeHostContextRef(hostContextRef)} is not a host context ` +
        `(${String(parsed.error.issues.length)} issue(s))`,
    );
  } catch (err) {
    getOrchestratorLogger().warn(
      `[hostContext] could not read ${describeHostContextRef(hostContextRef)}: ` +
        (err instanceof Error ? err.name : 'unknown error'),
    );
  }
  return undefined;
}
