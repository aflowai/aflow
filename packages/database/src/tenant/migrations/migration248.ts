import type postgres from 'postgres';

/**
 * `session.turns.read` reads a session's turns with their counts and costs, and
 * writes nothing. Its group joins every system profile as a read, Read Only
 * included, so the Helmsman holding it in its discovery preset is not refused by
 * the profile.
 */
export async function applyMigration248(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      UPDATE "${schemaName}".capability_profiles
      SET allowed_capabilities = allowed_capabilities
        || '[
          {"capabilityGroupId":"session.turns","accessMode":"read"}
        ]'::jsonb
      WHERE is_system_profile = true
        AND name IN ('Full Access', 'Standard', 'Read Only')
        AND NOT (allowed_capabilities @> '[{"capabilityGroupId":"session.turns","accessMode":"read"}]'::jsonb);

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (248, 'session.turns (read) capability group in system profiles')
      ON CONFLICT (version) DO NOTHING;
    `);
}
