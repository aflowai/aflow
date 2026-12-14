import type postgres from 'postgres';

/**
 * Agent links between spaces (Plan 351 P1). `agent_link_halves` holds one row
 * per half: the holding space, the peer space it names, and the `ask` and
 * `answer` switches, both on by default. Both spaces live in this tenant's
 * schema, so a half never names a space of another tenant.
 *
 * `agent.link.ask` is a read of another space's answer, so the system profiles
 * gain the `agent.link` group, Read Only included.
 */
export async function applyMigration247(
  sqlClient: postgres.Sql,
  schemaName: string,
): Promise<void> {
  await sqlClient.unsafe(`
      CREATE TABLE IF NOT EXISTS "${schemaName}".agent_link_halves (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        space_id uuid NOT NULL REFERENCES "${schemaName}".spaces(id) ON DELETE CASCADE,
        peer_space_id uuid NOT NULL REFERENCES "${schemaName}".spaces(id) ON DELETE CASCADE,
        ask boolean NOT NULL DEFAULT true,
        answer boolean NOT NULL DEFAULT true,
        created_by uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT agent_link_halves_not_self CHECK (space_id <> peer_space_id)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS agent_link_halves_pair
        ON "${schemaName}".agent_link_halves (space_id, peer_space_id);

      CREATE INDEX IF NOT EXISTS agent_link_halves_peer
        ON "${schemaName}".agent_link_halves (peer_space_id);

      UPDATE "${schemaName}".capability_profiles
      SET allowed_capabilities = allowed_capabilities
        || '[
          {"capabilityGroupId":"agent.link","accessMode":"read"},
          {"capabilityGroupId":"agent.link","accessMode":"write"}
        ]'::jsonb
      WHERE is_system_profile = true
        AND name IN ('Full Access', 'Standard')
        AND NOT (allowed_capabilities @> '[{"capabilityGroupId":"agent.link","accessMode":"write"}]'::jsonb);

      UPDATE "${schemaName}".capability_profiles
      SET allowed_capabilities = allowed_capabilities
        || '[
          {"capabilityGroupId":"agent.link","accessMode":"read"}
        ]'::jsonb
      WHERE is_system_profile = true
        AND name = 'Read Only'
        AND NOT (allowed_capabilities @> '[{"capabilityGroupId":"agent.link","accessMode":"read"}]'::jsonb);

      INSERT INTO "${schemaName}".schema_migrations (version, description)
      VALUES (247, 'agent_link_halves and the agent.link capability group (Plan 351 P1)')
      ON CONFLICT (version) DO NOTHING;
    `);
}
