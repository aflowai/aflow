import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExecutorContext } from '@aflow/executor-runtime';
import type { MemoryDoc, MemoryDocRepository } from '@aflow/database';
import { MemoryPutInputSchema, MemoryPutOutputSchema, type AflowError } from '@aflow/schemas';
import { computeContentHash } from '@aflow/memory-store';
import { handlePut } from '../memory/handlers/put.js';
import type { MemoryHandlerDeps } from '../memory/handlers/types.js';

const writeMemoryDoc = vi.fn();
vi.mock('@aflow/memory-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/memory-store')>();
  return { ...actual, writeMemoryDoc: (...args: unknown[]) => writeMemoryDoc(...args) };
});

const SPACE_ID = '00000000-0000-0000-0000-0000000000aa';
const DOC_ID = '00000000-0000-0000-0000-0000000000bb';
const SEARCH_CALL = 'df5cd0c3a8fd49ba8445e7aa8e102c97_0';
const SEARCH_OUTPUT = { results: [{ operationId: 'memory.store.put', score: 0.92 }] };

function makeDeps(
  index: Record<string, unknown>,
  payloads: Record<string, unknown>,
): MemoryHandlerDeps {
  const runtimeState = { variables: { _tool_outputs: { ref: { kind: 'inline', value: index } } } };
  return {
    spaceId: SPACE_ID,
    redis: { hget: vi.fn(async () => JSON.stringify(runtimeState)) },
    payloadStore: { retrieve: vi.fn(async (ref: string) => payloads[ref]) },
    linkRepo: {},
  } as unknown as MemoryHandlerDeps;
}

const searchDeps = (): MemoryHandlerDeps =>
  makeDeps(
    {
      [SEARCH_CALL]: {
        ref: 'payload:search',
        stepId: 'virtual_catalog_tool_search',
        operation: 'catalog.tool.search',
        fields: ['results'],
      },
    },
    { 'payload:search': SEARCH_OUTPUT },
  );

function makeCtx(): { ctx: ExecutorContext; written: Record<string, unknown> } {
  const written: Record<string, unknown> = {};
  const ctx = {
    tenantId: 'tenant-1',
    runId: 'run-1',
    stepExecutionId: 'step-1',
    job: { stepId: 'virtual_memory_store_put_0b8c81ea', spaceId: SPACE_ID },
    writePayload: vi.fn(async (kind: string, data: unknown) => {
      written[kind] = data;
      return `payload:${kind}`;
    }),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as ExecutorContext;
  return { ctx, written };
}

function makeRepo(existing: Partial<MemoryDoc> | null): MemoryDocRepository {
  return {
    getByPath: vi.fn(async () => existing),
  } as unknown as MemoryDocRepository;
}

function putInput(fromPath: string, fields: Record<string, unknown> = {}) {
  return MemoryPutInputSchema.parse({ path: '/notes/plan.md', content: { fromPath }, ...fields });
}

/** The document a default fromPath put of the search output leaves behind. */
function storedSearchCopy(): Partial<MemoryDoc> {
  return {
    path: '/notes/plan.md',
    contentHash: computeContentHash(JSON.stringify(SEARCH_OUTPUT)),
    docType: 'text',
    mimeType: 'text/plain',
    tags: [],
    summary: null,
    semanticType: null,
    indexingMode: 'auto',
  };
}

describe('memory.store.put content.fromPath', () => {
  beforeEach(() => {
    writeMemoryDoc.mockReset();
    writeMemoryDoc.mockImplementation(
      async (params: { path: string; content: { text: string } }) => ({
        doc: {
          id: DOC_ID,
          path: params.path,
          currentVersion: 1,
          contentHash: computeContentHash(params.content.text),
          sizeBytes: params.content.text.length,
          embeddingStatus: 'pending',
        },
        contentHash: computeContentHash(params.content.text),
        inlineContent: params.content.text,
        payloadRef: null,
        preview: null,
        derivationReport: null,
      }),
    );
  });

  it('states the source kind, operation and first line of what fromPath resolved to', async () => {
    const { ctx, written } = makeCtx();
    const result = await handlePut(
      ctx,
      makeRepo(null),
      putInput(`/run/outputs/${SEARCH_CALL}`),
      searchDeps(),
    );

    expect(result.status).toBe('SUCCEEDED');
    const output = MemoryPutOutputSchema.parse(written['output']);
    expect(output.copiedFrom).toEqual({
      fromPath: `/run/outputs/${SEARCH_CALL}`,
      sourceKind: 'run_output',
      sourceOperation: 'catalog.tool.search',
      sourceToolCallId: SEARCH_CALL,
      firstLine: JSON.stringify(SEARCH_OUTPUT),
    });
  });

  it('states a memory document source and cuts a long first line short', async () => {
    const { ctx, written } = makeCtx();
    const longLine = 'x'.repeat(400);
    const repo = {
      getByPath: vi.fn(async (path: string) =>
        path === '/notes/source.md'
          ? {
              id: DOC_ID,
              path,
              mimeType: 'text/markdown',
              sizeBytes: 402,
              inlineContent: `\n${longLine}\nsecond`,
              payloadRef: null,
              spaceId: SPACE_ID,
              contentHash: 'other',
            }
          : null,
      ),
    } as unknown as MemoryDocRepository;

    const result = await handlePut(ctx, repo, putInput('/notes/source.md'), makeDeps({}, {}));

    expect(result.status).toBe('SUCCEEDED');
    const output = MemoryPutOutputSchema.parse(written['output']);
    expect(output.copiedFrom?.sourceKind).toBe('memory_doc');
    expect(output.copiedFrom?.firstLine).toBe(`${'x'.repeat(160)}…`);
  });

  it('fails the write when fromPath names no tool call', async () => {
    const { ctx } = makeCtx();
    const result = await handlePut(
      ctx,
      makeRepo(null),
      putInput('/run/outputs/0000000000000000000000000000beef_3'),
      searchDeps(),
    );

    expect(result.status).toBe('FAILED');
    expect(writeMemoryDoc).not.toHaveBeenCalled();
  });

  it('fails the write when fromPath resolves to empty content', async () => {
    const { ctx } = makeCtx();
    const deps = makeDeps(
      {
        call_empty: {
          ref: 'payload:empty',
          stepId: 's',
          operation: 'compute.sandbox.exec',
          fields: [],
        },
      },
      { 'payload:empty': null },
    );
    const result = await handlePut(ctx, makeRepo(null), putInput('/run/outputs/call_empty'), deps);

    expect(result.status).toBe('FAILED');
    if (result.status !== 'FAILED') return;
    expect((result.error as AflowError).message).toContain('compute.sandbox.exec');
    expect(writeMemoryDoc).not.toHaveBeenCalled();
  });

  it.each([
    ['tags', { tags: ['desk'] }, { tags: ['desk'] }],
    ['summary', { summary: 'Search hits' }, { summary: 'Search hits' }],
    ['semanticType', { semanticType: 'search_result' }, { semanticType: 'search_result' }],
    ['mimeType', { mimeType: 'application/json' }, { mimeType: 'application/json' }],
    ['docType', { docType: 'json' }, { docType: 'json' }],
    ['indexing', { indexing: 'disabled' }, { indexing: 'disabled' }],
  ])(
    'writes a fromPath upsert that keeps the bytes but changes %s',
    async (_field, fields, written) => {
      const { ctx } = makeCtx();
      const result = await handlePut(
        ctx,
        makeRepo(storedSearchCopy()),
        putInput(`/run/outputs/${SEARCH_CALL}`, fields),
        searchDeps(),
      );

      expect(result.status).toBe('SUCCEEDED');
      expect(writeMemoryDoc).toHaveBeenCalledTimes(1);
      expect(writeMemoryDoc.mock.calls[0]?.[0]).toMatchObject({
        content: { kind: 'text', text: JSON.stringify(SEARCH_OUTPUT) },
        ...written,
      });
    },
  );

  it('fails a fromPath put identical in content and metadata as MEMORY_UNCHANGED, naming the source', async () => {
    const { ctx } = makeCtx();
    const result = await handlePut(
      ctx,
      makeRepo(storedSearchCopy()),
      putInput(`/run/outputs/${SEARCH_CALL}`),
      searchDeps(),
    );

    expect(result.status).toBe('FAILED');
    if (result.status !== 'FAILED') return;
    const message = (result.error as AflowError).message;
    expect(message).toContain('MEMORY_UNCHANGED');
    expect(message).toContain('catalog.tool.search');
    expect(message).toContain('"{\\"results\\"');
    expect(writeMemoryDoc).not.toHaveBeenCalled();
  });

  it('passes inline content through to the write unchanged, with no fromPath report', async () => {
    const { ctx, written } = makeCtx();
    const input = MemoryPutInputSchema.parse({
      path: '/notes/plan.md',
      content: { inlineText: '# Plan\nBuy low.' },
    });
    const result = await handlePut(ctx, makeRepo(null), input, searchDeps());

    expect(result.status).toBe('SUCCEEDED');
    expect(writeMemoryDoc.mock.calls[0]?.[0]).toMatchObject({
      content: { kind: 'text', text: '# Plan\nBuy low.' },
    });
    expect((written['output'] as Record<string, unknown>)['copiedFrom']).toBeUndefined();
  });
});
