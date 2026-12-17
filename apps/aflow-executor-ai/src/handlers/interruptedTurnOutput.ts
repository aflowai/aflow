/**
 * Output an interrupted run of a turn left at the end of conversation history.
 *
 * A turn's assistant atom carries its turn number, and the orchestrator
 * advances the number only once it has applied the turn's decision. Output
 * stamped with the number of the turn now running was therefore written by a
 * run whose decision never took effect, such as one a stack restart cut off.
 * Replaying it would end the request on that assistant message, which a model
 * without prefill refuses on every retry. Output of a finished turn carries an
 * earlier number and stays.
 */
import type { PayloadStore } from '@aflow/payload-store';
import type { AiConversationStateV1, AiMessageAtomV1 } from '@aflow/schemas';

/**
 * One dropped assistant atom, described without its content: the log carries
 * this record, and the message text and tool arguments can hold user data and
 * secrets. Its batch payload stays in the store at `ref`, so an audit of the
 * restart can read the whole message there.
 */
export interface InterruptedTurnOutput {
  atomId: string;
  sourceId: string;
  sourceKind: AiMessageAtomV1['sourceKind'];
  ref: string;
  /** The turn that wrote it, which is the turn now running again. */
  interruptedTurnNumber: number;
  /** UTF-8 bytes of the message content, each non-text part counted as its JSON. */
  textBytes: number;
  toolCallNames: string[];
}

/**
 * Remove the trailing assistant atoms the running turn already committed from
 * `state` (the live state the turn stores), and return what was removed.
 */
export async function dropInterruptedTurnOutput(
  state: AiConversationStateV1,
  payloadStore: PayloadStore,
  turnNumber: number,
): Promise<InterruptedTurnOutput[]> {
  const committed = state.history.atoms;
  let keep = committed.length;
  while (keep > 0) {
    const atomRef = committed[keep - 1]!;
    if (atomRef.sourceKind !== 'assistant_turn' || atomRef.turnNumber !== turnNumber) break;
    keep--;
  }
  if (keep === committed.length) return [];

  const dropping = committed.slice(keep);
  const batches = new Map<string, AiMessageAtomV1[]>();
  for (const ref of new Set(dropping.map((a) => a.ref))) {
    const payload = await payloadStore.retrieve(ref);
    batches.set(
      ref,
      Array.isArray(payload) ? (payload as AiMessageAtomV1[]) : [payload as AiMessageAtomV1],
    );
  }

  const dropped = dropping.map((atomRef): InterruptedTurnOutput => {
    const atom = batches.get(atomRef.ref)?.find((a) => a.atomId === atomRef.atomId);
    if (atom) delete state.seenSourceIds[atom.sourceId];
    return {
      atomId: atomRef.atomId,
      sourceId: atom?.sourceId ?? `turn:${String(turnNumber)}`,
      sourceKind: atom?.sourceKind ?? 'assistant_turn',
      ref: atomRef.ref,
      interruptedTurnNumber: turnNumber,
      textBytes: Buffer.byteLength(
        (atom?.message.parts ?? [])
          .map((part) => (part.kind === 'text' ? part.text : JSON.stringify(part)))
          .join('\n'),
        'utf8',
      ),
      toolCallNames: (atom?.message.toolCalls ?? []).map((call) => call.name),
    };
  });
  state.history.atoms = committed.slice(0, keep);
  return dropped;
}
