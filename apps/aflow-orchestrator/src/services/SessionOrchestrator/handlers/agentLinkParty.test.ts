/**
 * The names an agent link carries (Plan 351 P7). The asking agent takes the
 * name its own chat shows, and the step that asks names the answering agent
 * with its space, read from the link's rows and never from the half's id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const TENANT = 'tenant-1';
const TRADING_JOE = '11111111-1111-4111-8111-111111111111';
const FULL_CIRCLE = '22222222-2222-4222-8222-222222222222';
const HALF = 'd78d6006-a7f1-4bcb-83cf-4f34e7b154e5';

const link = vi.hoisted(() => ({ pair: null as unknown, fail: false }));

vi.mock('@aflow/database', async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getDatabase: () => ({}),
  readAgentLinkPair: vi.fn(() =>
    link.fail ? Promise.reject(new Error('db down')) : Promise.resolve(link.pair),
  ),
  loadAgentTargetDefinition: vi.fn(() =>
    Promise.resolve({ version: '3', definition: { metadata: { name: 'Analyst' } } }),
  ),
}));

const { AGENT_LINK_STEP_FALLBACK_NAME, agentLinkStepName, askingAgentName } =
  await import('./agentLinkParty.js');

function space(id: string, name: string, target: Record<string, unknown> = {}) {
  return {
    id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    defaultTargetKind: 'platform-role',
    defaultTargetSystemRole: 'helmsman',
    defaultTargetAgentId: null,
    ...target,
  };
}

function setPair(holder: ReturnType<typeof space>, peer: ReturnType<typeof space>): void {
  link.pair = { half: { id: HALF, spaceId: holder.id }, peerHalf: null, holder, peer };
}

beforeEach(() => {
  link.fail = false;
  setPair(space(TRADING_JOE, 'Trading Joe'), space(FULL_CIRCLE, 'Full Circle'));
});

describe('askingAgentName', () => {
  it('names a platform role by its role label, not its flow name', () => {
    expect(
      askingAgentName({ kind: 'platform-role', systemRole: 'helmsman' }, 'Workspace Agent'),
    ).toBe('Helmsman');
    expect(
      askingAgentName(
        { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
        'Workspace Agent',
      ),
    ).toBe('Helmsman');
  });

  it('names a custom agent by the name of its flow', () => {
    expect(askingAgentName({ kind: 'custom-agent', agentId: 'a-1' } as never, 'Analyst')).toBe(
      'Analyst',
    );
    expect(askingAgentName(undefined, '')).toBe('agent');
  });
});

describe('agentLinkStepName', () => {
  it('names the answering agent with its space for a link to another space', async () => {
    const name = await agentLinkStepName(TENANT, HALF);

    expect(name).toBe('↪ Helmsman · Full Circle');
    expect(name).not.toContain(HALF);
    expect(name).not.toContain('agent:');
    expect(name).not.toContain('Workspace Agent');
  });

  it("names a peer's custom agent by its own name", async () => {
    setPair(
      space(TRADING_JOE, 'Trading Joe'),
      space(FULL_CIRCLE, 'Full Circle', {
        defaultTargetKind: 'custom-agent',
        defaultTargetAgentId: 'agent-9',
      }),
    );

    expect(await agentLinkStepName(TENANT, HALF)).toBe('↪ Analyst · Full Circle');
  });

  it('names the bare agent when the peer is the asking space', async () => {
    setPair(space(TRADING_JOE, 'Trading Joe'), space(TRADING_JOE, 'Trading Joe'));

    expect(await agentLinkStepName(TENANT, HALF)).toBe('↪ Helmsman');
  });

  it('never falls back to the raw id when the link cannot be read', async () => {
    link.pair = null;
    expect(await agentLinkStepName(TENANT, HALF)).toBe(AGENT_LINK_STEP_FALLBACK_NAME);

    link.fail = true;
    const name = await agentLinkStepName(TENANT, HALF);
    expect(name).toBe(AGENT_LINK_STEP_FALLBACK_NAME);
    expect(name).not.toContain(HALF);
  });
});
