import {
  initialRunViewState,
  runViewReducer,
  type RunViewState,
  type SessionEvent,
} from '@aflow/run-view';
import type {
  ClientRealtimeMessage,
  HostContext,
  LiveDeltaChannel,
  RealtimeTopicSubscribe,
  SnapshotStep,
  SnapshotStepStatus,
} from '@aflow/schemas';
import {
  CHAT_MISMATCH_CODE,
  ChatIdSchema,
  HostContextSchema,
  appendHostContextMessage,
  chatMismatch,
  hostContextAfterResume,
} from '@aflow/schemas/agent-client';

import type { WebSocketConstructor } from '../sidecar/realtimeClient.js';
import { sidecarTransport, type SidecarTransportOptions } from '../sidecar/sidecarTransport.js';
import type { AgentTransport } from '../transport.js';

/**
 * The prompts the scripted agent answers. The conformance suite sends them, so
 * a sidecar under test runs an agent scripted to the same contract: a prompt
 * holding a marker runs its script, and any other text is echoed back.
 */
export const CONFORMANCE_PROMPTS = {
  reply: 'Say hello.',
  tool: 'Search for the weather. [tool]',
  approval: 'Delete the draft. [approval]',
  slow: 'Write a long essay. [slow]',
} as const;

/** The reply the scripted agent streams for `text`. */
export function scriptedReply(text: string): string {
  return `You said: ${text}`;
}

export const SCRIPTED_TOOL_OPERATION = 'search.web.search';
export const SCRIPTED_APPROVAL_OPERATION = 'user.interaction.approval';

/** The system prompt every scripted agent turn starts from. */
export const SCRIPTED_SYSTEM_PROMPT = 'You are the scripted conformance agent.';

/** One message of the context a model received for one agent turn. */
export interface TurnContextMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
}

/** What the model received for one agent turn, in order. */
export interface TurnContext {
  messages: readonly TurnContextMessage[];
}

interface StoredEvent {
  event: SessionEvent;
  cursor: string;
}

interface Subscriber {
  socket: ScriptedSocket;
  subscriptionId: string;
  topicKey: string;
  /** The step channels this subscriber has had a frame of. */
  framesSeen: Set<string>;
}

interface ScriptedSession {
  id: string;
  status: 'RUNNING' | 'PAUSED' | 'CANCELLED';
  /** The step a resume must name, while the session is paused. */
  pausedStepExecutionId: string | null;
  /** Set while the paused step is an approval rather than a wait for the next message. */
  pendingApproval: { stepExecutionId: string; text: string } | null;
  events: StoredEvent[];
  subscribers: Set<Subscriber>;
  /** Resolves a slow turn when the session is interrupted or cancelled. */
  wakeSlowTurn: (() => void) | null;
  /** An interrupt that arrived before the slow turn began to wait for one. */
  interruptRequested: boolean;
  /** Each step channel's output so far, keyed `stepExecutionId:channel`. */
  partials: Map<string, string>;
  /** The message that started the reply cycle in progress. */
  cycleText: string;
  /** The host context of the reply cycle in progress, as the engine holds it. */
  hostContext: HostContext | undefined;
  /** What the model received, one entry per agent turn. */
  turnContexts: TurnContext[];
  /** The host's chat the session belongs to, from its start. */
  chatId: string | undefined;
}

interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

const BASE_TIME_MS = Date.UTC(2026, 0, 1);

function encodeInline(value: unknown): string {
  return `inline:${btoa(JSON.stringify(value))}`;
}

function decodeInline(ref: string): unknown {
  if (!ref.startsWith('inline:')) return undefined;
  return JSON.parse(atob(ref.slice('inline:'.length))) as unknown;
}

/**
 * The steps the server's snapshot lists for these events. The script fails no
 * step, and each output it writes is a small inline object with no sensitive
 * key, so each output is shown as its value with nothing redacted.
 */
function snapshotSteps(events: readonly StoredEvent[]): SnapshotStep[] {
  const steps = new Map<string, SnapshotStep>();
  for (const { event } of events) {
    const status: SnapshotStepStatus | undefined =
      event.eventType === 'StepScheduled'
        ? 'scheduled'
        : event.eventType === 'StepSucceeded'
          ? 'succeeded'
          : undefined;
    const stepExecutionId = event.stepExecutionId;
    if (status === undefined || stepExecutionId === undefined) continue;
    const prior = steps.get(stepExecutionId);
    const metadata = event.metadata;
    const operationId = metadata?.['operationId'];
    const stepName = metadata?.['stepName'];
    const payloadRef = event.data.payloadRef;
    steps.set(stepExecutionId, {
      stepExecutionId,
      stepId: null,
      stepName: typeof stepName === 'string' ? stepName : (prior?.stepName ?? null),
      stepType: null,
      operationId: typeof operationId === 'string' ? operationId : (prior?.operationId ?? null),
      attempt: null,
      status,
      firstSeenAt: prior?.firstSeenAt ?? event.timestamp,
      lastSeenAt: event.timestamp,
      output:
        status === 'succeeded' && payloadRef !== undefined
          ? {
              kind: 'value',
              value: decodeInline(payloadRef),
              bytes: atob(payloadRef.slice('inline:'.length)).length,
              redacted: false,
            }
          : null,
      error: null,
    });
  }
  return [...steps.values()];
}

function chunks(text: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += 4) parts.push(text.slice(i, i + 4));
  return parts;
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * An Aflow API server in the test's own process: the session routes, the
 * snapshot, payloads, the realtime token and the realtime socket, driven by a
 * scripted agent. Its snapshot folds with the reducer the server folds with,
 * and its socket speaks the gateway's protocol, cursors included.
 */
export class ScriptedSidecar {
  readonly baseUrl = 'http://sidecar.test';
  readonly realtimeUrl = 'ws://sidecar.test/v1/realtime';
  readonly tenantId = '00000000-0000-4000-8000-000000000001';
  readonly spaceId = '00000000-0000-4000-8000-000000000002';
  readonly agentId = '00000000-0000-4000-8000-000000000003';
  readonly requests: RecordedRequest[] = [];
  readonly sockets = new Set<ScriptedSocket>();

  private readonly sessions = new Map<string, ScriptedSession>();
  private readonly tokens = new Set<string>();
  private sequence = 0;
  private subscriptionSequence = 0;

  readonly fetch: typeof fetch = (input, init) =>
    this.handle(input instanceof Request ? input.url : String(input), init);

  readonly WebSocket: WebSocketConstructor;

  constructor() {
    this.WebSocket = socketConstructorFor(this);
  }

  /** A sidecar transport wired to this sidecar. */
  transport(overrides: Partial<SidecarTransportOptions> = {}): AgentTransport {
    return sidecarTransport({
      baseUrl: this.baseUrl,
      spaceId: this.spaceId,
      tenantId: this.tenantId,
      credential: () => 'scripted-api-key',
      fetch: this.fetch,
      webSocket: this.WebSocket,
      ...overrides,
    });
  }

  /** Every durable event of a session, in stream order, with the cursor after each. */
  eventsOf(sessionId: string): readonly StoredEvent[] {
    return this.sessions.get(sessionId)?.events ?? [];
  }

  /** The session as the server folds it: every durable event, no live frame. */
  foldOf(sessionId: string): RunViewState {
    return this.eventsOf(sessionId).reduce(
      (state, { event }) => runViewReducer(state, { type: 'SSE_EVENT', event }),
      initialRunViewState,
    );
  }

  /**
   * What the model received for each agent turn of a session. The host
   * context is placed by the engine's own `appendHostContextMessage`.
   */
  turnContextsOf(sessionId: string): readonly TurnContext[] {
    return [...(this.sessions.get(sessionId)?.turnContexts ?? [])];
  }

  /** Close every socket, as a network drop does. The clients reconnect from their cursors. */
  dropConnections(): void {
    for (const socket of [...this.sockets]) socket.close();
  }

  // ---------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------

  private async handle(url: string, init: RequestInit | undefined): Promise<Response> {
    await tick();
    const method = (init?.method ?? 'GET').toUpperCase();
    const parsed = new URL(url);
    const path = parsed.pathname;
    const body: unknown =
      typeof init?.body === 'string' && init.body.length > 0 ? JSON.parse(init.body) : undefined;
    this.requests.push({ method, path: `${path}${parsed.search}`, body });

    const headers = new Headers(init?.headers);
    if (headers.get('Authorization') !== 'Bearer scripted-api-key') {
      return json(401, { error: 'Unauthorized', message: 'No credential.' });
    }
    if (headers.get('X-Space-ID') !== this.spaceId) {
      return json(400, { error: 'BadRequest', message: 'No space named.' });
    }

    if (method === 'POST' && path === '/v1/realtime/token') {
      const token = `token-${String(this.tokens.size + 1)}`;
      this.tokens.add(token);
      return json(200, {
        token,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        realtimeUrl: this.realtimeUrl,
      });
    }
    if (method === 'POST' && path === '/v1/sessions') return this.startSession(body);
    if (method === 'GET' && path === '/v1/payloads') {
      const ref = parsed.searchParams.get('ref') ?? '';
      const value = decodeInline(ref);
      return value === undefined
        ? json(404, { error: 'NotFound', message: `No payload ${ref}.` })
        : json(200, value);
    }

    const match = /^\/v1\/sessions\/([^/]+)\/(resume|interrupt|cancel|snapshot)$/.exec(path);
    const session = match?.[1] === undefined ? undefined : this.sessions.get(match[1]);
    if (!match || !session) {
      return json(404, { error: 'NotFound', message: `No route or session for ${path}.` });
    }
    const action = match[2];
    if (action === 'resume') return this.resumeSession(session, body);
    if (action === 'interrupt') return this.interruptSession(session);
    if (action === 'cancel') return this.cancelSession(session);
    return this.snapshot(session);
  }

  private startSession(body: unknown): Response {
    const request = body as {
      target?: { agentId?: string };
      input?: { input?: unknown };
      clientMessageId?: string;
      chatId?: unknown;
    };
    if (request.target?.agentId !== this.agentId) {
      return json(404, { error: 'NotFound', message: 'No such agent.' });
    }
    const chat = request.chatId === undefined ? undefined : ChatIdSchema.safeParse(request.chatId);
    if (chat && !chat.success) {
      return json(400, { error: 'BadRequest', message: chat.error.message });
    }
    const session: ScriptedSession = {
      id: crypto.randomUUID(),
      status: 'RUNNING',
      pausedStepExecutionId: null,
      pendingApproval: null,
      events: [],
      subscribers: new Set(),
      wakeSlowTurn: null,
      interruptRequested: false,
      partials: new Map(),
      cycleText: '',
      hostContext: undefined,
      turnContexts: [],
      chatId: chat?.data,
    };
    this.sessions.set(session.id, session);
    const text = typeof request.input?.input === 'string' ? request.input.input : undefined;
    session.cycleText = text ?? '';
    this.emit(session, 'SessionStarted', {
      metadata: {
        ...(text === undefined ? {} : { userMessage: text }),
        ...(request.clientMessageId ? { clientMessageId: request.clientMessageId } : {}),
      },
    });
    void this.runTurn(session, text ?? '');
    return json(201, {
      sessionId: session.id,
      status: 'RUNNING',
      eventsUrl: `${this.baseUrl}/v1/sessions/${session.id}/events`,
      traceId: 'trace',
    });
  }

  private resumeSession(session: ScriptedSession, body: unknown): Response {
    const request = body as {
      stepExecutionId?: string;
      input?: unknown;
      hostContext?: unknown;
      chatId?: string;
      clientMessageId?: string;
    };
    // The session service's own rule, checked before the pause as it is there.
    // The route hands it null for a message that names no chat.
    const mismatch = chatMismatch(session.chatId, request.chatId ?? null);
    if (mismatch !== null) return json(409, { error: CHAT_MISMATCH_CODE, message: mismatch });
    if (session.status !== 'PAUSED' || request.stepExecutionId !== session.pausedStepExecutionId) {
      return json(409, {
        error: 'Conflict',
        message: `Session is ${session.status} and not paused on ${String(request.stepExecutionId)}.`,
      });
    }
    let hostContext: HostContext | undefined;
    if (request.hostContext !== undefined) {
      const parsed = HostContextSchema.safeParse(request.hostContext);
      if (!parsed.success) {
        return json(400, { error: 'BadRequest', message: parsed.error.message });
      }
      hostContext = parsed.data;
    }
    session.status = 'RUNNING';
    session.pausedStepExecutionId = null;
    const approval = session.pendingApproval;
    session.pendingApproval = null;

    // The engine's own rule, `hostContextAfterResume`: an answered approval
    // continues the cycle, and a message starts one.
    session.hostContext = hostContextAfterResume({
      startsReplyCycle: approval === null,
      current: session.hostContext,
      carried: hostContext,
    });
    if (approval) {
      this.emit(session, 'SessionResumed', {});
      const decision =
        (request.input as { decision?: unknown } | undefined)?.decision === 'rejected'
          ? 'rejected'
          : 'approved';
      this.emit(session, 'StepSucceeded', {
        stepExecutionId: approval.stepExecutionId,
        metadata: { operationId: SCRIPTED_APPROVAL_OPERATION, stepName: 'Approve' },
        data: { payloadRef: encodeInline({ decision, decidedAt: this.now() }) },
      });
      void this.runTurn(session, `The person ${decision} the request.`);
    } else {
      const text = (request.input as { input?: unknown } | undefined)?.input;
      session.cycleText = typeof text === 'string' ? text : '';
      this.emit(session, 'SessionResumed', {
        metadata: {
          ...(typeof text === 'string' ? { userMessage: text } : {}),
          ...(request.clientMessageId ? { clientMessageId: request.clientMessageId } : {}),
        },
      });
      void this.runTurn(session, typeof text === 'string' ? text : '');
    }
    return json(200, { status: 'RUNNING', traceId: 'trace' });
  }

  private interruptSession(session: ScriptedSession): Response {
    if (session.status !== 'RUNNING') {
      return json(409, {
        error: 'Conflict',
        message: 'Not running.',
        currentStatus: session.status,
      });
    }
    // The turn in flight finishes, then the session pauses, as the orchestrator does it.
    session.interruptRequested = true;
    session.wakeSlowTurn?.();
    return json(200, { status: 'RUNNING', message: 'Interruption requested.' });
  }

  private cancelSession(session: ScriptedSession): Response {
    if (session.status === 'CANCELLED') {
      return json(409, {
        error: 'Conflict',
        message: 'Already cancelled.',
        currentStatus: 'CANCELLED',
      });
    }
    session.status = 'CANCELLED';
    session.pausedStepExecutionId = null;
    session.pendingApproval = null;
    const wake = session.wakeSlowTurn;
    session.wakeSlowTurn = null;
    wake?.();
    this.emit(session, 'SessionCancelled', {});
    return json(200, { status: 'CANCELLED', message: 'Cancelled.' });
  }

  private snapshot(session: ScriptedSession): Response {
    const snapshot = this.foldOf(session.id);
    return json(200, {
      snapshot,
      steps: snapshotSteps(session.events),
      tailCursor: session.events.at(-1)?.cursor ?? null,
      olderCursor: null,
      hasOlder: false,
      foldedEventCount: session.events.length,
      catchupEventCount: 0,
      status: snapshot.status,
      catchupFailed: false,
    });
  }

  // ---------------------------------------------------------------------------
  // The scripted agent
  // ---------------------------------------------------------------------------

  private async runTurn(session: ScriptedSession, text: string): Promise<void> {
    await tick();
    if (session.status !== 'RUNNING') return;

    if (text.includes('[approval]')) {
      const turn = this.scheduleStep(session, 'ai.agent.turn', 'Agent');
      await tick();
      this.emit(session, 'StepSucceeded', {
        stepExecutionId: turn,
        metadata: { operationId: 'ai.agent.turn', stepName: 'Agent' },
      });
      const approval = this.scheduleStep(session, SCRIPTED_APPROVAL_OPERATION, 'Approve');
      session.status = 'PAUSED';
      session.pausedStepExecutionId = approval;
      session.pendingApproval = { stepExecutionId: approval, text };
      this.emit(session, 'SessionPaused', {
        data: { stepExecutionId: approval },
        metadata: {
          pauseType: 'approval',
          placement: 'chat_inline',
          kind: 'approval',
          title: 'Delete the draft',
          description: 'The agent asks to delete the draft.',
          reviewData: { draft: 'notes.md' },
        },
      });
      return;
    }

    if (text.includes('[tool]')) {
      const turn = this.scheduleStep(session, 'ai.agent.turn', 'Agent');
      await tick();
      this.emit(session, 'StepSucceeded', {
        stepExecutionId: turn,
        metadata: { operationId: 'ai.agent.turn', stepName: 'Agent' },
      });
      const tool = this.scheduleStep(session, SCRIPTED_TOOL_OPERATION, 'Search the web', turn);
      await tick();
      this.emit(session, 'StepSucceeded', {
        stepExecutionId: tool,
        metadata: { operationId: SCRIPTED_TOOL_OPERATION, stepName: 'Search the web' },
        data: { payloadRef: encodeInline({ results: ['Sunny, 21 C'] }) },
      });
    }

    await this.streamReply(session, text, text.includes('[slow]'));
  }

  private async streamReply(session: ScriptedSession, text: string, slow: boolean): Promise<void> {
    const turn = this.scheduleStep(session, 'ai.agent.turn', 'Agent');
    const reply = scriptedReply(text);
    let sent = '';
    for (const part of chunks(reply)) {
      await tick();
      if (session.status !== 'RUNNING') return;
      this.liveDelta(session, turn, 'text', sent.length, part);
      sent += part;
    }
    if (slow) {
      if (!session.interruptRequested) {
        await new Promise<void>((resolve) => {
          session.wakeSlowTurn = resolve;
        });
      }
      session.wakeSlowTurn = null;
      session.interruptRequested = false;
      if (session.status !== 'RUNNING') return;
      this.emit(session, 'StepSucceeded', {
        stepExecutionId: turn,
        metadata: { operationId: 'ai.agent.turn', stepName: 'Agent', agentMessage: sent },
      });
      const wait = crypto.randomUUID();
      session.status = 'PAUSED';
      session.pausedStepExecutionId = wait;
      this.emit(session, 'SessionPaused', {
        stepExecutionId: turn,
        data: { stepExecutionId: wait },
        metadata: { pauseType: 'interrupted' },
      });
      return;
    }
    await tick();
    if (session.status !== 'RUNNING') return;
    this.emit(session, 'StepSucceeded', {
      stepExecutionId: turn,
      metadata: { operationId: 'ai.agent.turn', stepName: 'Agent', agentMessage: reply },
    });
    const wait = crypto.randomUUID();
    session.status = 'PAUSED';
    session.pausedStepExecutionId = wait;
    this.emit(session, 'SessionPaused', {
      stepExecutionId: turn,
      data: { stepExecutionId: wait },
      metadata: { pauseType: 'user_input', agentResponse: reply },
    });
  }

  private scheduleStep(
    session: ScriptedSession,
    operationId: string,
    stepName: string,
    parentStepExecutionId?: string,
  ): string {
    const stepExecutionId = crypto.randomUUID();
    if (operationId === 'ai.agent.turn') this.recordTurnContext(session);
    this.emit(session, 'StepScheduled', {
      stepExecutionId,
      metadata: {
        operationId,
        stepName,
        ...(parentStepExecutionId ? { parentStepExecutionId } : {}),
      },
    });
    return stepExecutionId;
  }

  /** The context an agent turn hands the model, laid out as the engine lays it. */
  private recordTurnContext(session: ScriptedSession): void {
    session.turnContexts.push({
      messages: appendHostContextMessage<TurnContextMessage>(
        [
          { role: 'system', content: SCRIPTED_SYSTEM_PROMPT },
          { role: 'user', content: session.cycleText },
        ],
        session.hostContext,
      ),
    });
  }

  private now(): string {
    return new Date(BASE_TIME_MS + this.sequence).toISOString();
  }

  /** Append a durable event and deliver it to every live subscriber. */
  private emit(
    session: ScriptedSession,
    eventType: string,
    fields: {
      stepExecutionId?: string;
      data?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    },
  ): SessionEvent {
    this.sequence += 1;
    const event = {
      eventId: `evt-${String(this.sequence)}`,
      eventType,
      sessionId: session.id,
      ...(fields.stepExecutionId ? { stepExecutionId: fields.stepExecutionId } : {}),
      timestamp: this.now(),
      sequenceNumber: this.sequence,
      eventVersion: 1,
      data: fields.data ?? {},
      metadata: fields.metadata ?? {},
    } as unknown as SessionEvent;
    // A reader position, deliberately not the event id: the gateway refuses
    // to resume from an event id.
    const cursor = `${String(BASE_TIME_MS)}-${String(this.sequence)}`;
    session.events.push({ event, cursor });
    for (const subscriber of session.subscribers) {
      subscriber.socket.deliver({
        type: 'event',
        subscriptionId: subscriber.subscriptionId,
        topicKey: subscriber.topicKey,
        cursor,
        event,
      });
    }
    return event;
  }

  /**
   * A subscriber that has seen no frame of this step gets the whole partial
   * at offset zero, as the gateway hands it to one arriving mid-step.
   */
  private liveDelta(
    session: ScriptedSession,
    stepExecutionId: string,
    channel: LiveDeltaChannel,
    offset: number,
    delta: string,
  ): void {
    const key = `${stepExecutionId}:${channel}`;
    const partial = (session.partials.get(key) ?? '').slice(0, offset) + delta;
    session.partials.set(key, partial);
    for (const subscriber of session.subscribers) {
      const caughtUp = subscriber.framesSeen.has(key);
      subscriber.framesSeen.add(key);
      subscriber.socket.deliver({
        type: 'live_delta',
        subscriptionId: subscriber.subscriptionId,
        topicKey: subscriber.topicKey,
        stepExecutionId,
        channel,
        offset: caughtUp ? offset : 0,
        delta: caughtUp ? delta : partial,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // The realtime gateway
  // ---------------------------------------------------------------------------

  /** Consume a token, as the gateway does on the upgrade. */
  consumeToken(protocols: string | string[] | undefined): boolean {
    const list = typeof protocols === 'string' ? [protocols] : (protocols ?? []);
    const token = list.find((p) => p.startsWith('phoenix.token.'))?.slice('phoenix.token.'.length);
    return token !== undefined && this.tokens.delete(token);
  }

  subscribe(socket: ScriptedSocket, requestId: string, topic: RealtimeTopicSubscribe): void {
    if (topic.kind !== 'session.events') {
      socket.deliver({
        type: 'error',
        requestId,
        code: 'topic_not_supported',
        message: topic.kind,
      });
      return;
    }
    const session = this.sessions.get(topic.sessionId);
    if (!session || topic.tenantId !== this.tenantId) {
      socket.deliver({
        type: 'error',
        requestId,
        code: 'subscribe_denied',
        message: 'No read access to this session',
      });
      return;
    }
    this.subscriptionSequence += 1;
    const subscriber: Subscriber = {
      socket,
      subscriptionId: `sub-${String(this.subscriptionSequence)}`,
      topicKey: `session.events:${session.id}`,
      framesSeen: new Set(),
    };
    socket.deliver({
      type: 'subscribed',
      requestId,
      subscriptionId: subscriber.subscriptionId,
      topicKey: subscriber.topicKey,
      ...(topic.cursor ? { cursor: topic.cursor } : {}),
    });
    const from =
      topic.cursor === undefined
        ? 0
        : session.events.findIndex((e) => e.cursor === topic.cursor) + 1;
    if (topic.cursor !== undefined && from === 0) {
      socket.deliver({
        type: 'reconcile_required',
        subscriptionId: subscriber.subscriptionId,
        topicKey: subscriber.topicKey,
        reason: 'cursor_not_found',
      });
      return;
    }
    for (const { event, cursor } of session.events.slice(from)) {
      socket.deliver({
        type: 'event',
        subscriptionId: subscriber.subscriptionId,
        topicKey: subscriber.topicKey,
        cursor,
        event,
      });
    }
    session.subscribers.add(subscriber);
    socket.subscriptions.set(subscriber.subscriptionId, () =>
      session.subscribers.delete(subscriber),
    );
  }
}

/**
 * The gateway's end of one socket. Messages are delivered on a later task, as
 * a network delivers them, and never inside the call that produced them.
 */
export class ScriptedSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { reason: string }) => void) | null = null;
  readonly subscriptions = new Map<string, () => void>();
  private readonly sidecar: ScriptedSidecar;

  constructor(sidecar: ScriptedSidecar, _url: string, protocols?: string | string[]) {
    this.sidecar = sidecar;
    const accepted = sidecar.consumeToken(protocols);
    setTimeout(() => {
      if (!accepted) {
        this.readyState = 3;
        this.onclose?.({ reason: 'Realtime token is invalid, expired, or already consumed' });
        return;
      }
      this.readyState = 1;
      sidecar.sockets.add(this);
      this.onopen?.();
    }, 0);
  }

  send(data: string): void {
    const message = JSON.parse(data) as ClientRealtimeMessage;
    switch (message.type) {
      case 'hello':
        this.deliver({ type: 'ready', protocolVersion: 1, serverTime: new Date().toISOString() });
        return;
      case 'subscribe':
        this.sidecar.subscribe(this, message.requestId, message.topic);
        return;
      case 'unsubscribe':
        this.subscriptions.get(message.subscriptionId)?.();
        this.subscriptions.delete(message.subscriptionId);
        return;
      case 'ping':
        this.deliver({
          type: 'pong',
          requestId: message.requestId,
          serverTime: new Date().toISOString(),
        });
        return;
      case 'presence_update':
        return;
    }
  }

  deliver(message: Record<string, unknown>): void {
    const data = JSON.stringify(message);
    setTimeout(() => {
      if (this.readyState !== 1) return;
      this.onmessage?.({ data });
    }, 0);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const release of this.subscriptions.values()) release();
    this.subscriptions.clear();
    this.sidecar.sockets.delete(this);
    setTimeout(() => this.onclose?.({ reason: '' }), 0);
  }
}

/** A socket constructor bound to one sidecar, as the realtime client calls `new` on it. */
function socketConstructorFor(sidecar: ScriptedSidecar): WebSocketConstructor {
  return class extends ScriptedSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(sidecar, url, protocols);
    }
  } as unknown as WebSocketConstructor;
}
