/**
 * Contract: an API call reaches a server on this machine only under a policy
 * that carries the space's Local servers setting turned on, and the same
 * policy judges the first request and every redirect hop.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecutorContext } from '@aflow/executor-runtime';
import { DEFAULT_WEB_PORT, stackOwnPorts } from '@aflow/lib';
import { SsrfBlockedError, privateNetworkPolicyFor } from '@aflow/network-safety';
import type { ApiCallInput, EgressPolicy } from '@aflow/schemas';
import { spacePrivateNetworkPolicy } from './spaceLoader.js';
import { spaceScopeKey, type ApiHandlerStores, type ResolvedCall } from './types.js';

vi.mock('./response.js', () => ({
  processResponse: async (
    _ctx: unknown,
    _input: unknown,
    response: Response,
    _durationMs: number,
    finalUrl: string,
  ) => ({ statusCode: response.status, finalUrl }),
}));

const { executeSingle } = await import('./execution.js');

const LOCAL_SERVER = 'http://127.0.0.1:8080/v1/items';
const PUBLIC_SERVER = 'http://93.184.216.34/v1/items';

const EGRESS: EgressPolicy = {
  allowedHosts: ['127.0.0.1', '93.184.216.34'],
  allowedMethods: ['GET'],
  maxRequestBodyBytes: 1_048_576,
  maxResponseBodyBytes: 10_485_760,
  timeoutMs: 30_000,
  maxRedirects: 5,
  allowCrossHostRedirects: true,
  retryPolicy: {
    maxRetries: 0,
    retryableStatusCodes: [],
    retryOnlyIdempotent: true,
    backoffBaseMs: 1000,
    backoffMaxMs: 30_000,
  },
};

function call(url: string): ResolvedCall {
  return { url, method: 'GET', headers: {}, body: undefined, egressPolicy: EGRESS };
}

function policy(edition: 'community-local' | 'enterprise', spaceAllowsLocalServers: boolean) {
  return privateNetworkPolicyFor({
    acknowledgment: null,
    edition,
    deploymentHosts: [],
    spaceLocalServers: { allowed: spaceAllowsLocalServers, installPorts: [] },
  });
}

const ctx = {
  job: { spaceId: 'space-1', tenantId: 'tenant-1' },
  signal: new AbortController().signal,
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
} as unknown as ExecutorContext;

const input = { timeoutMs: 30_000 } as unknown as ApiCallInput;

function stubFetch(redirectTo?: string): string[] {
  const fetched: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetched.push(url);
      return redirectTo !== undefined && fetched.length === 1
        ? new Response(null, { status: 302, headers: { location: redirectTo } })
        : new Response('ok', { status: 200 });
    }),
  );
  return fetched;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('an API call to a server on this machine', () => {
  it('is sent over http when the space allows local servers in the local edition', async () => {
    const fetched = stubFetch();
    const result = await executeSingle(ctx, input, call(LOCAL_SERVER), {
      privateNetwork: policy('community-local', true),
    });
    expect(result.statusCode).toBe(200);
    expect(fetched).toEqual([LOCAL_SERVER]);
  });

  it.each([
    ['no policy', undefined],
    ['the setting off', policy('community-local', false)],
    ['the hosted edition with the setting stored on', policy('enterprise', true)],
  ])('is refused before any request under %s', async (_label, privateNetwork) => {
    const fetched = stubFetch();
    const outcome = await executeSingle(
      ctx,
      input,
      call(LOCAL_SERVER),
      privateNetwork ? { privateNetwork } : {},
    ).catch((err: unknown) => err);
    expect(outcome).toBeInstanceOf(SsrfBlockedError);
    expect(outcome).toMatchObject({ rangeLabel: 'loopback' });
    expect(fetched).toEqual([]);
  });

  it('names the setting in the refusal an agent reads when the setting is off', async () => {
    stubFetch();
    const outcome = await executeSingle(ctx, input, call(LOCAL_SERVER), {
      privateNetwork: policy('community-local', false),
    }).catch((err: unknown) => err);
    expect((outcome as Error).message).toContain('Settings → Autonomy → Local servers');
  });

  it('judges a redirect hop under the same policy as the first request', async () => {
    const refusedHop = stubFetch(LOCAL_SERVER);
    const outcome = await executeSingle(ctx, input, call(PUBLIC_SERVER), {
      privateNetwork: policy('community-local', false),
    }).catch((err: unknown) => err);
    expect(outcome).toMatchObject({ rangeLabel: 'loopback' });
    expect(refusedHop).toEqual([PUBLIC_SERVER]);

    const followedHop = stubFetch(LOCAL_SERVER);
    const result = await executeSingle(ctx, input, call(PUBLIC_SERVER), {
      privateNetwork: policy('community-local', true),
    });
    expect(result.statusCode).toBe(200);
    expect(followedHop).toEqual([PUBLIC_SERVER, LOCAL_SERVER]);
  });
});

describe("the policy built from a space's loaded slice", () => {
  const TENANT = 'tenant-1';
  const SPACE = 'space-1';

  function stores(allowed?: boolean): ApiHandlerStores {
    const spaceLocalServersStore = new Map<string, boolean>();
    if (allowed !== undefined) spaceLocalServersStore.set(spaceScopeKey(TENANT, SPACE), allowed);
    return { spaceLocalServersStore } as unknown as ApiHandlerStores;
  }

  /**
   * The local web application's proxy forwards any request to the API with
   * the instance secret, so a call that reached it would act as the owner.
   */
  describe("with Local servers on, the install's own web proxy", () => {
    const BFF_PROXY = `http://127.0.0.1:${DEFAULT_WEB_PORT}/api/v1/spaces/${SPACE}/local-servers`;
    const OUTSIDE_SERVER = 'http://127.0.0.1:8787/v1/items';

    async function refusedBeforeAnyRequest(
      url: string,
      privateNetwork: ReturnType<typeof spacePrivateNetworkPolicy>,
    ): Promise<void> {
      const fetched = stubFetch();
      const outcome = await executeSingle(ctx, input, call(url), { privateNetwork }).catch(
        (err: unknown) => err,
      );
      expect(outcome).toBeInstanceOf(SsrfBlockedError);
      expect(outcome).toMatchObject({ rangeLabel: 'loopback', remedy: 'none' });
      expect((outcome as Error).message).toContain("this install's own services");
      expect(fetched).toEqual([]);
    }

    it('is refused on its default port while an outside server is reached', async () => {
      const privateNetwork = spacePrivateNetworkPolicy(
        stores(true),
        TENANT,
        SPACE,
        'community-local',
      );
      expect(privateNetwork.localServers).toBe(true);
      await refusedBeforeAnyRequest(BFF_PROXY, privateNetwork);

      const fetched = stubFetch();
      const result = await executeSingle(ctx, input, call(OUTSIDE_SERVER), { privateNetwork });
      expect(result.statusCode).toBe(200);
      expect(fetched).toEqual([OUTSIDE_SERVER]);
    });

    it('is refused on the port the environment moved it to', async () => {
      const movedWeb = 'http://127.0.0.1:50511/api/v1/spaces';
      const installPorts = [...stackOwnPorts({ WEB_BASE_URL: 'http://localhost:50511' }).keys()];
      await refusedBeforeAnyRequest(
        movedWeb,
        spacePrivateNetworkPolicy(stores(true), TENANT, SPACE, 'community-local', installPorts),
      );
    });

    it('is refused as a redirect hop from a public server', async () => {
      const privateNetwork = spacePrivateNetworkPolicy(
        stores(true),
        TENANT,
        SPACE,
        'community-local',
      );
      const fetched = stubFetch(BFF_PROXY);
      const outcome = await executeSingle(ctx, input, call(PUBLIC_SERVER), {
        privateNetwork,
      }).catch((err: unknown) => err);
      expect(outcome).toMatchObject({ rangeLabel: 'loopback', remedy: 'none' });
      expect(fetched).toEqual([PUBLIC_SERVER]);
    });
  });

  it('admits loopback only for a space that turned the setting on, in the local edition', () => {
    expect(spacePrivateNetworkPolicy(stores(true), TENANT, SPACE, 'community-local')).toMatchObject(
      { localServers: true },
    );
    for (const policyOf of [
      spacePrivateNetworkPolicy(stores(false), TENANT, SPACE, 'community-local'),
      spacePrivateNetworkPolicy(stores(), TENANT, SPACE, 'community-local'),
      spacePrivateNetworkPolicy(stores(true), TENANT, 'another-space', 'community-local'),
      spacePrivateNetworkPolicy(stores(true), TENANT, undefined, 'community-local'),
      spacePrivateNetworkPolicy(stores(true), TENANT, SPACE, 'enterprise'),
    ]) {
      expect(policyOf.localServers).toBe(false);
    }
  });
});
