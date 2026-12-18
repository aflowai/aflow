import { describe, expect, it } from 'vitest';

import { platformRoleLabel } from './agentTarget.js';

describe('platformRoleLabel', () => {
  it('labels a platform role as a chat shows it, whatever its flow is named', () => {
    expect(platformRoleLabel('cybernetic-helmsman')).toBe('Helmsman');
    expect(platformRoleLabel('helmsman')).toBe('Helmsman');
    expect(platformRoleLabel('cybernetic-navigator')).toBe('Navigator');
  });

  it('labels an empty role as empty', () => {
    expect(platformRoleLabel('')).toBe('');
  });
});
