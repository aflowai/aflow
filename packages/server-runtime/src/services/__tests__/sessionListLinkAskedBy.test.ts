/**
 * A session an agent link started lists with the agent and space that asked,
 * read from the row's link_asked_by column. The projection writes that column
 * at every status, so the reader takes it whatever the row's status says.
 */
import { describe, expect, it } from 'vitest';

import { linkAskedByOfRow } from '../sessionListProjection.js';

const ASKER = {
  spaceId: '11111111-1111-4111-8111-111111111111',
  spaceName: 'Trading Joe',
  agentName: 'Helmsman',
};

describe('linkAskedByOfRow', () => {
  it('names the asking agent and its space from the column', () => {
    expect(linkAskedByOfRow(ASKER)).toEqual({ linkAskedBy: ASKER });
  });

  it('names no one for a session no link started, or a value that is not a party', () => {
    expect(linkAskedByOfRow(null)).toEqual({});
    expect(linkAskedByOfRow(undefined)).toEqual({});
    expect(linkAskedByOfRow({ spaceId: ASKER.spaceId })).toEqual({});
    expect(linkAskedByOfRow({ ...ASKER, agentName: '' })).toEqual({});
  });
});
