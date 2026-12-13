/**
 * The exit from a thread (Plan 350 D7, S2).
 *
 * A thread speaks for one space and never moves, an agent's thread included
 * (D2). A reply in it whose first word addresses another space the operator
 * reaches is therefore not sent anywhere, and it does not go to the thread's
 * space as text either. The app answers in the thread that the thread stays
 * with its space, with one button, **Start it in [Y]**. The button carries
 * the other space's id, and a tap is checked against the spaces the operator
 * reaches when it lands. The tap posts the reply as a new message in the
 * direct message channel and starts the conversation in that space there.
 */
import type { ListedSpace } from './aflowApi.js';
import { escapeMrkdwn } from './cards.js';
import { SLACK_TEXT_LIMIT, type SlackBlock } from './slack.js';

export const EXIT_START_ACTION = 'exit:start';

export const EXIT_ALREADY_DECIDED = 'This reply was already started in another space.';

export const EXIT_BUSY = 'This reply is on its way. Wait for the question to change.';

export const EXIT_UNREACHABLE =
  'That space is not one you can reach now, so nothing was sent. Send the reply again as a new message.';

export const EXIT_UNREAD =
  'This may name another space, and Aflow could not say which spaces you reach, so this reply was not sent. Send it again.';

export const EXIT_NOT_POSTED =
  'Slack refused the new message, so nothing was sent. Tap the button again.';

/** True for a tap on the exit question. */
export function isExitAction(actionId: string): boolean {
  return actionId === EXIT_START_ACTION;
}

/** The exit question's text, which names both spaces and says how late a late reply arrived. */
export function exitQuestionText(stays: string, target: ListedSpace, lateMinutes?: number): string {
  const late =
    lateMinutes === undefined
      ? ''
      : `This arrived late, ${String(lateMinutes)} minutes after it was sent. `;
  return (
    `${late}This thread stays with ${escapeMrkdwn(stays)}, so this reply was not sent. ` +
    `Start it in ${escapeMrkdwn(target.name)} as a new message?`
  );
}

export function exitQuestionBlocks(
  stays: string,
  target: ListedSpace,
  lateMinutes?: number,
): SlackBlock[] {
  return [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: exitQuestionText(stays, target, lateMinutes) },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          action_id: EXIT_START_ACTION,
          text: { type: 'plain_text', text: `Start it in ${target.name}`.slice(0, 75) },
          style: 'primary',
          value: target.id,
        },
      ],
    },
  ];
}

/**
 * The new message the tap posts, opened by the target space's name. It says
 * who wrote the reply, because the bot posts it.
 */
export function exitMessageText(prefix: string, slackUserId: string, text: string): string {
  return `${prefix}<@${slackUserId}> wrote: ${escapeMrkdwn(text)}`.slice(0, SLACK_TEXT_LIMIT);
}

/** What the exit question says once the tap started the reply in the other space. */
export function exitedNote(target: ListedSpace, slackUserId: string): string {
  return (
    `Started in ${escapeMrkdwn(target.name)} as a new message at the request of ` +
    `<@${slackUserId}>. This thread stays as it was.`
  );
}
