import type postgres from 'postgres';

/**
 * `agent_schedules.self_armed` marks a one-shot a session of the agent armed
 * for itself. An agent keeps one such pending wake per creator, and a one-shot
 * the operator asked for is never counted as one. Rows written before it read
 * as not self-armed.
 */
export async function applyMigration249(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      ALTER TABLE "${schemaName}".agent_schedules
        ADD COLUMN IF NOT EXISTS self_armed BOOLEAN NOT NULL DEFAULT false;

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (249, 'agent_schedules.self_armed, the wakes an agent armed for itself')
      ON CONFLICT (version) DO NOTHING;
  `);
}
