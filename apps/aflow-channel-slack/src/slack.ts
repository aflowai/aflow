/**
 * The six Slack Web API methods the app calls, over `fetch`.
 *
 * Six methods do not earn an SDK: the bot opens a direct message, posts into
 * it, edits a card it posted, reacts to a message and reads a thread's parent,
 * and the app-level token opens a Socket Mode connection.
 *
 * The default transport is the checked `safeFetchImpl`, as for every injected
 * transport. It validates the Slack host before it dials and refuses a redirect.
 */
import { safeFetchImpl } from '@aflow/network-safety';

const SLACK_API = 'https://slack.com/api';

/** Slack answers these when the request may succeed if sent again. */
const RETRYABLE_SLACK_ERRORS: ReadonlySet<string> = new Set([
  'ratelimited',
  'service_unavailable',
  'internal_error',
  'fatal_error',
  'request_timeout',
]);

export class SlackApiError extends Error {
  /**
   * `outcomeUnknown` is true when the request left but no readable answer came
   * back: a transport failure, the timeout, an HTTP 5xx, or a body that could
   * not be read. Slack may have acted on it, so a write method that failed this
   * way may have taken effect. A 5xx can come from a gateway in front of Slack
   * after Slack has acted, so it is not read as a refusal.
   */
  constructor(
    readonly method: string,
    readonly slackError: string,
    readonly retryable: boolean,
    readonly outcomeUnknown = false,
  ) {
    super(`Slack refused ${method}: ${slackError}`);
    this.name = 'SlackApiError';
  }
}

export interface PostedMessage {
  channel: string;
  ts: string;
}

/** Slack Block Kit blocks, passed through as Slack reads them. */
export type SlackBlock = Record<string, unknown>;

/** Slack's message metadata, as `chat.postMessage` takes it and `conversations.replies` returns it. */
export interface SlackMessageMetadata {
  event_type: string;
  event_payload: Record<string, unknown>;
}

/** The message that opened a thread, as `conversations.replies` reads it back. */
export interface ThreadParent {
  ts: string;
  text: string;
  /** The Slack user who wrote it. */
  user?: string;
  /** Present when a bot posted it. */
  botId?: string;
  /** The message's metadata, when Slack returned any. */
  metadata?: SlackMessageMetadata;
}

export interface PostOptions {
  blocks?: readonly SlackBlock[];
  /** Posts into the thread under this message. */
  threadTs?: string;
  /** Message metadata Slack keeps with the post, which `parentOf` reads back. */
  metadata?: SlackMessageMetadata;
  /**
   * Ends the request when it aborts, as the step's own timeout and abort do.
   * An abort after the request left is an unknown outcome, as the timeout is.
   */
  signal?: AbortSignal;
}

export interface SlackClient {
  /** The direct-message channel between the bot and `userId`. */
  openDirectMessage(userId: string, signal?: AbortSignal): Promise<string>;
  postMessage(channel: string, text: string, options?: PostOptions): Promise<PostedMessage>;
  /** Replaces the text and blocks of a message the bot posted. */
  updateMessage(
    channel: string,
    ts: string,
    text: string,
    blocks: readonly SlackBlock[],
  ): Promise<void>;
  /** Adds the emoji `name`, written without colons, as the bot's reaction to a message. */
  addReaction(channel: string, ts: string, name: string): Promise<void>;
  /**
   * The message that opened the thread at `threadTs`, with its author and its
   * metadata, or undefined when Slack returns no message at that timestamp.
   */
  parentOf(
    channel: string,
    threadTs: string,
    signal?: AbortSignal,
  ): Promise<ThreadParent | undefined>;
  /** A fresh Socket Mode WebSocket URL, good for one connection. */
  openSocketModeUrl(): Promise<string>;
}

type Fetch = typeof fetch;

/**
 * Slack's limit on a message's text, past which it truncates. A text is
 * measured once `&`, `<` and `>` are escaped, because an escape is up to five
 * characters long.
 */
export const SLACK_TEXT_LIMIT = 40_000;

/** The longest one Slack call may take, inside whatever the caller's signal allows. */
export const SLACK_CALL_TIMEOUT_MS = 15_000;

/**
 * Slack reads a JSON body on its write methods only. A read method such as
 * `conversations.replies` takes its arguments form-encoded.
 */
type Encoding = 'json' | 'form';

async function call(
  fetchImpl: Fetch,
  token: string,
  method: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  encoding: Encoding = 'json',
): Promise<Record<string, unknown>> {
  // Nothing has left yet, so a signal that has already ended posts nothing.
  if (signal?.aborted === true) {
    throw new SlackApiError(method, 'the step ended before the request left', true);
  }
  const timeout = AbortSignal.timeout(SLACK_CALL_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(`${SLACK_API}/${method}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type':
          encoding === 'json'
            ? 'application/json; charset=utf-8'
            : 'application/x-www-form-urlencoded; charset=utf-8',
      },
      body: encoding === 'json' ? JSON.stringify(body) : formOf(body),
      signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
    });
  } catch (error) {
    throw new SlackApiError(
      method,
      error instanceof Error ? error.message : 'the request did not complete',
      true,
      true,
    );
  }
  if (response.status === 429) {
    throw new SlackApiError(method, 'HTTP 429', true);
  }
  if (response.status >= 500) {
    throw new SlackApiError(method, `HTTP ${String(response.status)}`, true, true);
  }
  if (response.status >= 400) {
    throw new SlackApiError(method, `HTTP ${String(response.status)}`, false);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new SlackApiError(
      method,
      `the answer could not be read: ${error instanceof Error ? error.message : 'unknown error'}`,
      true,
      true,
    );
  }
  if (payload === null || typeof payload !== 'object') {
    throw new SlackApiError(method, 'the answer was not a JSON object', true, true);
  }
  return checkPayload(method, payload as Record<string, unknown>);
}

function formOf(body: Record<string, unknown>): string {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return form.toString();
}

function metadataOf(raw: unknown): SlackMessageMetadata | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as { event_type?: unknown; event_payload?: unknown };
  if (typeof record.event_type !== 'string') return undefined;
  const payload = record.event_payload;
  return {
    event_type: record.event_type,
    event_payload:
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {},
  };
}

/** The first message of a `conversations.replies` answer, when it is the parent at `threadTs`. */
export function threadParentOf(
  payload: Record<string, unknown>,
  threadTs: string,
): ThreadParent | undefined {
  const messages = payload['messages'];
  const first: unknown = Array.isArray(messages) ? messages[0] : undefined;
  if (typeof first !== 'object' || first === null) return undefined;
  const message = first as Record<string, unknown>;
  if (message['ts'] !== threadTs) return undefined;
  const { user, bot_id: botId, text } = message;
  const metadata = metadataOf(message['metadata']);
  return {
    ts: threadTs,
    text: typeof text === 'string' ? text : '',
    ...(typeof user === 'string' && user !== '' ? { user } : {}),
    ...(typeof botId === 'string' && botId !== '' ? { botId } : {}),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function checkPayload(method: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (payload['ok'] !== true) {
    const slackError = typeof payload['error'] === 'string' ? payload['error'] : 'unknown_error';
    throw new SlackApiError(method, slackError, RETRYABLE_SLACK_ERRORS.has(slackError));
  }
  return payload;
}

export function createSlackClient(options: {
  botToken: string;
  appToken: string;
  fetchImpl?: Fetch;
}): SlackClient {
  const fetchImpl = options.fetchImpl ?? safeFetchImpl;
  return {
    async openDirectMessage(userId, signal) {
      const payload = await call(
        fetchImpl,
        options.botToken,
        'conversations.open',
        { users: userId },
        signal,
      );
      const channel = (payload['channel'] as { id?: unknown } | undefined)?.id;
      if (typeof channel !== 'string') {
        throw new SlackApiError('conversations.open', 'no_channel_in_response', false);
      }
      return channel;
    },
    async postMessage(channel, text, post = {}) {
      const payload = await call(
        fetchImpl,
        options.botToken,
        'chat.postMessage',
        {
          channel,
          text,
          ...(post.blocks === undefined ? {} : { blocks: post.blocks }),
          ...(post.threadTs === undefined ? {} : { thread_ts: post.threadTs }),
          ...(post.metadata === undefined ? {} : { metadata: post.metadata }),
        },
        post.signal,
      );
      const ts = payload['ts'];
      const posted = payload['channel'];
      if (typeof ts !== 'string' || typeof posted !== 'string') {
        throw new SlackApiError('chat.postMessage', 'no_ts_in_response', false, true);
      }
      return { channel: posted, ts };
    },
    async updateMessage(channel, ts, text, blocks) {
      await call(fetchImpl, options.botToken, 'chat.update', { channel, ts, text, blocks });
    },
    async addReaction(channel, ts, name) {
      await call(fetchImpl, options.botToken, 'reactions.add', { channel, timestamp: ts, name });
    },
    async parentOf(channel, threadTs, signal) {
      const payload = await call(
        fetchImpl,
        options.botToken,
        'conversations.replies',
        { channel, ts: threadTs, limit: '1', include_all_metadata: 'true' },
        signal,
        'form',
      );
      return threadParentOf(payload, threadTs);
    },
    async openSocketModeUrl() {
      const payload = await call(fetchImpl, options.appToken, 'apps.connections.open', {});
      const url = payload['url'];
      if (typeof url !== 'string') {
        throw new SlackApiError('apps.connections.open', 'no_url_in_response', false);
      }
      return url;
    },
  };
}
