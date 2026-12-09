/** P0 of the thread routing design: what each measurement records, and the exit it reports. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ConversationEvent, RouteRefusal } from '../aflowApi.js';
import {
  MEASURE_SPACE_ID,
  formatRecord,
  measureThreadRouting,
  p0ExitMet,
  readStoreForMeasure,
  sendsDesignBack,
  type MeasureDeps,
} from '../measure.js';
import { readOwnerStamp } from '../ownerStamp.js';
import type { PostOptions, SlackMessageMetadata, ThreadParent } from '../slack.js';
import { ChannelStore } from '../store.js';
import { OPERATOR, SPACE, fakeApi, linkOperator } from './cardFixtures.js';

const DM = `D-${OPERATOR}`;
const OPERATOR_TS = '1700000100.000100';

interface FakeSlackWorld {
  /** What Slack keeps of each post's metadata. False drops it, as a workspace that kept none would. */
  keepsMetadata: boolean;
  /** The author Slack names on the operator's message. */
  operatorAuthor?: string;
  posts: Array<{ channel: string; text: string; options: PostOptions }>;
}

function deps(world: FakeSlackWorld, overrides: Partial<MeasureDeps> = {}): MeasureDeps {
  const metadataAt = new Map<string, SlackMessageMetadata>();
  let clock = Date.parse('2026-12-09T10:00:00.000Z');
  return {
    slack: {
      openDirectMessage: (userId) => Promise.resolve(`D-${userId}`),
      postMessage: (channel, text, options = {}) => {
        world.posts.push({ channel, text, options });
        const ts = `1700000200.00010${String(world.posts.length)}`;
        if (world.keepsMetadata && options.metadata !== undefined) {
          metadataAt.set(ts, options.metadata);
        }
        return Promise.resolve({ channel, ts });
      },
      updateMessage: () => Promise.resolve(),
      addReaction: () => Promise.resolve(),
      parentOf: (_channel, threadTs) => {
        if (threadTs === OPERATOR_TS) {
          const parent: ThreadParent = {
            ts: threadTs,
            text: 'status?',
            ...(world.operatorAuthor === undefined ? {} : { user: world.operatorAuthor }),
          };
          return Promise.resolve(parent);
        }
        const metadata = metadataAt.get(threadTs);
        return Promise.resolve({
          ts: threadTs,
          text: 'posted',
          botId: 'B-1',
          ...(metadata === undefined ? {} : { metadata }),
        });
      },
      openSocketModeUrl: () => Promise.resolve('wss://example.invalid'),
    },
    api: fakeApi(),
    slackUserId: OPERATOR,
    operatorMessage: { channel: DM, ts: OPERATOR_TS },
    now: () => new Date(clock),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    agentWaitMs: 60_000,
    pollMs: 2_000,
    ...overrides,
  };
}

function agentApi(events: ConversationEvent[] | RouteRefusal) {
  const starts: Array<{ spaceId: string; agentSlug: string | undefined }> = [];
  const api = {
    ...fakeApi(),
    spaces: () =>
      Promise.resolve({
        ok: true as const,
        homeSpaceId: SPACE,
        spaces: [{ id: SPACE, name: 'Ops', slug: 'ops', reachable: true }],
      }),
    startConversation: (spaceId: string, _text: string, _key: string, agentSlug?: string) => {
      starts.push({ spaceId, agentSlug });
      return Promise.resolve({ ok: true as const, sessionId: 'session-keeper' });
    },
    latestEvents: () =>
      Promise.resolve(Array.isArray(events) ? { ok: true as const, events } : events),
  };
  return { api, starts };
}

const PAUSE_WITH_ANSWER: ConversationEvent = {
  eventType: 'SessionPaused',
  timestamp: '2026-12-09T10:00:05.000Z',
  stepExecutionId: 'step-1',
  agentResponse: 'All green.',
  asksForReply: false,
  subflowWaiting: false,
};

describe('measureThreadRouting', () => {
  it('records yes for the stamp when Slack reads back the metadata it was posted with', async () => {
    const world: FakeSlackWorld = { keepsMetadata: true, operatorAuthor: OPERATOR, posts: [] };

    const record = await measureThreadRouting(deps(world));

    expect(record.stampReadsBack.answer).toBe('yes');
    expect(world.posts).toHaveLength(1);
    expect(world.posts[0]?.channel).toBe(DM);
    expect(readOwnerStamp(world.posts[0]?.options.metadata)?.spaceId).toBe(MEASURE_SPACE_ID);
  });

  it('records no for the stamp when the read returns the post without its metadata', async () => {
    const world: FakeSlackWorld = { keepsMetadata: false, operatorAuthor: OPERATOR, posts: [] };

    const record = await measureThreadRouting(deps(world));

    expect(record.stampReadsBack).toEqual({
      answer: 'no',
      detail: expect.stringContaining('no metadata') as unknown,
    });
    expect(sendsDesignBack(record)).toBe(true);
  });

  it("records whether the read names the operator as their own message's author", async () => {
    const named = await measureThreadRouting(
      deps({ keepsMetadata: true, operatorAuthor: OPERATOR, posts: [] }),
    );
    const unnamed = await measureThreadRouting(deps({ keepsMetadata: true, posts: [] }));

    expect(named.authorNamed.answer).toBe('yes');
    expect(unnamed.authorNamed.answer).toBe('no');
  });

  it('leaves the author unmeasured when the store holds no message the operator opened', async () => {
    const world: FakeSlackWorld = { keepsMetadata: true, operatorAuthor: OPERATOR, posts: [] };
    const without = deps(world);
    delete without.operatorMessage;

    const record = await measureThreadRouting(without);

    expect(record.authorNamed.answer).toBe('unmeasured');
    expect(p0ExitMet(record)).toBe(false);
  });

  it('starts the named agent through targetRef and records yes on a pause with its answer', async () => {
    const { api, starts } = agentApi([PAUSE_WITH_ANSWER]);
    const world: FakeSlackWorld = { keepsMetadata: true, operatorAuthor: OPERATOR, posts: [] };

    const record = await measureThreadRouting(
      deps(world, { api, agent: { spaceSlug: 'ops', agentSlug: 'keeper' } }),
    );

    expect(starts).toEqual([{ spaceId: SPACE, agentSlug: 'keeper' }]);
    expect(record.customAgentAnswers.answer).toBe('yes');
    expect(p0ExitMet(record)).toBe(true);
    expect(sendsDesignBack(record)).toBe(false);
    expect(formatRecord(record)).toContain('P0 has met its exit. P1 may start.');
  });

  it('records no when the agent ends without a pause that answers', async () => {
    const { api } = agentApi([
      {
        eventType: 'SessionCompleted',
        timestamp: '2026-12-09T10:00:05.000Z',
        asksForReply: false,
        subflowWaiting: false,
      },
    ]);
    const world: FakeSlackWorld = { keepsMetadata: true, operatorAuthor: OPERATOR, posts: [] };

    const record = await measureThreadRouting(
      deps(world, { api, agent: { spaceSlug: 'ops', agentSlug: 'keeper' } }),
    );

    expect(record.customAgentAnswers.answer).toBe('no');
  });

  it('records an error when the agent neither pauses nor ends in time', async () => {
    const { api } = agentApi([]);
    const world: FakeSlackWorld = { keepsMetadata: true, operatorAuthor: OPERATOR, posts: [] };

    const record = await measureThreadRouting(
      deps(world, { api, agent: { spaceSlug: 'ops', agentSlug: 'keeper' } }),
    );

    expect(record.customAgentAnswers.answer).toBe('error');
    expect(formatRecord(record)).toContain('P1 does not start.');
  });

  it('leaves the agent unmeasured when none is named', async () => {
    const world: FakeSlackWorld = { keepsMetadata: true, operatorAuthor: OPERATOR, posts: [] };

    const record = await measureThreadRouting(deps(world));

    expect(record.customAgentAnswers.answer).toBe('unmeasured');
    expect(p0ExitMet(record)).toBe(false);
  });
});

describe('readStoreForMeasure', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'channel-slack-measure-'));
    path = join(dir, 'channel-slack.store.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the linked user and the newest message the operator opened a thread with', () => {
    const store = ChannelStore.open(path, new Date());
    linkOperator(store);
    const now = Date.now();
    const at = (offsetMs: number) => new Date(now + offsetMs).toISOString();
    for (const [eventId, ts, threadTs, arrivedAt] of [
      ['E-1', '1.0', '1.0', at(-3000)],
      ['E-2', '2.0', '2.0', at(-2000)],
      ['E-3', '3.0', '2.0', at(-1000)],
    ] as const) {
      store.claimInbound({
        eventId,
        channel: DM,
        ts,
        threadTs,
        sentAt: arrivedAt,
        arrivedAt,
        ageMs: 0,
        outcome: 'started',
      });
    }
    const before = readFileSync(path, 'utf8');

    expect(readStoreForMeasure(path)).toEqual({
      slackUserId: OPERATOR,
      operatorMessage: { channel: DM, ts: '2.0' },
    });
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('reads nothing from a store with no link or no file', () => {
    writeFileSync(path, JSON.stringify({ link: null, inbound: [] }));

    expect(readStoreForMeasure(path)).toBeUndefined();
    expect(readStoreForMeasure(join(dir, 'missing.json'))).toBeUndefined();
  });
});
