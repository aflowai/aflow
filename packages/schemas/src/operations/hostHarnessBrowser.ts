/**
 * A harness run's browser (Plan 320 D11): what `host.harness.run` asks for in
 * `browser`, and what its `browserLog` records of each call.
 */
import { z } from 'zod';
import { PayloadRefSchema } from '../runtime/payloadRef.js';
import { DeclaredBrowserProfileIdSchema, EPHEMERAL_BROWSER_PROFILE } from './browserProfile.js';

export const HostHarnessBrowserSchema = z
  .object({
    profile: z
      .union([z.literal(EPHEMERAL_BROWSER_PROFILE), DeclaredBrowserProfileIdSchema])
      .describe(
        '`ephemeral` — the default choice — is a browser made for this run and deleted with ' +
          'it: no sign-ins, its own Chrome, and it reaches only the hosts this harness may reach ' +
          'and, on this machine, the loopback port of the preview the executor started for this ' +
          'run (`preview: true`, at `previewUrl`) — or, on a run without one, the loopback ports ' +
          'the operator declared for the harness. The harness never starts a server. ' +
          'A profile id names one the machine declares ' +
          'and this space may use, with its sign-ins, posture and origin rules; it never ' +
          "reaches this machine's own servers.",
      ),
  })
  .describe(
    "A browser for the harness, driven through the operator's Chrome on this machine with the " +
      'same rules as the `browser.page.*` operations: open, navigate, snapshot, read, ' +
      'screenshot, act, list and close as tools, and script evaluation on `ephemeral` only. ' +
      'Ask for one, with `preview: true`, when a UI should be looked at, and leave it out ' +
      'otherwise. `previewUrl` serves the commit the run started from — for a commission its ' +
      'base, the app before the change; for a review the committed range, the change as it ' +
      "will be pushed — and never the harness's own uncommitted edits, which no agent sees " +
      "through it. The preview runs unconfined, with the operator's reach, by the operator's " +
      "ruling: a deliberate step beyond the checks' sandbox, because that sandbox cannot listen " +
      "on loopback on macOS and because the loop's agents already act with the operator's own " +
      'posture, so a stricter one would only add friction to the review. Absent, the harness ' +
      'has no browser.',
  );

/** One browser call a harness made, as `browserLog` records it. Typed text is recorded by length only. */
export const HarnessBrowserLogRecordSchema = z.object({
  at: z.string().describe('When the call ended, ISO 8601.'),
  profile: z.string().describe('`ephemeral`, or the id of the machine profile the run asked for.'),
  action: z.string().describe('The tool called: open, navigate, act, screenshot, evaluate, …'),
  pageId: z.string().optional(),
  origin: z.string().optional().describe('The origin of the page the call ended on.'),
  element: z
    .object({ role: z.string(), name: z.string().optional() })
    .optional()
    .describe('The element acted on, as the outline named it.'),
  typedCharacters: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('For a `type` action: how many characters were entered. Never the text.'),
  outcome: z
    .enum(['performed', 'uncertain_outcome', 'read', 'refused', 'failed', 'abandoned'])
    .describe(
      '`performed`: the call changed or opened a page, or ran a script in one, which can. ' +
        '`read`: it only looked. ' +
        '`uncertain_outcome`: as the operation reports it. `refused`: a rule, posture or ' +
        'ownership check stopped it. `failed`: it was allowed and did not complete. ' +
        '`abandoned`: the run ended with the call still in flight; recorded when the run ' +
        'ended, its answer reached no one, and a page it opened was closed as soon as it ' +
        'existed.',
    ),
  code: z.string().optional().describe('The refusal or failure code, when there is one.'),
  screenshot: PayloadRefSchema.optional().describe(
    'For a screenshot: the image the harness was shown, stored as a payload of its own.',
  ),
});
export type HarnessBrowserLogRecord = z.infer<typeof HarnessBrowserLogRecordSchema>;
