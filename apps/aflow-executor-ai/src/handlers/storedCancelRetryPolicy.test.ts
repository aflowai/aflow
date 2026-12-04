/**
 * An operator cancel wake-up stored before the retry policy rename holds a
 * name that reads as an order not to restart. Once delivered it stays in the
 * conversation as raw JSON and never meets the envelope parse again. Every
 * path into the model request has to read it as `cancel_ends_this_run_only`.
 */
import { describe, it, expect } from 'vitest';
import type { AiToolResultEnvelopeV1, SessionId, TenantId } from '@aflow/schemas';
import { createMemoryPayloadStore } from '@aflow/payload-store';
import { ConversationStateStore } from './conversationStateStore.js';
import { atomsAsSent } from './toolObservations.js';

const STORED = 'do_not_restart_without_explicit_user_instruction';

const storedEnvelope = {
  runId: 'run-a',
  outcome: 'cancelled',
  waiterId: 'waiter-1',
  cancellation: { cancelledBy: 'operator', retryPolicy: STORED },
};

function config(stepExecutionId: string) {
  return {
    payloadStore: createMemoryPayloadStore(),
    tenantId: 'tenant-1' as TenantId,
    runId: 'session-1' as SessionId,
    stepId: 'agent',
    stepExecutionId,
    attempt: 1,
  };
}

function waiterResult(toolCallId: string): AiToolResultEnvelopeV1 {
  return {
    kind: 'tool_result',
    toolCallId,
    toolName: 'workflow.run.start',
    operationId: 'workflow.run.start',
    status: 'SUCCEEDED',
    completedAtMs: 1,
    summary: JSON.stringify(storedEnvelope),
  };
}

describe('a stored operator cancel wake-up in the model request', () => {
  it('reaches the agent with the current retry policy on every path', async () => {
    const first = config('exec-1');
    const earlier = await ConversationStateStore.loadOrCreate(first);
    earlier.setTurnNumber(1);
    // The parked Helmsman's waiter wake-up, delivered as its tool result.
    earlier.appendToolResults([waiterResult('call-1')]);
    // A wake-up of a run started without waiting, delivered as data.
    earlier.appendUserInput({
      userInputId: 'run-wakeup:e1',
      text: JSON.stringify({ workflowRunWakeup: storedEnvelope }),
      createdAtMs: 1,
      origin: 'run_wakeup',
    });
    await earlier.assembleRequest('system', []);
    earlier.recordAssistantResponse({ action: 'pause_for_input', message: 'Noted.' }, 1);
    const { conversationStateRef } = await earlier.storeTurn();

    const store = await ConversationStateStore.loadOrCreate(
      { ...config('exec-2'), payloadStore: first.payloadStore },
      conversationStateRef,
    );
    store.setTurnNumber(2);
    // The same stored output read again, as `memory.run_output.get` returns it.
    store.appendToolResults([waiterResult('call-2')]);
    const request = await store.assembleRequest('system', [
      // Task data an upstream task produced from the run it waited on.
      { key: 'TaskInputs', content: { upstream: storedEnvelope } },
    ]);

    const sent = JSON.stringify(request.messages);
    expect(sent).not.toContain('do_not_restart');
    expect(sent.match(/cancel_ends_this_run_only/g)?.length).toBe(4);
    expect(JSON.stringify(atomsAsSent(store.getHydratedAtoms()))).not.toContain('do_not_restart');
  });
});
