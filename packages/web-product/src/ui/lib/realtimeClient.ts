'use client';

import {
  createRealtimeClient,
  type RealtimeClient,
  type RealtimeToken,
} from '@aflow/agent-client/sidecar/external-schemas';

/**
 * Mints through the web application's own route, which passes the request to
 * the API's token route with the signed-in person's session. A body is sent
 * empty: per-page pre-scoping (`allowedSpaceIds`, `allowedSessionIds`) is not
 * used yet.
 */
export async function mintRealtimeTokenViaWebApp(): Promise<RealtimeToken> {
  const res = await fetch('/api/realtime/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new Error(`realtime token mint failed (HTTP ${String(res.status)})`);
  }
  const json = (await res.json()) as Partial<RealtimeToken>;
  if (!json.token || !json.realtimeUrl) {
    throw new Error('realtime token mint returned an unexpected shape');
  }
  return { token: json.token, realtimeUrl: json.realtimeUrl };
}

let singleton: RealtimeClient | null = null;

/** The one socket a tab holds, shared by every broker and hook in the web product. */
export function getRealtimeClient(): RealtimeClient {
  if (typeof window === 'undefined') {
    // SSR path — return a no-op shim so component-level code can call
    // `.subscribe()` during render without crashing. The real client
    // takes over after hydration.
    return ssrNoopClient;
  }
  singleton ??= createRealtimeClient({ mintRealtimeToken: mintRealtimeTokenViaWebApp });
  return singleton;
}

// A deliberately partial stand-in for server rendering, where there is no socket
// to hold: `as unknown as` states that without `any`, which would also make every
// read of this value unchecked.
const ssrNoopClient = {
  subscribe: () => ({ unsubscribe: () => undefined, updatePresence: () => undefined }),
  subscribeStatus: () => () => undefined,
  getStatus: () => ({ isConnected: false, lastError: null, failedConnectAttempts: 0 }),
  reconnect: () => undefined,
} as unknown as RealtimeClient;

// Test-only reset hook.
export function __resetRealtimeClientForTests(): void {
  singleton = null;
}
