/**
 * Every Action Center question can be dismissed, and a question whose work
 * has ended is marked stale.
 *
 * The case is a scheduled Helmsman conversation of a desk the operator
 * stopped. It is paused on an ask whose schema is a required enum of the
 * agent's three choices, about a run that has since been cancelled. Before,
 * its card offered only submit and reassign, so the one way out was to pick
 * a choice and resume an agent he had retired.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PayloadStore } from '@aflow/payload-store';
import { isDeclinedResumePayload, type TenantId } from '@aflow/schemas';

const mockWithTenantSchema = vi.fn();

vi.mock('@aflow/database', () => ({
  createTenantContext: (tenantId: string) => ({ tenantId }),
  withTenantSchema: (...args: unknown[]) => mockWithTenantSchema(...args),
  sessions: {
    sessionId: 'sessionId',
    spaceId: 'spaceId',
    status: 'status',
    currentStepExecutionId: 'currentStepExecutionId',
    requestedInputRef: 'requestedInputRef',
    pauseReason: 'pauseReason',
    startedAt: 'startedAt',
    hotStateSnapshot: 'hotStateSnapshot',
  },
}));

vi.mock('drizzle-orm', () => ({
  and: (...args: unknown[]) => args,
  eq: (...args: unknown[]) => args,
  isNotNull: (...args: unknown[]) => args,
  desc: (col: unknown) => col,
}));

import { createPausedStepSource, type PausedStepSourceDeps } from '../sources/pausedStepSource.js';
import { staleReason, type PausedQuestion } from '../sources/pausedQuestionStanding.js';
import { assertResolutionAllowed, projectActionCenterItem } from '../authz.js';
import type { ActionCenterContext } from '../types.js';

const TENANT = '00000000-0000-4000-8000-000000000001' as unknown as TenantId;
const SPACE = '5923f154-0000-4000-8000-000000000002';
const STEP_EXEC = '1dcb524c-41b1-4afc-aa7b-31690c82629c';
const CONVERSATION = '8392db8e-0000-4000-8000-000000000001';
const OPERATOR = 'b0000000-0000-4000-8000-000000000002';

const CHOICES = ['rerun', 'rerun_smaller', 'skip'];

/** The ask as the user executor stored it: a required enum, three choices. */
const ASK_REQUEST = {
  kind: 'input',
  prompt: 'Run 4f1c was cancelled. Shall I rerun it, rerun it smaller, or skip today?',
  inputSchema: { type: 'string', enum: CHOICES },
  uiHints: { mode: 'choices' },
  requestedAt: '2026-12-08T09:00:00.000Z',
};

function inlineRef(payload: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(payload)).toString('base64')}`;
}

function makeDeps(
  overrides: Partial<PausedStepSourceDeps> = {},
): PausedStepSourceDeps & { resumeSession: ReturnType<typeof vi.fn> } {
  const rows = [
    {
      sessionId: CONVERSATION,
      spaceId: SPACE,
      status: 'PAUSED',
      currentStepExecutionId: STEP_EXEC,
      requestedInputRef: inlineRef(ASK_REQUEST),
      pauseReason: 'input_required',
      startedAt: new Date('2026-12-08T08:59:00.000Z'),
      hotStateSnapshot: { runHotState: { trigger: 'schedule' } },
    },
  ];
  mockWithTenantSchema.mockImplementation(async (_db, _ctx, cb: (tx: unknown) => unknown) => {
    const builder = {
      select: () => builder,
      from: () => builder,
      where: () => builder,
      orderBy: () => builder,
      limit: () => Promise.resolve(rows),
    };
    return cb(builder);
  });
  const payloadStore: Pick<PayloadStore, 'retrieve'> = {
    retrieve: async (ref) => {
      const raw = (ref as string).slice('inline:'.length);
      return JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as never;
    },
  };
  const resumeSession = vi.fn(() => Promise.resolve({ status: 'RUNNING', traceId: 't' }));
  return {
    db: {} as never,
    redis: null as never,
    payloadStore: payloadStore as PayloadStore,
    sessionService: { resumeSession } as never,
    resumeSession,
    ...overrides,
  };
}

function ctx(): ActionCenterContext {
  return {
    tenantId: TENANT,
    spaceId: SPACE,
    actorUserId: OPERATOR,
    actorSpaceRole: 'admin',
    actorIsTenantAdmin: true,
  };
}

beforeEach(() => {
  mockWithTenantSchema.mockReset();
});

describe('a question whose schema is a required enum', () => {
  it('can be dismissed, besides being answered or routed', async () => {
    const [item] = await createPausedStepSource(makeDeps()).listOpen(ctx());
    expect(item?.resolutionSchema).toEqual({ type: 'string', enum: CHOICES });
    expect(projectActionCenterItem(ctx(), item!).allowedActions).toEqual([
      'submit',
      'dismiss',
      'reassign',
    ]);
    expect(() => assertResolutionAllowed(item!, 'dismiss', ctx())).not.toThrow();
  });

  it('is dismissed outside the schema: the resume declines and carries none of the choices', async () => {
    const deps = makeDeps();
    const source = createPausedStepSource(deps);
    const [item] = await source.listOpen(ctx());

    const outcome = await source.resolve(ctx(), item!, {
      kind: 'dismiss',
      reason: 'The desk is stopped.',
    });

    expect(outcome.dispatchedOperationId).toBe('workflow.run.resume');
    expect(deps.resumeSession).toHaveBeenCalledOnce();
    const request = deps.resumeSession.mock.calls[0]?.[0] as unknown as {
      sessionId: string;
      stepExecutionId: string;
      input: Record<string, unknown>;
    };
    expect(request).toMatchObject({ sessionId: CONVERSATION, stepExecutionId: STEP_EXEC });
    expect(isDeclinedResumePayload(request.input)).toBe(true);
    expect(request.input).toMatchObject({
      declined: true,
      reason: 'The desk is stopped.',
      declinedBy: OPERATOR,
    });
    expect(request.input).not.toHaveProperty('input');
  });
});

describe('the trapped scheduled ask whose run was cancelled', () => {
  it('is marked stale on the list, and still dismissable', async () => {
    const readStanding = vi.fn((_scope: unknown, questions: readonly PausedQuestion[]) =>
      Promise.resolve(
        new Map(
          questions.map((q) => [
            q.sessionId,
            staleReason(q, {
              run: {
                runId: '4f1c',
                status: 'cancelled',
                completedAt: new Date('2026-12-08T10:00:00.000Z'),
              },
              schedules: [{ id: 'desk-schedule', status: 'paused' }],
            }) ?? '',
          ]),
        ),
      ),
    );
    const [item] = await createPausedStepSource(makeDeps({ readStanding })).listOpen(ctx());

    expect(readStanding).toHaveBeenCalledWith(expect.anything(), [
      { sessionId: CONVERSATION, requestedAt: ASK_REQUEST.requestedAt },
    ]);
    expect(item?.status).toBe('open');
    expect(item?.stale?.reason).toContain('was cancelled after it was asked');
    expect(projectActionCenterItem(ctx(), item!).allowedActions).toContain('dismiss');
  });

  it('is not marked where the standing read finds nothing ended', async () => {
    const readStanding = vi.fn(() => Promise.resolve(new Map<string, string>()));
    const [item] = await createPausedStepSource(makeDeps({ readStanding })).listOpen(ctx());
    expect(item?.stale).toBeUndefined();
  });

  it('keeps the list, unmarked, when the standing read fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const readStanding = vi.fn(() =>
      Promise.reject(new Error('relation "agent_schedules" does not exist')),
    );
    const items = await createPausedStepSource(makeDeps({ readStanding })).listOpen(ctx());

    expect(readStanding).toHaveBeenCalledTimes(1);
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe('open');
    expect(items[0]?.stale).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('staleReason', () => {
  const question: PausedQuestion = {
    sessionId: CONVERSATION,
    requestedAt: '2026-12-08T09:00:00.000Z',
  };

  it('marks a question whose run was cancelled after it was asked', () => {
    expect(
      staleReason(question, {
        run: { runId: 'r', status: 'cancelled', completedAt: new Date('2026-12-08T10:00:00Z') },
        schedules: [],
      }),
    ).toContain('cancelled');
  });

  it('keeps a question asked after its run was cancelled, which may be about that cancellation', () => {
    expect(
      staleReason(question, {
        run: { runId: 'r', status: 'cancelled', completedAt: new Date('2026-12-08T08:00:00Z') },
        schedules: [],
      }),
    ).toBeNull();
  });

  it('keeps a question whose run is still going', () => {
    expect(
      staleReason(question, {
        run: { runId: 'r', status: 'paused', completedAt: null },
        schedules: [],
      }),
    ).toBeNull();
  });

  it('marks a question whose schedules are all paused', () => {
    expect(
      staleReason(question, {
        schedules: [
          { id: 'a', status: 'paused' },
          { id: 'b', status: 'paused' },
          { id: 'c', status: 'deleted' },
        ],
      }),
    ).toBe('Every schedule that runs this conversation is paused.');
  });

  it('keeps a question while one of its schedules is active, or where none runs it', () => {
    expect(
      staleReason(question, {
        schedules: [
          { id: 'a', status: 'paused' },
          { id: 'b', status: 'active' },
        ],
      }),
    ).toBeNull();
    expect(staleReason(question, { schedules: [] })).toBeNull();
  });
});
