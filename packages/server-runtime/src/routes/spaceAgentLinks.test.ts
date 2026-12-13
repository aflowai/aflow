/** Plan 351 D1 — how the operator reads a half: its switches, its peer's, and which way is live. */
import { describe, expect, it } from 'vitest';
import { describeAgentLinkHalf } from './spaceAgentLinks.js';

const TJ = '11111111-1111-4111-8111-111111111111';
const FC = '22222222-2222-4222-8222-222222222222';
const at = new Date('2026-12-13T09:00:00Z');

function entry(
  half: { ask: boolean; answer: boolean },
  peerHalf: { ask: boolean; answer: boolean } | null,
) {
  return {
    half: {
      id: '33333333-3333-4333-8333-333333333333',
      spaceId: TJ,
      peerSpaceId: FC,
      createdBy: null,
      createdAt: at,
      updatedAt: at,
      ...half,
    },
    peer: {
      id: FC,
      name: 'Full Circle',
      slug: 'full-circle',
      description: null,
      ownerId: null,
      createdBy: null,
      defaultTargetKind: null,
      defaultTargetSystemRole: null,
      defaultTargetAgentId: null,
    },
    peerHalf:
      peerHalf === null
        ? null
        : {
            id: '44444444-4444-4444-8444-444444444444',
            spaceId: FC,
            peerSpaceId: TJ,
            createdBy: null,
            createdAt: at,
            updatedAt: at,
            ...peerHalf,
          },
  };
}

describe('describeAgentLinkHalf', () => {
  it('reports awaiting_peer until the peer binds its half', () => {
    expect(describeAgentLinkHalf(entry({ ask: true, answer: true }, null))).toMatchObject({
      status: 'awaiting_peer',
      peerBound: false,
      askLive: false,
      answerLive: false,
    });
  });

  it('is live both ways with both halves at their defaults', () => {
    expect(
      describeAgentLinkHalf(entry({ ask: true, answer: true }, { ask: true, answer: true })),
    ).toMatchObject({
      status: 'bound',
      askLive: true,
      answerLive: true,
      peerSpaceSlug: 'full-circle',
    });
  });

  it("withholds one direction when the peer's answer is off", () => {
    expect(
      describeAgentLinkHalf(entry({ ask: true, answer: true }, { ask: true, answer: false })),
    ).toMatchObject({ status: 'disabled', askLive: false, answerLive: true });
  });
});
