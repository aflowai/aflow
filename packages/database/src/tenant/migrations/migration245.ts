import type postgres from 'postgres';

/**
 * Whether a space's API integrations may call servers on the machine the
 * install runs on.
 *
 * `spaces.allow_local_servers` lets `api.http.call` in that space reach
 * loopback (127.0.0.0/8). Only the local edition honours it: there loopback is
 * the operator's own machine, and in the hosted edition it is the platform's
 * processes. A space's operator sets it over REST, and no agent operation
 * writes it, because an agent can write the URL an API definition calls.
 */
export async function applyMigration245(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      ALTER TABLE "${schemaName}".spaces
        ADD COLUMN IF NOT EXISTS allow_local_servers BOOLEAN NOT NULL DEFAULT false;

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (245, 'spaces.allow_local_servers — API integrations may call servers on this machine')
      ON CONFLICT (version) DO NOTHING;
  `);
}
