/** What the decision step asks and how its answer reads (Plan 350 D4, S4). */
import { describe, expect, it } from 'vitest';

import type { ListedSpace } from '../aflowApi.js';
import {
  NOT_THIS_ONE_ACTION,
  PICK_THRESHOLD,
  isPickAction,
  pickInputs,
  pickLine,
  pickRecordOf,
  pickTapOf,
  pickedAnswerBlocks,
  readPick,
} from '../spacePick.js';

const JOE: ListedSpace = {
  id: 'space-joe',
  name: 'Trading Joe',
  slug: 'trading-joe',
  reachable: true,
  description: 'The trading desk.',
};
const APT: ListedSpace = {
  id: 'space-apt',
  name: 'apt115',
  slug: 'apt115',
  reachable: true,
  description: 'The apartment at 115: rent, repairs.',
};
const OPS: ListedSpace = { id: 'space-ops', name: 'Ops', slug: 'ops', reachable: true };

function choice(value: string, confidence: number, probabilities: Record<string, number>) {
  return {
    result: {
      result: {
        answers: {
          space: {
            type: 'choice',
            value,
            decidedValue: confidence >= PICK_THRESHOLD ? value : null,
            confidence,
            probabilities,
            decided: confidence >= PICK_THRESHOLD,
          },
        },
      },
    },
  };
}

describe('pickInputs', () => {
  it('asks one choice among the space ids, each its name and its description’s line', () => {
    expect(pickInputs('rent?', [JOE, APT, OPS])).toEqual({
      state: { message: 'rent?' },
      questions: {
        space: {
          type: 'choice',
          instructions: expect.any(String) as unknown,
          options: {
            'space-joe': 'Trading Joe: The trading desk.',
            'space-apt': 'apt115: The apartment at 115: rent, repairs.',
            'space-ops': 'Ops',
          },
          minConfidence: PICK_THRESHOLD,
        },
      },
    });
  });

  it('carries a reply’s parent beside the message', () => {
    expect(pickInputs('done?', [JOE, APT], 'The door is broken.')['state']).toEqual({
      message: 'done?',
      parent: 'The door is broken.',
    });
  });
});

describe('readPick', () => {
  it('is sure at or above the threshold, and ranks the spaces by probability', () => {
    const pick = readPick(choice('space-apt', 0.7, { 'space-apt': 0.7, 'space-ops': 0.2 }), [
      JOE,
      APT,
      OPS,
    ]);

    expect(pick.kind).toBe('sure');
    expect(pick.ranked.map((space) => space.id)).toEqual(['space-apt', 'space-ops', 'space-joe']);
    expect(pickRecordOf(pick)).toEqual({ result: 'sure', spaceId: 'space-apt', confidence: 0.7 });
  });

  it('is unsure below the threshold', () => {
    const pick = readPick(choice('space-apt', 0.69, { 'space-apt': 0.69 }), [JOE, APT]);

    expect(pickRecordOf(pick)).toEqual({
      result: 'unsure',
      spaceId: 'space-apt',
      confidence: 0.69,
    });
  });

  it('reads a refusal', () => {
    const output = {
      result: { answers: { space: { type: 'refusal', decidedValue: null, decided: false } } },
    };

    expect(readPick(output, [JOE, APT]).kind).toBe('refused');
  });

  it('fails on a space the operator does not reach, and on an output it cannot read', () => {
    expect(readPick(choice('space-gone', 0.95, {}), [JOE, APT]).kind).toBe('failed');
    expect(readPick({ result: 'nothing' }, [JOE, APT]).kind).toBe('failed');
  });
});

describe('the first answer of a picked thread', () => {
  it('opens with the stamp and the pick line, and ends with Not this one naming the thread', () => {
    const blocks = pickedAnswerBlocks('[apt115] ', pickLine('[apt115] ', true), 'Paid.', '1.2');

    expect(blocks).toEqual([
      {
        type: 'section',
        text: { type: 'mrkdwn', text: '[apt115] Picked [apt115] from its description.' },
      },
      { type: 'section', text: { type: 'mrkdwn', text: 'Paid.' } },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: NOT_THIS_ONE_ACTION,
            text: { type: 'plain_text', text: 'Not this one' },
            value: '1.2',
          },
        ],
      },
    ]);
    expect(isPickAction(NOT_THIS_ONE_ACTION)).toBe(true);
  });

  it('says the name when the step read no description', () => {
    expect(pickLine('[Ops] ', false)).toBe('Picked [Ops] from its name.');
  });
});

describe('pickTapOf', () => {
  it('reads the thread a button names, and the thread and space an option names', () => {
    expect(pickTapOf('1.2')).toEqual({ threadTs: '1.2' });
    expect(pickTapOf('1.2 space-joe')).toEqual({ threadTs: '1.2', spaceId: 'space-joe' });
    expect(pickTapOf(undefined)).toEqual({ threadTs: '' });
  });
});
