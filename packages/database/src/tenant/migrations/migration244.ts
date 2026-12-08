import type postgres from 'postgres';

/**
 * A memory document whose content the embedding provider refused.
 *
 * `memory_docs.embedding_refused` marks a failed document the provider turned
 * down for what it holds (an invalid request, a context too long, a content
 * filter), as opposed to a provider that was down. A provider that recovers
 * retries its failed documents, but not these: the same bytes would be
 * refused again on every recovery. Saving new content, a model change or an
 * operator's retry clears it.
 */
export async function applyMigration244(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      ALTER TABLE "${schemaName}".memory_docs
        ADD COLUMN IF NOT EXISTS embedding_refused BOOLEAN NOT NULL DEFAULT false;

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (244, 'memory_docs.embedding_refused — content the embedding provider refused')
      ON CONFLICT (version) DO NOTHING;
  `);
}
