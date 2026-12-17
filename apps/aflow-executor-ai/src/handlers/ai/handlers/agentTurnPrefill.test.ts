import { describe, it, expect, vi } from 'vitest';
import type { ExecutorContext } from '@aflow/executor-runtime';
import { createDefaultModelCatalog } from '@aflow/ai-client';
import { createMemoryPayloadStore, type PayloadStore } from '@aflow/payload-store';
import {
  assistantToolCallMessage,
  textMessage,
  type AiConversationStateV1,
  type AiMessageAtomV1,
  type SessionId,
  type StepExecutionId,
  type TenantId,
} from '@aflow/schemas';
import type { AgentTurnInput } from '../schema.js';
import type { HandlerDeps } from './types.js';
import { NO_NEW_MESSAGE_NOTE, endOnUserTurn, prepareAgentRequest } from './agentTurnRequest.js';

const tenantId = 'tenant-prefill';
const runId = 'run-prefill';
const stepExecutionId = 'step-exec-prefill';
const runningTurn = 4;

function makeCtx(): ExecutorContext {
  return {
    job: { tenantId, runId, stepId: 'agent-1', stepExecutionId, attempt: 1 },
    runId,
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
  } as unknown as ExecutorContext;
}

function atom(
  atomId: string,
  sourceKind: AiMessageAtomV1['sourceKind'],
  sourceId: string,
  turnNumber: number,
  message: AiMessageAtomV1['message'],
): AiMessageAtomV1 {
  return {
    schemaVersion: 1,
    atomId,
    role: message.role,
    sourceId,
    sourceKind,
    message,
    createdAtMs: turnNumber + 1,
    turnNumber,
  };
}

/** Persist atoms as committed history the way `storeTurn` does, and return the state ref. */
async function persistConversation(
  payloadStore: PayloadStore,
  atoms: AiMessageAtomV1[],
): Promise<string> {
  const scope = {
    tenantId: tenantId as TenantId,
    runId: runId as SessionId,
    stepExecutionId: 'step-exec-earlier' as StepExecutionId,
    attempt: 1,
  };
  const batchRef = await payloadStore.store({ ...scope, kind: 'history', data: atoms });
  const state: AiConversationStateV1 = {
    schemaVersion: 1,
    conversationId: `${tenantId}:${runId}:agent-1`,
    turnNumber: runningTurn,
    context: {},
    history: {
      maxAtomsStructural: 200,
      atoms: atoms.map((a) => ({
        atomId: a.atomId,
        ref: batchRef,
        role: a.role,
        sourceKind: a.sourceKind,
        hash: a.atomId,
        createdAtMs: a.createdAtMs,
        ...(a.turnNumber !== undefined ? { turnNumber: a.turnNumber } : {}),
      })),
    },
    seenSourceIds: Object.fromEntries(atoms.map((a) => [a.sourceId, true as const])),
  };
  return payloadStore.store({ ...scope, kind: 'state', data: state });
}

function input(conversationStateRef: string): AgentTurnInput {
  return {
    prompt: 'Steer the space',
    availableTools: [],
    policy: { maxToolCallsPerTurn: 5, allowParallel: true, maxParallel: 2, allowComplete: true },
    turnNumber: runningTurn,
    model: 'sonnet',
    conversationStateRef,
  };
}

const askedEarlier = atom(
  'u-3',
  'user_input',
  'run:r:step:s:turn:3',
  3,
  textMessage('user', 'Ship it'),
);
const finishedReply = atom(
  'a-3',
  'assistant_turn',
  'turn:3',
  3,
  textMessage('assistant', 'Shipped, and the review is open.'),
);
const askedNow = atom(
  'u-4',
  'user_input',
  `run:r:step:s:turn:${String(runningTurn)}`,
  runningTurn,
  textMessage('user', 'Now publish it'),
);
const interruptedReply = atom(
  'a-4',
  'assistant_turn',
  `turn:${String(runningTurn)}`,
  runningTurn,
  textMessage('assistant', 'Publishing now — the scan found'),
);

async function prepare(atoms: AiMessageAtomV1[], acceptsAssistantPrefill: boolean) {
  const payloadStore = createMemoryPayloadStore();
  const stateRef = await persistConversation(payloadStore, atoms);
  const deps: HandlerDeps = { payloadStore, handleError: vi.fn(), validateToolArgs: () => null };
  const ctx = makeCtx();
  const prepared = await prepareAgentRequest(ctx, deps, input(stateRef), {
    useNativeFC: true,
    provider: 'anthropic',
    model: 'sonnet',
    acceptsAssistantPrefill,
    cacheBreakpoints: false,
  });
  return { prepared, ctx };
}

describe('assistant prefill is a catalog capability', () => {
  it('leaves it off Anthropic Sonnet, so a request for it ends on a user turn', () => {
    const sonnet = createDefaultModelCatalog().getModel('sonnet');
    expect(sonnet?.provider).toBe('anthropic');
    expect(sonnet?.capabilities.assistantPrefill).not.toBe(true);
  });
});

describe('endOnUserTurn', () => {
  const conversation = [
    { role: 'user' as const, content: 'Ship it' },
    { role: 'assistant' as const, content: 'Shipped.' },
  ];

  it('ends a request for a model without prefill on a user turn and keeps the reply', () => {
    const sent = endOnUserTurn(conversation, false);
    expect(sent.at(-1)).toEqual({ role: 'user', content: NO_NEW_MESSAGE_NOTE });
    expect(sent.slice(0, -1)).toEqual(conversation);
  });

  it('leaves a request for a model with prefill as it is', () => {
    expect(endOnUserTurn(conversation, true)).toBe(conversation);
  });

  it('adds nothing to a request that already ends on a user turn', () => {
    const asked = [...conversation, { role: 'user' as const, content: 'Now publish it' }];
    expect(endOnUserTurn(asked, false)).toBe(asked);
  });
});

describe('prepareAgentRequest against the model prefill capability', () => {
  it('does not end a no-prefill request on the assistant message a finished turn left last', async () => {
    const { prepared } = await prepare([askedEarlier, finishedReply], false);
    const sent = prepared.sanitizedMessages;
    expect(sent.at(-1)).toEqual({ role: 'user', content: NO_NEW_MESSAGE_NOTE });
    expect(sent.at(-2)).toMatchObject({
      role: 'assistant',
      content: 'Shipped, and the review is open.',
    });
    expect(prepared.modelMessagesSnapshot.at(-1)?.role).toBe('user');
  });

  it('sends the same list unchanged to a model with prefill support', async () => {
    const { prepared } = await prepare([askedEarlier, finishedReply], true);
    expect(prepared.sanitizedMessages.at(-1)).toMatchObject({
      role: 'assistant',
      content: 'Shipped, and the review is open.',
    });
    expect(
      prepared.sanitizedMessages.some(
        (m) => m.role === 'user' && m.content === NO_NEW_MESSAGE_NOTE,
      ),
    ).toBe(false);
  });
});

describe('a resume after a restart interrupted the running turn', () => {
  it('drops the partial assistant output that turn persisted, and logs it with the turn', async () => {
    const { prepared, ctx } = await prepare(
      [askedEarlier, finishedReply, askedNow, interruptedReply],
      false,
    );

    const sent = prepared.sanitizedMessages;
    expect(sent.at(-1)).toMatchObject({ role: 'user', content: 'Now publish it' });
    expect(JSON.stringify(sent)).not.toContain('Publishing now');
    expect(sent.filter((m) => m.role === 'user' && m.content === NO_NEW_MESSAGE_NOTE)).toEqual([]);

    const state = prepared.store.getState();
    expect(state.history.atoms.map((a) => a.atomId)).toEqual(['u-3', 'a-3', 'u-4']);
    expect(state.seenSourceIds[interruptedReply.sourceId]).toBeUndefined();

    expect(ctx.log.warn).toHaveBeenCalledWith('agent_turn_interrupted_output_dropped', {
      tenantId,
      runId,
      stepExecutionId,
      turnNumber: runningTurn,
      interruptedTurnNumber: runningTurn,
      atomId: 'a-4',
      sourceId: `turn:${String(runningTurn)}`,
      sourceKind: 'assistant_turn',
      ref: expect.any(String),
      textBytes: Buffer.byteLength('Publishing now — the scan found', 'utf8'),
      toolCallNames: [],
    });
    expect(JSON.stringify(vi.mocked(ctx.log.warn).mock.calls)).not.toContain('Publishing now');
  });

  it('logs the names of the dropped tool calls and none of their arguments', async () => {
    const interruptedCall = atom(
      'a-4',
      'assistant_turn',
      `turn:${String(runningTurn)}`,
      runningTurn,
      assistantToolCallMessage(
        [
          {
            toolCallId: 'call-1',
            name: 'api.http.request',
            argumentsJson: { headers: { authorization: 'Bearer sk-secret-token' } },
          },
        ],
        'Calling the API',
      ),
    );
    const { prepared, ctx } = await prepare(
      [askedEarlier, finishedReply, askedNow, interruptedCall],
      false,
    );
    expect(prepared.store.getState().history.atoms.map((a) => a.atomId)).toEqual([
      'u-3',
      'a-3',
      'u-4',
    ]);

    expect(ctx.log.warn).toHaveBeenCalledWith(
      'agent_turn_interrupted_output_dropped',
      expect.objectContaining({
        toolCallNames: ['api.http.request'],
        textBytes: Buffer.byteLength('Calling the API', 'utf8'),
      }),
    );
    const logged = JSON.stringify(vi.mocked(ctx.log.warn).mock.calls);
    expect(logged).not.toContain('sk-secret-token');
    expect(logged).not.toContain('Calling the API');
  });

  it('keeps the complete assistant message of a finished turn', async () => {
    const { prepared, ctx } = await prepare([askedEarlier, finishedReply], true);
    expect(prepared.store.getState().history.atoms.map((a) => a.atomId)).toEqual(['u-3', 'a-3']);
    expect(prepared.sanitizedMessages.at(-1)).toMatchObject({
      role: 'assistant',
      content: 'Shipped, and the review is open.',
    });
    expect(ctx.log.warn).not.toHaveBeenCalledWith(
      'agent_turn_interrupted_output_dropped',
      expect.anything(),
    );
  });
});
