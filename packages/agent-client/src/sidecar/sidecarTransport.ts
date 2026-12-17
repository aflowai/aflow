import type { RunViewState } from '@aflow/run-view';
import type { ClientCapabilities } from '@aflow/schemas';
import { CHAT_MISMATCH_CODE, RealtimeTokenResponseSchema } from '@aflow/schemas/agent-client';

import { AgentClientError } from '../errors.js';
import type {
  AgentRef,
  AgentTransport,
  PendingApproval,
  TransportSendRequest,
  TransportSink,
  TransportSnapshot,
  TransportStartRequest,
} from '../transport.js';
import {
  createRealtimeClient,
  type MintRealtimeToken,
  type RealtimeClient,
  type WebSocketConstructor,
} from './realtimeClient.js';
import { createSessionEventsBroker } from './sessionEventsBroker.js';

export interface SidecarTransportOptions {
  /** The API's origin, such as `http://localhost:3000`. Routes are read under `/v1`. */
  baseUrl: string;
  spaceId: string;
  /** The tenant the realtime gateway compares with the token's own. */
  tenantId: string;
  /** Returns the bearer credential for each request: an API key or a user's token. */
  credential: () => string | Promise<string>;
  /**
   * Mints a realtime token. By default the transport mints one at
   * `POST /v1/realtime/token` with `credential`. The web product passes one
   * that calls its own route.
   */
  mintRealtimeToken?: MintRealtimeToken;
  /** The global `fetch` by default. */
  fetch?: typeof fetch;
  /** The global `WebSocket` by default. */
  webSocket?: WebSocketConstructor;
  /** Warn on misuse of the stream, as the web product's development build does. */
  dev?: boolean;
}

/** A sidecar runs the full agent: approvals, memory, search, integrations and skills, all durable. */
const SIDECAR_CAPABILITIES: ClientCapabilities = {
  approvals: true,
  memory: true,
  webSearch: true,
  integrations: true,
  skills: true,
  reattachAfterRestart: true,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function startTarget(agent: AgentRef): Record<string, unknown> {
  if (typeof agent === 'string') {
    return UUID.test(agent)
      ? { target: { kind: 'custom-agent', agentId: agent } }
      : { targetRef: { agentSlug: agent } };
  }
  if ('agentId' in agent) return { target: { kind: 'custom-agent', agentId: agent.agentId } };
  return {
    targetRef: {
      agentSlug: agent.agentSlug,
      ...(agent.spaceSlug === undefined ? {} : { spaceSlug: agent.spaceSlug }),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRunViewState(value: unknown): value is RunViewState {
  return isRecord(value) && Array.isArray(value['messages']) && 'status' in value;
}

function refusalMessage(body: unknown, status: number): string {
  if (isRecord(body) && typeof body['message'] === 'string') return body['message'];
  return `The sidecar refused the request (HTTP ${String(status)}).`;
}

/**
 * The transport for an Aflow API server (Plan 348 §3.4). Commands go to the
 * session routes, and events arrive on the realtime `session.events` topic
 * through the session-events broker.
 */
export function sidecarTransport(options: SidecarTransportOptions): AgentTransport {
  const apiBase = `${options.baseUrl.replace(/\/+$/, '')}/v1`;
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  /** Sessions whose snapshot already folded the workflow catch-up, so the tail must not replay it. */
  const snapshotsWithCatchup = new Map<string, string | null>();
  let realtime: RealtimeClient | null = null;

  async function request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${await options.credential()}`,
      'X-Space-ID': options.spaceId,
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new AgentClientError('aborted', `${method} ${path} was aborted.`, { cause: err });
      }
      throw err;
    }
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      const code =
        isRecord(parsed) && parsed['error'] === CHAT_MISMATCH_CODE ? 'chat_mismatch' : 'http_error';
      throw new AgentClientError(code, refusalMessage(parsed, response.status), {
        status: response.status,
        details: parsed,
      });
    }
    return parsed;
  }

  const mintRealtimeToken: MintRealtimeToken =
    options.mintRealtimeToken ??
    (async () => {
      const body = await request('POST', '/realtime/token', { allowedSpaceIds: [options.spaceId] });
      const parsed = RealtimeTokenResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw new AgentClientError(
          'invalid_response',
          'POST /v1/realtime/token returned an unexpected shape.',
          { details: parsed.error.issues },
        );
      }
      return { token: parsed.data.token, realtimeUrl: parsed.data.realtimeUrl };
    });

  function realtimeClient(): RealtimeClient {
    realtime ??= createRealtimeClient({
      mintRealtimeToken,
      ...(options.webSocket ? { webSocket: options.webSocket } : {}),
    });
    return realtime;
  }

  return {
    capabilities: SIDECAR_CAPABILITIES,

    async start(start: TransportStartRequest) {
      const body = await request(
        'POST',
        '/sessions',
        {
          ...startTarget(start.agent),
          ...(start.text === undefined ? {} : { input: { input: start.text } }),
          ...(start.clientMessageId === undefined
            ? {}
            : { clientMessageId: start.clientMessageId }),
          ...(start.chatId === undefined ? {} : { chatId: start.chatId }),
        },
        start.signal,
      );
      if (!isRecord(body) || typeof body['sessionId'] !== 'string') {
        throw new AgentClientError('invalid_response', 'POST /v1/sessions returned no sessionId.', {
          details: body,
        });
      }
      return { sessionId: body['sessionId'] };
    },

    async send(sessionId: string, send: TransportSendRequest) {
      await request('POST', `/sessions/${encodeURIComponent(sessionId)}/resume`, {
        stepExecutionId: send.stepExecutionId,
        input: { input: send.text },
        ...(send.hostContext === undefined ? {} : { hostContext: send.hostContext }),
        ...(send.chatId === undefined ? {} : { chatId: send.chatId }),
        ...(send.clientMessageId === undefined ? {} : { clientMessageId: send.clientMessageId }),
      });
    },

    async respond(
      sessionId: string,
      approval: PendingApproval,
      response: unknown,
      respondOptions?: { chatId?: string },
    ) {
      if (approval.kind !== 'human_input' && approval.kind !== 'human_approval') {
        // Answering these needs the Action Center's resolve and the elicitation
        // route, which this transport does not speak yet.
        throw new AgentClientError(
          'approval_kind_unsupported',
          `The sidecar transport cannot answer a ${approval.kind} yet.`,
          { details: approval },
        );
      }
      await request('POST', `/sessions/${encodeURIComponent(sessionId)}/resume`, {
        stepExecutionId: approval.stepExecutionId,
        input: response,
        // The route reads an answer as it reads a message, so it names the chat too.
        ...(respondOptions?.chatId === undefined ? {} : { chatId: respondOptions.chatId }),
      });
    },

    async interrupt(sessionId: string) {
      await request('POST', `/sessions/${encodeURIComponent(sessionId)}/interrupt`, {});
    },

    async stop(sessionId: string) {
      await request('POST', `/sessions/${encodeURIComponent(sessionId)}/cancel`, {});
    },

    async snapshot(sessionId: string, snapshotOptions?: { signal?: AbortSignal }) {
      let body: unknown;
      try {
        body = await request(
          'GET',
          `/sessions/${encodeURIComponent(sessionId)}/snapshot`,
          undefined,
          snapshotOptions?.signal,
        );
      } catch (err) {
        if (err instanceof AgentClientError && err.status === 404) {
          throw new AgentClientError('session_not_found', `Session ${sessionId} was not found.`, {
            status: 404,
            details: err.details,
            cause: err,
          });
        }
        throw err;
      }
      if (!isRecord(body) || !isRunViewState(body['snapshot'])) {
        throw new AgentClientError(
          'invalid_response',
          'GET /v1/sessions/:sessionId/snapshot returned no folded state.',
          { details: body },
        );
      }
      const tailCursor = typeof body['tailCursor'] === 'string' ? body['tailCursor'] : null;
      if (body['catchupFailed'] === false) snapshotsWithCatchup.set(sessionId, tailCursor);
      else snapshotsWithCatchup.delete(sessionId);
      const snapshot: TransportSnapshot = { state: body['snapshot'], cursor: tailCursor };
      return snapshot;
    },

    subscribe(sessionId: string, cursor: string | null, sink: TransportSink) {
      // The snapshot folded the workflow catch-up only for the position it
      // returned. A tail from any other position replays it.
      const skipCatchup =
        snapshotsWithCatchup.has(sessionId) && snapshotsWithCatchup.get(sessionId) === cursor;
      snapshotsWithCatchup.delete(sessionId);

      // One broker per subscription: each holds its own position, and two
      // handles on one session must not share where they resume from.
      const broker = createSessionEventsBroker({
        realtime: realtimeClient,
        tenantId: options.tenantId,
        ...(options.dev === undefined ? {} : { dev: options.dev }),
      });
      broker.acquire(
        sessionId,
        { apiUrl: apiBase, spaceId: options.spaceId, isSessionExpired: () => false },
        { initialCursor: cursor, skipCatchup },
      );
      const unsubscribeEvents = broker.subscribe(sessionId, (event, eventCursor) => {
        if (eventCursor !== undefined) sink.event(event, eventCursor);
      });
      const unsubscribeDeltas = broker.subscribeLiveDeltas(sessionId, (frame) => {
        sink.delta(frame);
      });
      // A retried subscribe error and a reconcile are the broker carrying on, so
      // only its giving up reaches the sink, once for each time it gives up.
      let reported = false;
      const unsubscribeStatus = broker.subscribeStatus(sessionId, (status) => {
        if (status.stopped !== true) {
          reported = false;
          return;
        }
        if (reported) return;
        reported = true;
        sink.error?.(
          status.error ?? new Error(`The stream for session ${sessionId} stopped retrying.`),
        );
      });
      return () => {
        unsubscribeEvents();
        unsubscribeDeltas();
        unsubscribeStatus();
        broker.release(sessionId);
      };
    },

    async readPayload(ref: string) {
      const body = await request('GET', `/payloads?ref=${encodeURIComponent(ref)}`);
      if (
        isRecord(body) &&
        typeof body['downloadUrl'] === 'string' &&
        Object.keys(body).every((key) => key === 'downloadUrl' || key === 'downloadUrlExpiresAt')
      ) {
        const download = await fetchImpl(body['downloadUrl']);
        if (!download.ok) {
          throw new AgentClientError(
            'http_error',
            `The payload download failed (HTTP ${String(download.status)}).`,
            {
              status: download.status,
            },
          );
        }
        return (await download.json()) as unknown;
      }
      return body;
    },
  };
}
