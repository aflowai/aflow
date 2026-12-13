/**
 * The decision step (Plan 350 D4, S4).
 *
 * A new message that names no space, or a reply under a parent the app cannot
 * place, goes to `ai.decision.decide`. The step reads the message, the
 * parent's text when there is one, and each reachable space's name and the
 * first line of its description. It answers one `choice` question whose values
 * are the space ids. The home space runs the step and pays for it, and is
 * never its destination for that reason.
 *
 * - One reachable space makes no call. It is the only choice, not a default.
 * - A pick at or above `PICK_THRESHOLD` starts the conversation there. Its
 *   first answer opens with the pick line and carries **Not this one**.
 * - A pick below it, a refusal or a failed call starts nothing. The operator
 *   is asked, with the likeliest spaces first.
 *
 * **Not this one** offers a select of the other reachable spaces. A choice
 * cancels the first session and starts the same message in the chosen space,
 * in the same thread. It works until the operator's first reply there.
 */
import { DecisionAnswerSchema } from '@aflow/schemas';

import type { AflowApi, ListedSpace } from './aflowApi.js';
import { escapeMrkdwn } from './cards.js';
import type { SlackBlock } from './slack.js';
import type { ThreadPick } from './store.js';
import { slackMrkdwnPieces } from './slackMrkdwn.js';

/** Plan 350 §8 point 3: start at 0.7, and set it again from the `inbound` record. */
export const PICK_THRESHOLD = 0.7;

export const PICK_OPERATION = 'ai.decision.decide';
const PICK_QUESTION = 'space';
/** The step's limit on a choice's options. */
const CHOICE_LIMIT = 255;
/** Slack's limit on a static select's options. */
const SELECT_OPTION_LIMIT = 100;
const SECTION_TEXT_MAX = 3_000;
/** Leaves room under Slack's 50 blocks for the pick line and the button. */
const ANSWER_SECTIONS_MAX = 40;

export const PICK_ACTION_PREFIX = 'pick:';
export const NOT_THIS_ONE_ACTION = 'pick:not-this-one';
export const PICK_MOVE_ACTION = 'pick:move';

export const MOVE_QUESTION =
  'Which space is this message for? The conversation here is cancelled, and the message starts again there in this thread.';

export const PICK_CLOSED =
  'This thread already has your reply or a move, so it stays with its space. Send a new message that starts with `#slug` to reach another space.';

export const NO_OTHER_SPACE = 'You can reach no other space, so this thread stays where it is.';

/** What the decision step made of a message, as the `inbound` record keeps it. */
export type PickResult = 'sure' | 'unsure' | 'refused' | 'failed';

export type SpacePick =
  | { kind: 'sure'; space: ListedSpace; confidence: number; ranked: ListedSpace[] }
  | {
      kind: Exclude<PickResult, 'sure'>;
      ranked: ListedSpace[];
      spaceId?: string;
      confidence?: number;
    };

/** True for a tap on **Not this one** or on its select. */
export function isPickAction(actionId: string): boolean {
  return actionId.startsWith(PICK_ACTION_PREFIX);
}

/** The step's input: the message as state, and one choice among the reachable spaces. */
export function pickInputs(
  text: string,
  reachable: readonly ListedSpace[],
  parentText?: string,
): Record<string, unknown> {
  return {
    state: parentText === undefined ? { message: text } : { message: text, parent: parentText },
    questions: {
      [PICK_QUESTION]: {
        type: 'choice',
        instructions:
          'Which space is this message from the owner for? Each option is one space: its name, then what it is for. A `parent` is the message the owner replied under.',
        options: Object.fromEntries(
          reachable
            .slice(0, CHOICE_LIMIT)
            .map((space) => [
              space.id,
              space.description === undefined ? space.name : `${space.name}: ${space.description}`,
            ]),
        ),
        minConfidence: PICK_THRESHOLD,
      },
    },
  };
}

/**
 * The operation's output inside the runner session's output. The runner's
 * flow maps it to `result`, and a step envelope nests it under `result` again.
 */
function decisionOutputOf(output: unknown): unknown {
  let value = output;
  for (let depth = 0; depth < 3; depth += 1) {
    if (typeof value !== 'object' || value === null || 'answers' in value) break;
    if (!('result' in value)) break;
    value = value.result;
  }
  return value;
}

/** `reachable` with the likeliest first, by the step's probabilities. */
function rankedBy(
  reachable: readonly ListedSpace[],
  probabilities: Readonly<Record<string, number>>,
): ListedSpace[] {
  return [...reachable].sort((a, b) => (probabilities[b.id] ?? 0) - (probabilities[a.id] ?? 0));
}

/** What the step's output says, read against the spaces the operator reaches. */
export function readPick(output: unknown, reachable: readonly ListedSpace[]): SpacePick {
  const answers = (decisionOutputOf(output) as { answers?: Record<string, unknown> } | undefined)
    ?.answers;
  const answer = DecisionAnswerSchema.safeParse(answers?.[PICK_QUESTION]);
  if (!answer.success) return { kind: 'failed', ranked: [...reachable] };
  if (answer.data.type === 'refusal') return { kind: 'refused', ranked: [...reachable] };
  if (answer.data.type !== 'choice') return { kind: 'failed', ranked: [...reachable] };
  const { value, confidence, probabilities } = answer.data;
  const ranked = rankedBy(reachable, probabilities);
  const space = reachable.find((entry) => entry.id === value);
  if (space === undefined) return { kind: 'failed', ranked };
  if (confidence < PICK_THRESHOLD) return { kind: 'unsure', ranked, spaceId: value, confidence };
  return { kind: 'sure', space, confidence, ranked };
}

/**
 * Runs the decision step for a message in the home space: the tenant's
 * default space where the operator reaches it, else the first they reach.
 * `reachable` holds two spaces or more. A step that cannot run is `failed`.
 */
export async function pickSpace(
  api: Pick<AflowApi, 'defaultSpaceId' | 'runOperation'>,
  text: string,
  reachable: readonly ListedSpace[],
  idempotencyKey: string,
  parentText?: string,
): Promise<SpacePick> {
  const home = await api.defaultSpaceId();
  if (!home.ok) return { kind: 'failed', ranked: [...reachable] };
  const billing = reachable.find((space) => space.id === home.spaceId) ?? reachable[0];
  if (billing === undefined) return { kind: 'failed', ranked: [] };
  const ran = await api.runOperation(
    billing.id,
    PICK_OPERATION,
    pickInputs(text, reachable, parentText),
    idempotencyKey,
  );
  return ran.ok ? readPick(ran.output, reachable) : { kind: 'failed', ranked: [...reachable] };
}

/** The pick as the `inbound` record keeps it. */
export function pickRecordOf(pick: SpacePick): {
  result: PickResult;
  spaceId?: string;
  confidence?: number;
} {
  if (pick.kind === 'sure') {
    return { result: 'sure', spaceId: pick.space.id, confidence: pick.confidence };
  }
  return {
    result: pick.kind,
    ...(pick.spaceId === undefined ? {} : { spaceId: pick.spaceId }),
    ...(pick.confidence === undefined ? {} : { confidence: pick.confidence }),
  };
}

/** The line that opens a picked thread's first answer, after the stamp. */
export function pickLine(stamp: string, described: boolean): string {
  return `Picked ${stamp.trim()} from its ${described ? 'description' : 'name'}.`;
}

/**
 * The first answer in a picked thread: the stamp and the pick line, the
 * answer, and **Not this one**. The button carries the thread, so a tap finds
 * it without a record of the answer's own timestamp.
 */
export function pickedAnswerBlocks(
  stamp: string,
  line: string,
  answer: string,
  threadTs: string,
): SlackBlock[] {
  const pieces = slackMrkdwnPieces(answer, ANSWER_SECTIONS_MAX, SECTION_TEXT_MAX, '…');
  return [
    { type: 'section', text: { type: 'mrkdwn', text: `${stamp}${line}` } },
    ...pieces.map((piece) => ({ type: 'section', text: { type: 'mrkdwn', text: piece } })),
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          action_id: NOT_THIS_ONE_ACTION,
          text: { type: 'plain_text', text: 'Not this one' },
          value: threadTs,
        },
      ],
    },
  ];
}

/** The select **Not this one** opens: every other reachable space, each carrying the thread. */
export function moveQuestionBlocks(others: readonly ListedSpace[], threadTs: string): SlackBlock[] {
  return [
    { type: 'section', text: { type: 'mrkdwn', text: MOVE_QUESTION } },
    {
      type: 'actions',
      elements: [
        {
          type: 'static_select',
          action_id: PICK_MOVE_ACTION,
          placeholder: { type: 'plain_text', text: 'Another space' },
          options: others.slice(0, SELECT_OPTION_LIMIT).map((space) => ({
            text: { type: 'plain_text', text: `${space.name} #${space.slug}`.slice(0, 75) },
            value: `${threadTs} ${space.id}`,
          })),
        },
      ],
    },
  ];
}

/** The thread and the space a tap names. The button names the thread alone. */
export function pickTapOf(value: string | undefined): { threadTs: string; spaceId?: string } {
  const [threadTs = '', spaceId] = (value ?? '').split(' ');
  return spaceId === undefined || spaceId === '' ? { threadTs } : { threadTs, spaceId };
}

/** What the select says once the message moved. */
export function movedNote(from: string, to: ListedSpace, slackUserId: string): string {
  return (
    `Moved to ${escapeMrkdwn(to.name)} at the request of <@${slackUserId}>. ` +
    `The conversation in ${escapeMrkdwn(from)} was cancelled.`
  );
}

/** A pick that no longer moves, which keeps no text. */
export function closedPick({ eventId, shown, described }: ThreadPick): ThreadPick {
  return { eventId, open: false, shown, described };
}
