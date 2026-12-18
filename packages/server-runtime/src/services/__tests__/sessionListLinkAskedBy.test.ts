/**
 * A session an agent link started lists with the agent and space that asked,
 * read from the caller stamped in the hot state its row's snapshot holds.
 */
import { describe, expect, it } from 'vitest';

import { linkAskedByOfSnapshot } from '../sessionListProjection.js';

const CALLER = {
  callingSpaceId: '11111111-1111-4111-8111-111111111111',
  callingSpaceName: 'Trading Joe',
  callingAgentName: 'Helmsman',
  halfId: '33333333-3333-4333-8333-333333333333',
  callingSessionId: '66666666-6666-4666-8666-666666666666',
};

describe('linkAskedByOfSnapshot', () => {
  it('names the asking agent and its space from the stamped caller', () => {
    const snapshot = { runHotState: { linkCallerJson: JSON.stringify(CALLER) }, stepHotStates: {} };
    expect(linkAskedByOfSnapshot(snapshot)).toEqual({
      linkAskedBy: {
        spaceId: CALLER.callingSpaceId,
        spaceName: 'Trading Joe',
        agentName: 'Helmsman',
      },
    });
  });

  it('names no one for a session no link started, or a snapshot not yet written', () => {
    expect(linkAskedByOfSnapshot({ runHotState: {}, stepHotStates: {} })).toEqual({});
    expect(linkAskedByOfSnapshot(null)).toEqual({});
    expect(linkAskedByOfSnapshot({ runHotState: { linkCallerJson: 'not json' } })).toEqual({});
  });
});
