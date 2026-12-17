import { getDatabase } from '@aflow/database';
import {
  isProposalOfConversation,
  loadConversationLookup,
  proposalAuthorIds,
} from '@aflow/cybernetic-runtime';
import { agentRoleName } from '@aflow/schemas';
import type { LearnerProposeWithdrawInput, StagedChange } from '@aflow/schemas';
import type { InlineHandlerArgs } from './types.js';
import { emitStepSuccess, emitStepError } from './helpers.js';
import { requireSpaceId } from './spaceScope.js';
import { getCoachCrudRepos, writeCoachJsonDoc } from './coachCrudMemory.js';
import { logOrchestratorError } from '../../../../lib/orchestratorLogger.js';

/** Tolerant JSON parse of a persisted StagedChange doc (shared with coachCrud). */
export function parseStagedChange(content: string | null | undefined): StagedChange | null {
  if (!content) return null;
  try {
    return JSON.parse(content) as StagedChange;
  } catch {
    return null;
  }
}

export async function handleWithdrawProposal(
  args: InlineHandlerArgs,
  input: LearnerProposeWithdrawInput,
  startTime: number,
): Promise<void> {
  const spaceId = requireSpaceId(args.context);
  const { docRepo, dirRepo } = getCoachCrudRepos(args.context.tenantId);

  const found = await findProposalDoc(docRepo, spaceId, input.stagedChangeId);
  if (!found) {
    await emitStepError(
      args,
      'PROPOSAL_NOT_FOUND',
      `No staged change ${input.stagedChangeId} exists in this space.`,
      startTime,
      'validation',
    );
    return;
  }
  const sc = parseStagedChange(found.doc.inlineContent);
  if (!sc) {
    await emitStepError(
      args,
      'PROPOSAL_UNREADABLE',
      `Staged change ${input.stagedChangeId} could not be parsed.`,
      startTime,
      'internal',
    );
    return;
  }
  // Coach-authorship guard: operator-authored StagedChanges — historical
  // directive amendments, written with the zero-sentinel coachSessionId — are
  // operator intent and must never be retractable by an agent. Cross-SESSION
  // Coach withdrawal stays allowed by design: the Coach is one logical entity
  // per space, and boundary reviews clean up stale prior-session proposals.
  if (isOperatorAuthored(sc)) {
    await emitStepError(
      args,
      'PROPOSAL_NOT_WITHDRAWABLE',
      `Staged change ${input.stagedChangeId} is operator-authored (${sc.kind}). No agent may withdraw it.`,
      startTime,
      'validation',
    );
    return;
  }
  // Any other agent is one conversation, not a standing entity: it withdraws
  // only what that conversation proposed, the conversation the card names.
  const byCoach = args.context.agentDefinition.systemRole === 'cybernetic-coach';
  const ownership = byCoach ? 'own' : await proposedInCallersConversation(args, spaceId, sc);
  if (ownership === 'unknown') {
    await emitStepError(
      args,
      'PROPOSAL_OWNER_UNREADABLE',
      `The conversations behind staged change ${input.stagedChangeId} could not be read, so whether this conversation proposed it is unknown. Nothing was withdrawn. Retry the call.`,
      startTime,
      'transient',
      true,
    );
    return;
  }
  if (ownership === 'other') {
    await emitStepError(
      args,
      'PROPOSAL_NOT_WITHDRAWABLE',
      `Staged change ${input.stagedChangeId} was proposed by another conversation. You may withdraw only the proposals this conversation made, and the operator decides this one.`,
      startTime,
      'permission',
      false,
    );
    return;
  }
  if (sc.status !== 'proposed' && sc.status !== 'withdrawn') {
    await emitStepError(
      args,
      'PROPOSAL_NOT_WITHDRAWABLE',
      `Staged change ${input.stagedChangeId} has status '${sc.status}' — only 'proposed' can be withdrawn; operator decisions are immutable.`,
      startTime,
      'validation',
    );
    return;
  }

  // The link is written before the withdrawal, so a retry after a failed
  // withdrawal writes the same link again and then withdraws.
  const supersededBy = input.supersededBy;
  if (supersededBy !== undefined) {
    const linked = await linkReplacement(args, spaceId, sc, supersededBy, byCoach, startTime);
    if (!linked) return;
  }
  const success = {
    stagedChangeId: sc.id,
    status: 'withdrawn' as const,
    ...(supersededBy !== undefined ? { supersededBy } : {}),
  };

  if (sc.status === 'withdrawn') {
    // Idempotent: withdrawing an already-withdrawn proposal is a no-op success.
    await emitStepSuccess(args, success, startTime);
    return;
  }

  const resolvedBy = byCoach
    ? 'coach'
    : args.context.agentDefinition.systemRole === 'cybernetic-helmsman'
      ? 'helmsman'
      : 'agent';
  const updated: StagedChange = {
    ...sc,
    status: 'withdrawn',
    resolvedAt: new Date().toISOString(),
    resolvedBy,
    withdrawReason: input.reason,
    withdrawnBy: agentRoleName(args.context.agentDefinition),
  };
  await writeCoachJsonDoc(
    docRepo,
    dirRepo,
    `${found.dir}/${sc.id}.json`,
    updated,
    'json',
    spaceId,
    'overwrite',
    'staged_change',
  );

  try {
    const { appendEntityEvent } = await import('@aflow/redis');
    const { randomUUID } = await import('node:crypto');
    await appendEntityEvent(args.redis, {
      tenantId: args.context.tenantId,
      spaceId,
      event: {
        eventId: randomUUID(),
        eventType: 'entity.coach.withdrawn',
        spaceId,
        tenantId: args.context.tenantId,
        timestamp: Date.now(),
        causedBySessionId: args.context.runId,
        causedByStepExecutionId: args.stepExecutionId,
        payload: { stagedChangeId: sc.id, reason: input.reason },
        summary: byCoach
          ? 'Coach withdrew a proposal'
          : 'The conversation that proposed a change withdrew it',
      },
    });
  } catch {
    // Best-effort event emission
  }

  await emitStepSuccess(args, success, startTime);
}

/**
 * Whether the caller's session belongs to the conversation the proposal came
 * from. A delegated session counts as its top conversation, as on the card.
 * When the sessions cannot be read and the recorded session is not the
 * caller's, ownership is unknown: the caller is told to retry, not refused.
 */
async function proposedInCallersConversation(
  args: InlineHandlerArgs,
  spaceId: string,
  sc: StagedChange,
): Promise<'own' | 'other' | 'unknown'> {
  const sessionId = args.context.runId as string;
  if (sc.coachSessionId === sessionId) return 'own';
  try {
    const lookup = await loadConversationLookup(getDatabase(), args.context.tenantId, spaceId, [
      ...proposalAuthorIds(sc),
      sessionId,
    ]);
    return isProposalOfConversation(sc, sessionId, lookup) ? 'own' : 'other';
  } catch (err) {
    logOrchestratorError(
      '[learner.propose.withdraw] Could not load the conversations behind a proposal',
      err,
      {
        tenantId: args.context.tenantId,
        spaceId,
        sessionId,
        stagedChangeId: sc.id,
      },
    );
    return 'unknown';
  }
}

const PROPOSAL_DIRS = ['/coach/staged', '/coach/platform-issues'] as const;
const COACH_SESSION_SENTINEL = '00000000-0000-0000-0000-000000000000';

type CoachDocRepo = ReturnType<typeof getCoachCrudRepos>['docRepo'];

async function findProposalDoc(
  docRepo: CoachDocRepo,
  spaceId: string,
  proposalId: string,
): Promise<{
  doc: NonNullable<Awaited<ReturnType<CoachDocRepo['getByPath']>>>;
  dir: (typeof PROPOSAL_DIRS)[number];
} | null> {
  for (const dir of PROPOSAL_DIRS) {
    try {
      const doc = await docRepo.getByPath(`${dir}/${proposalId}.json`, spaceId);
      if (doc) return { doc, dir };
    } catch {
      /* try next dir */
    }
  }
  return null;
}

/**
 * Operator-authored StagedChanges — directive amendments, written with the
 * zero-sentinel coachSessionId — are operator intent. No agent retracts one
 * or writes a link onto one.
 */
function isOperatorAuthored(sc: StagedChange): boolean {
  return sc.kind === 'directive_amendment' || sc.coachSessionId === COACH_SESSION_SENTINEL;
}

/**
 * Record on the replacement that it supersedes `sc`. The replacement must be
 * still proposed and one the caller could withdraw, so no agent writes a link
 * onto a proposal it does not own. Emits the refusal and returns false when
 * the link cannot be written.
 */
async function linkReplacement(
  args: InlineHandlerArgs,
  spaceId: string,
  sc: StagedChange,
  replacementId: string,
  byCoach: boolean,
  startTime: number,
): Promise<boolean> {
  const refuse = async (message: string): Promise<false> => {
    await emitStepError(args, 'SUPERSEDING_PROPOSAL_INVALID', message, startTime, 'validation');
    return false;
  };
  if (replacementId === sc.id) {
    return refuse(
      `Staged change ${sc.id} cannot supersede itself. Name the proposal that replaces it.`,
    );
  }
  const { docRepo, dirRepo } = getCoachCrudRepos(args.context.tenantId);
  const found = await findProposalDoc(docRepo, spaceId, replacementId);
  const replacement = found ? parseStagedChange(found.doc.inlineContent) : null;
  if (!found || !replacement) {
    return refuse(
      `No readable staged change ${replacementId} exists in this space, so nothing was withdrawn. Name the id the replacing proposal returned.`,
    );
  }
  if (replacement.status !== 'proposed') {
    return refuse(
      `Staged change ${replacementId} has status '${replacement.status}', so it cannot supersede ${sc.id}. Nothing was withdrawn.`,
    );
  }
  if (isOperatorAuthored(replacement)) {
    return refuse(
      `Staged change ${replacementId} is operator-authored, so no agent links it. Nothing was withdrawn.`,
    );
  }
  if (!byCoach) {
    const ownership = await proposedInCallersConversation(args, spaceId, replacement);
    if (ownership === 'unknown') {
      await emitStepError(
        args,
        'PROPOSAL_OWNER_UNREADABLE',
        `The conversations behind staged change ${replacementId} could not be read, so whether this conversation proposed it is unknown. Nothing was withdrawn. Retry the call.`,
        startTime,
        'transient',
        true,
      );
      return false;
    }
    if (ownership === 'other') {
      return refuse(
        `Staged change ${replacementId} was proposed by another conversation, so it cannot be recorded as replacing ${sc.id}. Nothing was withdrawn.`,
      );
    }
  }
  if (replacement.supersedes === sc.id) return true;
  // `supersedes` holds one id, so a second link would erase the first back-link.
  if (replacement.supersedes !== undefined) {
    return refuse(
      `Staged change ${replacementId} already supersedes ${replacement.supersedes}, and a proposal records one earlier proposal only, so it cannot also supersede ${sc.id}. Nothing was withdrawn. Withdraw ${sc.id} without supersededBy, or name a proposal that supersedes nothing yet.`,
    );
  }
  await writeCoachJsonDoc(
    docRepo,
    dirRepo,
    `${found.dir}/${replacement.id}.json`,
    { ...replacement, supersedes: sc.id },
    'json',
    spaceId,
    'overwrite',
    'staged_change',
  );
  return true;
}
