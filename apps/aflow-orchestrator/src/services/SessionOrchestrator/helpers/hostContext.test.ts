import { describe, expect, it } from 'vitest';
import { createMemoryPayloadStore } from '@aflow/payload-store';

import { hostContextRefAfterResume, readHostContext } from './hostContext.js';

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

describe('hostContextRefAfterResume — one reply cycle', () => {
  const runId = 'run-1';

  it('starts a cycle with the message’s host context', () => {
    expect(
      hostContextRefAfterResume({
        startsReplyCycle: true,
        currentRef: 'inline:last-cycle',
        carriedRef: 'inline:e30=',
        runId,
      }),
    ).toEqual({ hostContextRef: 'inline:e30=' });
  });

  it('clears the last cycle’s host context when the message carries none', () => {
    const patch = hostContextRefAfterResume({
      startsReplyCycle: true,
      currentRef: 'inline:last-cycle',
      carriedRef: undefined,
      runId,
    });
    expect(patch).toHaveProperty('hostContextRef', undefined);
  });

  it('keeps the cycle’s host context through an answered approval', () => {
    expect(
      hostContextRefAfterResume({
        startsReplyCycle: false,
        currentRef: 'inline:this-cycle',
        carriedRef: undefined,
        runId,
      }),
    ).toEqual({ hostContextRef: 'inline:this-cycle' });
  });

  it('ignores a host context that arrives mid-cycle, so the cycle’s frame stays fixed', () => {
    expect(
      hostContextRefAfterResume({
        startsReplyCycle: false,
        currentRef: 'inline:this-cycle',
        carriedRef: 'inline:moved-camera',
        runId,
      }),
    ).toEqual({ hostContextRef: 'inline:this-cycle' });
  });
});

describe('readHostContext', () => {
  const payloadStore = createMemoryPayloadStore();

  it('reads the host context a ref holds', async () => {
    const view = { view: { mode: 'plan' } };
    await expect(readHostContext(payloadStore, inline(view))).resolves.toEqual(view);
  });

  it('reads none when the session holds no ref', async () => {
    await expect(readHostContext(payloadStore, undefined)).resolves.toBeUndefined();
  });

  it('reads none from a ref that holds no host context', async () => {
    await expect(readHostContext(payloadStore, inline(['wall-17']))).resolves.toBeUndefined();
  });
});
