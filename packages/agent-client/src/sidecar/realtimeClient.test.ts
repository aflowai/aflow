/**
 * The realtime client mints its token through the function it is given, and
 * mints again for every socket, because the gateway consumes a token on the
 * handshake. Nothing in it reaches for a web application's route.
 */
import { describe, expect, it, vi } from 'vitest';

import { ScriptedSidecar } from '../testing/scriptedSidecar.js';
import { createRealtimeClient } from './realtimeClient.js';
import { sidecarTransport } from './sidecarTransport.js';

describe('the realtime token', () => {
  it('is minted by the injected function, once per socket', async () => {
    const sidecar = new ScriptedSidecar();
    const mint = vi.fn(async () => {
      const response = await sidecar.fetch(`${sidecar.baseUrl}/v1/realtime/token`, {
        method: 'POST',
        headers: { Authorization: 'Bearer scripted-api-key', 'X-Space-ID': sidecar.spaceId },
      });
      return (await response.json()) as { token: string; realtimeUrl: string };
    });
    const client = createRealtimeClient({ mintRealtimeToken: mint, webSocket: sidecar.WebSocket });

    client.subscribe({ kind: 'activity' }, {});
    await vi.waitFor(() => {
      expect(client.getStatus().isConnected).toBe(true);
    });
    expect(mint).toHaveBeenCalledTimes(1);

    sidecar.dropConnections();
    // The client backs off before it reconnects, a second at the first retry.
    await vi.waitFor(
      () => {
        expect(mint).toHaveBeenCalledTimes(2);
        expect(client.getStatus().isConnected).toBe(true);
      },
      { timeout: 4000 },
    );
  });

  it('is minted by the sidecar transport at the API with its credential by default', async () => {
    const sidecar = new ScriptedSidecar();
    const transport = sidecarTransport({
      baseUrl: sidecar.baseUrl,
      spaceId: sidecar.spaceId,
      tenantId: sidecar.tenantId,
      credential: () => Promise.resolve('scripted-api-key'),
      fetch: sidecar.fetch,
      webSocket: sidecar.WebSocket,
    });
    const { sessionId } = await transport.start({ agent: sidecar.agentId, text: 'hello' });
    const unsubscribe = transport.subscribe(sessionId, null, { event: () => {}, delta: () => {} });

    await vi.waitFor(() => {
      expect(sidecar.requests.some((r) => r.path === '/v1/realtime/token')).toBe(true);
    });
    const mintRequest = sidecar.requests.find((r) => r.path === '/v1/realtime/token');
    expect(mintRequest?.body).toEqual({ allowedSpaceIds: [sidecar.spaceId] });
    unsubscribe();
  });
});
