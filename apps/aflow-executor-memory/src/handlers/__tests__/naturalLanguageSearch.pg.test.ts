/**
 * A natural-language search with no OpenAI credential anywhere in reach.
 *
 * Memory once embedded with OpenAI alone, so a space whose OpenAI account had
 * no credit searched lexically, and the lexical fallback matched the whole
 * sentence: a question returned nothing. The fallback now matches any of the
 * question's words, through full-text search where a document is chunked and
 * a substring match where it is not.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { TestContext } from 'vitest';
import { inArray, sql as drizzleSql } from 'drizzle-orm';
import type { TenantId, SessionId, StepExecutionId, OperationId, PayloadRef } from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';
import type { ExecutorContext } from '@aflow/executor-runtime';
import type { Redis } from 'ioredis';
import {
  createDatabase,
  createTenantContext,
  withTenantSchema,
  createMemoryDocRepository,
  createMemoryDirRepository,
  memoryDocs,
  memoryDirs,
  spaces,
} from '@aflow/database';
import { createMemoryEmbeddingResolver } from '@aflow/credential-resolver';
import { MemoryQueryInputSchema } from '@aflow/schemas';
import { MemoryHandler } from '../memory/index.js';

const DATABASE_URL = process.env['DATABASE_URL'];
const TENANT_ID = 'a0000000-0000-0000-0000-000000000001';
const TENANT_SCHEMA = `t_${TENANT_ID.replace(/-/g, '')}`;
const SPACE_NAMESPACE = 'b1920000-0000-4000-8000-';
const SPACE = `${SPACE_NAMESPACE}${randomBytes(6).toString('hex')}`;

const describeDb = DATABASE_URL ? describe : describe.skip;

const QUESTION = 'What did we decide about the quarterly budget for marketing?';

describeDb('natural-language memory search without OpenAI credentials (real DB)', () => {
  const handle = createDatabase({ connectionString: DATABASE_URL ?? '' });
  const db = handle.db;
  const sql = handle.sql;
  const tenantCtx = createTenantContext(TENANT_ID as TenantId);
  const docRepo = createMemoryDocRepository(db, tenantCtx);
  const dirRepo = createMemoryDirRepository(db, tenantCtx);

  // No key resolves for any provider, and the deployment funds nothing: the
  // tenant's stored credentials and this machine's environment stay out of it.
  const embedding = createMemoryEmbeddingResolver(db, {
    factory: {
      canResolveModel: () => Promise.resolve(false),
      getClientForModel: () => Promise.reject(new Error('no credential resolves')),
    },
    platformFunding: false,
    env: {},
  });
  const handler = new MemoryHandler(
    db as never,
    {} as Redis,
    {
      buildRef: () => 'payload:ref' as PayloadRef,
    } as unknown as PayloadStore,
    embedding,
  );

  let schemaReady = false;

  async function putDoc(path: string, content: string, chunked: boolean): Promise<void> {
    await dirRepo.ensureParentDirs(path, { spaceId: SPACE });
    const doc = await docRepo.put({
      path,
      writeMode: 'upsert',
      docType: 'markdown',
      mimeType: 'text/markdown',
      inlineContent: content,
      payloadRef: null,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      contentHash: randomUUID(),
      preview: content.slice(0, 200),
      tags: [],
      summary: null,
      indexing: 'disabled',
      scope: { spaceId: SPACE },
      provenance: { actor: 'system:natural-language-search-test' },
    });
    if (!chunked) return;
    const version = await docRepo.getLatestVersion(doc.id);
    await docRepo.insertChunks([
      {
        docId: doc.id,
        docVersionId: version!.id,
        chunkIndex: 0,
        text: content,
        startOffset: 0,
        endOffset: content.length,
      },
    ]);
  }

  async function search(query: string): Promise<Record<string, unknown>> {
    const input = MemoryQueryInputSchema.parse({ mode: 'search', query });
    let output: Record<string, unknown> = {};
    const ctx = {
      job: {
        messageVersion: 1,
        tenantId: TENANT_ID,
        runId: '00000000-0000-0000-0000-000000000000',
        stepId: 'step',
        stepExecutionId: '00000000-0000-0000-0000-0000000000ff',
        stepType: 'memory',
        operationId: 'memory.store.query',
        attempt: 1,
        idempotencyKey: 'idem',
        traceId: 'trace',
        inputRef: 'input:ref' as PayloadRef,
        spaceId: SPACE,
      },
      tenantId: TENANT_ID as TenantId,
      runId: '00000000-0000-0000-0000-000000000000' as SessionId,
      stepExecutionId: '00000000-0000-0000-0000-0000000000ff' as StepExecutionId,
      attempt: 1,
      idempotencyKey: 'idem',
      traceId: 'trace',
      operationId: 'memory.store.query' as OperationId,
      readPayload: () => Promise.resolve(input),
      writePayload: (kind: string, data: unknown) => {
        if (kind === 'output') output = data as Record<string, unknown>;
        return Promise.resolve('payload:out' as PayloadRef);
      },
      outputExists: () => Promise.resolve(null),
      resolveAndValidateInput: () => Promise.resolve(input),
      signal: new AbortController().signal,
      log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    } as unknown as ExecutorContext;
    const result = await handler.execute(ctx);
    expect(result.status).toBe('SUCCEEDED');
    return output;
  }

  function paths(output: Record<string, unknown>): string[] {
    return (output['items'] as Array<{ path: string }>).map((i) => i.path);
  }

  async function cleanup(): Promise<void> {
    await withTenantSchema(db, tenantCtx, async (tx) => {
      await tx.delete(memoryDocs).where(inArray(memoryDocs.spaceId, [SPACE]));
      await tx.delete(memoryDirs).where(inArray(memoryDirs.spaceId, [SPACE]));
      await tx.delete(spaces).where(inArray(spaces.id, [SPACE]));
    });
  }

  async function sweepAbandonedRows(): Promise<void> {
    const stale = `${SPACE_NAMESPACE}%`;
    const aged = drizzleSql`created_at < now() - interval '1 hour'`;
    await withTenantSchema(db, tenantCtx, async (tx) => {
      await tx.execute(
        drizzleSql`DELETE FROM memory_docs WHERE space_id::text LIKE ${stale} AND ${aged}`,
      );
      await tx.execute(
        drizzleSql`DELETE FROM memory_dirs WHERE space_id::text LIKE ${stale} AND ${aged}`,
      );
      await tx.execute(drizzleSql`DELETE FROM spaces WHERE id::text LIKE ${stale} AND ${aged}`);
    });
  }

  beforeAll(async () => {
    const rows = await sql<{ ok: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = ${TENANT_SCHEMA} AND table_name = 'memory_chunks'
          AND column_name = 'chunk_tsv'
      ) AS ok`;
    schemaReady = rows[0]?.ok === true;
    if (!schemaReady) return;
    await sweepAbandonedRows();
    await withTenantSchema(db, tenantCtx, async (tx) => {
      await tx.insert(spaces).values([
        {
          id: SPACE,
          name: 'Natural-language search',
          slug: `nl-search-${randomUUID().slice(0, 8)}`,
        },
      ]);
    });
    await putDoc(
      '/decisions/marketing.md',
      'Marketing budget: we agreed to hold spend flat next quarter and move the event money to search ads.',
      true,
    );
    await putDoc(
      '/notes/offsite.md',
      'Offsite notes. The quarterly planning offsite moves to March.',
      false,
    );
    await putDoc('/notes/recipes.md', 'Lemon cake needs three eggs and a slow oven.', false);
  });

  afterAll(async () => {
    if (schemaReady) await cleanup();
    await handle.close();
  });

  function guard(ctx: TestContext): boolean {
    if (!schemaReady) {
      ctx.skip(`tenant schema ${TENANT_SCHEMA} not migrated — run \`yarn db:migrate\``);
      return false;
    }
    return true;
  }

  it('answers lexically, saying why, and finds the chunked document by its words', async (ctx: TestContext) => {
    if (!guard(ctx)) return;
    const output = await search(QUESTION);
    expect(output['lexicalOnly']).toMatch(/keyword-only/);
    expect(paths(output)).toContain('/decisions/marketing.md');
  });

  it("finds an unchunked document by any of the question's words", async (ctx: TestContext) => {
    if (!guard(ctx)) return;
    const output = await search('When is the planning offsite happening this year?');
    expect(paths(output)).toEqual(['/notes/offsite.md']);
  });

  it('still returns nothing for a question none of whose words any document holds', async (ctx: TestContext) => {
    if (!guard(ctx)) return;
    const output = await search('Who owns the kubernetes cluster upgrade?');
    expect(paths(output)).toEqual([]);
  });
});
