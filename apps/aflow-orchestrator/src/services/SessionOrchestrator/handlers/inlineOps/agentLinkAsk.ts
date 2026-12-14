/**
 * `agent.link.ask` — one question to the agent of a linked space (Plan 351 P1).
 *
 * Beside `delegate.ts`, and built from the same machinery — a QUEUED hot state,
 * a `start_run`, `addWaitingChild`, the parent's resume when the child ends —
 * but it never calls `agent.control.delegate`: a delegated child inherits the
 * caller's space and authority, and a linked session runs as the target (D5).
 *
 * From P5 the first call over a half in a root run starts the linked session,
 * and each later call over it continues the session while it rests
 * (`linkedConversation.ts`).
 */
import type {
  IdempotencyKey,
  OperationId,
  SessionId,
  StepExecutionId,
  TraceId,
} from '@aflow/schemas';
import {
  AGENT_LINK_ASK_OPERATION_ID,
  AGENT_LINK_CALLS_PER_ROOT_RUN_DEFAULT,
  AGENT_LINK_CALLS_PER_ROOT_RUN_ENV,
  AGENT_LINK_QUESTION_DEADLINE_MS,
  AGENT_LINK_QUESTION_MAX_CHARS,
  AGENT_LINK_TURNS_PER_LINKED_SESSION,
  AgentLinkCallerSchema,
  agentLinkCallerHeader,
  agentLinkLiveness,
  renderUntrustedData,
  type AgentLinkCaller,
  type AgentLinkConversation,
  type AgentLinkQuestion,
  type PersistentAgentTarget,
  type RunAccessGrant,
} from '@aflow/schemas';
import {
  addControlMessage,
  addStepResult,
  addWaitingChild,
  appendSessionEvent,
  claimAgentLinkQuestion,
  countAgentLinkCall,
  getSessionState,
  markSessionDirty,
  openAgentLinkConversation,
  readAgentLinkConversation,
  readAgentLinkTurns,
  releaseAgentLinkQuestion,
  scheduleShardTimer,
  serializeRunAccessGrant,
  setSessionState,
  updateSessionState,
  type AgentLinkOpenQuestion,
  type SessionEvent,
  type SessionHotState,
} from '@aflow/redis';
import {
  getDatabase,
  listPlatformRoles,
  loadAgentTargetDefinition,
  readAgentLinkPair,
  recordDryRunSession,
  type AgentLinkPair,
  type AgentLinkSpace,
  type Database,
} from '@aflow/database';
import { resolveSessionDryRun } from '@aflow/cybernetic-runtime';
import type { Redis } from 'ioredis';
import { getOrchestratorLogger } from '../../../../lib/orchestratorLogger.js';
import { agentChatInputVarId } from '../../helpers/inputPause.js';
import { closeAgentLinkConversationOver, isRestingLinkedSession } from '../linkedConversation.js';
import type { InlineHandlerArgs } from './types.js';
import { requireSpaceId } from './spaceScope.js';
import { readInlineInput } from './readInlineInput.js';

const OPERATION_ID = AGENT_LINK_ASK_OPERATION_ID as OperationId;

/** How far up a chain of sessions the root run is looked for. */
const MAX_CHAIN_HOPS = 16;

/** A refusal the call answers with, named for the bound it met (CLAUDE.md). */
export class AgentLinkRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly classification: 'permission' | 'validation' | 'not_found' = 'permission',
  ) {
    super(message);
    this.name = 'AgentLinkRefusal';
  }
}

/** D9: the operator's budget of linked calls per root run. */
export function agentLinkCallsPerRootRun(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[AGENT_LINK_CALLS_PER_ROOT_RUN_ENV];
  if (raw === undefined || raw.trim() === '') return AGENT_LINK_CALLS_PER_ROOT_RUN_DEFAULT;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : AGENT_LINK_CALLS_PER_ROOT_RUN_DEFAULT;
}

/** The session at the top of `runId`'s chain: the root run every call counts against. */
export async function resolveRootRunId(
  redis: Redis,
  tenantId: string,
  runId: string,
  state: Pick<SessionHotState, 'parentSessionId'> | null,
): Promise<string> {
  let current = runId;
  let parent = state?.parentSessionId;
  for (let hop = 0; parent !== undefined && hop < MAX_CHAIN_HOPS; hop++) {
    current = parent;
    parent = (await getSessionState(redis, tenantId, parent))?.parentSessionId;
  }
  return current;
}

/**
 * The refusal for a call whose halves do not make it live, naming the half
 * that is missing or off (D1). Null when the call is live.
 */
export function agentLinkLivenessRefusal(pair: AgentLinkPair): AgentLinkRefusal | null {
  const liveness = agentLinkLiveness(pair.half, pair.peerHalf);
  if (liveness.live) return null;
  const peer = pair.peer.name;
  switch (liveness.reason) {
    case 'awaiting_peer':
      return new AgentLinkRefusal(
        'AGENT_LINK_AWAITING_PEER',
        `awaiting_peer: the space ${peer} has not bound its half of this link, so it takes no ` +
          `questions yet. An admin of ${peer} binds that half under Integrations.`,
      );
    case 'peer_answer_off':
      return new AgentLinkRefusal(
        'AGENT_LINK_PEER_ANSWER_OFF',
        `The space ${peer} has switched answer off on its half of this link, so it takes no ` +
          'questions from this space.',
      );
    case 'ask_off':
      return new AgentLinkRefusal(
        'AGENT_LINK_ASK_OFF',
        `This space has switched ask off on its half of the link to ${peer}.`,
      );
    case 'no_half':
      return new AgentLinkRefusal(
        'AGENT_LINK_NO_HALF',
        `This space holds no half of a link to ${peer}.`,
        'not_found',
      );
  }
}

/** The space's default agent answers: the Helmsman unless the space names another. */
function targetOf(peer: AgentLinkSpace): PersistentAgentTarget {
  if (peer.defaultTargetKind === 'custom-agent' && peer.defaultTargetAgentId) {
    return { kind: 'custom-agent', agentId: peer.defaultTargetAgentId } as PersistentAgentTarget;
  }
  return {
    kind: 'platform-role',
    systemRole: peer.defaultTargetSystemRole ?? 'helmsman',
  } as PersistentAgentTarget;
}

async function resolveTargetAgent(
  db: Database,
  tenantId: Parameters<typeof loadAgentTargetDefinition>[1],
  target: PersistentAgentTarget,
): Promise<{ agentVersion: string; agentName: string }> {
  if (target.kind === 'platform-role') {
    const entry = listPlatformRoles().find((r) => r.systemRole === target.systemRole);
    const meta = (entry?.definition['metadata'] ?? {}) as Record<string, unknown>;
    const name = typeof meta['name'] === 'string' && meta['name'].length > 0 ? meta['name'] : null;
    return { agentVersion: '1', agentName: name ?? target.systemRole };
  }
  const resolved = await loadAgentTargetDefinition(db, tenantId, target, 'latest');
  return { agentVersion: resolved.version, agentName: resolved.definition.metadata.name };
}

/**
 * The linked session's access grant, from the target space's own capability
 * profile for the user the session runs as, as that user's own runs there get
 * it (D5). Nothing of the caller's grant or actor reaches it.
 *
 * Fails closed. A user with no membership in the target space, or a grant that
 * cannot be compiled, refuses the call. A role is never assumed for it.
 */
export async function compileTargetGrant(
  db: Database,
  redis: Redis,
  tenantId: string,
  peer: AgentLinkSpace,
  runAsUserId: string,
): Promise<RunAccessGrant> {
  const { compileRunAccessGrant, resolveSpaceRole } = await import('@aflow/authz');
  const spaceRole = await resolveSpaceRole(db, redis, {
    userId: runAsUserId,
    tenantId,
    spaceId: peer.id,
  });
  if (spaceRole === null) {
    throw new AgentLinkRefusal(
      'AGENT_LINK_TARGET_NO_MEMBERSHIP',
      `The space ${peer.name} cannot answer: the user its agent runs as holds no membership ` +
        `there, so no access grant exists for it. An admin of ${peer.name} restores that membership.`,
    );
  }
  try {
    return await compileRunAccessGrant(
      {
        tenantId: tenantId as Parameters<typeof compileRunAccessGrant>[0]['tenantId'],
        spaceId: peer.id,
        spaceRole,
        userId: runAsUserId,
        tenantRole: 'member',
        grantReason: 'start',
      },
      db,
    );
  } catch (err) {
    throw new AgentLinkRefusal(
      'AGENT_LINK_TARGET_GRANT_FAILED',
      `The space ${peer.name} cannot answer: its agent's access grant could not be compiled ` +
        `(${err instanceof Error ? err.message : String(err)}).`,
    );
  }
}

/**
 * The failure of a question past its deadline. The timer cancels the linked
 * session before the call fails with it (D9).
 */
export function agentLinkDeadlineError(): {
  code: string;
  message: string;
  classification: 'timeout';
  retryable: false;
  timestamp: string;
} {
  const minutes = Math.round(AGENT_LINK_QUESTION_DEADLINE_MS / 60_000);
  return {
    code: 'AGENT_LINK_DEADLINE',
    message:
      `deadline: the linked space did not answer within ${String(minutes)} minutes of the ` +
      'call, so the question was cancelled. Ask a narrower question, or answer without it.',
    classification: 'timeout',
    retryable: false,
    timestamp: new Date().toISOString(),
  };
}

/** A question as the linked session reads it, first or follow-up: the engine's header, then the data. */
export function agentLinkQuestionInput(caller: AgentLinkCaller, question: string): string {
  return `${agentLinkCallerHeader(caller)}\n\n${renderUntrustedData('agent_link_question', question)}`;
}

/** The refusal for any call made from inside a linked session (D9, depth one). */
export function agentLinkDepthRefusal(
  linkCaller: AgentLinkCaller,
  peerSpaceId: string,
  peerName: string,
): AgentLinkRefusal {
  if (linkCaller.callingSpaceId === peerSpaceId) {
    return new AgentLinkRefusal(
      'AGENT_LINK_CYCLE',
      `cycle: this session answers a question the space ${peerName} asked over a link, and a ` +
        `call back to ${peerName} would close a cycle. Answer from this space instead.`,
    );
  }
  return new AgentLinkRefusal(
    'AGENT_LINK_DEPTH',
    'link_depth: this session answers a question asked over a link, and a linked session asks ' +
      'no link of its own. Answer from this space instead.',
  );
}

/** A conversation resting between questions, which this call continues (P5). */
export interface RestingConversation {
  linkedSessionId: string;
  state: SessionHotState;
}

function isTerminalStatus(status: string): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'CANCELLED';
}

/** The refusal of a call while its conversation still answers an earlier one (P5). */
export function agentLinkOpenQuestionRefusal(
  open: AgentLinkOpenQuestion,
  peerName: string,
): AgentLinkRefusal {
  const openCall =
    open.toolCallId !== undefined
      ? `the call ${open.toolCallId}`
      : open.stepExecutionId.length > 0
        ? `the call ${open.stepExecutionId}`
        : 'an earlier call';
  return new AgentLinkRefusal(
    'AGENT_LINK_QUESTION_OPEN',
    `question_open: the space ${peerName} still answers ${openCall}, asked earlier over this ` +
      'link in this run, and a conversation over a link takes one question at a time. The ' +
      'call just attempted was not asked, and every result above still stands. Ask it again ' +
      'once that answer returns.',
  );
}

/**
 * Claim the conversation over `halfId` in `rootRunId` for this call. Returns
 * the resting conversation the call continues, or null when the call opens a
 * new one. Throws the refusal naming the open call while the conversation
 * still answers an earlier question.
 */
export async function claimConversation(
  args: Pick<InlineHandlerArgs, 'redis' | 'context' | 'stepDef' | 'stepExecutionId'>,
  rootRunId: string,
  halfId: string,
  peerName: string,
): Promise<RestingConversation | null> {
  const { redis, context, stepDef, stepExecutionId } = args;
  const toolCallTag = stepDef.tags.find((tag) => tag.startsWith('_toolCallId:'));
  const claim: AgentLinkOpenQuestion = {
    stepExecutionId,
    ...(toolCallTag !== undefined ? { toolCallId: toolCallTag.slice('_toolCallId:'.length) } : {}),
  };
  // The claim outlives the deadline a little, so a question the deadline
  // closes never leaves its conversation held.
  const ttlMs = AGENT_LINK_QUESTION_DEADLINE_MS + 60_000;
  const holder = await claimAgentLinkQuestion(
    redis,
    context.tenantId,
    rootRunId,
    halfId,
    claim,
    ttlMs,
  );
  const linkedSessionId = await readAgentLinkConversation(
    redis,
    context.tenantId,
    rootRunId,
    halfId,
  );
  const state =
    linkedSessionId !== null
      ? await getSessionState(redis, context.tenantId, linkedSessionId)
      : null;
  const live = linkedSessionId !== null && state !== null && !isTerminalStatus(state.status);

  if (holder !== null) {
    if (live) throw agentLinkOpenQuestionRefusal(holder, peerName);
    // The holder's conversation has closed, so its claim holds nothing.
    await claimAgentLinkQuestion(redis, context.tenantId, rootRunId, halfId, claim, ttlMs, {
      takeOver: true,
    });
  }
  if (!live) return null;
  if (isRestingLinkedSession(state)) return { linkedSessionId, state };

  // Still answering, though no claim names its call: name the call it waits on.
  await releaseAgentLinkQuestion(redis, context.tenantId, rootRunId, halfId);
  throw agentLinkOpenQuestionRefusal(
    { stepExecutionId: state.parentStepExecutionId ?? '' },
    peerName,
  );
}

/**
 * Send a follow-up into a resting linked session as its next user-role
 * message, under the same engine header and as `agent_link_question` data
 * (D4, D8). The session answers with its earlier questions in its context.
 */
export async function continueLinkedSession(
  args: Pick<InlineHandlerArgs, 'redis' | 'context' | 'stepExecutionId'>,
  resting: RestingConversation,
  caller: AgentLinkCaller,
  question: string,
): Promise<void> {
  const { redis, context, stepExecutionId } = args;
  const { linkedSessionId, state } = resting;
  const turnStepId = state.currentStepId;
  const restStepExecutionId = state.currentStepExecutionId;
  if (turnStepId === undefined || restStepExecutionId === undefined) {
    throw new Error(
      `The linked session ${linkedSessionId} rests on no turn it could continue, so no question was asked.`,
    );
  }

  // The bases make the answer report this question's cost alone.
  const next: AgentLinkQuestion = {
    continued: true,
    turnsBase: await readAgentLinkTurns(
      redis,
      context.tenantId,
      state.linkTurnsOf ?? linkedSessionId,
    ),
    tokensBase: state.usageSummary?.totalTokens ?? 0,
    costUsdBase: state.usageSummary?.totalCostUsd ?? 0,
  };
  await updateSessionState(redis, context.tenantId, linkedSessionId, {
    parentSessionId: context.runId,
    parentStepExecutionId: stepExecutionId,
    linkQuestionJson: JSON.stringify(next),
  });

  const inputRef = `inline:${Buffer.from(
    JSON.stringify({ [agentChatInputVarId(turnStepId)]: agentLinkQuestionInput(caller, question) }),
  ).toString('base64')}`;
  await addControlMessage(redis, {
    messageVersion: 1,
    type: 'resume_run',
    tenantId: context.tenantId,
    runId: linkedSessionId as SessionId,
    stepExecutionId: restStepExecutionId as StepExecutionId,
    inputRef,
    traceId: (state.traceId ?? context.traceId) as TraceId,
    idempotencyKey: `agent-link-follow-up:${context.runId}:${stepExecutionId}` as IdempotencyKey,
    requestedAtMs: Date.now(),
    activatedByPerson: false,
  });
}

/** The name of the agent that answers in a conversation already open. */
async function answeringAgentName(
  db: Database,
  tenantId: Parameters<typeof loadAgentTargetDefinition>[1],
  state: SessionHotState,
  peer: AgentLinkSpace,
): Promise<string> {
  const target = state.target.kind === 'inline-agent' ? targetOf(peer) : state.target;
  return (await resolveTargetAgent(db, tenantId, target)).agentName;
}

export async function handleAgentLinkAskInline(args: InlineHandlerArgs): Promise<void> {
  const {
    redis,
    context,
    stepDef,
    stepExecutionId,
    idempotencyKey,
    resolvedInputRef,
    attempt,
    parentStepExecutionId,
  } = args;
  const startTime = Date.now();

  const emitFailure = async (err: unknown): Promise<void> => {
    const refusal = err instanceof AgentLinkRefusal ? err : null;
    const errorData = {
      code: refusal?.code ?? 'AGENT_LINK_FAILED',
      message: err instanceof Error ? err.message : String(err),
      classification: refusal?.classification ?? ('internal' as const),
      retryable: false,
      timestamp: new Date().toISOString(),
    };
    await addStepResult(redis, {
      messageVersion: 1,
      tenantId: context.tenantId,
      sessionId: context.runId,
      stepExecutionId,
      parentStepExecutionId: parentStepExecutionId ?? null,
      stepId: stepDef.stepId,
      stepType: 'agent',
      operationId: OPERATION_ID,
      attempt,
      idempotencyKey,
      status: 'FAILED',
      errorRef: `inline:${Buffer.from(JSON.stringify(errorData)).toString('base64')}`,
      error: errorData,
      resolvedInputRef,
      durationMs: Date.now() - startTime,
      traceId: context.traceId,
      finishedAtMs: Date.now(),
    });
  };

  // The conversation this call has claimed, until its question is sent.
  let heldClaim: { rootRunId: string; halfId: string } | null = null;

  // Wait on the linked session's answer: the child wait, the paused call and
  // the deadline, which bounds the question from its call (D9).
  const awaitAnswer = async (wait: {
    linkedSessionId: string;
    continued: boolean;
    answeredBy: { spaceId: string; spaceName: string; agentName: string };
    now: number;
  }): Promise<void> => {
    await addWaitingChild(
      redis,
      context.tenantId,
      context.runId,
      stepExecutionId,
      wait.linkedSessionId,
    );
    const { enterChildWait } = await import('../../helpers/delegationState.js');
    await enterChildWait(redis, context.tenantId, context.runId, { waitMode: 'true' });

    // `answeredBy` rides the paused output, where the resume reads it back.
    const outputData = {
      linkedSessionId: wait.linkedSessionId,
      continued: wait.continued,
      status: 'RUNNING' as const,
      waiting: true,
      answeredBy: wait.answeredBy,
    };
    await addStepResult(redis, {
      messageVersion: 1,
      tenantId: context.tenantId,
      sessionId: context.runId,
      stepExecutionId,
      parentStepExecutionId: parentStepExecutionId ?? null,
      stepId: stepDef.stepId,
      stepType: 'agent',
      operationId: OPERATION_ID,
      attempt,
      idempotencyKey,
      status: 'PAUSED',
      outputRef: `inline:${Buffer.from(JSON.stringify(outputData)).toString('base64')}`,
      resolvedInputRef,
      durationMs: Date.now() - startTime,
      traceId: context.traceId,
      finishedAtMs: Date.now(),
    });

    await scheduleShardTimer(redis, {
      tenantId: context.tenantId,
      sessionId: context.runId,
      stepExecutionId,
      stepId: stepDef.stepId,
      operationId: OPERATION_ID,
      stepType: 'agent',
      reason: 'timeout',
      attempt,
      inputRef: resolvedInputRef,
      traceId: context.traceId,
      dueAtMs: wait.now + AGENT_LINK_QUESTION_DEADLINE_MS,
    });
  };

  try {
    const input = await readInlineInput(args, startTime);
    if (!input) return;

    const question = input['question'];
    const halfId = input['halfId'];
    if (typeof question !== 'string' || question.trim().length === 0) {
      throw new AgentLinkRefusal(
        'AGENT_LINK_INVALID_INPUT',
        'The call carried no question. Send the question as the one argument, question.',
        'validation',
      );
    }
    if (question.length > AGENT_LINK_QUESTION_MAX_CHARS) {
      throw new AgentLinkRefusal(
        'AGENT_LINK_INVALID_INPUT',
        `The question is ${String(question.length)} characters, over the ceiling of ` +
          `${String(AGENT_LINK_QUESTION_MAX_CHARS)}. Send a shorter question.`,
        'validation',
      );
    }
    if (typeof halfId !== 'string' || halfId.length === 0) {
      throw new AgentLinkRefusal(
        'AGENT_LINK_INVALID_INPUT',
        "The call named no link half. Call the link's own tool, ask_<space>, after promoting it.",
        'validation',
      );
    }

    const callerSpaceId = requireSpaceId(context);
    const db = getDatabase();
    const callerState = await getSessionState(redis, context.tenantId, context.runId);

    if (callerState?.trigger === 'eval') {
      throw new AgentLinkRefusal(
        'AGENT_LINK_EVAL',
        "An eval batch replays a run frozen, and it never asks another space's live agent.",
      );
    }

    // Both halves are read on every call, so a half switched off a moment ago
    // refuses this one (D7).
    const pair = await readAgentLinkPair(db, context.tenantId, halfId);
    if (pair?.half.spaceId !== callerSpaceId) {
      throw new AgentLinkRefusal(
        'AGENT_LINK_NO_HALF',
        `This space holds no link half ${halfId}. An admin of this space binds a half under ` +
          'Integrations before its agents can ask the other space.',
        'not_found',
      );
    }

    if (callerState?.linkCallerJson !== undefined) {
      const linkCaller = AgentLinkCallerSchema.parse(JSON.parse(callerState.linkCallerJson));
      throw agentLinkDepthRefusal(linkCaller, pair.peer.id, pair.peer.name);
    }

    // The conversation is keyed by the root run and the half, both read from
    // state. Nothing the question says can reach another run's (P5).
    const rootRunId = await resolveRootRunId(redis, context.tenantId, context.runId, callerState);

    // A half switched off refuses the follow-up and closes the conversation.
    const liveness = agentLinkLivenessRefusal(pair);
    if (liveness) {
      await closeAgentLinkConversationOver(
        redis,
        context.tenantId,
        rootRunId,
        pair.half.id,
        context.traceId,
      );
      throw liveness;
    }

    const currentChildren = callerState?.waitingForChildSessionIds?.length ?? 0;
    const maxParallel = (stepDef.config['maxParallelDelegates'] as number | undefined) ?? 5;
    if (currentChildren >= maxParallel) {
      throw new AgentLinkRefusal(
        'AGENT_LINK_PARALLEL_LIMIT',
        `This session already waits on ${String(currentChildren)} sessions, the limit of ` +
          `${String(maxParallel)}. Ask again once one of them answers.`,
      );
    }

    // The budget counts every call that got this far, a follow-up included, so
    // the 9th of a budget of 8 is refused and its failure counts as any tool
    // failure does (D9, P5).
    const budget = agentLinkCallsPerRootRun();
    const callNumber = await countAgentLinkCall(redis, context.tenantId, rootRunId);
    if (callNumber > budget) {
      throw new AgentLinkRefusal(
        'AGENT_LINK_BUDGET',
        `budget: this root run has made the ${String(budget)} linked calls its budget allows ` +
          `(${AGENT_LINK_CALLS_PER_ROOT_RUN_ENV}), so this call was refused. Answer with what ` +
          'the earlier answers gave.',
      );
    }

    const peer = pair.peer;
    const caller: AgentLinkCaller = {
      callingSpaceId: pair.holder.id,
      callingSpaceName: pair.holder.name,
      callingAgentName: context.agentDefinition.metadata.name || 'agent',
      halfId: pair.half.id,
      callingSessionId: context.runId,
    };
    const now = Date.now();

    // One question at a time: this call claims the conversation, or is
    // refused naming the call that holds it (P5).
    const resting = await claimConversation(args, rootRunId, pair.half.id, peer.name);
    heldClaim = { rootRunId, halfId: pair.half.id };

    if (resting !== null) {
      const agentName = await answeringAgentName(db, context.tenantId, resting.state, peer);
      await continueLinkedSession(args, resting, caller, question);
      heldClaim = null;
      await awaitAnswer({
        linkedSessionId: resting.linkedSessionId,
        continued: true,
        answeredBy: { spaceId: peer.id, spaceName: peer.name, agentName },
        now,
      });
      getOrchestratorLogger().info('[agent.link.ask] continued a linked session', {
        tenantId: context.tenantId,
        runId: context.runId,
        linkedSessionId: resting.linkedSessionId,
        halfId: pair.half.id,
        peerSpaceId: peer.id,
        callNumber,
        budget,
      });
      return;
    }

    const ownerId = peer.ownerId ?? peer.createdBy;
    if (!ownerId) {
      throw new AgentLinkRefusal(
        'AGENT_LINK_NO_OWNER',
        `The space ${peer.name} has no owner to run its agent as, so it cannot answer.`,
      );
    }

    const target = targetOf(peer);
    const { agentVersion, agentName } = await resolveTargetAgent(db, context.tenantId, target);
    const grant = await compileTargetGrant(db, redis, context.tenantId, peer, ownerId);

    const childSessionId = crypto.randomUUID() as SessionId;
    const childTraceId = crypto.randomUUID() as TraceId;
    const childIdempotencyKey = `agent-link:${context.runId}:${stepExecutionId}` as IdempotencyKey;
    const inputRef = `inline:${Buffer.from(
      JSON.stringify({ input: agentLinkQuestionInput(caller, question) }),
    ).toString('base64')}`;

    // A call from a dry run's session links its linked session to the same dry
    // run, so the target's writes are held (D9).
    const dryRun = await resolveSessionDryRun(
      { db, redis },
      context.tenantId,
      context.runId,
      callerState,
    );
    if (dryRun.kind === 'unknown') {
      throw new Error(
        `Whether this session works for a dry run could not be read, so no question was asked: ${dryRun.reason}`,
      );
    }
    if (dryRun.kind === 'dry_run') {
      await recordDryRunSession(db, context.tenantId, {
        sessionId: childSessionId,
        runId: dryRun.runId,
        taskId: dryRun.taskId,
      });
    }

    // The target's identity, never the caller's: its space, its owner, its
    // own grant, and no actor context (D5). The grant rides the create literal
    // (Plan 28 §P3), and so do the turn budget (D9) and the conversation (P5).
    const firstQuestion: AgentLinkQuestion = {
      continued: false,
      turnsBase: 0,
      tokensBase: 0,
      costUsdBase: 0,
    };
    const conversation: AgentLinkConversation = { rootRunId, halfId: pair.half.id };
    const queuedState: SessionHotState = {
      sessionId: childSessionId,
      tenantId: context.tenantId,
      target,
      agentVersion,
      status: 'QUEUED',
      createdAt: now,
      startedAt: now,
      inputRef,
      traceId: childTraceId,
      idempotencyKey: childIdempotencyKey,
      lastUpdatedAt: now,
      spaceId: peer.id,
      createdBy: ownerId,
      activatedByPerson: false,
      grantJson: serializeRunAccessGrant(grant),
      linkCallerJson: JSON.stringify(caller),
      linkTurnBudget: AGENT_LINK_TURNS_PER_LINKED_SESSION,
      linkTurnsOf: childSessionId,
      linkConversationJson: JSON.stringify(conversation),
      linkQuestionJson: JSON.stringify(firstQuestion),
      parentSessionId: context.runId,
      parentStepExecutionId: stepExecutionId,
      agentRoleOverride: 'subagent',
      delegationDepth: (callerState?.delegationDepth ?? 0) + 1,
      delegationDisplayAgentName: `${agentName} · ${peer.name}`.slice(0, 128),
      ...(dryRun.kind === 'dry_run'
        ? {
            dryRunOf: dryRun.runId,
            ...(dryRun.taskId !== undefined ? { dryRunTaskId: dryRun.taskId } : {}),
          }
        : {}),
    };
    await setSessionState(redis, queuedState);
    await openAgentLinkConversation(
      redis,
      context.tenantId,
      rootRunId,
      pair.half.id,
      childSessionId,
    );

    const queuedEvent: SessionEvent = {
      eventId: crypto.randomUUID(),
      eventType: 'SessionQueued',
      timestamp: now,
      sessionId: childSessionId,
      metadata: {
        target,
        agentVersion,
        parentSessionId: context.runId,
        parentStepExecutionId: stepExecutionId,
      },
    };
    await appendSessionEvent(redis, context.tenantId, childSessionId, queuedEvent);
    await markSessionDirty(redis, context.tenantId, childSessionId);

    await addControlMessage(redis, {
      messageVersion: 1,
      type: 'start_run',
      tenantId: context.tenantId,
      runId: childSessionId,
      target,
      agentVersion,
      inputRef,
      traceId: childTraceId,
      idempotencyKey: childIdempotencyKey,
      requestedAtMs: now,
      spaceId: peer.id,
      createdBy: ownerId,
      activatedByPerson: false,
    });
    heldClaim = null;

    await awaitAnswer({
      linkedSessionId: childSessionId,
      continued: false,
      answeredBy: { spaceId: peer.id, spaceName: peer.name, agentName },
      now,
    });

    getOrchestratorLogger().info('[agent.link.ask] started a linked session', {
      tenantId: context.tenantId,
      runId: context.runId,
      linkedSessionId: childSessionId,
      halfId: pair.half.id,
      peerSpaceId: peer.id,
      callNumber,
      budget,
    });
  } catch (err) {
    // A claim taken for a question that was never asked is released, so it
    // holds the conversation for no one.
    if (heldClaim !== null) {
      await releaseAgentLinkQuestion(
        redis,
        context.tenantId,
        heldClaim.rootRunId,
        heldClaim.halfId,
      ).catch(() => undefined);
    }
    await emitFailure(err);
  }
}
