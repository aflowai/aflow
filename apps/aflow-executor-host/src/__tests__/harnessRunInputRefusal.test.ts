import { describe, expect, it } from 'vitest';
import { HostHarnessRunInputSchema } from '@aflow/schemas';
import { harnessRunInputRefusal } from '../handlers/harnessHandlers.js';

function refusalOf(input: unknown): string {
  const parsed = HostHarnessRunInputSchema.safeParse(input);
  if (parsed.success) throw new Error('the input was accepted');
  return harnessRunInputRefusal(parsed.error);
}

describe('a refused host.harness.run names what it lacks', () => {
  it('names both bindingId and task, with what each holds, when neither is sent', () => {
    const message = refusalOf({ harness: 'claude' });
    expect(message).toContain('Invalid input for host.harness.run:');
    expect(message).toMatch(/- bindingId: Required\. It takes text\. Id of the host binding/);
    expect(message).toMatch(/- task: Required\. It takes text\. What the harness should do/);
  });

  it('names only the field that is missing', () => {
    const message = refusalOf({ bindingId: 'hb_x' });
    expect(message).toContain('- task: Required.');
    expect(message).not.toContain('bindingId');
  });
});
