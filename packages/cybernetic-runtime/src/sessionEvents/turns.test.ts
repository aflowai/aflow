/**
 * `session.turns.read` folds a session's turns from the pages the Timeline
 * reads. These drive the real forward page over a fake store: durable rows
 * first, then the hot tail past the flush watermark, as a live session holds.
 */
import { describe, expect, it } from 'vitest';
import type { SessionEvent as RedisRunEvent, SessionEventEntry } from '@aflow/redis';
import { compareRedisStreamIds } from '@aflow/redis';
import type { EventLogRow } from '@aflow/database';
import {
  SessionTurnSchema,
  SessionTurnsReadInputSchema,
  SessionTurnsReadOutputSchema,
  type SessionId,
  type SessionTurn,
  type SessionTurnsOrder,
  type TenantId,
} from '@aflow/schemas';
import { beforeFrom, tailAfterFrom, type SessionEventPages, type TailAfterPort } from './pages.js';
import { decodeSessionCursor } from './cursor.js';
import { readSessionTurns, SESSION_TURNS_EVENT_PAGE } from './turns.js';

const TENANT = '00000000-0000-4000-8000-000000000001' as TenantId;
const SESSION = '00000000-0000-4000-8000-0000000000aa' as SessionId;
const CHILD_RUN = '00000000-0000-4000-8000-0000000000cc';
const TS = 1_765_400_000_000;

/** Text planted in every body a turn carries, which no output may repeat. */
const BODY = 'SECRET-BODY';
const ARGS = 'SECRET-ARGS';
const RESULT = 'SECRET-RESULT';

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

function usage(n: number): RedisRunEvent['usage'] {
  return {
    provider: 'anthropic',
    model: 'claude-test',
    promptTokens: 1000 + n,
    completionTokens: 100 + n,
    totalTokens: 1100 + 2 * n,
    promptCostUsd: 0.01,
    completionCostUsd: 0.002,
    totalCostUsd: 0.012,
  };
}

let nextId = 0;
function id(): string {
  nextId += 1;
  return `00000000-0000-4000-8000-${nextId.toString(16).padStart(12, '0')}`;
}

/** The events one agent turn writes: its schedule, a tool step it called, and its end. */
function turnEvents(n: number, tools: string[], sessionId: string = SESSION): RedisRunEvent[] {
  const turnExec = id();
  const ts = TS + n * 1000;
  const toolEvents = tools.flatMap((operationId): RedisRunEvent[] => {
    const exec = id();
    return [
      {
        eventId: id(),
        eventType: 'StepScheduled',
        timestamp: ts + 10,
        sessionId,
        stepId: `tool-${operationId}`,
        stepExecutionId: exec,
        metadata: { operationId, inputRef: inline({ query: ARGS }) },
      },
      {
        eventId: id(),
        eventType: 'StepSucceeded',
        timestamp: ts + 20,
        sessionId,
        stepId: `tool-${operationId}`,
        stepExecutionId: exec,
        outputRef: inline({ answer: RESULT }),
        metadata: { operationId, outputRef: inline({ answer: RESULT }) },
      },
    ];
  });
  return [
    {
      eventId: id(),
      eventType: 'StepScheduled',
      timestamp: ts,
      sessionId,
      stepId: 'agent',
      stepExecutionId: turnExec,
      stepType: 'ai',
      metadata: { operationId: 'ai.agent.turn', inputRef: inline({ chatInput: BODY }) },
    },
    {
      eventId: id(),
      eventType: 'StepSucceeded',
      timestamp: ts + 5,
      sessionId,
      stepId: 'agent',
      stepExecutionId: turnExec,
      stepType: 'ai',
      outputRef: inline({ message: BODY }),
      usage: usage(n),
      runtimeStatePatch: { version: n, changed: [{ key: 'chat', value: BODY }] },
      metadata: {
        operationId: 'ai.agent.turn',
        agentAction: tools.length > 0 ? 'invoke_steps' : 'complete',
        agentMessage: BODY,
        agentReasoning: BODY,
        costJson: usage(n),
        invokedTools: tools.map((operation) => ({ toolId: operation, name: operation, operation })),
      },
    },
    ...toolEvents,
  ];
}

/**
 * The envelope the orchestrator's `forwardEventToParent` appends to the
 * parent for one event of a direct child: the source fields, the step fields,
 * the root `outputRef` and `usage` lifted into metadata, then the child's own
 * metadata spread over them.
 */
function forwardedAs(child: RedisRunEvent, sourceRunId: string = CHILD_RUN): RedisRunEvent {
  const childMeta = child.metadata ?? {};
  const stepName = childMeta['stepName'];
  const operationId = childMeta['operationId'];
  const inputRef = childMeta['inputRef'];
  return {
    eventId: id(),
    eventType: 'SubflowEventForwarded',
    timestamp: child.timestamp + 1,
    sessionId: SESSION,
    metadata: {
      sourceRunId,
      sourceEventType: child.eventType,
      sourceAgentId: 'platform-role:cybernetic-runner',
      sourceTarget: { kind: 'platform-role', systemRole: 'cybernetic-runner' },
      ...(child.stepId ? { sourceStepId: child.stepId } : {}),
      ...(child.stepExecutionId ? { sourceStepExecutionId: child.stepExecutionId } : {}),
      subflowStepName: 'delegate',
      ...(typeof stepName === 'string' ? { stepName } : {}),
      ...(typeof operationId === 'string' ? { operationId } : {}),
      ...(child.stepType ? { stepType: child.stepType } : {}),
      ...(typeof inputRef === 'string' ? { inputRef } : {}),
      ...(child.outputRef ? { outputRef: child.outputRef } : {}),
      ...(child.usage ? { usage: child.usage } : {}),
      displayWorkflowSlug: 'weekly-report',
      displayTaskName: 'Draft',
      ...childMeta,
    },
  };
}

function pgRow(event: RedisRunEvent, seq: number): EventLogRow {
  return {
    eventId: event.eventId,
    eventType: event.eventType,
    eventVersion: 1,
    sessionId: SESSION,
    stepExecutionId: null,
    parentStepExecutionId: null,
    stepId: null,
    stepType: null,
    attempt: 1,
    timestamp: new Date(event.timestamp),
    payloadRef: null,
    errorRef: null,
    requestedInputRef: null,
    operationId: null,
    idempotencyKey: `${event.eventId}:flushed`,
    sequenceNumber: seq,
    envelope: event,
  } as unknown as EventLogRow;
}

/**
 * A store holding `durable` events in Postgres and `hot` past the watermark in
 * Redis, with the last durable events still in Redis too, as the flush leaves them.
 */
function pagesOver(durable: RedisRunEvent[], hot: RedisRunEvent[]): SessionEventPages {
  const overlap = durable.slice(-3);
  const redis: SessionEventEntry[] = [...overlap, ...hot].map((event, i) => ({
    id: `${String(i + 1)}-0`,
    event,
  }));
  const watermark = overlap.length > 0 ? `${String(overlap.length)}-0` : null;
  const rows = durable.map((event, i) => pgRow(event, i + 1));
  const port: TailAfterPort = {
    readRedisFrom: async (from, limit) => {
      const after =
        from === '0' ? redis : redis.filter((e) => compareRedisStreamIds(e.id, from) > 0);
      const page = after.slice(0, limit);
      return {
        entries: page,
        scanned: page.length,
        lastId: page.at(-1)?.id ?? from,
        oldestId: redis[0]?.id ?? null,
      };
    },
    seekPostgresSequence: async (eventId) =>
      rows.find((r) => r.eventId === eventId)?.sequenceNumber ?? null,
    readPostgresPage: async (afterSeq, limit) =>
      rows.filter((r) => afterSeq === null || r.sequenceNumber > afterSeq).slice(0, limit),
    readFlushWatermark: async () => watermark,
    readRedisBefore: async (before, limit) => {
      const older =
        before === null ? redis : redis.filter((e) => compareRedisStreamIds(e.id, before) < 0);
      return {
        entries: older.slice(Math.max(0, older.length - limit)),
        hasOlder: older.length > limit,
        oldestId: redis[0]?.id ?? null,
      };
    },
    readPostgresBefore: async (beforeSeq, limit) => {
      const older = rows.filter((r) => beforeSeq === null || r.sequenceNumber < beforeSeq);
      return older.slice(Math.max(0, older.length - limit));
    },
  };
  return {
    tailAfter: (_tenant, _session, cursor, opts) => tailAfterFrom(port, cursor, opts?.limit ?? 100),
    tailBefore: async (_tenant, _session, cursor, opts) => {
      const limit = opts?.limit ?? 100;
      if (cursor === undefined) return beforeFrom(port, null, limit);
      const decoded = decodeSessionCursor(cursor);
      if (decoded === null) return { kind: 'reconcile_required', reason: 'cursor_malformed' };
      return beforeFrom(port, decoded, limit);
    },
  };
}

async function readAll(
  pages: SessionEventPages,
  limit: number,
  runId?: string,
  order: SessionTurnsOrder = 'oldest_first',
): Promise<{ turns: SessionTurn[]; calls: number }> {
  const turns: SessionTurn[] = [];
  let cursor: string | undefined;
  let calls = 0;
  for (;;) {
    calls += 1;
    const page = await readSessionTurns(pages, TENANT, SESSION, {
      limit,
      order,
      ...(cursor !== undefined ? { cursor } : {}),
      ...(runId !== undefined ? { runId } : {}),
    });
    if (page.kind !== 'turns') throw new Error(`refused: ${page.reason}`);
    expect(page.turns.length).toBeLessThanOrEqual(limit);
    turns.push(...page.turns);
    if (page.nextCursor === undefined) return { turns, calls };
    cursor = page.nextCursor;
    if (calls > 1000) throw new Error('paging did not end');
  }
}

/** Every key path an output carries, array items written `[]`. */
function keyPaths(value: unknown, prefix = ''): Set<string> {
  const paths = new Set<string>();
  if (Array.isArray(value)) {
    for (const item of value) for (const p of keyPaths(item, `${prefix}[]`)) paths.add(p);
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      const path = prefix === '' ? key : `${prefix}.${key}`;
      paths.add(path);
      for (const p of keyPaths(child, path)) paths.add(p);
    }
  }
  return paths;
}

describe('readSessionTurns', () => {
  it('returns each turn’s counts, cost and tool names oldest first', async () => {
    const events = [
      ...turnEvents(1, ['memory.store.get', 'plan.node.get']),
      ...turnEvents(2, []),
      ...turnEvents(3, ['host.harness.run']),
    ];
    const page = await readSessionTurns(
      pagesOver(events.slice(0, 5), events.slice(5)),
      TENANT,
      SESSION,
      {
        limit: 50,
        order: 'oldest_first',
      },
    );
    expect(page).toEqual({
      kind: 'turns',
      turns: [
        {
          index: 1,
          at: new Date(TS + 1005).toISOString(),
          model: 'claude-test',
          promptTokens: 1001,
          completionTokens: 101,
          totalTokens: 1102,
          costUsd: 0.012,
          tools: ['memory.store.get', 'plan.node.get'],
        },
        {
          index: 2,
          at: new Date(TS + 2005).toISOString(),
          model: 'claude-test',
          promptTokens: 1002,
          completionTokens: 102,
          totalTokens: 1104,
          costUsd: 0.012,
          tools: [],
        },
        {
          index: 3,
          at: new Date(TS + 3005).toISOString(),
          model: 'claude-test',
          promptTokens: 1003,
          completionTokens: 103,
          totalTokens: 1106,
          costUsd: 0.012,
          tools: ['host.harness.run'],
        },
      ],
    });
  });

  it('carries no message, tool argument or result in any output field', async () => {
    const events = [...turnEvents(1, ['memory.store.get']), ...turnEvents(2, [])];
    const page = await readSessionTurns(pagesOver(events, []), TENANT, SESSION, {
      limit: 50,
      order: 'newest_first',
    });
    if (page.kind !== 'turns') throw new Error('refused');
    const output = SessionTurnsReadOutputSchema.parse({
      sessionId: SESSION,
      found: true,
      turns: page.turns,
      next: { cursor: 'c' },
    });

    const allowed = new Set([
      'sessionId',
      'runId',
      'found',
      'turns',
      'next',
      'next.cursor',
      ...Object.keys(SessionTurnSchema.shape).map((key) => `turns[].${key}`),
    ]);
    expect(Object.keys(SessionTurnSchema.shape).sort()).toEqual(
      [
        'at',
        'completionTokens',
        'costUsd',
        'index',
        'model',
        'promptTokens',
        'tools',
        'totalTokens',
      ].sort(),
    );
    for (const path of keyPaths(output)) expect(allowed).toContain(path);
    const text = JSON.stringify(output);
    for (const planted of [BODY, ARGS, RESULT, 'inline:']) expect(text).not.toContain(planted);
  });

  it('pages a long session oldest first and returns every turn exactly once', async () => {
    const turnCount = 700;
    const events = Array.from({ length: turnCount }, (_, i) =>
      turnEvents(i + 1, i % 3 === 0 ? [] : ['memory.store.get', 'plan.node.get']),
    ).flat();
    expect(events.length).toBeGreaterThan(SESSION_TURNS_EVENT_PAGE * 4);
    const pages = pagesOver(events.slice(0, 2400), events.slice(2400));

    for (const limit of [1, 37, 200]) {
      const { turns, calls } = await readAll(pages, limit);
      expect(turns.map((turn) => turn.index)).toEqual(
        Array.from({ length: turnCount }, (_, i) => i + 1),
      );
      expect(turns.map((turn) => turn.promptTokens)).toEqual(
        Array.from({ length: turnCount }, (_, i) => 1001 + i),
      );
      expect(calls).toBe(Math.ceil(turnCount / limit));
    }
  });

  it('reads every turn of a child run as the session recorded them forwarded', async () => {
    const own = turnEvents(1, ['workflow.run.start']);
    const invoking = turnEvents(2, ['memory.store.get', 'plan.node.get'], CHILD_RUN);
    const replying = turnEvents(3, [], CHILD_RUN);
    const replyEnd = replying[1]!;
    const failedTurn: RedisRunEvent = {
      eventId: id(),
      eventType: 'StepFailed',
      timestamp: TS + 4000,
      sessionId: CHILD_RUN,
      stepId: 'agent',
      stepExecutionId: id(),
      stepType: 'ai',
      usage: usage(4),
      metadata: {
        stepName: 'agent',
        operationId: 'ai.agent.turn',
        errorCode: 'PROVIDER_ERROR',
        errorMessage: BODY,
        costJson: usage(4),
      },
    };
    // The reply the orchestrator forwards beside a turn's own event, and the
    // session's end: neither is a turn.
    const replyMessage: RedisRunEvent = {
      eventId: id(),
      eventType: 'StepSucceeded',
      timestamp: replyEnd.timestamp,
      sessionId: CHILD_RUN,
      stepId: replyEnd.stepId!,
      stepExecutionId: replyEnd.stepExecutionId!,
      stepType: 'ai',
      metadata: { agentMessage: BODY },
    };
    const childEnded: RedisRunEvent = {
      eventId: id(),
      eventType: 'SessionCompleted',
      timestamp: replyEnd.timestamp,
      sessionId: CHILD_RUN,
      metadata: { operationId: 'ai.agent.turn', agentMessage: BODY },
    };
    const forwarded = [...invoking, ...replying, replyMessage, childEnded, failedTurn].map(
      (event) => forwardedAs(event),
    );
    const otherChild = turnEvents(5, ['host.harness.run'], '00000000-0000-4000-8000-0000000000dd');
    const pages = pagesOver(
      [],
      [
        ...own,
        ...forwarded,
        ...otherChild.map((event) => forwardedAs(event, '00000000-0000-4000-8000-0000000000dd')),
      ],
    );

    const ownTurns = await readAll(pages, 50);
    expect(ownTurns.turns.map((turn) => turn.tools)).toEqual([['workflow.run.start']]);
    const childTurns = await readAll(pages, 2, CHILD_RUN);
    expect(childTurns.turns).toEqual([
      {
        index: 1,
        at: new Date(TS + 2005 + 1).toISOString(),
        model: 'claude-test',
        promptTokens: 1002,
        completionTokens: 102,
        totalTokens: 1104,
        costUsd: 0.012,
        tools: ['memory.store.get', 'plan.node.get'],
      },
      expect.objectContaining({ index: 2, promptTokens: 1003, tools: [] }),
      expect.objectContaining({ index: 3, promptTokens: 1004, costUsd: 0.012, tools: [] }),
    ]);
    expect(JSON.stringify(childTurns.turns)).not.toContain(BODY);
  });

  it('answers an unknown session with no turns and no cursor', async () => {
    expect(
      await readSessionTurns(pagesOver([], []), TENANT, SESSION, {
        limit: 50,
        order: 'newest_first',
      }),
    ).toEqual({
      kind: 'turns',
      turns: [],
    });
  });

  it('refuses a cursor it did not write', async () => {
    expect(
      await readSessionTurns(pagesOver([], []), TENANT, SESSION, {
        limit: 50,
        order: 'newest_first',
        cursor: 'not json',
      }),
    ).toEqual({ kind: 'cursor_refused', reason: 'cursor_malformed' });
  });
});

describe('readSessionTurns newest first', () => {
  const turnCount = 700;
  const events = Array.from({ length: turnCount }, (_, i) =>
    turnEvents(i + 1, i % 3 === 0 ? [] : ['memory.store.get', 'plan.node.get']),
  ).flat();
  /** Turn n's prompt tokens, newest first: 1000 + n for n from turnCount down. */
  const newestFirst = (n: number): number[] =>
    Array.from({ length: n }, (_, i) => 1000 + turnCount - i);

  it('is the order a read takes when it names none', () => {
    const input = SessionTurnsReadInputSchema.parse({ sessionId: SESSION });
    expect(input.order).toBe('newest_first');
  });

  it('returns the latest turns in one read, newest first', async () => {
    const pages = pagesOver(events.slice(0, 2400), events.slice(2400));
    const page = await readSessionTurns(pages, TENANT, SESSION, {
      limit: 100,
      order: 'newest_first',
    });
    if (page.kind !== 'turns') throw new Error(`refused: ${page.reason}`);
    expect(page.turns.map((turn) => turn.promptTokens)).toEqual(newestFirst(100));
    expect(page.turns.map((turn) => turn.index)).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 1),
    );
    expect(page.turns[0]?.at).toBe(new Date(TS + turnCount * 1000 + 5).toISOString());
    expect(page.nextCursor).toBeDefined();
  });

  // One test per store split. Each split walks every turn three times, and the
  // four splits together outrun one test's 10 s budget.
  it.each([
    {
      store: 'durable and hot',
      pages: () => pagesOver(events.slice(0, 2400), events.slice(2400)),
    },
    {
      // The hot stream holds exactly one event page, so its read reaches the head full.
      store: 'one full hot page',
      pages: () =>
        pagesOver(
          events.slice(0, events.length - (SESSION_TURNS_EVENT_PAGE - 3)),
          events.slice(-(SESSION_TURNS_EVENT_PAGE - 3)),
        ),
    },
    { store: 'durable only', pages: () => pagesOver(events, []) },
    { store: 'hot only', pages: () => pagesOver([], events) },
  ])('walks its cursor back and returns every turn exactly once ($store)', async (split) => {
    const pages = split.pages();
    for (const limit of [1, 37, 200]) {
      const { turns, calls } = await readAll(pages, limit, undefined, 'newest_first');
      expect(turns.map((turn) => turn.promptTokens)).toEqual(newestFirst(turnCount));
      expect(turns.map((turn) => turn.index)).toEqual(
        Array.from({ length: turnCount }, (_, i) => i + 1),
      );
      expect(calls).toBeLessThanOrEqual(Math.ceil(turnCount / limit) + 1);
    }
  });

  it('pages back from where the page before stopped', async () => {
    const pages = pagesOver(events.slice(0, 2400), events.slice(2400));
    const first = await readSessionTurns(pages, TENANT, SESSION, {
      limit: 10,
      order: 'newest_first',
    });
    if (first.kind !== 'turns' || first.nextCursor === undefined) throw new Error('no cursor');
    const second = await readSessionTurns(pages, TENANT, SESSION, {
      limit: 10,
      order: 'newest_first',
      cursor: first.nextCursor,
    });
    if (second.kind !== 'turns') throw new Error(`refused: ${second.reason}`);
    expect(second.turns.map((turn) => turn.promptTokens)).toEqual(newestFirst(20).slice(10));
    expect(second.turns.map((turn) => turn.index)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 11),
    );
  });

  it('refuses a cursor written by the other order', async () => {
    const pages = pagesOver(events.slice(0, 2400), events.slice(2400));
    for (const [written, read] of [
      ['newest_first', 'oldest_first'],
      ['oldest_first', 'newest_first'],
    ] as const) {
      const first = await readSessionTurns(pages, TENANT, SESSION, { limit: 10, order: written });
      if (first.kind !== 'turns' || first.nextCursor === undefined) throw new Error('no cursor');
      expect(
        await readSessionTurns(pages, TENANT, SESSION, {
          limit: 10,
          order: read,
          cursor: first.nextCursor,
        }),
      ).toEqual({ kind: 'cursor_refused', reason: 'cursor_malformed' });
    }
  });

  it('reads a child run’s forwarded turns newest first', async () => {
    const own = turnEvents(1, ['workflow.run.start']);
    const child = [
      ...turnEvents(2, ['memory.store.get'], CHILD_RUN),
      ...turnEvents(3, [], CHILD_RUN),
    ].map((event) => forwardedAs(event));
    const { turns } = await readAll(
      pagesOver([], [...own, ...child]),
      1,
      CHILD_RUN,
      'newest_first',
    );
    expect(turns.map((turn) => [turn.index, turn.promptTokens])).toEqual([
      [1, 1003],
      [2, 1002],
    ]);
  });
});
