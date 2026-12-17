/**
 * The decision step (Plan 350 D4, S4). A new message that names no space goes
 * to `ai.decision.decide`, run in the home space. A sure pick starts there,
 * and its first answer carries the pick line and **Not this one**. An unsure
 * pick, a refusal and a failed call start nothing and ask. One reachable space
 * and a named space make no call. **Not this one** cancels the first session,
 * and the second space answers in the same thread under its stamp. Night Desk
 * stands in for apt115, as in `spaceRouting.test.ts`. The app's real API
 * client talks to a fake Aflow.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createAflowApi, type AflowApi } from '../aflowApi.js';
import type { ChannelSlackConfig } from '../config.js';
import { Conversations } from '../conversation.js';
import { answerInbound, answerTap, type InboundResult } from '../inbound.js';
import type { SlackBlock } from '../slack.js';
import { SPACE_QUESTION } from '../spaceQuestion.js';
import {
  MOVE_QUESTION,
  NOT_THIS_ONE_ACTION,
  PICK_CLOSED,
  PICK_MOVE_ACTION,
  PICK_OPERATION,
} from '../spacePick.js';
import { ChannelStore } from '../store.js';
import {
  OPERATOR,
  OWNER,
  PREFIX,
  SPACE,
  linkOperator,
  recordingSlack,
  type RecordingSlack,
} from './cardFixtures.js';
import {
  NIGHT_DESK,
  NIGHT_DESK_NAME,
  directMessage,
  fakeAflow,
  type FakeAflow,
} from './conversationFixtures.js';

const NOW = new Date('2026-11-01T09:00:00.000Z');
const NIGHT_DESK_PREFIX = `[${NIGHT_DESK_NAME}] `;
const CHANNEL = `D-${OPERATOR}`;
const APARTMENT = 'The apartment at 115: rent, repairs, the building’s door system.';
const PICK_LINE = `Picked [${NIGHT_DESK_NAME}] from its description.`;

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
  CHANNEL_SLACK_LINK_CODE_EXPIRES_AT: new Date(NOW.getTime() + 60_000).toISOString(),
};

let dir: string;
let storePath: string;
let store: ChannelStore;
let slack: RecordingSlack;
let aflow: FakeAflow;
let api: AflowApi;
let conversations: Conversations;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'channel-slack-pick-'));
  storePath = join(dir, 'store.json');
  store = ChannelStore.open(storePath, NOW);
  linkOperator(store);
  slack = recordingSlack();
  aflow = fakeAflow();
  aflow.descriptions.set(NIGHT_DESK, APARTMENT);
  aflow.descriptions.set(SPACE, 'Trading: the desk, its orders and its broker.');
  // A message about rent is the apartment's, and anything else is unclear.
  aflow.decide = (inputs) => {
    const message = (inputs['state'] as { message?: string } | undefined)?.message ?? '';
    return /rent/i.test(message)
      ? { spaceId: NIGHT_DESK, confidence: 0.92 }
      : { spaceId: SPACE, confidence: 0.4 };
  };
  api = createAflowApi({
    apiUrl: config.AFLOW_API_URL,
    apiKey: config.AFLOW_API_KEY,
    fetchImpl: aflow.fetch,
    sleep: () => Promise.resolve(),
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

async function send(message: ReturnType<typeof directMessage>): Promise<InboundResult> {
  const result = await answerInbound(message, deps());
  if ('watching' in result) await result.watching;
  return result;
}

let age = 0;
function dm(text: string, options: { threadTs?: string } = {}) {
  age += 1_000;
  return directMessage(OPERATOR, text, NOW, { ageMs: 60_000 - age, ...options });
}

function postTs(index: number): string {
  return `1700000000.00${String(index)}`;
}

function startsIn() {
  return aflow.starts.map((start) => ({
    spaceId: start.spaceId,
    input: (start.body['input'] as { input?: string } | undefined)?.input,
  }));
}

/** The actions of the post at `index`, counted from 1. */
function elementsOf(index: number): SlackBlock[] {
  const blocks = slack.posts[index - 1]?.blocks ?? [];
  const actions = blocks.find((block) => block['type'] === 'actions');
  return (actions?.['elements'] ?? []) as SlackBlock[];
}

async function tap(messageTs: string, actionId: string, value?: string): Promise<string> {
  const tapped = await answerTap(
    {
      slackUserId: OPERATOR,
      channel: CHANNEL,
      messageTs,
      actionId,
      ...(value === undefined ? {} : { value }),
    },
    deps(),
  );
  if (typeof tapped === 'string') throw new Error(`a card answered the tap: ${tapped}`);
  await tapped.watching;
  return tapped.outcome;
}

/** Sends the rent message, which the step places in Night Desk. */
async function sendRent() {
  const message = dm('Has the rent for December come in?');
  expect((await send(message)).outcome).toBe('started');
  return message;
}

describe('a sure pick (Plan 350 §7: no silent pick)', () => {
  it('sends a message about rent to the space whose description names the apartment', async () => {
    const message = await sendRent();

    expect(aflow.decisions).toHaveLength(1);
    const decision = aflow.decisions[0];
    // The home space runs the step and pays for it.
    expect(decision?.spaceId).toBe(SPACE);
    expect(decision?.operationId).toBe(PICK_OPERATION);
    expect(decision?.idempotencyKey).toBe(`slack-event:${message.eventId}:pick`);
    expect(decision?.inputs['state']).toEqual({ message: 'Has the rent for December come in?' });
    const question = (decision?.inputs['questions'] as Record<string, Record<string, unknown>>)[
      'space'
    ];
    expect(question?.['type']).toBe('choice');
    expect(question?.['options']).toEqual({
      [SPACE]: 'Trading Joe: Trading: the desk, its orders and its broker.',
      [NIGHT_DESK]: `Night Desk: ${APARTMENT}`,
    });

    expect(startsIn()).toEqual([
      { spaceId: NIGHT_DESK, input: 'Has the rent for December come in?' },
    ]);
    expect(store.threadAt(CHANNEL, message.ts)?.spaceId).toBe(NIGHT_DESK);
  });

  it('opens the first answer with the stamp and the pick line, and offers Not this one', async () => {
    const message = await sendRent();

    const answer = slack.posts.at(-1);
    expect(answer?.threadTs).toBe(message.ts);
    expect(answer?.text).toBe(
      `${NIGHT_DESK_PREFIX}${PICK_LINE}\nThe Helmsman answers: Has the rent for December come in?`,
    );
    expect(answer?.blocks?.[0]).toEqual({
      type: 'section',
      text: { type: 'mrkdwn', text: `${NIGHT_DESK_PREFIX}${PICK_LINE}` },
    });
    expect(elementsOf(slack.posts.length)).toEqual([
      expect.objectContaining({ action_id: NOT_THIS_ONE_ACTION, value: message.ts }),
    ]);
  });

  it('keeps the pick and its confidence on the inbound record', async () => {
    const message = await sendRent();

    const data = JSON.parse(readFileSync(storePath, 'utf8')) as {
      inbound: Array<{ eventId: string }>;
    };
    expect(data.inbound.find((entry) => entry.eventId === message.eventId)).toMatchObject({
      outcome: 'started',
      pick: { result: 'sure', spaceId: NIGHT_DESK, confidence: 0.92 },
    });
  });

  it('says the pick on the first answer only', async () => {
    const message = await sendRent();
    await send(dm('and November?', { threadTs: message.ts }));

    expect(slack.posts.at(-1)?.text).toBe(
      `${NIGHT_DESK_PREFIX}The Helmsman answers: and November?`,
    );
    expect(slack.posts.at(-1)?.blocks).toBeUndefined();
  });
});

describe('a pick that is not sure (Plan 350 §7: never a fixed default)', () => {
  it('starts nothing below the threshold and asks, the likeliest space first', async () => {
    const message = dm('status?');

    expect((await send(message)).outcome).toBe('held_unplaced');

    expect(aflow.starts).toEqual([]);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0]).toMatchObject({ text: SPACE_QUESTION, threadTs: message.ts });
    expect(elementsOf(1).map((element) => element['value'])).toEqual([
      SPACE,
      NIGHT_DESK,
      undefined,
    ]);
    expect(store.inboundOf(message.eventId)?.pick).toEqual({
      result: 'unsure',
      spaceId: SPACE,
      confidence: 0.4,
    });
  });

  it('starts nothing and asks when the step refuses', async () => {
    aflow.decide = () => 'refusal';
    const message = dm('Has the rent come in?');

    expect((await send(message)).outcome).toBe('held_unplaced');

    expect(aflow.starts).toEqual([]);
    expect(store.inboundOf(message.eventId)?.pick).toEqual({ result: 'refused' });
  });

  it('starts nothing and asks when the call fails', async () => {
    aflow.decide = () => 'fail';
    const message = dm('Has the rent come in?');

    expect((await send(message)).outcome).toBe('held_unplaced');

    expect(aflow.decisions).toHaveLength(1);
    expect(aflow.starts).toEqual([]);
    expect(slack.posts.map((post) => post.text)).toEqual([SPACE_QUESTION]);
    expect(store.inboundOf(message.eventId)?.pick).toEqual({ result: 'failed' });
  });
});

describe('no call to the decision step', () => {
  it('sends a message to the one space the operator reaches', async () => {
    aflow.notMember.add(SPACE);

    expect((await send(dm('status?'))).outcome).toBe('started');

    expect(aflow.decisions).toEqual([]);
    expect(startsIn()).toEqual([{ spaceId: NIGHT_DESK, input: 'status?' }]);
    expect(slack.posts.at(-1)?.text).toBe(`${NIGHT_DESK_PREFIX}The Helmsman answers: status?`);
    expect(slack.posts.at(-1)?.blocks).toBeUndefined();
  });

  it('when a message names its space (Plan 350 §7: the owner’s address wins)', async () => {
    await send(dm('#trading-joe has the rent come in?'));

    expect(aflow.decisions).toEqual([]);
    expect(startsIn()).toEqual([{ spaceId: SPACE, input: 'has the rent come in?' }]);
  });
});

describe('a reply under a parent the app cannot place', () => {
  it('gives the step the parent’s text as evidence', async () => {
    slack.parentOf = (_channel, threadTs) =>
      Promise.resolve({ ts: threadTs, text: 'Reminder: rent is due on the first.' });
    const reply = dm('did it come in?', { threadTs: '1700000000.777' });

    expect((await send(reply)).outcome).toBe('held_unplaced');

    expect(aflow.decisions[0]?.inputs['state']).toEqual({
      message: 'did it come in?',
      parent: 'Reminder: rent is due on the first.',
    });
  });
});

describe('Not this one', () => {
  it('cancels the first session, and the second space answers in the same thread under its stamp', async () => {
    const message = await sendRent();
    const first = store.threadAt(CHANNEL, message.ts)?.sessionId;

    expect(await tap(postTs(slack.posts.length), NOT_THIS_ONE_ACTION, message.ts)).toBe(
      'move_offered',
    );
    const offered = slack.posts.at(-1);
    expect(offered?.text).toBe(`${NIGHT_DESK_PREFIX}${MOVE_QUESTION}`);
    const options = (elementsOf(slack.posts.length)[0]?.['options'] ?? []) as SlackBlock[];
    expect(options.map((option) => option['value'])).toEqual([`${message.ts} ${SPACE}`]);

    expect(await tap(postTs(slack.posts.length), PICK_MOVE_ACTION, `${message.ts} ${SPACE}`)).toBe(
      'moved',
    );

    expect(aflow.cancels).toEqual([first]);
    expect(startsIn().at(-1)).toEqual({
      spaceId: SPACE,
      input: 'Has the rent for December come in?',
    });
    const thread = store.threadAt(CHANNEL, message.ts);
    expect(thread?.spaceId).toBe(SPACE);
    expect(thread?.sessionId).not.toBe(first);
    expect(slack.posts.at(-1)).toEqual({
      channel: CHANNEL,
      text: `${PREFIX}The Helmsman answers: Has the rent for December come in?`,
      threadTs: message.ts,
    });
    expect(slack.updates.at(-1)?.text).toBe(
      `Moved to Trading Joe at the request of <@${OPERATOR}>. The conversation in Night Desk was cancelled.`,
    );
    expect(store.inboundOf(message.eventId)?.pick).toMatchObject({
      result: 'sure',
      spaceId: NIGHT_DESK,
      notThisOne: SPACE,
    });

    // A reply continues the conversation in the space the operator chose.
    await send(dm('thanks', { threadTs: message.ts }));
    expect(slack.posts.at(-1)?.text).toBe(`${PREFIX}The Helmsman answers: thanks`);
  });

  it('moves nothing once the operator has replied in the thread', async () => {
    const message = await sendRent();
    const answerTs = postTs(slack.posts.length);
    expect((await send(dm('and November?', { threadTs: message.ts }))).outcome).toBe('continued');

    expect(await tap(answerTs, NOT_THIS_ONE_ACTION, message.ts)).toBe('already_decided');

    expect(slack.posts.at(-1)?.text).toBe(`${NIGHT_DESK_PREFIX}${PICK_CLOSED}`);
    expect(aflow.cancels).toEqual([]);
    expect(store.threadAt(CHANNEL, message.ts)?.pick).not.toHaveProperty('text');
  });

  it('keeps working after a reply refused because the thread is busy', async () => {
    const message = await sendRent();
    const answerTs = postTs(slack.posts.length);
    store.claimThread(CHANNEL, message.ts);
    expect((await send(dm('and November?', { threadTs: message.ts }))).outcome).toBe('busy');
    store.releaseThread(CHANNEL, message.ts);

    expect(store.threadAt(CHANNEL, message.ts)?.pick?.open).toBe(true);
    expect(await tap(answerTs, NOT_THIS_ONE_ACTION, message.ts)).toBe('move_offered');
  });

  it('keeps working after a reply that only watches the thread again', async () => {
    const message = await sendRent();
    const answerTs = postTs(slack.posts.length);
    const thread = store.threadAt(CHANNEL, message.ts);
    if (thread?.sessionId == null) throw new Error('the pick started no session');
    store.updateThread(thread, { status: 'idle' }, NOW);
    aflow.movePause(thread.sessionId);

    const reply = await answerInbound(dm('and November?', { threadTs: message.ts }), deps());
    expect(reply.outcome).toBe('busy');
    if ('watching' in reply) expect(await reply.watching).toBe('answered');

    expect(store.threadAt(CHANNEL, message.ts)?.pick?.open).toBe(true);
    expect(await tap(answerTs, NOT_THIS_ONE_ACTION, message.ts)).toBe('move_offered');
  });

  it('moves a thread once', async () => {
    const message = await sendRent();
    await tap(postTs(slack.posts.length), PICK_MOVE_ACTION, `${message.ts} ${SPACE}`);

    expect(await tap(postTs(slack.posts.length), NOT_THIS_ONE_ACTION, message.ts)).toBe(
      'already_decided',
    );
    expect(aflow.cancels).toHaveLength(1);
  });

  it('moves nothing to a space the operator does not reach', async () => {
    const message = await sendRent();
    aflow.notMember.add(SPACE);

    expect(await tap(postTs(slack.posts.length), PICK_MOVE_ACTION, `${message.ts} ${SPACE}`)).toBe(
      'ignored',
    );

    expect(aflow.cancels).toEqual([]);
    expect(store.threadAt(CHANNEL, message.ts)?.spaceId).toBe(NIGHT_DESK);
  });
});
