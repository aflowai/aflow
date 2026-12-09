/**
 * Plan 336 D2 and D3: the private network policy is one argument of the one
 * validation function. A listed host may resolve into `private-rfc1918` or
 * `shared-address-space`, and every other refusal holds for every host.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { lookup } from 'node:dns/promises';
import {
  DEFAULT_PRIVATE_NETWORK_POLICY,
  DnsBlockedError,
  SsrfBlockedError,
  describeRangeLabel,
  pinOperatorLoopbackUrl,
  isCloudMetadataHostname,
  isPrivateIp,
  privateNetworkPolicyFor,
  resolveAndValidateHost,
  safeFetch,
  safeFetchFor,
  safeFetchImpl,
  validateCredentialedUrl,
  validateUrl,
  unliftableRangeOf,
  type PrivateNetworkPolicy,
} from './index.js';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));

const HOST = 'mcp.corp.example';

function answers(address: string): void {
  vi.mocked(lookup).mockResolvedValue({ address, family: 4 } as never);
}

function localPolicy(hosts: string[]): PrivateNetworkPolicy {
  return privateNetworkPolicyFor({
    acknowledgment: { hosts },
    edition: 'community-local',
    deploymentHosts: [],
  });
}

function hostedPolicy(hosts: string[]): PrivateNetworkPolicy {
  return privateNetworkPolicyFor({
    acknowledgment: { hosts },
    edition: 'enterprise',
    deploymentHosts: hosts,
  });
}

async function refusal(promise: Promise<unknown>): Promise<SsrfBlockedError> {
  const outcome = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(outcome).toBeInstanceOf(SsrfBlockedError);
  return outcome as SsrfBlockedError;
}

beforeEach(() => {
  vi.mocked(lookup).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('metadata labels', () => {
  it('names the metadata addresses ahead of the blocks that contain them', () => {
    expect(isPrivateIp('169.254.169.254')).toEqual({ blocked: true, label: 'cloud-metadata' });
    expect(isPrivateIp('100.100.100.200')).toEqual({ blocked: true, label: 'cloud-metadata' });
    expect(isPrivateIp('169.254.1.1')).toEqual({ blocked: true, label: 'link-local' });
    expect(isPrivateIp('100.100.100.201')).toEqual({
      blocked: true,
      label: 'shared-address-space',
    });
  });
});

describe('unliftableRangeOf', () => {
  it('names the range a listed literal is refused under at connect', async () => {
    for (const address of ['100.100.100.200', '224.0.0.1', '198.18.0.1', '240.0.0.1']) {
      const label = unliftableRangeOf(address);
      const err = await refusal(resolveAndValidateHost(address, localPolicy([address]), 'https:'));
      expect(err, address).toMatchObject({ rangeLabel: label, remedy: 'none' });
    }
  });

  it('returns null for a liftable or public quad and for a hostname', () => {
    for (const host of ['10.0.0.5', '100.64.1.2', '192.168.1.10', '93.184.216.34', HOST]) {
      expect(unliftableRangeOf(host), host).toBeNull();
    }
  });
});

describe('metadata names', () => {
  it('recognises each name in any case and with a trailing dot', () => {
    for (const name of ['metadata', 'Metadata.Google.Internal', 'metadata.goog.']) {
      expect(isCloudMetadataHostname(name), name).toBe(true);
    }
    expect(isCloudMetadataHostname('mcp.corp.internal')).toBe(false);
  });

  it('refuses them by name before any resolution, under every policy', async () => {
    const listingThem = localPolicy(['metadata.google.internal', 'metadata', 'metadata.goog']);
    for (const policy of [DEFAULT_PRIVATE_NETWORK_POLICY, listingThem]) {
      for (const name of ['metadata', 'metadata.google.internal', 'metadata.goog']) {
        const err = await refusal(resolveAndValidateHost(name, policy));
        expect(err).toMatchObject({ rangeLabel: 'cloud-metadata', remedy: 'none' });
      }
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('refuses them through validateUrl with no policy argument', async () => {
    const err = await refusal(validateUrl('http://metadata.google.internal/computeMetadata/', []));
    expect(err.rangeLabel).toBe('cloud-metadata');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('never lets a policy carry a metadata name', () => {
    expect(localPolicy(['metadata.google.internal', HOST]).hosts).toEqual([HOST]);
  });
});

describe('listed host, private address', () => {
  const policy = localPolicy([HOST]);

  it('admits a listed name answering an RFC1918 address', async () => {
    answers('10.1.2.3');
    await expect(resolveAndValidateHost(HOST, policy, 'https:')).resolves.toEqual({
      hostname: HOST,
      ip: '10.1.2.3',
      family: 4,
    });
  });

  it('admits a listed name answering shared address space', async () => {
    answers('100.64.12.7');
    await expect(resolveAndValidateHost(HOST, policy, 'https:')).resolves.toMatchObject({
      ip: '100.64.12.7',
    });
  });

  it('matches the host exactly, ignoring case and a trailing dot', async () => {
    answers('10.1.2.3');
    await expect(
      resolveAndValidateHost('MCP.corp.example.', policy, 'https:'),
    ).resolves.toMatchObject({
      ip: '10.1.2.3',
    });
    const sub = await refusal(resolveAndValidateHost(`api.${HOST}`, policy));
    expect(sub.rangeLabel).toBe('private-rfc1918');
  });

  it('admits a listed canonical quad without resolution', async () => {
    await expect(
      resolveAndValidateHost('10.0.0.5', localPolicy(['10.0.0.5']), 'https:'),
    ).resolves.toEqual({
      hostname: '10.0.0.5',
      ip: '10.0.0.5',
      family: 4,
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('keeps every other range refused for the listed name', async () => {
    for (const [address, label] of [
      ['127.0.0.1', 'loopback'],
      ['169.254.169.254', 'cloud-metadata'],
      ['100.100.100.200', 'cloud-metadata'],
      ['169.254.10.10', 'link-local'],
      ['0.0.0.1', 'current-network'],
      ['224.0.0.1', 'multicast'],
      ['198.18.0.1', 'benchmark'],
      ['192.0.0.8', 'ietf-protocol'],
      ['240.0.0.1', 'reserved'],
    ] as const) {
      answers(address);
      const err = await refusal(resolveAndValidateHost(HOST, policy, 'https:'));
      expect(err, address).toMatchObject({ kind: 'private-ip', rangeLabel: label, remedy: 'none' });
    }
  });

  it('keeps the spelling refusals for a listed entry', async () => {
    const spelled = localPolicy(['::1', '0x0a.0.0.1']);
    expect(spelled.hosts).toEqual(['::1', '0x0a.0.0.1']);
    expect((await refusal(resolveAndValidateHost('::1', spelled, 'https:'))).rangeLabel).toBe(
      'ipv6-literal',
    );
    expect(
      (await refusal(resolveAndValidateHost('0x0a.0.0.1', spelled, 'https:'))).rangeLabel,
    ).toBe('non-canonical-numeric');
  });
});

describe('unlisted host', () => {
  it('is refused as private-rfc1918 under the same policy, naming the acknowledgment', async () => {
    answers('10.1.2.3');
    const err = await refusal(resolveAndValidateHost('other.corp.example', localPolicy([HOST])));
    expect(err).toMatchObject({
      kind: 'private-ip',
      rangeLabel: 'private-rfc1918',
      remedy: 'acknowledge_private_network',
    });
  });

  it('is refused under the default argument', async () => {
    answers('10.1.2.3');
    const err = await refusal(resolveAndValidateHost(HOST));
    expect(err).toMatchObject({ rangeLabel: 'private-rfc1918' });
  });
});

describe('privateNetworkPolicyFor', () => {
  it('lists no host without an acknowledgment, and carries loopback URLs only in the local edition', () => {
    for (const acknowledgment of [null, undefined, { hosts: [] }]) {
      expect(
        privateNetworkPolicyFor({
          acknowledgment,
          edition: 'community-local',
          deploymentHosts: [HOST],
        }),
      ).toMatchObject({
        hosts: [],
        withheld: [],
        operatorLoopback: true,
        operatorLoopbackUrls: [],
        pinnedLoopbackUrl: null,
      });
      expect(
        privateNetworkPolicyFor({
          acknowledgment,
          edition: 'enterprise',
          deploymentHosts: [HOST],
          operatorLoopbackUrls: ['http://127.0.0.1:4100/mcp'],
        }),
      ).toBe(DEFAULT_PRIVATE_NETWORK_POLICY);
    }
    expect(DEFAULT_PRIVATE_NETWORK_POLICY).toMatchObject({
      operatorLoopback: false,
      operatorLoopbackUrls: [],
      pinnedLoopbackUrl: null,
    });
    expect(
      privateNetworkPolicyFor({
        acknowledgment: { hosts: [HOST] },
        edition: 'enterprise',
        deploymentHosts: [HOST],
        operatorLoopbackUrls: ['http://127.0.0.1:4100/mcp'],
      }),
    ).toMatchObject({ operatorLoopback: false, operatorLoopbackUrls: [] });
  });

  it('keeps only loopback dotted quad URLs from the operator list, normalised', () => {
    const policy = privateNetworkPolicyFor({
      acknowledgment: null,
      edition: 'community-local',
      deploymentHosts: [],
      operatorLoopbackUrls: [
        ' http://127.0.0.1:4100/mcp#frag ',
        'http://127.0.0.1:4100/mcp',
        'http://localhost:4100/mcp',
        'https://10.1.2.3/mcp',
        'http://[::1]:4100/mcp',
        'ftp://127.0.0.1/mcp',
        'not a url',
      ],
    });
    expect(policy.operatorLoopbackUrls).toEqual(['http://127.0.0.1:4100/mcp']);
  });

  it('takes the acknowledgment as set in the local edition', () => {
    expect(
      privateNetworkPolicyFor({
        acknowledgment: { hosts: [HOST, 'MCP.Corp.Example'] },
        edition: 'community-local',
        deploymentHosts: [],
      }),
    ).toMatchObject({ hosts: [HOST], withheld: [] });
  });

  it('honours only the hosts the deployment lists in the hosted edition', () => {
    expect(
      privateNetworkPolicyFor({
        acknowledgment: { hosts: [HOST, 'auth.corp.example'] },
        edition: 'enterprise',
        deploymentHosts: ['AUTH.corp.example'],
      }),
    ).toMatchObject({ hosts: ['auth.corp.example'], withheld: [HOST] });
  });

  it('refuses a withheld host with the deployment remedy', async () => {
    const policy = privateNetworkPolicyFor({
      acknowledgment: { hosts: [HOST] },
      edition: 'enterprise',
      deploymentHosts: [],
    });
    answers('10.1.2.3');
    const err = await refusal(resolveAndValidateHost(HOST, policy));
    expect(err).toMatchObject({
      rangeLabel: 'private-rfc1918',
      remedy: 'deployment_must_list_host',
    });
    expect(err.message).toContain('does not list it');
  });
});

describe('https stays required', () => {
  const policy = localPolicy([HOST]);

  it('refuses a credentialed http URL to a listed host before any resolution', async () => {
    const err = await refusal(validateCredentialedUrl(`http://${HOST}/token`, policy));
    expect(err.kind).toBe('invalid-protocol');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('admits a credentialed https URL to a listed host', async () => {
    answers('10.1.2.3');
    await expect(validateCredentialedUrl(`https://${HOST}/token`, policy)).resolves.toMatchObject({
      resolvedHost: { ip: '10.1.2.3' },
    });
  });

  it('refuses the same https URL with no policy argument', async () => {
    answers('10.1.2.3');
    const err = await refusal(validateCredentialedUrl(`https://${HOST}/token`));
    expect(err.rangeLabel).toBe('private-rfc1918');
  });
});

describe('a listed host is reached over https only', () => {
  it('refuses the http URL with the https remedy', async () => {
    answers('10.1.2.3');
    const err = await refusal(validateUrl(`http://${HOST}/mcp`, [], localPolicy([HOST])));
    expect(err).toMatchObject({ kind: 'invalid-protocol', remedy: 'none' });
    expect(err.message).toContain(`${HOST} is on the operator's private network`);
    expect(err.message).toContain('reached over https only');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('refuses a listed host under a policy alone, with no protocol passed', async () => {
    answers('10.1.2.3');
    for (const protocol of [undefined, 'http:']) {
      const err = await refusal(resolveAndValidateHost(HOST, localPolicy([HOST]), protocol));
      expect(err, String(protocol)).toMatchObject({ kind: 'invalid-protocol', remedy: 'none' });
      expect(err.message).toContain('reached over https only');
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('admits the same URL over https', async () => {
    answers('10.1.2.3');
    await expect(
      validateUrl(`https://${HOST}/mcp`, [], localPolicy([HOST])),
    ).resolves.toMatchObject({ resolvedHost: { ip: '10.1.2.3' } });
    await expect(
      resolveAndValidateHost(HOST, localPolicy([HOST]), 'https:'),
    ).resolves.toMatchObject({ ip: '10.1.2.3' });
  });

  it('keeps http to a public host with no policy', async () => {
    answers('93.184.216.34');
    await expect(validateUrl('http://api.example.com/v1', [])).resolves.toMatchObject({
      resolvedHost: { ip: '93.184.216.34' },
    });
    await expect(resolveAndValidateHost('api.example.com')).resolves.toMatchObject({
      ip: '93.184.216.34',
    });
  });
});

describe('the transports', () => {
  function captureFetch() {
    const calls: Array<{ url: string; host: string | null }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), host: new Headers(init?.headers).get('host') });
        return Promise.resolve(new Response('ok'));
      }),
    );
    return calls;
  }

  it('safeFetch refuses http to a listed host before it dials', async () => {
    const calls = captureFetch();
    answers('10.1.2.3');
    const err = await refusal(
      safeFetch(`http://${HOST}/mcp`, { privateNetwork: localPolicy([HOST]) }),
    );
    expect(err.kind).toBe('invalid-protocol');
    expect(calls).toEqual([]);
  });

  it('safeFetchFor binds one policy, and safeFetchImpl stays on the default', async () => {
    const calls = captureFetch();
    answers('10.1.2.3');
    const bound = safeFetchFor(localPolicy([HOST]));
    await bound(`https://${HOST}/mcp`, { method: 'POST' });
    expect(calls).toEqual([{ url: `https://${HOST}/mcp`, host: null }]);

    const err = await refusal(safeFetchImpl(`https://${HOST}/mcp`));
    expect(err.rangeLabel).toBe('private-rfc1918');
    expect(calls).toHaveLength(1);
  });

  it('safeFetchFor keeps the Request and redirect refusals', async () => {
    const bound = safeFetchFor(localPolicy([HOST]));
    expect((await refusal(bound(new Request(`https://${HOST}/`)))).kind).toBe('invalid-url');
    expect((await refusal(bound(`https://${HOST}/`, { redirect: 'follow' }))).kind).toBe(
      'invalid-url',
    );
  });
});

describe('a loopback server', () => {
  const LOOPBACK_URL = 'http://127.0.0.1:4100/mcp';
  const OTHER_LISTED_URL = 'http://127.8.9.10:4200/other';
  const LISTED = [LOOPBACK_URL, OTHER_LISTED_URL];

  function localListing(urls: readonly string[], hosts: string[] = []): PrivateNetworkPolicy {
    return privateNetworkPolicyFor({
      acknowledgment: { hosts },
      edition: 'community-local',
      deploymentHosts: [],
      operatorLoopbackUrls: urls,
    });
  }

  const local = [localListing(LISTED), localListing(LISTED, [HOST])];
  const unlisted = [localListing([]), localPolicy([HOST]), localListing([OTHER_LISTED_URL])];
  const hosted = [
    DEFAULT_PRIVATE_NETWORK_POLICY,
    hostedPolicy([HOST]),
    privateNetworkPolicyFor({
      acknowledgment: { hosts: [HOST] },
      edition: 'enterprise',
      deploymentHosts: [HOST],
      operatorLoopbackUrls: LISTED,
    }),
  ];

  it('is reached at a URL the operator listed in the local edition, over http with a credential too', async () => {
    for (const policy of local) {
      for (const url of LISTED) {
        const pinned = pinOperatorLoopbackUrl(policy, url);
        expect(pinned.pinnedLoopbackUrl).toBe(url);
        expect(pinned.hosts).toEqual(policy.hosts);
        const ip = new URL(url).hostname;
        await expect(validateUrl(url, [], pinned)).resolves.toMatchObject({
          resolvedHost: { ip },
        });
        await expect(validateCredentialedUrl(url, pinned)).resolves.toMatchObject({
          resolvedHost: { ip },
        });
      }
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('is never pinned in the local edition when the operator did not list the URL', async () => {
    for (const policy of unlisted) {
      const pinned = pinOperatorLoopbackUrl(policy, LOOPBACK_URL);
      expect(pinned.pinnedLoopbackUrl).toBeNull();
      const address = await refusal(validateUrl(LOOPBACK_URL, [], pinned));
      expect(address).toMatchObject({
        kind: 'private-ip',
        rangeLabel: 'loopback',
        remedy: 'list_loopback_server_url',
      });
      const credentialed = await refusal(validateCredentialedUrl(LOOPBACK_URL, pinned));
      expect(credentialed).toMatchObject({
        kind: 'private-ip',
        rangeLabel: 'loopback',
        remedy: 'list_loopback_server_url',
      });
      const host = await refusal(resolveAndValidateHost('127.0.0.1', pinned, 'http:'));
      expect(host.rangeLabel).toBe('loopback');
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('refuses a listed URL until it is pinned, so the list alone admits nothing', async () => {
    for (const policy of local) {
      const address = await refusal(validateUrl(LOOPBACK_URL, [], policy));
      expect(address).toMatchObject({ rangeLabel: 'loopback', remedy: 'none' });
      expect(address.message).toContain('cannot help because only a managed server connect');
      const token = await refusal(validateCredentialedUrl(LOOPBACK_URL, policy));
      expect(token).toMatchObject({ rangeLabel: 'loopback', remedy: 'none' });
      expect(token.message).toContain('cannot help because only a managed server connect');
      const other = pinOperatorLoopbackUrl(policy, OTHER_LISTED_URL);
      const crossed = await refusal(validateUrl(LOOPBACK_URL, [], other));
      expect(crossed.rangeLabel).toBe('loopback');
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('admits only the pinned URL, so a discovery document, token endpoint or redirect stays refused', async () => {
    const pinned = pinOperatorLoopbackUrl(localListing([LOOPBACK_URL]), LOOPBACK_URL);
    for (const url of [
      'http://127.0.0.1:4100/.well-known/oauth-protected-resource/mcp',
      'http://127.0.0.1:4100/.well-known/oauth-authorization-server',
      'http://127.0.0.1:4100/token',
      'http://127.0.0.1:4100/mcp/elsewhere',
      'http://127.0.0.1:4200/mcp',
      'http://127.0.0.2:4100/mcp',
      'https://127.0.0.1:4100/mcp',
    ]) {
      const address = await refusal(validateUrl(url, [], pinned));
      expect(address.rangeLabel, url).toBe('loopback');
      const credentialed = await refusal(validateCredentialedUrl(url, pinned));
      expect(['invalid-protocol', 'private-ip'], url).toContain(credentialed.kind);
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('is refused in the hosted edition, which drops the list, so no URL is pinned', async () => {
    for (const policy of hosted) {
      const pinned = pinOperatorLoopbackUrl(policy, LOOPBACK_URL);
      expect(pinned).toBe(policy);
      expect(pinned.pinnedLoopbackUrl).toBeNull();
      const address = await refusal(validateUrl(LOOPBACK_URL, [], pinned));
      expect(address).toMatchObject({ kind: 'private-ip', rangeLabel: 'loopback', remedy: 'none' });
      const credentialed = await refusal(validateCredentialedUrl(LOOPBACK_URL, pinned));
      expect(credentialed.kind).toBe('invalid-protocol');
      expect(credentialed.message).toContain('credentialed request requires https (got http:)');
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('is refused by name in every edition, so a rebound name stays refused', async () => {
    answers('127.0.0.1');
    for (const policy of [...local, ...hosted]) {
      for (const url of ['http://planner.example:4100/mcp', 'http://localhost:4100/mcp']) {
        const pinned = pinOperatorLoopbackUrl(policy, url);
        expect(pinned).toBe(policy);
        const err = await refusal(validateUrl(url, [], pinned));
        expect(err.rangeLabel).toBe('loopback');
        const credentialed = await refusal(validateCredentialedUrl(url, pinned));
        expect(credentialed.kind).toBe('invalid-protocol');
      }
    }
  });

  it('keeps the https rule for a credential to any other host in the local edition', async () => {
    for (const url of [`http://${HOST}/mcp`, 'http://10.1.2.3/mcp', 'http://93.184.216.34/mcp']) {
      const policy = pinOperatorLoopbackUrl(localPolicy([HOST, '10.1.2.3']), url);
      const err = await refusal(validateCredentialedUrl(url, policy));
      expect(err.kind, url).toBe('invalid-protocol');
    }
  });

  it('is dialled at the pinned URL by the transport, and refused elsewhere on loopback', async () => {
    const calls: Array<{ url: string; host: string | null; authorization: string | null }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(input),
          host: headers.get('host'),
          authorization: headers.get('authorization'),
        });
        return Promise.resolve(new Response('ok'));
      }),
    );
    const init = { method: 'POST', headers: { Authorization: 'Bearer t' } };
    const pinned = pinOperatorLoopbackUrl(localListing([LOOPBACK_URL]), LOOPBACK_URL);
    await safeFetchFor(pinned)(LOOPBACK_URL, init);
    expect(calls).toEqual([
      { url: LOOPBACK_URL, host: '127.0.0.1:4100', authorization: 'Bearer t' },
    ]);

    const token = await refusal(safeFetchFor(pinned)('http://127.0.0.1:4100/token', init));
    expect(token.rangeLabel).toBe('loopback');
    const unpinned = await refusal(safeFetchFor(localListing([LOOPBACK_URL]))(LOOPBACK_URL, init));
    expect(unpinned.rangeLabel).toBe('loopback');
    const hostedRefusal = await refusal(
      safeFetchFor(DEFAULT_PRIVATE_NETWORK_POLICY)(LOOPBACK_URL, init),
    );
    expect(hostedRefusal.rangeLabel).toBe('loopback');
    expect(calls).toHaveLength(1);
  });
});

describe("a space's Local servers setting", () => {
  const SERVER_URL = 'http://127.0.0.1:8080/v1/items';
  const INSTALL_PORTS = [3000, 3001, 3100, 5433, 6379];
  const REMEDY_SENTENCE =
    "To let this space call servers on this machine, an operator turns on Local servers in the space's settings (Settings → Autonomy → Local servers).";

  function spacePolicy(
    edition: 'community-local' | 'enterprise',
    spaceAllowsLocalServers: boolean,
  ): PrivateNetworkPolicy {
    return privateNetworkPolicyFor({
      acknowledgment: null,
      edition,
      deploymentHosts: [],
      spaceLocalServers: { allowed: spaceAllowsLocalServers, installPorts: INSTALL_PORTS },
    });
  }

  it('admits loopback over http in the local edition when the space turned it on', async () => {
    const policy = spacePolicy('community-local', true);
    expect(await validateUrl(SERVER_URL, ['127.0.0.1'], policy)).toMatchObject({
      resolvedHost: { ip: '127.0.0.1' },
    });
    expect(lookup).not.toHaveBeenCalled();
    answers('127.0.0.1');
    expect(await validateUrl('http://localhost:8080/v1/items', [], policy)).toMatchObject({
      resolvedHost: { hostname: 'localhost', ip: '127.0.0.1' },
    });
  });

  it('refuses loopback while the setting is off and names the setting', async () => {
    const policy = spacePolicy('community-local', false);
    const address = await refusal(validateUrl(SERVER_URL, [], policy));
    expect(address).toMatchObject({
      kind: 'private-ip',
      rangeLabel: 'loopback',
      remedy: 'allow_local_servers_in_space_settings',
    });
    expect(address.message).toBe(
      `Blocked: IP 127.0.0.1 is in a private/reserved range (loopback). ${REMEDY_SENTENCE} An agent cannot turn it on.`,
    );
    expect(address.message).not.toContain('MCP_LOOPBACK_SERVER_URLS');
    answers('127.0.0.1');
    const named = await refusal(validateUrl('http://localhost:8080/', [], policy));
    expect(named.remedy).toBe('allow_local_servers_in_space_settings');
    expect(named.message).toContain(REMEDY_SENTENCE);
  });

  it('is dropped by the hosted edition, which refuses loopback and names no setting', async () => {
    for (const allowed of [true, false]) {
      const policy = spacePolicy('enterprise', allowed);
      expect(policy.localServers).toBe(false);
      const address = await refusal(validateUrl(SERVER_URL, [], policy));
      expect(address).toMatchObject({ rangeLabel: 'loopback', remedy: 'none' });
      expect(address.message).not.toContain('Local servers');
      answers('127.0.0.1');
      const named = await refusal(validateUrl('http://localhost:8080/', [], policy));
      expect(named).toMatchObject({ rangeLabel: 'loopback', remedy: 'none' });
    }
  });

  it('is not carried by a policy built without it', () => {
    expect(DEFAULT_PRIVATE_NETWORK_POLICY).toMatchObject({
      localServers: false,
      localServersSetting: false,
    });
    expect(localPolicy([HOST])).toMatchObject({ localServers: false, localServersSetting: false });
  });

  it('admits no range other than loopback', async () => {
    const policy = spacePolicy('community-local', true);
    const refused: Array<[string, string]> = [
      ['http://169.254.10.20/', 'link-local'],
      ['http://169.254.169.254/latest/meta-data', 'cloud-metadata'],
      ['http://metadata.google.internal/', 'cloud-metadata'],
      ['http://10.1.2.3/', 'private-rfc1918'],
      ['http://192.168.1.10/', 'private-rfc1918'],
      ['http://0.0.0.0:8080/', 'current-network'],
      ['http://[::1]:8080/', 'ipv6-literal'],
    ];
    for (const [url, rangeLabel] of refused) {
      expect(await refusal(validateUrl(url, [], policy))).toMatchObject({ rangeLabel });
    }
    expect(await refusal(resolveAndValidateHost('0177.0.0.1', policy, 'http:'))).toMatchObject({
      rangeLabel: 'non-canonical-numeric',
    });
    expect(lookup).not.toHaveBeenCalled();
    answers('169.254.10.20');
    expect(await refusal(validateUrl('http://printer.example/', [], policy))).toMatchObject({
      rangeLabel: 'link-local',
    });
  });

  it("refuses the install's own ports, by address and by name", async () => {
    const policy = spacePolicy('community-local', true);
    for (const port of INSTALL_PORTS) {
      const address = await refusal(validateUrl(`http://127.0.0.1:${port}/`, [], policy));
      expect(address).toMatchObject({ kind: 'private-ip', rangeLabel: 'loopback', remedy: 'none' });
      expect(address.message).toContain(
        `Port ${port} is one of this install's own services, which Local servers never opens.`,
      );
      answers('127.0.0.1');
      expect(
        await refusal(validateUrl(`http://localhost:${port}/v1/spaces`, [], policy)),
      ).toMatchObject({ rangeLabel: 'loopback', remedy: 'none' });
    }
    const redirected = pinOperatorLoopbackUrl(policy, 'http://127.0.0.1:3001/');
    expect(await refusal(validateUrl('http://127.0.0.1:3001/', [], redirected))).toMatchObject({
      rangeLabel: 'loopback',
    });
  });

  it('refuses loopback to a caller that names no port', async () => {
    const policy = spacePolicy('community-local', true);
    expect(await refusal(resolveAndValidateHost('127.0.0.1', policy, 'http:'))).toMatchObject({
      rangeLabel: 'loopback',
      remedy: 'none',
    });
    expect(await resolveAndValidateHost('127.0.0.1', policy, 'http:', false, 8080)).toMatchObject({
      ip: '127.0.0.1',
    });
  });

  it('leaves a managed connect on the operator-listed URL', async () => {
    const managed = pinOperatorLoopbackUrl(spacePolicy('community-local', false), SERVER_URL);
    expect(await refusal(validateUrl(SERVER_URL, [], managed))).toMatchObject({
      rangeLabel: 'loopback',
      remedy: 'list_loopback_server_url',
    });
  });
});

describe('DnsBlockedError', () => {
  it('carries the unresolvable kind', async () => {
    vi.mocked(lookup).mockRejectedValue(new Error('getaddrinfo ENOTFOUND mcp.corp.example'));
    const outcome = await resolveAndValidateHost(HOST).then(
      () => null,
      (err: unknown) => err,
    );
    expect(outcome).toBeInstanceOf(DnsBlockedError);
    expect(outcome).toMatchObject({ kind: 'unresolvable', hostname: HOST });
  });
});

describe('describeRangeLabel', () => {
  it('names a range in words with every block it covers', () => {
    expect(describeRangeLabel('private-rfc1918')).toBe(
      'private network address (10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16)',
    );
    expect(describeRangeLabel('shared-address-space')).toBe(
      'shared address space address (100.64.0.0/10)',
    );
    expect(describeRangeLabel('loopback')).toBe('loopback address (127.0.0.0/8)');
  });

  it('names the metadata addresses and the metadata names', () => {
    expect(describeRangeLabel('cloud-metadata')).toBe(
      'cloud metadata address (100.100.100.200, 169.254.169.254, metadata, ' +
        'metadata.google.internal or metadata.goog)',
    );
  });

  it('names an address form no block covers in words alone', () => {
    expect(describeRangeLabel('ipv6-literal')).toBe('IPv6 address');
  });

  it('names the label every refusal of a listed host carries', async () => {
    answers('100.100.100.200');
    const policy = privateNetworkPolicyFor({
      acknowledgment: { hosts: [HOST] },
      edition: 'community-local',
      deploymentHosts: [],
    });
    const err = await resolveAndValidateHost(HOST, policy, 'https:').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SsrfBlockedError);
    expect(describeRangeLabel((err as SsrfBlockedError).rangeLabel!)).toMatch(/^cloud metadata/);
  });

  it('returns an unknown label as it is', () => {
    expect(describeRangeLabel('something-new')).toBe('something-new');
  });
});
