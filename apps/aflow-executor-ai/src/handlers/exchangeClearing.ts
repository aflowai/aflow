import type {
  AiClearedToolCallV1,
  AiConversationStateV1,
  AiMessageAtomV1,
  AiMessageV1,
  AiToolResultEnvelopeV1,
} from '@aflow/schemas';
import {
  MEMORY_READ_OPERATION_ID,
  RUN_OUTPUT_READ_OPERATION_ID,
  computeToolCallArgsHash,
  getOperation,
  textMessage,
} from '@aflow/schemas';
import { buildOutline, type OutlineNode } from '@aflow/memory-paths';
import { RETENTION_POLICY, currentRunStartIndex } from './retentionPolicy.js';
import { clearedObservationOf, renderToolObservations } from './toolObservations.js';
import {
  ESTIMATED_CHARS_PER_TOKEN,
  estimateMessageTokens,
  estimateStringTokens,
} from './tokenEstimate.js';

export type AtomRef = AiConversationStateV1['history']['atoms'][number];

export interface Exchange {
  key: string;
  atomRefs: AtomRef[];
  turns: Set<number>;
  hasToolResult: boolean;
  /** Hydrated assistant atom (with toolCalls) when its producer turn survives. */
  assistantAtom?: AiMessageAtomV1;
}

/** Strip the trailing `_${index}` from a compact id, yielding its base `S`. */
function baseOfToolCallId(toolCallId: string): string | undefined {
  const m = /^(.+)_\d+$/.exec(toolCallId);
  return m ? m[1] : undefined;
}

export function exchangeKeyForAtom(
  ref: { atomId: string; sourceKind?: string | undefined },
  hydratedById: Map<string, AiMessageAtomV1>,
): string {
  const full = hydratedById.get(ref.atomId);
  if (ref.sourceKind === 'assistant_turn' && full?.message.toolCalls?.length) {
    const base = baseOfToolCallId(full.message.toolCalls[0]!.toolCallId);
    if (base) return base;
  }
  if (ref.sourceKind === 'tool_result' && full?.message.toolCallId) {
    const base = baseOfToolCallId(full.message.toolCallId);
    if (base) return base;
  }
  return `standalone:${ref.atomId}`;
}

/** The tool_result envelope embedded in a hydrated atom's json part. */
export function toolResultEnvelopeOfAtom(
  atom: AiMessageAtomV1,
): AiToolResultEnvelopeV1 | undefined {
  for (const part of atom.message.parts) {
    if (part.kind !== 'json') continue;
    const json = part.json as Record<string, unknown> | null;
    if (json?.['kind'] === 'tool_result') return json as unknown as AiToolResultEnvelopeV1;
  }
  return undefined;
}

/** Whether a hydrated tool_result atom's envelope reports a FAILED status. */
export function isFailedToolResultAtom(atom: AiMessageAtomV1): boolean {
  return toolResultEnvelopeOfAtom(atom)?.status === 'FAILED';
}

export const PROTECTION_CLASS = {
  /** Succeeded results of idempotent ops — cheapest to restore, safe to re-derive. */
  idempotent: 1,
  /** Succeeded results of unknown-idempotency ops (catalog lookup miss). */
  unknown: 2,
  /** Succeeded results of non-idempotent ops — clearing invites re-execution. */
  nonIdempotent: 3,
  /** Failed exchanges — kept longest; they prevent mistake repetition. */
  failed: 4,
  resurrected: 5,
} as const;

/**
 * Protection class of an exchange — the MOST protective class across its
 * results. Idempotency resolves via the catalog registry from the typed
 * envelope `operationId` (§4.4a); unresolved ids are `unknown`.
 */
export function exchangeProtectionClass(
  ex: Exchange,
  hydratedById: Map<string, AiMessageAtomV1>,
): number {
  let cls: number = PROTECTION_CLASS.idempotent;
  for (const ref of ex.atomRefs) {
    if (ref.sourceKind !== 'tool_result') continue;
    const full = hydratedById.get(ref.atomId);
    const envelope = full ? toolResultEnvelopeOfAtom(full) : undefined;
    if (!envelope) {
      cls = Math.max(cls, PROTECTION_CLASS.unknown);
      continue;
    }
    if (envelope.status === 'FAILED') {
      cls = Math.max(cls, PROTECTION_CLASS.failed);
      continue;
    }
    const idempotency = envelope.operationId
      ? (getOperation(envelope.operationId)?.idempotency ?? 'unknown')
      : 'unknown';
    cls = Math.max(
      cls,
      idempotency === 'idempotent'
        ? PROTECTION_CLASS.idempotent
        : idempotency === 'non_idempotent'
          ? PROTECTION_CLASS.nonIdempotent
          : PROTECTION_CLASS.unknown,
    );
  }
  return cls;
}

/**
 * The exchanges pressure clearing may take (§4.3). An exchange qualifies only
 * when all of these hold:
 * - it carries a tool result and has not been cleared before
 * - none of its atoms is pinned (§4.1)
 * - every turn it spans is older than the recency floor (Tier-1)
 * - it was created before the current run started, when there is one (§4.10)
 * - every one of its results, as sent, reaches the size threshold (§4.4)
 */
export function clearableExchanges(
  exchanges: Iterable<Exchange>,
  ctx: {
    atoms: readonly AtomRef[];
    currentTurn: number;
    pinned: ReadonlySet<string>;
    alreadyCleared: ReadonlySet<string>;
    sentById: Map<string, AiMessageAtomV1>;
  },
): Exchange[] {
  const runStart = currentRunStartIndex(ctx.atoms);
  const positionById = new Map(ctx.atoms.map((atom, index) => [atom.atomId, index]));
  const isLarge = (ref: AtomRef): boolean => {
    if (ref.sourceKind !== 'tool_result') return true;
    const sent = ctx.sentById.get(ref.atomId);
    return (
      sent !== undefined &&
      estimateMessageTokens(sent.message) >= RETENTION_POLICY.largeResultMinTokens
    );
  };
  const beforeCurrentRun = (ex: Exchange): boolean => {
    if (runStart === -1) return true;
    const firstPosition = Math.min(
      ...ex.atomRefs.map((a) => positionById.get(a.atomId) ?? Number.POSITIVE_INFINITY),
    );
    return firstPosition <= runStart;
  };
  return hardBudgetClearableExchanges(exchanges, ctx).filter((ex) => {
    const turns = [...ex.turns];
    if (turns.some((tn) => ctx.currentTurn - tn <= RETENTION_POLICY.keepRecentTurns)) return false;
    return beforeCurrentRun(ex) && ex.atomRefs.every(isLarge);
  });
}

/**
 * The exchanges the hard-budget pass may take (§4.7): any uncleared exchange
 * with a tool result and no pinned atom. The recency floor, the current run
 * and the size threshold do not bind here, because the request must fit the
 * provider's window. It is the only path that breaches the floor.
 */
export function hardBudgetClearableExchanges(
  exchanges: Iterable<Exchange>,
  ctx: { pinned: ReadonlySet<string>; alreadyCleared: ReadonlySet<string> },
): Exchange[] {
  return [...exchanges].filter(
    (ex) =>
      ex.hasToolResult &&
      !ctx.alreadyCleared.has(ex.key) &&
      !ex.atomRefs.some((a) => ctx.pinned.has(a.atomId)),
  );
}

export function earliestCreatedAtMs(ex: Exchange): number {
  let min = Number.POSITIVE_INFINITY;
  for (const ref of ex.atomRefs) min = Math.min(min, ref.createdAtMs);
  return min;
}

/**
 * Per-call records for a cleared exchange (§4.6) — toolName + stable args hash
 * from the assistant atom's tool calls. Result-only exchanges (producer gone)
 * record toolCallId/toolName from the envelopes without an argsHash, so
 * re-fetch detection still works for them.
 */
export function clearedCallEntries(
  ex: Exchange,
  hydratedById: Map<string, AiMessageAtomV1>,
  clearedAtMs: number,
): AiClearedToolCallV1[] {
  const calls = ex.assistantAtom?.message.toolCalls;
  if (calls?.length) {
    return calls.map((call) => ({
      exchangeKey: ex.key,
      toolCallId: call.toolCallId,
      toolName: call.name,
      argsHash: computeToolCallArgsHash(call.name, call.argumentsJson),
      clearedAtMs,
    }));
  }
  const entries: AiClearedToolCallV1[] = [];
  for (const ref of ex.atomRefs) {
    if (ref.sourceKind !== 'tool_result') continue;
    const full = hydratedById.get(ref.atomId);
    const envelope = full ? toolResultEnvelopeOfAtom(full) : undefined;
    if (!envelope) continue;
    entries.push({
      exchangeKey: ex.key,
      toolCallId: envelope.toolCallId,
      toolName: envelope.toolName,
      clearedAtMs,
    });
  }
  return entries;
}

export interface ResurrectionDetection {
  /** New tool calls re-executing a cleared call (argsHash match) — the note failed. */
  reexecutions: number;
  /** New memory.store.get reads of a cleared output (`/run/outputs/<toolCallId>`) — working as designed, note was lean. */
  refetches: number;
  /** Exchange keys to mark resurrected (not yet in the persisted ledger). */
  newlyResurrectedKeys: string[];
}

/**
 * §4.6 — scan surviving exchanges for re-execution/re-fetch of cleared calls.
 * Matches only assistant atoms newer than the clear; exchanges already in the
 * resurrected ledger are skipped (counter dedup across passes).
 */
export function detectResurrections(
  exchanges: Iterable<Exchange>,
  clearedCalls: readonly AiClearedToolCallV1[],
  alreadyResurrected: ReadonlySet<string>,
): ResurrectionDetection {
  if (clearedCalls.length === 0) {
    return { reexecutions: 0, refetches: 0, newlyResurrectedKeys: [] };
  }
  const byArgsHash = new Map<string, AiClearedToolCallV1>();
  const byToolCallId = new Map<string, AiClearedToolCallV1>();
  for (const call of clearedCalls) {
    if (call.argsHash !== undefined && !byArgsHash.has(call.argsHash)) {
      byArgsHash.set(call.argsHash, call);
    }
    if (!byToolCallId.has(call.toolCallId)) byToolCallId.set(call.toolCallId, call);
  }

  let reexecutions = 0;
  let refetches = 0;
  const newlyResurrected = new Set<string>();
  for (const ex of exchanges) {
    if (alreadyResurrected.has(ex.key)) continue;
    const assistant = ex.assistantAtom;
    const calls = assistant?.message.toolCalls;
    if (!assistant || !calls?.length) continue;
    for (const call of calls) {
      const reexecuted = byArgsHash.get(computeToolCallArgsHash(call.name, call.argumentsJson));
      if (reexecuted && assistant.createdAtMs > reexecuted.clearedAtMs) {
        reexecutions++;
        newlyResurrected.add(ex.key);
        continue;
      }
      if (call.name !== MEMORY_READ_OPERATION_ID && call.name !== RUN_OUTPUT_READ_OPERATION_ID)
        continue;
      const targetId = refetchTargetToolCallId(call.argumentsJson);
      const refetched = targetId !== undefined ? byToolCallId.get(targetId) : undefined;
      if (refetched && assistant.createdAtMs > refetched.clearedAtMs) {
        refetches++;
        newlyResurrected.add(ex.key);
      }
    }
  }
  return { reexecutions, refetches, newlyResurrectedKeys: [...newlyResurrected] };
}

/** `/run/outputs/<toolCallId>[/…]` → toolCallId, for any other path undefined. */
function refetchTargetToolCallId(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const path = (args as Record<string, unknown>)['path'];
  if (typeof path !== 'string') return undefined;
  const match = /^\/run\/outputs\/([^/]+)/.exec(path);
  return match?.[1];
}

export interface ExchangeClearingEstimate {
  removedTokens: number;
  noteTokens: number;
  /** removedTokens − noteTokens — the §4.3 savings-ledger unit. */
  netSavings: number;
}

/**
 * Estimated token effect of clearing an exchange: its atoms as the model is
 * sent them (`sentById`) removed, the note added as it is sent. Every other
 * message is sent as before, so this is the change in the assembled history.
 */
export function estimateExchangeClearingTokens(
  ex: Exchange,
  hydratedById: Map<string, AiMessageAtomV1>,
  sentById: Map<string, AiMessageAtomV1>,
  noteOptions: ClearNoteOptions,
): ExchangeClearingEstimate {
  let removedTokens = 0;
  for (const ref of ex.atomRefs) {
    const sent = sentById.get(ref.atomId);
    if (sent) removedTokens += estimateMessageTokens(sent.message);
  }
  const note = clearedExchangeNoteMessage(ex, hydratedById, noteOptions);
  const noteTokens = estimateMessageTokens(renderToolObservations([note])[0]!);
  return { removedTokens, noteTokens, netSavings: removedTokens - noteTokens };
}

/** Bounded snippet of a tool call's arguments — enough to answer "what did we ask?". */
function digestArgs(args: unknown): string {
  if (args === undefined || args === null) return '';
  const s = typeof args === 'string' ? args : JSON.stringify(args);
  const max = RETENTION_POLICY.noteDigestMaxChars;
  return s.length > max ? `${s.slice(0, max)}…(${String(s.length)}b)` : s;
}

/**
 * §4.9 honest degrade — which read op is on this turn's tool surface
 * (`memory.store.get` or the floor-granted `memory.run_output.get`).
 * Undefined = neither: notes omit the read promise.
 */
export interface ClearNoteOptions {
  availableReadOpId: string | undefined;
}

/**
 * The message that replaces a cleared exchange: its note, and what each of
 * its results observed, so an earlier result one of them made stale stays as
 * it was sent.
 */
export function clearedExchangeNoteMessage(
  ex: {
    atomRefs: Array<{ atomId: string; sourceKind?: string | undefined }>;
    assistantAtom?: AiMessageAtomV1 | undefined;
  },
  hydratedById: Map<string, AiMessageAtomV1>,
  options: ClearNoteOptions,
): AiMessageV1 {
  const note = textMessage('user', buildClearedExchangeNote(ex, hydratedById, options));
  const observations = ex.atomRefs.flatMap((ref) => {
    if (ref.sourceKind !== 'tool_result') return [];
    const full = hydratedById.get(ref.atomId);
    const observation = full !== undefined ? clearedObservationOf(full.message) : undefined;
    return observation !== undefined ? [{ kind: 'json' as const, json: observation }] : [];
  });
  return { ...note, parts: [...note.parts, ...observations] };
}

export function buildClearedExchangeNote(
  ex: {
    atomRefs: Array<{ atomId: string; sourceKind?: string | undefined }>;
    assistantAtom?: AiMessageAtomV1 | undefined;
  },
  hydratedById: Map<string, AiMessageAtomV1>,
  options: ClearNoteOptions,
): string {
  return boundedNote((lean) => renderClearedExchangeNote(ex, hydratedById, options, lean));
}

function renderClearedExchangeNote(
  ex: {
    atomRefs: Array<{ atomId: string; sourceKind?: string | undefined }>;
    assistantAtom?: AiMessageAtomV1 | undefined;
  },
  hydratedById: Map<string, AiMessageAtomV1>,
  options: ClearNoteOptions,
  lean: boolean,
): string {
  // Index result envelopes by their toolCallId for status/ref lookup.
  const resultByToolCallId = new Map<string, AiMessageAtomV1>();
  for (const ref of ex.atomRefs) {
    if (ref.sourceKind !== 'tool_result') continue;
    const full = hydratedById.get(ref.atomId);
    if (full?.message.toolCallId) resultByToolCallId.set(full.message.toolCallId, full);
  }

  const calls = ex.assistantAtom?.message.toolCalls;
  if (!calls?.length) {
    // Result-only exchange (producer cleared earlier): each result keeps its read pointer.
    const lines: string[] = [];
    let resultCount = 0;
    let anyReadable = false;
    for (const ref of ex.atomRefs) {
      if (ref.sourceKind !== 'tool_result') continue;
      resultCount++;
      const full = hydratedById.get(ref.atomId);
      lines.push((full && buildClearedToolLine(full)) || '• (tool result cleared)');
      const envelope = full ? toolResultEnvelopeOfAtom(full) : undefined;
      const pointer = envelope ? resultReadPointer(envelope) : undefined;
      if (options.availableReadOpId !== undefined && pointer !== undefined) {
        anyReadable = true;
        lines.push(`  read: ${renderResultReadCall(options.availableReadOpId, pointer)}`);
      }
    }
    const header = `[Context note — ${String(resultCount)} earlier tool result${resultCount !== 1 ? 's' : ''} cleared to save space.${anyReadable ? ' Results remain readable — see below.' : ''}]`;
    return lines.length > 0 ? `${header}\n${lines.join('\n')}` : header;
  }

  const blocks: string[] = [];
  let anyReadable = false;
  for (const call of calls) {
    const resultAtom = resultByToolCallId.get(call.toolCallId);
    const envelope = resultAtom ? toolResultEnvelopeOfAtom(resultAtom) : undefined;
    const statusStr = resultAtom ? formatResultStatus(resultAtom) : 'result not retained';
    const lines = [
      `• ${call.name}(${digestArgs(call.argumentsJson)}) [${call.toolCallId}] → ${statusStr}`,
    ];

    const hint = lean ? undefined : buildShapeHint(envelope);
    const pointer = envelope ? resultReadPointer(envelope) : undefined;
    const readOpId = options.availableReadOpId;
    const readable = readOpId !== undefined && pointer !== undefined;
    if (readable) {
      anyReadable = true;
      lines.push(`  read: ${renderResultReadCall(readOpId, pointer)}${hint ? ` (${hint})` : ''}`);
    } else if (hint) {
      lines.push(`  stored result: ${hint}`);
    }

    const idempotency = envelope?.operationId
      ? (getOperation(envelope.operationId)?.idempotency ?? 'unknown')
      : 'unknown';
    if (idempotency === 'non_idempotent') {
      lines.push(
        readable
          ? '  ⚠ not idempotent — do NOT re-run this call; re-read the stored result instead.'
          : '  ⚠ not idempotent — do NOT re-run this call.',
      );
    }
    blocks.push(lines.join('\n'));
  }

  const count = calls.length;
  const header = anyReadable
    ? `[Context note — earlier tool exchange (${String(count)} tool call${count !== 1 ? 's' : ''}) cleared to save space. Results remain readable — see below.]`
    : `[Context note — earlier tool exchange (${String(count)} tool call${count !== 1 ? 's' : ''}) cleared to save space.]`;
  return `${header}\n${blocks.join('\n')}`;
}

/** Enforce `noteMaxTokens`: full note → no shape hints → hard char truncation. */
function boundedNote(render: (lean: boolean) => string): string {
  const maxTokens = RETENTION_POLICY.noteMaxTokens;
  const full = render(false);
  if (estimateStringTokens(full) <= maxTokens) return full;
  const lean = render(true);
  if (estimateStringTokens(lean) <= maxTokens) return lean;
  const maxChars = Math.floor(maxTokens * ESTIMATED_CHARS_PER_TOKEN);
  return `${lean.slice(0, Math.max(0, maxChars - 1))}…`;
}

/** The view a read pointer teaches: the whole body, or the shape of a folded result. */
export type ResultReadView = 'content' | 'outline';

export interface ResultReadPointer {
  path: string;
  view: ResultReadView;
}

/**
 * The one call that reads a stored result back (S6a). The cleared note, its
 * result-only line and the compaction restore all point through here, so no
 * pointer names a field the stored output lacks. A result that arrived whole
 * is read back whole, and a folded one by its outline.
 */
export function resultReadPointer(
  envelope: Pick<AiToolResultEnvelopeV1, 'outputPath' | 'outputFields' | 'summary'>,
): ResultReadPointer | undefined {
  const path = storedResultPath(envelope);
  if (path === undefined) return undefined;
  return { path, view: parseInlineResultData(envelope) !== undefined ? 'content' : 'outline' };
}

/** The `/run/outputs` path of a stored result, with `/data` only when the output has that field. */
export function storedResultPath(
  envelope: Pick<AiToolResultEnvelopeV1, 'outputPath' | 'outputFields'>,
): string | undefined {
  if (envelope.outputPath === undefined) return undefined;
  return envelope.outputFields?.includes('data')
    ? `${envelope.outputPath}/data`
    : envelope.outputPath;
}

export function renderResultReadCall(readOpId: string, pointer: ResultReadPointer): string {
  return `${readOpId} { path: '${pointer.path}', view: '${pointer.view}' }`;
}

export interface NoteReadPointer {
  path: string;
  view: ResultReadView;
  toolName?: string;
}

const READ_POINTER_PATTERN = new RegExp(
  `read: (?:${MEMORY_READ_OPERATION_ID.replaceAll('.', '\\.')}|${RUN_OUTPUT_READ_OPERATION_ID.replaceAll(
    '.',
    '\\.',
  )}) \\{ path: '([^']+)', view: '(content|outline)' \\}`,
);

/**
 * Parse the read-pointer lines back out of a clear-to-ref note (§4.8 sweep) —
 * co-located with the builder above so render and parse can never drift.
 */
export function extractNoteReadPointers(noteText: string): NoteReadPointer[] {
  const pointers: NoteReadPointer[] = [];
  let lastToolName: string | undefined;
  for (const line of noteText.split('\n')) {
    const bullet = /^• ([^\s(]+)(?:\(| →)/.exec(line);
    if (bullet) {
      lastToolName = bullet[1];
      continue;
    }
    const match = READ_POINTER_PATTERN.exec(line);
    if (match?.[1] !== undefined) {
      pointers.push({
        path: match[1],
        view: match[2] === 'content' ? 'content' : 'outline',
        ...(lastToolName !== undefined ? { toolName: lastToolName } : {}),
      });
    }
  }
  return pointers;
}

/**
 * One-level shape hint (§4.4): outline of the result data when it is still
 * inline in the hydrated envelope, else the typed `outputFields` paths.
 */
function buildShapeHint(envelope: AiToolResultEnvelopeV1 | undefined): string | undefined {
  if (!envelope) return undefined;
  const data = parseInlineResultData(envelope);
  if (data !== undefined) {
    return renderOutlineHint(buildOutline(data, { maxDepth: 1 }));
  }
  if (envelope.outputFields?.length) {
    return `fields: ${envelope.outputFields.join(', ')}`;
  }
  return undefined;
}

/** Result data is "available" when the envelope summary is inline JSON. */
function parseInlineResultData(envelope: Pick<AiToolResultEnvelopeV1, 'summary'>): unknown {
  const text = envelope.summary?.trim();
  if (!text || (!text.startsWith('{') && !text.startsWith('['))) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function renderOutlineHint(node: OutlineNode): string {
  const size = formatBytes(node.bytes);
  if (node.type === 'object') {
    const keys = (node.children ?? [])
      .map((c) => `${c.key ?? '?'}${c.type === 'array' ? `[${String(c.length ?? 0)}]` : ''}`)
      .join(', ');
    return `~${size}, object: {${keys}${node.truncatedChildren ? ', …' : ''}}`;
  }
  if (node.type === 'array') return `~${size}, array[${String(node.length ?? 0)}]`;
  return `~${size}, ${node.type}`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${String(n)}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * A compact one-liner for a cleared tool result atom whose call was cleared
 * earlier, e.g. `• memory.store.get → succeeded (192ms) — …`. Its `read:`
 * line follows it.
 */
function buildClearedToolLine(atom: AiMessageAtomV1): string | undefined {
  for (const part of atom.message.parts) {
    if (part.kind !== 'json') continue;
    const json = part.json as Record<string, unknown> | null;
    if (json?.['kind'] !== 'tool_result') continue;
    const toolName = (json['toolName'] as string) ?? 'unknown';
    return `• ${toolName} → ${formatResultStatus(atom)}`;
  }
  return undefined;
}

/**
 * Format the status of a tool_result atom's envelope. Returns just the status
 * portion (no bullet/name), e.g. `succeeded (192ms) — …`.
 */
function formatResultStatus(atom: AiMessageAtomV1): string {
  for (const part of atom.message.parts) {
    if (part.kind !== 'json') continue;
    const json = part.json as Record<string, unknown> | null;
    if (json?.['kind'] !== 'tool_result') continue;

    const status = (json['status'] as string) ?? 'unknown';
    const durationMs = json['durationMs'] as number | undefined;
    const summary = json['summary'] as string | undefined;
    const error = json['error'] as Record<string, unknown> | undefined;

    const max = RETENTION_POLICY.noteSnippetMaxChars;
    const durationStr = durationMs !== undefined ? ` (${formatDuration(durationMs)})` : '';
    let statusStr: string;
    if (status === 'SUCCEEDED') {
      const snippet = summary
        ? ` — ${summary.slice(0, max)}${summary.length > max ? '…' : ''}`
        : '';
      statusStr = `succeeded${durationStr}${snippet}`;
    } else if (status === 'FAILED') {
      const errMsg = (error?.['message'] as string) ?? '';
      const errSnippet = errMsg ? `: ${errMsg.slice(0, max)}${errMsg.length > max ? '…' : ''}` : '';
      statusStr = `FAILED${errSnippet}${durationStr}`;
    } else {
      statusStr = `${status.toLowerCase()}${durationStr}`;
    }
    return statusStr;
  }
  return 'cleared';
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${String(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
