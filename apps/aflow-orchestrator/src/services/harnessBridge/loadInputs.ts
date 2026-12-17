import { and, eq, inArray } from 'drizzle-orm';
import {
  apiBindings,
  apiDefinitions,
  createTenantContext,
  getDatabase,
  withTenantSchema,
} from '@aflow/database';
import type { ApiEndpoint, TenantId } from '@aflow/schemas';
import { apiBindingReadyInSpace } from '../SessionOrchestrator/helpers/apiToolMapper.js';
import type { BridgeApiDefinition, BridgeSurfaceInputs } from './surface.js';

/**
 * The space's definitions and bindings for a run's granted APIs, read once
 * when its harness step is dispatched. Only the space's own rows: a binding is
 * keyed by its id within a space.
 */
export async function loadBridgeSurfaceInputs(
  tenantId: string,
  spaceId: string,
  apiIds: readonly string[],
  bindingIds: readonly string[],
): Promise<BridgeSurfaceInputs> {
  if (apiIds.length === 0 && bindingIds.length === 0) {
    return { definitions: new Map(), readyBindings: new Map(), knownBindings: new Set() };
  }
  return await withTenantSchema(
    getDatabase(),
    createTenantContext(tenantId as TenantId),
    async (tx) => {
      const definitionRows =
        apiIds.length === 0
          ? []
          : await tx
              .select({
                apiId: apiDefinitions.apiId,
                name: apiDefinitions.name,
                definitionJson: apiDefinitions.definitionJson,
              })
              .from(apiDefinitions)
              .where(
                and(
                  inArray(apiDefinitions.apiId, [...apiIds]),
                  eq(apiDefinitions.spaceId, spaceId),
                  eq(apiDefinitions.enabled, 1),
                ),
              );
      const bindingRows =
        bindingIds.length === 0
          ? []
          : await tx
              .select({
                bindingId: apiBindings.bindingId,
                apiId: apiBindings.apiId,
                enabled: apiBindings.enabled,
                scopeJson: apiBindings.scopeJson,
              })
              .from(apiBindings)
              .where(
                and(
                  inArray(apiBindings.bindingId, [...bindingIds]),
                  eq(apiBindings.spaceId, spaceId),
                ),
              );

      const definitions = new Map<string, BridgeApiDefinition>();
      for (const row of definitionRows) {
        const json = (row.definitionJson ?? {}) as Record<string, unknown>;
        const endpoints = Array.isArray(json['endpoints'])
          ? (json['endpoints'] as ApiEndpoint[])
          : [];
        definitions.set(row.apiId, {
          apiId: row.apiId,
          name: row.name,
          callMode: typeof json['callMode'] === 'string' ? json['callMode'] : 'endpoint',
          endpoints,
        });
      }
      const readyBindings = new Map<string, { apiId: string }>();
      for (const row of bindingRows) {
        if (apiBindingReadyInSpace(row, spaceId))
          readyBindings.set(row.bindingId, { apiId: row.apiId });
      }
      return {
        definitions,
        readyBindings,
        knownBindings: new Set(bindingRows.map((row) => row.bindingId)),
      };
    },
  );
}
