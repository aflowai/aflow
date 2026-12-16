/**
 * Plan 352, the Anthropic slice: a turn on a model whose catalog entry takes
 * explicit cache breakpoints marks the end of its stable tiers and the end of
 * its stored history, and the newest messages sit after the last mark. A turn
 * on any other model sends what it sent before.
 */
import { describe, it, expect, vi } from 'vitest';
import type { ExecutorContext } from '@aflow/executor-runtime';
import { createDefaultModelCatalog, type ChatMessage } from '@aflow/ai-client';
import { createMemoryPayloadStore, type PayloadStore } from '@aflow/payload-store';
import {
  textMessage,
  type AiConversationStateV1,
  type AiMessageAtomV1,
  type SessionId,
  type StepExecutionId,
  type TenantId,
} from '@aflow/schemas';
import type { AgentTurnInput } from '../schema.js';
import type { HandlerDeps } from './types.js';
import { prepareAgentRequest } from './agentTurnRequest.js';
import { handleAgentTurn } from './agentTurn.js';
import { agentTurnCacheStrategy } from './agentTurnModel.js';
import { confineHistoryBreakpoint, mergeConsecutiveMessages } from './agentMessageConversion.js';
import { enforceToolResultAdjacency } from './nativeFcMessagePatch.js';
import { getAIClientForContext } from '../aiClient.js';

vi.mock('../aiClient.js', () => ({
  getAIClientForContext: vi.fn(),
}));

const tenantId = 'tenant-cache';
const runId = 'run-cache';
const runningTurn = 4;

function makeCtx(): ExecutorContext {
  return {
    job: { tenantId, runId, stepId: 'agent-1', stepExecutionId: 'step-exec-cache', attempt: 1 },
    runId,
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    emitRunEvent: vi.fn().mockResolvedValue(undefined),
    emitLiveDelta: vi.fn().mockResolvedValue(undefined),
    writePayload: vi.fn().mockResolvedValue('inline:test'),
  } as unknown as ExecutorContext;
}

function atom(
  atomId: string,
  sourceKind: AiMessageAtomV1['sourceKind'],
  turnNumber: number,
  message: AiMessageAtomV1['message'],
): AiMessageAtomV1 {
  return {
    schemaVersion: 1,
    atomId,
    role: message.role,
    sourceId: `${atomId}:source`,
    sourceKind,
    message,
    createdAtMs: turnNumber + 1,
    turnNumber,
  };
}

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

const askedEarlier = atom('u-3', 'user_input', 3, textMessage('user', 'Ship it'));
const repliedEarlier = atom('a-3', 'assistant_turn', 3, textMessage('assistant', 'Shipped.'));

function turnInput(conversationStateRef: string, overrides: Partial<AgentTurnInput> = {}) {
  return {
    prompt: 'Steer the space',
    availableTools: [],
    policy: { maxToolCallsPerTurn: 5, allowParallel: true, maxParallel: 2, allowComplete: true },
    contextBlocks: [
      { key: 'SpaceContext', content: { space: 'desk' } },
      { key: 'FlowRunContext', content: { runId }, cacheHint: 'run_stable' as const },
      { key: 'HelmsmanAttention', content: 'Nothing pending.', cacheHint: 'volatile' as const },
    ],
    newUserInput: {
      userInputId: `run:${runId}:step:agent-1:turn:${String(runningTurn)}`,
      text: 'Now publish it',
      createdAtMs: 10,
    },
    turnTimestamp: '2026-12-16T10:00:00.000Z',
    turnNumber: runningTurn,
    model: 'sonnet',
    conversationStateRef,
    ...overrides,
  } as AgentTurnInput;
}

async function prepare(
  atoms: AiMessageAtomV1[],
  cacheBreakpoints: boolean,
  overrides: Partial<AgentTurnInput> = {},
) {
  const payloadStore = createMemoryPayloadStore();
  const stateRef = await persistConversation(payloadStore, atoms);
  const deps: HandlerDeps = { payloadStore, handleError: vi.fn(), validateToolArgs: () => null };
  return prepareAgentRequest(makeCtx(), deps, turnInput(stateRef, overrides), {
    useNativeFC: true,
    provider: 'anthropic',
    model: 'sonnet',
    acceptsAssistantPrefill: false,
    cacheBreakpoints,
  });
}

const flagged = (messages: ChatMessage[]) =>
  messages.filter((m) => m.role !== 'system' && m.cacheBreakpoint === true);

describe('which models take breakpoints is catalog data', () => {
  it('marks every Anthropic model and no model of another provider', () => {
    const catalog = createDefaultModelCatalog();
    for (const model of catalog.listModels()) {
      expect(model.capabilities.cacheBreakpoints === true).toBe(model.provider === 'anthropic');
    }
  });
});

describe('the end of stored history', () => {
  it('flags the last stored message, and nothing of this turn', async () => {
    const prepared = await prepare([askedEarlier, repliedEarlier], true);
    const messages = prepared.sanitizedMessages;
    expect(flagged(messages)).toEqual([
      { role: 'assistant', content: 'Shipped.', cacheBreakpoint: true },
    ]);
    const flaggedAt = messages.findIndex((m) => m.role !== 'system' && m.cacheBreakpoint);
    const tail = messages.slice(flaggedAt + 1).map((m) => m.content);
    expect(tail.join('\n')).toContain('Now publish it');
    expect(tail.join('\n')).toContain('helmsman_attention');
    expect(tail.join('\n')).toContain('[Current time: 2026-12-16 10:00:00 UTC]');
    expect(prepared.cacheTierEnds).toEqual([2, 3]);
  });

  it('keeps inputs an interrupted attempt of this turn committed in the tail', async () => {
    const askedNow = atom('u-4', 'user_input', runningTurn, textMessage('user', 'Now publish it'));
    const prepared = await prepare([askedEarlier, repliedEarlier, askedNow], true, {
      newUserInput: undefined,
    });
    expect(flagged(prepared.sanitizedMessages)).toEqual([
      { role: 'assistant', content: 'Shipped.', cacheBreakpoint: true },
    ]);
  });

  it('flags nothing when this turn inserts active memory ahead of all stored history', async () => {
    const prepared = await prepare([askedEarlier, repliedEarlier], true, {
      newUserInput: undefined,
      activeMemoryInjection: { anchorText: 'What do you remember?', memoryText: 'Notes.' },
    });
    expect(flagged(prepared.sanitizedMessages)).toEqual([]);
  });

  it('flags nothing on a first turn with no stored history', async () => {
    const prepared = await prepare([], true);
    expect(flagged(prepared.sanitizedMessages)).toEqual([]);
  });

  it('sends a model without breakpoints the same messages, with no flag', async () => {
    const withBreakpoints = await prepare([askedEarlier, repliedEarlier], true);
    const without = await prepare([askedEarlier, repliedEarlier], false);
    expect(JSON.stringify(without.sanitizedMessages)).not.toContain('cacheBreakpoint');
    const unflagged = withBreakpoints.sanitizedMessages.map((m) => {
      if (m.role === 'system') return m;
      const { cacheBreakpoint: _flag, ...rest } = m;
      return rest;
    });
    expect(JSON.stringify(without.sanitizedMessages)).toBe(JSON.stringify(unflagged));
  });
});

describe('the flag never covers newest content', () => {
  it('drops when a newer message merges into the flagged one', () => {
    const merged = mergeConsecutiveMessages([
      { role: 'user', content: 'stored', cacheBreakpoint: true },
      { role: 'user', content: 'newest' },
    ]);
    expect(merged).toEqual([{ role: 'user', content: 'stored\n\nnewest' }]);
  });

  it('moves onto the merged message when the flagged one merges into an earlier one', () => {
    const merged = mergeConsecutiveMessages([
      { role: 'user', content: 'older' },
      { role: 'user', content: 'stored', cacheBreakpoint: true },
      { role: 'assistant', content: 'newest' },
    ]);
    expect(merged[0]).toEqual({ role: 'user', content: 'older\n\nstored', cacheBreakpoint: true });
  });

  it('drops when a repair moves a result of this turn ahead of the flagged message', () => {
    const call: ChatMessage = {
      role: 'assistant',
      content: null,
      toolCalls: [{ id: 'c_0', type: 'function', function: { name: 'q', arguments: '{}' } }],
    };
    const before: ChatMessage[] = [
      { role: 'user', content: 'go' },
      call,
      { role: 'assistant', content: 'stored reply', cacheBreakpoint: true },
      { role: 'tool', toolCallId: 'c_0', name: 'q', content: 'late result' },
    ];
    const after = confineHistoryBreakpoint(before, enforceToolResultAdjacency(before));
    expect(flagged(after)).toEqual([]);
  });

  it('stays when the repair moves nothing of the tail ahead of it', () => {
    const before: ChatMessage[] = [
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'c_0', type: 'function', function: { name: 'q', arguments: '{}' } }],
        cacheBreakpoint: true,
      },
      { role: 'tool', toolCallId: 'c_0', name: 'q', content: 'result' },
    ];
    const after = confineHistoryBreakpoint(before, enforceToolResultAdjacency(before));
    expect(flagged(after)).toHaveLength(1);
  });
});

describe('the strategy an agent turn sends', () => {
  it('asks for the tier ends and the history mark on a breakpoint model', () => {
    expect(agentTurnCacheStrategy(true, [2, 3], undefined)).toEqual({
      breakpoint: { type: 'ephemeral' },
      systemTierEnds: [2, 3],
      historyBreakpoint: true,
      historyMark: { type: 'ephemeral' },
    });
  });

  it('keeps the history mark on the five-minute default when the tier marks take 1h', () => {
    expect(agentTurnCacheStrategy(true, [2, 3], Date.now())).toEqual({
      breakpoint: { type: 'ephemeral', ttl: '1h' },
      systemTierEnds: [2, 3],
      historyBreakpoint: true,
      historyMark: { type: 'ephemeral' },
    });
  });

  it('asks for nothing on any other model', () => {
    expect(agentTurnCacheStrategy(false, [2, 3], Date.now())).toBeUndefined();
  });

  async function runTurn(modelDef: {
    id: string;
    provider: string;
    capabilities: Record<string, boolean>;
  }) {
    const payloadStore = createMemoryPayloadStore();
    const stateRef = await persistConversation(payloadStore, [askedEarlier, repliedEarlier]);
    const deps: HandlerDeps = {
      payloadStore,
      handleError: vi.fn().mockImplementation(async (_c, _l, e) => {
        throw e;
      }),
      validateToolArgs: () => null,
    };
    async function* stream() {
      yield { type: 'text_delta' as const, delta: '' };
    }
    const generateTextStream = vi.fn().mockReturnValue({
      stream: stream(),
      response: Promise.resolve({
        content: null,
        toolCalls: [
          {
            id: 'call_1',
            type: 'function' as const,
            function: { name: 'pause_for_input', arguments: '{"message":"need input"}' },
          },
        ],
        finishReason: 'tool_calls' as const,
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        model: modelDef.id,
        provider: modelDef.provider,
      }),
    });
    vi.mocked(getAIClientForContext).mockResolvedValue({
      contextWindowFor: () => undefined,
      getModel: () => modelDef,
      generateTextStream,
      generateJson: vi.fn(),
    } as never);

    const result = await handleAgentTurn(
      makeCtx(),
      turnInput(stateRef, { model: modelDef.id }),
      deps,
    );
    expect(result.status).toBe('SUCCEEDED');
    expect(generateTextStream).toHaveBeenCalledTimes(1);
    return generateTextStream.mock.calls[0]![0] as {
      messages: ChatMessage[];
      cacheStrategy?: unknown;
    };
  }

  it('marks the stable prefix of a turn on an Anthropic model', async () => {
    const request = await runTurn({
      id: 'claude-sonnet-5-5',
      provider: 'anthropic',
      capabilities: { functionCalling: true, cacheBreakpoints: true },
    });
    expect(request.cacheStrategy).toEqual({
      breakpoint: { type: 'ephemeral' },
      systemTierEnds: [2, 3],
      historyBreakpoint: true,
      historyMark: { type: 'ephemeral' },
    });
    expect(flagged(request.messages)).toEqual([
      { role: 'assistant', content: 'Shipped.', cacheBreakpoint: true },
    ]);
  });

  it('leaves a turn on a model of another provider without any mark', async () => {
    const request = await runTurn({
      id: 'glm-5',
      provider: 'fireworks',
      capabilities: { functionCalling: true },
    });
    expect(request).not.toHaveProperty('cacheStrategy');
    expect(JSON.stringify(request.messages)).not.toContain('cacheBreakpoint');
  });
});
