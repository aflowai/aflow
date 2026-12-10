import {
  initialRunViewState,
  runViewReducer,
  type RunViewState,
  type SessionEvent,
} from '@aflow/run-view';
import type {
  AgentClientEvent,
  ClientCapabilities,
  HostContext,
  LiveDeltaFrame,
} from '@aflow/schemas';

import {
  clientStatus,
  deriveClientEvents,
  deriveDeltaEvent,
  isTerminalRunStatus,
  openApprovals,
  waitingStepExecutionId,
} from './derive.js';
import { AgentClientError } from './errors.js';
import type { AgentRef, AgentTransport } from './transport.js';

/**
 * Called for every client event. Called with null when the fold changed and
 * derived no event — a workflow card's progress, say — so a host reading
 * `getState` through `useSyncExternalStore` still renders it.
 */
export type SessionListener = (event: AgentClientEvent | null) => void;

export interface Session {
  readonly id: string;
  /**
   * The host's chat this handle sends for, from `start` or `resume`, or null
   * when the host named none. Identity, not context: every tool call of the
   * session carries it, and the model never sees it.
   */
  readonly chatId: string | null;
  /**
   * Deliver the next user message. The sidecar's API calls this a resume.
   * `hostContext` is what the user is looking at as they send it. It reaches
   * the agent's turns for this message as untrusted data, never as an instruction.
   * `chatId` names the chat the host sends for, `this.chatId` by default. A
   * session of another chat refuses the message.
   */
  send(request: { text: string; hostContext?: HostContext; chatId?: string }): Promise<void>;
  /** Answer an approval the session holds open, by the id `approval.requested` carried. */
  respond(approvalId: string, response: unknown): Promise<void>;
  /** Stop the reply in flight and keep the session. A later `send` continues it. */
  interrupt(): Promise<void>;
  /** End the session. */
  stop(): Promise<void>;
  /** Release the stream and leave the session running. `AgentClient.resume` reattaches. */
  detach(): void;
  /** Every event since this handle attached, then each new one, until `detach`. */
  readonly events: AsyncIterable<AgentClientEvent>;
  subscribe(listener: SessionListener): () => void;
  /** The fold, for `useSyncExternalStore`. The same object until the fold changes. */
  getState(): RunViewState;
  readPayload(ref: string): Promise<unknown>;
}

export interface AgentClient {
  readonly capabilities: ClientCapabilities;
  /**
   * Start a session. `chatId` is the host's name for the chat it belongs to,
   * so two chats under one binding credential are two scopes at the host's
   * MCP server. It is set here once and never changes.
   */
  start(request: {
    agent: AgentRef;
    text?: string;
    chatId?: string;
    signal?: AbortSignal;
  }): Promise<Session>;
  /**
   * Reattach to a session that exists: fold its snapshot, then tail the stream
   * from the snapshot's end. `chatId` names the chat the handle sends for.
   */
  resume(sessionId: string, options?: { signal?: AbortSignal; chatId?: string }): Promise<Session>;
}

/** Events kept for an `events` iterator that starts late. Older ones are dropped first. */
const EVENT_LOG_CAP = 10_000;

function newMessageId(): string {
  return crypto.randomUUID();
}

class AttachedSession implements Session {
  readonly id: string;
  readonly chatId: string | null;
  private readonly transport: AgentTransport;
  private state: RunViewState;
  private readonly foldedEventIds = new Set<string>();
  private readonly log: AgentClientEvent[] = [];
  /** How many events have been dropped from the log's front. */
  private logOffset = 0;
  private readonly listeners = new Set<SessionListener>();
  private readonly iterators = new Set<() => void>();
  private unsubscribeTransport: (() => void) | null = null;
  private detached = false;

  constructor(
    id: string,
    transport: AgentTransport,
    state: RunViewState,
    chatId: string | undefined,
  ) {
    this.id = id;
    this.chatId = chatId ?? null;
    this.transport = transport;
    this.state = state;
  }

  attach(cursor: string | null): void {
    this.unsubscribeTransport = this.transport.subscribe(this.id, cursor, {
      event: (event, eventCursor) => {
        this.foldEvent(event, eventCursor);
      },
      delta: (frame) => {
        this.foldDelta(frame);
      },
      error: (error) => {
        this.publish(
          [
            {
              sessionId: this.id,
              at: new Date().toISOString(),
              cursor: null,
              type: 'notice',
              code: 'stream_error',
              text: error.message,
            },
          ],
          false,
        );
      },
    });
  }

  /** The events a fresh handle owes its host for the state it starts from. */
  announce(previous: RunViewState, cursor: string | null): void {
    const events = deriveClientEvents(previous, this.state, {
      sessionId: this.id,
      cursor,
      at: new Date().toISOString(),
    });
    this.publish(events, false);
  }

  private foldEvent(event: SessionEvent, cursor: string): void {
    if (this.detached) return;
    // A reconnect may deliver an event again. The fold is not idempotent for
    // every event, so each one folds once.
    if (this.foldedEventIds.has(event.eventId)) return;
    this.foldedEventIds.add(event.eventId);
    const previous = this.state;
    this.state = runViewReducer(previous, { type: 'SSE_EVENT', event });
    const events = deriveClientEvents(previous, this.state, {
      sessionId: this.id,
      cursor,
      at: event.timestamp,
      event,
    });
    this.publish(events, previous !== this.state);
  }

  private foldDelta(frame: LiveDeltaFrame): void {
    if (this.detached) return;
    const at = new Date().toISOString();
    const previous = this.state;
    this.state = runViewReducer(previous, {
      type: 'LIVE_DELTA',
      stepExecutionId: frame.stepExecutionId,
      channel: frame.channel,
      offset: frame.offset,
      delta: frame.delta,
      timestamp: at,
    });
    const event = deriveDeltaEvent(frame, this.state, { sessionId: this.id, at });
    this.publish(event ? [event] : [], previous !== this.state);
  }

  private publish(events: AgentClientEvent[], stateChanged: boolean): void {
    for (const event of events) {
      this.log.push(event);
      if (this.log.length > EVENT_LOG_CAP) {
        this.log.shift();
        this.logOffset += 1;
      }
    }
    for (const wake of this.iterators) wake();
    const notices: Array<AgentClientEvent | null> =
      events.length > 0 ? events : stateChanged ? [null] : [];
    for (const event of notices) {
      for (const listener of this.listeners) {
        try {
          listener(event);
        } catch (err) {
          console.error('[agent-client] session listener threw:', err);
        }
      }
    }
  }

  private assertAttached(): void {
    if (this.detached) {
      throw new AgentClientError('session_detached', `Session ${this.id} was detached.`);
    }
  }

  private assertLive(action: string): void {
    this.assertAttached();
    if (isTerminalRunStatus(this.state.status)) {
      throw new AgentClientError(
        'session_ended',
        `Cannot ${action}: session ${this.id} has ended (${String(this.state.status)}).`,
        { details: { status: this.state.status } },
      );
    }
  }

  async send(request: { text: string; hostContext?: HostContext; chatId?: string }): Promise<void> {
    this.assertAttached();
    const chatId = request.chatId ?? this.chatId ?? undefined;
    if (this.chatId !== null && chatId !== this.chatId) {
      // The sidecar refuses it too. Refusing here keeps the text out of the
      // request, so another chat's words never leave this handle.
      throw new AgentClientError(
        'chat_mismatch',
        `Session ${this.id} belongs to chat "${this.chatId}", and the message names chat "${String(chatId)}".`,
        { details: { sessionChatId: this.chatId, chatId } },
      );
    }
    // The same reading `clientStatus` makes, so a host told `waiting_for_user` can always send.
    const stepExecutionId = waitingStepExecutionId(this.state);
    if (stepExecutionId === null) {
      const status = clientStatus(this.state);
      if (status === 'completed' || status === 'failed' || status === 'cancelled') {
        throw new AgentClientError(
          'session_ended',
          `Cannot send a message: session ${this.id} has ended (${String(this.state.status)}).`,
          { details: { status: this.state.status } },
        );
      }
      const approvals = openApprovals(this.state);
      if (approvals.length > 0) {
        throw new AgentClientError(
          'session_not_waiting',
          `Session ${this.id} waits on an approval. Answer it with respond().`,
          { details: { approvalIds: approvals.map((a) => a.approvalId) } },
        );
      }
      throw new AgentClientError(
        'session_not_waiting',
        `Session ${this.id} is not waiting for a message (${String(this.state.status)}).`,
        { details: { status: this.state.status } },
      );
    }
    await this.transport.send(this.id, {
      stepExecutionId,
      text: request.text,
      ...(request.hostContext === undefined ? {} : { hostContext: request.hostContext }),
      ...(chatId === undefined ? {} : { chatId }),
      clientMessageId: newMessageId(),
    });
  }

  async respond(approvalId: string, response: unknown): Promise<void> {
    this.assertLive('answer an approval');
    if (!this.transport.capabilities.approvals) {
      throw new AgentClientError('approvals_unsupported', 'This transport carries no approvals.', {
        details: { approvalId },
      });
    }
    const approval = openApprovals(this.state).find((a) => a.approvalId === approvalId);
    if (!approval) {
      throw new AgentClientError(
        'approval_not_found',
        `Session ${this.id} holds no open approval ${approvalId}.`,
        { details: { approvalId } },
      );
    }
    await this.transport.respond(
      this.id,
      { approvalId, kind: approval.kind, stepExecutionId: approval.stepExecutionId },
      response,
      // The host answers for the chat it opened the handle with, as it sends.
      this.chatId === null ? {} : { chatId: this.chatId },
    );
  }

  async interrupt(): Promise<void> {
    this.assertLive('interrupt');
    await this.transport.interrupt(this.id);
  }

  async stop(): Promise<void> {
    this.assertAttached();
    if (this.state.status === 'CANCELLED') return;
    this.assertLive('stop');
    await this.transport.stop(this.id);
  }

  detach(): void {
    if (this.detached) return;
    this.detached = true;
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    this.listeners.clear();
    for (const wake of this.iterators) wake();
  }

  get events(): AsyncIterable<AgentClientEvent> {
    return { [Symbol.asyncIterator]: () => this.iterate() };
  }

  private iterate(): AsyncIterator<AgentClientEvent> {
    // An absolute position, so events dropped from the log's front do not shift it.
    let position = this.logOffset;
    let pending: (() => void) | null = null;
    const wake = () => {
      const resolve = pending;
      pending = null;
      resolve?.();
    };
    this.iterators.add(wake);

    const next = async (): Promise<IteratorResult<AgentClientEvent>> => {
      for (;;) {
        position = Math.max(position, this.logOffset);
        const event = this.log[position - this.logOffset];
        if (event !== undefined) {
          position += 1;
          return { value: event, done: false };
        }
        if (this.detached) {
          this.iterators.delete(wake);
          return { value: undefined, done: true };
        }
        await new Promise<void>((resolve) => {
          pending = resolve;
        });
      }
    };

    return {
      next,
      return: () => {
        this.iterators.delete(wake);
        wake();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }

  subscribe(listener: SessionListener): () => void {
    if (this.detached) return () => undefined;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): RunViewState {
    return this.state;
  }

  readPayload(ref: string): Promise<unknown> {
    return this.transport.readPayload(ref);
  }
}

export function createAgentClient(options: { transport: AgentTransport }): AgentClient {
  const { transport } = options;
  return {
    capabilities: transport.capabilities,

    async start(request) {
      const { sessionId } = await transport.start({
        agent: request.agent,
        ...(request.text === undefined
          ? {}
          : { text: request.text, clientMessageId: newMessageId() }),
        ...(request.chatId === undefined ? {} : { chatId: request.chatId }),
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const session = new AttachedSession(
        sessionId,
        transport,
        initialRunViewState,
        request.chatId,
      );
      session.attach(null);
      return session;
    },

    async resume(sessionId, resumeOptions) {
      const snapshot = await transport.snapshot(
        sessionId,
        resumeOptions?.signal ? { signal: resumeOptions.signal } : {},
      );
      const session = new AttachedSession(
        sessionId,
        transport,
        snapshot.state,
        resumeOptions?.chatId,
      );
      session.announce(initialRunViewState, snapshot.cursor);
      session.attach(snapshot.cursor);
      return session;
    },
  };
}
