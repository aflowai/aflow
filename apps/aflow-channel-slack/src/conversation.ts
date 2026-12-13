/**
 * A conversation with the Helmsman from Slack (Plan 327 D4).
 *
 * A direct message from the linked operator starts a Helmsman session. A reply
 * in that message's thread resumes the same session, so the thread stays one
 * conversation. The app watches only the sessions it started, and posts the
 * Helmsman's answer into the thread once the session pauses with it.
 *
 * - **A new message names its space, or is asked.** A message outside a
 *   thread that opens with `#slug`, `@slug` or a space's name and a colon goes
 *   to that space (`spaceAddress.ts`), and sets nothing for the next message.
 *   One that names none goes to the decision step (`spacePick.ts`), and so
 *   does a reply under a thread the app holds no record of. A sure pick
 *   starts there and says so with **Not this one**. Any other pick holds the
 *   message and asks which space it is for (`spaceQuestion.ts`). No current
 *   space and no home space stand in (Plan 350 D4). `spaces` alone lists the
 *   spaces the operator reaches.
 * - **A thread stays, and every thread has an exit.** A reply in a placed
 *   thread goes to the thread's space. One whose first word addresses another
 *   space the operator reaches goes nowhere until the operator taps **Start it
 *   in [Y]**, which posts it as a new message and starts it there
 *   (`threadExit.ts`, Plan 350 D7). The thread itself never moves.
 * - **A run's message owns its thread.** A reply under a message that
 *   `channel.message.send` posted stays in that run's space. It resumes the
 *   Helmsman conversation that sent the message when that session is paused
 *   on the operator. Otherwise it starts a Helmsman conversation in that space,
 *   whose first input carries the reply, the run's id and the message.
 * - **Every message names its space.** Each post into a thread that speaks for
 *   a space opens with the space's name in brackets, answers and notes
 *   included. A message with no thread yet has no space to name.
 *
 * - **The watch follows the turn.** It has no time limit. It posts each note
 *   the Helmsman writes during the turn as one message, and the answer when the
 *   turn ends, however long the turn takes. A pause on a child run is work in
 *   progress, so the thread hears once that the work runs. Only a pause that
 *   neither asks for a reply nor waits on a child run is said to need Aflow.
 *   A watch that sits on one such pause for an hour stops and says so, as
 *   does a watch whose session writes no new event for six hours. The
 *   thread is then `idle`, which pruning drops and a reply watches again.
 *   A read that keeps failing backs off, and after a run of failures the
 *   watch stops and says so. The thread is then `unread`, and a reply or a
 *   restart watches it again.
 * - **The operator's own posture.** The calls carry the owner's key, and the
 *   link must name the key's user. A start uses mode `api`, which the session
 *   route admits from a key, and a resume names the paused step the last
 *   `SessionPaused` named, as the resume route requires. Nothing is granted for
 *   the channel.
 * - **Once.** Each event is recorded before anything acts on it, and a
 *   redelivered one does nothing. The start and the resume carry the event id
 *   as their idempotency key too.
 * - **A late message asks first.** A message older than the threshold when it
 *   arrives is not sent. The app asks whether to run it, and a message run
 *   late tells the Helmsman when it was sent and that the operator chose to run
 *   it.
 * - **An unknown outcome is not sent again.** A start or a resume that may have
 *   reached Aflow says so, and asks the operator to check before sending again.
 *   A resume that may have landed is watched as one that did, so its answer is
 *   posted once if it comes.
 * - **One message per thread at a time.** A message claims its thread before it
 *   starts or resumes the conversation. Of two that arrive together, one is
 *   sent and the other is told the Helmsman is still answering.
 */
import type { AflowApi, ConversationEvent, ListedSpace, RouteRefusal } from './aflowApi.js';
import type { CardTap } from './cardActions.js';
import { escapeMrkdwn } from './cards.js';
import { SLACK_TEXT_LIMIT, SlackApiError, type SlackBlock, type SlackClient } from './slack.js';
import type { DirectMessage } from './socketMode.js';
import { slackMrkdwnWithin } from './slackMrkdwn.js';
import { opensWithMention, typedTextOf } from './slackText.js';
import {
  ENDED_NOTES,
  asksTheOperator,
  lastTurnEvent,
  newestTime,
  reachesRead,
  resumedPause,
  resumedSince,
  timeOf,
  waitsOnChildRun,
} from './turnEvents.js';
import {
  isSpacesCommand,
  parseSpaceAddress,
  spaceOnlyText,
  spacesListText,
  unknownSpaceText,
} from './spaceAddress.js';
import { SpaceNames, prefixedBlocks } from './spaceNames.js';
import {
  NO_OTHER_SPACE,
  PICK_CLOSED,
  PICK_MOVE_ACTION,
  MOVE_QUESTION,
  moveQuestionBlocks,
  movedNote,
  pickLine,
  pickRecordOf,
  pickSpace,
  pickTapOf,
  pickedAnswerBlocks,
} from './spacePick.js';
import {
  PLACE_ALREADY_DECIDED,
  PLACE_BUSY,
  PLACE_DISCARD_ACTION,
  PLACE_UNREACHABLE,
  THREAD_PLACED,
  discardedNote,
  isPlaceAction,
  placedNote,
  spaceQuestionBlocks,
  spaceQuestionText,
} from './spaceQuestion.js';
import type {
  ChannelStore,
  InboundOutcome,
  InboundRecord,
  ThreadPick,
  ThreadRecord,
} from './store.js';
import {
  EXIT_ALREADY_DECIDED,
  EXIT_BUSY,
  EXIT_NOT_POSTED,
  EXIT_UNREACHABLE,
  EXIT_UNREAD,
  exitMessageText,
  exitQuestionBlocks,
  exitQuestionText,
  exitedNote,
  isExitAction,
} from './threadExit.js';

/** Where a reply in a placed thread goes: its thread, or out of it once the operator taps. */
type ReplyRoute =
  | { kind: 'stay' }
  | { kind: 'exit'; stays: string; target: ListedSpace; rest: string }
  | { kind: 'unread' };

/**
 * True when a reply may open with an address. Only those read the spaces, so
 * an ordinary reply costs no extra call.
 */
function mayAddress(text: string): boolean {
  return /^\s*[#@]\S/.test(text) || text.includes(':');
}

/** A thread that continues a Helmsman session, which a watch, a resume and a read need. */
type ConversationThread = ThreadRecord & { sessionId: string };

function hasSession(thread: ThreadRecord): thread is ConversationThread {
  return thread.sessionId !== null;
}

/** True for a message sent outside any thread, which opens a thread of its own. */
function opensThread(record: InboundRecord): boolean {
  return record.threadTs === record.ts;
}

/** Plan 327 §8: ten minutes for P2, measured from the `inbound` record. */
export const LATE_THRESHOLD_MS = 10 * 60 * 1000;
export const LATE_RUN_ACTION = 'late:run';
export const LATE_DISCARD_ACTION = 'late:discard';

export const LATE_QUESTION = 'This arrived late. Run it now?';

export const LATE_ALREADY_DECIDED = 'This late message was already run or discarded.';

export const LATE_BUSY = 'This late message is on its way. Wait for the question to change.';

export const STILL_ANSWERING =
  'The Helmsman is still answering in this thread, so this message was not sent. Send it again once the answer is here.';

export const CONVERSATION_ENDED =
  'This conversation has ended, so this message was not sent. Send a new direct message to start another.';

export const WAITS_AT_AFLOW =
  'The Helmsman waits on something that needs you at Aflow before it answers. Open the conversation there.';

export const WORK_RUNNING =
  'The Helmsman has started work that runs at Aflow. Its answer comes into this thread when it is ready.';

export const CONVERSATION_GONE =
  'This conversation is no longer at Aflow. Send a new direct message to start another.';

export const WATCH_IDLE =
  'The Helmsman has waited an hour on something that needs you at Aflow, so this thread stopped waiting for the answer. Reply here to look again, or open the conversation at Aflow.';

export const WATCH_STOPPED =
  'Aflow could not be read for several minutes, so this thread stopped waiting for the answer. Reply here to look again, or open the conversation at Aflow.';

export const WATCH_QUIET =
  'Nothing new has happened in the conversation at Aflow for six hours, so this thread stopped waiting for the answer. Reply here to look again, or open the conversation at Aflow.';

export const NOTES_SKIPPED =
  'The Helmsman wrote more notes than this thread could read, so some are not here. Read them in the conversation at Aflow.';

export const LOOKING_AGAIN =
  'This was not sent. The thread looks at the conversation at Aflow again, and the answer comes here when it is ready. Send this again after it.';

export const NOT_SENT = 'This did not reach Aflow, so the Helmsman did not get it:';

export const MAYBE_SENT = 'This may or may not have reached the Helmsman:';

export const CHECK_AT_AFLOW =
  'Open the conversation at Aflow and check it before you send this again.';

export const MOVED_ON =
  'The conversation moved on at Aflow, so this was not sent. Send it again to continue from there.';

export const ANSWER_NOT_POSTED =
  'The Helmsman answered, but Slack refused to post the answer here. Read it in the conversation at Aflow. A reply here continues it.';

export const NOT_THE_KEY_OWNER =
  'The Slack account linked here is linked to another Aflow user than the one this app acts for, so nothing was sent. Run `yarn channel:slack setup` and link again.';

export const NO_TEXT = 'This message holds no text, so nothing was sent to the Helmsman.';

export const WAITS_FOR_REPLY = 'The Helmsman waits for your reply.';

const CUT_NOTE = '… The full answer is in the conversation at Aflow.';
const WATCH_POLL_MS = 2_000;
/** The longest wait between two reads that failed. */
const WATCH_BACKOFF_LIMIT_MS = 60_000;
/** Failed reads in a row, about six minutes at the default poll, before the watch stops. */
export const WATCH_READ_FAILURE_LIMIT = 10;
/**
 * How long a watch stays on one pause that needs the operator at Aflow. Such a
 * pause may never be resolved, and each watch reads Aflow every two seconds.
 */
export const WATCH_IDLE_LIMIT_MS = 60 * 60 * 1000;
/**
 * How long a watch stays on a session that writes no new event. A turn that
 * runs writes its steps, and one that has stalled may never pause or end.
 */
export const WATCH_QUIET_LIMIT_MS = 6 * 60 * 60 * 1000;
/** Pages of events one read holds at most when it pages back to what the thread has read. */
export const WATCH_PAGE_LIMIT = 20;

export type WatchOutcome = 'answered' | 'ended' | 'stopped' | 'idle' | 'already_watching';

export interface ConversationResult {
  outcome:
    | InboundOutcome
    | 'duplicate'
    | 'ignored'
    | 'busy_tap'
    | 'already_decided'
    | 'move_offered'
    | 'moved';
  /** The watch for the Helmsman's answer, when one started. */
  watching?: Promise<WatchOutcome>;
}

interface ConverseResult extends ConversationResult {
  outcome: InboundOutcome;
}

interface ConverseOptions {
  ranLateAt?: Date;
  opensWithMention?: boolean;
}

export interface ConversationDeps {
  store: ChannelStore;
  slack: SlackClient;
  api: AflowApi;
  /** The key's user. A conversation runs only when the link names the same one. */
  aflowUserId: string;
  /** Shared with the send handler, so one name read serves both. */
  spaceNames?: SpaceNames;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
}

/** A Slack timestamp, `seconds.micros`, in milliseconds. */
export function slackTsMs(ts: string): number | undefined {
  const seconds = Number(ts);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : undefined;
}

function minutesOf(ms: number): number {
  return Math.max(1, Math.round(ms / 60_000));
}

/** What a message run late carries, so the Helmsman reads its age before acting on it. */
export function lateText(text: string, record: InboundRecord, ranAt: Date): string {
  const waited = minutesOf(ranAt.getTime() - Date.parse(record.sentAt));
  return (
    `${text}\n\n(Sent from Slack at ${record.sentAt}. It reached Aflow late, and the operator ` +
    `chose to run it ${String(waited)} minutes after sending it.)`
  );
}

/**
 * What a reply under a run's message carries when it starts a conversation, so
 * the Helmsman reads which run spoke and what it said.
 */
export function postedReplyText(reply: string, thread: ThreadRecord): string {
  const run = thread.runId === null ? 'a run' : `run ${thread.runId}`;
  const message = thread.postedText === null ? '' : ` That message read:\n\n${thread.postedText}`;
  return (
    `${reply}\n\n(The operator wrote this in Slack, as a reply to a message ${run} sent them.` +
    `${message})`
  );
}

/**
 * The answer as mrkdwn after `prefix`, cut to Slack's limit. The cut leaves no
 * span open and closes a code block it ends inside, so the cut note reads as
 * plain text.
 */
export function relayed(answer: string, prefix = ''): string {
  return `${prefix}${slackMrkdwnWithin(answer, SLACK_TEXT_LIMIT - prefix.length, CUT_NOTE)}`;
}

function lateBlocks(record: InboundRecord): SlackBlock[] {
  const minutes = minutesOf(record.ageMs);
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `${LATE_QUESTION} It was sent ${String(minutes)} minutes before it reached the app.`,
      },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          action_id: LATE_RUN_ACTION,
          text: { type: 'plain_text', text: 'Run it now' },
          style: 'primary',
        },
        {
          type: 'button',
          action_id: LATE_DISCARD_ACTION,
          text: { type: 'plain_text', text: 'Discard' },
        },
      ],
    },
  ];
}

function refusalText(answer: RouteRefusal): string {
  const message = escapeMrkdwn(answer.message);
  if (answer.retryable && answer.outcomeUnknown) {
    return `${MAYBE_SENT} ${message} ${CHECK_AT_AFLOW}`;
  }
  if (answer.retryable) return `${NOT_SENT} ${message} Send it again.`;
  return `Aflow refused this message: ${message}`;
}

function refusalOutcome(answer: RouteRefusal): InboundOutcome {
  if (!answer.retryable) return 'refused';
  return answer.outcomeUnknown ? 'outcome_unknown' : 'not_sent';
}

/** True when Slack answered a refusal, so the post provably put nothing in the thread. */
function postedNothing(error: unknown): error is SlackApiError {
  return error instanceof SlackApiError && !error.outcomeUnknown;
}

/** A pick that no longer moves, which keeps no text. */
function closedPick({ eventId, shown, described }: ThreadPick): ThreadPick {
  return { eventId, open: false, shown, described };
}

/** What a reply finds at Aflow: a pause it may resume, an ended session, or neither. */
type OpenTurn = { kind: 'pause'; step: string } | { kind: 'ended' } | { kind: 'none' };

export class Conversations {
  /** The running watch of each thread, so only that watch gives the thread up. */
  private readonly watching = new Map<string, symbol>();
  private readonly spaceNames: SpaceNames;

  constructor(private readonly deps: ConversationDeps) {
    this.spaceNames = deps.spaceNames ?? new SpaceNames(deps.api);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** `[name] ` for the space the thread speaks for, or nothing for a thread the store has not met. */
  private async prefixAt(channel: string, threadTs: string): Promise<string> {
    const thread = this.deps.store.threadAt(channel, threadTs);
    return thread === undefined ? '' : this.spaceNames.prefix(thread.spaceId);
  }

  /** Posts `text` into the thread as it is, for a text that already holds its prefix. */
  private post(channel: string, threadTs: string, text: string, blocks?: SlackBlock[]) {
    return this.deps.slack.postMessage(channel, text, {
      threadTs,
      ...(blocks === undefined ? {} : { blocks }),
    });
  }

  /** Posts a notice into the thread, opened by the name of the space the thread speaks for. */
  private async say(channel: string, threadTs: string, text: string, blocks?: SlackBlock[]) {
    const prefix = await this.prefixAt(channel, threadTs);
    return this.post(
      channel,
      threadTs,
      `${prefix}${text}`,
      blocks === undefined ? undefined : prefixedBlocks(prefix, blocks),
    );
  }

  /**
   * Records a message from the operator before anything acts on it. Undefined
   * for an event already recorded, which then does nothing.
   */
  receive(message: DirectMessage): InboundRecord | undefined {
    const arrived = this.now();
    const sentMs = slackTsMs(message.ts) ?? arrived.getTime();
    const record: InboundRecord = {
      eventId: message.eventId,
      channel: message.channel,
      ts: message.ts,
      threadTs: message.threadTs ?? message.ts,
      sentAt: new Date(sentMs).toISOString(),
      arrivedAt: arrived.toISOString(),
      ageMs: Math.max(0, arrived.getTime() - sentMs),
      outcome: 'received',
    };
    return this.deps.store.claimInbound(record, arrived) ? record : undefined;
  }

  /** A recorded message that is not a reply to a card: held when late, else sent. */
  async answer(record: InboundRecord, wireText: string): Promise<ConversationResult> {
    const text = typedTextOf(wireText).trim();
    if (text === '') {
      await this.say(record.channel, record.threadTs, NO_TEXT);
      this.deps.store.settleInbound(record, { outcome: 'refused' });
      return { outcome: 'refused' };
    }
    // A list runs nothing, so it is answered however late it comes.
    const listing = opensThread(record) && isSpacesCommand(text);
    const mention = opensWithMention(wireText);
    if (record.ageMs > LATE_THRESHOLD_MS && !listing) {
      // A late message that names no space gets one question, which says it is late.
      const unplaced = await this.unplacedSpaces(record, text, mention);
      if (unplaced !== undefined) return { outcome: await this.askSpace(record, text, unplaced) };
      // A late reply that addresses another space gets one question too.
      const route = await this.replyRoute(record, text, mention);
      if (route.kind === 'exit' && route.rest !== '') {
        return { outcome: await this.askExit(record, route) };
      }
      const question = await this.say(
        record.channel,
        record.threadTs,
        LATE_QUESTION,
        lateBlocks(record),
      );
      this.deps.store.settleInbound(record, {
        outcome: 'held_late',
        promptTs: question.ts,
        heldText: text,
        ...(mention ? { opensWithMention: true as const } : {}),
      });
      return { outcome: 'held_late' };
    }
    const result = await this.converse(record, text, { opensWithMention: mention });
    // A held message keeps the text its question settled with.
    if (result.outcome !== 'held_unplaced' && result.outcome !== 'held_exit') {
      this.deps.store.settleInbound(record, { outcome: result.outcome });
    }
    return result;
  }

  /** True when the tap is on a held message's question, which `answerQuestionTap` answers. */
  isHeldQuestion(tap: CardTap): boolean {
    return this.deps.store.inboundAtPrompt(tap.channel, tap.messageTs) !== undefined;
  }

  /** A tap on a held message's question: the late, the space or the exit question. */
  answerQuestionTap(tap: CardTap): Promise<ConversationResult> {
    if (isPlaceAction(tap.actionId)) return this.answerPlaceTap(tap);
    if (isExitAction(tap.actionId)) return this.answerExitTap(tap);
    return this.answerLateTap(tap);
  }

  /**
   * Where a reply in a placed thread goes. It leaves only when its first word
   * addresses a reachable space other than the thread's. An address the
   * operator does not reach, or the thread's own space, stays text. A reply
   * that may address a space while the spaces cannot be read is `unread`, so
   * it is not sent to the thread's space unseen.
   */
  private async replyRoute(
    record: InboundRecord,
    text: string,
    mention: boolean,
  ): Promise<ReplyRoute> {
    if (opensThread(record) || mention || !mayAddress(text)) return { kind: 'stay' };
    const thread = this.deps.store.threadAt(record.channel, record.threadTs);
    if (thread === undefined) return { kind: 'stay' };
    const listed = await this.deps.api.spaces();
    if (!listed.ok) return { kind: 'unread' };
    const address = parseSpaceAddress(text, listed.spaces);
    if (address.kind !== 'space' || address.space.id === thread.spaceId) return { kind: 'stay' };
    const stays = listed.spaces.find((space) => space.id === thread.spaceId)?.name;
    return {
      kind: 'exit',
      stays: stays ?? thread.spaceId,
      target: address.space,
      rest: address.rest,
    };
  }

  /**
   * Holds a reply that addresses another space, and asks in its thread
   * whether to start it there. The thread's own record is left as it is.
   */
  private async askExit(
    record: InboundRecord,
    route: Extract<ReplyRoute, { kind: 'exit' }>,
  ): Promise<'held_exit'> {
    const late = record.ageMs > LATE_THRESHOLD_MS ? minutesOf(record.ageMs) : undefined;
    const question = await this.say(
      record.channel,
      record.threadTs,
      exitQuestionText(route.stays, route.target, late),
      exitQuestionBlocks(route.stays, route.target, late),
    );
    this.deps.store.settleInbound(record, {
      outcome: 'held_exit',
      promptTs: question.ts,
      heldText: route.rest,
    });
    return 'held_exit';
  }

  /**
   * **Start it in [Y]** on the exit question. The space is checked against
   * the spaces the operator reaches now. The tap posts the held reply as a new
   * message in the channel, and starts the conversation in that space under
   * it. The reply's own thread keeps its space and its session. A post or a
   * start that fails keeps the reply held for a second tap.
   */
  private async answerExitTap(tap: CardTap): Promise<ConversationResult> {
    const { store, api, slack } = this.deps;
    const record = store.inboundAtPrompt(tap.channel, tap.messageTs);
    if (record === undefined || store.link()?.slackUserId !== tap.slackUserId) {
      return { outcome: 'ignored' };
    }
    const say = (line: string) => this.say(record.channel, record.threadTs, line);
    if (record.outcome !== 'held_exit') {
      await say(EXIT_ALREADY_DECIDED);
      return { outcome: 'already_decided' };
    }
    if (!store.claimHeld(record)) {
      await say(EXIT_BUSY);
      return { outcome: 'busy_tap' };
    }
    try {
      if (store.link()?.aflowUserId !== this.deps.aflowUserId) {
        await say(NOT_THE_KEY_OWNER);
        return { outcome: 'refused' };
      }
      const listed = await api.spaces();
      if (!listed.ok) {
        await say(refusalText(listed));
        return { outcome: refusalOutcome(listed) };
      }
      const space = listed.spaces.find((entry) => entry.reachable && entry.id === tap.value);
      if (space === undefined) {
        await say(EXIT_UNREACHABLE);
        return { outcome: 'ignored' };
      }
      const at = this.now();
      const held = record.heldText ?? '';
      const prefix = await this.spaceNames.prefix(space.id);
      let posted: { ts: string };
      try {
        posted = await slack.postMessage(
          record.channel,
          exitMessageText(prefix, tap.slackUserId, held),
        );
      } catch (error) {
        if (!postedNothing(error)) throw error;
        await say(EXIT_NOT_POSTED);
        return { outcome: 'not_sent' };
      }
      const opened = { channel: record.channel, threadTs: posted.ts };
      store.claimThread(opened.channel, opened.threadTs);
      try {
        const text = record.ageMs > LATE_THRESHOLD_MS ? lateText(held, record, at) : held;
        const key = `slack-event:${record.eventId}:exit:${space.id}`;
        const result = await this.startIn(opened, space.id, text, key);
        if (result.outcome !== 'started') return result;
        store.settleInbound(record, { outcome: 'exited', decidedAt: at.toISOString() });
        const note = `${await this.prefixAt(record.channel, record.threadTs)}${exitedNote(space, tap.slackUserId)}`;
        await slack.updateMessage(tap.channel, tap.messageTs, note, [
          { type: 'context', elements: [{ type: 'mrkdwn', text: note }] },
        ]);
        return { ...result, outcome: 'exited' };
      } finally {
        store.releaseThread(opened.channel, opened.threadTs);
      }
    } finally {
      store.releaseHeld(record);
    }
  }

  /**
   * **Not this one** on a picked thread's first answer, and the select it
   * opens (Plan 350 D4). The button offers the other spaces the operator
   * reaches. A choice cancels the thread's session, records the thread in
   * that space and starts the same message there. A pick the operator has
   * replied to, or moved once, stays.
   */
  async answerPickTap(tap: CardTap): Promise<ConversationResult> {
    const { store, api } = this.deps;
    const chosen = pickTapOf(tap.value);
    const thread = store.threadAt(tap.channel, chosen.threadTs);
    if (thread === undefined || store.link()?.slackUserId !== tap.slackUserId) {
      return { outcome: 'ignored' };
    }
    const say = (line: string) => this.say(thread.channel, thread.threadTs, line);
    const pick = thread.pick;
    if (pick?.open !== true || pick.text === undefined || !hasSession(thread)) {
      await say(PICK_CLOSED);
      return { outcome: 'already_decided' };
    }
    if (store.link()?.aflowUserId !== this.deps.aflowUserId) {
      await say(NOT_THE_KEY_OWNER);
      return { outcome: 'refused' };
    }
    const listed = await api.spaces();
    if (!listed.ok) {
      await say(refusalText(listed));
      return { outcome: refusalOutcome(listed) };
    }
    const others = listed.spaces.filter((s) => s.reachable && s.id !== thread.spaceId);
    if (tap.actionId !== PICK_MOVE_ACTION || chosen.spaceId === undefined) {
      if (others.length === 0) await say(NO_OTHER_SPACE);
      else {
        const blocks = moveQuestionBlocks(others, thread.threadTs);
        await this.say(thread.channel, thread.threadTs, MOVE_QUESTION, blocks);
      }
      return { outcome: 'move_offered' };
    }
    const target = others.find((space) => space.id === chosen.spaceId);
    if (target === undefined) {
      await say(PLACE_UNREACHABLE);
      return { outcome: 'ignored' };
    }
    if (thread.status === 'answering' || !store.claimThread(thread.channel, thread.threadTs)) {
      await say(STILL_ANSWERING);
      return { outcome: 'busy' };
    }
    try {
      const from = listed.spaces.find((space) => space.id === thread.spaceId)?.name;
      const cancelled = await api.cancelSession(thread.spaceId, thread.sessionId);
      const key = `slack-event:${pick.eventId}:space:${target.id}`;
      const started = cancelled.ok
        ? await api.startConversation(target.id, pick.text, key)
        : cancelled;
      if (!started.ok) {
        await say(refusalText(started));
        return { outcome: refusalOutcome(started) };
      }
      store.updateThread(
        thread,
        {
          spaceId: target.id,
          sessionId: started.sessionId,
          status: 'answering',
          pausedStepExecutionId: null,
          relayedStepExecutionId: null,
          resumedStepExecutionId: null,
          notesAfter: null,
          pick: closedPick({ ...pick, shown: true }),
        },
        this.now(),
      );
      const record = store.inboundOf(pick.eventId);
      if (record?.pick !== undefined) {
        store.settleInbound(record, {
          outcome: record.outcome,
          pick: { ...record.pick, notThisOne: target.id },
        });
      }
      const note = movedNote(from ?? thread.spaceId, target, tap.slackUserId);
      await this.deps.slack.updateMessage(tap.channel, tap.messageTs, note, [
        { type: 'context', elements: [{ type: 'mrkdwn', text: note }] },
      ]);
      return { outcome: 'moved', watching: this.watch(thread) };
    } finally {
      store.releaseThread(thread.channel, thread.threadTs);
    }
  }

  /**
   * The spaces the operator reaches, when the message would start a thread and
   * names no space. Undefined when it names one, when its thread is placed, or
   * when the spaces cannot be read, so the late question asks as before.
   */
  private async unplacedSpaces(
    record: InboundRecord,
    text: string,
    mention: boolean,
  ): Promise<ListedSpace[] | undefined> {
    if (this.deps.store.threadAt(record.channel, record.threadTs) !== undefined) return undefined;
    const listed = await this.deps.api.spaces();
    if (!listed.ok) return undefined;
    const address = opensThread(record)
      ? parseSpaceAddress(text, listed.spaces, { opensWithMention: mention })
      : { kind: 'none' as const };
    return address.kind === 'none' ? listed.spaces : undefined;
  }

  /**
   * Holds a message that names no space, and asks which space it is for. The
   * question says how late a late message arrived, and the message carries
   * its late line when it runs.
   */
  private async askSpace(
    record: InboundRecord,
    text: string,
    spaces: readonly ListedSpace[],
    pick?: InboundRecord['pick'],
  ): Promise<'held_unplaced'> {
    const late = record.ageMs > LATE_THRESHOLD_MS ? minutesOf(record.ageMs) : undefined;
    const question = await this.say(
      record.channel,
      record.threadTs,
      spaceQuestionText(late),
      spaceQuestionBlocks(spaces, late),
    );
    this.deps.store.settleInbound(record, {
      outcome: 'held_unplaced',
      promptTs: question.ts,
      heldText: text,
      ...(pick === undefined ? {} : { pick }),
    });
    return 'held_unplaced';
  }

  /** Edits a held message's question to say what the operator decided. */
  private async settleQuestion(tap: CardTap, question: string, note: string): Promise<void> {
    await this.deps.slack.updateMessage(tap.channel, tap.messageTs, note, [
      { type: 'context', elements: [{ type: 'mrkdwn', text: `${question} ${note}` }] },
    ]);
  }

  /**
   * A space or **Discard** on the space question. The space is checked against
   * the spaces the operator reaches now. A start that fails keeps the message
   * held for a second tap. The idempotency key names the space, because the
   * session route's claim does not: a tap on another space after a start that
   * may have landed must start there, not return the first space's session.
   */
  private async answerPlaceTap(tap: CardTap): Promise<ConversationResult> {
    const { store, api } = this.deps;
    const record = store.inboundAtPrompt(tap.channel, tap.messageTs);
    if (record === undefined || store.link()?.slackUserId !== tap.slackUserId) {
      return { outcome: 'ignored' };
    }
    const say = (line: string) => this.say(record.channel, record.threadTs, line);
    if (record.outcome !== 'held_unplaced') {
      await say(PLACE_ALREADY_DECIDED);
      return { outcome: 'already_decided' };
    }
    if (!store.claimHeld(record)) {
      await say(PLACE_BUSY);
      return { outcome: 'busy_tap' };
    }
    try {
      const at = this.now();
      const question = spaceQuestionText(
        record.ageMs > LATE_THRESHOLD_MS ? minutesOf(record.ageMs) : undefined,
      );
      if (tap.actionId === PLACE_DISCARD_ACTION) {
        store.settleInbound(record, { outcome: 'discarded', decidedAt: at.toISOString() });
        await this.settleQuestion(tap, question, discardedNote(tap.slackUserId));
        return { outcome: 'discarded' };
      }
      if (store.link()?.aflowUserId !== this.deps.aflowUserId) {
        await say(NOT_THE_KEY_OWNER);
        return { outcome: 'refused' };
      }
      const listed = await api.spaces();
      if (!listed.ok) {
        await say(refusalText(listed));
        return { outcome: refusalOutcome(listed) };
      }
      const space = listed.spaces.find((entry) => entry.reachable && entry.id === tap.value);
      if (space === undefined) {
        await say(PLACE_UNREACHABLE);
        return { outcome: 'ignored' };
      }
      if (store.threadAt(record.channel, record.threadTs) !== undefined) {
        store.settleInbound(record, { outcome: 'refused', decidedAt: at.toISOString() });
        await this.settleQuestion(tap, question, THREAD_PLACED);
        return { outcome: 'refused' };
      }
      if (!store.claimThread(record.channel, record.threadTs)) {
        await say(STILL_ANSWERING);
        return { outcome: 'busy' };
      }
      try {
        const held = record.heldText ?? '';
        const text = record.ageMs > LATE_THRESHOLD_MS ? lateText(held, record, at) : held;
        const key = `slack-event:${record.eventId}:space:${space.id}`;
        const result = await this.startIn(record, space.id, text, key);
        if (result.outcome !== 'started') return result;
        store.settleInbound(record, { outcome: 'placed', decidedAt: at.toISOString() });
        await this.settleQuestion(tap, question, placedNote(space, tap.slackUserId));
        return { ...result, outcome: 'placed' };
      } finally {
        store.releaseThread(record.channel, record.threadTs);
      }
    } finally {
      store.releaseHeld(record);
    }
  }

  /** **Run it now** or **Discard** on a late message's question. */
  private async answerLateTap(tap: CardTap): Promise<ConversationResult> {
    const { store, slack } = this.deps;
    const record = store.inboundAtPrompt(tap.channel, tap.messageTs);
    if (record === undefined || store.link()?.slackUserId !== tap.slackUserId) {
      return { outcome: 'ignored' };
    }
    if (record.outcome !== 'held_late') {
      await this.say(record.channel, record.threadTs, LATE_ALREADY_DECIDED);
      return { outcome: 'already_decided' };
    }
    if (tap.actionId !== LATE_RUN_ACTION && tap.actionId !== LATE_DISCARD_ACTION) {
      return { outcome: 'ignored' };
    }
    if (!store.claimHeld(record)) {
      await this.say(record.channel, record.threadTs, LATE_BUSY);
      return { outcome: 'busy_tap' };
    }
    try {
      const at = this.now();
      const text = record.heldText ?? '';
      const run = tap.actionId === LATE_RUN_ACTION;
      // The operator's choice is what §8 measures, so it stays the record's outcome.
      store.settleInbound(record, {
        outcome: run ? 'ran_late' : 'discarded',
        decidedAt: at.toISOString(),
      });
      const note = run
        ? `Run at the request of <@${tap.slackUserId}>.`
        : `Discarded by <@${tap.slackUserId}>. Nothing was sent to the Helmsman.`;
      const prefix = await this.prefixAt(record.channel, record.threadTs);
      await slack.updateMessage(record.channel, tap.messageTs, `${prefix}${note}`, [
        {
          type: 'context',
          elements: [{ type: 'mrkdwn', text: `${prefix}${LATE_QUESTION} ${note}` }],
        },
      ]);
      if (!run) return { outcome: 'discarded' };
      const result = await this.converse(record, text, {
        ranLateAt: at,
        opensWithMention: record.opensWithMention === true,
      });
      return { ...result, outcome: 'ran_late' };
    } finally {
      store.releaseHeld(record);
    }
  }

  /**
   * Starts the conversation for the record's thread, or continues it.
   * `ranLateAt` is when the operator chose to run a late message, which the
   * text then carries after any space it names. `opensWithMention` is true
   * when Slack sent the first word as a mention, which names no space.
   */
  private async converse(
    record: InboundRecord,
    typed: string,
    { ranLateAt, opensWithMention: mention = false }: ConverseOptions,
  ): Promise<ConverseResult> {
    const { store } = this.deps;
    const say = (line: string) => this.say(record.channel, record.threadTs, line);
    if (store.link()?.aflowUserId !== this.deps.aflowUserId) {
      await say(NOT_THE_KEY_OWNER);
      return { outcome: 'refused' };
    }
    const sent = (line: string) =>
      ranLateAt === undefined ? line : lateText(line, record, ranLateAt);
    if (opensThread(record) && isSpacesCommand(typed)) return this.listSpaces(record);
    const route = await this.replyRoute(record, typed, mention);
    if (route.kind === 'unread') {
      await say(EXIT_UNREAD);
      return { outcome: 'not_sent' };
    }
    if (route.kind === 'exit' && route.rest === '') {
      await say(spaceOnlyText(route.target));
      return { outcome: 'space_only' };
    }
    if (route.kind === 'exit') return { outcome: await this.askExit(record, route) };
    const text = sent(typed);
    const thread = store.threadAt(record.channel, record.threadTs);
    // The operator's first reply accepts the decision step's pick (Plan 350 D4).
    if (thread?.pick?.open === true && !opensThread(record)) {
      store.updateThread(thread, { pick: closedPick(thread.pick) }, this.now());
    }
    if (thread?.status === 'ended') {
      await say(CONVERSATION_ENDED);
      return { outcome: 'ended' };
    }
    const stopped = thread?.status === 'unread' || thread?.status === 'idle';
    if (
      thread !== undefined &&
      hasSession(thread) &&
      stopped &&
      store.claimThread(record.channel, record.threadTs)
    ) {
      // The reply is not sent, because the answer to the last message may be waiting unread.
      try {
        store.updateThread(thread, { status: 'answering' }, this.now());
        const watching = this.watch(thread);
        // Only a notice: the watch goes on, and the reply is settled, when the post fails.
        await say(LOOKING_AGAIN).catch(() => undefined);
        return { outcome: 'busy', watching };
      } finally {
        store.releaseThread(record.channel, record.threadTs);
      }
    }
    // One message at a time per thread, so two replies never resume one pause.
    if (thread?.status === 'answering' || !store.claimThread(record.channel, record.threadTs)) {
      await say(STILL_ANSWERING);
      return { outcome: 'busy' };
    }
    const key = `slack-event:${record.eventId}`;
    try {
      if (thread === undefined) return await this.start(record, typed, sent, key, mention);
      if (thread.status === 'posted' || !hasSession(thread)) {
        return await this.continuePosted(thread, text, key, say);
      }
      return await this.resume(thread, text, key, say);
    } finally {
      store.releaseThread(record.channel, record.threadTs);
    }
  }

  /**
   * The first reply under a run's message, for a reply that holds the thread's
   * claim. It resumes the Helmsman conversation that sent the message when
   * that session is paused on the operator now. A pause the session has since
   * resumed is not one: a message sent during a resumed turn follows it in the
   * events. Otherwise the reply starts a conversation in the thread's space,
   * which the thread then continues.
   */
  private async continuePosted(
    thread: ThreadRecord,
    text: string,
    key: string,
    say: (line: string) => Promise<unknown>,
  ): Promise<ConverseResult> {
    if (hasSession(thread)) {
      const turn = await this.openTurn(thread);
      if (turn.kind === 'pause') return this.resumeAt(thread, turn.step, text, key, say);
    }
    return this.startPosted(thread, text, key, say);
  }

  /** Starts a conversation in a posted thread's space, which the thread then continues. */
  private async startPosted(
    thread: ThreadRecord,
    text: string,
    key: string,
    say: (line: string) => Promise<unknown>,
  ): Promise<ConverseResult> {
    const started = await this.deps.api.startConversation(
      thread.spaceId,
      postedReplyText(text, thread),
      key,
    );
    if (!started.ok) {
      await say(refusalText(started));
      return { outcome: refusalOutcome(started) };
    }
    // The stored record itself, so the watch's updates land in the store.
    const conversation = Object.assign(thread, { sessionId: started.sessionId });
    this.deps.store.updateThread(
      conversation,
      {
        status: 'answering',
        pausedStepExecutionId: null,
        relayedStepExecutionId: null,
        resumedStepExecutionId: null,
        notesAfter: null,
      },
      this.now(),
    );
    return { outcome: 'started', watching: this.watch(conversation) };
  }

  /** Continues a waiting thread's conversation, for a reply that holds the thread's claim. */
  private async resume(
    thread: ConversationThread,
    text: string,
    key: string,
    say: (line: string) => Promise<unknown>,
  ): Promise<ConverseResult> {
    let step = thread.pausedStepExecutionId ?? undefined;
    if (step === undefined) {
      const turn = await this.openTurn(thread);
      if (turn.kind === 'ended') return this.ended(thread, say);
      if (turn.kind === 'pause') step = turn.step;
    }
    if (step === undefined) {
      await say(STILL_ANSWERING);
      return { outcome: 'busy' };
    }
    return this.resumeAt(thread, step, text, key, say);
  }

  /** Resumes the thread's session at the paused `step` with the operator's reply. */
  private async resumeAt(
    thread: ConversationThread,
    step: string,
    text: string,
    key: string,
    say: (line: string) => Promise<unknown>,
  ): Promise<ConverseResult> {
    const { store, api } = this.deps;
    const resumed = await api.resumeConversation(thread.spaceId, thread.sessionId, step, text, key);
    if (!resumed.ok && resumed.outcomeUnknown) {
      // The resume may have landed, so the thread watches for its answer as
      // for one that did, and never resumes this pause again. It is recorded
      // before the notice, so a restart watches it too.
      this.answering(thread, step);
      // Only a notice: the watch goes on when the post fails.
      await say(refusalText(resumed)).catch(() => undefined);
      return { outcome: 'outcome_unknown', watching: this.watch(thread) };
    }
    if (!resumed.ok) {
      // The next reply reads the pause again rather than trust this one. A 409
      // says the pause is closed, resumed outside this thread or moved on, so
      // the next reply skips it as one this thread resumed.
      store.updateThread(
        thread,
        {
          pausedStepExecutionId: null,
          ...(resumed.status === 409 ? { resumedStepExecutionId: step } : {}),
        },
        this.now(),
      );
      const posted = thread.status === 'posted';
      // The pause moved on between the read and the resume, so the reply starts a
      // conversation in the space rather than be dropped.
      // Its own key, because the refused resume already carried the event's.
      if (posted && resumed.status === 409) {
        return this.startPosted(thread, text, `${key}:start`, say);
      }
      // A run's message keeps its thread open, so the next reply starts a conversation there.
      if (!posted && !resumed.retryable && (await this.openTurn(thread)).kind === 'ended') {
        return this.ended(thread, say);
      }
      await say(resumed.status === 409 ? MOVED_ON : refusalText(resumed));
      return { outcome: refusalOutcome(resumed) };
    }
    this.answering(thread, step);
    return { outcome: 'continued', watching: this.watch(thread) };
  }

  /** Records that the Helmsman answers the reply to `step`, so a watch posts a later pause only. */
  private answering(thread: ThreadRecord, step: string): void {
    this.deps.store.updateThread(
      thread,
      {
        status: 'answering',
        pausedStepExecutionId: null,
        relayedStepExecutionId: step,
        resumedStepExecutionId: step,
      },
      this.now(),
    );
  }

  /** The reply to `spaces`: each space the operator reaches. */
  private async listSpaces(record: InboundRecord): Promise<ConverseResult> {
    const say = (line: string) => this.say(record.channel, record.threadTs, line);
    const listed = await this.deps.api.spaces();
    if (!listed.ok) {
      await say(refusalText(listed));
      return { outcome: refusalOutcome(listed) };
    }
    await say(spacesListText(listed.spaces));
    return { outcome: 'spaces_listed' };
  }

  /**
   * Starts the conversation for a thread this message holds the claim on, in
   * the space the message names. Only a message outside a thread may name
   * one, and one that names none is held and asked about. `sent` gives the
   * text the Helmsman reads from what follows the space's name. A message
   * that opens with a mention (`mention`) names none.
   */
  private async start(
    record: InboundRecord,
    typed: string,
    sent: (text: string) => string,
    key: string,
    mention: boolean,
  ): Promise<ConverseResult> {
    const say = (line: string) => this.say(record.channel, record.threadTs, line);
    const listed = await this.deps.api.spaces();
    if (!listed.ok) {
      await say(refusalText(listed));
      return { outcome: refusalOutcome(listed) };
    }
    const address = opensThread(record)
      ? parseSpaceAddress(typed, listed.spaces, { opensWithMention: mention })
      : { kind: 'none' as const };
    if (address.kind === 'unknown') {
      await say(unknownSpaceText(listed.spaces));
      return { outcome: 'space_unknown' };
    }
    if (address.kind === 'none') return this.pickOrAsk(record, typed, listed.spaces, sent, key);
    if (address.rest === '') {
      await say(spaceOnlyText(address.space));
      return { outcome: 'space_only' };
    }
    return this.startIn(record, address.space.id, sent(address.rest), key);
  }

  /**
   * A message that names no space (Plan 350 D4). One reachable space takes it
   * with no call. Otherwise the decision step picks, reading a reply's parent
   * too. A sure pick starts there. Any other pick asks, likeliest space first.
   */
  private async pickOrAsk(
    record: InboundRecord,
    typed: string,
    spaces: readonly ListedSpace[],
    sent: (text: string) => string,
    key: string,
  ): Promise<ConverseResult> {
    const reachable = spaces.filter((space) => space.reachable);
    const only = reachable.length === 1 ? reachable[0] : undefined;
    if (only !== undefined) return this.startIn(record, only.id, sent(typed), key);
    const parent = opensThread(record)
      ? undefined
      : await this.deps.slack.parentOf(record.channel, record.threadTs).catch(() => undefined);
    const evidence = parent?.text.trim() === '' ? undefined : parent?.text;
    const pick = await pickSpace(this.deps.api, typed, reachable, `${key}:pick`, evidence);
    if (pick.kind !== 'sure') {
      return { outcome: await this.askSpace(record, typed, pick.ranked, pickRecordOf(pick)) };
    }
    this.deps.store.settleInbound(record, { outcome: record.outcome, pick: pickRecordOf(pick) });
    const text = sent(typed);
    const described = pick.space.description !== undefined;
    const placed = { eventId: record.eventId, text, open: true, shown: false, described };
    return this.startIn(record, pick.space.id, text, key, placed);
  }

  /** Starts a conversation in `spaceId` for the thread at `record`, which the thread then continues. */
  private async startIn(
    record: Pick<InboundRecord, 'channel' | 'threadTs'>,
    spaceId: string,
    text: string,
    key: string,
    pick?: ThreadPick,
  ): Promise<ConverseResult> {
    const { store, api } = this.deps;
    const say = (line: string) => this.say(record.channel, record.threadTs, line);
    const started = await api.startConversation(spaceId, text, key);
    if (!started.ok) {
      await say(refusalText(started));
      return { outcome: refusalOutcome(started) };
    }
    const at = this.now().toISOString();
    const fresh: ConversationThread = {
      channel: record.channel,
      threadTs: record.threadTs,
      sessionId: started.sessionId,
      spaceId,
      runId: null,
      postedText: null,
      status: 'answering',
      pausedStepExecutionId: null,
      relayedStepExecutionId: null,
      resumedStepExecutionId: null,
      notesAfter: null,
      ...(pick === undefined ? {} : { pick }),
      startedAt: at,
      updatedAt: at,
    };
    store.addThread(fresh);
    return { outcome: 'started', watching: this.watch(fresh) };
  }

  /**
   * The session's newest turn, read when the thread does not hold the pause. A
   * pause the thread already resumed is not open: the Helmsman is still
   * answering it.
   */
  private async openTurn(thread: ConversationThread): Promise<OpenTurn> {
    const page = await this.deps.api.latestEvents(thread.spaceId, thread.sessionId);
    if (!page.ok) return { kind: 'none' };
    const last = lastTurnEvent(page.events);
    if (last === undefined) return { kind: 'none' };
    if (last.eventType !== 'SessionPaused') return { kind: 'ended' };
    const step = last.stepExecutionId;
    if (!asksTheOperator(last) || step === undefined || step === thread.resumedStepExecutionId) {
      return { kind: 'none' };
    }
    // The events name a pause until the next one, so a pause resumed at Aflow is not open.
    if (resumedSince(page.events, last)) return { kind: 'none' };
    return { kind: 'pause', step };
  }

  /** Records that the session ended at Aflow, and tells the thread. */
  private async ended(
    thread: ThreadRecord,
    say: (line: string) => Promise<unknown>,
  ): Promise<ConverseResult> {
    this.deps.store.updateThread(
      thread,
      { status: 'ended', pausedStepExecutionId: null },
      this.now(),
    );
    await say(CONVERSATION_ENDED);
    return { outcome: 'ended' };
  }

  /**
   * Watches every thread that was waiting on an answer when the app stopped,
   * and every thread whose watch stopped on reads that kept failing.
   */
  resumeWatching(): Array<Promise<WatchOutcome>> {
    return this.deps.store
      .threadsToWatch()
      .filter(hasSession)
      .map((thread) => {
        if (thread.status === 'unread') {
          this.deps.store.updateThread(thread, { status: 'answering' }, this.now());
        }
        return this.watch(thread);
      });
  }

  /**
   * Watches the thread's session until it pauses with the Helmsman's answer or
   * ends, and posts what it finds into the thread. It stops early when
   * `WATCH_READ_FAILURE_LIMIT` reads of the session's events fail in a row,
   * when one pause that needs the operator at Aflow lasts `WATCH_IDLE_LIMIT_MS`,
   * or when the session writes no new event for `WATCH_QUIET_LIMIT_MS`. One
   * watch per thread.
   */
  watch(thread: ConversationThread): Promise<WatchOutcome> {
    const key = `${thread.channel}:${thread.threadTs}`;
    if (this.watching.has(key)) return Promise.resolve('already_watching');
    const own = Symbol(key);
    this.watching.set(key, own);
    const release = () => {
      if (this.watching.get(key) === own) this.watching.delete(key);
    };
    return this.poll(thread, release)
      .catch((error: unknown) => {
        // A thread left answering refuses every reply until a restart watches it again.
        if (thread.status === 'answering') {
          this.deps.store.updateThread(
            thread,
            { status: 'waiting', pausedStepExecutionId: null },
            this.now(),
          );
        }
        throw error;
      })
      .finally(release);
  }

  /**
   * Follows the thread's session. `release` gives the thread up before a stop
   * records it as one a reply watches again, so that reply's watch can start.
   */
  private async poll(thread: ConversationThread, release: () => void): Promise<WatchOutcome> {
    const { store } = this.deps;
    const sleep =
      this.deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    const say = (line: string) => this.say(thread.channel, thread.threadTs, line);
    let toldWorking = false;
    let toldAboutAflow = false;
    let failedReads = 0;
    let idle: { step: string; pausedAt: string; since: number } | undefined;
    let quiet: { newest: number; since: number } | undefined;
    const pollMs = this.deps.pollMs ?? WATCH_POLL_MS;
    for (;;) {
      const page = await this.readTurn(thread);
      if (!page.ok && page.gone) {
        store.updateThread(thread, { status: 'ended', pausedStepExecutionId: null }, this.now());
        await say(CONVERSATION_GONE);
        return 'ended';
      }
      if (!page.ok) {
        failedReads += 1;
        if (failedReads >= WATCH_READ_FAILURE_LIMIT) {
          release();
          store.updateThread(thread, { status: 'unread', pausedStepExecutionId: null }, this.now());
          // Only a notice: a reply or a restart watches the thread again whether or not it posts.
          await say(WATCH_STOPPED).catch(() => undefined);
          return 'stopped';
        }
        await sleep(Math.min(pollMs * 2 ** failedReads, WATCH_BACKOFF_LIMIT_MS));
        continue;
      }
      failedReads = 0;
      const events = page.events;
      const last = lastTurnEvent(events);
      const ended = last === undefined ? undefined : ENDED_NOTES[last.eventType];
      const open =
        last?.stepExecutionId !== undefined &&
        last.stepExecutionId !== thread.relayedStepExecutionId;
      const answer = open && asksTheOperator(last) ? last : undefined;
      await this.relayNotes(thread, events, ended !== undefined ? last : answer, page.gap);
      if (ended !== undefined) {
        store.updateThread(thread, { status: 'ended', pausedStepExecutionId: null }, this.now());
        await say(ended);
        return 'ended';
      }
      if (answer?.stepExecutionId !== undefined) {
        const step = answer.stepExecutionId;
        const pick = thread.pick?.shown === false ? thread.pick : undefined;
        // Recorded before it is posted, so a restart never posts one answer twice.
        store.updateThread(
          thread,
          {
            status: 'waiting',
            pausedStepExecutionId: step,
            relayedStepExecutionId: step,
            notesAfter: answer.timestamp,
            ...(pick === undefined ? {} : { pick: { ...pick, shown: true } }),
          },
          this.now(),
        );
        const reply = answer.agentResponse ?? WAITS_FOR_REPLY;
        const prefix = await this.spaceNames.prefix(thread.spaceId);
        // The decision step's first answer says what it picked, and offers the undo.
        const line = pick === undefined ? '' : `${pickLine(prefix, pick.described)}\n`;
        const blocks =
          pick === undefined
            ? undefined
            : pickedAnswerBlocks(prefix, line.trim(), reply, thread.threadTs);
        await this.relay(thread, relayed(reply, `${prefix}${line}`), sleep, blocks);
        return 'answered';
      }
      // Each notice is only a notice: the watch goes on to relay the answer when its post fails.
      const atAflow = open && !waitsOnChildRun(last) ? last.stepExecutionId : undefined;
      if (open && atAflow === undefined && !toldWorking) {
        toldWorking = true;
        await say(WORK_RUNNING).catch(() => undefined);
      } else if (atAflow !== undefined && !toldAboutAflow) {
        toldAboutAflow = true;
        await say(WAITS_AT_AFLOW).catch(() => undefined);
      }
      // The events name the pause until the next one, so a resume ends the wait on it.
      const waiting =
        open && atAflow !== undefined && !resumedSince(events, last)
          ? { step: atAflow, pausedAt: last.timestamp }
          : undefined;
      const at = this.now().getTime();
      const newest = newestTime(events);
      let stop: string | undefined;
      if (waiting === undefined) {
        idle = undefined;
      } else if (idle?.step !== waiting.step || idle.pausedAt !== waiting.pausedAt) {
        idle = { ...waiting, since: at };
      } else if (at - idle.since >= WATCH_IDLE_LIMIT_MS) {
        stop = WATCH_IDLE;
      }
      if (quiet === undefined || newest > quiet.newest) {
        quiet = { newest, since: at };
      } else if (stop === undefined && at - quiet.since >= WATCH_QUIET_LIMIT_MS) {
        stop = WATCH_QUIET;
      }
      if (stop !== undefined) {
        release();
        store.updateThread(thread, { status: 'idle', pausedStepExecutionId: null }, this.now());
        // Only a notice: a reply watches the thread again whether or not it posts.
        await say(stop).catch(() => undefined);
        return 'idle';
      }
      await sleep(pollMs);
    }
  }

  /**
   * The session's newest events, paged back until they reach what the thread
   * has read: its `notesAfter`, or the pause it resumed. `gap` is true when
   * they do not reach it within `WATCH_PAGE_LIMIT` pages, so notes between the
   * two may be missing. An older page that cannot be read fails the whole
   * read, so the next read pages back over the same notes. `gone` is true when
   * the newest page answers `404`.
   */
  private async readTurn(
    thread: ConversationThread,
  ): Promise<
    { ok: true; events: ConversationEvent[]; gap: boolean } | { ok: false; gone: boolean }
  > {
    const { api } = this.deps;
    const newest = await api.latestEvents(thread.spaceId, thread.sessionId);
    if (!newest.ok) return { ok: false, gone: newest.status === 404 };
    let events = newest.events;
    let older = newest.olderCursor;
    for (let pages = 1; older !== undefined && !reachesRead(thread, events); pages += 1) {
      if (pages >= WATCH_PAGE_LIMIT) return { ok: true, events, gap: true };
      const page = await api.latestEvents(thread.spaceId, thread.sessionId, older);
      // The newest page answered, so the next read of it says whether the session is gone.
      if (!page.ok) return { ok: false, gone: false };
      events = [...page.events, ...events];
      older = page.olderCursor;
    }
    return { ok: true, events, gap: false };
  }

  /**
   * Posts each note the Helmsman wrote in this turn that the thread has not
   * heard, oldest first, one message per note. A note belongs to the turn when
   * it is later than the pause the thread resumed and no later than `closing`,
   * the event that ends the turn, when one has come. Each is recorded before it
   * is posted, so a restart never posts one note twice. A `gap` is said first,
   * and the thread's `notesAfter` then moves to the newest event read, so the
   * next read starts from there.
   */
  private async relayNotes(
    thread: ConversationThread,
    events: readonly ConversationEvent[],
    closing: ConversationEvent | undefined,
    gap: boolean,
  ): Promise<void> {
    const say = (line: string) => this.say(thread.channel, thread.threadTs, line);
    const prefix = await this.spaceNames.prefix(thread.spaceId);
    const resumed = resumedPause(thread, events);
    const after = Math.max(timeOf(thread.notesAfter), timeOf(resumed?.timestamp));
    const until = closing === undefined ? Number.POSITIVE_INFINITY : timeOf(closing.timestamp);
    const notes = events
      .filter((event) => {
        const at = timeOf(event.timestamp);
        return event.note !== undefined && at > after && at <= until;
      })
      .sort((a, b) => timeOf(a.timestamp) - timeOf(b.timestamp));
    // Only a notice: the notes and the answer still come when its post fails.
    if (gap) await say(NOTES_SKIPPED).catch(() => undefined);
    for (const event of notes) {
      this.deps.store.updateThread(thread, { notesAfter: event.timestamp }, this.now());
      // Only a note: the answer still comes when its post fails.
      await this.post(thread.channel, thread.threadTs, relayed(event.note ?? '', prefix)).catch(
        () => undefined,
      );
    }
    const read = events
      .filter((event) => timeOf(event.timestamp) <= until)
      .reduce<string | undefined>(
        (newest, event) =>
          newest === undefined || timeOf(event.timestamp) > timeOf(newest)
            ? event.timestamp
            : newest,
        undefined,
      );
    if (read !== undefined && timeOf(read) > Math.max(after, timeOf(thread.notesAfter))) {
      this.deps.store.updateThread(thread, { notesAfter: read }, this.now());
    }
  }

  /**
   * Posts the answer, which already holds its prefix, into the thread. A post
   * Slack refused put nothing there, so the answer is posted once more when
   * Slack named the refusal retryable, and the thread is told it was not posted
   * when that fails too. A post that may have landed is never repeated.
   */
  private async relay(
    thread: ConversationThread,
    text: string,
    sleep: (ms: number) => Promise<void>,
    blocks?: SlackBlock[],
  ): Promise<void> {
    const say = (line: string) => this.say(thread.channel, thread.threadTs, line);
    try {
      await this.post(thread.channel, thread.threadTs, text, blocks);
      return;
    } catch (error) {
      if (!postedNothing(error)) throw error;
      if (!error.retryable) {
        await say(ANSWER_NOT_POSTED);
        return;
      }
    }
    await sleep(this.deps.pollMs ?? WATCH_POLL_MS);
    try {
      await this.post(thread.channel, thread.threadTs, text, blocks);
    } catch (error) {
      if (!postedNothing(error)) throw error;
      await say(ANSWER_NOT_POSTED);
    }
  }
}
