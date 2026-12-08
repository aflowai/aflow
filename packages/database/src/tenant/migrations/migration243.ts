import type postgres from 'postgres';

/**
 * A schedule records the end its owner's conversation was told of.
 *
 * `agent_schedules.end_notice_key` names the end (a firing ceiling or an
 * expiresAt) the evaluator last sent a notice for. Claiming it is what makes
 * the notice go out once per end, however many firings see that end near. A
 * changed ceiling or expiry is a different key, so it is told again.
 */
export async function applyMigration243(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      ALTER TABLE "${schemaName}".agent_schedules
        ADD COLUMN IF NOT EXISTS end_notice_key TEXT;

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (243, 'agent_schedules.end_notice_key — the end an owner was told of')
      ON CONFLICT (version) DO NOTHING;
  `);
}
