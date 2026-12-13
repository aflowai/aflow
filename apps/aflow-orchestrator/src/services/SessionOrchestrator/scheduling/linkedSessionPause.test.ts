/**
 * Plan 351 D5 — a write the target's policy gates is refused in a linked
 * session with a non-retryable `permission` error naming the policy. It is
 * never parked, so no pause, card or Action Center item exists.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const addStepResult = vi.hoisted(() =>
  vi.fn((_redis: unknown, _result: Record<string, unknown>) => Promise.resolve()),
);
vi.mock('@aflow/redis', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  addStepResult,
}));

const { linkedSessionPauseRefusal, refuseLinkedSessionPause, LINKED_WRITE_REFUSED } =
  await import('./linkedSessionPause.js');

const apiRequest = {
  kind: 'write_approval',
  target: 'api',
  apiId: 'alpaca',
  endpointId: 'create_order',
  endpointName: 'Create order',
  method: 'POST',
  urlHost: 'paper-api.alpaca.markets',
  writeRiskTier: 'high',
  requestHash: 'h'.repeat(64),
} as const;

const pausedResult = {
  messageVersion: 1 as const,
  tenantId: 'tenant-1',
  sessionId: 'linked-1',
  stepExecutionId: '77777777-7777-4777-8777-777777777777',
  parentStepExecutionId: null,
  stepId: 'virtual_api_alpaca_create_order_1',
  stepType: 'api',
  operationId: 'api.http.call',
  attempt: 1,
  idempotencyKey: 'idem-1',
  status: 'PAUSED' as const,
  requestedInputRef: 'redis://request',
  pauseType: 'write_approval',
  traceId: 'trace-1',
  finishedAtMs: 1,
};

beforeEach(() => addStepResult.mockClear());

describe('a gated write in a linked session', () => {
  it('fails its step as a non-retryable permission error naming the policy', async () => {
    const refusal = await refuseLinkedSessionPause(
      { redis: {} as never, payloadStore: { retrieve: () => Promise.resolve(apiRequest) } },
      pausedResult as never,
    );

    expect(refusal.code).toBe(LINKED_WRITE_REFUSED);
    const failed = addStepResult.mock.calls[0]![1];
    expect(failed).toMatchObject({
      status: 'FAILED',
      stepExecutionId: pausedResult.stepExecutionId,
      error: { classification: 'permission', retryable: false, code: LINKED_WRITE_REFUSED },
    });
    // Nothing of the pause survives, so nothing downstream can raise a card.
    expect(failed['requestedInputRef']).toBeUndefined();
    expect(failed['pauseType']).toBeUndefined();
    const message = String((failed['error'] as { message: string }).message);
    expect(message).toContain("This space's write policy gates POST Create order");
    expect(message).toContain('high-tier write');
    expect(message).toContain('parks no write for approval');
  });

  it('refuses any other pause too: a linked session asks no person', () => {
    expect(linkedSessionPauseRefusal(null)).toMatchObject({
      classification: 'permission',
      retryable: false,
    });
    expect(linkedSessionPauseRefusal(null).message).toContain('asks no person');
  });
});
