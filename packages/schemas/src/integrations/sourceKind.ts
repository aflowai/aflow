import { z } from 'zod';

/**
 * The kinds of source a space binds and an agent calls through: an HTTP API, an
 * MCP server, and an agent of another space over a link (Plan 351 D6). Leaf
 * module, for the same reason as `credentialStatus.ts`: operation and turn
 * schemas import it without pulling the connector catalog.
 */
export const IntegrationSourceKindSchema = z.enum(['api', 'mcp', 'agent']);
export type IntegrationSourceKind = z.infer<typeof IntegrationSourceKindSchema>;

/**
 * The kinds a Store connector installs. A link is bound between two spaces of
 * one tenant by their admins, so no listing carries one.
 */
export const ConnectorSourceKindSchema = IntegrationSourceKindSchema.exclude(['agent']);
export type ConnectorSourceKind = z.infer<typeof ConnectorSourceKindSchema>;
