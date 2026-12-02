import { z } from 'zod';
import { type DeskLens } from './dailyTradingCycleLenses.js';
export { DESK_LENSES, type DeskLens } from './dailyTradingCycleLenses.js';
export const DESK_TALLY_RULE =
  'The desk approves candidates only after every blocking finding is resolved.';
export const LENS_NAMES: Record<DeskLens, string> = {
  fundamentals: 'fundamentals',
  macro: 'macro',
  technical: 'technical',
  priorLearnings: 'prior-learnings',
  priorDecisions: 'prior-decisions',
  risk: 'risk',
  principles: 'principles',
};

/** A critical or major finding blocks approval until it is resolved. */
export const BLOCKING_SEVERITIES = ['critical', 'major'] as const;
/** A minor or nit finding is advisory: the desk may skip it with one line. */
export const ADVISORY_SEVERITIES = ['minor', 'nit'] as const;
export const FINDING_SEVERITIES = [...BLOCKING_SEVERITIES, ...ADVISORY_SEVERITIES] as const;

/**
 * Where a finding stands. `revised` and `answered` resolve it: the candidate
 * changed, or evidence shows the finding does not apply. `skipped` is the
 * advisory skip, and never resolves a blocking finding. `open` resolves nothing.
 */
export const FINDING_STATUSES = ['open', 'revised', 'answered', 'skipped'] as const;
export const RESOLVING_STATUSES = ['revised', 'answered'] as const;

export const SetCandidateSchema = z
  .object({
    candidateId: z.string().min(1),
    instrument: z.string().min(1),
    direction: z.enum(['long', 'short']),
    hypothesisId: z.string().min(1),
  })
  .passthrough();

export const DeskFindingSchema = z
  .object({
    candidateId: z.string().min(1),
    lens: z.string().min(1),
    severity: z.enum(FINDING_SEVERITIES),
    status: z.enum(FINDING_STATUSES),
    finding: z.string().min(1),
    resolution: z.string(),
  })
  .passthrough();
export type DeskFinding = z.infer<typeof DeskFindingSchema>;

export type CandidateTally = z.infer<typeof SetCandidateSchema> & {
  approved: boolean;
  why: string;
};

/** A critical or major finding that neither a revision nor an evidenced answer has resolved. */
export function isUnresolvedBlocking(finding: DeskFinding): boolean {
  return (
    (BLOCKING_SEVERITIES as readonly string[]).includes(finding.severity) &&
    !(RESOLVING_STATUSES as readonly string[]).includes(finding.status)
  );
}

/** The unresolved blocking findings on one candidate. */
export function blockingFindingsOn(
  candidateId: string,
  findings: readonly DeskFinding[],
): DeskFinding[] {
  return findings.filter((f) => f.candidateId === candidateId && isUnresolvedBlocking(f));
}

export function describeBlocking(finding: DeskFinding): string {
  return `an unresolved ${finding.severity} finding from the ${finding.lens} lens (status ${finding.status}): ${finding.finding}`;
}

export interface DeskApprovalIssue {
  path: Array<string | number>;
  message: string;
}

const DeskApprovalViewSchema = z
  .object({
    candidates: z.array(z.object({ candidateId: z.string() }).passthrough()),
    findings: z.array(DeskFindingSchema),
  })
  .passthrough();

/**
 * The severity gate on the desk's own result. A candidate the desk returns
 * may carry no unresolved critical or major finding, so each such finding
 * loops back to the desk until it is revised, answered with evidence or its
 * candidate dropped. Minor and nit findings pass whatever their status. An
 * output of the wrong shape is the output schema's to refuse.
 */
export function deskApprovalIssues(output: unknown): DeskApprovalIssue[] {
  const view = DeskApprovalViewSchema.safeParse(output);
  if (!view.success) return [];
  const returned = new Set(view.data.candidates.map((c) => c.candidateId));
  const issues: DeskApprovalIssue[] = [];
  view.data.findings.forEach((finding, i) => {
    if (!returned.has(finding.candidateId) || !isUnresolvedBlocking(finding)) return;
    issues.push({
      path: ['findings', i, 'status'],
      message: `Candidate ${finding.candidateId} carries ${describeBlocking(finding)}. Only a revision (status "revised") or an evidenced answer (status "answered") resolves a blocking finding. Resolve it and review the candidate again, or drop ${finding.candidateId} from candidates.`,
    });
  });
  return issues;
}
