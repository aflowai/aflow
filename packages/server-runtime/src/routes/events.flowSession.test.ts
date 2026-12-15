/**
 * A finished flow session is read from the durable log, and the flush stores an
 * entry it cannot parse as it found it. The events page must still answer 200
 * with every event in the shape `ApiSessionEventSchema` declares.
 */
import { describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { SessionEvent as RedisRunEvent } from '@aflow/redis';
import type { EventLogRow } from '@aflow/database';
import { ApiSessionEventSchema, SessionTimelineTotalsSchema } from '@aflow/schemas';
import { beforeFrom, tailAfterFrom, type TailAfterPort } from '../services/sessionTail.js';
import { decodeSessionCursor, encodeSessionCursor } from '../services/sessionCursor.js';
import { projectPostgresEventToApi } from '../services/eventProjection.js';
import { foldTimelineTotals } from '../services/sessionTimeline.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const SPACE = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-0000000000aa';
const STEP_EXEC = '00000000-0000-4000-8000-0000000000b1';
const TS = 1_765_400_000_000;

function row(envelope: Record<string, unknown>, seq: number): EventLogRow {
  return {
    eventId: envelope['eventId'],
    eventType: envelope['eventType'],
    eventVersion: 1,
    sessionId: SESSION,
    stepExecutionId: null,
    parentStepExecutionId: null,
    stepId: null,
    stepType: null,
    attempt: 1,
    timestamp: new Date(TS + seq),
    payloadRef: null,
    errorRef: null,
    requestedInputRef: null,
    operationId: null,
    idempotencyKey: `${String(envelope['eventId'])}:flushed`,
    sequenceNumber: seq,
    envelope,
  } as unknown as EventLogRow;
}

const flowEvents: RedisRunEvent[] = [
  {
    eventId: '00000000-0000-4000-8000-000000000e01',
    eventType: 'SessionStarted',
    timestamp: TS,
    sessionId: SESSION,
    metadata: { agentVersion: '1' },
  },
  {
    eventId: '00000000-0000-4000-8000-000000000e02',
    eventType: 'StepScheduled',
    timestamp: TS + 1,
    sessionId: SESSION,
    stepId: 'fetch',
    stepExecutionId: STEP_EXEC,
    stepType: 'api',
    attempt: 1,
    metadata: { stepName: 'Fetch', operationId: 'api.http.call' },
  },
  {
    eventId: '00000000-0000-4000-8000-000000000e04',
    eventType: 'SessionCompleted',
    timestamp: TS + 3,
    sessionId: SESSION,
    stepId: 'fetch',
    stepExecutionId: STEP_EXEC,
    outputRef: 'inline:e30=',
    outputVariables: [{ key: 'result', name: 'Result', value: null }],
    usageSummary: {
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      models: [],
    },
    metadata: { stepName: 'Fetch', operationId: 'api.http.call' },
  },
];

// Stored raw by the flush: its step execution id is no UUID, which the API
// schema requires of `stepExecutionId`.
const unparsedEnvelope = {
  eventId: '00000000-0000-4000-8000-000000000e03',
  eventType: 'StepSucceeded',
  timestamp: TS + 2,
  sessionId: SESSION,
  stepId: 'fetch',
  stepExecutionId: 'fetch:1',
  stepType: 'api',
  attempt: 1,
};

const durableRows: EventLogRow[] = [
  row(flowEvents[0] as Record<string, unknown>, 1),
  row(flowEvents[1] as Record<string, unknown>, 2),
  row(unparsedEnvelope, 3),
  row(flowEvents[2] as Record<string, unknown>, 4),
];

function durableOnlyPort(): TailAfterPort {
  return {
    readRedisFrom: async (fromStreamId) => ({
      entries: [],
      scanned: 0,
      lastId: fromStreamId,
      oldestId: null,
    }),
    seekPostgresSequence: async (eventId) =>
      durableRows.find((r) => r.eventId === eventId)?.sequenceNumber ?? null,
    readPostgresPage: async (afterSeq, limit) =>
      durableRows.filter((r) => afterSeq === null || r.sequenceNumber > afterSeq).slice(0, limit),
    readFlushWatermark: async () => null,
    readRedisBefore: async () => ({ entries: [], hasOlder: false, oldestId: null }),
    readPostgresBefore: async (beforeSeq, limit) =>
      durableRows.filter((r) => beforeSeq === null || r.sequenceNumber < beforeSeq).slice(-limit),
  };
}

vi.mock('../services/sessions.js', () => ({
  createSessionService: () => ({
    getSessionEventsBefore: async (
      _t: unknown,
      _s: unknown,
      before: string | undefined,
      limit: number,
    ) => {
      const decoded = before === undefined ? null : decodeSessionCursor(before);
      return {
        kind: 'events',
        ...(await beforeFrom(
          durableOnlyPort(),
          decoded === null
            ? null
            : {
                ...(decoded.eventId !== undefined ? { eventId: decoded.eventId } : {}),
                ...(decoded.postgresSequence !== undefined
                  ? { postgresSequence: decoded.postgresSequence }
                  : {}),
              },
          limit,
        )),
      };
    },
    getSessionEvents: async (_t: unknown, _s: unknown, after: string | undefined, limit: number) =>
      tailAfterFrom(durableOnlyPort(), after, limit),
    getSessionEventBodies: async (_t: unknown, _s: unknown, ids: readonly string[]) =>
      ids.flatMap((id) => {
        const found = durableRows.find((r) => r.eventId === id);
        const projected = found ? projectPostgresEventToApi(found) : null;
        return projected ? [projected] : [];
      }),
    getSessionTimelineTotals: async () =>
      foldTimelineTotals(flowEvents.map((e) => ({ ...e, timestampMs: e.timestamp }))),
  }),
}));

const { eventsRoutes } = await import('./events.js');

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { appContext: unknown }).appContext = { db: null, redis: null };
  app.decorate('authenticate', async () => {});
  app.addHook('onRequest', async (request: FastifyRequest) => {
    Object.assign(request, {
      requireTenant: async () => ({ tenantId: TENANT, tenantRole: 'owner' }),
      requireSpace: async () => ({ spaceId: SPACE, spaceRole: 'admin', canWrite: true }),
    });
  });
  await app.register(eventsRoutes, { prefix: '/v1/sessions' });
  await app.ready();
  return app;
}

interface EventsBody {
  events: Array<Record<string, unknown> & { eventId: string; data: Record<string, unknown> }>;
  nextCursor?: string;
  hasMore: boolean;
}

interface BackwardBody extends EventsBody {
  olderCursor?: string;
  hasOlder: boolean;
}

describe('GET /v1/sessions/:id/events for a finished flow session', () => {
  it('answers 200 with the durable events and leaves out the one the flush stored raw', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events?limit=50&spaceId=${SPACE}`,
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json<EventsBody>();
    expect(body.events.map((e) => e.eventType)).toEqual([
      'SessionStarted',
      'StepScheduled',
      'SessionCompleted',
    ]);
    for (const event of body.events) {
      expect(ApiSessionEventSchema.safeParse(event).success).toBe(true);
    }
    const completed = body.events[2];
    expect(completed?.stepExecutionId).toBe(STEP_EXEC);
    expect(completed?.sequenceNumber).toBe(4);
    expect(completed?.timestamp).toBe(new Date(TS + 3).toISOString());
    expect(completed?.data).toEqual({
      stepId: 'fetch',
      outputVariables: [{ key: 'result', name: 'Result' }],
    });
    expect(completed?.bodiesOmitted).toBe(true);
    expect(body.events[0]?.bodiesOmitted).toBeUndefined();
    expect(body.hasMore).toBe(false);
  });

  it('moves the forward cursor past the row it leaves out', async () => {
    const after = encodeSessionCursor({ postgresSequence: 1 });
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events?limit=2&spaceId=${SPACE}&after=${after}`,
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json<EventsBody>();
    expect(body.events.map((e) => e.eventType)).toEqual(['StepScheduled']);
    expect(body.hasMore).toBe(true);
    expect(decodeSessionCursor(body.nextCursor ?? '')?.postgresSequence).toBe(3);
  });

  it('moves the backward cursor past a page whose durable rows it all leaves out', async () => {
    const app = await buildApp();
    const before = encodeSessionCursor({ postgresSequence: 4 });
    const gap = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events?limit=1&spaceId=${SPACE}&before=${before}`,
    });
    expect(gap.statusCode).toBe(200);
    const gapBody = gap.json<BackwardBody>();
    expect(gapBody.events).toEqual([]);
    expect(gapBody.hasOlder).toBe(true);
    expect(decodeSessionCursor(gapBody.olderCursor ?? '')?.postgresSequence).toBe(3);

    const next = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events?limit=1&spaceId=${SPACE}&before=${gapBody.olderCursor ?? ''}`,
    });
    await app.close();

    expect(next.statusCode).toBe(200);
    const nextBody = next.json<BackwardBody>();
    expect(nextBody.events.map((e) => e.eventType)).toEqual(['StepScheduled']);
    expect(nextBody.hasOlder).toBe(true);
    expect(decodeSessionCursor(nextBody.olderCursor ?? '')?.postgresSequence).toBe(2);
  });
});

describe('GET /v1/sessions/:id/events/bodies', () => {
  it('returns the named events whole, with the bodies the list leaves out', async () => {
    const completedId = flowEvents[2]?.eventId ?? '';
    const startedId = flowEvents[0]?.eventId ?? '';
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events/bodies?eventIds=${completedId},${startedId}&spaceId=${SPACE}`,
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json<EventsBody>();
    expect(body.events.map((e) => e.eventId)).toEqual([completedId, startedId]);
    expect(body.events[0]?.data).toEqual({
      stepId: 'fetch',
      payloadRef: 'inline:e30=',
      outputVariables: [{ key: 'result', name: 'Result', value: null }],
    });
    expect(body.events[0]?.bodiesOmitted).toBeUndefined();
  });

  it('refuses a request naming no event or more than fifty', async () => {
    const ids = Array.from(
      { length: 51 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    const app = await buildApp();
    const none = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events/bodies?eventIds=&spaceId=${SPACE}`,
    });
    const tooMany = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events/bodies?eventIds=${ids.join(',')}&spaceId=${SPACE}`,
    });
    await app.close();

    expect(none.statusCode).toBe(400);
    expect(tooMany.statusCode).toBe(400);
  });
});

describe('GET /v1/sessions/:id/events/totals', () => {
  it('answers with the totals of the whole session in the declared shape', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/events/totals?spaceId=${SPACE}`,
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(SessionTimelineTotalsSchema.parse(body)).toEqual(body);
    expect(body).toMatchObject({ totalSteps: 1, completedSteps: 0, failedSteps: 0 });
  });
});
