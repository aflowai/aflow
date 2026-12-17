/**
 * The routes the app calls, with the instance owner's key that setup mints
 * (Plan 327 D3, D4, D5). Two are the Action Center's: the item read and the
 * resolve the web app calls. The app holds no other way into the platform's
 * items, so every decision from the phone passes the Action Center's own
 * resolve boundary, its compare-and-set on the origin and its audit.
 *
 * The rest carry a conversation (D4): the tenant's spaces, which a direct
 * message may name, and the session start, resume and event routes an API
 * client uses. A start uses mode `api` and a resume names the paused step, as those
 * routes require of a key. A space's own read gives the name every message
 * carries, and a session's own read says whether a send came from a Helmsman
 * conversation.
 *
 * The decision step (Plan 350 D4) runs `ai.decision.decide` through the
 * `mcp-runner` role, as the MCP server's `run_operation` does, in the home
 * space the tenant's settings name. **Not this one** cancels the session it
 * started through the session's cancel route.
 *
 * The transport is given, never defaulted. The API is the operator's own stack
 * on loopback, which the checked Slack transport refuses on purpose.
 */
import {
  ActionCenterItemSchema,
  type ActionCenterItem,
  type ActionCenterResolution,
} from '@aflow/schemas';

/** The origin exactly as the API sent it, which the resolve compares against. */
export type ObservedOrigin = Record<string, unknown>;

export interface ReadItem {
  ok: true;
  item: ActionCenterItem;
  origin: ObservedOrigin;
}

/** The route's own answer when it did not do what was asked. */
export interface RouteRefusal {
  ok: false;
  /** The HTTP status, or 0 when no answer came back. */
  status: number;
  error: string;
  message: string;
  /** True when the same request may succeed if sent again. */
  retryable: boolean;
  /**
   * True when the request may have reached Aflow and been acted on: a timeout
   * or a broken connection after it left, or a 5xx. False when Aflow answered a
   * refusal, or when no connection was made.
   */
  outcomeUnknown: boolean;
  latestItem?: ActionCenterItem;
}

export interface ResolvedItem {
  ok: true;
  item?: ActionCenterItem;
}

/** A space the tenant's list shows the account, with the names a direct message may use. */
export interface ListedSpace {
  id: string;
  name: string;
  slug: string;
  /** True when the account is a member, so a conversation may run there. */
  reachable: boolean;
  /**
   * The first line of the description the owner wrote in Space Settings, cut
   * at `DESCRIPTION_LINE_MAX` characters. Absent when the space has none. It
   * is read on every list and never stored (Plan 350 D6).
   */
  description?: string;
}

export const DESCRIPTION_LINE_MAX = 200;

/** The spaces the account sees, at least one of which it reaches. */
export interface TenantSpaces {
  ok: true;
  spaces: ListedSpace[];
}

export interface SpaceName {
  ok: true;
  name: string;
}

export interface ReadSession {
  ok: true;
  /** True when the session is a Helmsman conversation no other session delegated. */
  helmsmanRoot: boolean;
}

export interface StartedConversation {
  ok: true;
  sessionId: string;
}

export interface Accepted {
  ok: true;
}

export interface DefaultSpace {
  ok: true;
  /** The tenant's default space, absent when its settings name none. */
  spaceId?: string;
}

export interface OperationOutput {
  ok: true;
  /** The runner session's output, which holds the operation's under `result`. */
  output: unknown;
}

/**
 * What the app reads of a session event: its type, its step, the agent's reply,
 * a note the agent wrote during the turn, and what a pause waits on.
 */
export interface ConversationEvent {
  eventType: string;
  timestamp: string;
  stepExecutionId?: string;
  /** The Helmsman's reply, which rides a `SessionPaused` event's metadata. */
  agentResponse?: string;
  /** True on a pause that waits for the person's next message. */
  asksForReply: boolean;
  /** A pause's `pauseType`, such as `external_dependency` or `subflow_waiting`. */
  pauseType?: string;
  /** The kind of a pause's `blockedOn`, such as `workflow_run`. */
  blockedOn?: string;
  /** True on a pause that waits while a delegated child session runs. */
  subflowWaiting: boolean;
  /** What an agent turn wrote beside its tool calls, which rides a `StepSucceeded`. */
  note?: string;
}

export interface SessionEvents {
  ok: true;
  events: ConversationEvent[];
  /** The cursor of the page before this one, absent when nothing older exists. */
  olderCursor?: string;
}

export interface AflowApi {
  readItem(spaceId: string, itemId: string, signal?: AbortSignal): Promise<ReadItem | RouteRefusal>;
  resolveItem(
    spaceId: string,
    itemId: string,
    origin: ObservedOrigin,
    resolution: ActionCenterResolution,
    signal?: AbortSignal,
  ): Promise<ResolvedItem | RouteRefusal>;
  /** `GET /v1/spaces`: the spaces the account sees. */
  spaces(): Promise<TenantSpaces | RouteRefusal>;
  /** `GET /v1/spaces/:id`: the name the space's messages carry. */
  spaceName(spaceId: string, signal?: AbortSignal): Promise<SpaceName | RouteRefusal>;
  /** `GET /v1/sessions/:id`: whether the session is a Helmsman root session. */
  readSession(
    spaceId: string,
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<ReadSession | RouteRefusal>;
  /**
   * `POST /v1/sessions`: a conversation in mode `api`, keyed on the Slack event.
   * It targets the Helmsman, or the space's agent `agentSlug` when one is named.
   */
  startConversation(
    spaceId: string,
    text: string,
    idempotencyKey: string,
    agentSlug?: string,
  ): Promise<StartedConversation | RouteRefusal>;
  /** `POST /v1/sessions/:id/resume`, guarded by the paused step's id. */
  resumeConversation(
    spaceId: string,
    sessionId: string,
    stepExecutionId: string,
    text: string,
    idempotencyKey: string,
  ): Promise<Accepted | RouteRefusal>;
  /** The newest page of a session's events, or the page before the `before` cursor. */
  latestEvents(
    spaceId: string,
    sessionId: string,
    before?: string,
  ): Promise<SessionEvents | RouteRefusal>;
  /** `GET /v1/tenant`: the default space, which pays for the decision step. */
  defaultSpaceId(): Promise<DefaultSpace | RouteRefusal>;
  /**
   * `POST /v1/sessions` with the `mcp-runner` role running one operation, read
   * until the session ends. A session that fails, or runs past
   * `OPERATION_POLL_LIMIT` reads, is a refusal.
   */
  runOperation(
    spaceId: string,
    operationId: string,
    inputs: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<OperationOutput | RouteRefusal>;
  /** `POST /v1/sessions/:id/cancel`. A session that has already ended counts as cancelled. */
  cancelSession(spaceId: string, sessionId: string): Promise<Accepted | RouteRefusal>;
}

/** The platform role that runs one named operation, as `run_operation` starts it. */
export const OPERATION_RUNNER_TARGET = { kind: 'platform-role', systemRole: 'mcp-runner' } as const;

/** Reads of a runner session before the app stops waiting, one a second. */
export const OPERATION_POLL_LIMIT = 30;
const OPERATION_POLL_MS = 1_000;

/** The Helmsman, as the web app's conversation targets it (Plan 327 D4). */
export const HELMSMAN_TARGET = {
  kind: 'platform-role',
  systemRole: 'cybernetic-helmsman',
} as const;

/**
 * The start mode. `chat` is kept for an interactive sign-in, which an API key
 * never is (`refusedStartMode`). `api` is attended, because the key is a
 * person's principal, so the conversation carries the operator's own authority
 * and nothing more.
 */
export const CONVERSATION_START_MODE = 'api';

/** Enough of the newest events to hold the last pause or end of a turn. */
const EVENT_PAGE_LIMIT = 50;

export const AFLOW_API_CALL_TIMEOUT_MS = 10_000;

type Fetch = typeof fetch;

function itemPath(spaceId: string, itemId: string): string {
  return `/v1/spaces/${encodeURIComponent(spaceId)}/action-center/${encodeURIComponent(itemId)}`;
}

/** Failures in which no connection was made, so no request left. */
const CONNECT_FAILURES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * True only when the failure proves no connection was made. `fetch` wraps the
 * socket's error in `cause`, and one that tried several addresses wraps one
 * error per address. Any other failure may have come after the request left.
 */
export function neverConnected(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as { code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof record.code === 'string' && CONNECT_FAILURES.has(record.code)) return true;
  if (Array.isArray(record.errors) && record.errors.length > 0) {
    return record.errors.every(neverConnected);
  }
  return record.cause !== undefined && neverConnected(record.cause);
}

function refusalOf(status: number, body: unknown): RouteRefusal {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const latest = ActionCenterItemSchema.safeParse(record['latestItem']);
  return {
    ok: false,
    status,
    error: typeof record['error'] === 'string' ? record['error'] : `HTTP_${String(status)}`,
    message:
      typeof record['message'] === 'string'
        ? record['message']
        : `Aflow answered HTTP ${String(status)}.`,
    retryable: status === 429 || status >= 500,
    // A 500 can follow a resolve that was applied, as DISPATCH_FAILED does.
    outcomeUnknown: status >= 500,
    ...(latest.success ? { latestItem: latest.data } : {}),
  };
}

export function createAflowApi(options: {
  apiUrl: string;
  apiKey: string;
  fetchImpl: Fetch;
  sleep?: (ms: number) => Promise<void>;
}): AflowApi {
  const base = options.apiUrl.replace(/\/$/, '');
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  async function request(
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
    idempotencyKey?: string,
  ): Promise<{ status: number; json: unknown } | RouteRefusal> {
    const timeout = AbortSignal.timeout(AFLOW_API_CALL_TIMEOUT_MS);
    try {
      const response = await options.fetchImpl(`${base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
      });
      return { status: response.status, json: await response.json().catch(() => undefined) };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: 'UNREACHABLE',
        message: `Aflow did not answer: ${error instanceof Error ? error.message : 'unknown error'}.`,
        retryable: true,
        outcomeUnknown: !neverConnected(error),
      };
    }
  }

  return {
    async readItem(spaceId, itemId, signal) {
      const answer = await request(itemPath(spaceId, itemId), undefined, signal);
      if ('ok' in answer) return answer;
      if (answer.status !== 200) return refusalOf(answer.status, answer.json);
      const item = ActionCenterItemSchema.safeParse(answer.json);
      if (!item.success) {
        return {
          ok: false,
          status: 200,
          error: 'UNREADABLE_ITEM',
          message: `Aflow sent item ${itemId} in a shape this app does not read.`,
          retryable: false,
          outcomeUnknown: false,
        };
      }
      return {
        ok: true,
        item: item.data,
        origin: (answer.json as { origin: ObservedOrigin }).origin,
      };
    },

    async resolveItem(spaceId, itemId, origin, resolution, signal) {
      const answer = await request(
        `${itemPath(spaceId, itemId)}/resolve`,
        { origin, resolution },
        signal,
      );
      if ('ok' in answer) return answer;
      if (answer.status !== 200) return refusalOf(answer.status, answer.json);
      // A 200 is the decision taken, whatever shape the item comes back in.
      const item = ActionCenterItemSchema.safeParse(
        (answer.json as Record<string, unknown> | undefined)?.['item'],
      );
      return item.success ? { ok: true, item: item.data } : { ok: true };
    },

    async spaces() {
      const listed = await request('/v1/spaces', undefined, undefined);
      if ('ok' in listed) return listed;
      if (listed.status !== 200) return refusalOf(listed.status, listed.json);
      const spaces = listedSpacesOf(listed.json);
      if (!spaces.some((space) => space.reachable)) {
        return {
          ok: false,
          status: 200,
          error: 'NO_SPACE',
          message: 'The account this app acts for is a member of no space.',
          retryable: false,
          outcomeUnknown: false,
        };
      }
      return { ok: true, spaces };
    },

    async spaceName(spaceId, signal) {
      const answer = await request(`/v1/spaces/${encodeURIComponent(spaceId)}`, undefined, signal);
      if ('ok' in answer) return answer;
      if (answer.status !== 200) return refusalOf(answer.status, answer.json);
      const name = (answer.json as { name?: unknown } | undefined)?.name;
      if (typeof name !== 'string' || name.trim() === '') {
        return {
          ok: false,
          status: 200,
          error: 'UNREADABLE_SPACE',
          message: `Aflow sent space ${spaceId} with no name.`,
          retryable: false,
          outcomeUnknown: false,
        };
      }
      return { ok: true, name: name.trim() };
    },

    async readSession(spaceId, sessionId, signal) {
      const answer = await request(
        `/v1/sessions/${encodeURIComponent(sessionId)}?spaceId=${encodeURIComponent(spaceId)}`,
        undefined,
        signal,
      );
      if ('ok' in answer) return answer;
      if (answer.status !== 200) return refusalOf(answer.status, answer.json);
      return { ok: true, helmsmanRoot: isHelmsmanRoot(answer.json) };
    },

    async startConversation(spaceId, text, idempotencyKey, agentSlug) {
      const answer = await request(
        `/v1/sessions?spaceId=${encodeURIComponent(spaceId)}`,
        {
          ...(agentSlug === undefined ? { target: HELMSMAN_TARGET } : { targetRef: { agentSlug } }),
          mode: CONVERSATION_START_MODE,
          input: { input: text },
        },
        undefined,
        idempotencyKey,
      );
      if ('ok' in answer) return answer;
      const record = (answer.json ?? {}) as Record<string, unknown>;
      // A start already made under this key answers with the session it made.
      const sessionId =
        answer.status === 201
          ? record['sessionId']
          : answer.status === 409
            ? record['existingSessionId']
            : undefined;
      if (typeof sessionId === 'string') return { ok: true, sessionId };
      return refusalOf(answer.status, answer.json);
    },

    async resumeConversation(spaceId, sessionId, stepExecutionId, text, idempotencyKey) {
      const answer = await request(
        `/v1/sessions/${encodeURIComponent(sessionId)}/resume?spaceId=${encodeURIComponent(spaceId)}`,
        { stepExecutionId, input: { input: text } },
        undefined,
        idempotencyKey,
      );
      if ('ok' in answer) return answer;
      if (answer.status !== 200) return refusalOf(answer.status, answer.json);
      return { ok: true };
    },

    async latestEvents(spaceId, sessionId, before) {
      const cursor = before === undefined ? '' : `&before=${encodeURIComponent(before)}`;
      const answer = await request(
        `/v1/sessions/${encodeURIComponent(sessionId)}/events?limit=${String(EVENT_PAGE_LIMIT)}${cursor}&spaceId=${encodeURIComponent(spaceId)}`,
        undefined,
        undefined,
      );
      if ('ok' in answer) return answer;
      if (answer.status !== 200) return refusalOf(answer.status, answer.json);
      const page = answer.json as
        { events?: unknown; olderCursor?: unknown; hasOlder?: unknown } | undefined;
      const older = page?.hasOlder === true ? page.olderCursor : undefined;
      return {
        ok: true,
        events: Array.isArray(page?.events) ? page.events.flatMap(conversationEventOf) : [],
        ...(typeof older === 'string' && older !== '' ? { olderCursor: older } : {}),
      };
    },

    async defaultSpaceId() {
      const answer = await request('/v1/tenant', undefined, undefined);
      if ('ok' in answer) return answer;
      if (answer.status !== 200) return refusalOf(answer.status, answer.json);
      const named = (answer.json as { defaultSpaceId?: unknown } | undefined)?.defaultSpaceId;
      return typeof named === 'string' && named !== ''
        ? { ok: true, spaceId: named }
        : { ok: true };
    },

    async runOperation(spaceId, operationId, inputs, idempotencyKey) {
      const space = `spaceId=${encodeURIComponent(spaceId)}`;
      const started = await request(
        `/v1/sessions?${space}`,
        {
          target: OPERATION_RUNNER_TARGET,
          mode: CONVERSATION_START_MODE,
          input: { input: {}, config: { operationId, inputs } },
        },
        undefined,
        idempotencyKey,
      );
      if ('ok' in started) return started;
      const record = (started.json ?? {}) as Record<string, unknown>;
      const sessionId =
        started.status === 201
          ? record['sessionId']
          : started.status === 409
            ? record['existingSessionId']
            : undefined;
      if (typeof sessionId !== 'string') return refusalOf(started.status, started.json);
      for (let reads = 0; reads < OPERATION_POLL_LIMIT; reads += 1) {
        if (reads > 0) await sleep(OPERATION_POLL_MS);
        const read = await request(
          `/v1/sessions/${encodeURIComponent(sessionId)}?${space}`,
          undefined,
          undefined,
        );
        // A read that failed is read again, as the watch reads a session.
        if ('ok' in read) continue;
        if (read.status !== 200) return refusalOf(read.status, read.json);
        const view = (read.json ?? {}) as {
          status?: unknown;
          outputRef?: unknown;
          error?: { message?: unknown };
        };
        const status = typeof view.status === 'string' ? view.status.toUpperCase() : '';
        if (status === 'SUCCEEDED' && typeof view.outputRef === 'string') {
          return readPayload(view.outputRef, space);
        }
        if (status === 'SUCCEEDED' || status === 'FAILED' || status === 'CANCELLED') {
          const why = typeof view.error?.message === 'string' ? `: ${view.error.message}` : '.';
          return unanswered('OPERATION_FAILED', `${operationId} ended ${status}${why}`, false);
        }
      }
      return unanswered('OPERATION_TIMEOUT', `${operationId} did not finish in time.`, true);
    },

    async cancelSession(spaceId, sessionId) {
      const answer = await request(
        `/v1/sessions/${encodeURIComponent(sessionId)}/cancel?spaceId=${encodeURIComponent(spaceId)}`,
        {},
        undefined,
      );
      if ('ok' in answer) return answer;
      // A 409 names a session that has already ended, which is what a cancel asks for.
      if (answer.status === 200 || answer.status === 409) return { ok: true };
      return refusalOf(answer.status, answer.json);
    },
  };

  /** A payload inline in its ref, or read through the payload route. */
  async function readPayload(ref: string, space: string): Promise<OperationOutput | RouteRefusal> {
    if (ref.startsWith('inline:')) {
      try {
        const json = Buffer.from(ref.slice('inline:'.length), 'base64').toString('utf8');
        return { ok: true, output: JSON.parse(json) as unknown };
      } catch {
        return unanswered('UNREADABLE_OUTPUT', 'Aflow sent an output this app cannot read.', false);
      }
    }
    const read = await request(
      `/v1/payloads?ref=${encodeURIComponent(ref)}&${space}`,
      undefined,
      undefined,
    );
    if ('ok' in read) return read;
    if (read.status !== 200) return refusalOf(read.status, read.json);
    return { ok: true, output: read.json };
  }
}

/** A refusal Aflow did not answer as one: a run that ended without an output, or ran too long. */
function unanswered(error: string, message: string, outcomeUnknown: boolean): RouteRefusal {
  return { ok: false, status: 200, error, message, retryable: false, outcomeUnknown };
}

/** Every space in the list that carries an id, a name and a slug, with its description's first line. */
export function listedSpacesOf(listed: unknown): ListedSpace[] {
  const spaces = (listed as { spaces?: unknown } | undefined)?.spaces;
  return (Array.isArray(spaces) ? spaces : []).flatMap((raw: unknown) => {
    const space = (raw ?? {}) as {
      id?: unknown;
      name?: unknown;
      slug?: unknown;
      myRole?: unknown;
      description?: unknown;
    };
    if (
      typeof space.id !== 'string' ||
      typeof space.name !== 'string' ||
      typeof space.slug !== 'string'
    ) {
      return [];
    }
    const description = descriptionLineOf(space.description);
    return [
      {
        id: space.id,
        name: space.name,
        slug: space.slug,
        reachable: space.myRole != null,
        ...(description === undefined ? {} : { description }),
      },
    ];
  });
}

/** A description's first line that holds text, cut at `DESCRIPTION_LINE_MAX` characters. */
export function descriptionLineOf(description: unknown): string | undefined {
  if (typeof description !== 'string') return undefined;
  const line = description
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry !== '');
  if (line === undefined) return undefined;
  // Cut by code point, so a character outside the basic plane is never split in half.
  return Array.from(line).slice(0, DESCRIPTION_LINE_MAX).join('').trimEnd();
}

/** True for a session that targets the Helmsman and names no parent session. */
export function isHelmsmanRoot(details: unknown): boolean {
  const record = (details ?? {}) as { target?: unknown; parentSessionId?: unknown };
  const target = (record.target ?? {}) as { kind?: unknown; systemRole?: unknown };
  return (
    target.kind === HELMSMAN_TARGET.kind &&
    target.systemRole === HELMSMAN_TARGET.systemRole &&
    (typeof record.parentSessionId !== 'string' || record.parentSessionId === '')
  );
}

function conversationEventOf(raw: unknown): ConversationEvent[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const record = raw as Record<string, unknown>;
  const { eventType, timestamp, stepExecutionId } = record;
  if (typeof eventType !== 'string' || typeof timestamp !== 'string') return [];
  const metadata = record['metadata'] as Record<string, unknown> | undefined;
  const reply = metadata?.['agentResponse'];
  const note = eventType === 'StepSucceeded' ? metadata?.['agentMessage'] : undefined;
  const pauseType = metadata?.['pauseType'];
  const blockedOn = (metadata?.['blockedOn'] as { kind?: unknown } | null | undefined)?.kind;
  const missing = metadata?.['missingVariables'];
  // An agent turn that waits for the person names its chat input among the missing variables.
  const asksForReply =
    Array.isArray(missing) &&
    missing.some((entry) => {
      const id = (entry as { variableId?: unknown } | null)?.variableId;
      return typeof id === 'string' && id.startsWith('ai.agent.chatInput.');
    });
  return [
    {
      eventType,
      timestamp,
      asksForReply,
      subflowWaiting: metadata?.['subflowWaiting'] === true,
      ...(typeof stepExecutionId === 'string' ? { stepExecutionId } : {}),
      ...(typeof reply === 'string' && reply.trim() !== '' ? { agentResponse: reply } : {}),
      ...(typeof note === 'string' && note.trim() !== '' ? { note } : {}),
      ...(typeof pauseType === 'string' ? { pauseType } : {}),
      ...(typeof blockedOn === 'string' ? { blockedOn } : {}),
    },
  ];
}
