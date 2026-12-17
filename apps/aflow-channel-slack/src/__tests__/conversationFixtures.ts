/**
 * A fake Aflow for the conversation tests, served as `fetch` under the app's
 * real API client. It keeps the session routes' rules the app must meet: a
 * key may not start mode `chat`, and a resume must name the step the session
 * is paused on. The Helmsman answers each message at once, unless held.
 */
import { randomUUID } from 'node:crypto';

import { SPACE, SPACE_NAME } from './cardFixtures.js';

export const HELMSMAN = 'cybernetic-helmsman';

/** A second space the operator belongs to. */
export const NIGHT_DESK = '3d9e2f41-6c5b-4a7e-8f10-2b4c6d8e0a12';
export const NIGHT_DESK_NAME = 'Night Desk';
export const NIGHT_DESK_SLUG = 'night-desk';
export const SPACE_SLUG = 'trading-joe';

/** A space the tenant's list shows an admin, which the operator is no member of. */
export const BACK_OFFICE = '00000000-0000-4000-8000-000000000000';
export const BACK_OFFICE_NAME = 'Back Office';

const SPACE_NAMES: ReadonlyMap<string, string> = new Map([
  [SPACE, SPACE_NAME],
  [NIGHT_DESK, NIGHT_DESK_NAME],
]);

export interface Start {
  spaceId: string | null;
  body: Record<string, unknown>;
  idempotencyKey: string | null;
}

export interface Resume {
  sessionId: string;
  body: Record<string, unknown>;
}

interface FakeSession {
  id: string;
  pausedStep: string | null;
  events: Array<Record<string, unknown>>;
  target: { kind: string; systemRole?: string; agentId?: string };
  parentSessionId?: string;
}

/** A run of the decision step, as the `mcp-runner` role took it. */
export interface Decision {
  spaceId: string | null;
  operationId: unknown;
  inputs: Record<string, unknown>;
  idempotencyKey: string | null;
}

/**
 * How the decision step answers: a space and a confidence, a refusal, or a
 * run that fails, as one in a space with no decision model does.
 */
export type DecisionAnswer = { spaceId: string; confidence: number } | 'refusal' | 'fail';

export interface OpenedSession {
  /** Who the session talks to. The Helmsman unless said otherwise. */
  target?: FakeSession['target'];
  /** The session that delegated this one. */
  parentSessionId?: string;
  /** True when the session is paused on the operator's next message. */
  pausedOnInput?: boolean;
}

export interface FakeAflow {
  fetch: typeof fetch;
  starts: Start[];
  resumes: Resume[];
  /** Every request refused, with the route's reason. */
  refusals: string[];
  sessions: Map<string, FakeSession>;
  /** Each space's description, as Space Settings saved it. A space not here has none. */
  descriptions: Map<string, string>;
  /** Spaces the operator has left, which the list shows with no role. */
  notMember: Set<string>;
  /** Each run of the decision step. */
  decisions: Decision[];
  /** How the decision step answers. Unset, it fails, as with no decision model. */
  decide?: (inputs: Record<string, unknown>) => DecisionAnswer;
  /** Each session cancelled. */
  cancels: string[];
  /** While true, the Helmsman takes the message and has not answered yet. */
  holdAnswers: boolean;
  /** Answers every message held so far. */
  answerHeld(): void;
  /** Moves the session's pause on, as a reply from the web app would. */
  movePause(sessionId: string): void;
  /** Pauses the session on something only Aflow can answer, such as an approval. */
  pauseAtAflow(sessionId: string): void;
  /**
   * Pauses the session on a child run, as `StepService.waitForInput` writes the
   * pause: a workflow run the Helmsman started, or a delegated session.
   */
  pauseOnChildRun(sessionId: string, kind?: 'workflow_run' | 'delegation'): void;
  /** Records a note the Helmsman wrote beside a tool call, as `applyAgentDecision` does. */
  writeNote(sessionId: string, text: string): void;
  /** Records `count` tool steps the Helmsman ran, each one event with no note. */
  runSteps(sessionId: string, count: number): void;
  /** Resumes the session's pause from the web app, as the operator would at Aflow. */
  resumeAtAflow(sessionId: string): void;
  /** Ends the session at Aflow with this event. */
  endSession(sessionId: string, eventType: string): void;
  /** A session the operator opened at Aflow, which then runs a send of its own. */
  openSession(options?: OpenedSession): string;
}

const MESSAGE_KEY = 'ai.agent.chatInput.helmsman';

export function fakeAflow(): FakeAflow {
  let clock = Date.parse('2026-11-01T09:00:00.000Z');
  const tick = () => new Date((clock += 1000)).toISOString();
  const byKey = new Map<string, string>();
  const held: Array<{ session: FakeSession; text: string }> = [];
  /** Each decision run's session as the session read returns it. */
  const operations = new Map<string, Record<string, unknown>>();

  const pause = (session: FakeSession, text: string): void => {
    const step = randomUUID();
    session.pausedStep = step;
    session.events.push({
      eventId: randomUUID(),
      eventType: 'SessionPaused',
      sessionId: session.id,
      stepExecutionId: step,
      timestamp: tick(),
      metadata: {
        agentResponse: `The Helmsman answers: ${text}`,
        missingVariables: [{ variableId: MESSAGE_KEY }],
      },
    });
  };
  const take = (session: FakeSession, text: string): void => {
    if (session.pausedStep !== null) {
      session.events.push({
        eventId: randomUUID(),
        eventType: 'SessionResumed',
        sessionId: session.id,
        stepExecutionId: session.pausedStep,
        timestamp: tick(),
      });
    }
    session.pausedStep = null;
    session.events.push({
      eventId: randomUUID(),
      eventType: 'StepStarted',
      sessionId: session.id,
      timestamp: tick(),
    });
    if (aflow.holdAnswers) held.push({ session, text });
    else pause(session, text);
  };

  const json = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const refuse = (status: number, message: string) => {
    aflow.refusals.push(message);
    return json(status, { error: 'BadRequest', message });
  };

  const aflow: FakeAflow = {
    starts: [],
    resumes: [],
    refusals: [],
    sessions: new Map(),
    descriptions: new Map(),
    notMember: new Set(),
    decisions: [],
    cancels: [],
    holdAnswers: false,
    answerHeld() {
      for (const { session, text } of held.splice(0)) pause(session, text);
    },
    movePause(sessionId) {
      const session = aflow.sessions.get(sessionId);
      if (session !== undefined) pause(session, 'a message sent at Aflow');
    },
    pauseAtAflow(sessionId) {
      const session = aflow.sessions.get(sessionId);
      if (session === undefined) return;
      const step = randomUUID();
      session.pausedStep = step;
      session.events.push({
        eventId: randomUUID(),
        eventType: 'SessionPaused',
        sessionId: session.id,
        stepExecutionId: step,
        timestamp: tick(),
        metadata: { missingVariables: [{ variableId: 'approval' }] },
      });
    },
    pauseOnChildRun(sessionId, kind = 'workflow_run') {
      const session = aflow.sessions.get(sessionId);
      if (session === undefined) return;
      const runId = randomUUID();
      session.events.push({
        eventId: randomUUID(),
        eventType: 'SessionPaused',
        sessionId: session.id,
        stepExecutionId: randomUUID(),
        timestamp: tick(),
        metadata:
          kind === 'workflow_run'
            ? {
                operationId: 'workflow.run.start',
                pauseReason: 'input_required',
                pauseType: 'external_dependency',
                blockedOn: { kind: 'workflow_run', runId },
              }
            : {
                operationId: 'agent.control.delegate',
                pauseType: 'subflow_waiting',
                subflowWaiting: true,
              },
      });
    },
    writeNote(sessionId, text) {
      const session = aflow.sessions.get(sessionId);
      if (session === undefined) return;
      session.events.push({
        eventId: randomUUID(),
        eventType: 'StepSucceeded',
        sessionId: session.id,
        stepExecutionId: randomUUID(),
        timestamp: tick(),
        metadata: { agentAction: 'invoke_step', agentMessage: text },
      });
    },
    runSteps(sessionId, count) {
      const session = aflow.sessions.get(sessionId);
      if (session === undefined) return;
      for (let steps = 0; steps < count; steps += 1) {
        session.events.push({
          eventId: randomUUID(),
          eventType: 'StepStarted',
          sessionId: session.id,
          stepExecutionId: randomUUID(),
          timestamp: tick(),
        });
      }
    },
    resumeAtAflow(sessionId) {
      const session = aflow.sessions.get(sessionId);
      if (session !== undefined) take(session, 'a reply sent at Aflow');
    },
    endSession(sessionId, eventType) {
      const session = aflow.sessions.get(sessionId);
      if (session === undefined) return;
      session.pausedStep = null;
      session.events.push({
        eventId: randomUUID(),
        eventType,
        sessionId: session.id,
        timestamp: tick(),
      });
    },
    openSession(options = {}) {
      const session: FakeSession = {
        id: randomUUID(),
        pausedStep: null,
        events: [],
        target: options.target ?? { kind: 'platform-role', systemRole: HELMSMAN },
        ...(options.parentSessionId === undefined
          ? {}
          : { parentSessionId: options.parentSessionId }),
      };
      aflow.sessions.set(session.id, session);
      session.events.push({
        eventId: randomUUID(),
        eventType: 'SessionStarted',
        sessionId: session.id,
        timestamp: tick(),
      });
      if (options.pausedOnInput === true) pause(session, 'a message sent at Aflow');
      return session.id;
    },
    fetch: (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      if (headers.get('authorization') !== 'Bearer phx_owner') return refuse(401, 'no key');
      const body = (init?.body === undefined ? {} : JSON.parse(String(init.body))) as Record<
        string,
        unknown
      >;
      const path = url.pathname;

      if (method === 'GET' && path === '/v1/spaces') {
        return json(200, {
          spaces: [
            { id: BACK_OFFICE, name: BACK_OFFICE_NAME, slug: 'back-office', myRole: null },
            { id: SPACE, name: SPACE_NAME, slug: SPACE_SLUG, myRole: 'admin' },
            { id: NIGHT_DESK, name: NIGHT_DESK_NAME, slug: NIGHT_DESK_SLUG, myRole: 'admin' },
          ].map((listed) => ({
            ...listed,
            ...(aflow.notMember.has(listed.id) ? { myRole: null } : {}),
            description: aflow.descriptions.get(listed.id) ?? null,
          })),
        });
      }
      if (method === 'GET' && path === '/v1/tenant') {
        return json(200, { tenantId: 'tenant-1', defaultSpaceId: SPACE });
      }
      const ran = /^\/v1\/sessions\/([^/]+)$/.exec(path);
      const operation = ran?.[1] === undefined ? undefined : operations.get(ran[1]);
      if (method === 'GET' && operation !== undefined) return json(200, operation);
      const cancel = /^\/v1\/sessions\/([^/]+)\/cancel$/.exec(path);
      if (method === 'POST' && cancel?.[1] !== undefined) {
        const session = aflow.sessions.get(cancel[1]);
        if (session === undefined) return refuse(404, 'no session');
        aflow.cancels.push(session.id);
        aflow.endSession(session.id, 'SessionCancelled');
        return json(200, { sessionId: session.id, status: 'CANCELLED' });
      }
      const runner = body['target'] as { systemRole?: string } | undefined;
      if (method === 'POST' && path === '/v1/sessions' && runner?.systemRole === 'mcp-runner') {
        const config = (body['input'] as { config?: Record<string, unknown> } | undefined)?.config;
        const inputs = (config?.['inputs'] ?? {}) as Record<string, unknown>;
        aflow.decisions.push({
          spaceId: url.searchParams.get('spaceId'),
          operationId: config?.['operationId'],
          inputs,
          idempotencyKey: headers.get('idempotency-key'),
        });
        const id = randomUUID();
        operations.set(id, decisionRun(id, aflow.decide?.(inputs) ?? 'fail'));
        return json(201, { sessionId: id, status: 'RUNNING' });
      }
      const space = /^\/v1\/spaces\/([^/]+)$/.exec(path);
      if (method === 'GET' && space?.[1] !== undefined) {
        const name = SPACE_NAMES.get(space[1]);
        return name === undefined
          ? refuse(404, 'no space')
          : json(200, { id: space[1], name, status: 'active' });
      }
      const read = /^\/v1\/sessions\/([^/]+)$/.exec(path);
      if (method === 'GET' && read?.[1] !== undefined) {
        const session = aflow.sessions.get(read[1]);
        if (session === undefined) return refuse(404, 'no session');
        return json(200, {
          sessionId: session.id,
          target: session.target,
          status: session.pausedStep === null ? 'RUNNING' : 'PAUSED',
          ...(session.parentSessionId === undefined
            ? {}
            : { parentSessionId: session.parentSessionId }),
        });
      }

      if (method === 'POST' && path === '/v1/sessions') {
        aflow.starts.push({
          spaceId: url.searchParams.get('spaceId'),
          body,
          idempotencyKey: headers.get('idempotency-key'),
        });
        // `refusedStartMode`: a key is never an interactive sign-in.
        if (body['mode'] === 'chat' || body['mode'] === 'voice') {
          return refuse(400, `mode '${String(body['mode'])}' needs an interactive sign-in`);
        }
        const target = body['target'] as { kind?: string; systemRole?: string } | undefined;
        if (target?.kind !== 'platform-role' || target.systemRole !== HELMSMAN) {
          return refuse(400, 'not the Helmsman');
        }
        const key = headers.get('idempotency-key');
        const existing = key === null ? undefined : byKey.get(key);
        if (existing !== undefined) return json(201, { sessionId: existing, status: 'PAUSED' });
        const session: FakeSession = {
          id: randomUUID(),
          pausedStep: null,
          events: [],
          target: { kind: 'platform-role', systemRole: HELMSMAN },
        };
        aflow.sessions.set(session.id, session);
        if (key !== null) byKey.set(key, session.id);
        session.events.push({
          eventId: randomUUID(),
          eventType: 'SessionStarted',
          sessionId: session.id,
          timestamp: tick(),
        });
        take(session, String((body['input'] as { input?: unknown } | undefined)?.input));
        return json(201, { sessionId: session.id, status: 'RUNNING' });
      }

      const resume = /^\/v1\/sessions\/([^/]+)\/resume$/.exec(path);
      if (method === 'POST' && resume?.[1] !== undefined) {
        const session = aflow.sessions.get(resume[1]);
        aflow.resumes.push({ sessionId: resume[1], body });
        if (session === undefined) return refuse(404, 'no session');
        // `ResumeSessionRequestSchema`: the paused step is the resume's guard.
        if (typeof body['stepExecutionId'] !== 'string') {
          return refuse(400, 'stepExecutionId is required');
        }
        if (body['stepExecutionId'] !== session.pausedStep) {
          aflow.refusals.push('not paused at that step');
          return json(409, { error: 'Conflict', message: 'The session is not paused there.' });
        }
        take(session, String((body['input'] as { input?: unknown } | undefined)?.input));
        return json(200, { status: 'RUNNING', traceId: 't' });
      }

      const events = /^\/v1\/sessions\/([^/]+)\/events$/.exec(path);
      if (method === 'GET' && events?.[1] !== undefined) {
        const session = aflow.sessions.get(events[1]);
        if (session === undefined) return refuse(404, 'no session');
        // The route's backward page: the newest page, or the page before `before`.
        const limit = Number(url.searchParams.get('limit'));
        const before = url.searchParams.get('before');
        const end = before === null ? session.events.length : Number(before);
        const start = Math.max(0, end - limit);
        return json(200, {
          events: session.events.slice(start, end),
          hasMore: false,
          hasOlder: start > 0,
          ...(start > 0 ? { olderCursor: String(start) } : {}),
        });
      }
      return refuse(404, `${method} ${path}`);
    },
  };
  return aflow;
}

/**
 * A finished decision run as `GET /v1/sessions/:id` returns it. Its output is
 * inline, under `result` as the runner's flow maps it, and then under a step
 * envelope's `result`.
 */
function decisionRun(sessionId: string, answer: DecisionAnswer): Record<string, unknown> {
  if (answer === 'fail') {
    return {
      sessionId,
      status: 'FAILED',
      error: { code: 'NO_DECISION_MODEL', message: 'The space holds no key for a decision model.' },
    };
  }
  const space =
    answer === 'refusal'
      ? { type: 'refusal', decidedValue: null, decided: false }
      : {
          type: 'choice',
          value: answer.spaceId,
          decidedValue: answer.confidence >= 0.7 ? answer.spaceId : null,
          confidence: answer.confidence,
          probabilities: { [answer.spaceId]: answer.confidence },
          decided: answer.confidence >= 0.7,
        };
  const output = {
    result: {
      stepExecutionId: randomUUID(),
      result: {
        answers: { space },
        model: 'gpt-6-luna',
        calibration: 'self_reported',
        usage: { inputTokens: 120, outputTokens: 0, totalTokens: 120 },
        latencyMs: 40,
      },
    },
  };
  const ref = `inline:${Buffer.from(JSON.stringify(output)).toString('base64')}`;
  return { sessionId, status: 'SUCCEEDED', outputRef: ref };
}

let messages = 0;

/** A direct message from `user`, sent `ageMs` before `now`, with a timestamp of its own. */
export function directMessage(
  user: string,
  text: string,
  now: Date,
  options: { eventId?: string; ageMs?: number; threadTs?: string; ts?: string } = {},
) {
  messages += 1;
  const sent = ((now.getTime() - (options.ageMs ?? 2_000)) / 1000).toFixed(3);
  const ts = options.ts ?? `${sent}${String(messages % 1000).padStart(3, '0')}`;
  return {
    eventId: options.eventId ?? `Ev-${ts}`,
    slackUserId: user,
    slackTeamId: 'T1',
    channel: `D-${user}`,
    ts,
    text,
    ...(options.threadTs === undefined ? {} : { threadTs: options.threadTs }),
  };
}
