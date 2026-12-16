import { describe, it, expect, vi } from 'vitest';
import type {
  AiConversationStateV1,
  AiMessageAtomV1,
  AiToolResultEnvelopeV1,
  SessionId,
  StepExecutionId,
  TenantId,
} from '@aflow/schemas';
import { MEMORY_READ_OPERATION_ID, textMessage, toolResultMessage } from '@aflow/schemas';
import { createMemoryPayloadStore, type PayloadStore } from '@aflow/payload-store';
import type { AIClient } from '@aflow/ai-client';
import { notesWrittenIn, triggerCompaction } from './compaction.js';
import { RETENTION_POLICY } from './retentionPolicy.js';

// S6c (G7): the compaction restore names each memory document the agent
// wrote with memory.store.put, by its path and the first line its receipt
// reported.

const TENANT = 'tenant-s6c' as TenantId;
const RUN = 'run-s6c' as SessionId;
const PUT = 'memory.store.put';

/** A small receipt reaches history whole, as JSON. */
function inlineReceipt(path: string, data: string): string {
  return JSON.stringify({
    id: '00000000-0000-4000-8000-000000000001',
    path,
    version: 1,
    contentHash: 'sha256:abc',
    sizeBytes: data.length,
    embeddingStatus: 'pending',
    data,
  });
}

/** A large receipt reaches history as buildMemorySummary's shaped preview. */
function foldedReceipt(path: string, toolCallId: string, preview: string): string {
  return [
    `[Memory ${path} — 18.2 KB — 412 lines]`,
    `To read content: memory.store.get({ target: { path: "/run/outputs/${toolCallId}/data" }, view: "content", lineRange: { startLine: 1, endLine: 100 } })`,
    `To load in compute: inputPaths: ["/run/outputs/${toolCallId}/data"]`,
    'Preview (first 5 lines):',
    preview,
  ].join('\n');
}

function putExchange(
  turnNumber: number,
  toolCallId: string,
  summary: string,
  status: AiToolResultEnvelopeV1['status'] = 'SUCCEEDED',
): AiMessageAtomV1[] {
  const envelope: AiToolResultEnvelopeV1 = {
    kind: 'tool_result',
    toolCallId,
    toolName: PUT,
    operationId: PUT,
    status,
    durationMs: 80,
    outputPath: `/run/outputs/${toolCallId}`,
    summary,
  };
  return [
    {
      schemaVersion: 1,
      atomId: `asst-${toolCallId}`,
      role: 'assistant',
      sourceId: `turn:${String(turnNumber)}`,
      sourceKind: 'assistant_turn',
      message: {
        role: 'assistant',
        parts: [{ kind: 'json', json: { action: 'invoke_steps' } }],
        toolCalls: [{ toolCallId, name: PUT, argumentsJson: { path: 'x' } }],
      },
      createdAtMs: turnNumber * 1000,
      turnNumber,
    },
    {
      schemaVersion: 1,
      atomId: `res-${toolCallId}`,
      role: 'tool',
      sourceId: toolCallId,
      sourceKind: 'tool_result',
      message: toolResultMessage(envelope),
      createdAtMs: turnNumber * 1000 + 1,
      turnNumber,
    },
  ];
}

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

/** Conversation turns that give a range enough content to compact. */
function filler(from: number, to: number): AiMessageAtomV1[] {
  const atoms: AiMessageAtomV1[] = [];
  for (let t = from; t <= to; t++) {
    atoms.push(t % 2 === 0 ? userAtom(t, `note ${String(t)}`) : assistantTextAtom(t));
  }
  return atoms;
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

async function stateOver(
  mem: PayloadStore,
  atoms: AiMessageAtomV1[],
  turnNumber: number,
): Promise<AiConversationStateV1> {
  const ref = await mem.store({
    tenantId: TENANT,
    runId: RUN,
    stepExecutionId: 'seed' as StepExecutionId,
    attempt: 1,
    kind: 'history',
    data: atoms,
  });
  return {
    schemaVersion: 1,
    conversationId: 'c-s6c',
    turnNumber,
    context: {},
    seenSourceIds: {},
    history: {
      maxAtomsStructural: RETENTION_POLICY.maxAtomsStructural,
      atoms: atoms.map((a) => ({
        atomId: a.atomId,
        ref,
        role: a.role,
        sourceKind: a.sourceKind,
        hash: 'h',
        createdAtMs: a.createdAtMs,
        ...(a.turnNumber !== undefined ? { turnNumber: a.turnNumber } : {}),
      })),
    },
  };
}

async function compact(
  mem: PayloadStore,
  state: AiConversationStateV1,
  atoms: AiMessageAtomV1[],
  execId: string,
): Promise<AiMessageAtomV1> {
  const compacted = await triggerCompaction(
    {
      payloadStore: mem,
      tenantId: TENANT,
      runId: RUN,
      stepId: 'agent',
      stepExecutionId: execId,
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
  const restoreRef = state.history.atoms.find((a) => a.sourceKind === 'compaction_restore')!;
  const batch = (await mem.retrieve(restoreRef.ref as never)) as AiMessageAtomV1[];
  return batch.find((a) => a.atomId === restoreRef.atomId)!;
}

function textOf(atom: AiMessageAtomV1): string {
  return atom.message.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('\n');
}

/** The restore's "Notes written" entries, as the Context tab shows them. */
function notesLines(restore: string): string[] {
  const lines = restore.split('\n');
  const start = lines.indexOf('- Notes written:');
  if (start < 0) return [];
  const entries: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('  - ')) break;
    entries.push(line.slice(4));
  }
  return entries;
}

describe('S6c — the compaction restore names the notes the agent wrote', () => {
  it('names a document written in the compacted range by its path and first line', async () => {
    const mem = createMemoryPayloadStore();
    const atoms: AiMessageAtomV1[] = [userAtom(0, 'TASK: plan the release')];
    atoms.push(
      ...putExchange(
        2,
        'put1_0',
        inlineReceipt('/notes/release-plan.md', '\n# Release plan\n- freeze on Friday\n'),
      ),
    );
    atoms.push(
      ...putExchange(
        3,
        'put2_0',
        foldedReceipt('/notes/findings.md', 'put2_0', '## Findings so far\nThe cache misses.'),
      ),
    );
    atoms.push(...filler(4, 14), ...filler(17, 19));
    const state = await stateOver(mem, atoms, 20);

    const restore = textOf(await compact(mem, state, atoms, 'exec-s6c'));

    expect(state.history.atoms.some((a) => a.atomId === 'res-put1_0')).toBe(false);
    expect(notesLines(restore)).toEqual([
      '/notes/release-plan.md → # Release plan',
      '/notes/findings.md → ## Findings so far',
    ]);
    const verified = restore.slice(0, restore.indexOf('### Summary'));
    expect(verified).toContain('- Notes written:');
  });

  it('keeps naming a note after a later compaction supersedes the restore that named it', async () => {
    const mem = createMemoryPayloadStore();
    const first: AiMessageAtomV1[] = [userAtom(0, 'TASK: plan the release')];
    first.push(
      ...putExchange(2, 'put1_0', inlineReceipt('/notes/release-plan.md', '# Release plan')),
    );
    first.push(...filler(4, 14), ...filler(17, 19));
    const state = await stateOver(mem, first, 20);
    const firstRestore = await compact(mem, state, first, 'exec-1');

    const later: AiMessageAtomV1[] = [
      ...putExchange(21, 'put3_0', inlineReceipt('/notes/decisions.md', 'Decisions\nship v2')),
      ...filler(22, 34),
      ...filler(37, 39),
    ];
    const laterRef = await mem.store({
      tenantId: TENANT,
      runId: RUN,
      stepExecutionId: 'later' as StepExecutionId,
      attempt: 1,
      kind: 'history',
      data: later,
    });
    for (const a of later) {
      state.history.atoms.push({
        atomId: a.atomId,
        ref: laterRef,
        role: a.role,
        sourceKind: a.sourceKind,
        hash: 'h',
        createdAtMs: a.createdAtMs,
        turnNumber: a.turnNumber!,
      });
    }
    state.turnNumber = 40;
    const kept = new Set(state.history.atoms.map((a) => a.atomId));
    const hydrated = [...first, firstRestore, ...later].filter((a) => kept.has(a.atomId));

    const restore = textOf(await compact(mem, state, hydrated, 'exec-2'));

    expect(restore).toContain('summary #2');
    expect(notesLines(restore)).toEqual([
      '/notes/release-plan.md → # Release plan',
      '/notes/decisions.md → Decisions',
    ]);
  });

  it('names no document whose write failed', () => {
    const notes = notesWrittenIn([
      ...putExchange(2, 'ok_0', inlineReceipt('/notes/a.md', 'A')),
      ...putExchange(3, 'bad_0', inlineReceipt('/notes/b.md', 'B'), 'FAILED'),
    ]);
    expect(notes).toEqual([{ path: '/notes/a.md', firstLine: 'A', fromTurn: 2 }]);
  });

  it('leaves the line out while the turn that wrote a document is still in history', async () => {
    const mem = createMemoryPayloadStore();
    const atoms: AiMessageAtomV1[] = [userAtom(0, 'TASK: read only')];
    atoms.push(...filler(2, 14), ...filler(17, 17));
    atoms.push(...putExchange(18, 'recent_0', inlineReceipt('/notes/recent.md', 'Recent')));
    atoms.push(...filler(19, 19));
    const state = await stateOver(mem, atoms, 20);

    const restore = textOf(await compact(mem, state, atoms, 'exec-none'));

    expect(restore).not.toContain('Notes written');
    expect(state.history.atoms.some((a) => a.atomId === 'res-recent_0')).toBe(true);
  });
});
