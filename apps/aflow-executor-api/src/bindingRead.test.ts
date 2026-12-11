import { beforeEach, expect, it, vi } from 'vitest';
import type { PayloadStore } from '@aflow/payload-store';
import { successWithData, type ExecutorContext } from '@aflow/executor-runtime';
import type { PayloadRef } from '@aflow/schemas';
import type { Redis } from '@aflow/redis';
import type { Database } from '@aflow/database';
const { resolve, simulate, live } = vi.hoisted(() => ({
  resolve: vi.fn(),
  simulate: vi.fn(),
  live: vi.fn(),
}));
vi.mock('./handlers/api/resolution.js', () => ({ resolveCall: resolve }));
vi.mock('./handlers/api/simulation/execute.js', () => ({
  executeSimulatedCall: simulate,
  toSimulatedFetchResponse: (answer: { body: unknown; status: number }) =>
    new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    }),
}));
vi.mock('./handlers/api/execution.js', () => ({ executeWithRetry: live, fetchWithRetry: live }));
vi.mock('./handlers/api/writeApprovalGate.js', async (original) => ({
  ...(await original<typeof import('./handlers/api/writeApprovalGate.js')>()),
  enforceWriteApprovalGate: vi.fn(),
}));
import { readBindingEndpoint } from './bindingRead.js';

const data = new Map<string, unknown>();
const deps = {
  db: {} as Database,
  redis: {} as Redis,
  payloadStore: {
    store: async ({ data: value }: { data: unknown }) => {
      const key = `inline:${String(data.size)}`;
      data.set(key, value);
      return key;
    },
    retrieve: async (ref: string) => data.get(ref),
  } as unknown as PayloadStore,
  tenantId: '00000000-0000-4000-8000-000000000001',
  spaceId: '00000000-0000-4000-8000-000000000002',
  runId: '00000000-0000-4000-8000-000000000003',
  credentialOwnerId: 'operator',
};
beforeEach(() => {
  vi.clearAllMocks();
  data.clear();
});

it('refuses a simulated merged answer as attestation', async () => {
  resolve.mockResolvedValue({
    apiId: 'github',
    endpointId: 'getPullRequest',
    method: 'GET',
    url: 'https://api.github.com/repos/owner/repo/pulls/1',
    headers: {},
    simulation: { bindingId: 'github', simulationId: 'world', apiId: 'github' },
  });
  simulate.mockResolvedValue({ status: 200, body: { merged: true }, rung: 'code' });
  await expect(
    readBindingEndpoint(deps, 'github', 'getPullRequest', { pull_number: '1' }),
  ).rejects.toThrow('attestation request failed');
  expect(simulate).toHaveBeenCalledOnce();
  expect(resolve.mock.calls[0]?.[2]?.job.credentialOwnerId).toBe('operator');
  expect(live).not.toHaveBeenCalled();
});

it('uses the API executor egress path for a live merge read', async () => {
  resolve.mockResolvedValue({
    apiId: 'github',
    endpointId: 'getPullRequest',
    method: 'GET',
    url: 'https://api.github.com/repos/owner/repo/pulls/1',
    headers: {},
    egressPolicy: {},
  });
  live.mockRejectedValue(new Error('Binding egress refused the read'));
  await expect(readBindingEndpoint(deps, 'github', 'getPullRequest', {})).rejects.toThrow(
    'could not attest',
  );
  expect(live).toHaveBeenCalledOnce();
  expect(simulate).not.toHaveBeenCalled();
});

it.each(['http', 'simulated', 'fulfilled', undefined])(
  'accepts only a live response backend (%s)',
  async (backend) => {
    resolve.mockResolvedValue({
      apiId: 'github',
      endpointId: 'getPullRequest',
      method: 'GET',
      url: 'https://api.github.com/repos/owner/repo/pulls/1',
      headers: {},
      egressPolicy: {},
    });
    live.mockImplementation(async (ctx) =>
      successWithData(ctx, {
        statusCode: 200,
        backend,
        data: { merged: true },
      }),
    );
    const read = readBindingEndpoint(deps, 'github', 'getPullRequest', {});
    if (backend === 'http') await expect(read).resolves.toEqual({ merged: true });
    else await expect(read).rejects.toThrow('attestation request failed');
  },
);

it('throws on GitHub 5xx so a later wake can retry', async () => {
  resolve.mockResolvedValue({
    apiId: 'github',
    endpointId: 'getPullRequest',
    method: 'GET',
    url: 'https://api.github.com/repos/owner/repo/pulls/1',
    headers: {},
    egressPolicy: {},
  });
  live.mockImplementation(async (ctx) =>
    successWithData(ctx, {
      statusCode: 503,
      backend: 'http',
      data: { message: 'Unavailable' },
    }),
  );
  await expect(readBindingEndpoint(deps, 'github', 'getPullRequest', {})).rejects.toThrow();
});

it('answers payload reads and existence for its own input alone', async () => {
  resolve.mockRejectedValue(new Error('stop after the context is built'));
  await expect(readBindingEndpoint(deps, 'github', 'getPullRequest', {})).rejects.toThrow();
  const ctx = resolve.mock.calls[0]?.[2] as ExecutorContext;
  const other = 'gs://payload-bucket/other.json' as PayloadRef;
  await expect(ctx.readPayload(ctx.job.inputRef)).resolves.toMatchObject({
    apiId: 'github',
    endpointId: 'getPullRequest',
  });
  await expect(ctx.payloadExists(ctx.job.inputRef)).resolves.toBe(true);
  await expect(ctx.readPayload(other)).rejects.toThrow('No payload');
  await expect(ctx.payloadExists(other)).resolves.toBe(false);
});
