/**
 * A host reading a flow session through GET /v1/sessions/:id/snapshot reads
 * what each step did: its status, its redacted output or a stand-in that says
 * why the output is not carried, and its error.
 */
import { describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ApiSessionEvent, SessionId } from '@aflow/schemas';
import { getFailedRunFallbackMessage } from '@aflow/schemas';
import type { AuthUser } from '../plugins/auth.js';
import type * as SessionTail from '../services/sessionTail.js';
import type * as SessionSpaceAccess from '../lib/sessionSpaceAccess.js';
import { SnapshotStepSchema } from '@aflow/schemas';
import { SNAPSHOT_STEP_OUTPUT_MAX_CHARS } from '../services/snapshotSteps.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const SPACE = '00000000-0000-4000-8000-000000000002';
const SESSION = '00000000-0000-4000-8000-0000000000aa' as SessionId;
const FETCH = '00000000-0000-4000-8000-0000000000b1';
const REPORT = '00000000-0000-4000-8000-0000000000b2';
const NOTIFY = '00000000-0000-4000-8000-0000000000b3';
const TS = 1_765_400_000_000;

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value), 'utf8').toString('base64')}`;
}

function event(
  seq: number,
  eventType: string,
  stepExecutionId: string | undefined,
  data: ApiSessionEvent['data'] = {},
  metadata?: Record<string, unknown>,
): ApiSessionEvent {
  return {
    eventId: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    eventType,
    sessionId: SESSION,
    ...(stepExecutionId ? { stepExecutionId } : {}),
    timestamp: new Date(TS + seq).toISOString(),
    sequenceNumber: seq,
    eventVersion: 1,
    data,
    ...(metadata ? { metadata } : {}),
  };
}

// A flow of three steps, none displaying its output: the conversation shows
// none of them, so only `steps` says what they did.
const flowEvents: ApiSessionEvent[] = [
  event(1, 'SessionStarted', undefined),
  event(
    2,
    'StepScheduled',
    FETCH,
    { stepId: 'fetch', stepType: 'api', attempt: 1 },
    {
      stepName: 'Fetch',
      operationId: 'api.http.call',
    },
  ),
  event(
    3,
    'StepSucceeded',
    FETCH,
    {
      stepId: 'fetch',
      stepType: 'api',
      attempt: 1,
      payloadRef: inline({
        status: 200,
        headers: { authorization: 'Bearer s3cr3t' },
        token: 'tk-1',
      }),
    },
    { stepName: 'Fetch', operationId: 'api.http.call' },
  ),
  event(
    4,
    'StepSucceeded',
    REPORT,
    {
      stepId: 'report',
      stepType: 'ai',
      attempt: 1,
      payloadRef: inline({ text: 'r'.repeat(SNAPSHOT_STEP_OUTPUT_MAX_CHARS) }),
    },
    { stepName: 'Report', operationId: 'ai.text.generate' },
  ),
  event(
    5,
    'StepFailed',
    NOTIFY,
    { stepId: 'notify', stepType: 'api', attempt: 1 },
    {
      stepName: 'Notify',
      operationId: 'api.http.call',
      errorCode: 'INTERNAL_ERROR',
      errorMessage: 'connect ECONNREFUSED 10.0.0.4:443',
      errorClassification: 'internal',
    },
  ),
  event(6, 'SessionFailed', NOTIFY, {}, { errorClassification: 'internal' }),
];

vi.mock('../services/sessions.js', () => ({
  createSessionService: () => ({
    getSessionById: async () => ({
      sessionId: SESSION,
      status: 'FAILED',
      createdAt: new Date(TS).toISOString(),
      updatedAt: new Date(TS + 6).toISOString(),
      stepCount: 3,
    }),
  }),
  buildInlineAgentDefinition: () => ({ flowId: 'flow', version: 1 }),
}));
vi.mock('./mcp-elicitations.js', () => ({ registerMcpElicitationRoutes: vi.fn() }));
vi.mock('../lib/sessionMembership.js', () => ({
  recordSpeechJoin: vi.fn(),
  recordStartInvites: vi.fn(),
}));
vi.mock('../lib/sessionSpaceAccess.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SessionSpaceAccess>()),
  assertSessionSpaceAccess: async () => true,
}));
vi.mock('../services/sessionTail.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SessionTail>()),
  createSessionTailService: () => ({
    tailBefore: async () => ({
      events: flowEvents,
      eventCursors: flowEvents.map((e) => e.eventId),
      nextCursor: 'cursor-6',
      hasOlder: false,
    }),
  }),
}));
vi.mock('../services/readSimulatedBindings.js', () => ({
  readSimulatedBindings: async () => [],
}));
vi.mock('../services/workflowRunCatchup.js', () => ({
  buildSessionCatchupEvents: async () => ({
    events: [],
    runsTruncated: false,
    tasksTruncated: 0,
    details: new Map(),
  }),
}));

const { runsRoutes } = await import('./runs.js');

const OPERATOR: AuthUser = {
  userId: '00000000-0000-4000-8000-0000000000c1' as AuthUser['userId'],
  roles: [],
  authMethod: 'jwt',
  isServicePrincipal: false,
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  (app as unknown as { appContext: unknown }).appContext = {
    db: {},
    redis: null,
    payloadStore: { retrieve: vi.fn() },
  };
  app.decorate('authenticate', async (request: FastifyRequest) => {
    request.authUser = OPERATOR;
  });
  app.addHook('onRequest', async (request: FastifyRequest) => {
    Object.assign(request, {
      requireTenant: async () => ({ tenantId: TENANT, tenantRole: 'owner' }),
      requireSpace: async () => ({ spaceId: SPACE, spaceRole: 'admin', canWrite: true }),
    });
  });
  await app.register(runsRoutes, { prefix: '/v1/sessions' });
  await app.ready();
  return app;
}

const SnapshotBodySchema = z.object({
  snapshot: z.object({ messages: z.array(z.object({ content: z.string() })) }).passthrough(),
  steps: z.array(SnapshotStepSchema),
});

describe('GET /v1/sessions/:id/snapshot for a flow session', () => {
  it('carries every step with its status, redacted output and error', async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/v1/sessions/${SESSION}/snapshot?spaceId=${SPACE}`,
    });
    await app.close();

    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('s3cr3t');
    expect(res.body).not.toContain('tk-1');
    expect(res.body).not.toContain('ECONNREFUSED');
    const body = SnapshotBodySchema.parse(res.json());

    expect(body.steps.map((s) => [s.stepId, s.status])).toEqual([
      ['fetch', 'succeeded'],
      ['report', 'succeeded'],
      ['notify', 'failed'],
    ]);
    expect(body.steps[0]).toMatchObject({
      stepExecutionId: FETCH,
      stepName: 'Fetch',
      operationId: 'api.http.call',
      output: {
        kind: 'value',
        value: { status: 200, headers: { authorization: '[redacted]' }, token: '[redacted]' },
        redacted: true,
      },
      error: null,
    });
    expect(body.steps[1]?.output).toMatchObject({
      kind: 'omitted',
      reason: 'too_large',
      type: 'object',
    });
    expect(body.steps[2]?.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: getFailedRunFallbackMessage('internal'),
      retryable: null,
    });
  });
});
