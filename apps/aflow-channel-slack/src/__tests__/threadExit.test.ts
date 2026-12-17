/**
 * The exit question a reply gets when it addresses another space (Plan 350
 * D7, S2): it names both spaces and offers one button, which carries the
 * other space's id.
 */
import { describe, expect, it } from 'vitest';

import type { ListedSpace } from '../aflowApi.js';
import { SLACK_TEXT_LIMIT, type SlackBlock } from '../slack.js';
import { isPlaceAction } from '../spaceQuestion.js';
import {
  EXIT_START_ACTION,
  exitMessageText,
  exitQuestionBlocks,
  exitQuestionText,
  isExitAction,
} from '../threadExit.js';

const TARGET: ListedSpace = {
  id: 'space-b',
  name: 'R&D <lab>',
  slug: 'r-and-d',
  reachable: true,
};

describe('the exit question', () => {
  it('names the thread’s space and the addressed one, escaped as mrkdwn', () => {
    expect(exitQuestionText('apt115', TARGET)).toBe(
      'This thread stays with apt115, so this reply was not sent. Start it in R&amp;D &lt;lab&gt; as a new message?',
    );
  });

  it('says how late a late reply arrived', () => {
    expect(exitQuestionText('apt115', TARGET, 12)).toMatch(
      /^This arrived late, 12 minutes after it was sent\. This thread stays with apt115/,
    );
  });

  it('offers one button, which carries the addressed space’s id', () => {
    const [section, actions] = exitQuestionBlocks('apt115', TARGET);
    expect(section?.['text']).toEqual({
      type: 'mrkdwn',
      text: exitQuestionText('apt115', TARGET),
    });
    expect(actions?.['elements'] as SlackBlock[]).toEqual([
      {
        type: 'button',
        action_id: EXIT_START_ACTION,
        text: { type: 'plain_text', text: 'Start it in R&D <lab>' },
        style: 'primary',
        value: 'space-b',
      },
    ]);
  });

  it('is told apart from the space question', () => {
    expect(isExitAction(EXIT_START_ACTION)).toBe(true);
    expect(isPlaceAction(EXIT_START_ACTION)).toBe(false);
    expect(isExitAction('place:space:0')).toBe(false);
  });
});

describe('the new message a tap posts', () => {
  it('opens with the space’s name, says who wrote it, and escapes the reply', () => {
    expect(exitMessageText('[Lab] ', 'U1', 'a < b & c')).toBe(
      '[Lab] <@U1> wrote: a &lt; b &amp; c',
    );
  });

  it('stays within Slack’s text limit', () => {
    expect(exitMessageText('[Lab] ', 'U1', 'x'.repeat(SLACK_TEXT_LIMIT))).toHaveLength(
      SLACK_TEXT_LIMIT,
    );
  });
});
