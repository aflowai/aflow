import { describe, expect, it } from 'vitest';
import { ApiSessionEventSchema, type ApiSessionEvent, type SessionId } from '@aflow/schemas';
import { foldTimelineTotals, slimEventForList, type TotalsEvent } from './sessionTimeline.js';

const SESSION = '00000000-0000-4000-8000-000000000001' as SessionId;
const EXEC = '00000000-0000-4000-8000-000000000002';
const T0 = 1_765_400_000_000;

function inline(value: unknown): string {
  return 'inline:' + Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

function apiEvent(overrides: Partial<ApiSessionEvent>): ApiSessionEvent {
  return {
    eventId: '00000000-0000-4000-8000-0000000000e1',
    eventType: 'StepSucceeded',
    sessionId: SESSION,
    stepExecutionId: EXEC,
    timestamp: new Date(T0).toISOString(),
    sequenceNumber: 1,
    eventVersion: 1,
    data: { stepId: 'turn' },
    ...overrides,
  };
}

describe('slimEventForList', () => {
  it('leaves out every payload body and marks the event', () => {
    const body = 'x'.repeat(60_000);
    const slim = slimEventForList(
      apiEvent({
        data: {
          stepId: 'turn',
          payloadRef: inline({ body }),
          errorRef: inline({ body }),
          requestedInputRef: inline({ body }),
          runtimeStatePatch: { version: 3, changed: [{ key: 'notes', value: body }] },
          outputVariables: [{ key: 'result', name: 'Result', value: body }],
        },
        metadata: { stepName: 'Agent', inputRef: inline({ body }), agentMessage: 'done' },
        surfaceMutations: [{ op: 'set', value: body }],
      }),
    );

    expect(JSON.stringify(slim)).not.toContain(body.slice(0, 100));
    expect(slim.bodiesOmitted).toBe(true);
    expect(slim.data).toEqual({
      stepId: 'turn',
      runtimeStatePatch: { version: 3, changed: [{ key: 'notes' }] },
      outputVariables: [{ key: 'result', name: 'Result' }],
    });
    expect(slim.metadata).toEqual({ stepName: 'Agent', agentMessage: 'done' });
    expect(slim.surfaceMutations).toBeUndefined();
    expect(ApiSessionEventSchema.safeParse(slim).success).toBe(true);
  });

  it('keeps a ref to a store, which is a pointer and not a body', () => {
    const event = apiEvent({
      data: { stepId: 'turn', payloadRef: 'gs://bucket/tenant/out.json' },
      metadata: { inputRef: 'redis:payload:abc' },
    });
    const slim = slimEventForList(event);

    expect(slim).toEqual(event);
    expect(slim.bodiesOmitted).toBeUndefined();
  });
});

function step(
  eventType: string,
  offsetMs: number,
  execId: string,
  extra: Partial<TotalsEvent> = {},
): TotalsEvent {
  return {
    eventId: `${execId}-${eventType}-${String(offsetMs)}`,
    eventType,
    timestampMs: T0 + offsetMs,
    stepId: 'turn',
    stepExecutionId: execId,
    attempt: 1,
    ...extra,
  };
}

describe('foldTimelineTotals', () => {
  it('counts every step of the conversation, not one page of it', () => {
    const events: TotalsEvent[] = [];
    for (let i = 0; i < 82; i += 1) {
      const exec = `exec-${String(i)}`;
      // One step a day apart, each running for a minute.
      const start = i * 86_400_000;
      events.push(step('StepScheduled', start, exec));
      if (i < 77) {
        events.push(
          step('StepSucceeded', start + 60_000, exec, {
            usage: {
              provider: 'anthropic',
              model: 'claude',
              promptTokens: 100,
              completionTokens: 10,
              totalTokens: 110,
              totalCostUsd: 0.01,
              cacheReadTokens: 50,
            },
          }),
        );
      } else if (i < 80) {
        events.push(step('StepFailed', start + 60_000, exec));
      }
    }

    const totals = foldTimelineTotals(events);

    expect(totals).toMatchObject({
      totalSteps: 82,
      completedSteps: 77,
      failedSteps: 3,
      totalDurationMs: 80 * 60_000,
      totalPromptTokens: 7700,
      totalCompletionTokens: 770,
      totalTokens: 8470,
      totalCacheReadTokens: 3850,
      models: ['claude'],
      ranLocally: false,
    });
    expect(totals.totalCostUsd).toBeCloseTo(0.77);
  });

  it('leaves out a succeeded dispatch wrapper and counts a retry as failing only when final', () => {
    const totals = foldTimelineTotals([
      step('StepScheduled', 0, 'wrapper', { metadata: { dispatchWrapper: true } }),
      step('StepSucceeded', 10, 'wrapper'),
      step('StepScheduled', 20, 'flaky'),
      step('StepFailed', 30, 'flaky', { metadata: { willRetry: true } }),
    ]);

    expect(totals).toMatchObject({ totalSteps: 1, completedSteps: 0, failedSteps: 0 });
  });

  it('counts a forwarded child step and its usage', () => {
    const totals = foldTimelineTotals([
      {
        eventId: 'f1',
        eventType: 'SubflowEventForwarded',
        timestampMs: T0,
        metadata: { sourceEventType: 'StepScheduled', sourceStepExecutionId: 'child-1' },
      },
      {
        eventId: 'f2',
        eventType: 'SubflowEventForwarded',
        timestampMs: T0 + 5_000,
        metadata: {
          sourceEventType: 'StepSucceeded',
          sourceStepExecutionId: 'child-1',
          usage: { provider: 'ollama', model: 'qwen', totalTokens: 40 },
        },
      },
    ]);

    expect(totals).toMatchObject({
      totalSteps: 1,
      completedSteps: 1,
      totalDurationMs: 5_000,
      totalTokens: 40,
      models: ['qwen'],
      ranLocally: true,
    });
  });
});
