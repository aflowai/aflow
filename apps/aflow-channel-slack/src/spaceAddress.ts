/**
 * Which space a new direct message speaks to (Plan 327 D4).
 *
 * A message outside a thread may name a space with its first word: `#slug`,
 * `@slug`, or the space's name and a colon. A slug matches exactly, and a name
 * matches whatever its case. The rest of the message is what the Helmsman
 * reads. A `#` or `@` word shaped as a slug that names no space the operator
 * reaches, or a name of a space they see and do not belong to, is not sent
 * anywhere. Any other opening is the message itself. So `Note: …`, `#1 …` and
 * a Slack mention of a member or a group stay text.
 *
 * A message that names no space goes nowhere until the operator chooses one
 * (Plan 350 D4). No current space and no home space stand in for a name, and
 * naming a space sets nothing for the next message. `spaces` alone lists the
 * spaces, each with the first line of its description (Plan 350 D6).
 */
import type { ListedSpace } from './aflowApi.js';
import { escapeMrkdwn } from './cards.js';

export type SpaceAddress =
  { kind: 'none' } | { kind: 'space'; space: ListedSpace; rest: string } | { kind: 'unknown' };

export const SPACES_COMMAND = 'spaces';

export const SPACES_HEADING = 'The spaces you can reach:';

export const NO_DESCRIPTION = '(no description)';

export const UNKNOWN_SPACE =
  'This names no space you can reach, so it was not sent. The spaces you can reach:';

export const ADDRESS_HINT =
  'Start a direct message with `#slug`, `@slug` or the space’s name and a colon to send it there. A message that names none is asked which space it is for.';

const SLUG_WORD = /^[#@](\S+)/;

/**
 * A space slug's shape (`SpaceSlugSchema`), read whatever its case so a slug
 * typed in capitals is refused rather than sent. A word with no letter, such
 * as `#1`, is a number and not a slug.
 */
const SLUG_SHAPE = /^[a-z0-9]+(-[a-z0-9]+)*$/i;
const HAS_LETTER = /[a-z]/i;

/** True when the message is `spaces` alone. */
export function isSpacesCommand(text: string): boolean {
  return text.trim().toLowerCase() === SPACES_COMMAND;
}

/**
 * The space the message's first word names, and the text after it.
 * `opensWithMention` is true when Slack sent the first word as a mention of a
 * member, a group or `@here`, which reads back as `@…` and names no space.
 */
export function parseSpaceAddress(
  text: string,
  spaces: readonly ListedSpace[],
  options: { opensWithMention?: boolean } = {},
): SpaceAddress {
  const typed = text.trimStart();
  const word = SLUG_WORD.exec(typed);
  if (word?.[1] !== undefined) {
    // A word such as `#night-desk:` ends with the punctuation that follows it.
    const slug = word[1].replace(/[:,]$/, '');
    const addresses =
      options.opensWithMention !== true && SLUG_SHAPE.test(slug) && HAS_LETTER.test(slug);
    if (!addresses) return { kind: 'none' };
    const space = spaces.find((entry) => entry.reachable && entry.slug === slug);
    if (space === undefined) return { kind: 'unknown' };
    return { kind: 'space', space, rest: typed.slice(word[0].length).trim() };
  }
  const lower = typed.toLowerCase();
  const named = [...spaces]
    .sort((a, b) => Number(b.reachable) - Number(a.reachable))
    .find((entry) => {
      const name = entry.name.trim().toLowerCase();
      return name !== '' && lower.startsWith(name) && /^\s*:/.test(typed.slice(name.length));
    });
  if (named === undefined) return { kind: 'none' };
  if (!named.reachable) return { kind: 'unknown' };
  const rest = typed.slice(named.name.trim().length).replace(/^\s*:/, '').trim();
  return { kind: 'space', space: named, rest };
}

/** One line per space the operator reaches, with its slug. */
export function spaceLines(spaces: readonly ListedSpace[]): string {
  return spaces
    .filter((space) => space.reachable)
    .map((space) => `• ${escapeMrkdwn(space.name)} \`#${space.slug}\``)
    .join('\n');
}

/**
 * The reply to `spaces`: each space the operator reaches with its slug and its
 * description's first line, or a mark where the space has none.
 */
export function spacesListText(spaces: readonly ListedSpace[]): string {
  const lines = spaces
    .filter((space) => space.reachable)
    .map(
      (space) =>
        `• ${escapeMrkdwn(space.name)} \`#${space.slug}\` — ` +
        (space.description === undefined ? NO_DESCRIPTION : escapeMrkdwn(space.description)),
    )
    .join('\n');
  return `${SPACES_HEADING}\n${lines}\n${ADDRESS_HINT}`;
}

/** The one fixed reply to a message that names a space the operator does not reach. */
export function unknownSpaceText(spaces: readonly ListedSpace[]): string {
  return `${UNKNOWN_SPACE}\n${spaceLines(spaces)}\n${ADDRESS_HINT}`;
}

/** The reply to a message that names a space and holds nothing else, which starts nothing. */
export function spaceOnlyText(space: ListedSpace): string {
  return (
    `This names ${escapeMrkdwn(space.name)} and holds no message, so nothing was sent. ` +
    `Write the message after the name: \`#${space.slug} what runs now?\``
  );
}
