/**
 * Contract (`docs/dev/harness-integration-bridge.md` §3.6 and §11 P0): the
 * window a bridged call is held is configurable, and a value nobody chose
 * holds the conservative default. `aflow_call_wait` waits no longer than it.
 */
import { describe, expect, it } from 'vitest';

import {
  BRIDGE_CALL_HOLD_MS_DEFAULT,
  BRIDGE_CALL_HOLD_MS_MAX,
  BRIDGE_CALL_HOLD_MS_MIN,
  harnessBridgeCallWaitInputSchema,
  resolveBridgeCallHoldMs,
} from '../runtime/harnessBridge.js';

describe('the bridge hold window', () => {
  it('holds the default when nothing is set', () => {
    expect(resolveBridgeCallHoldMs(undefined)).toBe(BRIDGE_CALL_HOLD_MS_DEFAULT);
    expect(resolveBridgeCallHoldMs('  ')).toBe(BRIDGE_CALL_HOLD_MS_DEFAULT);
  });

  it('takes a whole number of milliseconds inside the bounds', () => {
    expect(resolveBridgeCallHoldMs('20000')).toBe(20_000);
    expect(resolveBridgeCallHoldMs(String(BRIDGE_CALL_HOLD_MS_MIN))).toBe(BRIDGE_CALL_HOLD_MS_MIN);
    expect(resolveBridgeCallHoldMs(String(BRIDGE_CALL_HOLD_MS_MAX))).toBe(BRIDGE_CALL_HOLD_MS_MAX);
  });

  it.each(['abc', '1.5', '0', '-1000', String(BRIDGE_CALL_HOLD_MS_MAX + 1)])(
    'holds the default for %s',
    (raw) => {
      expect(resolveBridgeCallHoldMs(raw)).toBe(BRIDGE_CALL_HOLD_MS_DEFAULT);
    },
  );

  it('keeps the default below a minute until P0 measures each profile', () => {
    expect(BRIDGE_CALL_HOLD_MS_DEFAULT).toBeLessThan(60_000);
  });

  it('bounds aflow_call_wait by the window', () => {
    const wait = harnessBridgeCallWaitInputSchema(20_000);
    expect(wait.safeParse({ callId: 'hbc_readaccount1', waitSeconds: 20 }).success).toBe(true);
    expect(wait.safeParse({ callId: 'hbc_readaccount1', waitSeconds: 21 }).success).toBe(false);
    expect(wait.safeParse({ callId: 'not-a-call' }).success).toBe(false);
  });
});
