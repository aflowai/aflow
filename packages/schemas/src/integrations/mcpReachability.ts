import { z } from 'zod';

/**
 * Whether an MCP binding's server answered its last call. Leaf module, for the
 * reason `credentialStatus.ts` gives. Reachability is observed, never probed: a
 * call that cannot reach the server marks the binding, and the next call that
 * succeeds clears it. Tool discovery and promotion never read it.
 */
export const McpUnreachableCauseSchema = z.enum([
  'connection_refused',
  'timeout',
  'dns',
  'connection_closed',
  'network_unreachable',
  'server_unavailable',
]);
export type McpUnreachableCause = z.infer<typeof McpUnreachableCauseSchema>;

export const MCP_UNREACHABLE_DETAIL_MAX_CHARS = 500;

export const McpUnreachableSchema = z.object({
  cause: McpUnreachableCauseSchema,
  /** The transport's own words for the failure. */
  detail: z.string().max(MCP_UNREACHABLE_DETAIL_MAX_CHARS),
  /** When the failed call was seen. */
  at: z.string().datetime(),
});
export type McpUnreachable = z.infer<typeof McpUnreachableSchema>;

export const MCP_UNREACHABLE_CAUSE_LABELS: Record<McpUnreachableCause, string> = {
  connection_refused: 'connection refused',
  timeout: 'connection timed out',
  dns: 'host name did not resolve',
  connection_closed: 'connection closed',
  network_unreachable: 'network unreachable',
  server_unavailable: 'server answered that it is unavailable',
};
