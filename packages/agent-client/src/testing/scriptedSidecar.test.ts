import { describe, expect, it, vi } from 'vitest';
import { SnapshotStepSchema } from '@aflow/schemas';

import {
  CONFORMANCE_PROMPTS,
  SCRIPTED_TOOL_OPERATION,
  ScriptedSidecar,
} from './scriptedSidecar.js';

describe('the scripted sidecar snapshot', () => {
  it('lists each step as the server snapshot does', async () => {
    const sidecar = new ScriptedSidecar();
    const headers = {
      Authorization: 'Bearer scripted-api-key',
      'X-Space-ID': sidecar.spaceId,
      'Content-Type': 'application/json',
    };
    const started = await sidecar.fetch(`${sidecar.baseUrl}/v1/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        target: { agentId: sidecar.agentId },
        input: { input: CONFORMANCE_PROMPTS.tool },
      }),
    });
    const { sessionId } = (await started.json()) as { sessionId: string };

    const body = await vi.waitFor(async () => {
      const response = await sidecar.fetch(`${sidecar.baseUrl}/v1/sessions/${sessionId}/snapshot`, {
        headers,
      });
      const read = (await response.json()) as { status: string; steps: unknown[] };
      expect(read.status).toBe('PAUSED');
      return read;
    });

    const steps = body.steps.map((step) => SnapshotStepSchema.parse(step));
    expect(steps.find((step) => step.operationId === SCRIPTED_TOOL_OPERATION)).toMatchObject({
      status: 'succeeded',
      output: { kind: 'value', value: { results: ['Sunny, 21 C'] }, redacted: false },
      error: null,
    });
    expect(steps.every((step) => step.status === 'succeeded')).toBe(true);
  });
});
