/**
 * The one path to a memory embedding client (Plan 315 D12).
 *
 * A space has one embedding model, so every vector it stores shares a
 * geometry and search compares like with like. The model is a setting beside
 * the space's chat models (`modelDefaults.embedding`). Unset, it is the funded
 * default: the first measured embedding model whose provider holds a key the
 * space can use, the chat provider's first.
 * The model's key comes from the space's chain — space, then tenant, then the
 * space owner's personal keys. Indexing runs with no one signed in, so the
 * owner stands in for the user: on the local edition that is the only person
 * there is, and in a shared space it is whoever answers for it. The
 * deployment's own key pays only off the local edition, and this is the only
 * file that reads it.
 *
 * `spaces.memory_embedding_model` is not the setting. It records the model
 * the space's index was built with, and a resolve that lands on another model
 * re-indexes the space, so a changed setting, a new key or a changed default
 * re-embeds memory without anyone asking.
 */
import { and, eq, isNull, ne, or } from 'drizzle-orm';
import {
  createAIClient,
  createDefaultModelCatalog,
  inferProviderForModelRef,
  type AIClient,
  type ModelDefinition,
  type ProviderConfig,
} from '@aflow/ai-client';
import {
  type Database,
  EMBEDDING_COLUMNS,
  createMemoryDocRepository,
  createTenantContext,
  spaces,
  withTenantSchema,
} from '@aflow/database';
import {
  EditionIdSchema,
  getProviderDefinition,
  resolveRoleModel,
  type EmbeddingModelChoice,
  type EntityDirectives,
  type MemoryEmbeddingStatus,
} from '@aflow/schemas';
import { ByokAiClientFactory, type ByokClientContext } from './byokAiClient.js';
import { CredentialResolver } from './resolver.js';
import { createProviderCredentialDbLoader } from './dbLoader.js';

export interface SpaceEmbeddingContext {
  tenantId: string;
  spaceId: string;
}

export interface EmbeddingModel {
  id: string;
  definition: ModelDefinition;
  dimensions: number;
  /** The vector column this model's output is stored in. */
  column: string;
}

export type SpaceEmbedding =
  | {
      state: 'ready';
      model: EmbeddingModel;
      /** The space chose this model in `modelDefaults.embedding`. */
      chosen: boolean;
      funding: 'space' | 'platform';
      client: AIClient;
    }
  | {
      state: 'unconfigured';
      model: EmbeddingModel | null;
      chosen: boolean;
      reason: string;
    };

/** Error codes with which a provider refuses the input itself, not the call. */
const CONTENT_REFUSALS: ReadonlySet<string> = new Set([
  'invalid_request',
  'context_length',
  'content_filter',
]);

/**
 * Whether an embedding error refuses what was sent rather than reporting a
 * provider that is down. A refusal says nothing about the provider's health,
 * so it is no provider failure and a recovery does not retry it.
 */
export function isContentRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && CONTENT_REFUSALS.has(code);
}

/** How one call to the space's embedding model went. */
export type EmbeddingCallOutcome = 'succeeded' | 'provider_failed';

export interface MemoryEmbeddingResolver {
  /**
   * The space's embedding model and a client for it. When the space resolves
   * to a model its index was not built with, this re-indexes the space before
   * it returns: every document embedded, failed or waiting for a provider is
   * marked to embed again with the new model.
   */
  resolve(ctx: SpaceEmbeddingContext): Promise<SpaceEmbedding>;
  /** Every embedding model the catalog offers, and whether this space can use it. */
  choices(ctx: SpaceEmbeddingContext): Promise<EmbeddingModelChoice[]>;
  /**
   * Report a call to the space's model. The first success this process sees
   * for a space and model, and the first after a provider failure, marks the
   * space's failed documents to embed again: the provider has recovered. A
   * document the provider refused for its content stays failed.
   */
  reportOutcome(
    ctx: SpaceEmbeddingContext,
    modelId: string,
    outcome: EmbeddingCallOutcome,
  ): Promise<void>;
  /** The catalog entry for a model ref, or null if it is no embedding model memory can store. */
  embeddingModel(modelRef: string): EmbeddingModel | null;
}

/** Where a space's embedding setting and index model are kept. */
export interface EmbeddingSpaceStore {
  read(ctx: SpaceEmbeddingContext): Promise<{
    /** The model the space's index was built with, or null before its first. */
    indexModel: string | null;
    directives: EntityDirectives | null;
    ownerId: string | null;
  }>;
  /**
   * Record `modelId` as the model the space's index is built with. Where it
   * was another, mark every document `REINDEX_FROM` holds pending and return
   * how many. Null when the index already held `modelId`, so two processes
   * that see one change re-index once.
   */
  adopt(ctx: SpaceEmbeddingContext, modelId: string): Promise<number | null>;
  /**
   * Mark the space's failed documents pending, except those whose content the
   * provider refused; returns how many.
   */
  retryFailed(ctx: SpaceEmbeddingContext): Promise<number>;
}

/** Everything an embedding of the previous model could have left behind. */
export const REINDEX_FROM: readonly MemoryEmbeddingStatus[] = ['indexed', 'failed', 'unconfigured'];

/** Spaces whose recovery state one process remembers before forgetting the oldest. */
const RECOVERY_MEMORY = 10_000;

export interface MemoryEmbeddingResolverOptions {
  factory?: Pick<ByokAiClientFactory, 'canResolveModel' | 'getClientForModel'>;
  spaces?: EmbeddingSpaceStore;
  /**
   * Whether the deployment's own provider keys may pay for embeddings. Read
   * from the edition when absent: never on the local edition, where there is
   * no platform and a key in the environment belongs to whoever set it.
   */
  platformFunding?: boolean;
  env?: NodeJS.ProcessEnv;
}

const PLATFORM_KEYS: Record<string, (env: NodeJS.ProcessEnv) => ProviderConfig | null> = {
  openai: (env) =>
    env['OPENAI_API_KEY']
      ? {
          apiKey: env['OPENAI_API_KEY'],
          ...(env['OPENAI_ORG_ID'] ? { organization: env['OPENAI_ORG_ID'] } : {}),
        }
      : null,
  google: (env) => (env['GEMINI_API_KEY'] ? { apiKey: env['GEMINI_API_KEY'] } : null),
  fireworks: (env) => (env['FIREWORKS_API_KEY'] ? { apiKey: env['FIREWORKS_API_KEY'] } : null),
  openrouter: (env) => (env['OPENROUTER_API_KEY'] ? { apiKey: env['OPENROUTER_API_KEY'] } : null),
};

function editionFundsEmbeddings(env: NodeJS.ProcessEnv): boolean {
  const edition = EditionIdSchema.safeParse(env['PHOENIX_EDITION']?.trim() || 'enterprise');
  return !(edition.success && edition.data === 'community-local');
}

function credentialChain(ctx: SpaceEmbeddingContext, ownerId: string | null): ByokClientContext {
  return { ...ctx, ...(ownerId ? { credentialOwnerId: ownerId } : {}) };
}

function providerName(providerId: string): string {
  return getProviderDefinition(providerId)?.displayName ?? providerId;
}

export function createMemoryEmbeddingResolver(
  db: Database,
  options: MemoryEmbeddingResolverOptions = {},
): MemoryEmbeddingResolver {
  const env = options.env ?? process.env;
  // Uncached: saving a key marks the space's waiting documents pending at
  // once, and a cached "no key" would turn them back to unconfigured on the
  // next cycle. No invalidation channel reaches every process that embeds.
  const factory =
    options.factory ??
    new ByokAiClientFactory(
      new CredentialResolver({ loader: createProviderCredentialDbLoader(db), cacheTtlMs: 0 }),
    );
  const platformFunding = options.platformFunding ?? editionFundsEmbeddings(env);
  const spaceStore = options.spaces ?? dbEmbeddingSpaceStore(db);
  const catalog = createDefaultModelCatalog();
  const platformClients = new Map<string, AIClient>();

  function embeddingModel(modelRef: string): EmbeddingModel | null {
    const definition = catalog.getModel(modelRef);
    const dimensions = definition?.embeddingDimensions;
    if (!definition?.capabilities.embedding || dimensions === undefined) return null;
    const column = EMBEDDING_COLUMNS[dimensions];
    if (!column) return null;
    return { id: definition.id, definition, dimensions, column };
  }

  const offered = catalog
    .listModels()
    .filter((m) => !m.deprecated)
    .map((m) => embeddingModel(m.id))
    .filter((m): m is EmbeddingModel => m !== null);

  function platformClient(providerId: string): AIClient | null {
    if (!platformFunding) return null;
    const cached = platformClients.get(providerId);
    if (cached) return cached;
    const config = PLATFORM_KEYS[providerId]?.(env);
    if (!config) return null;
    const client = createAIClient({
      providers: { [providerId]: config },
      defaultProvider: providerId as 'openai',
    });
    platformClients.set(providerId, client);
    return client;
  }

  async function clientFor(
    model: EmbeddingModel,
    chain: ByokClientContext,
  ): Promise<{ client: AIClient; funding: 'space' | 'platform' } | null> {
    if (await factory.canResolveModel(model.id, chain)) {
      const { client } = await factory.getClientForModel(model.id, chain);
      return { client, funding: 'space' };
    }
    const client = platformClient(model.definition.provider);
    return client ? { client, funding: 'platform' } : null;
  }

  /**
   * The funded default's candidates: one measured model per provider, the chat
   * model's provider first. An unmeasured model is never a default, so a model
   * whose id or width is only the vendor's word reaches a space by choice.
   */
  function defaultCandidates(directives: EntityDirectives | null): EmbeddingModel[] {
    const chatProvider = inferProviderForModelRef(
      resolveRoleModel(directives?.modelDefaults, 'helmsman'),
    );
    const firstPerProvider = new Map<string, EmbeddingModel>();
    for (const model of offered) {
      if (model.definition.embeddingMeasuredOn === undefined) continue;
      if (!firstPerProvider.has(model.definition.provider)) {
        firstPerProvider.set(model.definition.provider, model);
      }
    }
    const candidates = [...firstPerProvider.values()];
    return [
      ...candidates.filter((m) => m.definition.provider === chatProvider),
      ...candidates.filter((m) => m.definition.provider !== chatProvider),
    ];
  }

  async function resolveSetting(
    chosenRef: string | undefined,
    directives: EntityDirectives | null,
    chain: ByokClientContext,
  ): Promise<SpaceEmbedding> {
    if (chosenRef) {
      const model = embeddingModel(chosenRef);
      if (!model) {
        return {
          state: 'unconfigured',
          model: null,
          chosen: true,
          reason: `This space's embedding model "${chosenRef}" is no longer offered. Choose another under Settings → Agent → Models & reasoning.`,
        };
      }
      const resolved = await clientFor(model, chain);
      if (!resolved) {
        const name = providerName(model.definition.provider);
        return {
          state: 'unconfigured',
          model,
          chosen: true,
          reason: `This space embeds with ${model.definition.displayName}, and no ${name} key is available to it. Add a ${name} key in Settings → Credentials, or choose another embedding model under Settings → Agent → Models & reasoning.`,
        };
      }
      return { state: 'ready', model, chosen: true, ...resolved };
    }

    const candidates = defaultCandidates(directives);
    for (const model of candidates) {
      if (await factory.canResolveModel(model.id, chain)) {
        const { client } = await factory.getClientForModel(model.id, chain);
        return { state: 'ready', model, chosen: false, funding: 'space', client };
      }
    }
    for (const model of candidates) {
      const client = platformClient(model.definition.provider);
      if (client) return { state: 'ready', model, chosen: false, funding: 'platform', client };
    }

    const providers = [...new Set(candidates.map((m) => providerName(m.definition.provider)))];
    return {
      state: 'unconfigured',
      model: null,
      chosen: false,
      reason: `No provider with an embedding model has a key this space can use, so memory search is keyword-only. Add a key for ${providers.join(' or ')} in Settings → Credentials. A personal key counts when it belongs to the space's owner.`,
    };
  }

  // True once a space's model has answered in this process, false after a
  // provider failure. Absent and false both mean the next success retries.
  const providerAnswered = new Map<string, boolean>();

  return {
    embeddingModel,

    async resolve(ctx) {
      const space = await spaceStore.read(ctx);
      const chain = credentialChain(ctx, space.ownerId);
      const embedding = await resolveSetting(
        space.directives?.modelDefaults.embedding,
        space.directives,
        chain,
      );
      if (embedding.state === 'ready' && embedding.model.id !== space.indexModel) {
        await spaceStore.adopt(ctx, embedding.model.id);
      }
      return embedding;
    },

    async reportOutcome(ctx, modelId, outcome) {
      const key = `${ctx.tenantId}:${ctx.spaceId}:${modelId}`;
      const remember = (answered: boolean) => {
        providerAnswered.delete(key);
        if (providerAnswered.size >= RECOVERY_MEMORY) {
          const oldest = providerAnswered.keys().next().value;
          if (oldest !== undefined) providerAnswered.delete(oldest);
        }
        providerAnswered.set(key, answered);
      };
      if (outcome === 'provider_failed') {
        remember(false);
        return;
      }
      if (providerAnswered.get(key) === true) return;
      // Remembered only once the retry is marked, so a failed write retries
      // on the next success instead of being lost.
      await spaceStore.retryFailed(ctx);
      remember(true);
    },

    async choices(ctx) {
      const chain = credentialChain(ctx, (await spaceStore.read(ctx)).ownerId);
      return Promise.all(
        offered.map(async (model) => {
          const available =
            (await factory.canResolveModel(model.id, chain)) ||
            platformClient(model.definition.provider) !== null;
          const pricePer1M = model.definition.pricing.embeddingPer1M ?? null;
          return {
            id: model.id,
            displayName: model.definition.displayName,
            provider: model.definition.provider,
            dimensions: model.dimensions,
            pricePer1M,
            available,
            unavailableReason: available
              ? null
              : `No ${providerName(model.definition.provider)} key this space can use.`,
          };
        }),
      );
    },
  };
}

function dbEmbeddingSpaceStore(db: Database): EmbeddingSpaceStore {
  const tenantContext = (ctx: SpaceEmbeddingContext) =>
    createTenantContext(ctx.tenantId as Parameters<typeof createTenantContext>[0]);
  return {
    async read(ctx) {
      const rows = await withTenantSchema(db, tenantContext(ctx), async (tx) =>
        tx
          .select({
            indexModel: spaces.memoryEmbeddingModel,
            directives: spaces.directives,
            ownerId: spaces.ownerId,
          })
          .from(spaces)
          .where(eq(spaces.id, ctx.spaceId))
          .limit(1),
      );
      return rows[0] ?? { indexModel: null, directives: null, ownerId: null };
    },
    async adopt(ctx, modelId) {
      const tenant = tenantContext(ctx);
      return withTenantSchema(db, tenant, async (tx) => {
        const changed = await tx
          .update(spaces)
          .set({ memoryEmbeddingModel: modelId })
          .where(
            and(
              eq(spaces.id, ctx.spaceId),
              or(isNull(spaces.memoryEmbeddingModel), ne(spaces.memoryEmbeddingModel, modelId)),
            ),
          )
          .returning({ id: spaces.id });
        if (changed.length === 0) return null;
        return createMemoryDocRepository(tx, tenant, {
          inTransaction: true,
        }).markDocsPendingForEmbedding({ spaceId: ctx.spaceId }, REINDEX_FROM);
      });
    },
    async retryFailed(ctx) {
      return createMemoryDocRepository(db, tenantContext(ctx)).markDocsPendingForEmbedding(
        { spaceId: ctx.spaceId },
        ['failed'],
        { keepRefused: true },
      );
    },
  };
}
