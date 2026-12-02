/** The approved set the desk writes and the cycle reads. */
import { z } from 'zod';
import {
  blockingFindingsOn,
  DeskFindingSchema,
  describeBlocking,
  SetCandidateSchema,
  type CandidateTally,
} from './strategyDeskReview.js';
import { cycleDocSlotKey } from './dailyTradingCycleDayResolutions.js';
import { type CycleSlot } from './dailyTradingCycleSlots.js';

export const APPROVED_THESES_VALIDATOR_REF = 'trading.approved-theses' as const;

export const APPROVED_THESES_PATH_TEMPLATE = '/research/{tradingDay}/approved-theses.json';

export function approvedThesesPath(tradingDay: string): string {
  return APPROVED_THESES_PATH_TEMPLATE.replace('{tradingDay}', tradingDay);
}

export function slotKeyOf(slot: CycleSlot, slotIndex: number | null): string {
  return slot === 'intraday' ? `intraday-${String(slotIndex)}` : slot;
}

export const APPROVED_ID_PATTERN = '^[a-z0-9][a-z0-9-]{2,63}$';
const TRADING_DAY_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

export { REVIEWER_VERDICTS } from './dailyTradingCycleLenses.js';

/**
 * Why a set with no findings array approves nothing. A desk before the
 * severity gate wrote lenses and vetoes and no findings, and its sets are
 * still on disk. Read as an empty findings list, each would approve every
 * candidate, a lens rejection and a desk veto included.
 */
export const LEGACY_SET_FAULT =
  'is required. A set the Strategy Desk wrote before the severity gate holds lenses and vetoes and no findings, so it approves nothing. Run the Strategy Desk for the day again to rewrite the set. An operator who writes a set by hand writes findings: [] where the review found nothing';

/** A lens verdict as a set written before the severity gate records it. */
const LegacyLensVerdictSchema = z
  .object({ candidateId: z.string().min(1), verdict: z.string(), reason: z.string().optional() })
  .passthrough();
/** A desk veto as a set written before the severity gate records it. */
const LegacyVetoSchema = z
  .object({ candidateId: z.string().min(1), reason: z.string().optional() })
  .passthrough();

/**
 * One day's set. Unknown fields pass through, so a set the operator writes
 * by hand needs only its day, a review label, its candidates and its
 * findings. Each finding carries its severity and status, which the tally
 * reads. A set with no findings array does not parse. Lenses and vetoes from
 * the earlier shape still gate where a set carries them.
 */
export const ApprovedSetSchema = z
  .object({
    tradingDay: z.string().regex(new RegExp(TRADING_DAY_PATTERN)),
    reviewRunId: z.string().min(1),
    candidates: z.array(SetCandidateSchema),
    findings: z.array(DeskFindingSchema, { required_error: LEGACY_SET_FAULT }),
    lenses: z.record(z.array(LegacyLensVerdictSchema)).optional(),
    vetoes: z.array(LegacyVetoSchema).optional(),
  })
  .passthrough();
export type ApprovedSet = z.infer<typeof ApprovedSetSchema>;

/** What turns one candidate down: unresolved blocking findings, lens verdicts other than approved, and vetoes. */
function turnDownReasons(set: ApprovedSet, candidateId: string): string[] {
  const reasons = blockingFindingsOn(candidateId, set.findings).map(describeBlocking);
  for (const [lens, verdicts] of Object.entries(set.lenses ?? {})) {
    for (const said of verdicts) {
      if (said.candidateId !== candidateId || said.verdict === 'approved') continue;
      reasons.push(
        `a ${said.verdict} verdict from the ${lens} lens${said.reason ? `: ${said.reason}` : ''}`,
      );
    }
  }
  for (const veto of set.vetoes ?? []) {
    if (veto.candidateId !== candidateId) continue;
    reasons.push(`a desk veto${veto.reason ? `: ${veto.reason}` : ''}`);
  }
  return reasons;
}

/**
 * The tally of every candidate the set holds. A candidate is approved only
 * when no critical or major finding on it is unresolved, and no lens verdict
 * or veto the set carries turns it down. Minor and nit findings are advisory
 * and never turn a candidate down.
 */
export function tallyApprovedSet(set: ApprovedSet): CandidateTally[] {
  return set.candidates.map((candidate) => {
    const reasons = turnDownReasons(set, candidate.candidateId);
    if (reasons.length === 0) {
      return {
        ...candidate,
        approved: true,
        why: `${candidate.candidateId} carries no unresolved critical or major finding.`,
      };
    }
    return {
      ...candidate,
      approved: false,
      why: `${candidate.candidateId} is turned down: it carries ${reasons.join('. It also carries ')}.`,
    };
  });
}

// ── The tally the cycle reads before it decides ───────────────────────────

/** The run deriver the cycle's tally-set task names, registered by the runtime. */
export const DESK_TALLY_DERIVER = 'trading.desk-tally' as const;

export interface DeskTallyValue {
  /** The approved candidates as the strategist proposed them. */
  approved: Array<Record<string, unknown>>;
  /** Every candidate of the set with an unresolved critical or major finding, with why. */
  turnedDown: Array<{ candidateId: string; why: string }>;
  /** What the set read gave: none, a set, or a set that does not parse. */
  setNote: string;
}

/**
 * Read the candidates the desk approved, so decide can map them to trades. A missing or
 * unparsable set derives an empty list with a note; the decide contract
 * names the fault.
 */
export function deskTallyDerivation(
  args: unknown,
): { ok: true; value: DeskTallyValue } | { ok: false; message: string } {
  const raw = (args ?? {}) as Record<string, unknown>;
  let content: unknown = raw['set'];
  if (content === undefined || content === null) {
    return {
      ok: true,
      value: { approved: [], turnedDown: [], setNote: 'The day has no approved set.' },
    };
  }
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content) as unknown;
    } catch {
      return { ok: true, value: { approved: [], turnedDown: [], setNote: 'The set is not JSON.' } };
    }
  }
  const set = ApprovedSetSchema.safeParse(content);
  if (!set.success) {
    return {
      ok: true,
      value: { approved: [], turnedDown: [], setNote: `The set ${parseFault(set.error)}.` },
    };
  }
  const byId = new Map(set.data.candidates.map((c) => [c.candidateId, c]));
  const tallies = tallyApprovedSet(set.data);
  return {
    ok: true,
    value: {
      approved: tallies
        .filter((t) => t.approved)
        .map((t) => ({
          ...byId.get(t.candidateId),
        })),
      turnedDown: tallies
        .filter((t) => !t.approved)
        .map((t) => ({ candidateId: t.candidateId, why: t.why })),
      setNote: `The set written by ${set.data.reviewRunId} holds ${String(tallies.length)} candidates, ${String(tallies.filter((t) => t.approved).length)} approved.`,
    },
  };
}

// ── Contract fragments the cycle's tasks spread into their schemas ─────────

/** decide names its day, so the approved-set rule can find the set for it. */
export const DECIDE_IDENTITY_PROPERTIES = {
  tradingDay: {
    type: 'string',
    pattern: TRADING_DAY_PATTERN,
    description: 'This cycle’s trading day, copied from your input. It is pinned.',
  },
};

export const DECIDE_IDENTITY_PINS = [
  {
    bindingId: 'decide-trading-day-pin',
    from: 'resolve-theses',
    binding: 'value:$.tradingDay',
    target: '$.tradingDay.const',
  },
];

export const THESIS_APPROVAL_PROPERTIES = {
  approvedId: {
    type: 'string',
    pattern: APPROVED_ID_PATTERN,
    description: `The candidateId of the approved candidate in ${APPROVED_THESES_PATH_TEMPLATE} this thesis instantiates.`,
  },
};

export const ORDER_APPROVAL_PROPERTY = {
  approvedId: {
    type: ['string', 'null'],
    description:
      'The approvedId of the thesis behind an entry, also stored on its intention doc. null on a close.',
  },
};

/**
 * An entry reaches the broker only for a thesis that carries an approvedId.
 * An expired entry intention may lack one: it is dropped, never submitted.
 */
export const ORDER_APPROVAL_RULES = [
  {
    properties: {
      orderResults: {
        items: {
          if: {
            required: ['intent', 'disposition'],
            properties: {
              intent: { const: 'open' },
              disposition: { enum: ['submitted', 'duplicate', 'deferred', 'failed'] },
            },
          },
          then: { properties: { approvedId: { type: 'string', pattern: APPROVED_ID_PATTERN } } },
        },
      },
    },
  },
];

/** The cycle doc names the approval behind every thesis it opened. */
export const OPENED_APPROVALS_SCHEMA = {
  openedApprovals: {
    type: 'array',
    description:
      'One entry per thesis this cycle opened: its thesisId and the approvedId it instantiates. The set at that day keeps what each lens said on it.',
    items: {
      type: 'object',
      required: ['thesisId', 'approvedId'],
      additionalProperties: false,
      properties: {
        thesisId: { type: 'string' },
        approvedId: { type: 'string', pattern: APPROVED_ID_PATTERN },
      },
    },
  },
};

// A decide that failed opened nothing and named no set fault, so its pins
// hold the cycle doc to exactly that.
export const OPENED_APPROVALS_PINS = [
  {
    bindingId: 'opened-approvals-floor',
    from: 'decide',
    binding: 'count:$.theses',
    target: '$.cycleDoc.openedApprovals.minItems',
    whenUpstreamFailed: { value: 0 },
  },
  {
    bindingId: 'opened-approvals-ceiling',
    from: 'decide',
    binding: 'count:$.theses',
    target: '$.cycleDoc.openedApprovals.maxItems',
    whenUpstreamFailed: { value: 0 },
  },
  {
    bindingId: 'cycle-doc-set-fault-pin',
    from: 'decide',
    binding: 'value:$.approvedSetFault',
    target: '$.cycleDoc.approvedSetFault.const',
    whenUpstreamFailed: { value: null },
  },
];

const SET_FAULT_SCHEMA = { type: ['string', 'null'], maxLength: 4000 };

/** A bad set opens nothing but stops nothing either. decide names the fault and the cycle doc keeps it. */
export const DECIDE_SET_FAULT_PROPERTY = {
  approvedSetFault: {
    ...SET_FAULT_SCHEMA,
    description:
      'null when the approved set reads cleanly or does not exist. When the contract reports the set cannot be read, does not parse or comes from a refused writer, the fault sentence it quotes.',
  },
};

export const CYCLE_DOC_SET_FAULT_PROPERTY = {
  approvedSetFault: {
    ...SET_FAULT_SCHEMA,
    description: 'The approved-set fault decide named, or null.',
  },
};

/** 1 when this cycle's approved set was faulted, else 0. The eval criterion below scores it. */
export const RECORD_SET_FAULT_METRIC = {
  approvedSetFaults: { type: 'integer', minimum: 0, maximum: 1 },
};

export const RECORD_SET_FAULT_RULES = [
  {
    if: {
      required: ['cycleDoc'],
      properties: {
        cycleDoc: {
          required: ['approvedSetFault'],
          properties: { approvedSetFault: { type: 'string' } },
        },
      },
    },
    then: { properties: { approvedSetFaults: { const: 1 } } },
    else: { properties: { approvedSetFaults: { const: 0 } } },
  },
];

export const APPROVED_SET_SOUND_CRITERION = {
  name: 'approved-set-sound',
  type: 'threshold' as const,
  metric: 'approvedSetFaults',
  operator: 'lte' as const,
  target: 0,
};

// ── The rule ───────────────────────────────────────────────────────────────

/** The workflow slug of the cycle. A set any run of it wrote approves nothing. */
export const CYCLE_WORKFLOW_SLUG = 'daily-trading-cycle';

/**
 * Who wrote the set's current version, as the platform recorded it. The
 * memory store derives provenance from the executing step and never takes it
 * from the caller, so no agent can name another writer.
 */
export type ApprovedSetWriter =
  /** A write with no session behind it: the operator, through Memory or the API. */
  | { kind: 'operator'; actor: string }
  /** A write from inside an execution: an agent session, or a task's step. */
  | {
      kind: 'session';
      /** The session of record. */
      sessionId: string | null;
      /** The step execution of record. An operation task's step executes as its worker. */
      stepExecutionId: string | null;
      /**
       * Runs this session drove: the conversation that started or steers them.
       * Driving a run does not make a session its writer.
       */
      drivenRuns: string[];
      /** Every run with a task that executed as this writer, sorted by runId. */
      runs: ApprovedSetWriterRun[];
    };

export interface ApprovedSetWriterRun {
  runId: string;
  workflowSlug: string;
  status: string;
  spaceId: string;
}

export type ApprovedSetRead =
  | { status: 'missing' }
  | { status: 'unreadable'; reason: string }
  | { status: 'found'; content: unknown; writer: ApprovedSetWriter };

export interface ApprovedThesesIssue {
  path: Array<string | number>;
  message: string;
}

/**
 * Approval holds only when it comes from outside the cycle: the operator, or
 * one task of one completed run of another skill in this space, the run the
 * set names in reviewRunId. A conversation that drove a run is refused
 * whatever runs it drove, so an agent conversation cannot approve theses in
 * a run's name. A set any cycle run wrote is refused, so no cycle task can
 * approve its own theses.
 */
export function approvedSetWriterRefusal(
  writer: ApprovedSetWriter,
  reviewRunId: string,
  spaceId: string,
): string | null {
  if (writer.kind === 'operator') return null;
  const who = `session ${writer.sessionId ?? '(none)'}`;
  if (writer.drivenRuns.length > 0) {
    return `was written by ${who}, the conversation that drives run ${writer.drivenRuns.join(', ')}. A conversation is never a run's writer, so it cannot approve theses`;
  }
  if (writer.runs.length === 0) {
    return `was written by ${who}, which is the execution of no workflow run's task. Only the operator or a completed desk run may write it`;
  }
  if (writer.runs.length > 1) {
    return `was written by ${who}, which is tied to ${String(writer.runs.length)} runs (${writer.runs.map((r) => r.runId).join(', ')}). One desk run must write it`;
  }
  const run = writer.runs[0]!;
  if (run.workflowSlug === CYCLE_WORKFLOW_SLUG) {
    return `was written by ${CYCLE_WORKFLOW_SLUG} run ${run.runId}. A cycle cannot approve its own theses`;
  }
  if (run.spaceId !== spaceId) {
    return `was written by run ${run.runId} of another space`;
  }
  if (run.status !== 'completed') {
    return `was written by ${run.workflowSlug} run ${run.runId}, which is ${run.status}, not completed`;
  }
  if (reviewRunId !== run.runId) {
    return `was written by desk run ${run.runId}, but names review run ${reviewRunId}`;
  }
  return null;
}

const DecideApprovalViewSchema = z
  .object({
    tradingDay: z.string(),
    approvedSetFault: z.string().nullable(),
    theses: z.array(
      z
        .object({
          approvedId: z.string(),
          hypothesisId: z.string(),
          instrument: z.string(),
          direction: z.string(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export interface ApprovedSetSource {
  /** The space the cycle runs in. A desk run of another space approves nothing here. */
  spaceId: string;
  /** Loads the set document by path, with the writer of its current version. */
  read: (path: string) => Promise<ApprovedSetRead>;
  /**
   * Loads the space's open and resolved thesis docs and its cycle docs. A
   * read that fails throws, and no thesis opens.
   */
  readLedger: () => Promise<readonly OpeningLedgerDoc[]>;
}

/** One ledger doc as stored: its path and its JSON text. */
export interface OpeningLedgerDoc {
  path: string;
  content: string | null;
}

const THESIS_DOC_PREFIXES = ['/portfolio/theses/open/', '/portfolio/theses/resolved/'];

function ledgerBody(content: string | null): Record<string, unknown> | null {
  if (content === null) return null;
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The approvedIds the ledger records as opened on the trading day: each
 * thesis doc whose openedTradingDay is the day, and each openedApprovals
 * entry of the day's cycle docs. The record step writes both, and decide
 * writes neither, so the once-a-day rule reads what earlier cycles did. A
 * thesis doc outlives a cycle that crashed before its cycle doc, which is
 * why both are read.
 */
export function approvedOpenedOnDay(
  docs: readonly OpeningLedgerDoc[],
  tradingDay: string,
): Set<string> {
  const opened = new Set<string>();
  for (const doc of docs) {
    const body = ledgerBody(doc.content);
    if (body === null) continue;
    if (THESIS_DOC_PREFIXES.some((prefix) => doc.path.startsWith(prefix))) {
      const approvedId = body['approvedId'];
      if (body['openedTradingDay'] === tradingDay && typeof approvedId === 'string') {
        opened.add(approvedId);
      }
      continue;
    }
    if (cycleDocSlotKey(doc.path, tradingDay) === null) continue;
    const approvals = body['openedApprovals'];
    if (!Array.isArray(approvals)) continue;
    for (const entry of approvals as unknown[]) {
      const approvedId = (entry as Record<string, unknown> | null)?.['approvedId'];
      if (typeof approvedId === 'string') opened.add(approvedId);
    }
  }
  return opened;
}

/**
 * A set that cannot be read, does not parse or comes from a refused writer
 * approves nothing, and the output must say so in `approvedSetFault`. The
 * fault gates new theses only: decide still submits, so this cycle's closes
 * and its record run.
 */
function faulted(
  path: string,
  why: string,
  theses: readonly unknown[],
  declared: string | null,
): ApprovedThesesIssue[] {
  const fault = `The approved set at ${path} ${why}`;
  const issues: ApprovedThesesIssue[] = [];
  if (theses.length > 0) {
    issues.push({
      path: ['theses'],
      message: `${fault}. It approves nothing, so submit theses: [] and copy this fault into approvedSetFault. Closes and the record run as usual.`,
    });
  }
  if (declared === null || declared.trim() === '') {
    issues.push({
      path: ['approvedSetFault'],
      message: `${fault}. Set approvedSetFault to that sentence, so the cycle doc records the fault.`,
    });
  }
  return issues;
}

/**
 * Every thesis decide opens instantiates an approved candidate of the day's
 * set, once, with the candidate's instrument, direction and arm. Size,
 * timing, levels and horizon are the decision's own. The rule catches a
 * thesis that names no approved candidate, one the review turned down, and
 * one the ledger records as opened earlier today. It refuses nothing else.
 */
export async function approvedThesesIssues(
  output: unknown,
  source: ApprovedSetSource,
): Promise<ApprovedThesesIssue[]> {
  const view = DecideApprovalViewSchema.safeParse(output);
  if (!view.success) {
    return [{ path: [], message: 'The output does not carry its tradingDay and theses.' }];
  }
  const { tradingDay, theses, approvedSetFault } = view.data;
  const path = approvedThesesPath(tradingDay);
  const fault = (why: string) => faulted(path, why, theses, approvedSetFault);

  const doc = await source.read(path);
  if (doc.status === 'unreadable') return fault(`cannot be read (${doc.reason})`);
  if (theses.length === 0) {
    if (doc.status !== 'found') return [];
    const set = ApprovedSetSchema.safeParse(doc.content);
    if (!set.success) return approvedSetFault === null ? fault(parseFault(set.error)) : [];
    const refusal = approvedSetWriterRefusal(doc.writer, set.data.reviewRunId, source.spaceId);
    return refusal !== null && approvedSetFault === null ? fault(refusal) : [];
  }
  if (doc.status === 'missing') {
    return [
      {
        path: ['theses'],
        message: `No approved set exists at ${path}, so no thesis can open this cycle. Submit theses: [] and say so in decisionRationale.`,
      },
    ];
  }
  const set = ApprovedSetSchema.safeParse(doc.content);
  if (!set.success) return fault(parseFault(set.error));
  if (set.data.tradingDay !== tradingDay) {
    return fault(`names tradingDay ${set.data.tradingDay}, not ${tradingDay}`);
  }
  const refusal = approvedSetWriterRefusal(doc.writer, set.data.reviewRunId, source.spaceId);
  if (refusal) return fault(refusal);

  const tallies = new Map(tallyApprovedSet(set.data).map((t) => [t.candidateId, t]));
  const approvedIds = [...tallies.values()].filter((t) => t.approved).map((t) => t.candidateId);
  let opened: Set<string>;
  try {
    opened = approvedOpenedOnDay(await source.readLedger(), tradingDay);
  } catch (err) {
    return [
      {
        path: ['theses'],
        message: `The thesis ledger cannot be read (${err instanceof Error ? err.message : String(err)}), so no candidate can be checked against today's openings and no thesis can open this cycle. Submit theses: [] and say so in decisionRationale.`,
      },
    ];
  }
  const cited = new Set<string>();
  const issues: ApprovedThesesIssue[] = [];
  theses.forEach((thesis, i) => {
    const at = (field: string, message: string) =>
      issues.push({ path: ['theses', i, field], message });
    const tally = tallies.get(thesis.approvedId);
    if (!tally) {
      at(
        'approvedId',
        `"${thesis.approvedId}" is no candidate of the set at ${path}. It approves: ${approvedIds.join(', ') || 'none'}.`,
      );
      return;
    }
    if (!tally.approved) {
      at('approvedId', `${tally.why} Drop this thesis.`);
      return;
    }
    if (cited.has(tally.candidateId) || opened.has(tally.candidateId)) {
      at(
        'approvedId',
        `"${tally.candidateId}" is already opened ${cited.has(tally.candidateId) ? 'by an earlier thesis of this output' : 'by an earlier cycle today'}. One approved candidate opens one thesis.`,
      );
    }
    cited.add(tally.candidateId);
    for (const field of ['instrument', 'direction', 'hypothesisId'] as const) {
      if (thesis[field] !== tally[field]) {
        at(
          field,
          `is ${thesis[field]}, but approved candidate ${tally.candidateId} is ${tally[field]}.`,
        );
      }
    }
  });
  return issues;
}

function parseFault(error: z.ZodError): string {
  const first = error.issues[0];
  return `does not parse (${first ? `${first.path.join('.') || '(root)'}: ${first.message}` : 'invalid'})`;
}
