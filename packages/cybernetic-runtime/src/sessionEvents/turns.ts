/**
 * A session's agent turns, folded from the same event pages the Timeline
 * reads. A turn is the terminal event of one `ai.agent.turn` step, which
 * carries the turn's usage and the tools it invoked. Only counts and names
 * leave this fold: no message, no tool argument and no result.
 */
import {
  buildOperationId,
  type ApiSessionEvent,
  type ReconcileReason,
  type SessionId,
  type SessionTurn,
  type SessionTurnsOrder,
  type TenantId,
} from '@aflow/schemas';
import type { SessionEventPages } from './pages.js';

const AGENT_TURN_OPERATION_ID = buildOperationId('ai', 'agent', 'turn');
const TURN_END_EVENT_TYPES = new Set(['StepSucceeded', 'StepFailed']);

/** Events read per page while folding turns. The events route allows up to 1000. */
export const SESSION_TURNS_EVENT_PAGE = 500;
/** Bounds one read. A read that reaches it returns a cursor where it stopped. */
export const SESSION_TURNS_MAX_EVENT_PAGES = 20;

type TurnFields = Omit<SessionTurn, 'index'>;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function toolsOf(metadata: Record<string, unknown>): string[] {
  const invoked = metadata['invokedTools'];
  if (!Array.isArray(invoked)) return [];
  return invoked.flatMap((entry) => {
    const tool = asRecord(entry);
    const name = tool?.['operation'] ?? tool?.['toolId'] ?? tool?.['name'];
    return typeof name === 'string' && name.length > 0 ? [name] : [];
  });
}

function usageFields(usageValue: unknown): Omit<TurnFields, 'at' | 'tools'> {
  const usage = asRecord(usageValue);
  if (usage === undefined) return {};
  const model = usage['model'];
  const promptTokens = count(usage['promptTokens']);
  const completionTokens = count(usage['completionTokens']);
  const totalTokens = count(usage['totalTokens']);
  const cost = usage['totalCostUsd'];
  const priced =
    usage['costBasis'] !== 'unpriced' && typeof cost === 'number' && Number.isFinite(cost);
  return {
    ...(typeof model === 'string' && model.length > 0 ? { model } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(priced && cost >= 0 ? { costUsd: cost } : {}),
  };
}

/**
 * The turn one event ends, or `null`. Without `runId` it is the session's own
 * turn. With it, a child run's turn the session recorded as forwarded: the
 * orchestrator forwards each child turn's own StepSucceeded or StepFailed, and
 * the envelope carries its usage and its metadata, `invokedTools` included.
 * A message forwarded beside a turn names no operation, so it counts as none.
 */
export function turnOfEvent(event: ApiSessionEvent, runId?: string): TurnFields | null {
  const metadata = event.metadata ?? {};
  if (metadata['operationId'] !== AGENT_TURN_OPERATION_ID) return null;
  if (runId === undefined) {
    if (!TURN_END_EVENT_TYPES.has(event.eventType)) return null;
    return { at: event.timestamp, ...usageFields(event.usage), tools: toolsOf(metadata) };
  }
  if (event.eventType !== 'SubflowEventForwarded') return null;
  if (metadata['sourceRunId'] !== runId) return null;
  const source = metadata['sourceEventType'];
  if (typeof source !== 'string' || !TURN_END_EVENT_TYPES.has(source)) return null;
  return { at: event.timestamp, ...usageFields(metadata['usage']), tools: toolsOf(metadata) };
}

/**
 * Where the next page starts: an event position, the turns counted before it
 * in the walk's own direction, and that direction, so a cursor written by one
 * order is never read as the other.
 */
interface TurnsCursor {
  order: SessionTurnsOrder;
  eventCursor?: string;
  turnsBefore: number;
}

const ORDER_WIRE: Record<SessionTurnsOrder, string> = { newest_first: 'n', oldest_first: 'o' };

function encodeTurnsCursor(cursor: TurnsCursor): string {
  const wire = {
    d: ORDER_WIRE[cursor.order],
    t: cursor.turnsBefore,
    ...(cursor.eventCursor !== undefined ? { e: cursor.eventCursor } : {}),
  };
  return Buffer.from(JSON.stringify(wire), 'utf8').toString('base64url');
}

function decodeTurnsCursor(raw: string, order: SessionTurnsOrder): TurnsCursor | null {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const wire = asRecord(parsed);
  if (wire?.['d'] !== ORDER_WIRE[order]) return null;
  const turnsBefore = count(wire['t']);
  const eventCursor = wire['e'];
  if (turnsBefore === undefined) return null;
  if (eventCursor !== undefined && (typeof eventCursor !== 'string' || eventCursor.length === 0)) {
    return null;
  }
  return { order, turnsBefore, ...(eventCursor !== undefined ? { eventCursor } : {}) };
}

export interface ReadSessionTurnsOptions {
  runId?: string;
  cursor?: string;
  limit: number;
  order: SessionTurnsOrder;
}

export type ReadSessionTurnsResult =
  | { kind: 'turns'; turns: SessionTurn[]; nextCursor?: string }
  | { kind: 'cursor_refused'; reason: ReconcileReason };

/**
 * One page of a session's turns. `newest_first` walks the Timeline's pages
 * back from the session's end, and `oldest_first` walks them forward from its
 * start. Each turn appears on exactly one page: a page that fills stops at the
 * event of its last turn, and the next page starts past it.
 */
export async function readSessionTurns(
  pages: Pick<SessionEventPages, 'tailAfter' | 'tailBefore'>,
  tenantId: TenantId,
  sessionId: SessionId,
  opts: ReadSessionTurnsOptions,
): Promise<ReadSessionTurnsResult> {
  let position: TurnsCursor = { order: opts.order, turnsBefore: 0 };
  if (opts.cursor !== undefined) {
    const decoded = decodeTurnsCursor(opts.cursor, opts.order);
    if (decoded === null) return { kind: 'cursor_refused', reason: 'cursor_malformed' };
    position = decoded;
  }
  return opts.order === 'newest_first'
    ? readTurnsBackward(pages, tenantId, sessionId, opts.runId, opts.limit, position)
    : readTurnsForward(pages, tenantId, sessionId, opts.runId, opts.limit, position);
}

async function readTurnsForward(
  pages: Pick<SessionEventPages, 'tailAfter'>,
  tenantId: TenantId,
  sessionId: SessionId,
  runId: string | undefined,
  limit: number,
  position: TurnsCursor,
): Promise<ReadSessionTurnsResult> {
  const turns: SessionTurn[] = [];
  let index = position.turnsBefore;
  let eventCursor = position.eventCursor;

  for (let page = 0; page < SESSION_TURNS_MAX_EVENT_PAGES; page += 1) {
    const result = await pages.tailAfter(tenantId, sessionId, eventCursor, {
      limit: SESSION_TURNS_EVENT_PAGE,
    });
    if (result.kind === 'reconcile_required') {
      return { kind: 'cursor_refused', reason: result.reason };
    }
    for (const [i, event] of result.events.entries()) {
      const turn = turnOfEvent(event, runId);
      if (turn === null) continue;
      index += 1;
      turns.push({ index, ...turn });
      if (turns.length < limit) continue;
      const eventsRemain = i < result.events.length - 1 || result.hasMore;
      if (!eventsRemain) return { kind: 'turns', turns };
      const at = result.eventCursors[i] ?? result.nextCursor;
      return {
        kind: 'turns',
        turns,
        nextCursor: encodeTurnsCursor({
          order: 'oldest_first',
          eventCursor: at,
          turnsBefore: index,
        }),
      };
    }
    if (!result.hasMore) return { kind: 'turns', turns };
    eventCursor = result.nextCursor;
  }

  return {
    kind: 'turns',
    turns,
    nextCursor: encodeTurnsCursor({
      order: 'oldest_first',
      turnsBefore: index,
      ...(eventCursor !== undefined ? { eventCursor } : {}),
    }),
  };
}

async function readTurnsBackward(
  pages: Pick<SessionEventPages, 'tailBefore'>,
  tenantId: TenantId,
  sessionId: SessionId,
  runId: string | undefined,
  limit: number,
  position: TurnsCursor,
): Promise<ReadSessionTurnsResult> {
  const turns: SessionTurn[] = [];
  let index = position.turnsBefore;
  let eventCursor = position.eventCursor;

  for (let page = 0; page < SESSION_TURNS_MAX_EVENT_PAGES; page += 1) {
    const result = await pages.tailBefore(tenantId, sessionId, eventCursor, {
      limit: SESSION_TURNS_EVENT_PAGE,
    });
    if ('kind' in result) return { kind: 'cursor_refused', reason: result.reason };
    // A full page read wholly from the hot stream reports nothing older once
    // it reaches the stream's head, though the durable log may hold older
    // events. Walking back from its first event asks the durable log, and an
    // empty page then ends the walk.
    const older =
      result.olderCursor ??
      (result.events.length >= SESSION_TURNS_EVENT_PAGE ? result.eventCursors[0] : undefined);
    for (let i = result.events.length - 1; i >= 0; i -= 1) {
      const event = result.events[i];
      const turn = event === undefined ? null : turnOfEvent(event, runId);
      if (turn === null) continue;
      index += 1;
      turns.push({ index, ...turn });
      if (turns.length < limit) continue;
      const at = i > 0 ? result.eventCursors[i] : older;
      if (at === undefined) return { kind: 'turns', turns };
      return {
        kind: 'turns',
        turns,
        nextCursor: encodeTurnsCursor({
          order: 'newest_first',
          eventCursor: at,
          turnsBefore: index,
        }),
      };
    }
    if (older === undefined) return { kind: 'turns', turns };
    eventCursor = older;
  }

  return {
    kind: 'turns',
    turns,
    nextCursor: encodeTurnsCursor({
      order: 'newest_first',
      turnsBefore: index,
      ...(eventCursor !== undefined ? { eventCursor } : {}),
    }),
  };
}
