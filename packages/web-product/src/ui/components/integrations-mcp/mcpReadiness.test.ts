/**
 * The card reads a binding's unreachable mark as its readiness, below the
 * operator's own states, and reads a binding with no mark as connected.
 */
import { describe, expect, it } from 'vitest';
import { getMcpReadiness } from './mcpReadiness.js';
import type { McpServerBindingSummary } from './use-mcp-integrations.js';

const BINDING: McpServerBindingSummary = {
  bindingId: 'planner-default',
  serverId: 'planner',
  name: 'Planner default',
  description: null,
  scope: {},
  authType: 'none',
  auth: {},
  credentialKeys: [],
  connectionPolicy: {},
  subscribeListChanged: false,
  samplingPolicy: 'off',
  pinnedOrigin: 'https://10.1.2.3',
  cachedToolCount: 4,
  cachedToolsAt: null,
  cachedToolNames: null,
  sessionMetadata: null,
  enabled: true,
  unreachable: null,
  createdAt: '2026-12-16T08:00:00.000Z',
  updatedAt: '2026-12-16T08:00:00.000Z',
};

const MARK = {
  cause: 'connection_refused' as const,
  detail: 'fetch failed: connect ECONNREFUSED 10.1.2.3:443',
  at: '2026-12-16T09:00:00.000Z',
};

describe('getMcpReadiness', () => {
  it('reads a marked binding as unreachable', () => {
    expect(getMcpReadiness({ ...BINDING, unreachable: MARK }, new Map())).toBe('unreachable');
  });

  it('reads a binding with no mark as connected', () => {
    expect(getMcpReadiness(BINDING, new Map())).toBe('connected');
  });

  it('keeps a paused binding paused whatever its mark', () => {
    expect(getMcpReadiness({ ...BINDING, enabled: false, unreachable: MARK }, new Map())).toBe(
      'paused',
    );
  });
});
