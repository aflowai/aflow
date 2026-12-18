import type postgres from 'postgres';

/**
 * `sessions.link_asked_by` names the agent and space that asked, on a session
 * an agent link started (Plan 351): an `AgentLinkParty` the projection copies
 * from the caller stamped in the hot state. It is a column because the
 * hot-state snapshot is kept only while a session rests, and a list must name
 * the asker while the session runs and after it ends. Rows written before it
 * read as asked by no link.
 */
export async function applyMigration250(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      ALTER TABLE "${schemaName}".sessions
        ADD COLUMN IF NOT EXISTS link_asked_by JSONB;

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (250, 'sessions.link_asked_by, the agent and space that asked over a link')
      ON CONFLICT (version) DO NOTHING;
  `);
}
