import {
  THINKING_CLASS_OPS,
  type InlineHitlPayload,
  type Message,
  type RunViewState,
  type SessionEvent,
} from '@aflow/run-view';
import type {
  AgentClientApprovalKind,
  AgentClientApprovalOutcome,
  AgentClientEvent,
  AgentClientRunError,
  AgentClientStatus,
  LiveDeltaFrame,
} from '@aflow/schemas';

/**
 * The two pure functions every client event is made in (Plan 348 §3.2). The
 * client folds each session event with `runViewReducer` and compares the
 * state before and after. A live frame folds as the web product folds it, and
 * `deriveDeltaEvent` names the reply it grew.
 */

export interface DeriveContext {
  sessionId: string;
  /** The stream position after the event, or null for a fold with no position. */
  cursor: string | null;
  /** ISO time stamped on the derived events. */
  at: string;
  /**
   * The event folded between `previous` and `next`, where there was one. The
   * fold keeps no step's operation, parent or outcome, so tool events read
   * them from the event that carries them.
   */
  event?: SessionEvent;
}

/** An approval the fold holds open. */
export interface OpenApproval {
  approvalId: string;
  kind: AgentClientApprovalKind;
  stepExecutionId: string;
  title: string | null;
  body: string;
  reviewData: unknown;
  responseSchema: Record<string, unknown> | null;
}

const TERMINAL_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED']);

/** Messages that are the run's machinery, not a line of the conversation. */
const NON_REPLY_SEMANTIC_TYPES = new Set([
  'streaming_text',
  'streaming_thinking',
  'inline_hitl',
  'inline_proposal_focus',
]);

export function isTerminalRunStatus(status: string | null): boolean {
  return status !== null && TERMINAL_STATUSES.has(status);
}

function inlineHitlPayload(message: Message): InlineHitlPayload | null {
  if (message.semanticType !== 'inline_hitl') return null;
  const payload = message.richContent as InlineHitlPayload | undefined;
  return payload && typeof payload.stepExecutionId === 'string' ? payload : null;
}

function writeApprovalTitle(blockedOn: RunViewState['blockedOn']): string | null {
  if (blockedOn?.kind !== 'needs_write_approval') return null;
  switch (blockedOn.target) {
    case 'api':
      return `${blockedOn.method} ${blockedOn.urlHost}`;
    case 'browser':
      return `${blockedOn.action} on ${blockedOn.pageOrigin}`;
    case 'local_model':
      return blockedOn.modelName ? `${blockedOn.action} ${blockedOn.modelName}` : blockedOn.action;
  }
}

/** Every approval the state holds open, in the order the session raised them. */
export function openApprovals(state: RunViewState): OpenApproval[] {
  if (isTerminalRunStatus(state.status)) return [];
  const approvals: OpenApproval[] = [];
  const claimedSteps = new Set<string>();

  for (const message of state.messages) {
    const payload = inlineHitlPayload(message);
    if (payload?.status !== 'open') continue;
    claimedSteps.add(payload.stepExecutionId);
    approvals.push({
      approvalId: payload.stepExecutionId,
      kind: payload.hitlKind,
      stepExecutionId: payload.stepExecutionId,
      title: payload.title ?? null,
      body: payload.body,
      reviewData: payload.reviewData ?? null,
      responseSchema: payload.inputSchema ?? null,
    });
  }

  const blockedOn = state.blockedOn;
  if (state.status === 'PAUSED' && blockedOn?.kind === 'needs_write_approval') {
    claimedSteps.add(blockedOn.stepExecutionId);
    approvals.push({
      approvalId: blockedOn.stepExecutionId,
      kind: 'write_approval',
      stepExecutionId: blockedOn.stepExecutionId,
      title: writeApprovalTitle(blockedOn),
      body: 'The agent asks to make a write call that this space holds for approval.',
      reviewData: blockedOn,
      responseSchema: null,
    });
  }

  // A pause that is not an inline card asks for an approval only when it says
  // so. Any other pause is the agent waiting for the next message.
  const required = state.requiredInput;
  if (
    state.status === 'PAUSED' &&
    required !== null &&
    required.stepExecutionId.length > 0 &&
    !claimedSteps.has(required.stepExecutionId) &&
    required.subflowPause !== true &&
    (required.pauseType === 'approval' || (required.missingVariables?.length ?? 0) > 0)
  ) {
    approvals.push({
      approvalId: required.stepExecutionId,
      kind: required.pauseType === 'approval' ? 'human_approval' : 'human_input',
      stepExecutionId: required.stepExecutionId,
      title: null,
      body: required.prompt ?? '',
      reviewData: required.missingVariables ?? null,
      responseSchema: null,
    });
  }

  for (const entry of Object.values(state.mcpElicitations)) {
    approvals.push({
      approvalId: entry.elicitationId,
      kind: 'mcp_elicitation',
      stepExecutionId: entry.stepExecutionId,
      title: null,
      body: entry.message,
      reviewData: entry.url === undefined ? null : { url: entry.url },
      responseSchema: entry.requestedSchema ?? null,
    });
  }

  return approvals;
}

/**
 * The paused step the user's next message answers, or null when the session
 * is not waiting for one. `Session.send` and `clientStatus` both read this, so
 * the status says `waiting_for_user` exactly when a send can be made.
 *
 * A stall the delegation drain reports leaves the session where it was, so a
 * stalled fold that still holds a paused step takes a message. A stall the
 * watchdog writes ends a run that never started, and it holds no step.
 */
export function waitingStepExecutionId(state: RunViewState): string | null {
  if (state.status !== 'PAUSED' && state.status !== 'STALLED') return null;
  const step = state.requiredInput?.stepExecutionId ?? '';
  if (step === '' || openApprovals(state).length > 0) return null;
  return step;
}

/** The status a host sees, or null before the session has folded any lifecycle event. */
export function clientStatus(state: RunViewState): AgentClientStatus | null {
  switch (state.status) {
    case null:
      return null;
    case 'SUCCEEDED':
      return 'completed';
    case 'FAILED':
      return 'failed';
    case 'CANCELLED':
      return 'cancelled';
    default:
      break;
  }
  if (openApprovals(state).length > 0) return 'waiting_for_approval';
  if (waitingStepExecutionId(state) !== null) return 'waiting_for_user';
  // A stall with no step to answer is a run that never started, and no message can move it.
  return state.status === 'STALLED' ? 'failed' : 'running';
}

function stallReason(state: RunViewState): string {
  const lines = state.messages.filter((m) => m.role === 'system' && m.id.startsWith('stalled-'));
  return lines.at(-1)?.content ?? 'The session stalled before it started.';
}

function runError(state: RunViewState): AgentClientRunError | null {
  if (state.status === 'STALLED' && clientStatus(state) === 'failed') {
    return { code: 'session_stalled', message: stallReason(state), retryable: null };
  }
  if (state.status !== 'FAILED') return null;
  const message = state.userError?.message ?? state.errorMessage ?? 'The session failed.';
  return {
    code: state.errorDetail?.errorCode ?? null,
    message,
    retryable: state.errorDetail?.retryable ?? null,
  };
}

function isReply(message: Message): boolean {
  return (
    message.role === 'assistant' &&
    message.isInterim !== true &&
    (message.semanticType === undefined || !NON_REPLY_SEMANTIC_TYPES.has(message.semanticType))
  );
}

function isSettledUserMessage(message: Message): boolean {
  return message.role === 'user' && message.deliveryState === undefined;
}

function noticeCode(message: Message): string {
  if (message.id.startsWith('interrupt-')) return 'interrupted';
  if (message.id.startsWith('stalled-')) return 'stalled';
  return 'system';
}

function readString(record: Record<string, unknown> | undefined, key: string): string | null {
  const value = record?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** A step the agent called as a tool, as distinct from its own turns, the wrappers around them and a person's input. */
function toolOperation(event: SessionEvent): string | null {
  const operation =
    readString(event.metadata, 'operationId') ?? readString(event.data, 'operationId');
  if (operation === null) return null;
  if (THINKING_CLASS_OPS.has(operation)) return null;
  if (operation.startsWith('user.interaction.')) return null;
  if (event.metadata?.['dispatchWrapper'] === true) return null;
  return operation;
}

function toolEvents(
  previous: RunViewState,
  event: SessionEvent,
  base: Pick<AgentClientEvent, 'sessionId' | 'at' | 'cursor'>,
): AgentClientEvent[] {
  const stepExecutionId = event.stepExecutionId;
  if (stepExecutionId === undefined) return [];
  const operation = toolOperation(event);
  if (operation === null) return [];

  if (event.eventType === 'StepScheduled' || event.eventType === 'StepStarted') {
    // A step event already folded for this step means it was already announced.
    if (previous.sessionSteps[stepExecutionId] === true) return [];
    return [
      {
        ...base,
        type: 'tool.started',
        stepExecutionId,
        operation,
        label: readString(event.metadata, 'stepName'),
        parentStepExecutionId: readString(event.metadata, 'parentStepExecutionId'),
      },
    ];
  }

  if (event.eventType === 'StepSucceeded' || event.eventType === 'StepCompleted') {
    // The step ran, but its output could not be read back, so the agent's call failed on it.
    const outputUnread = event.metadata?.['outputUnread'] === true;
    return [
      {
        ...base,
        type: 'tool.finished',
        stepExecutionId,
        operation,
        outcome: outputUnread ? 'failed' : 'succeeded',
        outputRef: event.data.payloadRef ?? null,
        error: outputUnread
          ? {
              code: readString(event.metadata, 'errorCode'),
              message:
                readString(event.metadata, 'errorMessage') ??
                'The tool ran, but its result could not be read back.',
            }
          : null,
      },
    ];
  }

  // A failure the orchestrator retries is not the step's outcome.
  if (event.eventType === 'StepFailed' && event.metadata?.['willRetry'] !== true) {
    return [
      {
        ...base,
        type: 'tool.finished',
        stepExecutionId,
        operation,
        outcome: 'failed',
        outputRef: null,
        error: {
          code: readString(event.metadata, 'errorCode'),
          message: readString(event.metadata, 'errorMessage') ?? 'The tool call failed.',
        },
      },
    ];
  }

  return [];
}

function settledOutcome(approval: OpenApproval, next: RunViewState): AgentClientApprovalOutcome {
  const message = next.messages.find(
    (m) => inlineHitlPayload(m)?.stepExecutionId === approval.stepExecutionId,
  );
  const resolution = message ? inlineHitlPayload(message)?.resolution : undefined;
  if (resolution?.kind === 'approval') return resolution.decision;
  if (resolution?.kind === 'input') return 'answered';
  return isTerminalRunStatus(next.status) ? 'closed' : 'answered';
}

/** The client events between two states of one session's fold. */
export function deriveClientEvents(
  previous: RunViewState,
  next: RunViewState,
  context: DeriveContext,
): AgentClientEvent[] {
  if (previous === next && context.event === undefined) return [];
  const base = { sessionId: context.sessionId, at: context.at, cursor: context.cursor };
  const events: AgentClientEvent[] = [];

  const before = new Map(previous.messages.map((m) => [m.id, m]));
  for (const message of next.messages) {
    if (!isSettledUserMessage(message)) continue;
    const prior = before.get(message.id);
    if (prior && isSettledUserMessage(prior)) continue;
    events.push({ ...base, type: 'message.user', messageId: message.id, text: message.content });
  }

  const tools = context.event ? toolEvents(previous, context.event, base) : [];
  events.push(...tools.filter((e) => e.type === 'tool.started'));

  for (const message of next.messages) {
    if (!isReply(message)) continue;
    const prior = before.get(message.id);
    if (prior && isReply(prior) && prior.content === message.content) continue;
    events.push({
      ...base,
      type: 'message.assistant',
      messageId: message.id,
      text: message.content,
      stepExecutionId: message.stepExecutionId ?? null,
    });
  }

  events.push(...tools.filter((e) => e.type === 'tool.finished'));

  for (const message of next.messages) {
    if (message.role !== 'system' || before.has(message.id)) continue;
    events.push({ ...base, type: 'notice', code: noticeCode(message), text: message.content });
  }

  const wasOpen = openApprovals(previous);
  const nowOpen = openApprovals(next);
  const nowOpenIds = new Set(nowOpen.map((a) => a.approvalId));
  const wasOpenIds = new Set(wasOpen.map((a) => a.approvalId));
  for (const approval of wasOpen) {
    if (nowOpenIds.has(approval.approvalId)) continue;
    events.push({
      ...base,
      type: 'approval.settled',
      approvalId: approval.approvalId,
      kind: approval.kind,
      outcome: settledOutcome(approval, next),
    });
  }
  for (const approval of nowOpen) {
    if (wasOpenIds.has(approval.approvalId)) continue;
    events.push({ ...base, type: 'approval.requested', ...approval });
  }

  const status = clientStatus(next);
  const error = runError(next);
  if (
    status !== null &&
    (status !== clientStatus(previous) || error?.message !== runError(previous)?.message)
  ) {
    events.push({ ...base, type: 'status', status, error });
  }

  return events;
}

/**
 * The `message.delta` a live frame grew, read from the state the frame was
 * folded into. Frames of the thinking, activity and status channels grow no
 * reply, so they derive nothing.
 */
export function deriveDeltaEvent(
  frame: LiveDeltaFrame,
  state: RunViewState,
  context: { sessionId: string; at: string },
): AgentClientEvent | null {
  if (frame.channel !== 'text') return null;
  const messageId = `streaming-${frame.stepExecutionId}`;
  const message = state.messages.find((m) => m.id === messageId);
  if (message?.semanticType !== 'streaming_text') return null;
  return {
    sessionId: context.sessionId,
    at: context.at,
    cursor: null,
    type: 'message.delta',
    messageId,
    stepExecutionId: frame.stepExecutionId,
    text: message.content,
  };
}
