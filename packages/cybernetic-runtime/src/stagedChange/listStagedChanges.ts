import { type Database, createMemoryDocRepository, createTenantContext } from '@aflow/database';
import type { StagedChange, StagedChangeStatus, TenantId } from '@aflow/schemas';
import { PROPOSAL_DIRS } from './resolveProposalRoute.js';
import { tryParseStagedChangeDoc } from './tryParseStagedChangeDoc.js';

/** The reads a proposal listing needs, so a test can hold the store in memory. */
export interface StagedChangeDocLister {
  /**
   * One page of documents under `pathPrefix` in `spaceId`, in path order, after `cursor`.
   * With `statuses`, only documents whose top-level `status` is one of them, and
   * documents that are not JSON, so the caller still logs those as unparseable.
   */
  list(params: {
    pathPrefix: string;
    spaceId: string;
    limit: number;
    cursor?: string | undefined;
    statuses?: readonly StagedChangeStatus[] | undefined;
  }): Promise<Array<{ id: string; path: string }>>;
  getById(id: string, spaceId: string): Promise<{ inlineContent: string | null } | null>;
}

export function createStagedChangeDocLister(db: Database, tenantId: string): StagedChangeDocLister {
  const docRepo = createMemoryDocRepository(db, createTenantContext(tenantId as TenantId));
  return {
    list: ({ pathPrefix, spaceId, limit, cursor, statuses }) =>
      docRepo.list({
        pathPrefix,
        scope: { spaceId },
        filters: {
          docType: ['json'],
          ...(statuses !== undefined ? { jsonField: { key: 'status', anyOf: [...statuses] } } : {}),
        },
        limit,
        ...(cursor !== undefined ? { cursor } : {}),
      }),
    getById: (id, spaceId) => docRepo.getById(id, spaceId),
  };
}

export interface StagedChangeListContext {
  tenantId: string;
  spaceId: string;
  /** The surface listing, for the parse-failure log. */
  reader: string;
}

export interface ListedStagedChange {
  staged: StagedChange;
  path: string;
}

/** Documents read per page. Paging, not this number, bounds what a listing returns. */
const PAGE_SIZE = 200;

export interface StagedChangeListFilter {
  /**
   * Only proposals in one of these states. The store applies it before any
   * document is read in full, so a listing of pending proposals does not read
   * the resolved history.
   */
  statuses?: readonly StagedChangeStatus[] | undefined;
  /** Any further test on a parsed proposal. */
  keep?: ((staged: StagedChange) => boolean) | undefined;
}

/**
 * Every proposal in the space that `filter` accepts, from both proposal folders.
 * Documents are paged by path, which is the proposal's random id, so a cap on
 * documents read would drop a random share of the matches. The caller filters
 * here and caps what it returns, never what it reads.
 */
export async function listStagedChanges(
  docs: StagedChangeDocLister,
  ctx: StagedChangeListContext,
  filter: StagedChangeListFilter = {},
): Promise<ListedStagedChange[]> {
  const { statuses, keep } = filter;
  const accepts = (staged: StagedChange): boolean =>
    (statuses === undefined || statuses.includes(staged.status)) &&
    (keep === undefined || keep(staged));
  const out: ListedStagedChange[] = [];
  for (const dir of PROPOSAL_DIRS) {
    let cursor: string | undefined;
    for (;;) {
      const page = await docs.list({
        pathPrefix: dir,
        spaceId: ctx.spaceId,
        limit: PAGE_SIZE,
        cursor,
        statuses,
      });
      for (const doc of page) {
        if (!doc.path.startsWith(`${dir}/`) || !doc.path.endsWith('.json')) continue;
        const full = await docs.getById(doc.id, ctx.spaceId);
        if (!full?.inlineContent) continue;
        const parsed = tryParseStagedChangeDoc(full.inlineContent, {
          tenantId: ctx.tenantId,
          spaceId: ctx.spaceId,
          docId: doc.id,
          docPath: doc.path,
          reader: ctx.reader,
        });
        if (parsed.ok && accepts(parsed.staged))
          out.push({ staged: parsed.staged, path: doc.path });
      }
      const last = page.at(-1);
      if (page.length < PAGE_SIZE || last === undefined) break;
      cursor = last.path;
    }
  }
  return out;
}

/** Most recent first, by when each was proposed. */
export function byProposedAtDesc(a: StagedChange, b: StagedChange): number {
  return b.proposedAt.localeCompare(a.proposedAt);
}
