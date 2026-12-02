/**
 * How the Strategy Desk's review decides, computed by code wherever a set or
 * a round is read. Seven lenses each give a candidate approved or rejected
 * with a reason, and a lens that says nothing approves. A candidate passes
 * when fewer than half the lenses reject it. No model folds the verdicts.
 *
 * A desk run reviews in rounds. A round that approves nothing goes back to
 * the strategist with every lens finding, until a round approves a candidate
 * or the run's round budget is spent. `deskRoundDerivation` decides each
 * round and carries the rounds so far, so the next strategist reads every
 * finding and the set records how the desk got there.
 */
import { z } from 'zod';
import { DESK_LENSES, type DeskLens } from './dailyTradingCycleLenses.js';

export { DESK_LENSES, type DeskLens } from './dailyTradingCycleLenses.js';

/** What one lens may say on one candidate. Silence is an approval. */
export const LENS_VERDICTS = ['approved', 'rejected'] as const;
export type LensVerdict = (typeof LENS_VERDICTS)[number];

/** The one sentence every prompt and doc quotes, so the rule lives here alone. */
export const DESK_TALLY_RULE = `A candidate is approved unless ${String(Math.ceil(DESK_LENSES.length / 2))} or more of the ${String(DESK_LENSES.length)} lenses rejected it. A lens that gave no verdict approves.`;

/** Each lens as prose and task ids name it. */
export const LENS_NAMES: Record<DeskLens, string> = {
  fundamentals: 'fundamentals',
  macro: 'macro',
  technical: 'technical',
  priorLearnings: 'prior-learnings',
  priorDecisions: 'prior-decisions',
  risk: 'risk',
  principles: 'principles',
};

export const LensFindingSchema = z
  .object({
    candidateId: z.string().min(1),
    // Only a rejection counts against a candidate, so any other word approves.
    verdict: z.string(),
    reason: z.string(),
  })
  .passthrough();
export type LensFinding = z.infer<typeof LensFindingSchema>;

/**
 * A reviewed candidate as the strategist proposed it. Only what names the
 * trade is required, so an operator can write one by hand: the instrument,
 * the direction and the label of the hypothesis it tests.
 */
export const SetCandidateSchema = z
  .object({
    candidateId: z.string().min(1),
    instrument: z.string().min(1),
    direction: z.enum(['long', 'short']),
    hypothesisId: z.string().min(1),
  })
  .passthrough();
export type SetCandidate = z.infer<typeof SetCandidateSchema>;

export interface CandidateTally {
  candidateId: string;
  instrument: string;
  direction: 'long' | 'short';
  hypothesisId: string;
  approvals: number;
  rejections: number;
  /** The lenses that gave this candidate no verdict. Each counts as an approval. */
  silent: DeskLens[];
  approved: boolean;
  /** Why, in one sentence a decide refusal or a record can quote. */
  why: string;
}

export interface ReviewParts {
  candidates: readonly SetCandidate[];
  lenses: Partial<Record<DeskLens, readonly LensFinding[] | null | undefined>>;
}

/** The tally of every candidate, in proposal order. A repeated candidateId counts once, at its first proposal. */
export function tallyReview(review: ReviewParts): CandidateTally[] {
  const seen = new Set<string>();
  return review.candidates.flatMap((candidate): CandidateTally[] => {
    const id = candidate.candidateId;
    if (seen.has(id)) return [];
    seen.add(id);
    let approvals = 0;
    let rejections = 0;
    const silent: DeskLens[] = [];
    const rejectedBy: DeskLens[] = [];
    for (const lens of DESK_LENSES) {
      const said = review.lenses[lens]?.find((f) => f.candidateId === id);
      if (said === undefined) {
        silent.push(lens);
        approvals += 1;
      } else if (said.verdict === 'rejected') {
        rejections += 1;
        rejectedBy.push(lens);
      } else {
        approvals += 1;
      }
    }
    const approved = rejections * 2 < DESK_LENSES.length;
    const why = approved
      ? `${id} was approved by ${String(approvals)} of ${String(DESK_LENSES.length)} lenses.`
      : `${id} was rejected by ${String(rejections)} of ${String(DESK_LENSES.length)} lenses (${rejectedBy.join(', ')}).`;
    return [
      {
        candidateId: id,
        instrument: candidate.instrument,
        direction: candidate.direction,
        hypothesisId: candidate.hypothesisId,
        approvals,
        rejections,
        silent,
        approved,
        why,
      },
    ];
  });
}

// ── One review round ──────────────────────────────────────────────────────

/** The run deriver each round's decision task names, registered by the runtime. */
export const DESK_ROUND_DERIVER = 'trading.desk-round' as const;

/**
 * approved: a candidate passed, so the round's set is written. revise: nothing
 * passed and the budget holds another round, so the strategist goes again
 * with the findings. exhausted: nothing passed and the budget is spent, so the
 * last round's set is written with nothing approved. unreviewed: no lens
 * answered, so no review has seen the candidates and no set is written.
 */
export const DESK_ROUND_DECISIONS = ['approved', 'revise', 'exhausted', 'unreviewed'] as const;
export type DeskRoundDecision = (typeof DESK_ROUND_DECISIONS)[number];

/** What one lens said on one candidate, as the strategist reads it next round. */
export interface LensSaid {
  lens: DeskLens;
  verdict: string;
  reason: string;
}

export interface CandidateFinding {
  candidateId: string;
  instrument: string;
  direction: string;
  approved: boolean;
  why: string;
  said: LensSaid[];
}

export interface DeskRoundRecord {
  round: number;
  decision: DeskRoundDecision;
  reason: string;
  candidates: unknown[];
  lenses: Partial<Record<DeskLens, unknown[] | null>>;
  findings: CandidateFinding[];
  /** Each lens's summary of the round, null where the lens gave none. */
  summaries: Partial<Record<DeskLens, string | null>>;
}

export interface DeskRoundValue extends DeskRoundRecord {
  approvedIds: string[];
  /** Every round of the run so far, this one last. */
  history: DeskRoundRecord[];
}

const RoundArgsSchema = z
  .object({
    round: z.number().int().min(1),
    rounds: z.number().int().min(1),
    candidates: z.array(SetCandidateSchema).nullish(),
    lenses: z.record(z.array(LensFindingSchema).nullish()).default({}),
    summaries: z.record(z.string().nullish()).default({}),
    history: z.array(z.unknown()).nullish(),
  })
  .passthrough();

/**
 * Decide one round by the tally. The strategist's candidates arrive absent
 * where it returned no result, and each lens's verdicts absent where it
 * failed. A round with no candidate goes back to the strategist, as a round
 * that approves nothing does, until the budget is spent.
 */
export function deskRoundDerivation(
  args: unknown,
): { ok: true; value: DeskRoundValue } | { ok: false; message: string } {
  const parsed = RoundArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      message: `The round's inputs do not parse (${first ? `${first.path.join('.') || '(root)'}: ${first.message}` : 'invalid'}).`,
    };
  }
  const { round, rounds, candidates, lenses, summaries } = parsed.data;
  const history = (parsed.data.history ?? []) as DeskRoundRecord[];
  const last = round >= rounds;
  const lensFindings = Object.fromEntries(
    DESK_LENSES.map((lens) => [lens, lenses[lens] ?? null]),
  ) as Record<DeskLens, LensFinding[] | null>;
  const lensSummaries = Object.fromEntries(
    DESK_LENSES.map((lens) => [lens, summaries[lens] ?? null]),
  ) as Record<DeskLens, string | null>;
  const again = (why: string): { decision: DeskRoundDecision; reason: string } =>
    last
      ? {
          decision: 'exhausted',
          reason: `${why} The run's budget of ${String(rounds)} rounds is spent, so the desk writes the set with nothing approved. A later cycle may run the desk again.`,
        }
      : {
          decision: 'revise',
          reason: `${why} The strategist goes again with every finding, in round ${String(round + 1)} of ${String(rounds)}.`,
        };

  let outcome: { decision: DeskRoundDecision; reason: string };
  let findings: CandidateFinding[] = [];
  let approvedIds: string[] = [];
  if (candidates === undefined || candidates === null) {
    outcome = again(`Round ${String(round)}: the strategist returned no result.`);
  } else if (candidates.length === 0) {
    outcome = again(`Round ${String(round)}: the strategist proposed no candidate.`);
  } else if (DESK_LENSES.every((lens) => lensFindings[lens] === null)) {
    outcome = {
      decision: 'unreviewed',
      reason: `Round ${String(round)}: no lens returned a result, so no review has seen the candidates. The desk writes no set, and a later cycle may run it again.`,
    };
  } else {
    const tallies = tallyReview({ candidates, lenses: lensFindings });
    approvedIds = tallies.filter((t) => t.approved).map((t) => t.candidateId);
    findings = tallies.map((t) => ({
      candidateId: t.candidateId,
      instrument: t.instrument,
      direction: t.direction,
      approved: t.approved,
      why: t.why,
      said: DESK_LENSES.flatMap((lens) => {
        const said = lensFindings[lens]?.find((f) => f.candidateId === t.candidateId);
        return said ? [{ lens, verdict: said.verdict, reason: said.reason }] : [];
      }),
    }));
    outcome =
      approvedIds.length > 0
        ? {
            decision: 'approved',
            reason: `Round ${String(round)}: the review approved ${approvedIds.join(', ')}. ${DESK_TALLY_RULE}`,
          }
        : again(
            `Round ${String(round)}: the review approved none of ${String(tallies.length)} candidates.`,
          );
  }
  const record: DeskRoundRecord = {
    round,
    ...outcome,
    candidates: candidates ?? [],
    lenses: lensFindings,
    findings,
    summaries: lensSummaries,
  };
  return { ok: true, value: { ...record, approvedIds, history: [...history, record] } };
}
