/**
 * A pull request's title and body, composed from the branch it carries.
 *
 * The branch is described as a whole — every commit the push sends, oldest
 * first — rather than by the round that published last, and beside it what
 * read the branch and what it leaves: the review rounds' findings, closed and
 * left open, the folder's checks, and what its commissions said they did not
 * do. None of that is in any one commit, and a reader acting on the pull
 * request needs each of it.
 */
import {
  type AfterReview,
  type AfterReviewOverrideRecord,
  type FindingClosure,
  HOST_COMMIT_RANGE_PATTERN,
  type HostCommitDescribeCommit,
  type HostCommitDescribeInput,
  LOCAL_PUBLISH_PULL_REQUEST_MARKER,
  PULL_REQUEST_BODY_CAP_CHARS,
  type PullRequestCheckRun,
  heldClosedFindings,
  type PullRequestFinding,
  type PullRequestReviewRecord,
  pullRequestReviewRecord,
  splitReviewFindings,
} from '@aflow/schemas';

import { messageBody } from './branchCommit.js';
import { resolveRangeEnd } from './commitScan.js';
import { APPLY_OUTPUT_CAP_BYTES, git, WorktreeError } from './worktree.js';

/**
 * Every commit of the range, oldest first, with its subject and the rest of
 * its message. Read as `log` formats it, which ends a message at a NUL byte:
 * this is text for a person, and the scan reads the objects themselves.
 */
export async function readRangeCommits(
  root: string,
  range: string,
): Promise<HostCommitDescribeCommit[]> {
  const ends = HOST_COMMIT_RANGE_PATTERN.exec(range);
  if (ends?.[1] === undefined || ends[2] === undefined) {
    throw new WorktreeError(`\`${range}\` is not a range of two shas.`, 'unknown_ref');
  }
  const base = await resolveRangeEnd(root, ends[1]);
  const head = await resolveRangeEnd(root, ends[2]);
  const log = await git(
    root,
    [
      '-c',
      'log.showSignature=false',
      'log',
      '--no-color',
      '--reverse',
      '--topo-order',
      '--format=%H%x00%B%x00',
      `${base}..${head}`,
    ],
    APPLY_OUTPUT_CAP_BYTES,
  );
  const fields = log.split('\0');
  const commits: HostCommitDescribeCommit[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const message = (fields[index + 1] ?? '').replace(/\n+$/, '');
    const body = messageBody(message);
    commits.push({
      sha: (fields[index] ?? '').trim(),
      subject: message.split('\n', 1)[0] ?? '',
      ...(body !== undefined ? { body } : {}),
    });
  }
  if (commits.length === 0) {
    throw new WorktreeError(
      `\`${base}..${head}\` holds no commit, so there is no change to describe.`,
      'unknown_ref',
    );
  }
  return commits;
}

/** What closes a section's account of the commits where GitHub's limit cuts it. */
const CHANGES_CUT_NOTE =
  "\n\nThe account stops here, at the length GitHub takes for a pull request's body; " +
  "every commit's whole message is on the branch.";

/** The least of the account of the commits a body keeps: its heading, and the note saying it stops. */
const CHANGES_LEAST = `## What changes${CHANGES_CUT_NOTE}`;

/**
 * The most of a person's summary, and of the account of the commits, a body
 * keeps before the findings are listed: each is kept whole up to this, so no
 * length of findings cuts either to its heading, and either grows past it
 * into whatever room the findings leave.
 */
export const SUMMARY_KEPT_BESIDE_FINDINGS = 4_000;
export const CHANGES_KEPT_BESIDE_FINDINGS = 8_000;

/** What closes a person's summary where the rest of the body leaves it too little room. */
const SUMMARY_CUT_NOTE =
  "\n\nThe summary stops here, at the room GitHub's limit leaves it beside the rest of the description.";

/** What closes a section of the record cut to the room the verification leaves it. */
const RECORD_CUT_NOTE =
  "\n\nThis section stops here, at the room the body's limit leaves it beside the verification; the publication's run holds the whole of it.";

/** What closes the review's summary cut to the room the decision and the verification leave it. */
const REVIEW_CUT_NOTE =
  "\n\nThe review's summary stops here, at the room the body's limit leaves it beside the decision and the verification; the review's run holds the whole of it.";

/** What closes a body cut whole, where even the rest of it is past the limit. */
const BODY_CUT_NOTE =
  "\n\nThe description stops here, at the length GitHub takes for a pull request's body.";

const SECTION_BREAK = '\n\n';

/** `text` held to `max` characters, cut at a line where one is in reach, with `note` saying so. */
function fit(text: string, max: number, note: string): string {
  if (text.length <= max) return text;
  const room = Math.max(0, max - note.length);
  const lineEnd = text.lastIndexOf('\n', room);
  return `${text.slice(0, lineEnd > 0 ? lineEnd : room)}${note}`;
}

/**
 * The fence left open at the end of `text`, or none. A line of three or more
 * backticks opens a fence, and only a line of as many or more closes it, as
 * CommonMark reads them.
 */
function openFence(text: string): string | undefined {
  let open: string | undefined;
  for (const line of text.split('\n')) {
    if (open === undefined) {
      open = /^ {0,3}(`{3,})[^`]*$/.exec(line)?.[1];
    } else {
      const close = /^ {0,3}(`{3,}) *$/.exec(line)?.[1];
      if (close !== undefined && close.length >= open.length) open = undefined;
    }
  }
  return open;
}

/**
 * `fit` for text holding fenced output. Where the cut falls inside a fence,
 * the closing fence goes before the note, so every section after it renders
 * as Markdown and not as code.
 */
function fitFenced(text: string, max: number, note: string): string {
  const kept = fit(text, max, note);
  if (kept === text) return kept;
  const fence = openFence(kept.slice(0, kept.length - note.length));
  if (fence === undefined) return kept;
  const shorter = fit(text, max - fence.length - 1, note);
  const cut = shorter.slice(0, shorter.length - note.length);
  const open = openFence(cut);
  return open === undefined ? shorter : `${cut}\n${open}${note}`;
}

/** A fence no run of backticks inside `text` can close. */
function fenced(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text.replace(/\n+$/, '')}\n${fence}`;
}

function changesSection(commits: readonly HostCommitDescribeCommit[]): string {
  const parts = commits.map((commit) =>
    commit.body === undefined
      ? `### ${commit.subject}`
      : `### ${commit.subject}${SECTION_BREAK}${commit.body}`,
  );
  return ['## What changes', ...parts].join(SECTION_BREAK);
}

function findingLine(finding: PullRequestFinding): string {
  const where =
    finding.line === undefined ? finding.file : `${finding.file}:${String(finding.line)}`;
  const line = `- **${finding.severity}** \`${where}\` — ${finding.claim}`;
  if (finding.state === 'open') return line;
  return `${line} ${CLOSURE_LABELS[finding.closure]}: ${finding.reason}`;
}

const CLOSURE_LABELS: Record<FindingClosure, string> = {
  fixed: 'Closed',
  out_of_scope: 'Ruled out of scope',
};

const AFTER_REVIEW_LINES: Record<AfterReview, string> = {
  fix_before_merge:
    "Decided after the review: `fix_before_merge` — this review's findings are to be fixed on this branch before it merges, so this publication pushed nothing.",
  publish_as_is:
    "Decided after the review: `publish_as_is` — this review's findings can merge as they stand.",
};

const OVERRIDE_BY: Record<AfterReviewOverrideRecord['by'], string> = {
  operator: "the operator's word",
  hands_off_label: 'the `hands-off` label',
  shepherd_rule: "a rule of the shepherd's",
};

function overrideLine(override: AfterReviewOverrideRecord): string {
  return `The decision was \`${override.overrode}\`, set aside by ${OVERRIDE_BY[override.by]}: ${override.reason}`;
}

/**
 * The caveat a push decided over a review that could not finish carries: no
 * review cleared the range, so the pull request's CI is the build that does.
 */
export const INCOMPLETE_REVIEW_CAVEAT =
  "No review cleared this range. The merge waits for the pull request's required CI checks to pass, and they are the build of record.";

/**
 * The publication's own decision where its review could not finish, with the
 * reason its rule gave. It decided without asking the operator.
 */
export function incompleteReviewLines(
  decided: NonNullable<HostCommitDescribeInput['incompleteReview']>,
): string[] {
  const lead = `Decided where the review could not finish: \`${decided.decision}\`, without asking the operator. ${decided.reason}`;
  return decided.decision === 'push' ? [lead, INCOMPLETE_REVIEW_CAVEAT] : [lead];
}

const AS_IS_LIST = 'Left open by `publish_as_is`';

/** The heading the operator's out-of-scope rulings are listed under, every round. */
export const OUT_OF_SCOPE_LIST = 'Ruled out of scope';

/**
 * How a `publish_as_is` cleared its push, as the gate decides it from the
 * same record and the verdict: over a blocker or a major, on the operator's
 * word, or over no findings from a review that did not approve, it went out
 * only on the operator's approval — this text is pushed only after it. Only an
 * approval of nits alone was settled without asking a decision.
 */
function publishedAsIsClearance(
  record: PullRequestReviewRecord,
  verdict: string | null | undefined,
): string {
  if (record.severest === undefined) {
    return verdict === 'approve'
      ? 'The review found nothing, so no decision was asked, and the push went without asking.'
      : "The review found nothing and did not approve, so the push went out only on the operator's approval.";
  }
  const leaves = `and leaves this review's findings open, listed under **${AS_IS_LIST}**.`;
  if (record.severest === 'nit' && verdict === 'approve') {
    return `Its findings are nits alone, which end the rounds: no decision was asked, and the push went without asking, ${leaves}`;
  }
  if (record.severest === 'blocker' || record.severest === 'major') {
    return `With a ${record.severest} among them, the push went out only on the operator's approval, ${leaves}`;
  }
  if (record.afterReviewOverride?.by === 'operator') {
    return `The push went out on the operator's approval, the word that set the decision aside, ${leaves}`;
  }
  return `The push went without asking, ${leaves}`;
}

export const NOT_SEEN_IN_BROWSER_LEAD = '**Not seen in a browser.**';

/**
 * The one line saying the range was published without a review that saw it in
 * a preview (Plan 320 D20, D21): every `needs_setup` finding the review's rule
 * added, the UI file it names and why the review had no browser, in the rule's
 * words. Absent where the review saw it, or the range touched no UI.
 */
export function notSeenInBrowserLine(
  findings: NonNullable<NonNullable<HostCommitDescribeInput['review']>['findings']>,
): string | undefined {
  const { needsSetup } = splitReviewFindings(findings);
  if (needsSetup.length === 0) return undefined;
  const reasons = needsSetup.map((finding) => `\`${finding.file}\` — ${finding.claim}`);
  return `${NOT_SEEN_IN_BROWSER_LEAD} This range changes the folder's UI and was published without a review that saw it in a preview: ${reasons.join('; ')}`;
}

/**
 * This round's review in three parts. `lead` is the heading and the verdict.
 * `detail` is the review's summary, which names every finding it read with its
 * severity and `file:line` beside the checks it ran, and the line saying no
 * browser saw it. `decision` is what the publication recorded of it: the
 * decision, how a `publish_as_is` was pushed, and an override. Only `detail`
 * is ever cut, so no length of the record can push the decision out. The
 * findings themselves are listed last, in `findingsSection`.
 */
interface ReviewParts {
  lead: string;
  detail: string;
  decision: string;
}

function reviewParts(input: HostCommitDescribeInput, record: PullRequestReviewRecord): ReviewParts {
  const review = input.review;
  let verdictLine: string;
  const detail: string[] = [];
  if (review === undefined) {
    verdictLine = 'No review of this range finished before it was pushed.';
  } else if (review.verdict === null) {
    verdictLine = `The review of this range ended \`${review.outcome}\` without a verdict, so it cleared nothing.`;
  } else {
    verdictLine = `The review of this range returned \`${review.verdict}\`.`;
    if (review.reviewSummary) detail.push(review.reviewSummary);
  }
  const notSeen = notSeenInBrowserLine(review?.findings ?? []);
  if (notSeen !== undefined) detail.push(notSeen);
  const decision: string[] = [];
  if (record.afterReview !== undefined) decision.push(AFTER_REVIEW_LINES[record.afterReview]);
  if (record.afterReview === 'publish_as_is') {
    decision.push(publishedAsIsClearance(record, review?.verdict));
  }
  if (record.afterReviewOverride !== undefined) {
    decision.push(overrideLine(record.afterReviewOverride));
  }
  if (input.incompleteReview !== undefined) {
    decision.push(...incompleteReviewLines(input.incompleteReview));
  }
  return {
    lead: ['## Review', verdictLine].join(SECTION_BREAK),
    detail: detail.join(SECTION_BREAK),
    decision: decision.join(SECTION_BREAK),
  };
}

function reviewText({ lead, detail, decision }: ReviewParts): string {
  return [lead, detail, decision].filter((part) => part !== '').join(SECTION_BREAK);
}

/** What closes a list of findings the body had no room to finish. */
function moreFindings(count: number): string {
  return `…and ${String(count)} more, past the room GitHub's limit leaves the list; the review's run holds every one.`;
}

/**
 * The findings, under the record of what was decided about them: those a
 * `publish_as_is` leaves open first — what the merge lets through — then the
 * earlier rounds', since no text of this round names them: the rulings that
 * put a finding out of scope under their own heading, so each round shows
 * what the review was told to hold, then those fixed and those left open. A
 * fixed closure this round's review raised again is not listed as fixed: the
 * review lists the live defect. They are listed as far as `room` reaches, a whole line at a time, and
 * the rest counted, so the list never runs past the limit into what the
 * body must carry. Empty where there is none to list.
 */
function findingsSection(
  input: HostCommitDescribeInput,
  record: PullRequestReviewRecord,
  room: number,
): string {
  const earlier = input.findings ?? [];
  const closed = heldClosedFindings(earlier, input.review?.findings);
  const groups: Array<[heading: string, lines: string[]]> = [
    [
      `### ${AS_IS_LIST}`,
      record.afterReview === 'publish_as_is'
        ? splitReviewFindings(input.review?.findings ?? []).defects.map(
            ({ kind: _kind, ...finding }) => findingLine({ ...finding, state: 'open' }),
          )
        : [],
    ],
    [
      `### ${OUT_OF_SCOPE_LIST}`,
      closed.filter((f) => f.closure === 'out_of_scope').map(findingLine),
    ],
    ['### Closed', closed.filter((f) => f.closure === 'fixed').map(findingLine)],
    ['### Left open', earlier.filter((f) => f.state === 'open').map(findingLine)],
  ];
  const total = groups.reduce((sum, [, lines]) => sum + lines.length, 0);
  if (total === 0) return '';

  const heading = '## Findings';
  // Held back for the count of the rest, at the most it can say.
  const reserve = SECTION_BREAK.length + moreFindings(total).length;
  const parts = [heading];
  let used = heading.length;
  let listed = 0;
  let full = false;
  for (const [groupHeading, lines] of groups) {
    const kept: string[] = [];
    for (const line of lines) {
      const cost =
        (kept.length === 0
          ? SECTION_BREAK.length + groupHeading.length + SECTION_BREAK.length
          : 1) + line.length;
      const reserved = listed + 1 < total ? reserve : 0;
      if (used + cost + reserved > room) {
        full = true;
        break;
      }
      kept.push(line);
      used += cost;
      listed += 1;
    }
    if (kept.length > 0) parts.push(groupHeading, kept.join('\n'));
    if (full) break;
  }
  if (listed < total) parts.push(moreFindings(total - listed));
  return parts.join(SECTION_BREAK);
}

function checkRunLines(run: PullRequestCheckRun): string[] {
  return run.tail ? [run.summary, fenced(run.tail)] : [run.summary];
}

function verificationSection(input: HostCommitDescribeInput): string {
  const parts = ['## Verification'];
  const { check, recheck } = input;
  if (check === undefined) {
    parts.push("The folder's checks did not run on this range.");
  } else if (check.skipped === true) {
    parts.push('The folder declares no checks, so none ran before the push.');
  } else if (recheck === undefined) {
    parts.push(...checkRunLines(check));
  } else {
    // The first run is named for what it was, and the second, which the push
    // carries, is the one whose output is shown.
    parts.push(
      `Their first run lost only to tests running out of time: ${check.summary}`,
      `Their second run, which the push carries: ${recheck.summary}`,
    );
    if (recheck.tail) parts.push(fenced(recheck.tail));
  }
  parts.push("The pull request's own checks remain the proof.");
  return parts.join(SECTION_BREAK);
}

function gapsSection(gaps: readonly string[] | undefined): string {
  const listed = gaps ?? [];
  return [
    '## Known gaps',
    listed.length === 0
      ? 'None recorded by the commissions.'
      : listed.map((gap) => `- ${gap.replace(/\n/g, '\n  ')}`).join('\n'),
  ].join(SECTION_BREAK);
}

/** The least a section of the record keeps where it is cut: its heading, and the note saying so. */
function sectionLeast(section: string): number {
  return section.indexOf(SECTION_BREAK) + RECORD_CUT_NOTE.length;
}

/**
 * The review with its detail cut to `max` characters in all. The lead and the
 * decision are kept whole, and a cut detail ends with a note saying it stops.
 */
function fitReview(parts: ReviewParts, max: number): string {
  const whole = reviewText(parts);
  if (whole.length <= max || parts.detail === '') return whole;
  const fixed = reviewText({ ...parts, detail: '' }).length + SECTION_BREAK.length;
  const detail = fit(parts.detail, max - fixed, REVIEW_CUT_NOTE).replace(/^\n+/, '');
  return reviewText({ ...parts, detail });
}

/** The least the review keeps: its lead and its decision whole, and the note saying its detail stops. */
function reviewLeast(parts: ReviewParts): number {
  const fixed = reviewText({ ...parts, detail: '' }).length;
  return parts.detail === '' ? fixed : fixed + SECTION_BREAK.length + REVIEW_CUT_NOTE.length;
}

/**
 * The review, the verification and the gaps, within `room`. The review's
 * verdict, its decision and any override take their room first and are never
 * cut. Where the sections pass the room, the gaps give way first and the
 * review's detail next, each down to a note saying it stops. The verification
 * record is what a reader acts on, so it is cut last, to the room the rest
 * leaves it. A cut inside its fenced output closes the fence before the note.
 */
function recordSections(
  input: HostCommitDescribeInput,
  record: PullRequestReviewRecord,
  room: number,
): string {
  const review = reviewParts(input, record);
  const verification = verificationSection(input);
  const gaps = gapsSection(input.gaps);
  const whole = [reviewText(review), verification, gaps].join(SECTION_BREAK);
  if (whole.length <= room) return whole;
  const breaks = 2 * SECTION_BREAK.length;
  const keptVerification = fitFenced(
    verification,
    room - breaks - reviewLeast(review) - sectionLeast(gaps),
    RECORD_CUT_NOTE,
  );
  const keptReview = fitReview(
    review,
    room - breaks - keptVerification.length - sectionLeast(gaps),
  );
  const keptGaps = fit(
    gaps,
    room - breaks - keptVerification.length - keptReview.length,
    RECORD_CUT_NOTE,
  );
  return [keptReview, keptVerification, keptGaps].join(SECTION_BREAK);
}

/**
 * The pull request for `commits`, the range's every commit oldest first. A
 * title a person gave stands as it is; otherwise the title is the slice's —
 * the subject of the first commit, the round that started the branch. The
 * body is always composed, and a summary a person gave heads it, never
 * replaces it: what the publication records — the decision on the findings,
 * an override, the checks, the gaps, the findings it leaves open — is under
 * it whatever they wrote. The findings come last and are listed in their
 * order only as far as the room the rest leaves them — the summary and the
 * account of the commits each kept readable beside them — the remainder
 * counted; where the body would still pass its cap, the account of the
 * commits gives way first, then the summary: the rest is what a reader acts
 * on, and the commits are on the branch whole. A record too long for the room
 * the summary and the account keep is cut in `recordSections`, the gaps
 * before the review's summary and both before the verification. The review's
 * decision and any override are never cut. The cap is
 * `PULL_REQUEST_BODY_CAP_CHARS`, below GitHub's own limit.
 */
export function composePullRequest(
  input: HostCommitDescribeInput,
  commits: readonly HostCommitDescribeCommit[],
): { title: string; body: string } & PullRequestReviewRecord {
  const title = input.title ?? commits[0]?.subject ?? '';
  const record = pullRequestReviewRecord(input);
  const account = changesSection(commits);
  // What the findings leave the summary and the account at the least: each
  // whole up to what it keeps beside them, and never less than its cut note.
  const summaryKept =
    input.summary === undefined
      ? 0
      : Math.min(
          input.summary.length,
          Math.max(SUMMARY_KEPT_BESIDE_FINDINGS, SUMMARY_CUT_NOTE.length),
        ) + SECTION_BREAK.length;
  const changesKept = Math.max(
    Math.min(account.length, CHANGES_KEPT_BESIDE_FINDINGS),
    CHANGES_LEAST.length,
  );
  const recorded = recordSections(
    input,
    record,
    BODY_ROOM - 2 * SECTION_BREAK.length - changesKept - summaryKept,
  );
  const findings = findingsSection(
    input,
    record,
    BODY_ROOM - recorded.length - 2 * SECTION_BREAK.length - changesKept - summaryKept,
  );
  const rest = findings === '' ? recorded : `${recorded}${SECTION_BREAK}${findings}`;
  const summaryRoom = BODY_ROOM - rest.length - 2 * SECTION_BREAK.length - changesKept;
  const head =
    input.summary === undefined
      ? ''
      : `${fit(input.summary, summaryRoom, SUMMARY_CUT_NOTE)}${SECTION_BREAK}`;
  const changes = fit(
    account,
    BODY_ROOM - head.length - rest.length - SECTION_BREAK.length,
    CHANGES_CUT_NOTE,
  );
  return {
    title,
    body: marked(fitFenced(`${head}${changes}${SECTION_BREAK}${rest}`, BODY_ROOM, BODY_CUT_NOTE)),
    ...record,
  };
}

/** What a body may hold beside the marker, which closes every one. */
const BODY_ROOM =
  PULL_REQUEST_BODY_CAP_CHARS - SECTION_BREAK.length - LOCAL_PUBLISH_PULL_REQUEST_MARKER.length;

/**
 * Every body the loop writes ends with its marker, a person's own summary
 * included: the marker says who opened the pull request, which is what the
 * shepherd tends by, and a summary changes only what the body says.
 */
function marked(body: string): string {
  return `${body}${SECTION_BREAK}${LOCAL_PUBLISH_PULL_REQUEST_MARKER}`;
}
