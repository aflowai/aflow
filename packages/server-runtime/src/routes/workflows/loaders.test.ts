/**
 * A store error on a memory listing fails the loader. An empty `[]` or an
 * absent campaign would read as "no documents" when the store is down.
 */
import { describe, it, expect, vi } from 'vitest';
import type { MemoryDocRepository } from '@aflow/database';
import { loadManifestCampaign, loadRecentEvalResults, loadRecentObservations } from './loaders.js';

const SPACE_ID = '00000000-0000-4000-8000-000000000002';

type ManifestRepo = Pick<MemoryDocRepository, 'getByPath' | 'getById' | 'list'>;

function manifest(skillId: string, workflowSlug: string): string {
  return JSON.stringify({
    skillId,
    name: skillId,
    goal: { type: 'subjective', rubric: ['answers the question'] },
    campaign: { fields: { topic: { schema: { type: 'string' }, label: 'Topic' } } },
    origin: 'operator',
    workflowSlug,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  });
}

function repoWith(overrides: Partial<Record<keyof ManifestRepo, unknown>>): MemoryDocRepository {
  return {
    getByPath: vi.fn().mockResolvedValue(null),
    getById: vi.fn().mockResolvedValue(null),
    list: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as MemoryDocRepository;
}

describe('loadManifestCampaign', () => {
  it('fails with the store error when the manifest listing fails', async () => {
    const storeError = new Error('connection terminated');
    const repo = repoWith({ list: vi.fn().mockRejectedValue(storeError) });

    await expect(loadManifestCampaign(repo, SPACE_ID, 'my-skill')).rejects.toBe(storeError);
  });

  it('fails with the store error when the direct manifest read fails', async () => {
    const storeError = new Error('connection terminated');
    const repo = repoWith({ getByPath: vi.fn().mockRejectedValue(storeError) });

    await expect(loadManifestCampaign(repo, SPACE_ID, 'my-skill')).rejects.toBe(storeError);
  });

  it('fails with the store error when a listed manifest cannot be read', async () => {
    const storeError = new Error('connection terminated');
    const repo = repoWith({
      list: vi.fn().mockResolvedValue([{ id: 'doc-1', path: '/skills/other-id/manifest.json' }]),
      getById: vi.fn().mockRejectedValue(storeError),
    });

    await expect(loadManifestCampaign(repo, SPACE_ID, 'my-skill')).rejects.toBe(storeError);
  });

  it('answers no campaign for an empty skills folder', async () => {
    const repo = repoWith({});

    await expect(loadManifestCampaign(repo, SPACE_ID, 'my-skill')).resolves.toBeUndefined();
  });

  it('finds the campaign of a manifest stored under another skill id', async () => {
    const repo = repoWith({
      list: vi.fn().mockResolvedValue([{ id: 'doc-1', path: '/skills/other-id/manifest.json' }]),
      getById: vi.fn().mockResolvedValue({ inlineContent: manifest('other-id', 'my-skill') }),
    });

    await expect(loadManifestCampaign(repo, SPACE_ID, 'my-skill')).resolves.toEqual({
      fields: { topic: { schema: { type: 'string' }, label: 'Topic' } },
    });
  });
});

describe('memory listing loaders', () => {
  it('loadRecentEvalResults fails with the store error rather than returning []', async () => {
    const storeError = new Error('connection terminated');
    const repo = repoWith({ list: vi.fn().mockRejectedValue(storeError) });

    await expect(loadRecentEvalResults(repo, SPACE_ID, 'my-skill', 10)).rejects.toBe(storeError);
  });

  it('loadRecentObservations fails with the store error rather than returning []', async () => {
    const storeError = new Error('connection terminated');
    const repo = repoWith({ list: vi.fn().mockRejectedValue(storeError) });

    await expect(loadRecentObservations(repo, SPACE_ID, 'my-skill', 10)).rejects.toBe(storeError);
  });

  it('returns [] for an empty folder', async () => {
    const repo = repoWith({});

    await expect(loadRecentEvalResults(repo, SPACE_ID, 'my-skill', 10)).resolves.toEqual([]);
    await expect(loadRecentObservations(repo, SPACE_ID, 'my-skill', 10)).resolves.toEqual([]);
  });
});
