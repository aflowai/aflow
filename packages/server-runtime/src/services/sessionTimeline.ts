/**
 * What the Timeline reads besides the event pages: the list's slim event, the
 * bodies of the events a reader opens, and the header totals for the whole
 * conversation.
 *
 * The list leaves bodies out because a long conversation's events carry tens
 * of megabytes of them, and the Timeline shows none until a step is opened.
 */
import type { Redis } from 'ioredis';
import type { ApiSessionEvent, SessionId, SessionTimelineTotals, TenantId } from '@aflow/schemas';
import { createTenantContext, withTenantSchema, eventLog } from '@aflow/database';
import type { Database } from '@aflow/database';
import { readSessionEventEntries } from '@aflow/redis';
import type { SessionEvent as RedisRunEvent } from '@aflow/redis';
import type { AppContext } from './context.js';
import { projectPostgresEventToApi, projectRedisEventToApi } from './eventProjection.js';
import { readFlushWatermark } from './sessionTail.js';

// ============================================================================
// The session service's Timeline reads
// ============================================================================

/** What the session service answers for the Timeline beside its event pages. */
export interface SessionTimelineReads {
  /** The Timeline header's totals for the whole conversation, not one page of it. */
  getSessionTimelineTotals(
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<SessionTimelineTotals>;
  /** The named events with their payload bodies, which the events list leaves out. */
  getSessionEventBodies(
    tenantId: TenantId,
    sessionId: SessionId,
    eventIds: readonly string[],
  ): Promise<ApiSessionEvent[]>;
}

/** The Timeline reads against the context's stores. Without a database they answer empty. */
export function timelineReadsFor(ctx: Pick<AppContext, 'db' | 'redis'>): SessionTimelineReads {
  const { db, redis } = ctx;
  return {
    async getSessionTimelineTotals(tenantId, sessionId) {
      if (!db) return foldTimelineTotals([]);
      return readTimelineTotals(db, redis, tenantId, sessionId);
    },
    async getSessionEventBodies(tenantId, sessionId, eventIds) {
      if (!db || eventIds.length === 0) return [];
      return readEventBodies(db, redis, tenantId, sessionId, eventIds);
    },
  };
}

// ============================================================================
// The list's slim event
// ============================================================================

function isInlineRef(ref: unknown): boolean {
  return typeof ref === 'string' && ref.startsWith('inline:');
}

/**
 * The event as the list returns it: metadata and refs, without a body.
 *
 * An `inline:` ref is its payload, so it is left out, and a ref to a store
 * stays because it is a pointer. State values, pause contracts and surface
 * mutations go too, and `bodiesOmitted` tells the reader to ask for them.
 */
export function slimEventForList<E extends ListedEvent>(event: E): E {
  let omitted = false;
  const data: Record<string, unknown> = { ...event.data };

  for (const key of ['payloadRef', 'errorRef', 'requestedInputRef']) {
    if (isInlineRef(data[key])) {
      delete data[key];
      omitted = true;
    }
  }
  for (const key of ['pauseContract', 'workflowTaskSurfaceUpdate']) {
    if (data[key] !== undefined) {
      delete data[key];
      omitted = true;
    }
  }
  const patch = data['runtimeStatePatch'] as
    { version: number; changed: Array<{ key: string }> } | undefined;
  if (patch !== undefined) {
    data['runtimeStatePatch'] = {
      version: patch.version,
      changed: patch.changed.map(({ key }) => ({ key })),
    };
    omitted = true;
  }
  const outputVariables = data['outputVariables'] as Array<Record<string, unknown>> | undefined;
  if (outputVariables !== undefined) {
    data['outputVariables'] = outputVariables.map(({ value: _value, ...rest }) => rest);
    omitted = true;
  }

  let metadata = event.metadata;
  if (metadata !== undefined) {
    const inlineKeys = ['inputRef', 'outputRef'].filter((key) => isInlineRef(metadata?.[key]));
    if (inlineKeys.length > 0) {
      metadata = { ...metadata };
      for (const key of inlineKeys) delete metadata[key];
      omitted = true;
    }
  }

  const { surfaceMutations, metadata: _metadata, bodiesOmitted: _bodiesOmitted, ...rest } = event;
  if (surfaceMutations !== undefined) omitted = true;

  return {
    ...rest,
    data,
    ...(metadata !== undefined ? { metadata } : {}),
    ...(omitted ? { bodiesOmitted: true } : {}),
  } as unknown as E;
}

/** The parts of an event the list's projection reads. */
export interface ListedEvent {
  data: object;
  metadata?: Record<string, unknown> | undefined;
  surfaceMutations?: unknown;
  bodiesOmitted?: true | undefined;
}

// ============================================================================
// Header totals — the pure fold
// ============================================================================

/** The fields of one event the totals read. Nothing else is loaded for them. */
export interface TotalsEvent {
  eventId: string;
  eventType: string;
  timestampMs: number;
  stepId?: string | null | undefined;
  stepExecutionId?: string | null | undefined;
  attempt?: number | null | undefined;
  usage?: unknown;
  metadata?: Record<string, unknown> | null | undefined;
}

/** The event types a step is folded from. The fold reads no other event. */
export const TOTALS_EVENT_TYPES = [
  'StepScheduled',
  'StepWaitingOnExecutor',
  'StepStarted',
  'StepSucceeded',
  'StepFailed',
  'StepPaused',
  'SessionPaused',
  'SubflowEventForwarded',
] as const;

/** A forwarded child event that the Timeline shows as a step of its own. */
const FORWARDED_STEP_SOURCES = new Set([
  'StepScheduled',
  'StepWaitingOnExecutor',
  'StepSucceeded',
  'StepCompleted',
  'StepFailed',
]);

const LOCAL_PROVIDER = 'ollama';

type StepStatus = 'scheduled' | 'running' | 'succeeded' | 'failed' | 'retrying' | 'paused';

interface StepTally {
  status: StepStatus;
  scheduledAtMs?: number;
  completedAtMs?: number;
  usage?: Record<string, unknown>;
  dispatchWrapper?: boolean;
}

interface StepUpdate {
  key: string;
  status: StepStatus | undefined;
  scheduled: boolean;
  ends: boolean;
  usage: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function idPart(value: unknown, fallback: string): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function statusOf(
  eventType: string,
  metadata: Record<string, unknown>,
): { status: StepStatus | undefined; scheduled: boolean; ends: boolean } {
  switch (eventType) {
    case 'StepScheduled':
      return { status: 'scheduled', scheduled: true, ends: false };
    case 'StepWaitingOnExecutor':
      return { status: 'scheduled', scheduled: false, ends: false };
    case 'StepStarted':
      return { status: 'running', scheduled: false, ends: false };
    case 'StepSucceeded':
    case 'StepCompleted':
      return {
        status: metadata['outputUnread'] === true ? 'failed' : 'succeeded',
        scheduled: false,
        ends: true,
      };
    case 'StepFailed':
      return {
        status: metadata['willRetry'] === true ? 'retrying' : 'failed',
        scheduled: false,
        ends: true,
      };
    case 'StepPaused':
    case 'SessionPaused':
      return { status: 'paused', scheduled: false, ends: true };
    default:
      return { status: undefined, scheduled: false, ends: false };
  }
}

/** The step an event belongs to and what it changes there, or `null` for no step. */
function stepOf(event: TotalsEvent): StepUpdate | null {
  const metadata = event.metadata ?? {};
  if (event.eventType === 'SubflowEventForwarded') {
    const source = metadata['sourceEventType'];
    if (typeof source !== 'string' || !FORWARDED_STEP_SOURCES.has(source)) return null;
    const execId = metadata['sourceStepExecutionId'];
    const key =
      typeof execId === 'string'
        ? execId
        : `subflow-${idPart(metadata['sourceRunId'], '')}-${idPart(metadata['sourceStepId'], event.eventId)}`;
    return { key: `forwarded:${key}`, ...statusOf(source, metadata), usage: metadata['usage'] };
  }
  const isStepEvent = event.eventType.startsWith('Step') || event.eventType === 'SessionPaused';
  if (!isStepEvent || !event.stepId) return null;
  const key = event.stepExecutionId ?? `${event.stepId}-${String(event.attempt ?? 1)}`;
  const succeeded = event.eventType === 'StepSucceeded' || event.eventType === 'StepCompleted';
  return {
    key,
    ...statusOf(event.eventType, metadata),
    usage: succeeded ? event.usage : undefined,
  };
}

/**
 * The totals of a conversation from its step events, in the order they were
 * written.
 */
export function foldTimelineTotals(events: Iterable<TotalsEvent>): SessionTimelineTotals {
  const steps = new Map<string, StepTally>();

  for (const event of events) {
    const step = stepOf(event);
    if (step === null) continue;
    let tally = steps.get(step.key);
    if (tally === undefined) {
      tally = { status: 'scheduled' };
      steps.set(step.key, tally);
    }
    if (step.status !== undefined) tally.status = step.status;
    if (step.scheduled) tally.scheduledAtMs = event.timestampMs;
    if (step.ends) tally.completedAtMs = event.timestampMs;
    const usage = asRecord(step.usage);
    if (usage !== undefined) tally.usage = usage;
    const wrapper = event.metadata?.['dispatchWrapper'];
    if (typeof wrapper === 'boolean') tally.dispatchWrapper = wrapper;
  }

  const totals: SessionTimelineTotals = {
    totalSteps: 0,
    completedSteps: 0,
    failedSteps: 0,
    totalDurationMs: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    totalCacheReadTokens: 0,
    models: [],
    ranLocally: false,
  };
  const models = new Set<string>();
  const providers: string[] = [];

  for (const tally of steps.values()) {
    if (tally.dispatchWrapper === true && tally.status === 'succeeded') continue;
    totals.totalSteps += 1;
    if (tally.status === 'succeeded') totals.completedSteps += 1;
    if (tally.status === 'failed') totals.failedSteps += 1;
    if (tally.scheduledAtMs !== undefined && tally.completedAtMs !== undefined) {
      totals.totalDurationMs += Math.max(0, tally.completedAtMs - tally.scheduledAtMs);
    }
    const usage = tally.usage;
    if (usage === undefined) continue;
    totals.totalPromptTokens += num(usage['promptTokens']);
    totals.totalCompletionTokens += num(usage['completionTokens']);
    totals.totalTokens += num(usage['totalTokens']);
    totals.totalCostUsd += num(usage['totalCostUsd']);
    totals.totalCacheReadTokens += num(usage['cacheReadTokens']);
    const model = usage['model'];
    if (typeof model === 'string' && model !== '') models.add(model);
    const provider = usage['provider'];
    if (typeof provider === 'string' && provider !== '') providers.push(provider);
  }

  totals.models = [...models].sort();
  totals.ranLocally = providers.length > 0 && providers.every((p) => p === LOCAL_PROVIDER);
  return totals;
}

// ============================================================================
// Readers
// ============================================================================

/** Bounds the read of the hot tail past the flush watermark. */
const HOT_TAIL_PAGE = 500;
const HOT_TAIL_MAX_PAGES = 40;

/**
 * The Redis entries past what Postgres holds, or the whole stream when nothing
 * has been flushed. Bounded, because the flush keeps this tail short.
 */
async function readHotTail(
  db: Database,
  redis: Redis | null,
  tenantId: TenantId,
  sessionId: SessionId,
): Promise<RedisRunEvent[]> {
  if (!redis) return [];
  let cursor = (await readFlushWatermark(db, tenantId, sessionId)) ?? '0';
  const events: RedisRunEvent[] = [];
  for (let page = 0; page < HOT_TAIL_MAX_PAGES; page += 1) {
    const read = await readSessionEventEntries(redis, tenantId, sessionId, cursor, HOT_TAIL_PAGE);
    for (const entry of read.entries) events.push(entry.event);
    if (read.scanned < HOT_TAIL_PAGE) break;
    cursor = read.lastId;
  }
  return events;
}

function totalsEventFromRedis(event: RedisRunEvent): TotalsEvent {
  return {
    eventId: event.eventId,
    eventType: event.eventType,
    timestampMs: event.timestamp,
    stepId: event.stepId,
    stepExecutionId: event.stepExecutionId,
    attempt: event.attempt,
    usage: event.usage,
    metadata: event.metadata,
  };
}

/**
 * The header totals for the whole conversation.
 *
 * Postgres answers with the few fields the fold reads, picked out of each
 * envelope in SQL, so no payload body leaves the database. The hot tail past
 * the flush watermark is folded after it.
 */
export async function readTimelineTotals(
  db: Database,
  redis: Redis | null,
  tenantId: TenantId,
  sessionId: SessionId,
): Promise<SessionTimelineTotals> {
  const { and, asc, eq, inArray, sql } = await import('drizzle-orm');
  const rows = await withTenantSchema(db, createTenantContext(tenantId), async (tx) =>
    tx
      .select({
        eventId: eventLog.eventId,
        eventType: eventLog.eventType,
        timestamp: eventLog.timestamp,
        stepId: sql<string | null>`${eventLog.envelope}->>'stepId'`,
        stepExecutionId: sql<string | null>`${eventLog.envelope}->>'stepExecutionId'`,
        attempt: sql<number | null>`(${eventLog.envelope}->>'attempt')::int`,
        usage: sql<unknown>`${eventLog.envelope}->'usage'`,
        metadata: sql<Record<string, unknown> | null>`jsonb_strip_nulls(jsonb_build_object(
          'dispatchWrapper', ${eventLog.envelope}->'metadata'->'dispatchWrapper',
          'outputUnread', ${eventLog.envelope}->'metadata'->'outputUnread',
          'willRetry', ${eventLog.envelope}->'metadata'->'willRetry',
          'sourceEventType', ${eventLog.envelope}->'metadata'->'sourceEventType',
          'sourceStepExecutionId', ${eventLog.envelope}->'metadata'->'sourceStepExecutionId',
          'sourceStepId', ${eventLog.envelope}->'metadata'->'sourceStepId',
          'sourceRunId', ${eventLog.envelope}->'metadata'->'sourceRunId',
          'usage', ${eventLog.envelope}->'metadata'->'usage'
        ))`,
      })
      .from(eventLog)
      .where(
        and(
          eq(eventLog.sessionId, sessionId),
          inArray(eventLog.eventType, [...TOTALS_EVENT_TYPES]),
        ),
      )
      .orderBy(asc(eventLog.sequenceNumber)),
  );

  const wanted = new Set<string>(TOTALS_EVENT_TYPES);
  const seen = new Set<string>();
  const events: TotalsEvent[] = [];
  for (const row of rows) {
    seen.add(row.eventId);
    events.push({ ...row, timestampMs: row.timestamp.getTime() });
  }
  for (const event of await readHotTail(db, redis, tenantId, sessionId)) {
    if (seen.has(event.eventId) || !wanted.has(event.eventType)) continue;
    seen.add(event.eventId);
    events.push(totalsEventFromRedis(event));
  }
  return foldTimelineTotals(events);
}

/** The most events one bodies request may name. */
export const MAX_EVENT_BODIES = 50;

/**
 * The named events whole, bodies included, in the order they were named. An
 * id this session does not hold is left out.
 */
export async function readEventBodies(
  db: Database,
  redis: Redis | null,
  tenantId: TenantId,
  sessionId: SessionId,
  eventIds: readonly string[],
): Promise<ApiSessionEvent[]> {
  const { and, eq, inArray } = await import('drizzle-orm');
  const found = new Map<string, ApiSessionEvent>();
  const rows = await withTenantSchema(db, createTenantContext(tenantId), async (tx) =>
    tx
      .select()
      .from(eventLog)
      .where(and(eq(eventLog.sessionId, sessionId), inArray(eventLog.eventId, [...eventIds]))),
  );
  for (const row of rows) {
    const projected = projectPostgresEventToApi(row);
    if (projected !== null) found.set(projected.eventId, projected);
  }
  if (found.size < eventIds.length) {
    const missing = new Set(eventIds.filter((id) => !found.has(id)));
    for (const event of await readHotTail(db, redis, tenantId, sessionId)) {
      if (missing.has(event.eventId)) found.set(event.eventId, projectRedisEventToApi(event));
    }
  }
  return eventIds.flatMap((id) => {
    const event = found.get(id);
    return event === undefined ? [] : [event];
  });
}
