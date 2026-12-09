/** The Slack client's owner stamp on a post, and its read of a thread's parent. */
import { describe, expect, it } from 'vitest';

import { OWNER_STAMP_EVENT_TYPE, ownerStampMetadata, readOwnerStamp } from '../ownerStamp.js';
import { SlackApiError, createSlackClient } from '../slack.js';

interface Call {
  url: string;
  contentType: string | null;
  body: string;
}

function clientAnswering(answer: Record<string, unknown>) {
  const calls: Call[] = [];
  const slack = createSlackClient({
    botToken: 'xoxb-test',
    appToken: 'xapp-test',
    fetchImpl: (url, init) => {
      calls.push({
        url: String(url),
        contentType: new Headers(init?.headers).get('content-type'),
        body: String(init?.body),
      });
      return Promise.resolve(Response.json(answer));
    },
  });
  return { slack, calls };
}

describe('postMessage metadata', () => {
  it('sends the owner stamp as chat.postMessage metadata', async () => {
    const { slack, calls } = clientAnswering({ ok: true, channel: 'D-1', ts: '1.0' });

    await slack.postMessage('D-1', 'hello', {
      metadata: ownerStampMetadata({ spaceId: 'space-1', runId: 'run-1' }),
    });

    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({
      channel: 'D-1',
      text: 'hello',
      metadata: {
        event_type: OWNER_STAMP_EVENT_TYPE,
        event_payload: { v: 1, spaceId: 'space-1', runId: 'run-1' },
      },
    });
  });

  it('sends no metadata field when none is given', async () => {
    const { slack, calls } = clientAnswering({ ok: true, channel: 'D-1', ts: '1.0' });

    await slack.postMessage('D-1', 'hello');

    expect(JSON.parse(calls[0]?.body ?? '')).toEqual({ channel: 'D-1', text: 'hello' });
  });
});

describe('parentOf', () => {
  it('reads the parent with conversations.replies, form-encoded, limit 1 and all metadata', async () => {
    const { slack, calls } = clientAnswering({ ok: true, messages: [] });

    await slack.parentOf('D-1', '1700000000.000100');

    expect(calls).toEqual([
      {
        url: 'https://slack.com/api/conversations.replies',
        contentType: 'application/x-www-form-urlencoded; charset=utf-8',
        body: 'channel=D-1&ts=1700000000.000100&limit=1&include_all_metadata=true',
      },
    ]);
  });

  it('returns the parent, its author, its bot and its metadata', async () => {
    const { slack } = clientAnswering({
      ok: true,
      messages: [
        {
          ts: '1.0',
          text: 'The Anthropic key fails with 401.',
          user: 'U-BOT',
          bot_id: 'B-1',
          metadata: {
            event_type: OWNER_STAMP_EVENT_TYPE,
            event_payload: { v: 1, spaceId: 'ops' },
          },
        },
      ],
    });

    const parent = await slack.parentOf('D-1', '1.0');

    expect(parent).toEqual({
      ts: '1.0',
      text: 'The Anthropic key fails with 401.',
      user: 'U-BOT',
      botId: 'B-1',
      metadata: { event_type: OWNER_STAMP_EVENT_TYPE, event_payload: { v: 1, spaceId: 'ops' } },
    });
    expect(readOwnerStamp(parent?.metadata)).toEqual({ v: 1, spaceId: 'ops' });
  });

  it('returns nothing when the first message is not the parent at that timestamp', async () => {
    const { slack } = clientAnswering({ ok: true, messages: [{ ts: '2.0', text: 'other' }] });

    expect(await slack.parentOf('D-1', '1.0')).toBeUndefined();
  });

  it('rejects with the error Slack answers', async () => {
    const { slack } = clientAnswering({ ok: false, error: 'missing_scope' });

    await expect(slack.parentOf('D-1', '1.0')).rejects.toEqual(
      new SlackApiError('conversations.replies', 'missing_scope', false),
    );
  });
});

describe('readOwnerStamp', () => {
  it('reads no stamp from metadata of another event type', () => {
    expect(
      readOwnerStamp({ event_type: 'other', event_payload: { v: 1, spaceId: 'ops' } }),
    ).toBeUndefined();
  });

  it('reads no stamp from a payload without a space or of another version', () => {
    expect(
      readOwnerStamp({ event_type: OWNER_STAMP_EVENT_TYPE, event_payload: { v: 1 } }),
    ).toBeUndefined();
    expect(
      readOwnerStamp({
        event_type: OWNER_STAMP_EVENT_TYPE,
        event_payload: { v: 2, spaceId: 'ops' },
      }),
    ).toBeUndefined();
  });
});
