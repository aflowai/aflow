/**
 * Hybrid search fuses two store reads. No Postgres runs here: each leg is
 * replaced on the receiver, so this proves how the fusion treats a failed leg.
 */
import { describe, expect, it, vi } from 'vitest';
import type { TenantId } from '@aflow/schemas';
import type { Database } from '../connection.js';
import { createTenantContext } from '../tenant/context.js';
import { createMemoryDocRepository, type MemorySearchHit } from './memoryDocs.js';

const SPACE_ID = '19030000-0000-4000-8000-000000000001';
const EMBEDDING = { vector: [0.1, 0.2], model: 'm', column: 'embedding_1536' };

function hit(chunkId: string): MemorySearchHit {
  return {
    docId: `doc-${chunkId}`,
    path: `/notes/${chunkId}.md`,
    docType: 'markdown',
    mimeType: 'text/markdown',
    sizeBytes: 10,
    updatedAt: new Date('2025-01-01'),
    tags: [],
    score: 1,
    snippet: 'budget',
    chunkId,
    chunkIndex: 0,
    startOffset: 0,
    endOffset: 6,
    searchBackend: 'fts',
    spaceId: SPACE_ID,
    userId: null,
    agentId: null,
    sessionId: null,
  };
}

function repoWithLegs(legs: {
  searchVector: () => Promise<MemorySearchHit[]>;
  searchFts: () => Promise<MemorySearchHit[]>;
}) {
  const repo = createMemoryDocRepository(
    {} as Database,
    createTenantContext('a0000000-0000-0000-0000-000000000001' as TenantId),
  );
  return { ...repo, searchVector: vi.fn(legs.searchVector), searchFts: vi.fn(legs.searchFts) };
}

const unreachable = () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5433'));

describe('searchHybrid', () => {
  it('rejects when the full-text read fails', async () => {
    const repo = repoWithLegs({ searchVector: async () => [], searchFts: unreachable });
    await expect(
      repo.searchHybrid({ scope: { spaceId: SPACE_ID }, query: 'budget' }),
    ).rejects.toThrow(/ECONNREFUSED/);
  });

  it('rejects when the vector read fails', async () => {
    const repo = repoWithLegs({ searchVector: unreachable, searchFts: async () => [hit('a')] });
    await expect(
      repo.searchHybrid({
        scope: { spaceId: SPACE_ID },
        query: 'budget',
        queryEmbedding: EMBEDDING,
      }),
    ).rejects.toThrow(/ECONNREFUSED/);
  });

  it.each([
    ['the embedding column', '42703', 'column c.embedding_1536 does not exist'],
    ['the vector type', '42704', 'type "vector" does not exist'],
    ['the distance operator', '42883', 'operator does not exist: vector <=> unknown'],
  ])('answers from full text on a Postgres without %s', async (_absent, code, message) => {
    // Drizzle wraps the driver's error, so the SQLSTATE sits on the cause.
    const driverError = Object.assign(new Error(message), { code });
    const repo = repoWithLegs({
      searchVector: () => Promise.reject(new Error('Failed query', { cause: driverError })),
      searchFts: async () => [hit('a')],
    });
    const hits = await repo.searchHybrid({
      scope: { spaceId: SPACE_ID },
      query: 'budget',
      queryEmbedding: EMBEDDING,
    });
    expect(hits.map((h) => h.chunkId)).toEqual(['a']);
  });

  it('rejects when the full-text read fails on a Postgres without pgvector', async () => {
    const driverError = Object.assign(new Error('type "vector" does not exist'), {
      code: '42704',
    });
    const repo = repoWithLegs({
      searchVector: () => Promise.reject(driverError),
      searchFts: unreachable,
    });
    await expect(
      repo.searchHybrid({
        scope: { spaceId: SPACE_ID },
        query: 'budget',
        queryEmbedding: EMBEDDING,
      }),
    ).rejects.toThrow(/ECONNREFUSED/);
  });

  it('answers an empty list when both reads succeed and match nothing', async () => {
    const repo = repoWithLegs({ searchVector: async () => [], searchFts: async () => [] });
    await expect(
      repo.searchHybrid({
        scope: { spaceId: SPACE_ID },
        query: 'budget',
        queryEmbedding: EMBEDDING,
      }),
    ).resolves.toEqual([]);
  });

  it('fuses the hits of both reads', async () => {
    const repo = repoWithLegs({
      searchVector: async () => [hit('a')],
      searchFts: async () => [hit('b')],
    });
    const hits = await repo.searchHybrid({
      scope: { spaceId: SPACE_ID },
      query: 'budget',
      queryEmbedding: EMBEDDING,
    });
    expect(hits.map((h) => h.chunkId).sort()).toEqual(['a', 'b']);
    expect(hits.every((h) => h.searchBackend === 'hybrid')).toBe(true);
  });
});
