import { and, eq, isNotNull } from 'drizzle-orm';
import {
  type Database,
  agents,
  createAgentRepository,
  createTenantContext,
  hostBindings,
} from '@aflow/database';
import type { Redis } from 'ioredis';
import { getSkillCatalogEntry } from '@aflow/platform-artifacts';
import { bumpSpaceContextGen } from '@aflow/redis';
import {
  type BundledSkillStarterAgent,
  skillStarterAgentDefinition,
  type TenantId,
} from '@aflow/schemas';
import { getCyberneticLogger } from '../logger.js';

export interface BundledAgentsResult {
  /** Slugs of the agents written by this call. */
  installedAgentSlugs: string[];
  /** Slugs already taken in the space, left as they are. */
  skippedAgentSlugs: string[];
  /** Agents not written, each with why and what writes it. */
  warnings: string[];
}

/** The space's folders a push may leave from: the ones a shepherd could tend. */
async function publishingFolders(tx: Database, spaceId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: hostBindings.hostBindingId })
    .from(hostBindings)
    .where(and(eq(hostBindings.spaceId, spaceId), isNotNull(hostBindings.branchPrefix)));
  return rows.map((row) => row.id).sort();
}

/**
 * Write each bundled agent that starts a skill, with one start per folder of
 * the space that allows pushes, each its folder input. A space with several
 * gets one agent starting the skill on every one rather than a guess at which
 * is meant, so a single schedule tends them all. A slug already taken keeps
 * what it holds; a space with no such folder gets no agent and a warning
 * naming what writes it. Runs inside the install's transaction.
 */
export async function applyBundledAgents(params: {
  agents: readonly BundledSkillStarterAgent[];
  tenantId: string;
  spaceId: string;
  tx: Database;
}): Promise<BundledAgentsResult> {
  const result: BundledAgentsResult = {
    installedAgentSlugs: [],
    skippedAgentSlugs: [],
    warnings: [],
  };
  if (params.agents.length === 0) return result;
  const folders = await publishingFolders(params.tx, params.spaceId);
  const repo = createAgentRepository(params.tx, createTenantContext(params.tenantId as TenantId));

  for (const agent of params.agents) {
    const skill = getSkillCatalogEntry(agent.skillCatalogId);
    if (skill === null) {
      throw new Error(`Bundled agent starts "${agent.skillCatalogId}", which is no catalog skill.`);
    }
    const slug = skill.bundle.workflow.slug;
    const [taken] = await params.tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.spaceId, params.spaceId), eq(agents.slug, slug)))
      .limit(1);
    if (taken !== undefined) {
      result.skippedAgentSlugs.push(slug);
      continue;
    }
    if (folders.length === 0) {
      result.warnings.push(
        `The "${agent.name}" agent was not written: it starts ${skill.name} on each connected folder that allows pushes, and the space has none. ` +
          'Connect the folder with a publish prefix, then choose Repair installation on this bundle in the Store to write the agent.',
      );
      continue;
    }
    await repo.create({
      spaceId: params.spaceId,
      slug: slug as Parameters<typeof repo.create>[0]['slug'],
      name: agent.name,
      description: agent.description,
      initialVersion: {
        version: '1',
        definition: skillStarterAgentDefinition({
          slug,
          catalogId: skill.catalogId,
          name: agent.name,
          description: agent.description,
          folderInput: agent.folderInput,
          ...(agent.scheduleInput !== undefined ? { scheduleInput: agent.scheduleInput } : {}),
          folders,
        }) as unknown as Parameters<typeof repo.create>[0]['initialVersion']['definition'],
      },
    });
    result.installedAgentSlugs.push(slug);
  }
  return result;
}

/**
 * The Helmsman's SpaceContext names every agent of the space, so a Store write
 * that adds or archives agents moves the space's generation and each live run
 * rebuilds on its next turn. Call it only once the writing transaction has
 * committed, or a run could rebuild from rows it cannot see yet.
 */
export async function invalidateSpaceContextForAgentWrites(
  redis: Redis,
  tenantId: string,
  spaceId: string,
  agentsWritten: number,
): Promise<void> {
  if (agentsWritten === 0) return;
  if (!(await bumpSpaceContextGen(redis, tenantId, spaceId))) {
    getCyberneticLogger().warn(
      'Failed to invalidate cached SpaceContext; sessions will pick up the Store agent change after the 1h TTL',
      { tenantId, spaceId },
    );
  }
}
