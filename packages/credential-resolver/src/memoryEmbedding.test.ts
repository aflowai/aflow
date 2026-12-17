import { describe, expect, it } from 'vitest';
import { createDefaultModelCatalog, type AIClient } from '@aflow/ai-client';
import { type Database, EMBEDDING_COLUMNS } from '@aflow/database';
import type { EntityDirectives } from '@aflow/schemas';
import {
  createMemoryEmbeddingResolver,
  isContentRefusal,
  type EmbeddingSpaceStore,
  type MemoryEmbeddingResolverOptions,
} from './memoryEmbedding.js';

const ctx = { tenantId: 't-1', spaceId: 's-1' };

const OWNER = 'u-owner';

function spaceStore(
  chosen: string | null,
  directives: EntityDirectives | null = null,
  indexModel: string | null = null,
): EmbeddingSpaceStore & { adopted: string[]; retried: () => number } {
  const adopted: string[] = [];
  let retried = 0;
  let held = indexModel;
  const withChoice =
    chosen === null
      ? directives
      : ({
          ...(directives ?? {}),
          modelDefaults: { ...(directives?.modelDefaults ?? {}), embedding: chosen },
        } as EntityDirectives);
  return {
    adopted,
    retried: () => retried,
    read: () => Promise.resolve({ indexModel: held, directives: withChoice, ownerId: OWNER }),
    adopt: (_ctx, modelId) => {
      if (held === modelId) return Promise.resolve(null);
      held = modelId;
      adopted.push(modelId);
      return Promise.resolve(3);
    },
    retryFailed: () => {
      retried++;
      return Promise.resolve(0);
    },
  };
}

/**
 * A credential chain holding shared keys for `providers`, and personal keys
 * (`user:<provider>`) that resolve only for the space owner.
 */
function keys(...providers: string[]): NonNullable<MemoryEmbeddingResolverOptions['factory']> {
  const providerOf = (model: string) => createDefaultModelCatalog().getModel(model)?.provider;
  return {
    canResolveModel: (model, chain) =>
      Promise.resolve(
        providers.includes(providerOf(model) ?? '') ||
          (chain.credentialOwnerId === OWNER &&
            providers.includes(`user:${providerOf(model) ?? ''}`)),
      ),
    getClientForModel: (model) =>
      Promise.resolve({ client: {} as AIClient, providerId: providerOf(model) ?? '' }),
  };
}

function resolver(options: MemoryEmbeddingResolverOptions) {
  return createMemoryEmbeddingResolver({} as Database, {
    platformFunding: false,
    env: {},
    ...options,
  });
}

const FIREWORKS = 'accounts/fireworks/models/qwen3-embedding-8b';

describe('a space that chose a model', () => {
  it('embeds with it through the space chain', async () => {
    const result = await resolver({
      spaces: spaceStore('gemini-embedding-001'),
      factory: keys('google', 'openai'),
    }).resolve(ctx);
    expect(result).toMatchObject({
      state: 'ready',
      chosen: true,
      funding: 'space',
      model: { id: 'gemini-embedding-001', dimensions: 1536, column: 'embedding_1536' },
    });
  });

  it('is unconfigured, naming the provider, when no key for it reaches the space', async () => {
    const result = await resolver({
      spaces: spaceStore('gemini-embedding-001'),
      factory: keys('openai'),
    }).resolve(ctx);
    expect(result.state).toBe('unconfigured');
    expect(result.state === 'unconfigured' && result.reason).toMatch(/Google/);
  });

  it('never falls through to another provider, whose vectors would not compare', async () => {
    const result = await resolver({
      spaces: spaceStore('text-embedding-3-small'),
      factory: keys('google'),
    }).resolve(ctx);
    expect(result).toMatchObject({
      state: 'unconfigured',
      model: { id: 'text-embedding-3-small' },
    });
  });

  it('is unconfigured when its model has left the catalog', async () => {
    const result = await resolver({
      spaces: spaceStore('no-such-embedder'),
      factory: keys('openai'),
    }).resolve(ctx);
    expect(result).toMatchObject({ state: 'unconfigured', model: null, chosen: true });
  });
});

describe('a space that has not chosen', () => {
  it("defaults to the chat provider's embedding model when the space holds its key", async () => {
    const result = await resolver({
      spaces: spaceStore(null, {
        modelDefaults: { helmsman: 'gemini-3.1-pro-preview' },
      } as EntityDirectives),
      factory: keys('openai', 'google'),
    }).resolve(ctx);
    expect(result).toMatchObject({
      state: 'ready',
      chosen: false,
      model: { id: 'gemini-embedding-001' },
    });
  });

  it('defaults to any provider with a key otherwise', async () => {
    const result = await resolver({ spaces: spaceStore(null), factory: keys('openai') }).resolve(
      ctx,
    );
    expect(result).toMatchObject({ state: 'ready', model: { id: 'text-embedding-3-small' } });
  });

  it('is unconfigured with no key, and says whose personal key would count', async () => {
    const result = await resolver({ spaces: spaceStore(null), factory: keys() }).resolve(ctx);
    expect(result.state).toBe('unconfigured');
    expect(result.state === 'unconfigured' && result.reason).toMatch(/space's owner/);
  });

  it("embeds with the space owner's personal key", async () => {
    const result = await resolver({
      spaces: spaceStore(null),
      factory: keys('user:google'),
    }).resolve(ctx);
    expect(result).toMatchObject({
      state: 'ready',
      funding: 'space',
      model: { id: 'gemini-embedding-001' },
    });
  });
});

describe('the funded default', () => {
  it('is never the unmeasured Fireworks model, whatever keys the space holds', async () => {
    const result = await resolver({
      spaces: spaceStore(null),
      factory: keys('fireworks', 'openai'),
    }).resolve(ctx);
    expect(result).toMatchObject({
      state: 'ready',
      chosen: false,
      model: { id: 'text-embedding-3-small' },
    });
    const fireworksOnly = await resolver({
      spaces: spaceStore(null),
      factory: keys('fireworks'),
    }).resolve(ctx);
    expect(fireworksOnly.state).toBe('unconfigured');
  });

  it('still lets a space choose the Fireworks model by its alias', async () => {
    const result = await resolver({
      spaces: spaceStore('qwen-embedding'),
      factory: keys('fireworks'),
    }).resolve(ctx);
    expect(result).toMatchObject({ state: 'ready', chosen: true, model: { id: FIREWORKS } });
  });

  it('defaults only to models measured against the live API', () => {
    const measured = createDefaultModelCatalog()
      .listModels()
      .filter((m) => m.capabilities.embedding && m.embeddingMeasuredOn !== undefined)
      .map((m) => m.id);
    expect(measured).not.toContain(FIREWORKS);
    expect(measured).toContain('text-embedding-3-small');
  });
});

describe('a refusal of the content', () => {
  it('is told from a provider that is down by its error code', () => {
    expect(isContentRefusal({ code: 'invalid_request' })).toBe(true);
    expect(isContentRefusal({ code: 'context_length' })).toBe(true);
    expect(isContentRefusal({ code: 'rate_limit' })).toBe(false);
    expect(isContentRefusal({ code: 'auth' })).toBe(false);
    expect(isContentRefusal(new Error('insufficient_quota'))).toBe(false);
  });
});

describe('a changed model', () => {
  it('re-indexes the space when it resolves to a model its index was not built with', async () => {
    const spaces = spaceStore(FIREWORKS, null, 'text-embedding-3-small');
    const embedding = resolver({ spaces, factory: keys('openai', 'fireworks') });
    await embedding.resolve(ctx);
    expect(spaces.adopted).toEqual([FIREWORKS]);
    await embedding.resolve(ctx);
    expect(spaces.adopted).toEqual([FIREWORKS]);
  });

  it('leaves an index built with the resolved model alone', async () => {
    const spaces = spaceStore('gemini-embedding-001', null, 'gemini-embedding-001');
    await resolver({ spaces, factory: keys('google') }).resolve(ctx);
    expect(spaces.adopted).toEqual([]);
  });

  it('keeps the old index while the new model has no key', async () => {
    const spaces = spaceStore(FIREWORKS, null, 'text-embedding-3-small');
    const result = await resolver({ spaces, factory: keys('openai') }).resolve(ctx);
    expect(result.state).toBe('unconfigured');
    expect(spaces.adopted).toEqual([]);
  });
});

describe('a provider that recovers', () => {
  it('retries the failed documents on its first answer, and not on every one after', async () => {
    const spaces = spaceStore(null);
    const embedding = resolver({ spaces, factory: keys('fireworks') });
    await embedding.reportOutcome(ctx, FIREWORKS, 'succeeded');
    await embedding.reportOutcome(ctx, FIREWORKS, 'succeeded');
    expect(spaces.retried()).toBe(1);
  });

  it('retries them again on the first answer after a failure', async () => {
    const spaces = spaceStore(null);
    const embedding = resolver({ spaces, factory: keys('fireworks') });
    await embedding.reportOutcome(ctx, FIREWORKS, 'succeeded');
    await embedding.reportOutcome(ctx, FIREWORKS, 'provider_failed');
    expect(spaces.retried()).toBe(1);
    await embedding.reportOutcome(ctx, FIREWORKS, 'succeeded');
    expect(spaces.retried()).toBe(2);
  });

  it('retries nothing while the provider keeps failing', async () => {
    const spaces = spaceStore(null);
    const embedding = resolver({ spaces, factory: keys('openai') });
    await embedding.reportOutcome(ctx, 'text-embedding-3-small', 'provider_failed');
    await embedding.reportOutcome(ctx, 'text-embedding-3-small', 'provider_failed');
    expect(spaces.retried()).toBe(0);
  });
});

describe("the deployment's own key", () => {
  const env = { OPENAI_API_KEY: 'sk-platform' };

  it('pays where the edition funds embeddings', async () => {
    const result = await resolver({
      spaces: spaceStore(null),
      factory: keys(),
      platformFunding: true,
      env,
    }).resolve(ctx);
    expect(result).toMatchObject({ state: 'ready', funding: 'platform' });
  });

  it('is never read on the local edition', async () => {
    const result = createMemoryEmbeddingResolver({} as Database, {
      spaces: spaceStore(null),
      factory: keys(),
      env: { ...env, PHOENIX_EDITION: 'community-local' },
    });
    expect((await result.resolve(ctx)).state).toBe('unconfigured');
    expect((await result.choices(ctx)).every((c) => !c.available)).toBe(true);
  });

  it("yields to the space's own key", async () => {
    const result = await resolver({
      spaces: spaceStore(null),
      factory: keys('openai'),
      platformFunding: true,
      env,
    }).resolve(ctx);
    expect(result).toMatchObject({ funding: 'space' });
  });
});

describe('the catalog', () => {
  it('gives every embedding model a size memory has a column for', () => {
    const embedders = createDefaultModelCatalog()
      .listModels()
      .filter((m) => m.capabilities.embedding);
    expect(embedders.length).toBeGreaterThan(0);
    for (const model of embedders) {
      expect(model.embeddingDimensions, model.id).toBeDefined();
      expect(EMBEDDING_COLUMNS[model.embeddingDimensions!], model.id).toBeDefined();
    }
  });

  it('offers only models whose provider the space can reach', async () => {
    const choices = await resolver({ spaces: spaceStore(null), factory: keys('google') }).choices(
      ctx,
    );
    expect(choices.filter((c) => c.available).map((c) => c.provider)).toEqual(['google']);
    expect(choices.find((c) => !c.available)?.unavailableReason).toMatch(/OpenAI/);
  });
});
