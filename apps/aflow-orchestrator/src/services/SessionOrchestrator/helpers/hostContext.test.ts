import { describe, expect, it } from 'vitest';
import { createMemoryPayloadStore } from '@aflow/payload-store';

import { hostContextRefAfterResume, readHostContext } from './hostContext.js';

function inline(value: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
}

describe('hostContextRefAfterResume — one reply cycle', () => {
  it('starts a cycle with the message’s host context when it resumes an agent turn', () => {
    expect(
      hostContextRefAfterResume({
        targetOperation: 'ai.agent.turn',
        hostContextRef: 'inline:e30=',
      }),
    ).toEqual({ hostContextRef: 'inline:e30=' });
  });

  it('clears the last cycle’s host context when the message carries none', () => {
    const patch = hostContextRefAfterResume({
      targetOperation: 'ai.agent.turn',
      hostContextRef: undefined,
    });
    expect(patch).not.toBeNull();
    expect(patch).toHaveProperty('hostContextRef', undefined);
  });

  it('keeps the cycle’s host context through an answered approval', () => {
    expect(
      hostContextRefAfterResume({
        targetOperation: 'user.interaction.approve',
        hostContextRef: undefined,
      }),
    ).toBeNull();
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
