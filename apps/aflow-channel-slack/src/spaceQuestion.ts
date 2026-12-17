/**
 * The question a message gets when it names no space (Plan 350 D4, S1).
 *
 * No current space and no home space stand in for a name, so the message is
 * held and the operator is asked which space it is for. The question offers a
 * button for each of the first few spaces the operator reaches, a select of
 * every one of them when there are more, and **Discard**. Each button carries
 * its space's id, and a tap is checked against the spaces the operator
 * reaches when it lands. The question names no space, because no space owns
 * the thread yet.
 */
import type { ListedSpace } from './aflowApi.js';
import { escapeMrkdwn } from './cards.js';
import type { SlackBlock } from './slack.js';

export const PLACE_ACTION_PREFIX = 'place:';
export const PLACE_SELECT_ACTION = 'place:select';
export const PLACE_DISCARD_ACTION = 'place:discard';

/** Buttons the question shows before the select takes over. */
export const PLACE_BUTTON_LIMIT = 3;
/** Slack's limit on a static select's options. */
const SELECT_OPTION_LIMIT = 100;

export const SPACE_QUESTION =
  'This names no space, so it was not sent. Which space is it for? You can also send it again with `#slug` first.';

export const PLACE_ALREADY_DECIDED = 'This message was already sent to a space or discarded.';

export const PLACE_BUSY = 'This message is on its way. Wait for the question to change.';

export const PLACE_UNREACHABLE =
  'That space is not one you can reach now, so nothing was sent. Choose another.';

export const THREAD_PLACED =
  'This thread already speaks for a space, so this was not sent. Send it again in the thread.';

/** True for a tap on the space question. */
export function isPlaceAction(actionId: string): boolean {
  return actionId.startsWith(PLACE_ACTION_PREFIX);
}

/** The id of the button that offers the `index`th space. Slack needs each one distinct. */
function placeButtonAction(index: number): string {
  return `${PLACE_ACTION_PREFIX}space:${String(index)}`;
}

/** The question's text, which says how late a late message arrived. */
export function spaceQuestionText(lateMinutes?: number): string {
  return lateMinutes === undefined
    ? SPACE_QUESTION
    : `This arrived late, ${String(lateMinutes)} minutes after it was sent. ${SPACE_QUESTION}`;
}

export function spaceQuestionBlocks(
  spaces: readonly ListedSpace[],
  lateMinutes?: number,
): SlackBlock[] {
  const reachable = spaces.filter((space) => space.reachable);
  const buttons = reachable.slice(0, PLACE_BUTTON_LIMIT).map((space, index) => ({
    type: 'button',
    action_id: placeButtonAction(index),
    text: { type: 'plain_text', text: space.name.slice(0, 75) },
    value: space.id,
  }));
  const select =
    reachable.length > PLACE_BUTTON_LIMIT
      ? [
          {
            type: 'static_select',
            action_id: PLACE_SELECT_ACTION,
            placeholder: { type: 'plain_text', text: 'Another space' },
            options: reachable.slice(0, SELECT_OPTION_LIMIT).map((space) => ({
              text: { type: 'plain_text', text: `${space.name} #${space.slug}`.slice(0, 75) },
              value: space.id,
            })),
          },
        ]
      : [];
  return [
    { type: 'section', text: { type: 'mrkdwn', text: spaceQuestionText(lateMinutes) } },
    {
      type: 'actions',
      elements: [
        ...buttons,
        ...select,
        {
          type: 'button',
          action_id: PLACE_DISCARD_ACTION,
          text: { type: 'plain_text', text: 'Discard' },
        },
      ],
    },
  ];
}

/** What the question says once the operator chose a space. */
export function placedNote(space: ListedSpace, slackUserId: string): string {
  return `Sent to ${escapeMrkdwn(space.name)} at the request of <@${slackUserId}>.`;
}

/** What the question says once the operator discarded the message. */
export function discardedNote(slackUserId: string): string {
  return `Discarded by <@${slackUserId}>. Nothing was sent.`;
}
