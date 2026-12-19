import { describe, expect, it } from 'vitest';

import type { SessionEvent } from '@aflow/web-product/ui';

import {
  buildTimelineEntries,
  computeRunSummary,
  stepGroupKey,
  turnToolGroups,
  turnToolsFlagged,
  turnToolsSummary,
} from './buildTimelineEntries';
import { stepGroupTitle, stepStatusLabel, turnToolsLabel } from './displayHelpers';
import type { StepGroup, TimelineEntry } from './types';

let seq = 0;

function event(
  eventType: string,
  stepId: string,
  operationId: string,
  extraMetadata: Record<string, unknown> = {},
  execSuffix = '1',
): SessionEvent {
  seq += 1;
  return {
    eventId: `evt-${String(seq)}`,
    eventType,
    sessionId: 'session-1',
    stepExecutionId: `exec-${stepId}-${execSuffix}`,
    timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    sequenceNumber: seq,
    eventVersion: 1,
    data: { stepId, stepType: 'ai' },
    metadata: { stepName: stepId, operationId, ...extraMetadata },
  } as unknown as SessionEvent;
}

function stepGroups(events: SessionEvent[]): StepGroup[] {
  return buildTimelineEntries(events).flatMap((entry) =>
    entry.kind === 'step' ? [entry.group] : [],
  );
}

describe('tool-call attribution to the dispatching agent turn', () => {
  it('nests the tool steps a turn dispatched, and resets on the next turn', () => {
    const groups = stepGroups([
      event('StepScheduled', 'agent-1', 'ai.agent.turn'),
      event('StepSucceeded', 'agent-1', 'ai.agent.turn', {
        agentAction: 'invoke_steps',
        invokedTools: [
          { toolId: 'catalog.tool.search', name: 'catalog.tool.search' },
          { toolId: 'memory.read', name: 'memory.read' },
        ],
      }),
      event('StepScheduled', 'dynamic_catalog_tool_search_ab12', 'catalog.tool.search'),
      event('StepSucceeded', 'dynamic_catalog_tool_search_ab12', 'catalog.tool.search'),
      event('StepScheduled', 'dynamic_memory_read_cd34', 'memory.read'),
      event('StepSucceeded', 'dynamic_memory_read_cd34', 'memory.read'),
      event('StepScheduled', 'agent-1', 'ai.agent.turn', {}, '2'),
      event('StepSucceeded', 'agent-1', 'ai.agent.turn', { agentAction: 'complete' }, '2'),
    ]);

    const [turn1, search, memoryRead, turn2] = groups;
    expect(groups).toHaveLength(4);
    expect(turn1?.parentTurnKey).toBeUndefined();
    expect(search?.parentTurnKey).toBe(stepGroupKey(turn1!));
    expect(memoryRead?.parentTurnKey).toBe(stepGroupKey(turn1!));
    expect(turn2?.parentTurnKey).toBeUndefined();
  });

  it('leaves steps flat when the preceding turn dispatched no tools', () => {
    const groups = stepGroups([
      event('StepScheduled', 'agent-1', 'ai.agent.turn'),
      event('StepSucceeded', 'agent-1', 'ai.agent.turn', { agentAction: 'complete' }),
      event('StepScheduled', 'notify', 'api.http.call'),
      event('StepSucceeded', 'notify', 'api.http.call'),
    ]);

    expect(groups.map((g) => g.parentTurnKey)).toEqual([undefined, undefined]);
  });

  it('leaves an authored workflow run flat — no agent turn, no nesting', () => {
    const groups = stepGroups([
      event('StepScheduled', 'fetch', 'api.http.call'),
      event('StepSucceeded', 'fetch', 'api.http.call'),
      event('StepScheduled', 'summarize', 'ai.text.generate'),
      event('StepSucceeded', 'summarize', 'ai.text.generate'),
    ]);

    expect(groups.map((g) => g.parentTurnKey)).toEqual([undefined, undefined]);
  });
});

describe('a step waiting for its executor', () => {
  function hostEvent(eventType: string): SessionEvent {
    const base = event(eventType, 'commission', 'host.harness.run');
    return { ...base, data: { ...base.data, stepType: 'host' } } as SessionEvent;
  }

  it('reads as waiting for the host executor from the moment it parks, and as running once it starts', () => {
    const [parked] = stepGroups([hostEvent('StepScheduled'), hostEvent('StepWaitingOnExecutor')]);

    expect(parked?.status).toBe('waiting_on_executor');
    expect(stepStatusLabel(parked!.status, parked!.pauseKind, parked!.stepType)).toBe(
      'Waiting for the host executor',
    );

    const [started] = stepGroups([
      hostEvent('StepScheduled'),
      hostEvent('StepWaitingOnExecutor'),
      hostEvent('StepStarted'),
    ]);
    expect(started?.status).toBe('running');
  });

  it("reads a delegate's parked step the same way, through the event its session forwarded", () => {
    function forwarded(sourceEventType: string): SessionEvent {
      seq += 1;
      return {
        eventId: `evt-${String(seq)}`,
        eventType: 'SubflowEventForwarded',
        sessionId: 'session-1',
        timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
        sequenceNumber: seq,
        eventVersion: 1,
        data: {},
        metadata: {
          sourceEventType,
          sourceRunId: 'child-1',
          sourceStepId: 'commission',
          sourceStepExecutionId: 'exec-child-commission',
          stepType: 'host',
          operationId: 'host.harness.run',
        },
      } as unknown as SessionEvent;
    }

    const [parked] = stepGroups([forwarded('StepScheduled'), forwarded('StepWaitingOnExecutor')]);

    expect(parked?.status).toBe('waiting_on_executor');
    expect(parked?.stepType).toBe('host');
  });
});

describe('a step whose output could not be read back', () => {
  const unread = {
    outputUnread: true,
    errorMessage: 'memory.store.query ran, but its result could not be read back.',
  };

  it('shows as failed with the reason, not as a clean success', () => {
    const [step] = stepGroups([
      event('StepScheduled', 'query', 'memory.store.query'),
      event('StepSucceeded', 'query', 'memory.store.query', unread),
    ]);

    expect(step?.status).toBe('failed');
    expect(step?.errorMessage).toBe(unread.errorMessage);
  });

  const retriedError = {
    willRetry: true,
    errorMessage: 'The store timed out.',
    userError: { title: 'Store timed out', message: 'The store did not answer.' },
  };

  function forwarded(sourceEventType: string, extra: Record<string, unknown>): SessionEvent {
    seq += 1;
    return {
      eventId: `evt-${String(seq)}`,
      eventType: 'SubflowEventForwarded',
      sessionId: 'session-1',
      timestamp: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
      sequenceNumber: seq,
      eventVersion: 1,
      data: {},
      metadata: {
        sourceEventType,
        sourceRunId: 'child-1',
        sourceStepId: 'query',
        sourceStepExecutionId: 'exec-child-query',
        operationId: 'memory.store.query',
        ...extra,
      },
    } as unknown as SessionEvent;
  }

  it('replaces the error an earlier retried attempt left with the unread-output reason', () => {
    const [step] = stepGroups([
      event('StepScheduled', 'query', 'memory.store.query'),
      event('StepFailed', 'query', 'memory.store.query', retriedError),
      event('StepSucceeded', 'query', 'memory.store.query', unread),
    ]);

    expect(step?.status).toBe('failed');
    expect(step?.errorMessage).toBe(unread.errorMessage);
    expect(step?.userError).toBeUndefined();
  });

  it("shows a delegate's step the same way, through the event its session forwarded", () => {
    const [step] = stepGroups([forwarded('StepSucceeded', unread)]);

    expect(step?.status).toBe('failed');
    expect(step?.errorMessage).toBe(unread.errorMessage);
  });

  it("replaces the error a delegate's earlier retried attempt left", () => {
    const [step] = stepGroups([
      forwarded('StepScheduled', {}),
      forwarded('StepFailed', retriedError),
      forwarded('StepSucceeded', unread),
    ]);

    expect(step?.status).toBe('failed');
    expect(step?.errorMessage).toBe(unread.errorMessage);
    expect(step?.userError).toBeUndefined();
  });

  it('leaves a step with a readable output succeeded', () => {
    const [step] = stepGroups([
      event('StepScheduled', 'query', 'memory.store.query'),
      event('StepSucceeded', 'query', 'memory.store.query'),
    ]);

    expect(step?.status).toBe('succeeded');
    expect(step?.errorMessage).toBeUndefined();
  });
});

describe('a run on a model on this computer', () => {
  const step = (provider: string, totalCostUsd: number): TimelineEntry =>
    ({
      kind: 'step',
      group: { status: 'succeeded', costInfo: { provider, totalTokens: 100, totalCostUsd } },
    }) as unknown as TimelineEntry;

  it('ran locally when every model call did', () => {
    expect(computeRunSummary([step('ollama', 0), step('ollama', 0)]).ranLocally).toBe(true);
  });

  it('did not when any call went to a hosted model', () => {
    expect(computeRunSummary([step('ollama', 0), step('anthropic', 0.02)]).ranLocally).toBe(false);
    expect(computeRunSummary([]).ranLocally).toBe(false);
  });
});

describe('the fold under each agent turn', () => {
  const withUsage = (e: SessionEvent, usage: Record<string, unknown>): SessionEvent =>
    ({ ...e, usage }) as unknown as SessionEvent;

  function twoTurns(): TimelineEntry[] {
    return buildTimelineEntries([
      event('StepScheduled', 'agent-1', 'ai.agent.turn'),
      withUsage(
        event('StepSucceeded', 'agent-1', 'ai.agent.turn', { agentAction: 'invoke_steps' }),
        { provider: 'anthropic', totalTokens: 1200, totalCostUsd: 0.02 },
      ),
      event('StepScheduled', 'search', 'catalog.tool.search'),
      event('StepSucceeded', 'search', 'catalog.tool.search'),
      event('StepScheduled', 'draft', 'ai.text.generate'),
      withUsage(event('StepSucceeded', 'draft', 'ai.text.generate'), {
        provider: 'anthropic',
        totalTokens: 300,
        totalCostUsd: 0.005,
      }),
      event('StepScheduled', 'agent-1', 'ai.agent.turn', {}, '2'),
      event('StepSucceeded', 'agent-1', 'ai.agent.turn', { agentAction: 'complete' }, '2'),
    ]);
  }

  function firstTurn(entries: TimelineEntry[]): StepGroup {
    const group = entries.flatMap((e) => (e.kind === 'step' ? [e.group] : []))[0];
    if (!group) throw new Error('expected a turn');
    return group;
  }

  it("holds each turn's tool rows under the turn's key, and no turn without tools", () => {
    const entries = twoTurns();
    const byTurn = turnToolGroups(entries);
    const key = stepGroupKey(firstTurn(entries));

    expect([...byTurn.keys()]).toEqual([key]);
    expect(byTurn.get(key)?.map((g) => g.stepId)).toEqual(['search', 'draft']);
  });

  it("counts the turn's tool calls and sums what the turn and its tools spent", () => {
    const entries = twoTurns();
    const turn = firstTurn(entries);
    const summary = turnToolsSummary(turn, turnToolGroups(entries).get(stepGroupKey(turn)) ?? []);

    expect(summary.toolCalls).toBe(2);
    expect(summary.totalTokens).toBe(1500);
    expect(summary.totalCostUsd).toBeCloseTo(0.025);
    expect(summary.ranLocally).toBe(false);
    expect(turnToolsLabel(summary)).toBe('2 tool calls · 1.5k tok · $0.025');
  });

  it('flags a failed call over a paused one, and nothing on an all-clear turn', () => {
    const entries = twoTurns();
    const tools = turnToolGroups(entries).get(stepGroupKey(firstTurn(entries))) ?? [];
    expect(turnToolsFlagged(tools)).toBeUndefined();

    const [search, draft] = tools;
    if (!search || !draft) throw new Error('expected two tool rows');
    const paused = { ...search, status: 'paused' as const };
    const failed = { ...draft, status: 'failed' as const };
    expect(turnToolsFlagged([paused, draft])?.stepId).toBe('search');
    expect(turnToolsFlagged([paused, failed])?.stepId).toBe('draft');
  });

  it('flags a call retrying or waiting on its executor below a paused or failed one', () => {
    const entries = twoTurns();
    const [search, draft] = turnToolGroups(entries).get(stepGroupKey(firstTurn(entries))) ?? [];
    if (!search || !draft) throw new Error('expected two tool rows');
    const waiting = { ...search, status: 'waiting_on_executor' as const };
    const retrying = { ...search, status: 'retrying' as const };
    expect(turnToolsFlagged([waiting, draft])?.status).toBe('waiting_on_executor');
    expect(turnToolsFlagged([retrying, draft])?.status).toBe('retrying');
    expect(turnToolsFlagged([waiting, { ...draft, status: 'paused' as const }])?.stepId).toBe(
      'draft',
    );
    expect(turnToolsFlagged([retrying, { ...draft, status: 'failed' as const }])?.stepId).toBe(
      'draft',
    );
  });

  it('leaves a tool row whose turn the history cut in no fold', () => {
    expect(turnToolGroups(twoTurns().slice(1)).size).toBe(0);
  });

  it('says what a turn reported and nothing it did not', () => {
    expect(
      turnToolsLabel({ toolCalls: 1, totalTokens: 0, totalCostUsd: 0, ranLocally: false }),
    ).toBe('1 tool call');
    expect(
      turnToolsLabel({ toolCalls: 3, totalTokens: 900, totalCostUsd: 0, ranLocally: true }),
    ).toBe('3 tool calls · 900 tok · local');
  });
});

describe('a question over an agent link in the Timeline', () => {
  const fullCircle = { spaceId: 'fc-space', spaceName: 'Full Circle', agentName: 'Helmsman' };

  it('carries the answering agent and its space on the agent.link.ask step', () => {
    const [group] = stepGroups([
      event('StepScheduled', 'ask', 'agent.link.ask'),
      event('StepSucceeded', 'ask', 'agent.link.ask', { linkAnsweredBy: fullCircle }),
    ]);
    expect(group?.linkAnsweredBy).toEqual(fullCircle);
  });

  it('carries it on the rows the linked session forwarded', () => {
    const forwarded = {
      ...event('SubflowEventForwarded', 'x', 'ai.agent.turn'),
      metadata: {
        sourceEventType: 'StepScheduled',
        sourceRunId: 'linked-1',
        sourceStepId: 'agent',
        sourceStepExecutionId: 'linked-exec-1',
        sourceAgentId: 'platform-role:helmsman',
        stepName: 'agent',
        operationId: 'ai.agent.turn',
        linkAnsweredBy: fullCircle,
      },
    } as SessionEvent;
    const [group] = stepGroups([forwarded]);
    expect(group?.delegateInfo?.linkParty).toEqual(fullCircle);
  });

  it('carries no party on a step of any other operation', () => {
    const [group] = stepGroups([
      event('StepScheduled', 'read', 'memory.read'),
      event('StepSucceeded', 'read', 'memory.read'),
    ]);
    expect(group?.linkAnsweredBy).toBeUndefined();
  });
});

describe('the step card label of a question over an agent link', () => {
  const HALF_ID = 'd78d6006-a7f1-4bcb-83cf-4f34e7b154e5';
  const RAW_ID = `agent:${HALF_ID}/ask`;
  const fullCircle = { spaceId: 'fc-space', spaceName: 'Full Circle', agentName: 'Helmsman' };

  function linkStep(party?: typeof fullCircle): StepGroup {
    const [group] = stepGroups([
      event('StepScheduled', 'ask', 'agent.link.ask', { stepName: `↪ ${RAW_ID}` }),
      event('StepSucceeded', 'ask', 'agent.link.ask', party ? { linkAnsweredBy: party } : {}),
    ]);
    return group!;
  }

  it('names the answering agent with its space for a link to another space', () => {
    expect(stepGroupTitle(linkStep(fullCircle), 'tj-space')).toBe('↪ Helmsman · Full Circle');
  });

  it('names the bare agent when the answering agent is of the viewed space', () => {
    expect(stepGroupTitle(linkStep(fullCircle), 'fc-space')).toBe('↪ Helmsman');
  });

  it('never shows the raw link id once the link data has named the agent', () => {
    for (const viewed of ['tj-space', 'fc-space', null]) {
      const title = stepGroupTitle(linkStep(fullCircle), viewed);
      expect(title).not.toContain(HALF_ID);
      expect(title).not.toContain('agent:');
    }
  });

  it('keeps the step name of a step that no link answered', () => {
    expect(stepGroupTitle({ stepName: 'Search' }, 'tj-space')).toBe('Search');
  });
});
