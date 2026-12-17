import { describe, it, expect } from 'vitest';
import { getTableName, type Table } from 'drizzle-orm';
import type { ExecutorContext, StepResult } from '@aflow/executor-runtime';
import { ApiCallHandler } from './ApiCallHandler.js';
import { ensureSpaceLoaded } from './spaceLoader.js';
import { spaceScopeKey, type ApiHandlerStores } from './types.js';

const TENANT_ID = 'a0000000-0000-0000-0000-000000000001';
const SPACE_ID = 'b0000000-0000-4000-8000-000000000001';

/** `columns` names the keys the select asked for, or none for a whole-row select. */
type RelationReader = (relation: string, columns: string[]) => Array<Record<string, unknown>>;

function stores(): ApiHandlerStores {
  return {
    definitionStore: new Map(),
    invalidDefinitions: new Map(),
    bindingStore: new Map(),
    credentialStore: new Map(),
    loadedAtMs: new Map(),
    loadPromises: new Map(),
    tenantPolicyCache: {
      load: () => Promise.resolve({ mode: 'open', allowlist: [] }),
      peek: () => undefined,
    },
    catalogGrantStore: new Map(),
    spaceWritePolicyStore: new Map(),
    spaceLocalServersStore: new Map(),
    simulationStore: new Map(),
    simulationLoadPromises: new Map(),
    simulationSnapshotStore: new Map(),
  } as unknown as ApiHandlerStores;
}

/** postgres.js reports the SQLSTATE on `code`; drizzle rethrows it as `cause`. */
function driverError(message: string, code?: string): Error {
  const inner =
    code !== undefined ? Object.assign(new Error(message), { code }) : new Error(message);
  return Object.assign(new Error('Failed query'), { cause: inner });
}

function fakeDb(read: RelationReader): unknown {
  const tx = {
    execute: () => Promise.resolve(undefined),
    select: (fields?: Record<string, unknown>) => ({
      from: (table: Table) => {
        const rows = () =>
          Promise.resolve().then(() => read(getTableName(table), Object.keys(fields ?? {})));
        const chain = {
          where: () => {
            const pending = rows();
            return Object.assign(pending, { limit: () => pending });
          },
        };
        return chain;
      },
    }),
  };
  return { ...tx, transaction: (cb: (tx: unknown) => Promise<unknown>) => cb(tx) };
}

function simulatedBindingRow(): Record<string, unknown> {
  return {
    bindingId: 'bnd-sim',
    apiId: 'alpaca-account-read',
    name: 'Simulated Alpaca',
    scopeJson: { tenantId: TENANT_ID, spaceId: SPACE_ID },
    authJson: { type: 'none' },
    egressPolicyJson: { allowedHosts: ['api.example.com'] },
    fulfillmentMode: 'simulated',
    simulationId: 'sim-1',
    enabled: 1,
  };
}

describe('loadSpaceData relation reads', () => {
  it('reads the fulfillment columns in one pass, with no pre-migration retry', async () => {
    const s = stores();
    await ensureSpaceLoaded(
      s,
      { db: fakeDb((relation) => (relation === 'api_bindings' ? [simulatedBindingRow()] : [])) },
      TENANT_ID,
      SPACE_ID,
    );

    const loaded = s.bindingStore.get(spaceScopeKey(TENANT_ID, SPACE_ID));
    expect(loaded).toHaveLength(1);
    expect(loaded?.[0]?.fulfillment).toEqual({ mode: 'simulated', simulationId: 'sim-1' });
  });

  it('propagates a failure that is not an absent relation instead of emptying the space', async () => {
    const s = stores();
    const db = fakeDb((relation) => {
      if (relation === 'api_bindings') throw driverError('connection terminated unexpectedly');
      return [];
    });

    await expect(ensureSpaceLoaded(s, { db }, TENANT_ID, SPACE_ID)).rejects.toThrow('Failed query');
    expect(s.bindingStore.has(spaceScopeKey(TENANT_ID, SPACE_ID))).toBe(false);
    expect(s.loadedAtMs.has(spaceScopeKey(TENANT_ID, SPACE_ID))).toBe(false);
  });

  it('propagates a permission error on the write-policy read', async () => {
    const s = stores();
    const db = fakeDb((relation) => {
      if (relation === 'spaces') throw driverError('permission denied for table spaces', '42501');
      return [];
    });

    await expect(ensureSpaceLoaded(s, { db }, TENANT_ID, SPACE_ID)).rejects.toThrow('Failed query');
  });

  it('tolerates an absent column on the write-policy read', async () => {
    const s = stores();
    const db = fakeDb((relation) => {
      if (relation === 'spaces') {
        throw driverError('column "write_policy" does not exist', '42703');
      }
      return [];
    });

    await ensureSpaceLoaded(s, { db }, TENANT_ID, SPACE_ID);
    expect(s.loadedAtMs.has(spaceScopeKey(TENANT_ID, SPACE_ID))).toBe(true);
  });
});

describe('the space write policy reaches the handler write-approval gate', () => {
  const API_ID = 'refunds';

  function writeDefinitionRow(tier: 'low' | 'medium' = 'medium'): Record<string, unknown> {
    return {
      definitionJson: {
        apiId: API_ID,
        name: 'Refunds',
        baseUrl: 'https://api.example.com',
        endpoints: [
          {
            endpointId: 'createRefund',
            name: 'Create refund',
            method: 'POST',
            pathTemplate: '/refunds',
            params: [],
            writeRiskTier: tier,
          },
        ],
      },
    };
  }

  function spaceDb(
    spacesRows: Array<Record<string, unknown>>,
    tier: 'low' | 'medium' = 'medium',
    readSpaces?: RelationReader,
  ): unknown {
    return fakeDb((relation, columns) => {
      if (relation === 'api_definitions') return [writeDefinitionRow(tier)];
      if (relation === 'api_bindings') return [{ ...simulatedBindingRow(), apiId: API_ID }];
      if (relation === 'spaces') return readSpaces ? readSpaces(relation, columns) : spacesRows;
      return [];
    });
  }

  async function callWrite(db: unknown): Promise<{
    result: StepResult;
    written: Array<{ kind: string; data: unknown }>;
  }> {
    const written: Array<{ kind: string; data: unknown }> = [];
    const noop = () => undefined;
    const ctx = {
      tenantId: TENANT_ID,
      runId: 'c0000000-0000-4000-8000-000000000001',
      stepExecutionId: 'step-1',
      operationId: 'api.http.call',
      job: {
        tenantId: TENANT_ID,
        spaceId: SPACE_ID,
        operationId: 'api.http.call',
        inputRef: 'inline:input',
      },
      readPayload: () => Promise.resolve({ apiId: API_ID, endpointId: 'createRefund' }),
      writePayload: (kind: string, data: unknown) => {
        written.push({ kind, data });
        return Promise.resolve(`ref:${kind}`);
      },
      log: { debug: noop, info: noop, warn: noop, error: noop },
    } as unknown as ExecutorContext;

    // Redis answers as for a live session: no dry run, and no approval on
    // record. A write whose session the handler cannot read is never sent.
    const redis = { hget: () => Promise.resolve(null), get: () => Promise.resolve(null) };
    const result = await new ApiCallHandler({ db, redis }).execute(ctx);
    return { result, written };
  }

  it('lets a medium write through when the space lowered medium', async () => {
    const { result, written } = await callWrite(
      spaceDb([{ writePolicy: { requireApprovalByTier: { medium: false } } }]),
    );

    expect(result.status).not.toBe('PAUSED');
    expect(written.some((w) => w.kind === 'input_request')).toBe(false);
    // The handler is built without a payload store, so a call that
    // clears the gate fails on the simulated branch just past it — proof the
    // gate was reached and passed, not that resolution failed before it.
    expect(result.status).toBe('FAILED');
    if (result.status !== 'FAILED') return;
    expect(result.error.message).toMatch(/simulated call requires/);
  });

  // Plan 345 D: the autonomy `full` ungates medium unless the write policy gates it.
  it('lets a medium write through under the autonomy full and a null policy', async () => {
    const { result, written } = await callWrite(
      spaceDb([{ writePolicy: null, autonomyPolicy: { autonomy: 'full' } }]),
    );

    expect(written.some((w) => w.kind === 'input_request')).toBe(false);
    expect(result.status).toBe('FAILED');
    if (result.status !== 'FAILED') return;
    expect(result.error.message).toMatch(/simulated call requires/);
  });

  // A space that never chose its autonomy reads as `ratify`, so it keeps the medium gate.
  it.each([
    ['no stored autonomy and a null policy', [{ writePolicy: null, autonomyPolicy: null }]],
    ['an absent space row', []],
    [
      'the autonomy ratify and a null policy',
      [{ writePolicy: null, autonomyPolicy: { autonomy: 'ratify' } }],
    ],
    [
      'the autonomy full and a policy that gates medium',
      [
        {
          writePolicy: { requireApprovalByTier: { medium: true } },
          autonomyPolicy: { autonomy: 'full' },
        },
      ],
    ],
  ])('pauses a medium write for approval under %s', async (_label, spacesRows) => {
    const { result, written } = await callWrite(spaceDb(spacesRows));

    expect(result.status).toBe('PAUSED');
    expect(written.find((w) => w.kind === 'input_request')?.data).toMatchObject({
      kind: 'write_approval',
      target: 'api',
      endpointId: 'createRefund',
      writeRiskTier: 'medium',
    });
  });

  // A schema short of migration 239 has no autonomy_policy. The stored write
  // policy is read all the same, so a gate on low-tier writes still holds.
  it('keeps a stored write policy that gates low writes where the schema has no autonomy column', async () => {
    const spacesRead: string[][] = [];
    const db = spaceDb([], 'low', (_relation, columns) => {
      spacesRead.push(columns);
      if (columns.includes('autonomyPolicy')) {
        throw driverError('column "autonomy_policy" does not exist', '42703');
      }
      return [{ writePolicy: { requireApprovalByTier: { low: true } } }];
    });

    const { result, written } = await callWrite(db);

    expect(spacesRead).toEqual([['writePolicy'], ['autonomyPolicy']]);
    expect(result.status).toBe('PAUSED');
    expect(written.find((w) => w.kind === 'input_request')?.data).toMatchObject({
      kind: 'write_approval',
      target: 'api',
      endpointId: 'createRefund',
      writeRiskTier: 'low',
    });
  });

  it('sends no autonomy read where the schema has no write policy column either', async () => {
    const spacesRead: string[][] = [];
    const db = spaceDb([], 'medium', (_relation, columns) => {
      spacesRead.push(columns);
      throw driverError('column "write_policy" does not exist', '42703');
    });

    const { result } = await callWrite(db);

    expect(spacesRead).toEqual([['writePolicy']]);
    expect(result.status).toBe('PAUSED');
  });
});

describe("the space's Local servers setting", () => {
  function settingDb(readSpaces: RelationReader): unknown {
    return fakeDb((relation, columns) =>
      relation === 'spaces' ? readSpaces(relation, columns) : [],
    );
  }

  it('is loaded with the space slice', async () => {
    const s = stores();
    await ensureSpaceLoaded(
      s,
      { db: settingDb(() => [{ allowLocalServers: true }]) },
      TENANT_ID,
      SPACE_ID,
    );
    expect(s.spaceLocalServersStore.get(spaceScopeKey(TENANT_ID, SPACE_ID))).toBe(true);
  });

  it('reads as off where the schema has no such column, and the load still completes', async () => {
    const s = stores();
    await ensureSpaceLoaded(
      s,
      {
        db: settingDb((_relation, columns) => {
          if (columns.includes('allowLocalServers')) {
            throw driverError('column "allow_local_servers" does not exist', '42703');
          }
          return [{ writePolicy: null, autonomyPolicy: null }];
        }),
      },
      TENANT_ID,
      SPACE_ID,
    );
    expect(s.spaceLocalServersStore.get(spaceScopeKey(TENANT_ID, SPACE_ID))).toBe(false);
    expect(s.loadedAtMs.has(spaceScopeKey(TENANT_ID, SPACE_ID))).toBe(true);
  });
});
