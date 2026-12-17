/**
 * Plan 327 D4 and §6, P2: a message from the linked operator reaches the
 * Helmsman and the answer comes back in its thread. A reply in that thread
 * continues the same session. A redelivered event is handled once, a late
 * message asks before it runs, and a stranger's message is refused. The app's
 * real API client talks to a fake Aflow that keeps the session routes' rules.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CONVERSATION_START_MODE, HELMSMAN_TARGET, createAflowApi } from '../aflowApi.js';
import { REPLY_DECIDES_NOTHING } from '../cardActions.js';
import type { ChannelSlackConfig } from '../config.js';
import {
  ANSWER_NOT_POSTED,
  CHECK_AT_AFLOW,
  CONVERSATION_ENDED,
  CONVERSATION_GONE,
  Conversations,
  LATE_ALREADY_DECIDED,
  LATE_DISCARD_ACTION,
  LATE_QUESTION,
  LATE_RUN_ACTION,
  LOOKING_AGAIN,
  MAYBE_SENT,
  MOVED_ON,
  NOTES_SKIPPED,
  NOT_THE_KEY_OWNER,
  STILL_ANSWERING,
  WAITS_AT_AFLOW,
  WATCH_IDLE,
  WATCH_PAGE_LIMIT,
  WATCH_QUIET,
  WATCH_READ_FAILURE_LIMIT,
  WATCH_STOPPED,
  WORK_RUNNING,
  relayed,
  type ConversationResult,
  type WatchOutcome,
} from '../conversation.js';
import { RECEIVED_REACTION, answerInbound, answerTap, type InboundResult } from '../inbound.js';
import { CODE_ALREADY_USED_REPLY, STRANGER_REPLY } from '../linking.js';
import { SlackApiError } from '../slack.js';
import { ChannelStore } from '../store.js';
import {
  buttonsOf,
  makeItem,
  OPERATOR,
  OWNER,
  PREFIX,
  SPACE,
  recordingSlack,
} from './cardFixtures.js';
import type { RecordingSlack } from './cardFixtures.js';
import { directMessage, fakeAflow, type FakeAflow } from './conversationFixtures.js';
import { linkCodeSha256 } from '../../scripts/setup.mjs';

/** A post into a thread of Trading Joe, which opens with the space's name. */
const P = (text: string): string => `${PREFIX}${text}`;

const NOW = new Date('2026-11-01T09:00:00.000Z');
const CODE = 'K7QM-2XRD';
const MINUTE = 60_000;

const config: ChannelSlackConfig = {
  SLACK_BOT_TOKEN: 'xoxb-test',
  SLACK_APP_TOKEN: 'xapp-test',
  AFLOW_API_URL: 'http://127.0.0.1:3000',
  AFLOW_API_KEY: 'phx_owner',
  AFLOW_TENANT_ID: 'tenant-1',
  AFLOW_USER_ID: OWNER,
  CHANNEL_REDIS_URL: 'redis://127.0.0.1:6379',
  CHANNEL_REDIS_PASSWORD: 'c'.repeat(64),
  CHANNEL_SLACK_LINK_CODE_SHA256: linkCodeSha256(CODE) as string,
  CHANNEL_SLACK_LINK_CODE_EXPIRES_AT: new Date(NOW.getTime() + MINUTE).toISOString(),
};

let dir: string;
let storePath: string;
let store: ChannelStore;
let slack: RecordingSlack;
let aflow: FakeAflow;
let conversations: Conversations;
let linkMessage: ReturnType<typeof directMessage>;
let warnings: Array<{ message: string; data?: Record<string, unknown> }>;

function deps() {
  const api = createAflowApi({
    apiUrl: config.AFLOW_API_URL,
    apiKey: config.AFLOW_API_KEY,
    fetchImpl: aflow.fetch,
  });
  const log = {
    warn: (message: string, data?: Record<string, unknown>) => {
      warnings.push({ message, ...(data === undefined ? {} : { data }) });
    },
  };
  return { store, slack, api, config, conversations, log, now: () => NOW };
}

function newConversations(): Conversations {
  return new Conversations({
    store,
    slack,
    api: createAflowApi({
      apiUrl: config.AFLOW_API_URL,
      apiKey: config.AFLOW_API_KEY,
      fetchImpl: aflow.fetch,
    }),
    aflowUserId: OWNER,
    now: () => NOW,
    // A watch held on an answer polls on a later turn of the loop, so the test goes on beside it.
    sleep: () => new Promise<void>((done) => setImmediate(done)),
    pollMs: 0,
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'channel-slack-talk-'));
  storePath = join(dir, 'store.json');
  store = ChannelStore.open(storePath, NOW);
  slack = recordingSlack();
  warnings = [];
  aflow = fakeAflow();
  conversations = newConversations();
  linkMessage = directMessage(OPERATOR, CODE, NOW, { eventId: 'Ev-link' });
  await answerInbound(linkMessage, deps());
  slack.posts.length = 0;
});

describe('the received reaction', () => {
  it('reacts 👀 to the operator’s message before the Helmsman starts on it', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    const started = answerInbound(status, deps());

    expect(slack.reactions).toEqual([
      { channel: status.channel, ts: status.ts, name: RECEIVED_REACTION },
    ]);
    expect(aflow.starts).toHaveLength(0);
    const result = await started;
    if ('watching' in result) await result.watching;
    expect(RECEIVED_REACTION).toBe('eyes');
    expect(aflow.starts).toHaveLength(1);
  });

  it('reacts to a reply in a conversation’s thread', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const reply = directMessage(OPERATOR, 'and now?', NOW, { threadTs: status.ts });
    await send(reply);

    expect(slack.reactions.map((reaction) => reaction.ts)).toEqual([status.ts, reply.ts]);
  });

  it('still answers the message when Slack refuses the reaction, and logs the refusal', async () => {
    slack.failReactions = new SlackApiError('reactions.add', 'missing_scope', false);
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);

    expect((await send(status)).outcome).toBe('started');

    expect(aflow.starts).toHaveLength(1);
    expect(slack.posts).toEqual([
      { channel: status.channel, text: P('The Helmsman answers: status?'), threadTs: status.ts },
    ]);
    expect(warnings).toEqual([
      {
        message: 'Slack would not add the received reaction to a message',
        data: { error: 'Slack refused reactions.add: missing_scope' },
      },
    ]);
  });

  it('still answers the message when the reaction throws before it returns', async () => {
    slack.addReaction = () => {
      throw new Error('no socket');
    };
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);

    expect((await send(status)).outcome).toBe('started');
    expect(aflow.starts).toHaveLength(1);
    await Promise.resolve();
    expect(warnings.map((warning) => warning.data)).toEqual([{ error: 'no socket' }]);
  });

  it('adds no reaction for a redelivered event', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);

    expect((await send(status)).outcome).toBe('duplicate');
    expect(slack.reactions).toHaveLength(1);
  });

  it('adds no reaction to a stranger’s message or to the link code', async () => {
    expect(slack.reactions).toEqual([]);
    await send(directMessage('U-STRANGER', 'hello', NOW));

    expect(slack.reactions).toEqual([]);
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Answers a message, and waits for the watch it started to post. */
async function send(message: ReturnType<typeof directMessage>): Promise<InboundResult> {
  const result = await answerInbound(message, deps());
  if ('watching' in result) await result.watching;
  return result;
}

async function tapLate(promptTs: string, actionId: string): Promise<ConversationResult> {
  const result = await answerTap(
    { slackUserId: OPERATOR, channel: `D-${OPERATOR}`, messageTs: promptTs, actionId },
    deps(),
  );
  if (typeof result === 'string') throw new Error(`a card answered the tap: ${result}`);
  await result.watching;
  return result;
}

describe('a direct message from the linked operator', () => {
  it('reaches the Helmsman, and the Helmsman replies in the message’s thread', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);

    expect((await send(status)).outcome).toBe('started');

    expect(aflow.starts).toHaveLength(1);
    expect(aflow.starts[0]).toEqual({
      spaceId: SPACE,
      body: { target: HELMSMAN_TARGET, mode: 'api', input: { input: 'status?' } },
      idempotencyKey: `slack-event:${status.eventId}`,
    });
    expect(slack.posts).toEqual([
      {
        channel: status.channel,
        text: P('The Helmsman answers: status?'),
        threadTs: status.ts,
      },
    ]);
  });

  it('continues the same session from a reply in that thread', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const [session] = [...aflow.sessions.values()];
    const pausedAt = session?.pausedStep;

    const reply = directMessage(OPERATOR, 'why did the deploy fail?', NOW, {
      threadTs: status.ts,
    });
    expect((await send(reply)).outcome).toBe('continued');

    expect(aflow.starts).toHaveLength(1);
    expect(aflow.resumes).toEqual([
      {
        sessionId: session?.id,
        body: { stepExecutionId: pausedAt, input: { input: 'why did the deploy fail?' } },
      },
    ]);
    expect(slack.posts.at(-1)).toEqual({
      channel: status.channel,
      text: P('The Helmsman answers: why did the deploy fail?'),
      threadTs: status.ts,
    });
    expect(store.threadAt(status.channel, status.ts)?.sessionId).toBe(session?.id);
  });

  it('meets the session routes’ rules: mode `api` from a key, and the paused step on a resume', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    await send(directMessage(OPERATOR, 'and now?', NOW, { threadTs: status.ts }));
    await send(directMessage(OPERATOR, 'and then?', NOW, { threadTs: status.ts }));

    expect(CONVERSATION_START_MODE).toBe('api');
    expect(aflow.refusals).toEqual([]);
    expect(aflow.resumes).toHaveLength(2);
    expect(slack.posts.map((post) => post.text)).toEqual([
      P('The Helmsman answers: status?'),
      P('The Helmsman answers: and now?'),
      P('The Helmsman answers: and then?'),
    ]);
  });

  it('starts a second conversation from a second direct message, not a reply', async () => {
    await send(directMessage(OPERATOR, '#trading-joe status?', NOW, { ageMs: 10_000 }));
    await send(directMessage(OPERATOR, '#trading-joe what runs now?', NOW, { ageMs: 5_000 }));

    expect(aflow.sessions.size).toBe(2);
  });

  it('tells the operator to wait for an answer still on its way, and sends nothing', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const started = await answerInbound(status, deps());

    const early = await send(directMessage(OPERATOR, 'hello?', NOW, { threadTs: status.ts }));

    expect(early.outcome).toBe('busy');
    expect(aflow.resumes).toEqual([]);
    expect(slack.posts.at(-1)?.text).toBe(P(STILL_ANSWERING));
    aflow.answerHeld();
    if ('watching' in started) await started.watching;
  });

  it('says the conversation moved on when its pause changed at Aflow, and answers nothing', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const [session] = [...aflow.sessions.values()];
    aflow.movePause(session?.id ?? '');

    const reply = await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }));

    expect(reply.outcome).toBe('refused');
    expect(slack.posts.at(-1)?.text).toBe(P(MOVED_ON));
    // The next reply reads the pause again and continues from there.
    expect(
      (
        await send(
          directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts, eventId: 'Ev-again' }),
        )
      ).outcome,
    ).toBe('continued');
  });

  it('says so when the session has ended, and starts nothing', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const thread = store.threadAt(status.channel, status.ts);
    if (thread === undefined) throw new Error('no thread');
    store.updateThread(thread, { status: 'ended' }, NOW);

    expect(
      (await send(directMessage(OPERATOR, 'more', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('ended');
    expect(slack.posts.at(-1)?.text).toBe(P(CONVERSATION_ENDED));
    expect(aflow.starts).toHaveLength(1);
  });

  it('acts only for the key’s own user', async () => {
    const other = new Conversations({
      store,
      slack,
      api: deps().api,
      aflowUserId: 'someone-else',
      now: () => NOW,
    });

    const result = await answerInbound(directMessage(OPERATOR, '#trading-joe status?', NOW), {
      ...deps(),
      conversations: other,
    });

    expect(result.outcome).toBe('refused');
    expect(aflow.starts).toEqual([]);
    expect(slack.posts.at(-1)?.text).toBe(NOT_THE_KEY_OWNER);
  });

  it('leaves a reply under a card to the card: free text still approves nothing', async () => {
    const approval = makeItem();
    store.addCard({
      channel: `D-${OPERATOR}`,
      ts: '1700000000.009',
      itemId: approval.id,
      spaceId: SPACE,
      origin: approval.origin as Record<string, unknown>,
      title: approval.title,
      row: 'approval',
      controls: [
        {
          id: 'approve',
          label: 'Approve',
          resolution: { kind: 'approve' },
          decided: 'Approved',
        },
      ],
      head: [],
      text: approval.title,
      postedAt: NOW.toISOString(),
      outcome: null,
    });

    const result = await send(directMessage(OPERATOR, 'yes', NOW, { threadTs: '1700000000.009' }));

    expect(result.outcome).toBe('card_reply');
    expect(aflow.starts).toEqual([]);
    expect(slack.posts.at(-1)?.text).toBe(REPLY_DECIDES_NOTHING);
  });
});

describe('a redelivered event', () => {
  it('starts one conversation and posts one answer', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);

    await send(status);
    expect((await send(status)).outcome).toBe('duplicate');
    expect((await send({ ...status, eventId: 'Ev-other-id' })).outcome).toBe('duplicate');

    expect(aflow.starts).toHaveLength(1);
    expect(slack.posts).toHaveLength(1);
  });

  it('continues once from a redelivered reply', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const reply = directMessage(OPERATOR, 'more', NOW, { threadTs: status.ts });

    await send(reply);
    await send(reply);

    expect(aflow.resumes).toHaveLength(1);
    expect(slack.posts).toHaveLength(2);
  });

  it('does nothing when it is the link code: no second reply is posted', async () => {
    expect((await send(linkMessage)).outcome).toBe('duplicate');
    expect((await send({ ...linkMessage, eventId: 'Ev-link-other-id' })).outcome).toBe('duplicate');

    expect(slack.posts).toEqual([]);
    expect(store.link()?.slackUserId).toBe(OPERATOR);
  });

  it('never sends the link code to the Helmsman', async () => {
    const result = await send(directMessage(OPERATOR, CODE, NOW, { eventId: 'Ev-link-again' }));

    expect(result.outcome).toBe('code_used');
    expect(slack.posts.at(-1)?.text).toBe(CODE_ALREADY_USED_REPLY);
    expect(aflow.starts).toEqual([]);
  });

  it('posts no answer twice when the app restarts while it waited for one', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    // This app's watch never wakes again, as one whose process stopped.
    const stopped = new Conversations({
      store,
      slack,
      api: deps().api,
      aflowUserId: OWNER,
      now: () => NOW,
      sleep: () => new Promise<void>(() => undefined),
    });
    await answerInbound(status, { ...deps(), conversations: stopped });
    aflow.answerHeld();

    // A fresh app watches the thread again, and a second one finds it answered.
    store = ChannelStore.open(storePath, NOW);
    const restarted = newConversations();
    await Promise.all(restarted.resumeWatching());
    await Promise.all(newConversations().resumeWatching());

    expect(
      slack.posts.filter((post) => post.text.startsWith(P('The Helmsman answers'))),
    ).toHaveLength(1);
  });
});

describe('a thread whose watch stopped before the answer came', () => {
  function threadOf(message: ReturnType<typeof directMessage>) {
    const thread = store.threadAt(message.channel, message.ts);
    if (thread === undefined) throw new Error('no thread');
    return thread;
  }

  it('resumes no pause it has already resumed, so a reply while the Helmsman answers is held', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    expect((await send(status)).outcome).toBe('started');
    aflow.holdAnswers = true;
    // This app's watch fails on its first read, so the thread waits with no pause it holds.
    const broken = new Conversations({
      store,
      slack,
      api: { ...deps().api, latestEvents: () => Promise.reject(new Error('the watch broke')) },
      aflowUserId: OWNER,
      now: () => NOW,
    });
    const reply = await answerInbound(
      directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }),
      { ...deps(), conversations: broken },
    );
    expect(reply.outcome).toBe('continued');
    if ('watching' in reply) await expect(reply.watching).rejects.toThrow('the watch broke');
    expect(threadOf(status).status).toBe('waiting');

    const early = await send(directMessage(OPERATOR, 'and?', NOW, { threadTs: status.ts }));
    const again = await send(directMessage(OPERATOR, 'and?', NOW, { threadTs: status.ts }));

    expect([early.outcome, again.outcome]).toEqual(['busy', 'busy']);
    expect(aflow.resumes).toHaveLength(1);
    expect(aflow.refusals).toEqual([]);
    expect(slack.posts.map((post) => post.text)).not.toContain(P(MOVED_ON));
    expect(slack.posts.at(-1)?.text).toBe(P(STILL_ANSWERING));

    // Once the Helmsman answers, the next reply resumes the new pause.
    aflow.holdAnswers = false;
    aflow.answerHeld();
    expect(
      (await send(directMessage(OPERATOR, 'thanks', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('continued');
    expect(aflow.resumes).toHaveLength(2);
  });

  it('starts one session when two messages for one new thread arrive together', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    const reply = directMessage(OPERATOR, 'and the deploy?', NOW, { threadTs: status.ts });

    const [first, second] = await Promise.all([
      answerInbound(status, deps()),
      answerInbound(reply, deps()),
    ]);
    if ('watching' in first) await first.watching;

    expect(first.outcome).toBe('started');
    expect(second.outcome).toBe('busy');
    expect(aflow.starts).toHaveLength(1);
    expect(aflow.sessions.size).toBe(1);
    expect(slack.posts.map((post) => post.text)).toContain(STILL_ANSWERING);
  });

  it('keeps watching when the notice that it waits at Aflow fails to post', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    const post = slack.postMessage;
    slack.postMessage = (channel, text, options) =>
      text === WAITS_AT_AFLOW
        ? Promise.reject(new Error('Slack is down'))
        : post(channel, text, options);
    aflow.holdAnswers = true;
    let polls = 0;
    const patient = new Conversations({
      store,
      slack,
      api: deps().api,
      aflowUserId: OWNER,
      now: () => NOW,
      pollMs: 0,
      sleep: () => {
        polls += 1;
        const [session] = [...aflow.sessions.values()];
        if (polls === 1) aflow.pauseAtAflow(session?.id ?? '');
        if (polls === 2) aflow.answerHeld();
        return Promise.resolve();
      },
    });

    const started = await answerInbound(status, { ...deps(), conversations: patient });
    const watched: WatchOutcome | undefined =
      'watching' in started ? await started.watching : undefined;

    expect(watched).toBe('answered');
    expect(slack.posts.at(-1)?.text).toBe(P('The Helmsman answers: status?'));
    aflow.holdAnswers = false;
    expect(
      (await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('continued');
  });

  it('leaves the thread open to a reply when the watch fails', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    const api = deps().api;
    let reads = 0;
    const failing = new Conversations({
      store,
      slack,
      api: {
        ...api,
        latestEvents: (spaceId, sessionId) =>
          (reads += 1) === 1
            ? Promise.reject(new Error('the watch broke'))
            : api.latestEvents(spaceId, sessionId),
      },
      aflowUserId: OWNER,
      now: () => NOW,
    });
    aflow.holdAnswers = true;

    const started = await answerInbound(status, { ...deps(), conversations: failing });
    if ('watching' in started) await expect(started.watching).rejects.toThrow('the watch broke');
    expect(threadOf(status).status).toBe('waiting');

    aflow.holdAnswers = false;
    aflow.answerHeld();
    expect(
      (await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('continued');
  });
});

describe('a turn the thread follows to its end', () => {
  const sessionId = () => [...aflow.sessions.values()][0]?.id ?? '';
  const texts = () => slack.posts.map((post) => post.text);

  /** An app whose every wait between two reads runs `step` with the count of reads so far. */
  function following(step: (polls: number) => void, now: () => Date = () => NOW): Conversations {
    let polls = 0;
    return new Conversations({
      store,
      slack,
      api: deps().api,
      aflowUserId: OWNER,
      now,
      pollMs: 0,
      sleep: () => {
        step((polls += 1));
        return Promise.resolve();
      },
    });
  }

  async function watchStart(app: Conversations, message: ReturnType<typeof directMessage>) {
    const started = await answerInbound(message, { ...deps(), conversations: app });
    return 'watching' in started ? await started.watching : undefined;
  }

  it.each(['workflow_run', 'delegation'] as const)(
    'says once that the work runs while the Helmsman waits on a child run (%s)',
    async (kind) => {
      const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
      aflow.holdAnswers = true;
      const app = following((polls) => {
        if (polls === 1) aflow.pauseOnChildRun(sessionId(), kind);
        if (polls === 5) aflow.answerHeld();
      });

      expect(await watchStart(app, status)).toBe('answered');

      expect(texts()).toEqual([P(WORK_RUNNING), P('The Helmsman answers: status?')]);
      expect(texts()).not.toContain(P(WAITS_AT_AFLOW));
      // A reply resumes the answer's pause, not the child run's.
      aflow.holdAnswers = false;
      expect(
        (await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }))).outcome,
      ).toBe('continued');
      expect(aflow.refusals).toEqual([]);
    },
  );

  it('keeps watching however long the turn takes, and posts the answer with no reply', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let clock = NOW.getTime();
    const app = following(
      (polls) => {
        clock += 60 * MINUTE;
        aflow.runSteps(sessionId(), 1);
        if (polls === 30) aflow.answerHeld();
      },
      () => new Date(clock),
    );

    expect(await watchStart(app, status)).toBe('answered');

    expect(clock - NOW.getTime()).toBe(30 * 60 * MINUTE);
    expect(texts()).toEqual([P('The Helmsman answers: status?')]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('waiting');
    expect(aflow.resumes).toEqual([]);
  });

  it('posts each note the Helmsman writes in the turn, one message per note, before the answer', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const app = following((polls) => {
      if (polls === 1) aflow.writeNote(sessionId(), 'Both plan nodes are open.');
      if (polls === 2) aflow.writeNote(sessionId(), '**Review** has started.');
      if (polls === 4) aflow.answerHeld();
    });

    expect(await watchStart(app, status)).toBe('answered');

    expect(texts()).toEqual([
      P('Both plan nodes are open.'),
      P('*Review* has started.'),
      P('The Helmsman answers: status?'),
    ]);
    expect(slack.posts.every((post) => post.threadTs === status.ts)).toBe(true);

    // The next turn posts its own note, and none of the turn before.
    aflow.holdAnswers = true;
    const next = following((polls) => {
      if (polls === 1) aflow.writeNote(sessionId(), 'The deploy is green.');
      if (polls === 2) aflow.answerHeld();
    });
    const reply = await answerInbound(
      directMessage(OPERATOR, 'and the deploy?', NOW, { threadTs: status.ts }),
      { ...deps(), conversations: next },
    );
    if ('watching' in reply) await reply.watching;

    expect(texts().slice(3)).toEqual([
      P('The deploy is green.'),
      P('The Helmsman answers: and the deploy?'),
    ]);
  });

  it('posts a note and the answer that come in one read in the order they were written', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const app = following((polls) => {
      if (polls !== 1) return;
      aflow.writeNote(sessionId(), 'Reading the run.');
      aflow.answerHeld();
    });

    expect(await watchStart(app, status)).toBe('answered');

    expect(texts()).toEqual([P('Reading the run.'), P('The Helmsman answers: status?')]);
  });

  it('posts no note twice when the app restarts during the turn', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let polls = 0;
    // This app posts the first note, and then its watch never wakes again.
    const stopped = new Conversations({
      store,
      slack,
      api: deps().api,
      aflowUserId: OWNER,
      now: () => NOW,
      pollMs: 0,
      sleep: () => {
        if ((polls += 1) > 1) return new Promise<void>(() => undefined);
        aflow.writeNote(sessionId(), 'First note.');
        return Promise.resolve();
      },
    });
    await answerInbound(status, { ...deps(), conversations: stopped });
    for (let turns = 0; turns < 100 && texts().length === 0; turns += 1) {
      await new Promise<void>((done) => setImmediate(done));
    }
    expect(texts()).toEqual([P('First note.')]);

    store = ChannelStore.open(storePath, NOW);
    const restarted = following((count) => {
      if (count === 1) aflow.writeNote(sessionId(), 'Second note.');
      if (count === 2) aflow.answerHeld();
    });
    await Promise.all(restarted.resumeWatching());

    expect(texts()).toEqual([
      P('First note.'),
      P('Second note.'),
      P('The Helmsman answers: status?'),
    ]);
  });

  it('stops after an hour on one pause that needs Aflow, and leaves the thread to a reply', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let clock = NOW.getTime();
    const app = following(
      (polls) => {
        clock += 10 * MINUTE;
        if (polls === 1) aflow.pauseAtAflow(sessionId());
      },
      () => new Date(clock),
    );

    expect(await watchStart(app, status)).toBe('idle');

    expect(clock - NOW.getTime()).toBe(70 * MINUTE);
    expect(texts()).toEqual([P(WAITS_AT_AFLOW), P(WATCH_IDLE)]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('idle');

    // A restart does not watch it again.
    store = ChannelStore.open(storePath, NOW);
    expect(newConversations().resumeWatching()).toEqual([]);

    // The operator answers at Aflow, and a reply watches the thread again rather than send.
    aflow.resumeAtAflow(sessionId());
    aflow.answerHeld();
    const reply = await answerInbound(
      directMessage(OPERATOR, 'done?', NOW, { threadTs: status.ts }),
      { ...deps(), conversations: newConversations() },
    );
    expect(reply.outcome).toBe('busy');
    if ('watching' in reply) expect(await reply.watching).toBe('answered');
    expect(texts().slice(2)).toEqual([
      P(LOOKING_AGAIN),
      P('The Helmsman answers: a reply sent at Aflow'),
    ]);
  });

  it('counts the hour from the latest pause, so a pause resolved at Aflow stops no running turn', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let clock = NOW.getTime();
    const app = following(
      (polls) => {
        clock += 10 * MINUTE;
        if (polls === 1) aflow.pauseAtAflow(sessionId());
        if (polls === 5) aflow.resumeAtAflow(sessionId());
        if (polls === 12) aflow.answerHeld();
      },
      () => new Date(clock),
    );

    expect(await watchStart(app, status)).toBe('answered');

    expect(clock - NOW.getTime()).toBe(120 * MINUTE);
    expect(texts()).toEqual([P(WAITS_AT_AFLOW), P('The Helmsman answers: a reply sent at Aflow')]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('waiting');
  });

  it('watches an idle thread again from a reply when the notice that it looks again fails', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let clock = NOW.getTime();
    const app = following(
      (polls) => {
        clock += 30 * MINUTE;
        if (polls === 1) aflow.pauseAtAflow(sessionId());
      },
      () => new Date(clock),
    );
    expect(await watchStart(app, status)).toBe('idle');
    aflow.resumeAtAflow(sessionId());
    aflow.answerHeld();
    const post = slack.postMessage;
    slack.postMessage = (channel, text, options) =>
      text === P(LOOKING_AGAIN)
        ? Promise.reject(new Error('Slack is down'))
        : post(channel, text, options);

    const message = directMessage(OPERATOR, 'done?', NOW, { threadTs: status.ts });
    const reply = await answerInbound(message, {
      ...deps(),
      conversations: newConversations(),
    });

    expect(reply.outcome).toBe('busy');
    if ('watching' in reply) expect(await reply.watching).toBe('answered');
    expect(texts()).toContain(P('The Helmsman answers: a reply sent at Aflow'));
    const data = JSON.parse(readFileSync(storePath, 'utf8')) as {
      inbound: Array<{ eventId: string; outcome: string }>;
    };
    expect(data.inbound.find((entry) => entry.eventId === message.eventId)?.outcome).toBe('busy');
  });

  it('pages back to a note pushed out of the newest page between two reads', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const app = following((polls) => {
      if (polls !== 1) return;
      aflow.writeNote(sessionId(), 'Reading the run.');
      aflow.runSteps(sessionId(), 120);
      aflow.answerHeld();
    });

    expect(await watchStart(app, status)).toBe('answered');

    expect(texts()).toEqual([P('Reading the run.'), P('The Helmsman answers: status?')]);
  });

  it('tells the thread when notes may lie further back than it pages', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const app = following((polls) => {
      if (polls === 1) {
        aflow.writeNote(sessionId(), 'Lost far back.');
        aflow.runSteps(sessionId(), 50 * WATCH_PAGE_LIMIT);
        aflow.writeNote(sessionId(), 'Near the end.');
      }
      if (polls === 3) aflow.answerHeld();
    });

    expect(await watchStart(app, status)).toBe('answered');

    expect(texts()).toEqual([
      P(NOTES_SKIPPED),
      P('Near the end.'),
      P('The Helmsman answers: status?'),
    ]);
  });

  it('stops when the session writes no new event for six hours, and leaves the thread to a reply', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let clock = NOW.getTime();
    const app = following(
      (polls) => {
        clock += 60 * MINUTE;
        if (polls === 1) aflow.pauseOnChildRun(sessionId());
      },
      () => new Date(clock),
    );

    expect(await watchStart(app, status)).toBe('idle');

    expect(clock - NOW.getTime()).toBe(7 * 60 * MINUTE);
    expect(texts()).toEqual([P(WORK_RUNNING), P(WATCH_QUIET)]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('idle');
    store = ChannelStore.open(storePath, NOW);
    expect(newConversations().resumeWatching()).toEqual([]);

    aflow.resumeAtAflow(sessionId());
    aflow.answerHeld();
    const reply = await answerInbound(
      directMessage(OPERATOR, 'done?', NOW, { threadTs: status.ts }),
      { ...deps(), conversations: newConversations() },
    );
    expect(reply.outcome).toBe('busy');
    if ('watching' in reply) expect(await reply.watching).toBe('answered');
    expect(texts().slice(2)).toEqual([
      P(LOOKING_AGAIN),
      P('The Helmsman answers: a reply sent at Aflow'),
    ]);
  });

  it('reads again the notes behind an older page that failed, and says no notes are missing', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const api = deps().api;
    let failOlder = 0;
    let polls = 0;
    const app = new Conversations({
      store,
      slack,
      api: {
        ...api,
        latestEvents: (spaceId, session, before) =>
          before !== undefined && (failOlder -= 1) >= 0
            ? Promise.resolve({
                ok: false as const,
                status: 0,
                error: 'UNREACHABLE',
                message: 'Aflow did not answer: connect ECONNREFUSED.',
                retryable: true,
                outcomeUnknown: false,
              })
            : api.latestEvents(spaceId, session, before),
      },
      aflowUserId: OWNER,
      now: () => NOW,
      pollMs: 0,
      sleep: () => {
        if ((polls += 1) !== 1) return Promise.resolve();
        aflow.writeNote(sessionId(), 'Reading the run.');
        aflow.runSteps(sessionId(), 120);
        aflow.writeNote(sessionId(), 'Near the end.');
        aflow.answerHeld();
        failOlder = 2;
        return Promise.resolve();
      },
    });

    expect(await watchStart(app, status)).toBe('answered');

    expect(texts()).toEqual([
      P('Reading the run.'),
      P('Near the end.'),
      P('The Helmsman answers: status?'),
    ]);
  });

  it('leaves an idle thread to pruning', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let clock = NOW.getTime();
    const app = following(
      (polls) => {
        clock += 30 * MINUTE;
        if (polls === 1) aflow.pauseAtAflow(sessionId());
      },
      () => new Date(clock),
    );
    expect(await watchStart(app, status)).toBe('idle');

    store = ChannelStore.open(storePath, new Date(clock + 31 * 24 * 60 * MINUTE));

    expect(store.threadAt(status.channel, status.ts)).toBeUndefined();
  });

  it('ends the thread when its session is no longer at Aflow', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const app = following((polls) => {
      if (polls === 1) aflow.sessions.delete(sessionId());
    });

    expect(await watchStart(app, status)).toBe('ended');

    expect(texts()).toEqual([P(CONVERSATION_GONE)]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('ended');
    const reply = await send(directMessage(OPERATOR, 'hello?', NOW, { threadTs: status.ts }));
    expect(reply.outcome).toBe('ended');
  });
});

describe('a watch whose reads keep failing', () => {
  const texts = () => slack.posts.map((post) => post.text);
  const unreachable = {
    ok: false as const,
    status: 0,
    error: 'UNREACHABLE',
    message: 'Aflow did not answer: connect ECONNREFUSED.',
    retryable: true,
    outcomeUnknown: false,
  };

  /** An app whose reads fail while `down()` is true, and that records each wait. */
  function flaky(down: () => boolean, waits: number[] = []): Conversations {
    const api = deps().api;
    return new Conversations({
      store,
      slack,
      api: {
        ...api,
        latestEvents: (spaceId, sessionId) =>
          down() ? Promise.resolve(unreachable) : api.latestEvents(spaceId, sessionId),
      },
      aflowUserId: OWNER,
      now: () => NOW,
      pollMs: 2_000,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });
  }

  it('backs off, then stops, says so, and leaves the thread open to a reply', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const waits: number[] = [];
    const app = flaky(() => true, waits);

    const started = await answerInbound(status, { ...deps(), conversations: app });
    const watched = 'watching' in started ? await started.watching : undefined;

    expect(watched).toBe('stopped');
    expect(waits).toEqual([4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000, 60_000, 60_000]);
    expect(texts()).toEqual([P(WATCH_STOPPED)]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('unread');

    // Aflow answers again, and a reply watches the thread again rather than send.
    aflow.answerHeld();
    const reply = await answerInbound(
      directMessage(OPERATOR, 'are you there?', NOW, { threadTs: status.ts }),
      deps(),
    );
    expect(reply.outcome).toBe('busy');
    if ('watching' in reply) expect(await reply.watching).toBe('answered');

    expect(texts()).toEqual([
      P(WATCH_STOPPED),
      P(LOOKING_AGAIN),
      P('The Helmsman answers: status?'),
    ]);
    expect(aflow.resumes).toEqual([]);
    aflow.holdAnswers = false;
    expect(
      (await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('continued');
  });

  it('counts only failed reads in a row', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let reads = 0;
    const waits: number[] = [];
    // Every tenth read succeeds, so no run of failures reaches the limit.
    const app = flaky(() => {
      reads += 1;
      if (reads === 3 * WATCH_READ_FAILURE_LIMIT - 1) aflow.answerHeld();
      return reads % WATCH_READ_FAILURE_LIMIT !== 0;
    }, waits);
    const started = await answerInbound(status, { ...deps(), conversations: app });
    const watched = 'watching' in started ? await started.watching : undefined;

    expect(watched).toBe('answered');
    expect(texts()).toEqual([P('The Helmsman answers: status?')]);
    expect(waits).toContain(2_000);
  });

  it('watches again from a reply that comes while the stop notice posts', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    let down = true;
    let noticeHeld: (() => void) | undefined;
    const post = slack.postMessage;
    slack.postMessage = (channel, text, options) =>
      text === WATCH_STOPPED
        ? new Promise((done) => {
            noticeHeld = () => {
              done(post(channel, text, options));
            };
          })
        : post(channel, text, options);
    const app = flaky(() => down);
    const started = await answerInbound(status, { ...deps(), conversations: app });
    for (let turns = 0; turns < 100 && noticeHeld === undefined; turns += 1) {
      await new Promise<void>((done) => setImmediate(done));
    }
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('unread');

    down = false;
    aflow.answerHeld();
    const reply = await answerInbound(
      directMessage(OPERATOR, 'are you there?', NOW, { threadTs: status.ts }),
      { ...deps(), conversations: app },
    );
    noticeHeld?.();
    if ('watching' in started) expect(await started.watching).toBe('stopped');

    expect(reply.outcome).toBe('busy');
    if ('watching' in reply) expect(await reply.watching).toBe('answered');
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('waiting');
    expect(texts()).toContain(P('The Helmsman answers: status?'));
  });

  it('is watched again after a restart', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    aflow.holdAnswers = true;
    const started = await answerInbound(status, { ...deps(), conversations: flaky(() => true) });
    if ('watching' in started) expect(await started.watching).toBe('stopped');
    aflow.answerHeld();

    store = ChannelStore.open(storePath, NOW);
    const restarted = newConversations();
    expect(await Promise.all(restarted.resumeWatching())).toEqual(['answered']);

    expect(texts()).toEqual([P(WATCH_STOPPED), P('The Helmsman answers: status?')]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('waiting');
  });
});

describe('two replies that arrive together on a waiting thread', () => {
  it('resumes the pause with one, and tells the other the Helmsman is still answering', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const [session] = [...aflow.sessions.values()];
    const pausedAt = session?.pausedStep;

    const [first, second] = await Promise.all([
      answerInbound(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }), deps()),
      answerInbound(
        directMessage(OPERATOR, 'and the deploy?', NOW, { threadTs: status.ts }),
        deps(),
      ),
    ]);
    if ('watching' in first) await first.watching;

    expect([first.outcome, second.outcome]).toEqual(['continued', 'busy']);
    expect(aflow.resumes).toHaveLength(1);
    expect(aflow.resumes[0]?.body).toEqual({
      stepExecutionId: pausedAt,
      input: { input: 'go on' },
    });
    expect(aflow.refusals).toEqual([]);
    const texts = slack.posts.map((post) => post.text);
    expect(texts).toContain(P(STILL_ANSWERING));
    expect(texts).not.toContain(P(MOVED_ON));
    expect(texts.at(-1)).toBe(P('The Helmsman answers: go on'));

    // The refused reply can be sent again once the answer is here.
    expect(
      (
        await send(
          directMessage(OPERATOR, 'and the deploy?', NOW, {
            threadTs: status.ts,
            eventId: 'Ev-deploy-again',
          }),
        )
      ).outcome,
    ).toBe('continued');
    expect(aflow.resumes).toHaveLength(2);
  });
});

describe('a resume whose outcome is unknown', () => {
  const TIMEOUT = 'The request timed out after it left.';

  /** An API whose resume reaches Aflow, and whose answer never comes back. */
  function timingOutApi() {
    const api = deps().api;
    return {
      ...api,
      resumeConversation: async (...args: Parameters<typeof api.resumeConversation>) => {
        await api.resumeConversation(...args);
        return {
          ok: false as const,
          status: 0,
          error: 'Timeout',
          message: TIMEOUT,
          retryable: true,
          outcomeUnknown: true,
        };
      },
    };
  }

  const answers = () =>
    slack.posts.filter((post) => post.text === P('The Helmsman answers: go on')).length;

  it('says it may have been sent, and relays the answer once when it comes', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    aflow.holdAnswers = true;
    let polls = 0;
    const timingOut = new Conversations({
      store,
      slack,
      api: timingOutApi(),
      aflowUserId: OWNER,
      now: () => NOW,
      pollMs: 0,
      sleep: () => {
        if ((polls += 1) === 2) aflow.answerHeld();
        return Promise.resolve();
      },
    });

    const reply = await answerInbound(
      directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }),
      { ...deps(), conversations: timingOut },
    );
    const watched = 'watching' in reply ? await reply.watching : undefined;

    expect(reply.outcome).toBe('outcome_unknown');
    expect(watched).toBe('answered');
    expect(slack.posts.map((post) => post.text)).toContain(
      `${PREFIX}${MAYBE_SENT} ${TIMEOUT} ${CHECK_AT_AFLOW}`,
    );
    expect(answers()).toBe(1);
    expect(slack.posts.at(-1)?.text).toBe(P('The Helmsman answers: go on'));

    // A restart finds nothing left to post, and the next reply resumes the new pause.
    await Promise.all(newConversations().resumeWatching());
    expect(answers()).toBe(1);
    aflow.holdAnswers = false;
    expect(
      (await send(directMessage(OPERATOR, 'thanks', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('continued');
    expect(aflow.resumes).toHaveLength(2);
    expect(aflow.refusals).toEqual([]);
  });

  it('leaves a record a restarted watch picks up, and the answer is posted once', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    aflow.holdAnswers = true;
    // This app's watch never wakes again, as one whose process stopped.
    const stopped = new Conversations({
      store,
      slack,
      api: timingOutApi(),
      aflowUserId: OWNER,
      now: () => NOW,
      sleep: () => new Promise<void>(() => undefined),
    });
    const reply = await answerInbound(
      directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }),
      { ...deps(), conversations: stopped },
    );
    expect(reply.outcome).toBe('outcome_unknown');
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('answering');

    // A reply before the answer is refused, and nothing resumes the old pause.
    const early = await send(directMessage(OPERATOR, 'and?', NOW, { threadTs: status.ts }));
    expect(early.outcome).toBe('busy');
    expect(aflow.resumes).toHaveLength(1);

    aflow.answerHeld();
    store = ChannelStore.open(storePath, NOW);
    await Promise.all(newConversations().resumeWatching());
    await Promise.all(newConversations().resumeWatching());

    expect(answers()).toBe(1);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('waiting');
  });
});

describe('a waiting thread whose session ended at Aflow', () => {
  async function waitingThread() {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const [session] = [...aflow.sessions.values()];
    if (session === undefined) throw new Error('no session');
    return { status, session };
  }

  it('says the conversation ended when the resume finds it ended, and every later reply says so', async () => {
    const { status, session } = await waitingThread();
    aflow.endSession(session.id, 'SessionCancelled');

    const reply = await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }));
    const later = await send(directMessage(OPERATOR, 'hello?', NOW, { threadTs: status.ts }));

    expect([reply.outcome, later.outcome]).toEqual(['ended', 'ended']);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('ended');
    expect(slack.posts.slice(-2).map((post) => post.text)).toEqual([
      P(CONVERSATION_ENDED),
      P(CONVERSATION_ENDED),
    ]);
    expect(slack.posts.map((post) => post.text)).not.toContain(P(STILL_ANSWERING));
    expect(slack.posts.map((post) => post.text)).not.toContain(P(MOVED_ON));
    expect(aflow.resumes).toHaveLength(1);
    expect(aflow.starts).toHaveLength(1);
  });

  it('says the conversation ended when the thread reads the pause from the session', async () => {
    const { status, session } = await waitingThread();
    const thread = store.threadAt(status.channel, status.ts);
    if (thread === undefined) throw new Error('no thread');
    // A watch that failed leaves the thread waiting with no pause it holds.
    store.updateThread(thread, { pausedStepExecutionId: null }, NOW);
    aflow.endSession(session.id, 'SessionCompleted');

    const reply = await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }));

    expect(reply.outcome).toBe('ended');
    expect(slack.posts.at(-1)?.text).toBe(P(CONVERSATION_ENDED));
    expect(aflow.resumes).toEqual([]);
    expect(store.threadAt(status.channel, status.ts)?.status).toBe('ended');
  });
});

describe('a pause resumed outside this thread', () => {
  it('gets the moved-on notice once, and later replies wait for the answer', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);
    const [session] = [...aflow.sessions.values()];
    aflow.holdAnswers = true;
    aflow.resumeAtAflow(session?.id ?? '');

    const first = await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }));
    const second = await send(directMessage(OPERATOR, 'go on?', NOW, { threadTs: status.ts }));
    const third = await send(directMessage(OPERATOR, 'and?', NOW, { threadTs: status.ts }));

    expect([first.outcome, second.outcome, third.outcome]).toEqual(['refused', 'busy', 'busy']);
    expect(slack.posts.filter((post) => post.text === P(MOVED_ON))).toHaveLength(1);
    expect(slack.posts.at(-1)?.text).toBe(P(STILL_ANSWERING));
    expect(aflow.resumes).toHaveLength(1);

    // Once the Helmsman answers at Aflow, the next reply resumes the new pause.
    aflow.holdAnswers = false;
    aflow.answerHeld();
    expect(
      (await send(directMessage(OPERATOR, 'thanks', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('continued');
  });
});

describe('an answer Slack refuses to post', () => {
  function refuseAnswers(errors: SlackApiError[]): void {
    const post = slack.postMessage;
    slack.postMessage = (channel, text, options) => {
      const error = text.startsWith(P('The Helmsman answers')) ? errors.shift() : undefined;
      return error === undefined ? post(channel, text, options) : Promise.reject(error);
    };
  }

  it('tells the thread the answer was not posted when Slack refused it outright', async () => {
    refuseAnswers([new SlackApiError('chat.postMessage', 'msg_too_long', false)]);
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);

    const started = await answerInbound(status, deps());
    const watched = 'watching' in started ? await started.watching : undefined;

    expect(watched).toBe('answered');
    expect(slack.posts.map((post) => post.text)).toEqual([P(ANSWER_NOT_POSTED)]);
    expect(slack.posts[0]?.threadTs).toBe(status.ts);
    // The pause stays open, so a reply continues the conversation.
    expect(
      (await send(directMessage(OPERATOR, 'go on', NOW, { threadTs: status.ts }))).outcome,
    ).toBe('continued');
  });

  it('posts the answer once more when Slack named the refusal retryable', async () => {
    refuseAnswers([new SlackApiError('chat.postMessage', 'ratelimited', true)]);

    await send(directMessage(OPERATOR, '#trading-joe status?', NOW));

    expect(slack.posts.map((post) => post.text)).toEqual([P('The Helmsman answers: status?')]);
  });

  it('tells the thread when the second post is refused too', async () => {
    refuseAnswers([
      new SlackApiError('chat.postMessage', 'ratelimited', true),
      new SlackApiError('chat.postMessage', 'ratelimited', true),
    ]);

    await send(directMessage(OPERATOR, '#trading-joe status?', NOW));

    expect(slack.posts.map((post) => post.text)).toEqual([P(ANSWER_NOT_POSTED)]);
  });

  it('posts nothing again when the post may have landed', async () => {
    refuseAnswers([new SlackApiError('chat.postMessage', 'request_timeout', true, true)]);

    const started = await answerInbound(
      directMessage(OPERATOR, '#trading-joe status?', NOW),
      deps(),
    );

    if ('watching' in started) await expect(started.watching).rejects.toThrow('request_timeout');
    expect(slack.posts).toEqual([]);
  });
});

describe('a relayed answer', () => {
  const NOTE = '… The full answer is in the conversation at Aflow.';

  it('is posted whole when it fits Slack’s 40,000 characters once escaped', () => {
    expect(relayed('a < b & c')).toBe('a &lt; b &amp; c');
    expect(relayed('&'.repeat(8_000))).toBe('&amp;'.repeat(8_000));
  });

  it('is posted as Slack mrkdwn, with no markdown left in sight', () => {
    expect(relayed('# Done\n**All** checks passed, see [the run](https://example.com/r).')).toBe(
      '*Done*\n*All* checks passed, see <https://example.com/r|the run>.',
    );
  });

  it('is cut between whole links, never inside one', () => {
    const text = relayed(
      `${'a'.repeat(39_940)} [the run](https://example.com/a-long-path) ${'z'.repeat(100)}`,
    );

    expect(text.length).toBeLessThanOrEqual(40_000);
    expect(text).toBe(`${'a'.repeat(39_940)} ${NOTE}`);
  });

  it('closes a code block the cut ends inside, so the note reads outside it', () => {
    const text = relayed(`Logs:\n\`\`\`\n${'log line\n'.repeat(5_000)}\`\`\`\nDone.`);

    expect(text.length).toBeLessThanOrEqual(40_000);
    expect(text.startsWith('Logs:\n```\nlog line\n')).toBe(true);
    expect(text.endsWith(`\n\`\`\`\n${NOTE}`)).toBe(true);
    expect(text.match(/^```$/gm)).toHaveLength(2);
  });

  it('is cut between whole bold spans, never inside one', () => {
    const text = relayed(`${'a'.repeat(39_900)} **${'b '.repeat(100)}end** more`);

    expect(text.length).toBeLessThanOrEqual(40_000);
    expect(text).toBe(`${'a'.repeat(39_900)} ${NOTE}`);
  });

  it('is cut to fit once escaped, between whole escapes, even when dense in `&`', () => {
    const text = relayed('&'.repeat(30_000));

    expect(text.length).toBeLessThanOrEqual(40_000);
    expect(text.endsWith(NOTE)).toBe(true);
    expect(text.slice(0, -NOTE.length)).toMatch(/^(&amp;)+$/);
  });
});

describe('a message held back past the late threshold', () => {
  const late = late2;

  it('is not sent: the app asks whether to run it', async () => {
    const message = late();

    expect((await send(message)).outcome).toBe('held_late');

    expect(aflow.starts).toEqual([]);
    const question = slack.posts.at(-1);
    expect(question?.text).toBe(LATE_QUESTION);
    expect(question?.threadTs).toBe(message.ts);
    expect(buttonsOf(question?.blocks)).toEqual([LATE_RUN_ACTION, LATE_DISCARD_ACTION]);
    const data = JSON.parse(readFileSync(storePath, 'utf8')) as {
      inbound: Array<{ eventId: string; outcome: string; ageMs: number }>;
    };
    const record = data.inbound.find((entry) => entry.eventId === message.eventId);
    expect(record?.outcome).toBe('held_late');
    expect(record?.ageMs).toBeGreaterThan(10 * MINUTE);
  });

  it('runs on **Run it now**, and the Helmsman reads that it is old', async () => {
    const message = late();
    await send(message);
    const promptTs = `1700000000.00${String(slack.posts.length)}`;

    expect((await tapLate(promptTs, LATE_RUN_ACTION)).outcome).toBe('ran_late');

    expect(aflow.starts).toHaveLength(1);
    const sent = (aflow.starts[0]?.body['input'] as { input: string }).input;
    expect(sent.startsWith('restart the deploy')).toBe(true);
    expect(sent).toContain('Sent from Slack at 2026-11-01T08:49:00.000Z');
    expect(sent).toContain('chose to run it 11 minutes after sending it');
    expect(slack.updates.at(-1)?.text).toContain('Run at the request of');
    expect(slack.posts.at(-1)?.threadTs).toBe(message.ts);
    expect(slack.posts.at(-1)?.text.startsWith(P('The Helmsman answers: restart the deploy'))).toBe(
      true,
    );

    expect((await tapLate(promptTs, LATE_RUN_ACTION)).outcome).toBe('already_decided');
    expect(slack.posts.at(-1)?.text).toBe(P(LATE_ALREADY_DECIDED));
    expect(aflow.starts).toHaveLength(1);
  });

  it('sends nothing on **Discard**, and keeps none of its text', async () => {
    const message = late();
    await send(message);
    const promptTs = `1700000000.00${String(slack.posts.length)}`;

    expect((await tapLate(promptTs, LATE_DISCARD_ACTION)).outcome).toBe('discarded');

    expect(aflow.starts).toEqual([]);
    expect(readFileSync(storePath, 'utf8')).not.toContain('restart the deploy');
    expect(slack.updates.at(-1)?.text).toContain('Discarded by');
  });

  it('runs a message just inside the threshold at once', async () => {
    const message = directMessage(OPERATOR, '#trading-joe status?', NOW, { ageMs: 9 * MINUTE });

    expect((await send(message)).outcome).toBe('started');
  });
});

describe('a message from anyone but the linked operator', () => {
  it('is refused: no conversation starts, and nothing of it is stored', async () => {
    const secret = 'approve the production push';
    const result = await send(directMessage('U-STRANGER', secret, NOW));

    expect(result.outcome).toBe('stranger');
    expect(aflow.starts).toEqual([]);
    expect(aflow.resumes).toEqual([]);
    expect(slack.posts).toEqual([{ channel: 'D-U-STRANGER', text: STRANGER_REPLY }]);
    const stored = readFileSync(storePath, 'utf8');
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain('U-STRANGER');
  });

  it('is refused in the thread of the operator’s conversation too', async () => {
    const status = directMessage(OPERATOR, '#trading-joe status?', NOW);
    await send(status);

    const result = await send(
      directMessage('U-STRANGER', 'cancel everything', NOW, { threadTs: status.ts }),
    );

    expect(result.outcome).toBe('stranger');
    expect(aflow.resumes).toEqual([]);
  });

  it('cannot run a late message from its question', async () => {
    await send(late2());
    const promptTs = `1700000000.00${String(slack.posts.length)}`;
    const result = await answerTap(
      {
        slackUserId: 'U-STRANGER',
        channel: `D-${OPERATOR}`,
        messageTs: promptTs,
        actionId: LATE_RUN_ACTION,
      },
      deps(),
    );

    expect(typeof result === 'string' ? result : result.outcome).toBe('ignored');
    expect(aflow.starts).toEqual([]);
  });
});

function late2() {
  return directMessage(OPERATOR, '#trading-joe restart the deploy', NOW, { ageMs: 11 * MINUTE });
}
