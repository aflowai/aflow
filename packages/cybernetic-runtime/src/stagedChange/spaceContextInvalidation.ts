import type { Redis } from 'ioredis';
import { bumpSpaceContextGen } from '@aflow/redis';
import { getCyberneticLogger } from '../logger.js';

/**
 * The Helmsman's SpaceContext names every agent and every skill of the space,
 * so a Store write that adds, updates or archives either moves the space's
 * generation and each live run rebuilds on its next turn. Call it only once
 * the writing transaction has committed, or a run could rebuild from rows it
 * cannot see yet.
 */
export async function invalidateSpaceContextForStoreWrites(
  redis: Redis,
  tenantId: string,
  spaceId: string,
  written: { readonly agents: number; readonly skills: number },
): Promise<void> {
  if (written.agents === 0 && written.skills === 0) return;
  if (!(await bumpSpaceContextGen(redis, tenantId, spaceId))) {
    getCyberneticLogger().warn(
      'Failed to invalidate cached SpaceContext; sessions will pick up the Store agent or skill change after the 1h TTL',
      { tenantId, spaceId },
    );
  }
}
