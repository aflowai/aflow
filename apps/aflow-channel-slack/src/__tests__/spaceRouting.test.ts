/**
 * A new direct message names its space, or is asked (Plan 350 D4, S1). One
 * that names a space goes there and sets nothing for the next message. One
 * that names none starts nothing, and the operator is asked which space it is
 * for: no current space and no home space stand in. `spaces` lists the
 * spaces. A reply in a thread that addresses another space is sent nowhere
 * until the operator taps the exit (D7, S2). The app's real API client talks
 * to a fake Aflow, whose decision step fails as a space with no decision model
 * does, so a message that names no space is asked about. `decisionStep.test.ts`
 * holds the step's picks (D4, S4).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createAflowApi, type AflowApi } from '../aflowApi.js';
import type { ChannelSlackConfig } from '../config.js';
import { Conversations, LATE_RUN_ACTION } from '../conversation.js';
import { answerInbound, answerTap, type InboundResult } from '../inbound.js';
import { ChannelMessageSendHandler } from '../sendHandler.js';
import {
  ADDRESS_HINT,
  NO_DESCRIPTION,
  SPACES_HEADING,
  UNKNOWN_SPACE,
  spaceOnlyText,
} from '../spaceAddress.js';
import {
  PLACE_ALREADY_DECIDED,
  PLACE_DISCARD_ACTION,
  PLACE_SELECT_ACTION,
  PLACE_UNREACHABLE,
  SPACE_QUESTION,
} from '../spaceQuestion.js';
import type { SlackBlock } from '../slack.js';
import { ChannelStore } from '../store.js';
import {
  EXIT_ALREADY_DECIDED,
  EXIT_START_ACTION,
  EXIT_UNREACHABLE,
  EXIT_UNREAD,
} from '../threadExit.js';
import {
  OPERATOR,
  OWNER,
  PREFIX,
  SPACE,
  linkOperator,
  recordingSlack,
  sendStep,
  type RecordingSlack,
} from './cardFixtures.js';
import {
  BACK_OFFICE,
  NIGHT_DESK,
  NIGHT_DESK_NAME,
  directMessage,
  fakeAflow,
  type FakeAflow,
} from './conversationFixtures.js';

const NOW = new Date('2026-11-01T09:00:00.000Z');
const MINUTE = 60_000;
const NIGHT_DESK_PREFIX = `[${NIGHT_DESK_NAME}] `;
const CHANNEL = `D-${OPERATOR}`;

const config: ChannelSlackConfig = {
  SLACK_BOT_TOKEN: 'xoxb-test',
  SLACK_APP_TOKEN: 'xapp-test',
  AFLOW_API_URL: 'http://127.0.0.1:3000',
  AFLOW_API_KEY: 'phx_owner',
  AFLOW_TENANT_ID: 'tenant-1',
  AFLOW_USER_ID: OWNER,
  CHANNEL_REDIS_URL: 'redis://127.0.0.1:6379',
  CHANNEL_REDIS_PASSWORD: 'c'.repeat(64),
  CHANNEL_SLACK_LINK_CODE_SHA256: 'd'.repeat(64),
  CHANNEL_SLACK_LINK_CODE_EXPIRES_AT: new Date(NOW.getTime() + MINUTE).toISOString(),
};

let dir: string;
let storePath: string;
let store: ChannelStore;
let slack: RecordingSlack;
let aflow: FakeAflow;
let api: AflowApi;
let handler: ChannelMessageSendHandler;
let conversations: Conversations;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'channel-slack-spaces-'));
  storePath = join(dir, 'store.json');
  store = ChannelStore.open(storePath, NOW);
  linkOperator(store);
  slack = recordingSlack();
  aflow = fakeAflow();
  api = createAflowApi({
    apiUrl: config.AFLOW_API_URL,
    apiKey: config.AFLOW_API_KEY,
    fetchImpl: aflow.fetch,
  });
  handler = new ChannelMessageSendHandler({ store, slack, api, now: () => NOW });
  conversations = new Conversations({
    store,
    slack,
    api,
    aflowUserId: OWNER,
    now: () => NOW,
    sleep: () => new Promise<void>((done) => setImmediate(done)),
    pollMs: 0,
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const deps = () => ({
  store,
  slack,
  api,
  config,
  conversations,
  log: { warn: () => undefined },
  now: () => NOW,
});

/** Answers a message, and waits for the watch it started to post. */
async function send(message: ReturnType<typeof directMessage>): Promise<InboundResult> {
  const result = await answerInbound(message, deps());
  if ('watching' in result) await result.watching;
  return result;
}

/** A new direct message, a second after the one before it. */
let age = 0;
function dm(text: string, options: { ageMs?: number; threadTs?: string } = {}) {
  age += 1_000;
  return directMessage(OPERATOR, text, NOW, { ageMs: 60_000 - age, ...options });
}

function lastStart() {
  const start = aflow.starts.at(-1);
  return {
    spaceId: start?.spaceId,
    input: (start?.body['input'] as { input?: string } | undefined)?.input,
  };
}

/** The Slack timestamp the recording Slack gave the `index`th post, counted from 1. */
function postTs(index: number): string {
  return `1700000000.00${String(index)}`;
}

/** The space question's post: its index, its timestamp and its controls. */
function lastQuestion() {
  const index = slack.posts.map((post) => post.text).lastIndexOf(SPACE_QUESTION);
  if (index < 0) throw new Error('no space question was posted');
  const blocks = slack.posts[index]?.blocks ?? [];
  const elements = (blocks[1]?.['elements'] ?? []) as SlackBlock[];
  return { ts: postTs(index + 1), elements };
}

/** Taps a control on the last space question, and waits for the watch it started. */
async function tapQuestion(actionId: string, value?: string): Promise<string> {
  const tapped = await answerTap(
    {
      slackUserId: OPERATOR,
      channel: CHANNEL,
      messageTs: lastQuestion().ts,
      actionId,
      ...(value === undefined ? {} : { value }),
    },
    deps(),
  );
  if (typeof tapped === 'string') throw new Error(`a card answered the tap: ${tapped}`);
  await tapped.watching;
  return tapped.outcome;
}

/** Taps the button the last space question offers for `spaceId`. */
function tapSpace(spaceId: string): Promise<string> {
  const button = lastQuestion().elements.find((element) => element['value'] === spaceId);
  if (typeof button?.['action_id'] !== 'string') throw new Error(`no button for ${spaceId}`);
  return tapQuestion(button['action_id'], spaceId);
}

describe('a new direct message that names a space', () => {
  it('goes to the space its `#slug` names, and the answer names that space', async () => {
    const message = dm('#night-desk what runs now?');

    expect((await send(message)).outcome).toBe('started');

    expect(lastStart()).toEqual({ spaceId: NIGHT_DESK, input: 'what runs now?' });
    expect(slack.posts.at(-1)).toEqual({
      channel: CHANNEL,
      text: `${NIGHT_DESK_PREFIX}The Helmsman answers: what runs now?`,
      threadTs: message.ts,
    });
    expect(store.threadAt(CHANNEL, message.ts)?.spaceId).toBe(NIGHT_DESK);
  });

  it('goes to the space its `@slug` names', async () => {
    await send(dm('@night-desk status?'));

    expect(lastStart()).toEqual({ spaceId: NIGHT_DESK, input: 'status?' });
  });

  it('goes to the space its name and a colon name, whatever the case', async () => {
    await send(dm('night desk: status?'));

    expect(lastStart()).toEqual({ spaceId: NIGHT_DESK, input: 'status?' });
    expect(slack.posts.at(-1)?.text).toBe(`${NIGHT_DESK_PREFIX}The Helmsman answers: status?`);
  });

  it('starts nothing when it holds no message, says the message goes after the name, and sets nothing', async () => {
    const message = dm('#night-desk');

    expect((await send(message)).outcome).toBe('space_only');

    expect(aflow.starts).toEqual([]);
    expect(slack.posts).toEqual([
      {
        channel: CHANNEL,
        text: spaceOnlyText({
          id: NIGHT_DESK,
          name: NIGHT_DESK_NAME,
          slug: 'night-desk',
          reachable: true,
        }),
        threadTs: message.ts,
      },
    ]);

    expect((await send(dm('status?'))).outcome).toBe('held_unplaced');
    expect(aflow.starts).toEqual([]);
  });

  it('names the space after the late question, once the operator runs it', async () => {
    const message = dm('#night-desk restart the deploy', { ageMs: 11 * MINUTE });
    expect((await send(message)).outcome).toBe('held_late');
    const promptTs = `1700000000.00${String(slack.posts.length)}`;

    const tapped = await answerTap(
      { slackUserId: OPERATOR, channel: CHANNEL, messageTs: promptTs, actionId: LATE_RUN_ACTION },
      deps(),
    );
    if (typeof tapped === 'string') throw new Error(`a card answered the tap: ${tapped}`);
    await tapped.watching;

    const { spaceId, input } = lastStart();
    expect(spaceId).toBe(NIGHT_DESK);
    expect(input?.startsWith('restart the deploy\n\n(Sent from Slack at')).toBe(true);
  });
});

describe('a space the operator cannot reach', () => {
  const unknown = `${UNKNOWN_SPACE}\n• Trading Joe \`#trading-joe\`\n• Night Desk \`#night-desk\`\n${ADDRESS_HINT}`;

  it('gets one fixed reply that lists the spaces they reach, and nothing is sent', async () => {
    const message = dm('#nowhere status?');

    expect((await send(message)).outcome).toBe('space_unknown');

    expect(aflow.starts).toEqual([]);
    expect(slack.posts).toEqual([{ channel: CHANNEL, text: unknown, threadTs: message.ts }]);
  });

  it('gets the same reply for a space they see and are no member of', async () => {
    await send(dm('#back-office status?'));
    await send(dm('Back Office: status?'));

    expect(aflow.starts).toEqual([]);
    expect(slack.posts.map((post) => post.text)).toEqual([unknown, unknown]);
  });
});

describe('an ordinary opening that starts with `#` or `@`', () => {
  it('names no space when it opens with a member mention, and reaches the Helmsman as typed', async () => {
    const message = dm('<@U0123ABCD> can you check the deploy?');

    expect((await send(message)).outcome).toBe('held_unplaced');
    expect(await tapSpace(SPACE)).toBe('placed');

    expect(lastStart()).toEqual({
      spaceId: SPACE,
      input: '@U0123ABCD can you check the deploy?',
    });
    expect(slack.posts.at(-1)?.text).toBe(
      `${PREFIX}The Helmsman answers: @U0123ABCD can you check the deploy?`,
    );
  });

  it('names no space when a mention names a member who shares a space’s slug', async () => {
    expect((await send(dm('<@U0123ABCD|night-desk> status?'))).outcome).toBe('held_unplaced');
    await tapSpace(SPACE);

    expect(lastStart()).toEqual({ spaceId: SPACE, input: '@night-desk status?' });
  });

  it('names no space when it opens with `#1`, and is not refused as an unknown one', async () => {
    expect((await send(dm('#1 priority is the deploy'))).outcome).toBe('held_unplaced');
    await tapSpace(SPACE);

    expect(lastStart()).toEqual({ spaceId: SPACE, input: '#1 priority is the deploy' });
    expect(slack.posts.some((post) => post.text.includes(UNKNOWN_SPACE))).toBe(false);
  });

  it('gets one question when it is late and names no space, and runs with its late line', async () => {
    const message = dm('<@U0123ABCD> restart the deploy', { ageMs: 11 * MINUTE });
    expect((await send(message)).outcome).toBe('held_unplaced');
    expect(slack.posts.map((post) => post.text)).toEqual([
      `This arrived late, 11 minutes after it was sent. ${SPACE_QUESTION}`,
    ]);

    const tapped = await answerTap(
      {
        slackUserId: OPERATOR,
        channel: CHANNEL,
        messageTs: postTs(1),
        actionId: PLACE_SELECT_ACTION,
        value: SPACE,
      },
      deps(),
    );
    if (typeof tapped === 'string') throw new Error(`a card answered the tap: ${tapped}`);
    await tapped.watching;

    expect(lastStart().spaceId).toBe(SPACE);
    expect(lastStart().input?.startsWith('@U0123ABCD restart the deploy\n\n(Sent from Slack')).toBe(
      true,
    );
  });
});

describe('a new direct message that names no space', () => {
  it('starts nothing and asks which space it is for, with a button per space and Discard', async () => {
    const message = dm('status?');

    expect((await send(message)).outcome).toBe('held_unplaced');

    expect(aflow.starts).toEqual([]);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0]).toMatchObject({ text: SPACE_QUESTION, threadTs: message.ts });
    expect(
      lastQuestion().elements.map((element) => element['value'] ?? element['action_id']),
    ).toEqual([SPACE, NIGHT_DESK, PLACE_DISCARD_ACTION]);
    expect(store.threadAt(CHANNEL, message.ts)).toBeUndefined();
  });

  // Plan 350 §6, S1: the apt115 replay, with Night Desk as apt115.
  it('asks after an answer from another space, and a tap starts it in the space chosen', async () => {
    const { result } = await sendStep(
      handler,
      { text: 'The night batch failed.' },
      { spaceId: NIGHT_DESK },
    );
    expect(result.status).toBe('SUCCEEDED');
    await send(dm('why?', { threadTs: postTs(slack.posts.length) }));
    expect(slack.posts.at(-1)?.text.startsWith(NIGHT_DESK_PREFIX)).toBe(true);
    const startsBefore = aflow.starts.length;

    const status = dm('status?');
    expect((await send(status)).outcome).toBe('held_unplaced');
    expect(aflow.starts).toHaveLength(startsBefore);

    expect(await tapSpace(SPACE)).toBe('placed');

    expect(lastStart()).toEqual({ spaceId: SPACE, input: 'status?' });
    expect(store.threadAt(CHANNEL, status.ts)?.spaceId).toBe(SPACE);
    expect(slack.posts.at(-1)).toEqual({
      channel: CHANNEL,
      text: `${PREFIX}The Helmsman answers: status?`,
      threadTs: status.ts,
    });
    expect(slack.updates.at(-1)?.text).toBe(
      `Sent to Trading Joe at the request of <@${OPERATOR}>.`,
    );
  });

  it('asks again after a message named a space and after an answer came, since neither sets anything', async () => {
    await send(dm('#night-desk status?'));
    expect(lastStart().spaceId).toBe(NIGHT_DESK);

    expect((await send(dm('and the queue?'))).outcome).toBe('held_unplaced');
    await tapSpace(SPACE);
    expect(lastStart()).toEqual({ spaceId: SPACE, input: 'and the queue?' });

    expect((await send(dm('and the orders?'))).outcome).toBe('held_unplaced');
    expect(aflow.starts).toHaveLength(2);
    const data = JSON.parse(readFileSync(storePath, 'utf8')) as Record<string, unknown>;
    expect(data).not.toHaveProperty('currentSpaces');
  });

  it('is asked about when it replies under a thread the app holds no record of', async () => {
    const reply = dm('chase them', { threadTs: '1700000000.777' });

    expect((await send(reply)).outcome).toBe('held_unplaced');

    expect(aflow.starts).toEqual([]);
    await tapSpace(NIGHT_DESK);
    expect(lastStart()).toEqual({ spaceId: NIGHT_DESK, input: 'chase them' });
    expect(store.threadAt(CHANNEL, '1700000000.777')?.spaceId).toBe(NIGHT_DESK);
  });

  it('sends nothing on Discard, and a later tap changes nothing', async () => {
    await send(dm('status?'));

    expect(await tapQuestion(PLACE_DISCARD_ACTION)).toBe('discarded');
    expect(await tapQuestion('place:space:0', SPACE)).toBe('already_decided');

    expect(aflow.starts).toEqual([]);
    expect(slack.posts.at(-1)?.text).toBe(PLACE_ALREADY_DECIDED);
    expect(readFileSync(storePath, 'utf8')).not.toContain('status?');
  });

  it('sends nothing to a space the operator does not reach, and keeps asking', async () => {
    await send(dm('status?'));

    expect(await tapQuestion(PLACE_SELECT_ACTION, BACK_OFFICE)).toBe('ignored');

    expect(aflow.starts).toEqual([]);
    expect(slack.posts.at(-1)?.text).toBe(PLACE_UNREACHABLE);
    expect(await tapSpace(SPACE)).toBe('placed');
  });

  it('keeps the message held when Aflow refuses the start, so a second tap sends it', async () => {
    await send(dm('status?'));
    let refuseStarts = true;
    api = createAflowApi({
      apiUrl: config.AFLOW_API_URL,
      apiKey: config.AFLOW_API_KEY,
      fetchImpl: (input, init) =>
        refuseStarts && init?.method === 'POST'
          ? Promise.resolve(new Response(JSON.stringify({ message: 'busy' }), { status: 503 }))
          : aflow.fetch(input, init),
    });
    conversations = new Conversations({
      store,
      slack,
      api,
      aflowUserId: OWNER,
      now: () => NOW,
      sleep: () => new Promise<void>((done) => setImmediate(done)),
      pollMs: 0,
    });

    expect(await tapSpace(SPACE)).not.toBe('placed');
    expect(store.threadAt(CHANNEL, slack.posts[0]?.threadTs ?? '')).toBeUndefined();

    refuseStarts = false;
    expect(await tapSpace(SPACE)).toBe('placed');
    expect(lastStart()).toEqual({ spaceId: SPACE, input: 'status?' });
  });

  // The fake's idempotency claim is keyed on the key alone, as the session route's is.
  it('starts in the second space chosen after a start whose outcome is unknown', async () => {
    const status = dm('status?');
    await send(status);
    let unknownOutcome = true;
    api = createAflowApi({
      apiUrl: config.AFLOW_API_URL,
      apiKey: config.AFLOW_API_KEY,
      fetchImpl: async (input, init) => {
        const answer = await aflow.fetch(input, init);
        if (!unknownOutcome || init?.method !== 'POST') return answer;
        unknownOutcome = false;
        return new Response(JSON.stringify({ message: 'gateway timeout' }), { status: 504 });
      },
    });
    conversations = new Conversations({
      store,
      slack,
      api,
      aflowUserId: OWNER,
      now: () => NOW,
      sleep: () => new Promise<void>((done) => setImmediate(done)),
      pollMs: 0,
    });

    expect(await tapSpace(SPACE)).toBe('outcome_unknown');
    const [landed] = [...aflow.sessions.keys()];

    expect(await tapSpace(NIGHT_DESK)).toBe('placed');

    expect(aflow.starts.map((start) => start.spaceId)).toEqual([SPACE, NIGHT_DESK]);
    expect(aflow.starts[0]?.idempotencyKey).not.toBe(aflow.starts[1]?.idempotencyKey);
    const thread = store.threadAt(CHANNEL, status.ts);
    expect(thread?.spaceId).toBe(NIGHT_DESK);
    expect(thread?.sessionId).not.toBe(landed);
    expect(aflow.sessions.size).toBe(2);
  });
});

describe('`spaces`', () => {
  it('lists the spaces the operator reaches with their slugs, none marked current', async () => {
    const message = dm('spaces');

    expect((await send(message)).outcome).toBe('spaces_listed');

    expect(aflow.starts).toEqual([]);
    expect(slack.posts).toEqual([
      {
        channel: CHANNEL,
        text: `${SPACES_HEADING}\n• Trading Joe \`#trading-joe\` — ${NO_DESCRIPTION}\n• Night Desk \`#night-desk\` — ${NO_DESCRIPTION}\n${ADDRESS_HINT}`,
        threadTs: message.ts,
      },
    ]);
  });

  it('marks no space after a message has named one', async () => {
    await send(dm('#night-desk status?'));
    await send(dm('Spaces'));

    expect(slack.posts.at(-1)?.text).toBe(
      `${SPACES_HEADING}\n• Trading Joe \`#trading-joe\` — ${NO_DESCRIPTION}\n• Night Desk \`#night-desk\` — ${NO_DESCRIPTION}\n${ADDRESS_HINT}`,
    );
  });

  it('shows the first line of a description saved in Space Settings on the next read, and stores none', async () => {
    aflow.descriptions.set(NIGHT_DESK, 'Overnight runs: deploys and alerts.\nThe pager rota.');
    await send(dm('spaces'));

    expect(slack.posts.at(-1)?.text).toBe(
      `${SPACES_HEADING}\n• Trading Joe \`#trading-joe\` — ${NO_DESCRIPTION}\n• Night Desk \`#night-desk\` — Overnight runs: deploys and alerts.\n${ADDRESS_HINT}`,
    );

    aflow.descriptions.set(NIGHT_DESK, 'Deploys only.');
    aflow.descriptions.set(SPACE, 'Trading & research.');
    await send(dm('spaces'));

    expect(slack.posts.at(-1)?.text).toBe(
      `${SPACES_HEADING}\n• Trading Joe \`#trading-joe\` — Trading &amp; research.\n• Night Desk \`#night-desk\` — Deploys only.\n${ADDRESS_HINT}`,
    );
    const stored = readFileSync(storePath, 'utf8');
    expect(stored).not.toContain('description');
    expect(stored).not.toContain('Overnight runs');
    expect(stored).not.toContain('Deploys only');
  });

  it('is answered at once however late it arrives, since it runs nothing', async () => {
    expect((await send(dm('spaces', { ageMs: 11 * MINUTE }))).outcome).toBe('spaces_listed');
  });
});

/** The exit question's post: its index, its timestamp and its one button. */
function lastExit() {
  const index = slack.posts.findLastIndex((post) =>
    ((post.blocks?.[1]?.['elements'] ?? []) as SlackBlock[]).some(
      (element) => element['action_id'] === EXIT_START_ACTION,
    ),
  );
  if (index < 0) throw new Error('no exit question was posted');
  const elements = (slack.posts[index]?.blocks?.[1]?.['elements'] ?? []) as SlackBlock[];
  return { index, ts: postTs(index + 1), button: elements[0] };
}

/** Taps **Start it in** on the last exit question, and waits for the watch it started. */
async function tapExit(value?: string): Promise<string> {
  const { ts, button } = lastExit();
  const tapped = await answerTap(
    {
      slackUserId: OPERATOR,
      channel: CHANNEL,
      messageTs: ts,
      actionId: EXIT_START_ACTION,
      value: value ?? String(button?.['value']),
    },
    deps(),
  );
  if (typeof tapped === 'string') throw new Error(`a card answered the tap: ${tapped}`);
  await tapped.watching;
  return tapped.outcome;
}

function inboundOutcomes(): string[] {
  const data = JSON.parse(readFileSync(storePath, 'utf8')) as {
    inbound: Array<{ outcome: string }>;
  };
  return data.inbound.map((entry) => entry.outcome);
}

describe('a reply in a thread that addresses another space (Plan 350 D7)', () => {
  // Plan 350 §6, S2, with Night Desk as apt115.
  it('under a run’s message is not sent, and Start it in Trading Joe starts it there in a new message', async () => {
    const { result } = await sendStep(
      handler,
      { text: 'The night batch failed.' },
      { spaceId: NIGHT_DESK },
    );
    expect(result.status).toBe('SUCCEEDED');
    const postedTs = postTs(slack.posts.length);
    const before = store.threadAt(CHANNEL, postedTs);

    const reply = dm('#trading-joe status?', { threadTs: postedTs });
    expect((await send(reply)).outcome).toBe('held_exit');

    expect(aflow.starts).toEqual([]);
    expect(aflow.resumes).toEqual([]);
    expect(slack.posts.at(-1)).toMatchObject({
      channel: CHANNEL,
      text: `${NIGHT_DESK_PREFIX}This thread stays with Night Desk, so this reply was not sent. Start it in Trading Joe as a new message?`,
      threadTs: postedTs,
    });
    expect(lastExit().button).toMatchObject({
      text: { type: 'plain_text', text: 'Start it in Trading Joe' },
      value: SPACE,
    });

    expect(await tapExit()).toBe('exited');

    const opened = slack.posts.findIndex(
      (post) => post.threadTs === undefined && post.text.includes(' wrote: '),
    );
    expect(slack.posts[opened]).toEqual({
      channel: CHANNEL,
      text: `${PREFIX}<@${OPERATOR}> wrote: status?`,
    });
    const openedTs = postTs(opened + 1);
    expect(lastStart()).toEqual({ spaceId: SPACE, input: 'status?' });
    expect(store.threadAt(CHANNEL, openedTs)?.spaceId).toBe(SPACE);
    expect(slack.posts.at(-1)).toEqual({
      channel: CHANNEL,
      text: `${PREFIX}The Helmsman answers: status?`,
      threadTs: openedTs,
    });
    expect(store.threadAt(CHANNEL, postedTs)).toEqual(before);
    expect(slack.updates.at(-1)?.text).toBe(
      `${NIGHT_DESK_PREFIX}Started in Trading Joe as a new message at the request of <@${OPERATOR}>. This thread stays as it was.`,
    );
    expect(inboundOutcomes()).toEqual(['exited']);
  });

  it('in a conversation’s thread leaves the conversation as it is, and its next reply continues it', async () => {
    const status = dm('#trading-joe status?');
    await send(status);
    const [session] = [...aflow.sessions.values()];

    expect((await send(dm('#night-desk restart it', { threadTs: status.ts }))).outcome).toBe(
      'held_exit',
    );
    expect(aflow.resumes).toEqual([]);
    expect(await tapExit()).toBe('exited');

    expect(lastStart()).toEqual({ spaceId: NIGHT_DESK, input: 'restart it' });
    expect(store.threadAt(CHANNEL, status.ts)).toMatchObject({
      spaceId: SPACE,
      sessionId: session?.id,
    });

    expect((await send(dm('and the queue?', { threadTs: status.ts }))).outcome).toBe('continued');
    expect(aflow.resumes.at(-1)).toMatchObject({
      sessionId: session?.id,
      body: { input: { input: 'and the queue?' } },
    });
  });

  it('changes nothing on a second tap', async () => {
    const status = dm('#trading-joe status?');
    await send(status);
    await send(dm('Night Desk: restart it', { threadTs: status.ts }));
    expect(await tapExit()).toBe('exited');

    expect(await tapExit()).toBe('already_decided');

    expect(aflow.starts).toHaveLength(2);
    expect(slack.posts.at(-1)?.text).toBe(`${PREFIX}${EXIT_ALREADY_DECIDED}`);
  });

  it('starts nothing in a space the operator does not reach, and keeps the reply held', async () => {
    const status = dm('#trading-joe status?');
    await send(status);
    await send(dm('#night-desk restart it', { threadTs: status.ts }));

    expect(await tapExit(BACK_OFFICE)).toBe('ignored');

    expect(aflow.starts).toHaveLength(1);
    expect(slack.posts.at(-1)?.text).toBe(`${PREFIX}${EXIT_UNREACHABLE}`);
    expect(await tapExit()).toBe('exited');
  });

  it('gets one question when it arrives late, and runs with its late line', async () => {
    const status = dm('#trading-joe status?');
    await send(status);

    const late = dm('#night-desk restart it', { threadTs: status.ts, ageMs: 11 * MINUTE });
    expect((await send(late)).outcome).toBe('held_exit');
    expect(slack.posts.at(-1)?.text).toBe(
      `${PREFIX}This arrived late, 11 minutes after it was sent. This thread stays with Trading Joe, so this reply was not sent. Start it in Night Desk as a new message?`,
    );

    expect(await tapExit()).toBe('exited');
    expect(lastStart().spaceId).toBe(NIGHT_DESK);
    expect(lastStart().input?.startsWith('restart it\n\n(Sent from Slack at')).toBe(true);
  });

  it('is not sent to the thread’s space when the spaces cannot be read', async () => {
    const status = dm('#trading-joe status?');
    await send(status);
    api = createAflowApi({
      apiUrl: config.AFLOW_API_URL,
      apiKey: config.AFLOW_API_KEY,
      fetchImpl: (input, init) =>
        new URL(String(input)).pathname === '/v1/spaces'
          ? Promise.resolve(new Response(JSON.stringify({ message: 'busy' }), { status: 503 }))
          : aflow.fetch(input, init),
    });
    conversations = new Conversations({ store, slack, api, aflowUserId: OWNER, now: () => NOW });

    expect((await send(dm('#night-desk restart it', { threadTs: status.ts }))).outcome).toBe(
      'not_sent',
    );

    expect(aflow.resumes).toEqual([]);
    expect(slack.posts.at(-1)?.text).toBe(`${PREFIX}${EXIT_UNREAD}`);
  });

  it('continues the thread’s conversation when it names the thread’s own space', async () => {
    const status = dm('#trading-joe status?');
    await send(status);

    expect((await send(dm('#trading-joe and now?', { threadTs: status.ts }))).outcome).toBe(
      'continued',
    );

    expect(aflow.resumes.at(-1)?.body).toMatchObject({
      input: { input: '#trading-joe and now?' },
    });
  });
});

describe('a reply in a thread', () => {
  it('sends `spaces` to the Helmsman as text', async () => {
    const status = dm('#trading-joe status?');
    await send(status);

    await send(dm('spaces', { threadTs: status.ts }));

    expect(aflow.resumes.at(-1)?.body).toMatchObject({ input: { input: 'spaces' } });
    expect(slack.posts.at(-1)?.text).toBe(`${PREFIX}The Helmsman answers: spaces`);
  });

  it('never lists the spaces or refuses an unknown one', async () => {
    const status = dm('#trading-joe status?');
    await send(status);

    await send(dm('#nowhere now', { threadTs: status.ts }));

    expect(slack.posts.some((post) => post.text.includes(UNKNOWN_SPACE))).toBe(false);
    expect(aflow.resumes.at(-1)?.body).toMatchObject({ input: { input: '#nowhere now' } });
    const data = JSON.parse(readFileSync(storePath, 'utf8')) as {
      inbound: Array<{ outcome: string }>;
    };
    expect(data.inbound.map((entry) => entry.outcome)).toEqual(['started', 'continued']);
  });
});
