/**
 * Contract: the findings a publication hands on always fit within their share
 * of a later publication's run inputs, which takes them back as `findings`
 * under the cap on those inputs together — whatever the review returned.
 */
import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import {
  HANDED_ON_FINDING_MAX_BYTES,
  HANDED_ON_FINDINGS_MAX_BYTES,
  HANDED_ON_FINDINGS_MAX_COUNT,
  HostCommitDescribeInputSchema,
  PullRequestFindingSchema,
  pullRequestReviewRecord,
} from '../hostCommitDescribe.js';
import {
  MAX_PARENT_INPUTS_SERIALIZED_BYTES,
  ParentInputsRecordSchema,
} from '../../runtime/parentInstructions.js';

const RANGE = `${'a'.repeat(40)}..${'c'.repeat(40)}`;
/** The most findings Local Code Review returns, and the longest file and claim each may carry. */
const REVIEW_MAX_FINDINGS = 50;
const FILE_MAX_CHARS = 1000;
const CLAIM_MAX_CHARS = 4000;
const SEVERITIES = ['nit', 'minor', 'major', 'blocker'] as const;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * Text of `length` code units that serialises as large as text can: a control
 * character JSON escapes to six bytes, beside three-byte and surrogate-pair
 * characters.
 */
function heaviest(length: number): string {
  const pattern = '\u0001€😀';
  return pattern.repeat(Math.ceil(length / pattern.length)).slice(0, length);
}

function largestReview() {
  return Array.from({ length: REVIEW_MAX_FINDINGS }, (_, index) => ({
    severity: SEVERITIES[index % SEVERITIES.length] ?? 'nit',
    file: heaviest(FILE_MAX_CHARS),
    line: Number.MAX_SAFE_INTEGER,
    claim: heaviest(CLAIM_MAX_CHARS),
    evidence: heaviest(8000),
  }));
}

function recordOf(input: Record<string, unknown>) {
  return pullRequestReviewRecord(
    HostCommitDescribeInputSchema.parse({ bindingId: 'hb_app', range: RANGE, ...input }),
  );
}

describe('the findings a publication hands on', () => {
  it('take half the inputs a later publication carries, shared among the most it hands on', () => {
    expect(HANDED_ON_FINDINGS_MAX_BYTES).toBe(MAX_PARENT_INPUTS_SERIALIZED_BYTES / 2);
    expect(
      2 + HANDED_ON_FINDINGS_MAX_COUNT * (HANDED_ON_FINDING_MAX_BYTES + 1),
    ).toBeLessThanOrEqual(HANDED_ON_FINDINGS_MAX_BYTES);
  });

  it('fit their share from the largest review there can be, and the next publication takes them back', () => {
    const { findings, findingsLeftOut } = recordOf({
      review: {
        verdict: 'request_changes',
        outcome: 'completed',
        reviewSummary: 'Read.',
        findings: largestReview(),
      },
    });
    expect(findings).toHaveLength(HANDED_ON_FINDINGS_MAX_COUNT);
    // What the bound dropped is counted, so no reader takes the list for the whole review.
    expect(findingsLeftOut).toBe(REVIEW_MAX_FINDINGS - HANDED_ON_FINDINGS_MAX_COUNT);
    for (const finding of findings) {
      expect(PullRequestFindingSchema.parse(finding)).toEqual(finding);
      expect(bytes(finding)).toBeLessThanOrEqual(HANDED_ON_FINDING_MAX_BYTES);
    }
    expect(bytes(findings)).toBeLessThanOrEqual(HANDED_ON_FINDINGS_MAX_BYTES);
    // Beside everything else a publication is started with, at the other half, the cap holds.
    const nextInputs = {
      findings,
      rest: 'x'.repeat(MAX_PARENT_INPUTS_SERIALIZED_BYTES - HANDED_ON_FINDINGS_MAX_BYTES - 32),
    };
    expect(ParentInputsRecordSchema.safeParse(nextInputs).success).toBe(true);
  });

  it('fit their share where they are the open ones it was passed, however many', () => {
    const passed = largestReview().map(({ evidence: _evidence, ...finding }) => ({
      ...finding,
      state: 'open' as const,
    }));
    const { findings } = recordOf({ findings: passed });
    expect(findings).toHaveLength(HANDED_ON_FINDINGS_MAX_COUNT);
    expect(bytes(findings)).toBeLessThanOrEqual(HANDED_ON_FINDINGS_MAX_BYTES);
  });

  it("carry the earlier rounds' closed findings, with their reasons, past the review that replaces the open ones", () => {
    const closed = {
      severity: 'major' as const,
      file: 'docs/plans/320-agents-use-a-browser.md',
      line: 58,
      claim: 'The plan names no exit for P2.',
      state: 'closed' as const,
      closure: 'out_of_scope' as const,
      reason: 'Out of scope: this branch changes the checkout copy, not plan 320.',
    };
    const leftOpen = {
      severity: 'minor' as const,
      file: closed.file,
      line: 262,
      claim: 'The status line disagrees with P3.',
      state: 'open' as const,
    };
    const { findings, severest } = recordOf({
      findings: [closed, leftOpen],
      review: {
        verdict: 'request_changes',
        outcome: 'completed',
        findings: [{ severity: 'nit', file: 'src/a.ts', claim: 'Rename.', evidence: 'x' }],
      },
    });
    // The review read the range, so its findings replace the open ones; the closed one goes on.
    // Open ones go first, whatever the closed one's severity.
    expect(findings).toEqual([
      { severity: 'nit', file: 'src/a.ts', claim: 'Rename.', state: 'open' },
      closed,
    ]);
    // A closed finding is no finding of this review: the push is held to this review's own.
    expect(severest).toBe('nit');
    // Where no review finished, every finding passed goes on, open and closed.
    expect(recordOf({ findings: [closed, leftOpen] }).findings).toEqual([leftOpen, closed]);
  });

  it('hand on a re-raised fixed closure as the open finding alone, never beside its stale closed entry', () => {
    const fixed = {
      severity: 'major' as const,
      file: 'src/cache.ts',
      line: 40,
      claim: 'The cache is never invalidated after a write.',
      state: 'closed' as const,
      closure: 'fixed' as const,
      reason: 'Fixed by "Invalidate the cache on write".',
    };
    const stillFixed = { ...fixed, line: 90, claim: 'The cache key omits the tenant.' };
    const { findings, severest } = recordOf({
      findings: [fixed, stillFixed],
      review: {
        verdict: 'request_changes',
        outcome: 'completed',
        findings: [
          {
            severity: 'major',
            file: 'src/cache.ts',
            line: 44,
            claim: 'A write still leaves the cache entry in place.',
            evidence: 'write() returns before invalidate().',
            reraises: { file: fixed.file, claim: fixed.claim },
          },
        ],
      },
    });
    // The live defect goes on open, and the closure that called it fixed does not.
    expect(findings).toEqual([
      {
        severity: 'major',
        file: 'src/cache.ts',
        line: 44,
        claim: 'A write still leaves the cache entry in place.',
        state: 'open',
      },
      stillFixed,
    ]);
    expect(severest).toBe('major');
    // Where no review finished, nothing re-raised it, and the closure goes on.
    expect(recordOf({ findings: [fixed] }).findings).toEqual([fixed]);
  });

  it('hold an out-of-scope ruling across rounds, whatever a review raises', () => {
    const ruling = {
      severity: 'major' as const,
      file: 'docs/plans/320-agents-use-a-browser.md',
      line: 58,
      claim: 'The plan names no exit for P2.',
      state: 'closed' as const,
      closure: 'out_of_scope' as const,
      reason: "The operator's word: plan 320 is not this branch's change.",
    };
    let carried = [ruling];
    for (let round = 2; round <= 4; round += 1) {
      const { findings } = recordOf({
        findings: carried,
        review: {
          verdict: 'request_changes',
          outcome: 'completed',
          findings: [
            {
              severity: 'major',
              file: ruling.file,
              claim: 'P2 still has no exit.',
              evidence: 'Read.',
              reraises: { file: ruling.file, claim: ruling.claim },
            },
          ],
        },
      });
      expect(findings, `round ${String(round)}`).toContainEqual(ruling);
      carried = findings.filter((f) => f.state === 'closed') as (typeof ruling)[];
    }
  });

  it('keep the rulings over the fixed closures where the bound must leave closed ones out', () => {
    const fixed = Array.from({ length: HANDED_ON_FINDINGS_MAX_COUNT }, (_, index) => ({
      severity: 'blocker' as const,
      file: `src/fixed${String(index)}.ts`,
      claim: 'Settled.',
      state: 'closed' as const,
      closure: 'fixed' as const,
      reason: 'Fixed by an earlier round.',
    }));
    const ruling = {
      severity: 'nit' as const,
      file: 'docs/plans/320-agents-use-a-browser.md',
      claim: 'A heading reads oddly.',
      state: 'closed' as const,
      closure: 'out_of_scope' as const,
      reason: 'A round recorded plan 320 as out of scope.',
    };
    const open = {
      severity: 'nit' as const,
      file: 'src/a.ts',
      claim: 'Rename.',
      state: 'open' as const,
    };
    const { findings, findingsLeftOut } = recordOf({ findings: [...fixed, ruling, open] });
    expect(findings.slice(0, 2)).toEqual([open, ruling]);
    expect(findingsLeftOut).toBe(2);
  });

  it('refuse a closed finding without its closure and reason, and an open one carrying either', () => {
    const base = { severity: 'minor', file: 'src/a.ts', claim: 'Off by one.' };
    for (const finding of [
      { ...base, state: 'closed' },
      { ...base, state: 'closed', reason: 'Fixed.' },
      { ...base, state: 'closed', closure: 'fixed' },
      { ...base, state: 'closed', closure: 'wontfix', reason: 'No.' },
      { ...base, state: 'open', reason: 'Fixed.' },
      { ...base, state: 'open', closure: 'fixed' },
    ]) {
      expect(PullRequestFindingSchema.safeParse(finding).success, JSON.stringify(finding)).toBe(
        false,
      );
    }
    for (const closure of ['fixed', 'out_of_scope']) {
      expect(
        PullRequestFindingSchema.safeParse({ ...base, state: 'closed', closure, reason: 'Why.' })
          .success,
      ).toBe(true);
    }
  });

  it('keep an open minor over a closed major where the bound must leave one out', () => {
    const closed = Array.from({ length: HANDED_ON_FINDINGS_MAX_COUNT }, (_, index) => ({
      severity: index % 2 === 0 ? ('blocker' as const) : ('major' as const),
      file: `src/closed${String(index)}.ts`,
      claim: 'Settled.',
      state: 'closed' as const,
      closure: 'fixed' as const,
      reason: 'Fixed by an earlier round.',
    }));
    const review = {
      verdict: 'comment',
      outcome: 'completed',
      findings: [
        { severity: 'nit', file: 'src/nit.ts', claim: 'Rename.', evidence: 'x' },
        { severity: 'minor', file: 'src/minor.ts', claim: 'Off by one.', evidence: 'x' },
      ],
    };
    const { findings, findingsLeftOut } = recordOf({ findings: closed, review });
    expect(findings).toHaveLength(HANDED_ON_FINDINGS_MAX_COUNT);
    expect(findings.slice(0, 2).map((f) => [f.file, f.state])).toEqual([
      ['src/minor.ts', 'open'],
      ['src/nit.ts', 'open'],
    ]);
    // The closed ones follow, the blockers before the majors, and the bound drops closed majors.
    expect(findings.slice(2).every((f) => f.state === 'closed')).toBe(true);
    expect(findings.slice(2, 8).every((f) => f.severity === 'blocker')).toBe(true);
    expect(findingsLeftOut).toBe(2);
    // Where no review finished, the open ones passed outrank the closed ones the same way.
    const passedOpen = {
      severity: 'minor' as const,
      file: 'src/open.ts',
      claim: 'Open.',
      state: 'open' as const,
    };
    const passed = recordOf({ findings: [...closed, passedOpen] });
    expect(passed.findings[0]).toEqual(passedOpen);
    expect(passed.findingsLeftOut).toBe(1);
  });

  it("cut a closed finding's reason before its claim, so the claim survives a long reason", () => {
    const claim = 'The plan names no exit for P2, so the phase never ends.';
    const closed = {
      severity: 'major' as const,
      file: 'docs/plans/320-agents-use-a-browser.md',
      line: 58,
      claim,
      state: 'closed' as const,
      closure: 'fixed' as const,
      reason: heaviest(1000),
    };
    const { findings } = recordOf({ findings: [closed] });
    const [kept] = findings;
    expect(bytes(kept)).toBeLessThanOrEqual(HANDED_ON_FINDING_MAX_BYTES);
    expect(kept?.claim).toBe(claim);
    expect(kept?.file).toBe(closed.file);
    expect(kept?.reason?.endsWith('…')).toBe(true);
    expect(closed.reason.startsWith(kept?.reason?.slice(0, -1) ?? '∅')).toBe(true);
    // Where both are long, the claim keeps what the reason, cut to nothing, leaves room for.
    const both = recordOf({
      findings: [{ ...closed, claim: heaviest(CLAIM_MAX_CHARS) }],
    }).findings[0];
    expect(both?.reason).toBe('…');
    expect(both?.claim.length).toBeGreaterThan(1);
    expect(bytes(both)).toBeLessThanOrEqual(HANDED_ON_FINDING_MAX_BYTES);
  });

  it('put an open finding before a closed one of its severity, so the bound drops a closed one first', () => {
    const closed = Array.from({ length: HANDED_ON_FINDINGS_MAX_COUNT }, (_, index) => ({
      severity: 'minor' as const,
      file: `src/closed${String(index)}.ts`,
      claim: 'Settled.',
      state: 'closed' as const,
      closure: 'fixed' as const,
      reason: 'Fixed by the second round.',
    }));
    const { findings, findingsLeftOut } = recordOf({
      findings: closed,
      review: {
        verdict: 'approve',
        outcome: 'completed',
        findings: [{ severity: 'minor', file: 'src/open.ts', claim: 'Open.', evidence: 'x' }],
      },
    });
    expect(findings[0]?.file).toBe('src/open.ts');
    expect(findingsLeftOut).toBe(1);
  });

  it('fit their share where closed findings carry the longest reasons, cutting the reason before the claim', () => {
    const passed = largestReview().map(({ evidence: _evidence, ...finding }) => ({
      ...finding,
      state: 'closed' as const,
      closure: 'fixed' as const,
      reason: heaviest(1000),
    }));
    const { findings } = recordOf({ findings: passed });
    expect(findings).toHaveLength(HANDED_ON_FINDINGS_MAX_COUNT);
    for (const finding of findings) {
      expect(PullRequestFindingSchema.parse(finding)).toEqual(finding);
      expect(bytes(finding)).toBeLessThanOrEqual(HANDED_ON_FINDING_MAX_BYTES);
    }
    expect(bytes(findings)).toBeLessThanOrEqual(HANDED_ON_FINDINGS_MAX_BYTES);
  });

  it('keep the most severe where some must be left out, each severity in the order the review gave', () => {
    const many = Array.from({ length: 20 }, (_, index) => ({
      severity: index < 15 ? ('nit' as const) : ('blocker' as const),
      file: `src/f${String(index)}.ts`,
      claim: `Finding ${String(index)}.`,
      evidence: 'Shown.',
    }));
    const { findings, findingsLeftOut } = recordOf({
      review: { verdict: 'request_changes', outcome: 'completed', findings: many },
    });
    expect(findingsLeftOut).toBe(many.length - HANDED_ON_FINDINGS_MAX_COUNT);
    expect(findings.map((f) => f.file)).toEqual(
      [15, 16, 17, 18, 19, 0, 1, 2, 3, 4, 5, 6].map((i) => `src/f${String(i)}.ts`),
    );
  });

  it('go whole where they fit, and cut at the claim where not — marked, and never through a character', () => {
    const fits = {
      severity: 'major' as const,
      file: 'src/a.ts',
      line: 3,
      claim: 'Leaks.',
      evidence: 'x',
    };
    const long = { ...fits, file: 'src/b.ts', claim: '😀'.repeat(CLAIM_MAX_CHARS / 2) };
    const { findings, findingsLeftOut } = recordOf({
      review: { verdict: 'request_changes', outcome: 'completed', findings: [fits, long] },
    });
    // A claim cut to fit is no finding left out.
    expect(findingsLeftOut).toBeUndefined();
    expect(findings[0]).toEqual({
      severity: 'major',
      file: 'src/a.ts',
      line: 3,
      claim: 'Leaks.',
      state: 'open',
    });
    const cut = findings[1];
    expect(cut?.file).toBe('src/b.ts');
    expect(cut?.claim.endsWith('…')).toBe(true);
    expect(long.claim.startsWith(cut?.claim.slice(0, -1) ?? '∅')).toBe(true);
    // A lone high surrogate would serialise escaped, as no character at all.
    expect(cut?.claim).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(bytes(cut)).toBeLessThanOrEqual(HANDED_ON_FINDING_MAX_BYTES);
  });
});

/**
 * Contract: a decision on the review's findings is set aside only by an
 * explicit override naming whose act it is and why, and the record keeps the
 * decision it set aside — never a silent change of answer.
 */
describe('an override of the decision on the findings', () => {
  const REVIEW = {
    verdict: 'request_changes',
    outcome: 'completed',
    findings: [{ severity: 'major', file: 'src/a.ts', claim: 'Leaks.', evidence: 'x' }],
  };
  const OVERRIDE = {
    by: 'shepherd_rule',
    reason: 'The attempt budget of this pull request is reached.',
  } as const;

  it('turns fix_before_merge into publish_as_is, recording who, why and what it set aside', () => {
    expect(
      recordOf({ review: REVIEW, afterReview: 'fix_before_merge', override: OVERRIDE }),
    ).toMatchObject({
      afterReview: 'publish_as_is',
      afterReviewOverride: { ...OVERRIDE, overrode: 'fix_before_merge' },
    });
  });

  it('sets nothing aside over publish_as_is, or where nothing was decided', () => {
    const asIs = recordOf({ review: REVIEW, afterReview: 'publish_as_is', override: OVERRIDE });
    expect(asIs.afterReview).toBe('publish_as_is');
    expect(asIs.afterReviewOverride).toBeUndefined();
    const unfinished = recordOf({
      review: { verdict: null, outcome: 'failed', findings: null },
      override: OVERRIDE,
    });
    expect(unfinished.afterReview).toBeUndefined();
    expect(unfinished.afterReviewOverride).toBeUndefined();
    const handedNone = recordOf({ review: REVIEW, override: OVERRIDE });
    expect(handedNone.afterReview).toBeUndefined();
    expect(handedNone.afterReviewOverride).toBeUndefined();
  });

  it("sets aside the fix_before_merge of a review that found nothing and did not approve, as any finished review's", () => {
    const nothingFound = recordOf({
      review: { ...REVIEW, verdict: 'comment', findings: [] },
      afterReview: 'fix_before_merge',
      override: OVERRIDE,
    });
    expect(nothingFound).toMatchObject({
      afterReview: 'publish_as_is',
      afterReviewOverride: { ...OVERRIDE, overrode: 'fix_before_merge' },
    });
    expect(nothingFound.severest).toBeUndefined();
  });

  it('is refused without a named authority and a reason', () => {
    for (const override of [
      { reason: 'Because.' },
      { by: 'operator' },
      { by: 'anyone', reason: 'x' },
    ]) {
      expect(
        HostCommitDescribeInputSchema.safeParse({ bindingId: 'hb_app', range: RANGE, override })
          .success,
      ).toBe(false);
    }
  });

  it('stands with the decision where none is given', () => {
    expect(recordOf({ review: REVIEW, afterReview: 'fix_before_merge' })).toMatchObject({
      afterReview: 'fix_before_merge',
    });
    expect(
      recordOf({ review: REVIEW, afterReview: 'fix_before_merge' }).afterReviewOverride,
    ).toBeUndefined();
  });
});

/**
 * Contract: a review that finished is recorded with a decision on its
 * findings — one it found nothing in included, which the publication settles
 * `publish_as_is` without asking — and one that did not finish with none.
 */
describe('the decision on a review that finished', () => {
  const finished = (findings: unknown[]) => ({
    verdict: 'approve',
    outcome: 'completed',
    findings,
  });

  it('is recorded where the review found nothing, as it was settled, with no severest beside it', () => {
    const record = recordOf({ review: finished([]), afterReview: 'publish_as_is' });
    expect(record.afterReview).toBe('publish_as_is');
    expect(record.severest).toBeUndefined();
    expect(record.findings).toEqual([]);
  });

  it('is one of the two the rounds rule makes, and never undecided', () => {
    const findings = [{ severity: 'minor', file: 'src/a.ts', claim: 'Off by one.', evidence: 'x' }];
    for (const afterReview of ['fix_before_merge', 'publish_as_is'] as const) {
      expect(recordOf({ review: finished(findings), afterReview }).afterReview).toBe(afterReview);
    }
    for (const afterReview of ['undecided', null]) {
      expect(
        HostCommitDescribeInputSchema.safeParse({
          bindingId: 'hb_app',
          range: RANGE,
          review: finished(findings),
          afterReview,
        }).success,
        String(afterReview),
      ).toBe(false);
    }
  });

  it('is recorded as fix_before_merge over a review that found nothing and did not approve, with no severest beside it', () => {
    const commented = { verdict: 'comment', outcome: 'completed', findings: [] };
    const record = recordOf({ review: commented, afterReview: 'fix_before_merge' });
    expect(record.afterReview).toBe('fix_before_merge');
    expect(record.severest).toBeUndefined();
  });

  it('is absent where the review did not finish, whatever was handed', () => {
    const unfinished = { verdict: null, outcome: 'failed', findings: null };
    expect(recordOf({ review: unfinished, afterReview: 'publish_as_is' }).afterReview).toBe(
      undefined,
    );
  });
});

/**
 * Contract: beside the decision goes the most severe finding of the review it
 * was made on, which the push gate holds a `publish_as_is` to — however many
 * findings the hand-on leaves out, and only where a decision is recorded.
 */
describe('the most severe finding beside the decision', () => {
  const finding = (severity: (typeof SEVERITIES)[number], claim = severity) => ({
    severity,
    file: 'src/a.ts',
    claim,
    evidence: 'x',
  });
  const review = (findings: unknown[]) => ({
    verdict: 'request_changes',
    outcome: 'completed',
    findings,
  });

  it('is the worst severity among the findings, in any order', () => {
    for (const worst of SEVERITIES) {
      const below = SEVERITIES.slice(0, SEVERITIES.indexOf(worst));
      const findings = [...below, worst, ...below].map((severity) => finding(severity));
      expect(recordOf({ review: review(findings) }).severest, worst).toBe(worst);
    }
  });

  it('counts a finding the hand-on left out', () => {
    const many = Array.from({ length: HANDED_ON_FINDINGS_MAX_COUNT + 1 }, (_, i) =>
      finding('nit', `nit ${String(i)}`),
    );
    expect(recordOf({ review: review(many) }).severest).toBe('nit');
  });

  it('is recorded with the decision and only with it: none where the review found nothing or did not finish', () => {
    expect(recordOf({ review: review([]) }).severest).toBeUndefined();
    const passedOn = { severity: 'blocker', file: 'src/a.ts', claim: 'Leaks.', state: 'open' };
    expect(recordOf({ findings: [passedOn] }).severest).toBeUndefined();
  });
});
