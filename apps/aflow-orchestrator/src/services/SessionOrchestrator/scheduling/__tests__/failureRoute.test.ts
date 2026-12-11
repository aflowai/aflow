/**
 * Contract: resolveFailureNextStep routes a failed step on its onFailure edges.
 * A `when` reads inline state, a `when` on a state variable held by reference
 * returns RefStateRoutingError, and a route back to the failed step is terminal.
 */
import { describe, expect, it } from 'vitest';

import { StepDefinitionSchema } from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';

import { REF_STATE_ROUTING_FAILED, RefStateRoutingError } from '../../helpers/runtimeState.js';
import { resolveFailureNextStep } from '../failureRoute.js';

const NOW = 1_700_000_000_000;

function failingStep(
  onFailure: Array<{ stepId: string | null; when?: string; priority?: number }>,
) {
  return StepDefinitionSchema.parse({
    stepId: 'fetch',
    stepType: 'api',
    operation: 'api.http.call',
    onFailure: { next: onFailure },
  });
}

function inline(value: unknown) {
  return { ref: { kind: 'inline', value }, updatedAtMs: NOW, version: 1 };
}

function runtimeState(variables: Record<string, unknown>): SessionHotState['runtimeState'] {
  return { variables } as unknown as SessionHotState['runtimeState'];
}

const FAILED = { stepId: 'fetch' };

describe('resolveFailureNextStep', () => {
  const branching = failingStep([
    { stepId: 'retry-later', when: "state.mode == 'patient'", priority: 60 },
    { stepId: 'escalate', when: '!state.quiet', priority: 55 },
    { stepId: 'report' },
  ]);

  it('takes the onFailure edge whose when holds on inline state', () => {
    expect(
      resolveFailureNextStep(FAILED, branching, runtimeState({ mode: inline('patient') })),
    ).toBe('retry-later');
    expect(resolveFailureNextStep(FAILED, branching, runtimeState({}))).toBe('escalate');
  });

  it('falls back to the edge without a when where no condition holds', () => {
    expect(
      resolveFailureNextStep(
        FAILED,
        branching,
        runtimeState({ mode: inline('eager'), quiet: inline(true) }),
      ),
    ).toBe('report');
  });

  it('returns RefStateRoutingError where a when reads a state variable held by reference', () => {
    const byRef = { ref: { kind: 'ref', payloadRef: 'gcs://x' }, updatedAtMs: NOW, version: 1 };
    const routed = resolveFailureNextStep(FAILED, branching, runtimeState({ mode: byRef }));
    expect(routed).toBeInstanceOf(RefStateRoutingError);
    expect((routed as RefStateRoutingError).code).toBe(REF_STATE_ROUTING_FAILED);
    expect((routed as RefStateRoutingError).variable).toBe('mode');
  });

  it('routes on a higher-priority edge before it reaches one that reads a variable held by reference', () => {
    const byRef = { ref: { kind: 'ref', payloadRef: 'gcs://x' }, updatedAtMs: NOW, version: 1 };
    const state = runtimeState({ mode: byRef, urgent: inline(true) });
    const guarded = failingStep([
      { stepId: 'retry-later', when: "state.mode == 'patient'", priority: 40 },
      { stepId: 'escalate', when: 'state.urgent', priority: 60 },
    ]);
    const unguarded = failingStep([
      { stepId: 'retry-later', when: "state.mode == 'patient'", priority: 40 },
      { stepId: 'report', priority: 60 },
    ]);
    expect(resolveFailureNextStep(FAILED, guarded, state)).toBe('escalate');
    expect(resolveFailureNextStep(FAILED, unguarded, state)).toBe('report');
  });

  it('treats an onFailure route back to the failed step as terminal', () => {
    const selfLoop = failingStep([{ stepId: 'fetch' }]);
    expect(resolveFailureNextStep(FAILED, selfLoop, runtimeState({}))).toBeNull();
  });

  it('returns null where the step has no onFailure route', () => {
    expect(resolveFailureNextStep(FAILED, failingStep([]), runtimeState({}))).toBeNull();
  });
});
