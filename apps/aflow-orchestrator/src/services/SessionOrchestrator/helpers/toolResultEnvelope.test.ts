import { describe, it, expect } from 'vitest';
import type { AflowError } from '@aflow/schemas';
import {
  AiToolResultEnvelopeV1Schema,
  findStepImages,
  toAgentToolError,
  toolResultMessage,
} from '@aflow/schemas';
import { buildToolResultEnvelopes } from './toolResultEnvelope.js';
import type { ToolResultSummary } from '../types.js';

const strictEnvelope = AiToolResultEnvelopeV1Schema.strict();

describe('buildToolResultEnvelopes (Plan 196 §4.4a)', () => {
  it('graph tool: toolId is the stepId — operationId carries the executed catalog op', () => {
    const summary: ToolResultSummary = {
      toolCallId: 'abc123_0',
      toolId: 'step-fetch-data',
      name: 'step-fetch-data',
      status: 'SUCCEEDED',
      summary: 'fetched 42 rows',
      operationId: 'api.http.call',
      outputStoredIn: ['rows'],
      displayedToUser: false,
      durationMs: 1200,
      hasOutputRef: true,
      outputFields: ['data', 'headers'],
      nextSteps: [{ action: 'memory.store.put', note: 'persist the rows' }],
    };

    const [envelope] = buildToolResultEnvelopes([summary], 1_718_000_000_000);
    expect(envelope).toBeDefined();

    const parsed = strictEnvelope.safeParse(envelope);
    expect(parsed.success).toBe(true);

    expect(envelope!.operationId).toBe('api.http.call');
    expect(envelope!.outputPath).toBe('/run/outputs/abc123_0');
    expect(envelope!.outputFields).toEqual(['data', 'headers']);
    expect(envelope!.completedAtMs).toBe(1_718_000_000_000);
    expect('toolId' in envelope!).toBe(false);
    expect('outputStoredInPreview' in envelope!).toBe(false);
  });

  it('virtual tool: toolId and operationId are the same catalog id', () => {
    const [envelope] = buildToolResultEnvelopes(
      [
        {
          toolCallId: 'def456_0',
          toolId: 'compute.sandbox.exec',
          name: 'compute.sandbox.exec',
          status: 'SUCCEEDED',
          summary: 'ran',
          operationId: 'compute.sandbox.exec',
        },
      ],
      1,
    );
    expect(strictEnvelope.safeParse(envelope).success).toBe(true);
    expect(envelope!.operationId).toBe('compute.sandbox.exec');
    expect(envelope!.outputPath).toBeUndefined();
  });

  it('FAILED non-retryable: typed error + pause hint, no summary', () => {
    const [envelope] = buildToolResultEnvelopes(
      [
        {
          toolCallId: 'ghi789_0',
          toolId: 'step-train',
          name: 'step-train',
          status: 'FAILED',
          summary: 'should be dropped in favor of error',
          operationId: 'compute.sandbox.exec',
          error: { error: 'unavailable', message: 'OOM', retry: false },
        },
      ],
      2,
    );
    expect(strictEnvelope.safeParse(envelope).success).toBe(true);
    expect(envelope!.error?.message).toBe('OOM');
    expect(envelope!.summary).toBeUndefined();
    expect(envelope!.nextExpectedFromAgent?.[0]?.action).toBe('pause_for_input');
  });

  it('FAILED retryable: suggests retry with corrected arguments', () => {
    const [envelope] = buildToolResultEnvelopes(
      [
        {
          toolCallId: 'err001_0',
          toolId: 'memory.store.get',
          name: 'memory.store.get',
          status: 'FAILED',
          operationId: 'memory.store.get',
          error: {
            error: 'not_found',
            message: "field '/data' not in output",
            retry: true,
          },
        },
      ],
      3,
    );
    expect(strictEnvelope.safeParse(envelope).success).toBe(true);
    expect(envelope!.nextExpectedFromAgent?.[0]?.action).toBe('retry');
    expect(envelope!.nextExpectedFromAgent?.[0]?.note).toContain('Correct the arguments');
  });

  it('FAILED rate_limit: waits for the limit or reports it, never corrects the arguments', () => {
    const [envelope] = buildToolResultEnvelopes(
      [
        {
          toolCallId: 'lim001_0',
          toolId: 'host.harness.run',
          name: 'host.harness.run',
          status: 'FAILED',
          operationId: 'host.harness.run',
          error: toAgentToolError({
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'The harness stopped on a usage or rate limit.',
            classification: 'rate_limit',
            retryable: false,
            details: { retryAfter: { said: '9:29 PM' } },
            timestamp: new Date().toISOString(),
          }),
        },
      ],
      3,
    );
    expect(strictEnvelope.safeParse(envelope).success).toBe(true);
    expect(envelope!.error?.error).toBe('rate_limit');
    expect(envelope!.error?.details?.['retryAfter']).toEqual({ said: '9:29 PM' });
    const note = envelope!.nextExpectedFromAgent?.[0]?.note ?? '';
    expect(note).not.toContain('Correct the arguments');
    expect(note).toContain('retryAfter');
    expect(note).toContain('report the limit');
  });

  it('omits operationId when the summary has none (legacy/unresolvable) — lookup degrades to unknown', () => {
    const [envelope] = buildToolResultEnvelopes(
      [{ toolCallId: 'jkl000_0', toolId: 'step-x', name: 'step-x', status: 'SUCCEEDED' }],
      3,
    );
    expect(strictEnvelope.safeParse(envelope).success).toBe(true);
    expect('operationId' in envelope!).toBe(false);
  });

  // Guard: the structured payload of a rejected applet action must survive the
  // whole tool-result path — toAgentToolError, the envelope build, and the wire
  // parse the AI executor applies (AiToolResultEnvelopeV1Schema).
  it('applet rejection: {reason, availableActions, validation} round-trips into the parsed envelope', () => {
    const details = {
      reason: 'input_invalid',
      availableActions: ['move', 'resign', 'raw_patch'],
      validation: [{ path: ['from'], message: 'Required' }],
    };
    const aflowError: AflowError = {
      code: 'VALIDATION_ERROR',
      message: "Action 'move' rejected: input does not match the action schema",
      classification: 'validation',
      retryable: false,
      details,
      timestamp: new Date().toISOString(),
    };

    const [envelope] = buildToolResultEnvelopes(
      [
        {
          toolCallId: 'act001_0',
          toolId: 'chess.move',
          name: 'chess.move',
          status: 'FAILED',
          operationId: 'ui.applet.act',
          error: toAgentToolError(aflowError),
        },
      ],
      4,
    );

    const parsed = strictEnvelope.safeParse(envelope);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.error?.details).toEqual(details);
    expect(parsed.success && parsed.data.error?.error).toBe('validation');
    expect(parsed.success && parsed.data.error?.retry).toBe(true);
  });

  it('applet version conflict: type conflict, retry true, currentVersion in the parsed envelope', () => {
    const aflowError: AflowError = {
      code: 'APPLET_VERSION_CONFLICT',
      message:
        'Stale baseVersion — the instance is at version 9. Re-read with ui.applet.get and recompute before retrying.',
      classification: 'conflict',
      retryable: true,
      details: { currentVersion: 9 },
      timestamp: new Date().toISOString(),
    };

    const [envelope] = buildToolResultEnvelopes(
      [
        {
          toolCallId: 'act002_0',
          toolId: 'chess.move',
          name: 'chess.move',
          status: 'FAILED',
          operationId: 'ui.applet.act',
          error: toAgentToolError(aflowError),
        },
      ],
      5,
    );

    const parsed = strictEnvelope.safeParse(envelope);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.error?.error).toBe('conflict');
    expect(parsed.success && parsed.data.error?.retry).toBe(true);
    expect(parsed.success && parsed.data.error?.details).toEqual({ currentVersion: 9 });
    expect(parsed.success && parsed.data.error?.message).toContain(
      'Re-read with ui.applet.get and recompute',
    );
    expect(parsed.success && parsed.data.nextExpectedFromAgent?.[0]?.action).toBe('retry');
  });
});

describe('buildToolResultEnvelopes — images in a step output (Plan 320 D10)', () => {
  const producer = { tenantId: 'tenant-1', runId: 'run-1', stepExecutionId: 'exec-1' };
  const screenshot = {
    ref: 'gs://aflow-payloads/tenants/tenant-1/runs/run-1/steps/exec-1/attempt/1/body.json',
    contentType: 'image/png' as const,
    sizeBytes: 48_213,
    width: 1280,
    height: 720,
    description: 'The sign-in page',
  };
  const base: ToolResultSummary = {
    toolCallId: 'shot_0',
    toolId: 'browser.page.screenshot',
    name: 'browser.page.screenshot',
    status: 'SUCCEEDED',
    summary: 'Captured the page',
    operationId: 'browser.page.screenshot',
    hasOutputRef: true,
  };

  it('an image at a declared path becomes a tool message with an image part', () => {
    const output = { url: 'https://example.com/sign-in', image: screenshot };
    const { images } = findStepImages(output, ['image'], producer);
    const [envelope] = buildToolResultEnvelopes([{ ...base, images }], 1_718_000_000_000);
    expect(strictEnvelope.safeParse(envelope).success).toBe(true);
    expect(envelope!.images).toEqual([screenshot]);

    const message = toolResultMessage(envelope!);
    expect(message.parts[0]!.kind).toBe('json');
    expect(message.parts.slice(1)).toEqual([{ kind: 'image', ...screenshot }]);
  });

  it('a withheld image is a line in the JSON the model reads, and no image part', () => {
    const output = { image: { ...screenshot, ref: screenshot.ref.replace('exec-1', 'exec-2') } };
    const { images, withheld } = findStepImages(output, ['image'], producer);
    expect(images).toEqual([]);
    const [envelope] = buildToolResultEnvelopes(
      [{ ...base, imagesWithheld: withheld }],
      1_718_000_000_000,
    );
    expect(strictEnvelope.safeParse(envelope).success).toBe(true);
    expect(toolResultMessage(envelope!).parts).toEqual([{ kind: 'json', json: envelope }]);
    expect(envelope!.imagesWithheld).toEqual([
      'The image at image was not shown: its reference names a payload this step did not store.',
    ]);
  });

  it('an output without one leaves the envelope and its message as they were', () => {
    const output = { url: 'https://example.com/sign-in', title: 'Sign in' };
    expect(findStepImages(output, ['image'], producer)).toEqual({ images: [], withheld: [] });
    const [envelope] = buildToolResultEnvelopes([base], 1_718_000_000_000);
    expect('images' in envelope!).toBe(false);
    expect('imagesWithheld' in envelope!).toBe(false);
    expect(toolResultMessage(envelope!).parts).toEqual([{ kind: 'json', json: envelope }]);
  });
});
