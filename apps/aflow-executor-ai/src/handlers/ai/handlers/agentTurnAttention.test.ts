/**
 * Plan 352 §5.1: the request a turn sends is tools, the system prompt and the
 * stable context, then history with the attention update after the newest
 * message, then the unstored current-time note.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ExecutorContext } from '@aflow/executor-runtime';
import { createMemoryPayloadStore, type PayloadStore } from '@aflow/payload-store';
import { AgentTurnInputSchema } from '../schema.js';
import type { HandlerDeps } from './types.js';
import { prepareAgentRequest } from './agentTurnRequest.js';

const TIMESTAMP = '2026-12-15T10:02:33.000Z';

function makeCtx(turn: number): ExecutorContext {
  return {
    job: {
      tenantId: 'tenant-1',
      runId: 'run-1',
      stepId: 'agent-1',
      stepExecutionId: `step-exec-${String(turn)}`,
      attempt: 1,
    },
    runId: 'run-1',
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
  } as unknown as ExecutorContext;
}

async function turn(
  payloadStore: PayloadStore,
  input: { turnNumber: number; conversationStateRef?: string; userText?: string },
) {
  const deps: HandlerDeps = {
    payloadStore,
    handleError: vi.fn(),
    validateToolArgs: () => null,
  };
  const params = AgentTurnInputSchema.parse({
    systemPrompt: 'You steer the space.',
    prompt: 'Steer.',
    availableTools: [],
    contextBlocks: [
      { key: 'SpaceContext', content: { space: 'Desk' }, cacheHint: 'stable' },
      { key: 'HelmsmanAttention: Workflow runs', content: 'run A', cacheHint: 'volatile' },
    ],
    ...(input.userText !== undefined
      ? {
          newUserInput: {
            userInputId: `u${String(input.turnNumber)}`,
            text: input.userText,
            createdAtMs: 1,
          },
        }
      : {}),
    ...(input.conversationStateRef ? { conversationStateRef: input.conversationStateRef } : {}),
    turnNumber: input.turnNumber,
    turnTimestamp: TIMESTAMP,
    model: 'sonnet',
  });
  return prepareAgentRequest(makeCtx(input.turnNumber), deps, params, {
    useNativeFC: true,
    provider: 'anthropic',
    model: 'sonnet',
    acceptsAssistantPrefill: false,
    cacheBreakpoints: false,
  });
}

function contents(messages: Array<{ role: string; content: unknown }>): string[] {
  return messages.map((m) =>
    typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
  );
}

describe('the message order of a turn with a volatile tier', () => {
  it('sends history, then the attention update, then the current time', async () => {
    const prepared = await turn(createMemoryPayloadStore(), { turnNumber: 0, userText: 'hello' });
    const sent = contents(prepared.originalMessages);
    const roles = prepared.originalMessages.map((m) => m.role);

    expect(roles).toEqual(['system', 'system', 'user', 'user', 'user']);
    expect(sent[1]).toContain('### SpaceContext');
    expect(sent.slice(0, 2).join('\n')).not.toContain('run A');
    expect(sent[2]).toBe('hello');
    expect(sent[3]).toMatch(
      /^<helmsman_attention>\n[\s\S]*### HelmsmanAttention: Workflow runs\nrun A\n<\/helmsman_attention>$/,
    );
    expect(sent[4]).toBe('[Current time: 2026-12-15 10:02:33 UTC]');
  });

  it('carries the clock on a turn with no new message, and appends no unchanged attention', async () => {
    const payloadStore = createMemoryPayloadStore();
    const first = await turn(payloadStore, { turnNumber: 0, userText: 'hello' });
    first.store.recordAssistantResponse({ action: 'complete', message: 'on it' }, 0);
    const { conversationStateRef } = await first.store.storeTurn();

    const second = await turn(payloadStore, { turnNumber: 1, conversationStateRef });
    const sent = contents(second.originalMessages);

    expect(sent.filter((c) => c.startsWith('<helmsman_attention>'))).toHaveLength(1);
    expect(sent.at(-1)).toBe('[Current time: 2026-12-15 10:02:33 UTC]');
    expect(second.originalMessages.at(-2)?.role).toBe('assistant');
  });
});
