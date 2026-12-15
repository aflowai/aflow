import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  SessionIdSchema,
  type SessionId,
  type TenantId,
  ApiSessionEventSchema,
  SessionTimelineTotalsSchema,
} from '@aflow/schemas';
import { createSessionService, type SessionService } from '../services/sessions.js';
import { MAX_EVENT_BODIES, slimEventForList } from '../services/sessionTimeline.js';

const SessionReadAuthz = {
  authz: {
    resource: 'session',
    action: 'read',
    spaceIdFrom: 'requireSpace',
    resourceIdFrom: 'param',
  },
} as const;

const EventBodiesQuerySchema = z.object({
  /** Comma-separated event ids, at most `MAX_EVENT_BODIES`. */
  eventIds: z
    .string()
    .transform((value) => value.split(',').filter((id) => id.length > 0))
    .pipe(z.array(z.string().uuid()).min(1).max(MAX_EVENT_BODIES)),
  spaceId: z.string().uuid().optional(),
});

const EventsPollingResponseSchema = z.object({
  events: z.array(ApiSessionEventSchema),
  nextCursor: z.string().optional(),
  hasMore: z.boolean(),
  /** Position for the next page BACK, absent when nothing older exists. */
  olderCursor: z.string().optional(),
  hasOlder: z.boolean().optional(),
});

export const eventsRoutes: FastifyPluginAsync = async (fastify) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const sessionService = createSessionService(app.appContext);

  app.addHook('preHandler', app.authenticate);

  // GET /v1/sessions/:sessionId/events/totals — the Timeline header for the whole conversation
  app.get(
    '/:sessionId/events/totals',
    {
      config: SessionReadAuthz,
      schema: {
        tags: ['Events'],
        summary: 'Timeline totals for a whole session',
        description: `
Return the step, time, token and cost totals of the whole session, whatever page
of its events a reader holds. A step is one step execution, and its time runs
from its scheduling to its last terminal event.
        `.trim(),
        params: z.object({ sessionId: SessionIdSchema }),
        querystring: z.object({ spaceId: z.string().uuid().optional() }),
        response: { 200: SessionTimelineTotalsSchema },
      },
    },
    async (request) => {
      const tenant = await request.requireTenant();
      await request.requireSpace();
      return sessionService.getSessionTimelineTotals(tenant.tenantId, request.params.sessionId);
    },
  );

  // GET /v1/sessions/:sessionId/events/bodies — named events with their payload bodies
  app.get(
    '/:sessionId/events/bodies',
    {
      config: SessionReadAuthz,
      schema: {
        tags: ['Events'],
        summary: 'Session events with their payload bodies',
        description: `
Return the named events whole, bodies included, in the order named. The events
list leaves the bodies out, and a reader asks for them here when it opens an
event. \`?eventIds=\` takes at most ${String(MAX_EVENT_BODIES)} comma-separated ids. An id
this session does not hold is left out of the answer.
        `.trim(),
        params: z.object({ sessionId: SessionIdSchema }),
        querystring: EventBodiesQuerySchema,
        response: { 200: z.object({ events: z.array(ApiSessionEventSchema) }) },
      },
    },
    async (request) => {
      const tenant = await request.requireTenant();
      await request.requireSpace();
      const events = await sessionService.getSessionEventBodies(
        tenant.tenantId,
        request.params.sessionId,
        request.query.eventIds,
      );
      return { events };
    },
  );

  // GET /v1/sessions/:sessionId/events — paginated JSON (no SSE)
  app.get(
    '/:sessionId/events',
    {
      config: SessionReadAuthz,
      schema: {
        tags: ['Events'],
        summary: 'Poll session events (JSON)',
        description: `
Return a finite page of session events as JSON. Requires \`?limit=\`.

Direction is set by the cursor. \`?after=\` walks forward from a position;
\`?before=\` walks backward from one. **With neither, the page is the NEWEST
one** — a reader with no position wants the end of a history, and answering
with its beginning is what leaves the middle of a long session unreachable.

Each event carries its metadata and refs but no payload body. An \`inline:\`
ref, a state value, a pause contract and a surface mutation are left out, and
\`bodiesOmitted\` marks the event. \`GET /sessions/:id/events/bodies\` returns
it whole.

Live tail uses the realtime WebSocket \`session.events\` topic (Plan 170).
        `.trim(),
        params: z.object({
          sessionId: SessionIdSchema,
        }),
        querystring: z.object({
          after: z.string().optional(),
          before: z.string().optional(),
          limit: z.coerce.number().int().positive().max(1000),
          spaceId: z.string().uuid().optional(),
        }),
        headers: z.object({
          'last-event-id': z.string().optional(),
        }),
        response: {
          200: EventsPollingResponseSchema,
          400: z.object({
            error: z.string(),
            reason: z.string(),
            message: z.string(),
          }),
          410: z.object({
            error: z.string(),
            reason: z.string(),
            lastKnownCursor: z.string().optional(),
            message: z.string(),
          }),
        },
      },
    },
    async (request, reply) => {
      const tenant = await request.requireTenant();
      await request.requireSpace();
      const { sessionId } = request.params;
      const { after, before, limit } = request.query;
      const lastEventId = request.headers['last-event-id'] ?? after;

      if (lastEventId !== undefined && before !== undefined) {
        // Two directions at once has no meaning, and picking one silently would
        // hand back a page the caller cannot place.
        await reply.status(400).send({
          error: 'InvalidQuery',
          reason: 'conflicting_cursors',
          message: 'Pass `after` or `before`, not both.',
        });
        return;
      }

      if (lastEventId !== undefined) {
        return handlePollingMode(
          sessionService,
          tenant.tenantId,
          sessionId,
          lastEventId,
          limit,
          reply,
        );
      }

      return handleBackwardMode(sessionService, tenant.tenantId, sessionId, before, limit, reply);
    },
  );
};

async function handlePollingMode(
  sessionService: SessionService,
  tenantId: TenantId,
  runId: SessionId,
  after: string | undefined,
  limit: number,
  reply: FastifyReply,
): Promise<void> {
  const result = await sessionService.getSessionEvents(tenantId, runId, after, limit);

  if (result.kind === 'reconcile_required') {
    await reply.status(410).send({
      error: 'ReconcileRequired',
      reason: result.reason,
      ...(result.cursor ? { lastKnownCursor: result.cursor } : {}),
      message:
        'Session event cursor is no longer replayable from hot or durable storage. Re-fetch the snapshot endpoint to resume.',
    });
    return;
  }

  await reply.send({
    events: result.events.map(slimEventForList),
    // The reader's own position, not the last event's id. A page whose events
    // were all filtered downstream still has to advance, and an event id is
    // not something the reader can seek to.
    nextCursor:
      result.nextCursor !== undefined && result.nextCursor.length > 0
        ? result.nextCursor
        : undefined,
    hasMore: result.hasMore,
  });
}

/**
 * The backward page, and the default when a caller names no position.
 *
 * `hasMore` is reported false because there is nothing after this page: it ends
 * at the newest event the reader could see, and anything later arrives on the
 * live tail rather than by polling forward.
 */
async function handleBackwardMode(
  sessionService: SessionService,
  tenantId: TenantId,
  runId: SessionId,
  before: string | undefined,
  limit: number,
  reply: FastifyReply,
): Promise<void> {
  const result = await sessionService.getSessionEventsBefore(tenantId, runId, before, limit);

  if (result.kind === 'reconcile_required') {
    await reply.status(410).send({
      error: 'ReconcileRequired',
      reason: result.reason,
      ...(result.cursor ? { lastKnownCursor: result.cursor } : {}),
      message:
        'Session event cursor is no longer replayable from hot or durable storage. Re-fetch the snapshot endpoint to resume.',
    });
    return;
  }

  await reply.send({
    events: result.events.map(slimEventForList),
    nextCursor:
      result.nextCursor !== undefined && result.nextCursor.length > 0
        ? result.nextCursor
        : undefined,
    hasMore: false,
    olderCursor: result.olderCursor,
    hasOlder: result.hasOlder,
  });
}
