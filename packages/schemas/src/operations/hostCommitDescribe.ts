/**
 * `host.commit.describe`: a pull request's title and body, composed from the
 * branch a publication pushes rather than from one round's brief.
 */
import { z } from 'zod';

import { MAX_PARENT_INPUTS_SERIALIZED_BYTES } from '../runtime/parentInstructions.js';
import { HostBindingRef, HostCommitRangeSchema, HostCommitShaSchema } from './host.js';

/** GitHub's own limit on a pull request's body; a longer one is refused with a 422. */
export const PULL_REQUEST_BODY_MAX_CHARS = 65_536;

/**
 * The length a publication composes a pull request's body to. It sits below
 * GitHub's limit because GitHub may count a body otherwise than JavaScript's
 * `length` does, and a body composed to the limit exactly leaves no margin
 * for that difference.
 */
export const PULL_REQUEST_BODY_CAP_CHARS = 60_000;

/** The longest title a publication takes from a person. */
export const PULL_REQUEST_TITLE_MAX_CHARS = 500;

const FindingFieldsSchema = z.object({
  severity: z
    .enum(['blocker', 'major', 'minor', 'nit'])
    .describe(
      'As the review named it. blocker: must not ship. major: wrong or unsafe in a case ' +
        'that will occur. minor: a real defect with narrow effect. nit: a preference.',
    ),
  file: z.string().min(1).max(1000).describe('Path relative to the repository root.'),
  line: z.number().int().positive().optional().describe('The line it is about, where it is.'),
  claim: z
    .string()
    .min(1)
    .max(4000)
    .describe('What the review said is wrong, in its words or near them.'),
});

/**
 * How a finding was closed. A `fixed` closure is a claim about the code, so
 * each later review re-checks it. An `out_of_scope` closure is a ruling, so
 * it holds across rounds and the pull request lists it every round.
 */
export const FINDING_CLOSURES = ['fixed', 'out_of_scope'] as const;
export type FindingClosure = (typeof FINDING_CLOSURES)[number];

const OpenFindingSchema = FindingFieldsSchema.extend({
  state: z.literal('open').describe('The branch leaves it as the review found it.'),
}).strict();

const ClosedFindingSchema = FindingFieldsSchema.extend({
  state: z.literal('closed').describe('A commit fixed it, or a ruling put it out of scope.'),
  closure: z
    .enum(FINDING_CLOSURES)
    .describe(
      '`fixed`: a commit of the branch fixed it. A later review re-checks it against its ' +
        'range and raises it again, at its original severity, where the range still holds ' +
        'the defect. `out_of_scope`: the operator ruled it out of scope, or a round recorded ' +
        'that decision. The ruling holds across rounds: no later review raises it again, and ' +
        'each pull request lists it under its own heading.',
    ),
  reason: z
    .string()
    .min(1)
    .max(1000)
    .describe(
      'Why it was closed. For `fixed`, the commit that fixed it and how. For ' +
        "`out_of_scope`, whose ruling it is — the operator's word or the round that " +
        'recorded it — and why the defect lies outside the branch.',
    ),
}).strict();

export const PullRequestFindingSchema = z.discriminatedUnion('state', [
  OpenFindingSchema,
  ClosedFindingSchema,
]);
export type PullRequestFinding = z.infer<typeof PullRequestFindingSchema>;
export type ClosedPullRequestFinding = z.infer<typeof ClosedFindingSchema>;

export const PullRequestFindingsSchema = z
  .array(PullRequestFindingSchema)
  .describe(
    'The findings of the review rounds before this publication — each Local Code Review ' +
      'whose findings a later commission on the branch was briefed to fix — as the reviews ' +
      'named them, each marked `open` or `closed`, and each closed one with its `closure` ' +
      "and `reason`. The publication's own review reads them. It raises a `fixed` one " +
      'again where its range still holds the defect, and never an `out_of_scope` one. ' +
      'Where that review finishes, its findings replace the open ones in what the ' +
      'publication hands on, and each `fixed` one it raised again too. The other closed ' +
      'ones go on with them.',
  );

/**
 * The kind of a review finding a rule adds rather than the reviewer: the
 * review ran without a browser over a range touching the folder's UI, and
 * says what setup would give it one (Plan 320 D21). Always `minor`, and never
 * a defect of the change: no fix round is asked for it, it is not handed on
 * as an open finding, and the pull request lists it as not seen in a browser.
 */
export const NEEDS_SETUP_FINDING_KIND = 'needs_setup';

/**
 * A finding as the publication's own review returned it. Only what the pull
 * request records is read: the evidence and the suggestion stay on the
 * review's run.
 */
const ReviewFindingSchema = FindingFieldsSchema.extend({
  kind: z.literal(NEEDS_SETUP_FINDING_KIND).optional(),
  reraises: FindingFieldsSchema.pick({ file: true, claim: true })
    .strip()
    .optional()
    .describe(
      'The `fixed` closure from the earlier rounds this finding raises again: its file and ' +
        'claim as they were handed to the review.',
    ),
}).strip();
type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

/**
 * The earlier rounds' closed findings that go on past this review. An
 * `out_of_scope` closure always goes on. A `fixed` closure goes on unless the
 * review raised it again: the open finding then stands for the live defect,
 * and the stale closure would list it as fixed. Where no review finished,
 * every closed finding goes on.
 */
export function heldClosedFindings(
  findings: readonly PullRequestFinding[],
  reviewFindings: readonly ReviewFinding[] | null | undefined,
): ClosedPullRequestFinding[] {
  const reraised = (reviewFindings ?? []).flatMap((finding) =>
    finding.reraises === undefined ? [] : [finding.reraises],
  );
  return findings.filter(
    (finding): finding is ClosedPullRequestFinding =>
      finding.state === 'closed' &&
      (finding.closure === 'out_of_scope' ||
        !reraised.some((r) => r.file === finding.file && r.claim === finding.claim)),
  );
}

/** Whether `finding` is one a rule added for missing setup, not one of the change's defects. */
export function isNeedsSetupFinding(finding: { readonly kind?: string | undefined }): boolean {
  return finding.kind === NEEDS_SETUP_FINDING_KIND;
}

/**
 * The review's findings split: the change's own, which the rounds rule and
 * the hand-on read, and the setup it ran without, which the pull request
 * lists as not seen in a browser.
 */
export function splitReviewFindings(findings: readonly ReviewFinding[]): {
  defects: ReviewFinding[];
  needsSetup: ReviewFinding[];
} {
  return {
    defects: findings.filter((finding) => !isNeedsSetupFinding(finding)),
    needsSetup: findings.filter((finding) => isNeedsSetupFinding(finding)),
  };
}

/** What a publication decides about its review's findings, by the rounds rule. */
export const AFTER_REVIEW_DECISIONS = ['fix_before_merge', 'publish_as_is'] as const;

export const AfterReviewSchema = z
  .enum(AFTER_REVIEW_DECISIONS)
  .describe(
    "What the publication decided about its review's findings, by the rounds rule's table " +
      '(`ROUNDS_RULE`), and what its push gate follows. `fix_before_merge` is a fix round on ' +
      'the branch before it merges: nothing is pushed and the branch stays local. It is ' +
      "decided for a blocker or a major at any round, and for a minor on the slice's first " +
      'publication. `publish_as_is` merges them as they stand. It is decided for minors and ' +
      'nits once a fix round of the slice has run, and for an approving review of nothing, ' +
      'or of nits on the first publication. A case no row covers is the decision model’s. ' +
      'The push goes without asking over findings no more severe than minor, and waits for ' +
      'the operator over a blocker or a major. The fix round is the conversation’s, or the ' +
      'shepherd’s.',
  );
export type AfterReview = z.infer<typeof AfterReviewSchema>;

/**
 * Who may set a decision aside: the operator's own word, the `hands-off` label
 * a person put on the pull request, or a rule of the shepherd's that holds —
 * its attempt budget reached. Nothing else overrides, every override is
 * recorded with the reason it names, and none is taken on the caller's say:
 * the publication checks each against what it reads itself, and refuses one
 * it cannot.
 */
export const AFTER_REVIEW_OVERRIDE_AUTHORITIES = [
  'operator',
  'hands_off_label',
  'shepherd_rule',
] as const;

export const AfterReviewOverrideSchema = z
  .object({
    by: z
      .enum(AFTER_REVIEW_OVERRIDE_AUTHORITIES)
      .describe(
        'Whose act sets the decision aside, and what the publication checks it by: ' +
          "`operator`, the operator's own word, which it takes only from the operator — the " +
          'push waits for their approval in the run; `hands_off_label`, the `hands-off` ' +
          "label, which must be on the branch's open pull request into the base as GitHub " +
          "returns it; `shepherd_rule`, the shepherd's attempt budget spent, which the " +
          "shepherd's own record on that pull request — its pinned handoff, from the author " +
          'it was pinned as — must hold as the decision `abandon`.',
      ),
    reason: z
      .string()
      .min(1)
      .max(4000)
      .describe(
        'Why, in words a reader of the pull request understands — the operator’s instruction, ' +
          'the label, or the rule and what it read.',
      ),
  })
  .strict()
  .describe(
    "Publish as is over this publication's decision on its review findings. The decision " +
      'stands unless this is given. Given where it would set a decision aside, the ' +
      'publication checks its authority first: one it cannot verify fails the run with the ' +
      'refusal, and nothing is pushed. A verified one is recorded as `publish_as_is`, with ' +
      'the decision it set aside and this reason, on the run and on the pull request, and the ' +
      'push follows `publish_as_is` — asking over a blocker or a major, and always asking ' +
      "where the authority is the operator's word. It never stands in for a folder whose " +
      'push approval is `always`, or for a range the scan did not clear.',
  );
export type AfterReviewOverride = z.infer<typeof AfterReviewOverrideSchema>;

/** An override as a publication records it: who, why, and the decision it set aside. */
export const AfterReviewOverrideRecordSchema = AfterReviewOverrideSchema.extend({
  overrode: z.enum(['fix_before_merge']).describe('The decision the override set aside.'),
}).strict();
export type AfterReviewOverrideRecord = z.infer<typeof AfterReviewOverrideRecordSchema>;

/**
 * What a publication decides where its review could not finish — it ended
 * without a result after its one retry, or finished without approving and
 * named no defect of the change. No operator is asked: the publication rules from
 * which checks ran, what passed, and whether the failure lies in the change or
 * in the environment.
 */
export const INCOMPLETE_REVIEW_DECISIONS = ['push', 'fix', 'hold'] as const;

export const IncompleteReviewDecisionSchema = z
  .object({
    decision: z
      .enum(INCOMPLETE_REVIEW_DECISIONS)
      .describe(
        '`push`: the failure lies in the environment and the folder’s checks passed, so the ' +
          'branch is pushed and the merge waits for CI. `fix`: the failure lies in the change, ' +
          'so the branch stays local for a fix round. `hold`: the evidence does not decide, so ' +
          'the branch stays local and nothing is pushed.',
      ),
    reason: z
      .string()
      .min(1)
      .max(4000)
      .describe('Why, as the rule that decided says it, naming the evidence it read.'),
  })
  .strict()
  .describe(
    "The publication's own decision where its review could not finish, which the pull " +
      'request records with its reason. Absent where the review finished.',
  );
export type IncompleteReviewDecision = z.infer<typeof IncompleteReviewDecisionSchema>;

export const PullRequestGapsSchema = z
  .array(z.string().min(1).max(8000))
  .describe(
    "What the branch's commissions reported they left undone or could not verify, one item " +
      'each, in their words.',
  );

/** One run of the folder's checks, as a publication's check task projects it. */
const CheckRunSchema = z.object({
  passed: z.boolean(),
  skipped: z.boolean().nullable().optional(),
  summary: z.string(),
  tail: z.string().nullable().optional(),
});
export type PullRequestCheckRun = z.infer<typeof CheckRunSchema>;

export const HostCommitDescribeInputSchema = z.object({
  bindingId: HostBindingRef,
  range: HostCommitRangeSchema.describe(
    'Every commit the push sends, `<baseSha>..<sha>` — a publication passes its ' +
      "`pushRange`, measured from `origin`'s base branch, so an appended push describes the " +
      'whole branch and not only the round that appended to it.',
  ),
  title: z
    .string()
    .min(1)
    .max(PULL_REQUEST_TITLE_MAX_CHARS)
    .optional()
    .describe(
      "A title a person chose. Absent, the title is the slice's: the subject of the branch's " +
        'first commit, the round that started it.',
    ),
  summary: z
    .string()
    .min(1)
    .max(PULL_REQUEST_BODY_MAX_CHARS)
    .optional()
    .describe(
      'Words a person wrote for the body. Given, they head it, and the composed body follows ' +
        'under them whole — the decision on the findings, those left open and any override ' +
        'among it — so a summary never hides what the publication records.',
    ),
  findings: PullRequestFindingsSchema.optional(),
  review: z
    .object({
      verdict: z.string().nullable(),
      outcome: z.string(),
      reviewSummary: z.string().nullable().optional(),
      findings: z.array(ReviewFindingSchema).nullable().optional(),
    })
    .optional()
    .describe(
      "The publication's own review of the range, where one ran: its verdict — null where it " +
        'did not finish — how it ended, its summary, which names every finding it read, and ' +
        'the findings themselves, which the publication hands on as the open ones.',
    ),
  afterReview: AfterReviewSchema.optional().describe(
    "The decision on the review's findings, settled by the rounds rule over the verdict, the " +
      "severest finding and the publication's `round`, or by the decision model where no row " +
      'covers them. Absent where the review did not finish.',
  ),
  override: AfterReviewOverrideSchema.optional(),
  incompleteReview: IncompleteReviewDecisionSchema.optional(),
  check: CheckRunSchema.optional().describe("The folder's checks on the commit, as they ran."),
  recheck: CheckRunSchema.optional().describe(
    'Their second run, where the first lost only to tests running out of time.',
  ),
  gaps: PullRequestGapsSchema.optional(),
});
export type HostCommitDescribeInput = z.infer<typeof HostCommitDescribeInputSchema>;

/**
 * The share of a publication's run inputs the findings it hands on may take,
 * serialised: a later publication of the branch takes them back as its
 * `findings`, under the cap on its inputs together, and the other half is left
 * to everything else it is started with — the change, the branch, the gaps.
 */
export const HANDED_ON_FINDINGS_MAX_BYTES = MAX_PARENT_INPUTS_SERIALIZED_BYTES / 2;

/**
 * The most findings a publication hands on: the open ones first, then the
 * out-of-scope rulings, then the fixed closures, the most severe of each
 * first, in the review's order.
 */
export const HANDED_ON_FINDINGS_MAX_COUNT = 12;

/**
 * The most one handed-on finding may come to, serialised: the share divided
 * among the most findings there can be, less the array's brackets and the
 * comma between each — so the list fits its share whatever its findings say.
 */
export const HANDED_ON_FINDING_MAX_BYTES =
  Math.floor((HANDED_ON_FINDINGS_MAX_BYTES - 2) / HANDED_ON_FINDINGS_MAX_COUNT) - 1;

const SEVERITY_RANK: Record<PullRequestFinding['severity'], number> = {
  blocker: 0,
  major: 1,
  minor: 2,
  nit: 3,
};

/**
 * Where a finding ranks in the hand-on. A ruling outranks a fixed closure:
 * one the bound drops is raised again by the next review, while a dropped
 * fixed closure costs only a re-check.
 */
function standingRank(finding: PullRequestFinding): number {
  if (finding.state === 'open') return 0;
  return finding.closure === 'out_of_scope' ? 1 : 2;
}

const TRUNCATED = '…';
const utf8 = new TextEncoder();

/** What `value` comes to as the run-input cap measures it: UTF-8 bytes of its JSON. */
function serialisedBytes(value: unknown): number {
  return utf8.encode(JSON.stringify(value)).length;
}

/** `text` cut to `length` code units, never through the middle of a surrogate pair. */
function cut(text: string, length: number): string {
  const kept = text.slice(0, length);
  const last = kept.charCodeAt(kept.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? kept.slice(0, -1) : kept;
}

/**
 * `finding` with `field` cut, marked with an ellipsis, as far as it must be for
 * the finding to fit its bytes. Measured, not counted in characters: one
 * character can serialise to six bytes, as an escaped control character does.
 */
function shortened(
  finding: PullRequestFinding,
  field: 'claim' | 'reason' | 'file',
): PullRequestFinding {
  const whole =
    field !== 'reason' ? finding[field] : finding.state === 'closed' ? finding.reason : undefined;
  if (whole === undefined) return finding;
  let fits = 0;
  let over = whole.length;
  while (fits < over) {
    const length = Math.ceil((fits + over) / 2);
    const candidate = { ...finding, [field]: `${cut(whole, length)}${TRUNCATED}` };
    if (serialisedBytes(candidate) <= HANDED_ON_FINDING_MAX_BYTES) fits = length;
    else over = length - 1;
  }
  return { ...finding, [field]: `${cut(whole, fits)}${TRUNCATED}` };
}

/**
 * The fields a finding is cut by to fit its bytes, in the order they are cut.
 * The reason goes before the claim: a later review matches a closed finding by
 * its defect, which the claim names and the reason does not.
 */
const CUT_ORDER = ['reason', 'claim', 'file'] as const;

/** `finding` as it is where it fits its bytes. Where not, its reason is cut first, then its claim, then its file. */
function fitted(finding: PullRequestFinding): PullRequestFinding {
  let kept = finding;
  for (const field of CUT_ORDER) {
    if (serialisedBytes(kept) <= HANDED_ON_FINDING_MAX_BYTES) return kept;
    kept = shortened(kept, field);
  }
  return kept;
}

/**
 * The findings a publication hands on, held within their share of a later
 * publication's inputs: every open one before any closed one, each ruling
 * before any fixed closure, the most severe first within each, as many as the
 * count allows, each cut to its bytes, and how many the count left out, where
 * it left any. Open ones go first because closed ones pile up across rounds
 * and must never crowd out a live one. The pull request's own text lists them
 * whole as far as its limit leaves room, and the review run keeps every
 * finding as it returned them, which is what a fix round reads.
 */
function handedOn(
  findings: readonly PullRequestFinding[],
): Pick<PullRequestReviewRecord, 'findings' | 'findingsLeftOut'> {
  const kept = [...findings]
    .sort(
      (a, b) =>
        standingRank(a) - standingRank(b) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
    )
    .slice(0, HANDED_ON_FINDINGS_MAX_COUNT)
    .map(fitted);
  const leftOut = findings.length - kept.length;
  return leftOut > 0 ? { findings: kept, findingsLeftOut: leftOut } : { findings: kept };
}

/** What a publication hands on of its review: the findings still open, the earlier rounds' closed ones, and the decision on this round's. */
export interface PullRequestReviewRecord {
  findings: PullRequestFinding[];
  /** How many findings the hand-on left out to stay within its share; absent where none. */
  findingsLeftOut?: number;
  afterReview?: AfterReview;
  /** Present only where an override set a decision other than `publish_as_is` aside. */
  afterReviewOverride?: AfterReviewOverrideRecord;
  /** The most severe of this review's findings, beside the decision on them: what the push gate holds `publish_as_is` to. */
  severest?: PullRequestFinding['severity'];
}

/** The most severe of `findings`. */
function severestOf(
  findings: ReadonlyArray<Pick<PullRequestFinding, 'severity'>>,
): PullRequestFinding['severity'] {
  let worst: PullRequestFinding['severity'] = 'nit';
  for (const { severity } of findings) {
    if (SEVERITY_RANK[severity] < SEVERITY_RANK[worst]) worst = severity;
  }
  return worst;
}

/**
 * The review record a publication hands on: the open findings of the latest
 * review of the branch, and the closed ones of every round before it. Where
 * this publication's own review finished, its findings replace the earlier
 * rounds' open ones — it read the whole range, so it is the latest word on
 * them, and nothing has fixed its findings yet. A `fixed` closure that review
 * raised again is replaced the same way, so the live defect goes on open and
 * never as fixed (`heldClosedFindings`). Where no review finished, the
 * findings it was passed go on as they are. Every other closed one goes on
 * with its closure and reason: the next review re-checks a `fixed` one, and
 * an `out_of_scope` ruling holds. The list is held within its share of a
 * later publication's inputs (`handedOn`), so the publication taking it back
 * as `findings` is never refused for its size.
 *
 * The decision on them is recorded exactly where this review finished, as
 * the rounds rule settled it. An override turns a `fix_before_merge` into
 * `publish_as_is`, recorded beside what it set aside; over a `publish_as_is`, or where nothing was
 * decided, it sets nothing aside and is not recorded. Whether the override's
 * authority holds is the publication's to check before it composes; this
 * only records it. Beside the decision goes the most severe finding, which
 * the push gate holds a `publish_as_is` to.
 */
export function pullRequestReviewRecord(input: HostCommitDescribeInput): PullRequestReviewRecord {
  const reviewFindings = input.review?.findings;
  if (reviewFindings === null || reviewFindings === undefined) {
    return handedOn(input.findings ?? []);
  }
  // A setup finding is no defect of the change: nothing is handed on to fix,
  // and the push is held to the severest of the change's own.
  const { defects } = splitReviewFindings(reviewFindings);
  const closed = heldClosedFindings(input.findings ?? [], reviewFindings);
  const handed = handedOn([
    ...defects.map(({ kind: _kind, reraises: _reraises, ...finding }): PullRequestFinding => ({
      ...finding,
      state: 'open',
    })),
    ...closed,
  ]);
  const severest = defects.length === 0 ? {} : { severest: severestOf(defects) };
  const decided = input.afterReview;
  if (decided === undefined) return { ...handed, ...severest };
  if (input.override === undefined || decided === 'publish_as_is') {
    return { ...handed, afterReview: decided, ...severest };
  }
  return {
    ...handed,
    afterReview: 'publish_as_is',
    ...severest,
    afterReviewOverride: { ...input.override, overrode: decided },
  };
}

export const HostCommitDescribeCommitSchema = z.object({
  sha: HostCommitShaSchema.describe('The commit, as its full sha.'),
  subject: z.string().describe("The first line of the commit's message."),
  body: z
    .string()
    .optional()
    .describe('The message after its first line; absent for a one-line message.'),
});
export type HostCommitDescribeCommit = z.infer<typeof HostCommitDescribeCommitSchema>;

export const HostCommitDescribeOutputSchema = z.object({
  title: z
    .string()
    .min(1)
    .describe("The pull request's title: the one given, or the branch's first commit's subject."),
  body: z
    .string()
    .min(1)
    .max(PULL_REQUEST_BODY_MAX_CHARS)
    .describe(
      "The pull request's body: the summary given, where one was, then what the branch " +
        "changes — every commit's message, oldest first — the review and the decision on its " +
        "findings, the checks' results as verification, the gaps the commissions recorded, and " +
        'last the findings — the `out_of_scope` rulings under their own heading, then those ' +
        'fixed and those left open — as far as the limit leaves room. Read for ' +
        'secrets under the same rules as the commits before it is returned.',
    ),
  commits: z
    .array(HostCommitDescribeCommitSchema.pick({ sha: true, subject: true }))
    .describe('Every commit of the range, oldest first.'),
  findings: PullRequestFindingsSchema.describe(
    "The open findings of the latest review: this publication's own review's where it " +
      "finished, replacing the earlier rounds' open ones and each `fixed` closure it raised " +
      "again. Otherwise the open ones it was passed. The earlier rounds' other closed ones " +
      'follow, each with its closure and reason. A later publication of the branch takes ' +
      'them as `findings`, with those its fix closed marked `closed`, `fixed` and a reason ' +
      'given, for its pull request to record and its review to read. Never the brief of a ' +
      'fix round, which reads ' +
      `every finding from the review run itself: at most ${String(HANDED_ON_FINDINGS_MAX_COUNT)}, ` +
      'the open ones first, then the `out_of_scope` rulings, then the `fixed` closures, the ' +
      `most severe first within each, each cut to fit — a closed one's reason before its ` +
      `claim — so the list stays within ` +
      `${String(HANDED_ON_FINDINGS_MAX_BYTES)} bytes of that publication's inputs.`,
  ),
  findingsLeftOut: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'How many findings `findings` left out to stay within its share — `fixed` closures ' +
        'first, then `out_of_scope` rulings, then open ones, the least severe of each first. ' +
        'Absent where it left none out. ' +
        'The review run and the pull request keep every one.',
    ),
  afterReview: AfterReviewSchema.optional().describe(
    "The decision on this publication's review findings, as the body records it; absent " +
      'where the review did not finish.',
  ),
  afterReviewOverride: AfterReviewOverrideRecordSchema.optional().describe(
    'The override that turned the decision into `publish_as_is`, with the decision it set ' +
      'aside; absent where none did.',
  ),
  severest: FindingFieldsSchema.shape.severity
    .optional()
    .describe(
      "The most severe of this publication's review findings, which a `publish_as_is` is " +
        'held to: over a blocker or a major the push waits for the operator. Absent where the ' +
        'review returned none.',
    ),
});
export type HostCommitDescribeOutput = z.infer<typeof HostCommitDescribeOutputSchema>;
