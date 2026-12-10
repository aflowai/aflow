import { z } from 'zod';

// Token mint request / response (REST, not WS). Its own module because the
// agent client bundles it for a browser, and `realtimeProtocol.ts` reaches
// modules that import Node built-ins.

export const RealtimeTokenResponseSchema = z.object({
  /** Short-lived JWT — used in `Sec-WebSocket-Protocol` as `phoenix.token.<jwt>`. */
  token: z.string().min(1),
  expiresAt: z.string().datetime(),
  /**
   * Absolute WebSocket URL the browser should connect to. Returned by
   * the server rather than hard-coded on the client so the gateway can
   * route to `realtime.aflow.ai` if Cloudflare's WAF needs sidestepping
   * (§5.1 fallback).
   */
  realtimeUrl: z.string().url(),
});
export type RealtimeTokenResponse = z.infer<typeof RealtimeTokenResponseSchema>;
