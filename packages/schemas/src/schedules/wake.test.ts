import { describe, expect, it } from 'vitest';
import { WakeOperationRegistrations } from './wake.js';

describe('agent.schedule.cancel_wake', () => {
  const cancel = WakeOperationRegistrations.find((op) => op.verb === 'cancel_wake');

  it('is registered as not idempotent, because a second cancel of one key fails', () => {
    expect(cancel?.idempotency).toBe('non_idempotent');
    expect(cancel?.semanticDescription).toContain('A key holding no wake fails');
    expect(cancel?.semanticDescription).toContain('A second cancel of one key fails');
  });
});
