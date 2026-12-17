/**
 * Every client event is derived from one fold of `SessionEvent` values (Plan
 * 348 §2 Option B, §3.2). These fold real event shapes with `runViewReducer`
 * and read the events between each pair of states.
 */
import {
  initialRunViewState,
  runViewReducer,
  type RunViewState,
  type SessionEvent,
} from '@aflow/run-view';
import type { AgentClientEvent } from '@aflow/schemas';
import { describe, expect, it } from 'vitest';

import {
  clientStatus,
  deriveClientEvents,
  deriveDeltaEvent,
  openApprovals,
  waitingStepExecutionId,
} from './derive.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const TURN = '22222222-2222-4222-8222-222222222222';
const TOOL = '33333333-3333-4333-8333-333333333333';
const WAIT = '44444444-4444-4444-8444-444444444444';
const ASK = '55555555-5555-4555-8555-555555555555';

let sequence = 0;

function event(
  eventType: string,
  fields: {
    stepExecutionId?: string;
    data?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  } = {},
): SessionEvent {
  sequence += 1;
  return {
    eventId: `evt-${String(sequence)}`,
    eventType,
    sessionId: SESSION,
    ...(fields.stepExecutionId ? { stepExecutionId: fields.stepExecutionId } : {}),
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString(),
    sequenceNumber: sequence,
    eventVersion: 1,
    data: fields.data ?? {},
    metadata: fields.metadata ?? {},
  } as unknown as SessionEvent;
}

/** Fold `events` in order and return every client event derived along the way. */
function run(
  events: SessionEvent[],
  start: RunViewState = initialRunViewState,
): { state: RunViewState; derived: AgentClientEvent[] } {
  let state = start;
  const derived: AgentClientEvent[] = [];
  for (const e of events) {
    const next = runViewReducer(state, { type: 'SSE_EVENT', event: e });
    derived.push(
      ...deriveClientEvents(state, next, {
        sessionId: SESSION,
        cursor: `cursor-${e.eventId}`,
        at: e.timestamp,
        event: e,
      }),
    );
    state = next;
  }
  return { state, derived };
}

function types(derived: AgentClientEvent[]): string[] {
  return derived.map((e) => (e.type === 'status' ? `status:${e.status}` : e.type));
}

describe('a reply', () => {
  it('derives the user message, the deltas and one assistant message under the streaming id', () => {
    const { state: started, derived: opening } = run([
      event('SessionStarted', { metadata: { userMessage: 'Hello', clientMessageId: 'msg-1' } }),
      event('StepScheduled', {
        stepExecutionId: TURN,
        metadata: { operationId: 'ai.agent.turn', stepName: 'Agent' },
      }),
    ]);
    expect(types(opening)).toEqual(['message.user', 'status:running']);
    expect(opening[0]).toMatchObject({ messageId: 'msg-1', text: 'Hello', cursor: 'cursor-evt-1' });

    let state = started;
    const deltas: AgentClientEvent[] = [];
    for (const [offset, delta] of [
      [0, 'Hi '],
      [3, 'there'],
    ] as const) {
      const frame = { stepExecutionId: TURN, channel: 'text' as const, offset, delta };
      state = runViewReducer(state, {
        type: 'LIVE_DELTA',
        ...frame,
        timestamp: '2026-01-01T00:01:00.000Z',
      });
      const derived = deriveDeltaEvent(frame, state, { sessionId: SESSION, at: 'now' });
      if (derived) deltas.push(derived);
    }
    expect(deltas.map((d) => (d.type === 'message.delta' ? d.text : ''))).toEqual([
      'Hi ',
      'Hi there',
    ]);
    expect(deltas.every((d) => d.cursor === null)).toBe(true);

    const { derived: closing } = run(
      [
        event('StepSucceeded', {
          stepExecutionId: TURN,
          metadata: { operationId: 'ai.agent.turn', agentMessage: 'Hi there' },
        }),
        event('SessionPaused', {
          stepExecutionId: TURN,
          data: { stepExecutionId: WAIT },
          metadata: { pauseType: 'user_input', agentResponse: 'Hi there' },
        }),
      ],
      state,
    );
    expect(types(closing)).toEqual(['message.assistant', 'status:waiting_for_user']);
    expect(closing[0]).toMatchObject({ messageId: `streaming-${TURN}`, text: 'Hi there' });
  });

  it('derives nothing from a thinking frame', () => {
    const frame = { stepExecutionId: TURN, channel: 'thinking' as const, offset: 0, delta: 'Hmm' };
    const state = runViewReducer(initialRunViewState, {
      type: 'LIVE_DELTA',
      ...frame,
      timestamp: '2026-01-01T00:01:00.000Z',
    });
    expect(deriveDeltaEvent(frame, state, { sessionId: SESSION, at: 'now' })).toBeNull();
  });
});

describe('tool steps', () => {
  const scheduled = () =>
    event('StepScheduled', {
      stepExecutionId: TOOL,
      metadata: {
        operationId: 'search.web.search',
        stepName: 'Search the web',
        parentStepExecutionId: TURN,
      },
    });

  it('announce a tool once, and finish it with its output ref', () => {
    const { derived } = run([
      event('SessionStarted'),
      scheduled(),
      scheduled(),
      event('StepSucceeded', {
        stepExecutionId: TOOL,
        metadata: { operationId: 'search.web.search' },
        data: { payloadRef: 'inline:e30=' },
      }),
    ]);
    const tools = derived.filter((e) => e.type.startsWith('tool.'));
    expect(tools).toEqual([
      expect.objectContaining({
        type: 'tool.started',
        stepExecutionId: TOOL,
        operation: 'search.web.search',
        label: 'Search the web',
        parentStepExecutionId: TURN,
      }),
      expect.objectContaining({
        type: 'tool.finished',
        stepExecutionId: TOOL,
        operation: 'search.web.search',
        outcome: 'succeeded',
        outputRef: 'inline:e30=',
        error: null,
      }),
    ]);
  });

  it('finish a tool whose output could not be read back as failed, with the reason', () => {
    const reason = 'search.web.search ran, but its result could not be read back.';
    const { derived } = run([
      event('SessionStarted'),
      scheduled(),
      event('StepSucceeded', {
        stepExecutionId: TOOL,
        metadata: { operationId: 'search.web.search', outputUnread: true, errorMessage: reason },
        data: { payloadRef: 'inline:e30=' },
      }),
    ]);
    const finished = derived.filter((e) => e.type === 'tool.finished');
    expect(finished).toEqual([
      expect.objectContaining({
        stepExecutionId: TOOL,
        outcome: 'failed',
        outputRef: 'inline:e30=',
        error: { code: null, message: reason },
      }),
    ]);
  });

  it('finish a failed tool only when no retry follows', () => {
    const failed = (willRetry: boolean) =>
      event('StepFailed', {
        stepExecutionId: TOOL,
        metadata: {
          operationId: 'search.web.search',
          errorCode: 'RATE_LIMITED',
          errorMessage: 'Too many requests',
          ...(willRetry ? { willRetry: true } : {}),
        },
      });
    const { derived } = run([event('SessionStarted'), scheduled(), failed(true), failed(false)]);
    const finished = derived.filter((e) => e.type === 'tool.finished');
    expect(finished).toEqual([
      expect.objectContaining({
        outcome: 'failed',
        error: { code: 'RATE_LIMITED', message: 'Too many requests' },
      }),
    ]);
  });

  it('leave the agent turn, its wrappers and a person’s input out', () => {
    const { derived } = run([
      event('SessionStarted'),
      event('StepScheduled', { stepExecutionId: TURN, metadata: { operationId: 'ai.agent.turn' } }),
      event('StepScheduled', {
        stepExecutionId: TOOL,
        metadata: { operationId: 'agent.control.run_step' },
      }),
      event('StepScheduled', {
        stepExecutionId: ASK,
        metadata: { operationId: 'user.interaction.approval' },
      }),
    ]);
    expect(derived.filter((e) => e.type.startsWith('tool.'))).toEqual([]);
  });
});

describe('approvals', () => {
  const askedInline = () =>
    event('SessionPaused', {
      data: { stepExecutionId: ASK },
      metadata: {
        pauseType: 'approval',
        placement: 'chat_inline',
        kind: 'approval',
        title: 'Delete the draft',
        description: 'The agent asks to delete the draft.',
        reviewData: { draft: 'notes.md' },
      },
    });

  it('request an inline approval and settle it with the decision the step recorded', () => {
    const { derived, state } = run([event('SessionStarted'), askedInline()]);
    expect(types(derived)).toEqual([
      'status:running',
      'approval.requested',
      'status:waiting_for_approval',
    ]);
    expect(derived[1]).toMatchObject({
      approvalId: ASK,
      kind: 'human_approval',
      title: 'Delete the draft',
      body: 'The agent asks to delete the draft.',
      reviewData: { draft: 'notes.md' },
    });
    expect(clientStatus(state)).toBe('waiting_for_approval');

    const decision = `inline:${btoa(JSON.stringify({ decision: 'rejected', comment: 'Keep it' }))}`;
    const { derived: settled } = run(
      [
        event('SessionResumed'),
        event('StepSucceeded', {
          stepExecutionId: ASK,
          metadata: { operationId: 'user.interaction.approval' },
          data: { payloadRef: decision },
        }),
      ],
      state,
    );
    expect(settled.find((e) => e.type === 'approval.settled')).toMatchObject({
      approvalId: ASK,
      kind: 'human_approval',
      outcome: 'rejected',
    });
  });

  it('request a write approval the session is blocked on', () => {
    const { derived, state } = run([
      event('SessionStarted'),
      event('SessionPaused', {
        data: { stepExecutionId: TOOL },
        metadata: {
          blockedOn: {
            kind: 'needs_write_approval',
            target: 'api',
            stepExecutionId: TOOL,
            apiId: 'github',
            endpointId: 'create_issue',
            method: 'POST',
            urlHost: 'api.github.com',
            writeRiskTier: 'medium',
            requestHash: 'hash',
          },
        },
      }),
    ]);
    expect(openApprovals(state)).toHaveLength(1);
    expect(derived.find((e) => e.type === 'approval.requested')).toMatchObject({
      approvalId: TOOL,
      kind: 'write_approval',
      title: 'POST api.github.com',
    });
  });

  it('request an MCP elicitation and settle it when it resolves', () => {
    const { derived, state } = run([
      event('SessionStarted'),
      event('McpElicitationRequested', {
        stepExecutionId: TOOL,
        metadata: {
          elicitationId: 'elicit-1',
          bindingId: 'binding',
          serverId: 'planner',
          leaseExpiresAt: '2026-01-01T01:00:00.000Z',
          request: {
            mode: 'form',
            message: 'Which level?',
            requestedSchema: { type: 'object' },
          },
        },
      }),
    ]);
    expect(derived.find((e) => e.type === 'approval.requested')).toMatchObject({
      approvalId: 'elicit-1',
      kind: 'mcp_elicitation',
      body: 'Which level?',
      responseSchema: { type: 'object' },
    });
    const { derived: settled } = run(
      [event('McpElicitationResolved', { metadata: { elicitationId: 'elicit-1' } })],
      state,
    );
    expect(types(settled)).toEqual(['approval.settled', 'status:running']);
  });

  it('read an ordinary pause as the agent waiting for the next message', () => {
    const { state } = run([
      event('SessionStarted'),
      event('SessionPaused', {
        data: { stepExecutionId: WAIT },
        metadata: { pauseType: 'user_input', agentResponse: 'Done.' },
      }),
    ]);
    expect(openApprovals(state)).toEqual([]);
    expect(clientStatus(state)).toBe('waiting_for_user');
  });
});

describe('lifecycle', () => {
  it('says an interrupted session waits for the user and notes the interrupt', () => {
    const { derived } = run([
      event('SessionStarted'),
      event('SessionPaused', {
        data: { stepExecutionId: WAIT },
        metadata: { pauseType: 'interrupted' },
      }),
    ]);
    expect(types(derived)).toEqual(['status:running', 'notice', 'status:waiting_for_user']);
    expect(derived[1]).toMatchObject({ code: 'interrupted' });
  });

  it('carries the failure the session recorded', () => {
    const { derived } = run([
      event('SessionStarted'),
      event('SessionFailed', {
        metadata: { errorCode: 'BUDGET_EXCEEDED', errorMessage: 'Out of budget', retryable: false },
      }),
    ]);
    expect(derived.at(-1)).toMatchObject({
      type: 'status',
      status: 'failed',
      error: { code: 'BUDGET_EXCEEDED', message: 'Out of budget', retryable: false },
    });
  });

  it('closes every open approval when the session is cancelled', () => {
    const { derived } = run([
      event('SessionStarted'),
      event('SessionPaused', {
        data: { stepExecutionId: ASK },
        metadata: {
          pauseType: 'approval',
          placement: 'chat_inline',
          kind: 'approval',
          title: 'Go?',
        },
      }),
      event('SessionCancelled'),
    ]);
    expect(types(derived).slice(-2)).toEqual(['approval.settled', 'status:cancelled']);
    expect(derived.at(-2)).toMatchObject({ outcome: 'closed' });
  });

  it('announces a snapshot from the empty fold, under the snapshot’s cursor', () => {
    const { state } = run([
      event('SessionStarted', { metadata: { userMessage: 'Hello' } }),
      event('StepSucceeded', {
        stepExecutionId: TURN,
        metadata: { operationId: 'ai.agent.turn', agentMessage: 'Hi' },
      }),
      event('SessionPaused', {
        stepExecutionId: TURN,
        data: { stepExecutionId: WAIT },
        metadata: { agentResponse: 'Hi' },
      }),
    ]);
    const announced = deriveClientEvents(initialRunViewState, state, {
      sessionId: SESSION,
      cursor: 'tail',
      at: '2026-01-01T00:00:00.000Z',
    });
    expect(types(announced)).toEqual([
      'message.user',
      'message.assistant',
      'status:waiting_for_user',
    ]);
    expect(announced.every((e) => e.cursor === 'tail')).toBe(true);
  });
});

describe('a stalled session', () => {
  it('waits for the user while it still holds the step a message answers', () => {
    const { state, derived } = run([
      event('SessionStarted'),
      event('SessionPaused', {
        data: { stepExecutionId: WAIT },
        metadata: { pauseType: 'user_input', agentResponse: 'Done.' },
      }),
      event('SessionStalled', { data: { pauseReason: 'The delegated session went quiet.' } }),
    ]);
    expect(waitingStepExecutionId(state)).toBe(WAIT);
    expect(clientStatus(state)).toBe('waiting_for_user');
    expect(types(derived).at(-1)).toBe('notice');
  });

  it('has failed when it never started, and says why', () => {
    const { state, derived } = run([
      event('SessionQueued'),
      event('SessionStalled', { data: { pauseReason: 'The orchestrator is not running.' } }),
    ]);
    expect(waitingStepExecutionId(state)).toBeNull();
    expect(derived.at(-1)).toMatchObject({
      type: 'status',
      status: 'failed',
      error: {
        code: 'session_stalled',
        message: 'The orchestrator is not running.',
        retryable: null,
      },
    });
  });
});
