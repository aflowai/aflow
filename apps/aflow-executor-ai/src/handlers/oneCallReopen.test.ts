import { describe, it, expect, vi } from 'vitest';
import type {
  AiConversationStateV1,
  AiMessageAtomV1,
  AiToolResultEnvelopeV1,
  SessionId,
  StepExecutionId,
  TenantId,
} from '@aflow/schemas';
import {
  getOperation,
  textMessage,
  toolResultMessage,
  MEMORY_READ_OPERATION_ID,
  RUN_OUTPUT_READ_OPERATION_ID,
} from '@aflow/schemas';
import {
  detectOutputFields,
  resolveMemoryPath,
  type PathResolveContext,
} from '@aflow/memory-paths';
import { createMemoryPayloadStore, type PayloadStore } from '@aflow/payload-store';
import type { AIClient } from '@aflow/ai-client';
import { triggerCompaction } from './compaction.js';
import { buildClearedExchangeNote, extractNoteReadPointers } from './exchangeClearing.js';
import { RETENTION_POLICY } from './retentionPolicy.js';

// S6a: every cleared or compacted result opens again in one call, through
// the envelope's /run/outputs path and the run's _tool_outputs index.

const TENANT = 'tenant-s6a' as TenantId;
const RUN = 'run-s6a' as SessionId;

/** A result with no `data` field, the generic shape a `/data` pointer could not read. */
const GENERIC_OUTPUT = { items: [{ id: 'a' }, { id: 'b' }], total: 2 };
/** An API-shaped result, whose body is its `data` field. */
const API_OUTPUT = { statusCode: 200, data: { title: 'Pull requests', count: 7 } };

interface StoredResult {
  toolCallId: string;
  operation: string;
  output: unknown;
}

/** The resolver the read ops run, over the run's _tool_outputs index and payloads. */
function runOutputsContext(results: StoredResult[]): PathResolveContext {
  const index = Object.fromEntries(
    results.map((r) => [
      r.toolCallId,
      {
        ref: `ref:${r.toolCallId}`,
        stepId: r.toolCallId,
        operation: r.operation,
        fields: detectOutputFields(r.output),
      },
    ]),
  );
  const payloads = new Map(results.map((r) => [`ref:${r.toolCallId}`, r.output]));
  return {
    tenantId: TENANT,
    runId: RUN,
    spaceId: 'space-s6a',
    payloadStore: {
      retrieve: async (ref: string) => {
        if (!payloads.has(ref)) throw new Error(`Not found: ${ref}`);
        return payloads.get(ref);
      },
    },
    memoryDocReader: { getByPath: async () => null },
    toolOutputIndexReader: { readToolOutputIndex: async () => index },
  };
}

/** The envelope the orchestrator writes for a stored result. */
function envelopeFor(
  r: StoredResult,
  summary: string = JSON.stringify(r.output),
): AiToolResultEnvelopeV1 {
  const outputFields = detectOutputFields(r.output);
  return {
    kind: 'tool_result',
    toolCallId: r.toolCallId,
    toolName: r.operation,
    operationId: r.operation,
    status: 'SUCCEEDED',
    durationMs: 120,
    outputPath: `/run/outputs/${r.toolCallId}`,
    ...(outputFields.length > 0 ? { outputFields } : {}),
    summary,
  };
}

function assistantAtom(turnNumber: number, r: StoredResult): AiMessageAtomV1 {
  return {
    schemaVersion: 1,
    atomId: `asst-${r.toolCallId}`,
    role: 'assistant',
    sourceId: `turn:${String(turnNumber)}`,
    sourceKind: 'assistant_turn',
    message: {
      role: 'assistant',
      parts: [{ kind: 'json', json: { action: 'invoke_steps' } }],
      toolCalls: [
        { toolCallId: r.toolCallId, name: r.operation, argumentsJson: { q: r.toolCallId } },
      ],
    },
    createdAtMs: turnNumber * 1000,
    turnNumber,
  };
}

function resultAtom(
  turnNumber: number,
  r: StoredResult,
  envelope = envelopeFor(r),
): AiMessageAtomV1 {
  return {
    schemaVersion: 1,
    atomId: `res-${r.toolCallId}`,
    role: 'tool',
    sourceId: r.toolCallId,
    sourceKind: 'tool_result',
    message: toolResultMessage(envelope),
    createdAtMs: turnNumber * 1000 + 1,
    turnNumber,
  };
}

function clearedNote(
  atoms: { assistant?: AiMessageAtomV1; results: AiMessageAtomV1[] },
  readOpId: string,
): string {
  const hydratedById = new Map<string, AiMessageAtomV1>();
  if (atoms.assistant) hydratedById.set(atoms.assistant.atomId, atoms.assistant);
  for (const r of atoms.results) hydratedById.set(r.atomId, r);
  const ex = {
    atomRefs: [
      ...(atoms.assistant
        ? [{ atomId: atoms.assistant.atomId, sourceKind: 'assistant_turn' }]
        : []),
      ...atoms.results.map((r) => ({ atomId: r.atomId, sourceKind: 'tool_result' })),
    ],
    ...(atoms.assistant ? { assistantAtom: atoms.assistant } : {}),
  };
  return buildClearedExchangeNote(ex, hydratedById, { availableReadOpId: readOpId });
}

/** The call a note teaches, as the op on the agent's surface accepts it. */
function acceptedBySurface(readOpId: string, args: { path: string; view: string }): boolean {
  return getOperation(readOpId)!.inputZod.safeParse(args).success;
}

describe('S6a — a cleared result opens again in one call', () => {
  it('reads a result with no data field back whole from the path its note names (G2, G3)', async () => {
    const stored = {
      toolCallId: 'gen1_0',
      operation: 'memory.store.query',
      output: GENERIC_OUTPUT,
    };
    const note = clearedNote(
      { assistant: assistantAtom(2, stored), results: [resultAtom(2, stored)] },
      MEMORY_READ_OPERATION_ID,
    );

    expect(note).toContain(
      "read: memory.store.get { path: '/run/outputs/gen1_0', view: 'content' }",
    );
    const [pointer, ...rest] = extractNoteReadPointers(note);
    expect(rest).toEqual([]);
    expect(pointer).toEqual({
      path: '/run/outputs/gen1_0',
      view: 'content',
      toolName: 'memory.store.query',
    });
    expect(acceptedBySurface(MEMORY_READ_OPERATION_ID, pointer!)).toBe(true);

    const read = await resolveMemoryPath(pointer!.path, runOutputsContext([stored]));
    expect(JSON.parse(read.content)).toEqual(GENERIC_OUTPUT);
  });

  it('reads an API-shaped result back through /data, the field its output has', async () => {
    const stored = { toolCallId: 'api1_0', operation: 'api.http.call', output: API_OUTPUT };
    const note = clearedNote(
      { assistant: assistantAtom(2, stored), results: [resultAtom(2, stored)] },
      RUN_OUTPUT_READ_OPERATION_ID,
    );

    const [pointer] = extractNoteReadPointers(note);
    expect(pointer?.path).toBe('/run/outputs/api1_0/data');
    expect(acceptedBySurface(RUN_OUTPUT_READ_OPERATION_ID, pointer!)).toBe(true);

    const read = await resolveMemoryPath(pointer!.path, runOutputsContext([stored]));
    expect(JSON.parse(read.content)).toEqual(API_OUTPUT.data);
  });

  it('teaches the outline for a result that was folded at arrival', () => {
    const stored = {
      toolCallId: 'big1_0',
      operation: 'memory.store.query',
      output: GENERIC_OUTPUT,
    };
    const folded = resultAtom(2, stored, envelopeFor(stored, '[Large result — 48 KB] items[2]'));
    const note = clearedNote(
      { assistant: assistantAtom(2, stored), results: [folded] },
      MEMORY_READ_OPERATION_ID,
    );

    expect(extractNoteReadPointers(note)).toEqual([
      { path: '/run/outputs/big1_0', view: 'outline', toolName: 'memory.store.query' },
    ]);
  });

  it('gives a result whose call was cleared earlier the same read line (G1)', async () => {
    const stored = { toolCallId: 'ro1_0', operation: 'memory.store.query', output: GENERIC_OUTPUT };
    const note = clearedNote({ results: [resultAtom(2, stored)] }, MEMORY_READ_OPERATION_ID);

    expect(note).toContain('1 earlier tool result cleared to save space.');
    expect(note).toContain(
      "read: memory.store.get { path: '/run/outputs/ro1_0', view: 'content' }",
    );
    expect(note).not.toContain('$ref');
    const [pointer] = extractNoteReadPointers(note);
    expect(pointer?.toolName).toBe('memory.store.query');

    const read = await resolveMemoryPath(pointer!.path, runOutputsContext([stored]));
    expect(JSON.parse(read.content)).toEqual(GENERIC_OUTPUT);
  });
});

function userAtom(turnNumber: number, text: string): AiMessageAtomV1 {
  return {
    schemaVersion: 1,
    atomId: `user-${String(turnNumber)}`,
    role: 'user',
    sourceId: `u${String(turnNumber)}`,
    sourceKind: 'user_input',
    message: textMessage('user', text),
    createdAtMs: turnNumber * 1000,
    turnNumber,
  };
}

function assistantTextAtom(turnNumber: number): AiMessageAtomV1 {
  const text = `step ${String(turnNumber)}`;
  return {
    schemaVersion: 1,
    atomId: `asst-text-${String(turnNumber)}`,
    role: 'assistant',
    sourceId: `turn:${String(turnNumber)}`,
    sourceKind: 'assistant_turn',
    message: {
      role: 'assistant',
      parts: [
        { kind: 'text', text },
        { kind: 'json', json: { action: 'pause_for_input', message: text } },
      ],
    },
    createdAtMs: turnNumber * 1000,
    turnNumber,
  };
}

async function storeBatch(mem: PayloadStore, atoms: AiMessageAtomV1[]): Promise<string> {
  return await mem.store({
    tenantId: TENANT,
    runId: RUN,
    stepExecutionId: 'seed' as StepExecutionId,
    attempt: 1,
    kind: 'history',
    data: atoms,
  });
}

function mockClient(): AIClient {
  return {
    generateText: vi.fn().mockResolvedValue({
      content: '## What Was Accomplished\n- compressed',
      usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70 },
      model: 'flash-lite',
      provider: 'google',
    }),
  } as unknown as AIClient;
}

describe('S6a — a compacted result opens again in one call', () => {
  it('names each compacted result in the restore by a read the stored output answers', async () => {
    const mem = createMemoryPayloadStore();
    const generic = { toolCallId: 'cg_0', operation: 'memory.store.query', output: GENERIC_OUTPUT };
    const api = { toolCallId: 'ca_0', operation: 'api.http.call', output: API_OUTPUT };

    const atoms: AiMessageAtomV1[] = [userAtom(0, 'TASK: list the open pull requests')];
    atoms.push(assistantAtom(2, generic), resultAtom(2, generic));
    atoms.push(assistantAtom(3, api), resultAtom(3, api));
    for (let t = 4; t <= 14; t++) {
      atoms.push(t % 2 === 0 ? userAtom(t, `note ${String(t)}`) : assistantTextAtom(t));
    }
    for (let t = 17; t <= 19; t++) atoms.push(assistantTextAtom(t));

    const seedRef = await storeBatch(mem, atoms);
    const state: AiConversationStateV1 = {
      schemaVersion: 1,
      conversationId: 'c-s6a',
      turnNumber: 20,
      context: {},
      seenSourceIds: {},
      history: {
        maxAtomsStructural: RETENTION_POLICY.maxAtomsStructural,
        atoms: atoms.map((a) => ({
          atomId: a.atomId,
          ref: seedRef,
          role: a.role,
          sourceKind: a.sourceKind,
          hash: 'h',
          createdAtMs: a.createdAtMs,
          ...(a.turnNumber !== undefined ? { turnNumber: a.turnNumber } : {}),
        })),
      },
    };

    const compacted = await triggerCompaction(
      {
        payloadStore: mem,
        tenantId: TENANT,
        runId: RUN,
        stepId: 'agent',
        stepExecutionId: 'exec-s6a',
        attempt: 1,
        availableReadOpId: MEMORY_READ_OPERATION_ID,
      },
      state,
      atoms,
      undefined,
      mockClient(),
      'test-flow',
    );
    expect(compacted).toBeDefined();
    expect(state.history.atoms.some((a) => a.atomId === 'res-cg_0')).toBe(false);

    const restoreRef = state.history.atoms.find((a) => a.sourceKind === 'compaction_restore')!;
    const batch = (await mem.retrieve(restoreRef.ref as never)) as AiMessageAtomV1[];
    const restore = batch
      .find((a) => a.atomId === restoreRef.atomId)!
      .message.parts.map((p) => (p.kind === 'text' ? p.text : ''))
      .join('\n');

    const calls = [
      ...restore.matchAll(/memory\.store\.get \{ path: '([^']+)', view: '(content|outline)' \}/g),
    ].map((m) => ({ path: m[1]!, view: m[2]! }));
    expect(calls).toEqual(
      expect.arrayContaining([
        { path: '/run/outputs/cg_0', view: 'content' },
        { path: '/run/outputs/ca_0/data', view: 'content' },
      ]),
    );

    const ctx = runOutputsContext([generic, api]);
    for (const call of calls) {
      expect(acceptedBySurface(MEMORY_READ_OPERATION_ID, call)).toBe(true);
    }
    const genericRead = await resolveMemoryPath('/run/outputs/cg_0', ctx);
    expect(JSON.parse(genericRead.content)).toEqual(GENERIC_OUTPUT);
    const apiRead = await resolveMemoryPath('/run/outputs/ca_0/data', ctx);
    expect(JSON.parse(apiRead.content)).toEqual(API_OUTPUT.data);
  });
});

describe("S6a — the agent's surface names the one call", () => {
  it('the floor-granted run-output read tells the agent to make the note’s call as written', () => {
    const op = getOperation(RUN_OUTPUT_READ_OPERATION_ID)!;
    expect(op.semanticDescription).toContain(
      "A cleared or compacted result's note names the one call that reads it back.",
    );
    expect(op.semanticDescription).not.toContain('/data');
    expect(op.usage?.whenToUse?.[0]).toContain('cleared or compacted tool result');
  });
});
