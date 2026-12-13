/**
 * The question a message that names no space gets (Plan 350 D4, S1): a
 * button for each of the first few spaces the operator reaches, a select of
 * every one of them when there are more, and Discard.
 */
import { describe, expect, it } from 'vitest';

import type { ListedSpace } from '../aflowApi.js';
import type { SlackBlock } from '../slack.js';
import {
  PLACE_BUTTON_LIMIT,
  PLACE_DISCARD_ACTION,
  PLACE_SELECT_ACTION,
  SPACE_QUESTION,
  isPlaceAction,
  spaceQuestionBlocks,
} from '../spaceQuestion.js';

function space(index: number, reachable = true): ListedSpace {
  return {
    id: `s-${String(index)}`,
    name: `Space ${String(index)}`,
    slug: `space-${String(index)}`,
    reachable,
  };
}

function controlsOf(blocks: SlackBlock[]): SlackBlock[] {
  return (blocks[1]?.['elements'] ?? []) as SlackBlock[];
}

describe('the space question', () => {
  it('offers a button per reachable space and Discard, with no select, when few are reachable', () => {
    const blocks = spaceQuestionBlocks([space(1), space(2, false), space(3)]);

    expect(blocks[0]).toEqual({ type: 'section', text: { type: 'mrkdwn', text: SPACE_QUESTION } });
    expect(controlsOf(blocks).map((control) => [control['action_id'], control['value']])).toEqual([
      ['place:space:0', 's-1'],
      ['place:space:1', 's-3'],
      [PLACE_DISCARD_ACTION, undefined],
    ]);
  });

  it('adds a select of every reachable space once there are more than the buttons hold', () => {
    const spaces = [space(1), space(2), space(3), space(4), space(5, false)];

    const controls = controlsOf(spaceQuestionBlocks(spaces));

    expect(controls.filter((control) => control['type'] === 'button')).toHaveLength(
      PLACE_BUTTON_LIMIT + 1,
    );
    const select = controls.find((control) => control['action_id'] === PLACE_SELECT_ACTION);
    expect((select?.['options'] as Array<{ value: string }>).map((option) => option.value)).toEqual(
      ['s-1', 's-2', 's-3', 's-4'],
    );
  });

  it('says how late a late message arrived', () => {
    const blocks = spaceQuestionBlocks([space(1)], 12);

    expect(blocks[0]).toMatchObject({
      text: { text: `This arrived late, 12 minutes after it was sent. ${SPACE_QUESTION}` },
    });
  });

  it('owns every action id it gives a control', () => {
    for (const control of controlsOf(
      spaceQuestionBlocks([space(1), space(2), space(3), space(4)]),
    )) {
      expect(isPlaceAction(String(control['action_id']))).toBe(true);
    }
    expect(isPlaceAction('late:run')).toBe(false);
  });
});
