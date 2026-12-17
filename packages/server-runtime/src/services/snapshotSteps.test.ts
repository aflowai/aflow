import { describe, expect, it } from 'vitest';
import type { ApiSessionEvent, SessionId } from '@aflow/schemas';
import { getFailedRunFallbackMessage, SnapshotStepSchema } from '@aflow/schemas';
import {
  SNAPSHOT_STEP_OUTPUT_MAX_CHARS,
  SNAPSHOT_STEPS_OUTPUT_MAX_CHARS,
  boundSnapshotStepOutputs,
  projectSnapshotSteps,
  projectStepOutput,
} from './snapshotSteps.js';

const SESSION = '00000000-0000-4000-8000-0000000000aa' as SessionId;
const FETCH = '00000000-0000-4000-8000-0000000000b1';
const PARSE = '00000000-0000-4000-8000-0000000000b2';
const TENANT = '00000000-0000-4000-8000-000000000001';
const HASH = 'a'.repeat(64);

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value), 'utf8').toString('base64')}`;
}

let seq = 0;
function event(
  eventType: string,
  stepExecutionId: string | undefined,
  data: ApiSessionEvent['data'] = {},
  metadata?: Record<string, unknown>,
): ApiSessionEvent {
  seq += 1;
  return {
    eventId: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    eventType,
    sessionId: SESSION,
    ...(stepExecutionId ? { stepExecutionId } : {}),
    timestamp: new Date(1_765_400_000_000 + seq).toISOString(),
    sequenceNumber: seq,
    eventVersion: 1,
    data,
    ...(metadata ? { metadata } : {}),
  };
}

describe('projectSnapshotSteps', () => {
  it('lists each step of a flow session with its status and output, in first-seen order', () => {
    const events = [
      event('SessionStarted', undefined),
      event(
        'StepScheduled',
        FETCH,
        { stepId: 'fetch', stepType: 'api', attempt: 1 },
        {
          stepName: 'Fetch',
          operationId: 'api.http.call',
        },
      ),
      event('StepStarted', FETCH, { stepId: 'fetch', stepType: 'api', attempt: 1 }),
      event(
        'StepSucceeded',
        FETCH,
        { stepId: 'fetch', stepType: 'api', attempt: 1, payloadRef: inline({ status: 200 }) },
        { stepName: 'Fetch', operationId: 'api.http.call' },
      ),
      event(
        'StepScheduled',
        PARSE,
        { stepId: 'parse', stepType: 'compute', attempt: 1 },
        {
          stepName: 'Parse',
          operationId: 'compute.code.run',
        },
      ),
      event('SessionCompleted', FETCH, { payloadRef: inline({}) }),
    ];

    const steps = projectSnapshotSteps(events);

    expect(steps.map((s) => [s.stepId, s.status])).toEqual([
      ['fetch', 'succeeded'],
      ['parse', 'scheduled'],
    ]);
    const fetch = steps[0];
    expect(fetch).toMatchObject({
      stepExecutionId: FETCH,
      stepName: 'Fetch',
      stepType: 'api',
      operationId: 'api.http.call',
      attempt: 1,
      firstSeenAt: events[1]?.timestamp,
      lastSeenAt: events[3]?.timestamp,
      output: { kind: 'value', value: { status: 200 }, redacted: false },
      error: null,
    });
    expect(steps[1]?.output).toBeNull();
    for (const step of steps) expect(SnapshotStepSchema.parse(step)).toEqual(step);
  });

  it('keeps a step whose output ref is absent, with no output', () => {
    const steps = projectSnapshotSteps([event('StepSucceeded', FETCH, { stepId: 'fetch' })]);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.output).toBeNull();
  });

  it('marks a failure that will retry as retrying', () => {
    const steps = projectSnapshotSteps([
      event(
        'StepFailed',
        FETCH,
        { stepId: 'fetch', attempt: 1 },
        {
          errorCode: 'PROVIDER_TIMEOUT',
          errorMessage: 'upstream timed out',
          errorClassification: 'timeout',
          willRetry: true,
        },
      ),
    ]);
    expect(steps[0]?.status).toBe('retrying');
    expect(steps[0]?.error?.code).toBe('PROVIDER_TIMEOUT');
  });

  it('shows a classified failure in its own words', () => {
    const steps = projectSnapshotSteps([
      event(
        'StepFailed',
        FETCH,
        { stepId: 'fetch' },
        {
          errorCode: 'VALIDATION_FAILED',
          errorMessage: 'field "url" is required',
          errorClassification: 'validation',
        },
      ),
    ]);
    expect(steps[0]?.status).toBe('failed');
    expect(steps[0]?.error?.code).toBe('VALIDATION_FAILED');
    expect(steps[0]?.error?.message).toContain('field "url" is required');
  });

  it('shows the generic message for an internal or unclassified failure', () => {
    const internal = projectSnapshotSteps([
      event(
        'StepFailed',
        FETCH,
        { stepId: 'fetch' },
        {
          errorCode: 'INTERNAL_ERROR',
          errorMessage: 'connect ECONNREFUSED 10.0.0.4:5432',
          errorClassification: 'internal',
        },
      ),
    ]);
    expect(internal[0]?.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: getFailedRunFallbackMessage('internal'),
      retryable: null,
    });

    const unclassified = projectSnapshotSteps([
      event(
        'StepFailed',
        PARSE,
        { stepId: 'parse' },
        {
          errorCode: 'EXECUTOR_ERROR',
          errorMessage: 'stack trace at worker.ts:12',
        },
      ),
    ]);
    expect(unclassified[0]?.error?.message).toBe(getFailedRunFallbackMessage(undefined));
  });

  it('reads the code, classification and message of an inline error ref', () => {
    const errorRef = `inline:error:${Buffer.from(
      JSON.stringify({
        error: {
          code: 'NOT_FOUND',
          message: 'no such document',
          classification: 'not_found',
          retryable: false,
        },
      }),
    ).toString('base64')}`;
    const steps = projectSnapshotSteps([event('StepFailed', FETCH, { stepId: 'fetch', errorRef })]);
    expect(steps[0]?.error).toMatchObject({ code: 'NOT_FOUND', retryable: false });
    expect(steps[0]?.error?.message).toContain('no such document');
  });

  it('clears the error once a retried step succeeds', () => {
    const steps = projectSnapshotSteps([
      event(
        'StepFailed',
        FETCH,
        { stepId: 'fetch', attempt: 1 },
        {
          errorMessage: 'timed out',
          willRetry: true,
        },
      ),
      event('StepSucceeded', FETCH, {
        stepId: 'fetch',
        attempt: 2,
        payloadRef: inline({ ok: true }),
      }),
    ]);
    expect(steps[0]).toMatchObject({
      status: 'succeeded',
      attempt: 2,
      error: null,
      output: { kind: 'value', value: { ok: true } },
    });
  });
});

describe('the bound on all outputs together', () => {
  function succeeded(index: number, value: unknown): ApiSessionEvent {
    const id = `00000000-0000-4000-8000-1${String(index).padStart(11, '0')}`;
    return event('StepSucceeded', id, {
      stepId: `step-${String(index)}`,
      payloadRef: inline(value),
    });
  }

  it('holds a page of full outputs to the bound, newest first, and keeps every step listed', () => {
    const near = { text: 'x'.repeat(SNAPSHOT_STEP_OUTPUT_MAX_CHARS - 20) };
    const count = 40;
    const events = Array.from({ length: count }, (_, i) => succeeded(i, near));

    const steps = projectSnapshotSteps(events);

    expect(steps).toHaveLength(count);
    const carried = steps.filter((s) => s.output?.kind === 'value');
    const carriedChars = carried.reduce(
      (sum, s) => sum + (s.output?.kind === 'value' ? JSON.stringify(s.output.value).length : 0),
      0,
    );
    expect(carriedChars).toBeLessThanOrEqual(SNAPSHOT_STEPS_OUTPUT_MAX_CHARS);
    expect(carried.length).toBe(
      Math.floor(SNAPSHOT_STEPS_OUTPUT_MAX_CHARS / JSON.stringify(near).length),
    );
    expect(carried.map((s) => s.stepId)).toEqual(
      steps.slice(count - carried.length).map((s) => s.stepId),
    );
    expect(steps[0]?.output).toEqual({
      kind: 'omitted',
      reason: 'over_budget',
      bytes: Buffer.byteLength(JSON.stringify(near)),
      type: 'object',
    });
    for (const step of steps) expect(SnapshotStepSchema.parse(step)).toEqual(step);
  });

  it('carries a small older output that still fits after a large one is stood in', () => {
    const steps = boundSnapshotStepOutputs(
      projectSnapshotSteps([
        succeeded(1, { small: true }),
        succeeded(2, { text: 'x'.repeat(100) }),
        succeeded(3, { text: 'y'.repeat(50) }),
      ]),
      80,
    );
    expect(steps.map((s) => s.output?.kind === 'value' || s.output)).toEqual([
      true,
      {
        kind: 'omitted',
        reason: 'over_budget',
        bytes: expect.any(Number) as number,
        type: 'object',
      },
      true,
    ]);
  });

  it('leaves a page under the bound as it is', () => {
    const events = [succeeded(1, { a: 1 }), succeeded(2, [1, 2, 3])];
    expect(projectSnapshotSteps(events).map((s) => s.output?.kind)).toEqual(['value', 'value']);
  });
});

describe('projectStepOutput', () => {
  it('redacts the value of every sensitive-looking key and says so', () => {
    const output = projectStepOutput(
      inline({ headers: { Authorization: 'Bearer sk-live-1' }, apiKey: 'k', body: { id: 7 } }),
    );
    expect(output).toEqual({
      kind: 'value',
      value: { headers: { Authorization: '[redacted]' }, apiKey: '[redacted]', body: { id: 7 } },
      bytes: expect.any(Number) as number,
      redacted: true,
    });
    expect(JSON.stringify(output)).not.toContain('sk-live-1');
  });

  it('stands in the size and type for an output past the inline bound', () => {
    const big = { text: 'x'.repeat(SNAPSHOT_STEP_OUTPUT_MAX_CHARS) };
    const ref = inline(big);
    expect(projectStepOutput(ref)).toEqual({
      kind: 'omitted',
      reason: 'too_large',
      bytes: Buffer.byteLength(JSON.stringify(big)),
      type: 'object',
    });
  });

  it('stands in the size and type for an output that is a top-level JSON string', () => {
    const text = 'Authorization: Bearer sk-live-1';
    const output = projectStepOutput(inline(text));
    expect(output).toEqual({
      kind: 'omitted',
      reason: 'unredactable',
      bytes: Buffer.byteLength(JSON.stringify(text)),
      type: 'string',
    });
    expect(JSON.stringify(output)).not.toContain('sk-live-1');
  });

  it('keeps a string nested under a key the rule does not name', () => {
    expect(projectStepOutput(inline({ note: 'hello' }))).toMatchObject({
      kind: 'value',
      value: { note: 'hello' },
      redacted: false,
    });
  });

  it('stands in the size for inline bytes that are not JSON', () => {
    const ref = `inline:${Buffer.from([0xff, 0x00, 0x13, 0x37]).toString('base64')}`;
    expect(projectStepOutput(ref)).toEqual({
      kind: 'omitted',
      reason: 'undecodable',
      bytes: 4,
      type: null,
    });
  });

  it('names a stored binary output by its ref, encoding and whether the payload route serves it', () => {
    const ref = `gs://aflow-payloads/tenants/${TENANT}/runs/${SESSION}/steps/${FETCH}/attempt/1/output.bin`;
    expect(projectStepOutput(ref)).toEqual({
      kind: 'stored',
      payloadRef: ref,
      encoding: 'bin',
      readable: true,
    });
  });

  it('says a content-addressed ref is not served by the payload route', () => {
    const ref = `gs://aflow-payloads/tenants/${TENANT}/content/${HASH}/output.json`;
    expect(projectStepOutput(ref)).toEqual({
      kind: 'stored',
      payloadRef: ref,
      encoding: 'json',
      readable: false,
    });
  });

  it('says a non-canonical ref has no known encoding', () => {
    expect(projectStepOutput('payload:legacy-1')).toEqual({
      kind: 'stored',
      payloadRef: 'payload:legacy-1',
      encoding: null,
      readable: false,
    });
  });
});
