import type postgres from 'postgres';

/**
 * `eval.criterion.propose` stages eval-suite criterion changes for the
 * operator to ratify. Its group joins the system profiles the way the other
 * eval groups did, so the Helmsman holding it in its discovery preset is not
 * refused by the profile.
 */
export async function applyMigration246(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      UPDATE "${schemaName}".capability_profiles
      SET allowed_capabilities = allowed_capabilities
        || '[
          {"capabilityGroupId":"eval.criterion","accessMode":"read"},
          {"capabilityGroupId":"eval.criterion","accessMode":"write"}
        ]'::jsonb
      WHERE is_system_profile = true
        AND name IN ('Full Access', 'Standard')
        AND NOT (allowed_capabilities @> '[{"capabilityGroupId":"eval.criterion","accessMode":"write"}]'::jsonb);

      UPDATE "${schemaName}".capability_profiles
      SET allowed_capabilities = allowed_capabilities
        || '[
          {"capabilityGroupId":"eval.criterion","accessMode":"read"}
        ]'::jsonb
      WHERE is_system_profile = true
        AND name = 'Read Only'
        AND NOT (allowed_capabilities @> '[{"capabilityGroupId":"eval.criterion","accessMode":"read"}]'::jsonb);

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (246, 'eval.criterion (read + write) capability group in system profiles')
      ON CONFLICT (version) DO NOTHING;
    `);
}
