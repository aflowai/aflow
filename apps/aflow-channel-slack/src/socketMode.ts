/**
 * Slack Socket Mode, as far as the app needs it: direct messages to the bot,
 * for linking, for replies in a card's thread and for conversations with the
 * Helmsman, and taps on the buttons of a message the bot posted.
 *
 * Socket Mode needs no public URL, which is why an app on the operator's own
 * machine can receive anything at all. Every envelope is acknowledged at once.
 * Slack can still deliver an event twice, around a dropped socket, and the
 * app's `inbound` record answers the second one. A `disconnect` or a dropped
 * socket opens a fresh URL and connects again.
 */
import type { CardTap } from './cardActions.js';
import type { SlackClient } from './slack.js';

export interface DirectMessage {
  /** Slack's id for the event, the same on every redelivery of it. */
  eventId: string;
  slackUserId: string;
  slackTeamId?: string;
  channel: string;
  /** The message's own timestamp, which also says when it was sent. */
  ts: string;
  text: string;
  /** The message this one replies under, when it was sent in a thread. */
  threadTs?: string;
}

export interface SocketModeLog {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
}

/** Only an ordinary direct message from a person reaches the app. */
export function directMessageOf(envelope: unknown): DirectMessage | undefined {
  if (typeof envelope !== 'object' || envelope === null) return undefined;
  const record = envelope as Record<string, unknown>;
  if (record['type'] !== 'events_api') return undefined;
  const payload = record['payload'] as Record<string, unknown> | undefined;
  const event = payload?.['event'] as Record<string, unknown> | undefined;
  if (event?.['type'] !== 'message' || event['channel_type'] !== 'im') return undefined;
  // Edits, joins and the bot's own replies are subtyped or carry a bot id.
  if (event['subtype'] !== undefined || event['bot_id'] !== undefined) return undefined;
  const user = event['user'];
  const channel = event['channel'];
  const text = event['text'];
  const ts = event['ts'];
  if (
    typeof user !== 'string' ||
    typeof channel !== 'string' ||
    typeof text !== 'string' ||
    typeof ts !== 'string'
  ) {
    return undefined;
  }
  const team = payload?.['team_id'];
  const threadTs = event['thread_ts'];
  const eventId = payload?.['event_id'];
  return {
    // A message keeps its channel and timestamp on every delivery, so they stand in for a missing id.
    eventId: typeof eventId === 'string' && eventId !== '' ? eventId : `${channel}:${ts}`,
    slackUserId: user,
    channel,
    ts,
    text,
    ...(typeof team === 'string' ? { slackTeamId: team } : {}),
    ...(typeof threadTs === 'string' && threadTs !== ts ? { threadTs } : {}),
  };
}

/** A tap on a button of a message the bot posted, from an `interactive` envelope. */
export function cardTapOf(envelope: unknown): CardTap | undefined {
  if (typeof envelope !== 'object' || envelope === null) return undefined;
  const record = envelope as Record<string, unknown>;
  if (record['type'] !== 'interactive') return undefined;
  const payload = record['payload'] as Record<string, unknown> | undefined;
  if (payload?.['type'] !== 'block_actions') return undefined;
  const user = (payload['user'] as { id?: unknown } | undefined)?.id;
  const channel = (payload['channel'] as { id?: unknown } | undefined)?.id;
  const messageTs = (payload['container'] as { message_ts?: unknown } | undefined)?.message_ts;
  const actions = payload['actions'];
  const action = Array.isArray(actions)
    ? (actions[0] as
        { action_id?: unknown; value?: unknown; selected_option?: { value?: unknown } } | undefined)
    : undefined;
  const actionId = action?.action_id;
  if (
    typeof user !== 'string' ||
    typeof channel !== 'string' ||
    typeof messageTs !== 'string' ||
    typeof actionId !== 'string'
  ) {
    return undefined;
  }
  const value = action?.selected_option?.value ?? action?.value;
  return {
    slackUserId: user,
    channel,
    messageTs,
    actionId,
    ...(typeof value === 'string' && value !== '' ? { value } : {}),
  };
}

const RECONNECT_FIRST_MS = 1_000;
const RECONNECT_LONGEST_MS = 30_000;

export interface SocketModeConnection {
  stop(): void;
}

export function startSocketMode(options: {
  slack: SlackClient;
  onDirectMessage: (message: DirectMessage) => Promise<void>;
  onCardTap: (tap: CardTap) => Promise<void>;
  log: SocketModeLog;
  WebSocketImpl?: typeof WebSocket;
}): SocketModeConnection {
  const WebSocketImpl = options.WebSocketImpl ?? WebSocket;
  let stopped = false;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let backoffMs = RECONNECT_FIRST_MS;

  const reconnect = (): void => {
    if (stopped || retry !== undefined) return;
    retry = setTimeout(() => {
      retry = undefined;
      void connect();
    }, backoffMs);
    backoffMs = Math.min(backoffMs * 2, RECONNECT_LONGEST_MS);
  };

  const connect = async (): Promise<void> => {
    if (stopped) return;
    let url: string;
    try {
      url = await options.slack.openSocketModeUrl();
    } catch (error) {
      options.log.warn('Slack would not open a Socket Mode connection; trying again', {
        error: error instanceof Error ? error.message : String(error),
      });
      reconnect();
      return;
    }
    const ws = new WebSocketImpl(url);
    socket = ws;
    ws.addEventListener('message', (event: MessageEvent) => {
      let envelope: unknown;
      try {
        envelope = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const record = envelope as Record<string, unknown>;
      if (record['type'] === 'hello') {
        backoffMs = RECONNECT_FIRST_MS;
        options.log.info('Connected to Slack');
        return;
      }
      if (record['type'] === 'disconnect') {
        ws.close();
        return;
      }
      const envelopeId = record['envelope_id'];
      if (typeof envelopeId === 'string') ws.send(JSON.stringify({ envelope_id: envelopeId }));
      const tap = cardTapOf(envelope);
      if (tap !== undefined) {
        options.onCardTap(tap).catch((error: unknown) => {
          options.log.warn('A tap on a card could not be answered', {
            error: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }
      const message = directMessageOf(envelope);
      if (message === undefined) return;
      options.onDirectMessage(message).catch((error: unknown) => {
        // The text is never logged: a stranger's message is not stored anywhere.
        options.log.warn('A direct message could not be answered', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });
    ws.addEventListener('close', () => {
      if (socket === ws) socket = undefined;
      reconnect();
    });
    ws.addEventListener('error', () => {
      ws.close();
    });
  };

  void connect();
  return {
    stop() {
      stopped = true;
      if (retry !== undefined) clearTimeout(retry);
      socket?.close();
    },
  };
}
