/**
 * Plan 352 §4: a trigger's times move on every firing, so they stay out of
 * the stable tier and ride in the unstored current-time note at the tail.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ExecutorContext } from '@aflow/executor-runtime';
import { createMemoryPayloadStore } from '@aflow/payload-store';
import { projectSpaceContextForModel, type SpaceContext, type TriggerTime } from '@aflow/schemas';
import { AgentTurnInputSchema } from '../schema.js';
import type { HandlerDeps } from './types.js';
import { prepareAgentRequest, renderCurrentTimeNote } from './agentTurnRequest.js';

const TIMESTAMP = '2026-12-15T10:02:33.000Z';

const ctx = {
  job: {
    tenantId: 'tenant-1',
    runId: 'run-1',
    stepId: 'agent-1',
    stepExecutionId: 'step-exec-0',
    attempt: 1,
  },
  runId: 'run-1',
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
} as unknown as ExecutorContext;

function spaceContext(triggerTimes: TriggerTime[]): SpaceContext {
  return {
    version: 1,
    space: { id: '00000000-0000-4000-8000-000000000001', slug: 'desk', name: 'Desk' },
    triggers: {
      items: [
        {
          id: 'sched-1',
          name: 'Nightly report',
          kind: 'schedule',
          recurrence: '0 2 * * * (UTC)',
          target: 'runner',
          createdByAgent: false,
          status: 'active',
        },
      ],
      total: 1,
      guidance: 'What runs here on its own.',
    },
    triggerTimes,
  };
}

async function prepare(triggerTimes: TriggerTime[]) {
  const deps: HandlerDeps = {
    payloadStore: createMemoryPayloadStore(),
    handleError: vi.fn(),
    validateToolArgs: () => null,
  };
  const params = AgentTurnInputSchema.parse({
    systemPrompt: 'You steer the space.',
    prompt: 'Steer.',
    availableTools: [],
    contextBlocks: [
      {
        key: 'SpaceContext',
        content: projectSpaceContextForModel(spaceContext(triggerTimes), 'helmsman'),
      },
    ],
    newUserInput: { userInputId: 'u0', text: 'What runs here?', createdAtMs: 1 },
    turnNumber: 0,
    turnTimestamp: TIMESTAMP,
    triggerTimes,
    model: 'sonnet',
  });
  return prepareAgentRequest(ctx, deps, params, {
    useNativeFC: true,
    provider: 'anthropic',
    model: 'sonnet',
    acceptsAssistantPrefill: false,
    cacheBreakpoints: false,
  });
}

const BEFORE_FIRING: TriggerTime[] = [
  { id: 'sched-1', name: 'Nightly report', nextFireAt: '2026-12-15T02:00:00.000Z' },
];
const AFTER_FIRING: TriggerTime[] = [
  {
    id: 'sched-1',
    name: 'Nightly report',
    nextFireAt: '2026-12-16T02:00:00.000Z',
    lastFiredAt: '2026-12-15T02:00:03.000Z',
  },
];

describe('trigger times in a turn', () => {
  it('leave every system message byte-identical when a trigger fires', async () => {
    const before = await prepare(BEFORE_FIRING);
    const after = await prepare(AFTER_FIRING);
    const systemOf = (prepared: Awaited<ReturnType<typeof prepare>>) =>
      prepared.originalMessages.filter((m) => m.role === 'system').map((m) => m.content);

    expect(systemOf(before).join('')).toContain('Nightly report');
    expect(systemOf(after)).toEqual(systemOf(before));
    expect(systemOf(after).join('')).not.toMatch(/2026-12-1|nextFireAt|lastFiredAt/);
  });

  it('ride in the current-time note at the tail', async () => {
    const after = await prepare(AFTER_FIRING);
    expect(after.originalMessages.at(-1)).toEqual({
      role: 'user',
      content:
        '[Current time: 2026-12-15 10:02:33 UTC]\n' +
        '[Trigger times, UTC:\n' +
        '- Nightly report (sched-1): next 2026-12-16 02:00:00, last 2026-12-15 02:00:03]',
    });
  });
});

describe('renderCurrentTimeNote', () => {
  it('is the clock alone when no trigger has a time', () => {
    expect(renderCurrentTimeNote(TIMESTAMP, [{ id: 'hook-1', name: 'Inbound' }])).toBe(
      '[Current time: 2026-12-15 10:02:33 UTC]',
    );
  });

  it('names a webhook by its last call only', () => {
    expect(
      renderCurrentTimeNote(undefined, [
        { id: 'hook-1', name: 'Inbound', lastFiredAt: '2026-12-15T09:14:00.000Z' },
      ]),
    ).toBe('[Trigger times, UTC:\n- Inbound (hook-1): last 2026-12-15 09:14:00]');
  });

  it('is absent with no clock and no times', () => {
    expect(renderCurrentTimeNote(undefined, undefined)).toBeUndefined();
  });
});
