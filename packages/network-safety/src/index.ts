/**
 * SSRF / egress guardrails for credential-bearing outbound requests.
 *
 * Non-negotiable runtime checks:
 * - Block private network ranges (RFC 1918, link-local, metadata IPs)
 * - DNS rebinding defense: resolve host → verify IP not private
 * - Allowlist-based host filtering
 * - Method restrictions
 * - Redirect safety (no cross-host by default)
 */
import { lookup } from 'node:dns/promises';
import { isIPv4, isIPv6 } from 'node:net';
import { URL } from 'node:url';

// ============================================================================
// Private / Reserved IP Ranges
// ============================================================================

/**
 * Every label a refusal can carry: the blocked ranges, and the address forms
 * refused before any range is read.
 */
export type RangeLabel =
  | 'current-network'
  | 'private-rfc1918'
  | 'cloud-metadata'
  | 'shared-address-space'
  | 'loopback'
  | 'link-local'
  | 'ietf-protocol'
  | 'benchmark'
  | 'multicast'
  | 'reserved'
  | 'broadcast'
  | 'ipv6-literal'
  | 'non-canonical-numeric'
  | 'unrecognized-address-form';

const BLOCKED_CIDRS: Array<{ prefix: bigint; mask: bigint; label: RangeLabel; block: string }> =
  buildBlockedCidrs();

function buildBlockedCidrs() {
  function cidr(addr: string, bits: number, label: RangeLabel) {
    const parts = addr.split('.').map(Number);
    const ip =
      (BigInt(parts[0]!) << 24n) |
      (BigInt(parts[1]!) << 16n) |
      (BigInt(parts[2]!) << 8n) |
      BigInt(parts[3]!);
    const mask = bits === 0 ? 0n : ((1n << 32n) - 1n) << BigInt(32 - bits);
    return {
      prefix: ip & mask,
      mask,
      label,
      block: bits === 32 ? addr : `${addr}/${String(bits)}`,
    };
  }

  return [
    cidr('0.0.0.0', 8, 'current-network'),
    cidr('10.0.0.0', 8, 'private-rfc1918'),
    // The first match names the range, so a metadata address precedes the
    // block that contains it. A private network policy lifts shared address
    // space for a listed host, and this label is what keeps the address refused.
    cidr('100.100.100.200', 32, 'cloud-metadata'),
    cidr('100.64.0.0', 10, 'shared-address-space'),
    cidr('127.0.0.0', 8, 'loopback'),
    cidr('169.254.169.254', 32, 'cloud-metadata'),
    cidr('169.254.0.0', 16, 'link-local'),
    cidr('172.16.0.0', 12, 'private-rfc1918'),
    cidr('192.0.0.0', 24, 'ietf-protocol'),
    cidr('192.168.0.0', 16, 'private-rfc1918'),
    cidr('198.18.0.0', 15, 'benchmark'),
    cidr('224.0.0.0', 4, 'multicast'),
    cidr('240.0.0.0', 4, 'reserved'),
    cidr('255.255.255.255', 32, 'broadcast'),
  ];
}

const RANGE_WORDS: Readonly<Record<RangeLabel, string>> = {
  'current-network': 'current network address',
  'private-rfc1918': 'private network address',
  'cloud-metadata': 'cloud metadata address',
  'shared-address-space': 'shared address space address',
  loopback: 'loopback address',
  'link-local': 'link-local address',
  'ietf-protocol': 'IETF protocol address',
  benchmark: 'benchmarking address',
  multicast: 'multicast address',
  reserved: 'reserved address',
  broadcast: 'broadcast address',
  'ipv6-literal': 'IPv6 address',
  'non-canonical-numeric': 'numeric address not written as a dotted quad',
  'unrecognized-address-form': 'address in a form this guard cannot read',
};

function isRangeLabel(label: string): label is RangeLabel {
  return Object.prototype.hasOwnProperty.call(RANGE_WORDS, label);
}

/**
 * A refusal's range in words, with the blocks it covers, as a person reads it:
 * `private network address (10.0.0.0/8, 172.16.0.0/12 or 192.168.0.0/16)`. An
 * unknown label comes back as it is.
 */
export function describeRangeLabel(label: string): string {
  if (!isRangeLabel(label)) return label;
  const blocks = BLOCKED_CIDRS.filter((c) => c.label === label).map((c) => c.block);
  if (label === 'cloud-metadata') blocks.push(...CLOUD_METADATA_HOSTNAMES);
  if (blocks.length === 0) return RANGE_WORDS[label];
  const last = blocks[blocks.length - 1]!;
  const listed = blocks.length === 1 ? last : `${blocks.slice(0, -1).join(', ')} or ${last}`;
  return `${RANGE_WORDS[label]} (${listed})`;
}

/**
 * Only the canonical dotted quad, and `isIPv4` is the single authority on what
 * that means — a second hand-written notion of "looks like an IP" is how the
 * two drift apart.
 *
 * The parse must not be more permissive than the resolver every caller
 * ultimately reaches. `Number('0177')` is 177, while `getaddrinfo` reads the
 * same text as octal 127: a lenient parse range-checks a different address
 * than the one that gets dialled, so `0177.0.0.1` clears a loopback check and
 * then connects to loopback.
 */
function canonicalIpv4ToBigInt(ip: string): bigint | null {
  if (!isIPv4(ip)) return null;
  let result = 0n;
  for (const part of ip.split('.')) {
    result = (result << 8n) | BigInt(Number(part));
  }
  return result;
}

export function isPrivateIp(ip: string): { blocked: boolean; label?: string } {
  const numeric = canonicalIpv4ToBigInt(ip);
  if (numeric === null) {
    // Fail closed. BLOCKED_CIDRS is IPv4 and resolution is pinned to family 4,
    // so this function has no meaningful coverage of any other address form —
    // an IPv6 literal, a non-canonical quad, a bare integer. Returning "not
    // private" for input it cannot evaluate reports absence of knowledge as
    // absence of risk, which is the only way this guard can be wrong in the
    // dangerous direction.
    return { blocked: true, label: 'unrecognized-address-form' };
  }

  for (const cidr of BLOCKED_CIDRS) {
    if ((numeric & cidr.mask) === cidr.prefix) {
      return { blocked: true, label: cidr.label };
    }
  }
  return { blocked: false };
}

// ============================================================================
// DNS Resolution with Rebinding Defense
// ============================================================================

/** `URL.hostname` renders an IPv6 host bracketed; `net.isIPv6` does not accept that form. */
function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/**
 * One component of an `inet_aton`-style numeric address: decimal, octal via a
 * leading zero, or hex via `0x`.
 */
const NUMERIC_ADDRESS_PART = /^(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/;

/**
 * Whether the text is an attempt to write an address numerically, in any of
 * the spellings `inet_aton` accepts — including the short forms (`127.1`) and
 * the bare 32-bit integer.
 *
 * Used to refuse such spellings rather than resolve them, because resolvers do
 * not agree on what they mean: glibc reads `0177.0.0.1` as octal 127.0.0.1,
 * macOS reads it as 177.0.0.1. Delegating the interpretation would make this
 * guard's verdict depend on the libc underneath it — safe on the machine the
 * tests run on, and something else in production. No legitimate DNS name has
 * this shape, so there is nothing to lose by refusing it.
 */
function looksLikeNumericAddress(hostname: string): boolean {
  const parts = hostname.split('.');
  return parts.length <= 4 && parts.every((part) => NUMERIC_ADDRESS_PART.test(part));
}

export interface ResolvedHost {
  hostname: string;
  ip: string;
  family: 4 | 6;
}

// ============================================================================
// Private Network Policy (Plan 336 D2, D3)
// ============================================================================

/**
 * Cloud metadata services reached by name. Refused before resolution for every
 * caller and under every policy, so a resolver that answers them with an
 * address no range covers still reaches nothing.
 */
export const CLOUD_METADATA_HOSTNAMES: readonly string[] = Object.freeze([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

/** The only ranges a policy lifts. Every other label stays refused for every host. */
const LIFTABLE_RANGE_LABELS: ReadonlySet<string> = new Set([
  'private-rfc1918',
  'shared-address-space',
]);

/** Lowercased, without the trailing dot that names the same host. */
function normalizeHostname(hostname: string): string {
  const lowered = hostname.trim().toLowerCase();
  return lowered.endsWith('.') ? lowered.slice(0, -1) : lowered;
}

export function isCloudMetadataHostname(hostname: string): boolean {
  return CLOUD_METADATA_HOSTNAMES.includes(normalizeHostname(hostname));
}

/**
 * The range label of a canonical dotted quad that no policy lifts, or `null`
 * for a public address, a liftable one, or anything that is not a dotted quad.
 * The label is the one a connect refusal names.
 */
export function unliftableRangeOf(host: string): string | null {
  const address = normalizeHostname(host);
  if (!isIPv4(address)) return null;
  const { label } = isPrivateIp(address);
  return label !== undefined && !LIFTABLE_RANGE_LABELS.has(label) ? label : null;
}

declare const privateNetworkPolicyBrand: unique symbol;

/**
 * Which hosts may resolve into a private range. Built only by
 * `privateNetworkPolicyFor`, so a caller passes a value and never decides
 * reachability itself.
 */
export interface PrivateNetworkPolicy {
  readonly [privateNetworkPolicyBrand]: true;
  /** Hosts admitted to `private-rfc1918` and `shared-address-space` addresses. */
  readonly hosts: readonly string[];
  /** Hosts acknowledged by the operator that the deployment does not list. */
  readonly withheld: readonly string[];
  /**
   * Whether this is a local edition policy, where the operator may list
   * loopback server URLs. It picks the remedy a loopback refusal names. On its
   * own it admits nothing.
   */
  readonly operatorLoopback: boolean;
  /**
   * The exact loopback server URLs the operator listed in the process
   * environment (`MCP_LOOPBACK_SERVER_URLS`). Only a local edition policy
   * carries any. No stored row and no agent write reaches this list.
   */
  readonly operatorLoopbackUrls: readonly string[];
  /**
   * The one loopback URL this policy reaches, pinned by
   * `pinOperatorLoopbackUrl`, or `null`. `privateNetworkPolicyFor` never sets it.
   */
  readonly pinnedLoopbackUrl: string | null;
  readonly managedServerUrl: string | null;
  /**
   * Whether a call under this policy may reach loopback (127.0.0.0/8), by
   * address or by a name that resolves there. The space's Local servers
   * setting, honoured only in the local edition.
   */
  readonly localServers: boolean;
  /**
   * Whether the space's Local servers setting governs calls under this policy.
   * It picks the remedy a loopback refusal names. On its own it admits nothing.
   */
  readonly localServersSetting: boolean;
  /**
   * The loopback ports the install's own listeners may serve on: the web
   * application, the API, the MCP server, Redis and Postgres. Local servers
   * never opens one of them, because each acts with the owner's authority.
   */
  readonly installPorts: readonly number[];
}

function brandPolicy(
  hosts: readonly string[],
  withheld: readonly string[],
  operatorLoopbackUrls: readonly string[] | null,
  pinnedLoopbackUrl: string | null = null,
  managedServerUrl: string | null = null,
  localServers: boolean | null = null,
  installPorts: readonly number[] = [],
): PrivateNetworkPolicy {
  return Object.freeze({
    localServers: localServers === true,
    localServersSetting: localServers !== null,
    installPorts: Object.freeze([...new Set(installPorts)]),
    hosts: Object.freeze([...hosts]),
    withheld: Object.freeze([...withheld]),
    operatorLoopback: operatorLoopbackUrls !== null,
    operatorLoopbackUrls: Object.freeze([...(operatorLoopbackUrls ?? [])]),
    pinnedLoopbackUrl,
    managedServerUrl,
  }) as unknown as PrivateNetworkPolicy;
}

/** The empty policy. It refuses exactly what the guard refused before policies existed. */
export const DEFAULT_PRIVATE_NETWORK_POLICY: PrivateNetworkPolicy = brandPolicy([], [], null);

export type PrivateNetworkEdition = 'community-local' | 'enterprise';

export interface PrivateNetworkPolicyInput {
  /** The operator's stored acknowledgment, or nothing when none is set. */
  acknowledgment: { readonly hosts: readonly string[] } | null | undefined;
  edition: PrivateNetworkEdition;
  /** The hosts whoever runs the deployment listed. Read only in `enterprise`. */
  deploymentHosts: readonly string[];
  /**
   * The loopback server URLs the operator listed in the process environment.
   * Read only in `community-local`. Never pass a value a stored row or a
   * request carries, because an agent can write those.
   */
  operatorLoopbackUrls?: readonly string[];
  /**
   * The space's stored Local servers setting, passed only by a caller whose
   * calls that setting governs. Read only in `community-local`. No agent
   * operation writes the setting, which is what lets a stored value open
   * loopback when an agent can write the URL being called.
   */
  spaceLocalServers?: SpaceLocalServersInput;
}

export interface SpaceLocalServersInput {
  /** The space's stored setting. */
  readonly allowed: boolean;
  /**
   * Every port the install's own listeners may serve on here. The setting
   * never opens these, because the web application's proxy, the API and the
   * MCP server each act with the owner's authority. Required beside the
   * setting, so no caller opens loopback without naming them.
   */
  readonly installPorts: readonly number[];
}

/**
 * The one function that builds a policy. The local edition honours the
 * acknowledgment as set, because its operator runs the deployment. The hosted
 * edition honours a host only when the deployment also lists it, because there
 * a private address may be the platform's own network. Only a local edition
 * policy carries the operator's loopback URLs or the space's Local servers
 * setting. The hosted edition drops both, because there loopback is the
 * platform's own processes.
 */
export function privateNetworkPolicyFor(input: PrivateNetworkPolicyInput): PrivateNetworkPolicy {
  const acknowledged = [
    ...new Set((input.acknowledgment?.hosts ?? []).map(normalizeHostname)),
  ].filter((host) => host !== '' && !isCloudMetadataHostname(host));
  if (input.edition === 'community-local') {
    const loopbackUrls = (input.operatorLoopbackUrls ?? [])
      .map(loopbackUrlOf)
      .filter((url): url is string => url !== null);
    return brandPolicy(
      acknowledged,
      [],
      [...new Set(loopbackUrls)],
      null,
      null,
      input.spaceLocalServers?.allowed ?? null,
      input.spaceLocalServers?.installPorts ?? [],
    );
  }
  if (acknowledged.length === 0) return DEFAULT_PRIVATE_NETWORK_POLICY;
  const listed = new Set(input.deploymentHosts.map(normalizeHostname));
  return brandPolicy(
    acknowledged.filter((host) => listed.has(host)),
    acknowledged.filter((host) => !listed.has(host)),
    null,
  );
}

/**
 * The policy for one managed connect to `serverUrl`. When the operator listed
 * that exact loopback URL (`operatorLoopbackUrls`, local edition only), the
 * result pins it. `validateUrl` then admits that URL alone, over http and with
 * a credential too. An unlisted loopback URL is recorded only to select the
 * managed connect's refusal remedy, and grants no reach.
 *
 * Who wrote `serverUrl` decides nothing. An agent can write a definition's
 * URL, so the grant is the operator's list, which no agent write reaches. A
 * loopback URL the list does not name is never pinned.
 *
 * Keep the result to the requests that dial that URL. A URL that arrives at
 * runtime (an OAuth discovery document, a token endpoint, a redirect, any
 * server-supplied value) is checked under a policy without the pin, so it
 * never reaches loopback. A same-origin redirect is refused too, because the
 * pin is the whole URL.
 */
export function pinOperatorLoopbackUrl(
  policy: PrivateNetworkPolicy,
  serverUrl: string,
): PrivateNetworkPolicy {
  const url = loopbackUrlOf(serverUrl);
  if (!policy.operatorLoopback || url === null) return policy;
  const pinned = policy.operatorLoopbackUrls.includes(url) ? url : null;
  return brandPolicy(
    policy.hosts,
    policy.withheld,
    policy.operatorLoopbackUrls,
    pinned,
    url,
    policy.localServersSetting ? policy.localServers : null,
    policy.installPorts,
  );
}

/** The port an http or https URL dials, its scheme's default when it names none. */
function portOf(parsed: URL): number | undefined {
  if (parsed.port !== '') return Number(parsed.port);
  if (parsed.protocol === 'http:') return 80;
  if (parsed.protocol === 'https:') return 443;
  return undefined;
}

/** The URL without its fragment, when its host is a loopback dotted quad over http or https. */
function loopbackUrlOf(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!isIPv4(parsed.hostname) || isPrivateIp(parsed.hostname).label !== 'loopback') return null;
  parsed.hash = '';
  return parsed.href;
}

/**
 * Whether the policy pins this exact URL. A dotted quad has no name a resolver
 * reads again, so the pin cannot be rebound to another address.
 */
function isPinnedLoopback(parsed: URL, policy: PrivateNetworkPolicy): boolean {
  return (
    policy.pinnedLoopbackUrl !== null && loopbackUrlOf(parsed.href) === policy.pinnedLoopbackUrl
  );
}

/**
 * What the operator can do about a refused address. `none` means no setting
 * reaches it. `list_loopback_server_url` means the operator of a local install
 * can list the exact server URL in the environment.
 * `allow_local_servers_in_space_settings` means the operator of a local install
 * can turn on the space's Local servers setting.
 */
export type PrivateNetworkRemedy =
  | 'acknowledge_private_network'
  | 'deployment_must_list_host'
  | 'list_loopback_server_url'
  | 'allow_local_servers_in_space_settings'
  | 'none';

/** Where the operator finds the setting, as the space's settings name it. */
export const LOCAL_SERVERS_SETTING_LOCATION = 'Settings → Autonomy → Local servers';

function rangeRefusal(
  hostname: string,
  label: string | undefined,
  policy: PrivateNetworkPolicy,
  managedConnect: boolean,
  port: number | undefined,
): { admitted: boolean; remedy: PrivateNetworkRemedy; installPort?: number } {
  if (label === 'loopback' && managedConnect && policy.operatorLoopback && isIPv4(hostname)) {
    return { admitted: false, remedy: 'list_loopback_server_url' };
  }
  // A caller that names no port is refused, so the install's own listeners
  // stay closed even where the port was not passed through.
  if (label === 'loopback' && policy.localServers) {
    return port !== undefined && !policy.installPorts.includes(port)
      ? { admitted: true, remedy: 'none' }
      : { admitted: false, remedy: 'none', ...(port !== undefined ? { installPort: port } : {}) };
  }
  if (label === 'loopback' && policy.localServersSetting && !managedConnect) {
    return { admitted: false, remedy: 'allow_local_servers_in_space_settings' };
  }
  if (label === undefined || !LIFTABLE_RANGE_LABELS.has(label)) {
    return { admitted: false, remedy: 'none' };
  }
  const host = normalizeHostname(hostname);
  if (policy.hosts.includes(host)) return { admitted: true, remedy: 'none' };
  return {
    admitted: false,
    remedy: policy.withheld.includes(host)
      ? 'deployment_must_list_host'
      : 'acknowledge_private_network',
  };
}

function remedySentence(
  hostname: string,
  remedy: PrivateNetworkRemedy,
  verdict?: { installPort?: number },
): string {
  if (verdict?.installPort !== undefined) {
    return (
      `. Port ${verdict.installPort} is one of this install's own services,` +
      ' which Local servers never opens.'
    );
  }
  if (remedy === 'deployment_must_list_host') {
    return ` The operator has set ${hostname} as a private network host, but this deployment does not list it.`;
  }
  if (remedy === 'allow_local_servers_in_space_settings') {
    return (
      '. To let this space call servers on this machine, an operator turns on Local servers' +
      ` in the space's settings (${LOCAL_SERVERS_SETTING_LOCATION}). An agent cannot turn it on.`
    );
  }
  return '';
}

/**
 * Resolve hostname and validate the IP is not in a private/reserved range.
 *
 * Policy: IPv4-only resolution (`family: 4`). This is intentional — IPv6 private
 * ranges (fc00::/7, fe80::/10) are harder to enumerate exhaustively, and most
 * external APIs serve over IPv4. If IPv6 support is needed, extend BLOCKED_CIDRS
 * to cover all RFC 4193 / RFC 6890 ranges.
 *
 * `policy` admits a `private-rfc1918` or `shared-address-space` address for the
 * hosts it lists, and loopback when it carries the space's Local servers
 * setting turned on, which only a local edition policy can. That loopback
 * admission needs the `port` the caller dials, and it never covers one of the
 * policy's `installPorts`. A call that passes no port stays refused. It moves no other
 * refusal here, and the default refuses every range. Without that setting the
 * one loopback URL a policy reaches is the operator-listed URL that
 * `pinOperatorLoopbackUrl` pins in the local edition, which `validateUrl`
 * admits before it calls this function, and a name that resolves to loopback
 * is refused in both editions.
 *
 * `protocol` is the scheme of the URL the caller dials. A host the policy lists
 * is reached over https only (Plan 336 D2), so it is refused before resolution
 * unless the scheme is `https:`. The rule keys on the policy alone: a call that
 * states no scheme is refused too, because nothing shows it dials https. The
 * default policy lists no host and keeps http to a public host.
 */
export async function resolveAndValidateHost(
  hostname: string,
  policy: PrivateNetworkPolicy = DEFAULT_PRIVATE_NETWORK_POLICY,
  protocol?: string,
  managedConnect = false,
  port?: number,
): Promise<ResolvedHost> {
  if (protocol !== 'https:' && policy.hosts.includes(normalizeHostname(hostname))) {
    throw new SsrfBlockedError(
      `Blocked: ${hostname} is on the operator's private network, so it is reached over https only (got ${protocol ?? 'no scheme'})`,
      hostname,
      { kind: 'invalid-protocol', remedy: 'none' },
    );
  }

  // An IPv6 literal is refused outright rather than range-checked, because
  // BLOCKED_CIDRS describes no IPv6 range — and the alternative, a bespoke
  // IPv6 parser inside the guard, is a place where one subtle bug is a bypass.
  //
  // Matched on the address inside the brackets: callers arrive from
  // `URL.hostname`, which keeps them (`http://[::1]/` yields the seven-character
  // string `[::1]`), and `isIPv6` does not accept that form. Testing the raw
  // hostname would leave this branch unreachable and the refusal delegated to
  // getaddrinfo happening to reject a name containing brackets.
  if (isIPv6(stripIpv6Brackets(hostname))) {
    throw new SsrfBlockedError(`Blocked: IPv6 literal ${hostname} is not permitted`, hostname, {
      kind: 'private-ip',
      rangeLabel: 'ipv6-literal',
      remedy: 'none',
    });
  }

  if (isCloudMetadataHostname(hostname)) {
    throw new SsrfBlockedError(
      `Blocked: ${hostname} names a cloud metadata service, which no setting reaches`,
      hostname,
      { kind: 'private-ip', rangeLabel: 'cloud-metadata', remedy: 'none' },
    );
  }

  // Only the canonical dotted quad may skip DNS — the one spelling this
  // process and the resolver are guaranteed to read the same way.
  if (isIPv4(hostname)) {
    const check = isPrivateIp(hostname);
    if (check.blocked) {
      const verdict = rangeRefusal(hostname, check.label, policy, managedConnect, port);
      if (verdict.admitted) return { hostname, ip: hostname, family: 4 };
      throw new SsrfBlockedError(
        `Blocked: IP ${hostname} is in a private/reserved range (${check.label ?? 'unknown'})` +
          remedySentence(hostname, verdict.remedy, verdict) +
          (check.label === 'loopback' &&
          policy.operatorLoopback &&
          !policy.localServersSetting &&
          !managedConnect
            ? ' Listing this URL in MCP_LOOPBACK_SERVER_URLS cannot help because only a managed server connect can pin a loopback URL.'
            : ''),
        hostname,
        {
          kind: 'private-ip',
          ...(check.label ? { rangeLabel: check.label } : {}),
          remedy: verdict.remedy,
        },
      );
    }
    return { hostname, ip: hostname, family: 4 };
  }

  if (looksLikeNumericAddress(hostname)) {
    throw new SsrfBlockedError(
      `Blocked: ${hostname} is a non-canonical numeric address; write it as a dotted quad`,
      hostname,
      { kind: 'private-ip', rangeLabel: 'non-canonical-numeric', remedy: 'none' },
    );
  }

  try {
    const result = await lookup(hostname, { family: 4 });
    const check = isPrivateIp(result.address);
    if (check.blocked) {
      const verdict = rangeRefusal(hostname, check.label, policy, managedConnect, port);
      if (verdict.admitted) {
        return { hostname, ip: result.address, family: result.family as 4 | 6 };
      }
      throw new SsrfBlockedError(
        `DNS rebinding blocked: ${hostname} resolved to private IP ${result.address} (${check.label ?? 'unknown'})` +
          remedySentence(hostname, verdict.remedy, verdict),
        hostname,
        {
          kind: 'private-ip',
          ...(check.label ? { rangeLabel: check.label } : {}),
          remedy: verdict.remedy,
        },
      );
    }
    return { hostname, ip: result.address, family: result.family as 4 | 6 };
  } catch (err) {
    if (err instanceof SsrfBlockedError) throw err;
    throw new DnsBlockedError(
      `DNS resolution failed for ${hostname}: ${err instanceof Error ? err.message : String(err)}`,
      hostname,
    );
  }
}

// ============================================================================
// Host Allowlist Validation
// ============================================================================

export function isHostAllowed(hostname: string, allowedHosts: string[]): boolean {
  for (const pattern of allowedHosts) {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1);
      if (hostname === pattern.slice(2) || hostname.endsWith(suffix)) {
        return true;
      }
    } else if (hostname === pattern) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a required host — possibly itself a `*.suffix` wildcard pattern — is
 * fully covered by an allow-pattern list. A literal host matches under
 * `isHostAllowed` semantics; a wildcard is only covered by an equal-or-wider
 * wildcard (a literal allow entry can never cover a wildcard requirement).
 */
export function isHostPatternCovered(
  hostOrPattern: string,
  allowPatterns: readonly string[],
): boolean {
  const target = hostOrPattern.toLowerCase();
  const patterns = allowPatterns.map((p) => p.toLowerCase());
  if (target.startsWith('*.')) {
    const suffix = target.slice(2);
    return patterns.some((pattern) => {
      if (!pattern.startsWith('*.')) return false;
      const allowSuffix = pattern.slice(2);
      return suffix === allowSuffix || suffix.endsWith(`.${allowSuffix}`);
    });
  }
  return isHostAllowed(target, patterns);
}

/** The subset of `hosts` not covered by `allowPatterns` (order-preserving, deduped). */
export function uncoveredHosts(
  hosts: readonly string[],
  allowPatterns: readonly string[],
): string[] {
  const denied: string[] = [];
  for (const host of hosts) {
    if (!isHostPatternCovered(host, allowPatterns) && !denied.includes(host)) {
      denied.push(host);
    }
  }
  return denied;
}

// ============================================================================
// URL Validation
// ============================================================================

export interface ValidatedUrl {
  url: URL;
  resolvedHost: ResolvedHost;
}

export async function validateUrl(
  rawUrl: string,
  allowedHosts: string[],
  policy: PrivateNetworkPolicy = DEFAULT_PRIVATE_NETWORK_POLICY,
): Promise<ValidatedUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`Invalid URL: ${rawUrl}`, rawUrl, { kind: 'invalid-url' });
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SsrfBlockedError(
      `Blocked: protocol ${parsed.protocol} not allowed (only http/https)`,
      rawUrl,
      { kind: 'invalid-protocol' },
    );
  }

  if (allowedHosts.length > 0 && !isHostAllowed(parsed.hostname, allowedHosts)) {
    throw new SsrfBlockedError(`Blocked: host ${parsed.hostname} not in allowlist`, rawUrl, {
      kind: 'allowlist-host',
    });
  }

  // The operator-listed loopback URL (see pinOperatorLoopbackUrl). Only that
  // exact URL passes, so a runtime-supplied URL on loopback stays refused.
  if (isPinnedLoopback(parsed, policy)) {
    return {
      url: parsed,
      resolvedHost: { hostname: parsed.hostname, ip: parsed.hostname, family: 4 },
    };
  }

  const resolvedHost = await resolveAndValidateHost(
    parsed.hostname,
    policy,
    parsed.protocol,
    policy.managedServerUrl !== null && loopbackUrlOf(parsed.href) === policy.managedServerUrl,
    portOf(parsed),
  );
  return { url: parsed, resolvedHost };
}

/**
 * Validate a URL that will carry credentials (secrets in the body or auth
 * headers): require https before any DNS work so the rejection is
 * deterministic, then run the full SSRF checks. Callers must also refuse
 * redirects on the request itself (`redirect: 'error'`) — a redirected
 * credentialed request re-sends the secret elsewhere.
 *
 * Callers fetch by hostname AFTER this check, so the DNS validation alone is
 * TOCTOU-racable; https-only is what closes it — TLS server-certificate
 * validation defeats a rebind to another origin (the same split that has the
 * api executor pin http fetches to the resolved IP but fetch https by name).
 *
 * A private network policy does not lift the https rule. It widens the
 * addresses a listed host may resolve to, and the certificate is still what
 * binds that name to the server receiving the secret. The one exception is the
 * loopback URL `pinOperatorLoopbackUrl` pins, below.
 */
export async function validateCredentialedUrl(
  rawUrl: string,
  policy: PrivateNetworkPolicy = DEFAULT_PRIVATE_NETWORK_POLICY,
): Promise<ValidatedUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`Invalid URL: ${rawUrl}`, rawUrl, { kind: 'invalid-url' });
  }
  const protocol = parsed.protocol;
  // A credential may travel over http to the operator-listed loopback URL
  // (see pinOperatorLoopbackUrl). The secret never leaves the machine, and a
  // dotted quad has no name to rebind, so TLS protects nothing here. In the
  // local edition an unlisted loopback dotted quad goes on to `validateUrl`,
  // which refuses it and names the list as the remedy.
  const loopbackOnLocal =
    protocol === 'http:' && policy.operatorLoopback && loopbackUrlOf(parsed.href) !== null;
  if (protocol !== 'https:' && !loopbackOnLocal) {
    throw new SsrfBlockedError(
      `Blocked: credentialed request requires https (got ${protocol})`,
      rawUrl,
      { kind: 'invalid-protocol' },
    );
  }
  return validateUrl(rawUrl, [], policy);
}

// ============================================================================
// Fetching the address that was actually validated
// ============================================================================

/**
 * Validate a URL and then fetch the address that validation approved.
 *
 * Validating a hostname and then fetching that hostname are two separate
 * resolutions, and they do not have to agree. `resolveAndValidateHost` resolves
 * with `family: 4`, so it range-checks the A record — while Node's default
 * dual-stack lookup prefers AAAA. A name publishing a public A record and
 * `AAAA ::1` therefore passes the guard and connects to loopback. That is the
 * ordinary path for a dual-stack name, not a corner case.
 *
 * Over http the connection is pinned to the validated address and the original
 * host travels in the `Host` header, so name resolution cannot be revisited
 * between the check and the connect.
 *
 * Over https the request goes by name on purpose: pinning would present a
 * certificate that does not match, and TLS server-certificate validation is
 * itself what defeats a rebind — a redirected connection cannot produce a valid
 * certificate for the requested host.
 */
export type SafeFetchInit = Omit<RequestInit, 'redirect'> & {
  allowedHosts?: readonly string[];
  /**
   * `'follow'` is absent by construction. A followed redirect is a second
   * request, to a host nothing validated, issued inside `fetch` where this
   * function cannot see it — so the guard would cover only the first hop. A
   * caller that needs to follow one must take `'manual'` and re-enter here with
   * the new URL, which puts the next hop through the same checks.
   */
  redirect?: 'error' | 'manual';
  /** The policy the URL is checked under. The default refuses every private range. */
  privateNetwork?: PrivateNetworkPolicy;
};

export async function safeFetch(
  rawUrl: string | URL,
  options: SafeFetchInit = {},
): Promise<Response> {
  const {
    allowedHosts = [],
    redirect = 'error',
    privateNetwork = DEFAULT_PRIVATE_NETWORK_POLICY,
    ...init
  } = options;
  const validated = await validateUrl(rawUrl.toString(), [...allowedHosts], privateNetwork);

  if (validated.url.protocol === 'https:') {
    return fetch(validated.url.toString(), { ...init, redirect });
  }

  const pinned = new URL(validated.url.toString());
  const headers = new Headers(init.headers);
  headers.set('Host', pinned.host);
  pinned.hostname = validated.resolvedHost.ip;

  return fetch(pinned.toString(), { ...init, headers, redirect });
}

/**
 * `safeFetch` in the shape of `fetch`, bound to one policy, for the injection
 * points that type their transport as `typeof fetch`. A `Request` carries its
 * own URL past the checks above, so it is refused rather than quietly unwrapped.
 */
export function safeFetchFor(policy: PrivateNetworkPolicy): typeof fetch {
  return (input, init) => {
    if (input instanceof Request) {
      return Promise.reject(
        new SsrfBlockedError('Blocked: a Request object bypasses URL validation', input.url, {
          kind: 'invalid-url',
        }),
      );
    }
    // `typeof fetch` admits `'follow'`, so the compile-time exclusion on
    // SafeFetchInit cannot reach this boundary — the injected-transport callers
    // are exactly the ones that would otherwise reintroduce unchecked hops.
    if (init?.redirect === 'follow') {
      return Promise.reject(
        new SsrfBlockedError(
          'Blocked: following redirects would leave the next hop unvalidated',
          String(input),
          { kind: 'invalid-url' },
        ),
      );
    }
    const { redirect, ...rest } = init ?? {};
    return safeFetch(input, {
      ...rest,
      ...(redirect === 'manual' ? { redirect } : {}),
      privateNetwork: policy,
    });
  };
}

/** The default-policy transport. */
export const safeFetchImpl: typeof fetch = safeFetchFor(DEFAULT_PRIVATE_NETWORK_POLICY);

// ============================================================================
// Method Restriction
// ============================================================================

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isMethodAllowed(method: string, allowedMethods: string[]): boolean {
  return allowedMethods.includes(method.toUpperCase());
}

export function isIdempotentMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase()) || method.toUpperCase() === 'PUT';
}

// ============================================================================
// Redirect Safety
// ============================================================================

export function isRedirectSafe(
  originalHost: string,
  redirectUrl: string,
  allowCrossHost: boolean,
): boolean {
  try {
    const parsed = new URL(redirectUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    if (!allowCrossHost && parsed.hostname !== originalHost) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Error Types
// ============================================================================

/**
 * Why a URL was blocked. Distinguishes operator-fixable cases
 * (`'allowlist-host'` — egress policy too tight, can be widened via
 * bind-capability) from hard platform-security blocks (`'private-ip'`,
 * `'invalid-protocol'`, `'invalid-url'` — never fixable by an agent).
 *
 * The error-handling layer reads this to choose between
 * `API_BINDING_EGRESS_BLOCKED` (actionable, suggests bind-capability) and
 * `API_SSRF_BLOCKED` (terminal, agent should signal_blocked).
 */
export type SsrfBlockKind =
  'allowlist-host' | 'private-ip' | 'invalid-protocol' | 'invalid-url' | 'unresolvable';

export class SsrfBlockedError extends Error {
  readonly code = 'API_SSRF_BLOCKED' as const;
  readonly kind: SsrfBlockKind;
  readonly target: string;
  readonly rangeLabel?: string;
  /** Set on an address refusal: what the operator can do about it. */
  readonly remedy?: PrivateNetworkRemedy;

  constructor(
    message: string,
    target: string,
    options?: { kind?: SsrfBlockKind; rangeLabel?: string; remedy?: PrivateNetworkRemedy },
  ) {
    super(message);
    this.name = 'SsrfBlockedError';
    this.kind = options?.kind ?? 'private-ip';
    this.target = target;
    if (options?.rangeLabel !== undefined) {
      this.rangeLabel = options.rangeLabel;
    }
    if (options?.remedy !== undefined) {
      this.remedy = options.remedy;
    }
  }
}

export class DnsBlockedError extends Error {
  readonly code = 'API_DNS_BLOCKED' as const;
  readonly kind = 'unresolvable' as const satisfies SsrfBlockKind;
  readonly hostname: string;

  constructor(message: string, hostname: string) {
    super(message);
    this.name = 'DnsBlockedError';
    this.hostname = hostname;
  }
}
