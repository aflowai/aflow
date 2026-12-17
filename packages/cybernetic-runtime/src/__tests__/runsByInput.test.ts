/**
 * `workflow.run.list` narrowed by `succeeded`: the run must have succeeded in
 * every named task, and a named output is read from the payload the task
 * recorded and compared as recorded. The statement is rendered for real over
 * a fake client; only the rows and the payloads are scripted.
 */
import { describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres';
import type { Database } from '@aflow/database';
import { WORKFLOW_RUN_LIST_LIMIT_MAX, WorkflowRunListInputSchema } from '@aflow/schemas';
import { listRunsByInput } from '../runsByInput.js';

const TENANT_ID = 'a0000000-0000-0000-0000-000000000001';
const SPACE_ID = 'b0000000-0000-0000-0000-000000000001';
const SESSION_ID = 'c0000000-0000-0000-0000-000000000001';
const HEAD = 'c'.repeat(40);

function fakeDb(runs: unknown[]): {
  db: Database;
  queries: string[];
  parameters: unknown[][];
} {
  const queries: string[] = [];
  const parameters: unknown[][] = [];
  const client: object = Object.assign(
    () => {
      throw new Error('tagged-template query is not expected');
    },
    {
      unsafe: (query: string, params: unknown[] = []) => {
        queries.push(query);
        parameters.push(params);
        const answer = query.includes('FROM workflow_runs r') ? runs : [];
        return Object.assign(Promise.resolve(answer), { values: () => Promise.resolve(answer) });
      },
      begin: (fn: (tx: unknown) => Promise<unknown>) => fn(client),
      options: { parsers: {}, serializers: {} },
    },
  );
  return { db: drizzle(client as unknown as postgres.Sql), queries, parameters };
}

function run(id: string, outputRef: string): Record<string, unknown> {
  return {
    run_id: id,
    status: 'completed',
    started_at: '2026-10-18T07:00:00.000Z',
    session_id: null,
    plan_node_id: null,
    output_ref_0: outputRef,
    driven_by_live_conversation: false,
  };
}

const PUSHED_HEAD = {
  slug: 'publish-local-changes',
  input: { field: 'branch', equals: 'aflow/x' },
  succeeded: [
    { taskId: 'push' },
    { taskId: 'commit', output: { path: 'commit.sha', equals: HEAD } },
  ],
  status: ['completed', 'failed', 'cancelled'],
  limit: 1,
};

describe('workflow.run.list — the runs that succeeded in named tasks', () => {
  it('lists the newest run whose recorded output holds the value, past newer ones that recorded another', async () => {
    const recorded: Record<string, unknown> = {
      'inline:newest': { commit: { sha: 'd'.repeat(40) } },
      'inline:pushed-head': { commit: { sha: HEAD } },
      'inline:older': { commit: { sha: HEAD } },
    };
    const retrieve = vi.fn((ref: string) => Promise.resolve(recorded[ref]));
    const { db, queries, parameters } = fakeDb([
      run('00000000-0000-4000-8000-000000000003', 'inline:newest'),
      run('00000000-0000-4000-8000-000000000002', 'inline:pushed-head'),
      run('00000000-0000-4000-8000-000000000001', 'inline:older'),
    ]);

    const listed = await listRunsByInput({
      db,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: WorkflowRunListInputSchema.parse(PUSHED_HEAD),
      payloadStore: { retrieve } as never,
    });

    expect(listed.runs.map((r) => r.id)).toEqual(['00000000-0000-4000-8000-000000000002']);
    expect(listed.hasMore).toBe(true);
    expect(retrieve.mock.calls.map(([ref]) => ref)).toEqual([
      'inline:newest',
      'inline:pushed-head',
    ]);
    const index = queries.findIndex((query) => query.includes('FROM workflow_runs r'));
    const statement = queries[index]!;
    expect(statement.match(/FROM workflow_run_tasks t/g)).toHaveLength(3);
    expect(statement).toContain("t.status = 'succeeded'");
    expect(statement).toContain('AS output_ref_0');
    expect(parameters[index]).toEqual(
      expect.arrayContaining(['push', 'commit', WORKFLOW_RUN_LIST_LIMIT_MAX + 1]),
    );
  });

  it('passes over a run whose recorded output can no longer be read, and lists the next that holds the value', async () => {
    const retrieve = vi.fn((ref: string) =>
      ref === 'inline:expired'
        ? Promise.reject(new Error('payload expired'))
        : Promise.resolve({ commit: { sha: HEAD } }),
    );
    const { db } = fakeDb([
      run('00000000-0000-4000-8000-000000000002', 'inline:expired'),
      run('00000000-0000-4000-8000-000000000001', 'inline:pushed-head'),
    ]);

    const listed = await listRunsByInput({
      db,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: WorkflowRunListInputSchema.parse(PUSHED_HEAD),
      payloadStore: { retrieve } as never,
    });

    expect(listed.runs.map((r) => r.id)).toEqual(['00000000-0000-4000-8000-000000000001']);
    expect(listed.hasMore).toBe(false);
  });

  it('reads no payload and lists one page where no output is named', async () => {
    const retrieve = vi.fn();
    const { db, parameters, queries } = fakeDb([
      run('00000000-0000-4000-8000-000000000002', 'inline:x'),
    ]);

    const listed = await listRunsByInput({
      db,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: WorkflowRunListInputSchema.parse({ ...PUSHED_HEAD, succeeded: [{ taskId: 'push' }] }),
      payloadStore: { retrieve } as never,
    });

    expect(listed.runs).toHaveLength(1);
    expect(listed.hasMore).toBe(false);
    expect(retrieve).not.toHaveBeenCalled();
    const index = queries.findIndex((query) => query.includes('FROM workflow_runs r'));
    expect(queries[index]).not.toContain('output_ref_0');
    expect(parameters[index]).toContain(2);
  });

  it("lists only the runs the pull request's recorded owner started, while it can act, a failed one excluded", async () => {
    const owner = '00000000-0000-4000-8000-0000000000aa';
    const owned = WorkflowRunListInputSchema.parse({
      slug: 'publish-local-changes',
      input: { field: 'branch', equals: 'aflow/x' },
      startedByActingOwnerOf: 'https://github.com/AflowAI/Aflow/pull/276',
      limit: 1,
    });
    const { db, queries, parameters } = fakeDb([]);
    await listRunsByInput({
      db,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: owned,
      pullRequestOwner: owner,
    });
    const index = queries.findIndex((query) => query.includes('FROM workflow_runs r'));
    const statement = queries[index]!;
    const where = statement.slice(statement.indexOf('WHERE'));
    expect(where).toContain('r.session_id =');
    expect(where).toContain('"sessions"."target_system_role"');
    expect(where).toContain('not in');
    expect(parameters[index]).toEqual(
      expect.arrayContaining([owner, 'SUCCEEDED', 'CANCELLED', 'FAILED']),
    );

    // A pull request the loop records no owner for has no owner's runs, and nothing is read.
    const { db: unowned, queries: none } = fakeDb([]);
    expect(
      await listRunsByInput({
        db: unowned,
        tenantId: TENANT_ID,
        spaceId: SPACE_ID,
        sessionId: SESSION_ID,
        query: owned,
        pullRequestOwner: null,
      }),
    ).toEqual({ runs: [], hasMore: false });
    expect(none.some((query) => query.includes('FROM workflow_runs r'))).toBe(false);

    // The caller reads the owner. A query naming the filter without it is refused.
    await expect(
      listRunsByInput({
        db: unowned,
        tenantId: TENANT_ID,
        spaceId: SPACE_ID,
        sessionId: SESSION_ID,
        query: owned,
      }),
    ).rejects.toThrow(/read the owner/);

    const { db: unfiltered, queries: plain } = fakeDb([]);
    const { startedByActingOwnerOf: _filter, ...everyone } = owned;
    await listRunsByInput({
      db: unfiltered,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: everyone,
    });
    const read = plain.find((query) => query.includes('FROM workflow_runs r'))!;
    expect(read.slice(read.indexOf('WHERE'))).not.toContain('target_system_role');
  });

  it('refuses the owner filter beside a pull request selector, or naming no pull request', () => {
    expect(
      WorkflowRunListInputSchema.safeParse({
        servingNodeOfPullRequest: 'https://github.com/o/r/pull/1',
        startedByActingOwnerOf: 'https://github.com/o/r/pull/1',
      }).success,
    ).toBe(false);
    expect(
      WorkflowRunListInputSchema.safeParse({
        slug: 'publish-local-changes',
        input: { field: 'branch', equals: 'aflow/x' },
        startedByActingOwnerOf: 'aflow/x',
      }).success,
    ).toBe(false);
  });

  it('lists a run whose recorded output holds any one value of a `oneOf`, a `null` among them matching an output that holds nothing there', async () => {
    const recorded: Record<string, unknown> = {
      'inline:brief': { reviewed: { depth: 'brief' } },
      'inline:deep': { reviewed: { depth: 'deep' } },
      'inline:absent': { reviewed: {} },
    };
    const retrieve = vi.fn((ref: string) => Promise.resolve(recorded[ref]));
    const byDepth = (oneOf: Array<string | null>) =>
      WorkflowRunListInputSchema.parse({
        ...PUSHED_HEAD,
        succeeded: [{ taskId: 'review-commit', output: { path: 'reviewed.depth', oneOf } }],
        limit: 3,
      });
    const rows = [
      run('00000000-0000-4000-8000-000000000003', 'inline:brief'),
      run('00000000-0000-4000-8000-000000000002', 'inline:deep'),
      run('00000000-0000-4000-8000-000000000001', 'inline:absent'),
    ];
    const list = async (oneOf: Array<string | null>) =>
      (
        await listRunsByInput({
          db: fakeDb(rows).db,
          tenantId: TENANT_ID,
          spaceId: SPACE_ID,
          sessionId: SESSION_ID,
          query: byDepth(oneOf),
          payloadStore: { retrieve } as never,
        })
      ).runs.map((r) => r.id);

    expect(await list(['standard', 'deep', null])).toEqual([
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
    ]);
    expect(await list(['deep'])).toEqual(['00000000-0000-4000-8000-000000000002']);
  });

  it('lists a run whose recorded outputs at several paths hold one combination of a `oneOf` together', async () => {
    const recorded: Record<string, unknown> = {
      'inline:standard-capped': { reviewed: { depth: 'standard', maxTurns: 8 } },
      'inline:brief-capped': { reviewed: { depth: 'brief', maxTurns: 8 } },
      'inline:standard': { reviewed: { depth: 'standard' } },
    };
    const retrieve = vi.fn((ref: string) => Promise.resolve(recorded[ref]));
    const rows = [
      run('00000000-0000-4000-8000-000000000003', 'inline:standard-capped'),
      run('00000000-0000-4000-8000-000000000002', 'inline:brief-capped'),
      run('00000000-0000-4000-8000-000000000001', 'inline:standard'),
    ];
    const { runs } = await listRunsByInput({
      db: fakeDb(rows).db,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: WorkflowRunListInputSchema.parse({
        ...PUSHED_HEAD,
        succeeded: [
          {
            taskId: 'review-commit',
            output: {
              paths: ['reviewed.depth', 'reviewed.maxTurns'],
              oneOf: [
                ['brief', 8],
                ['standard', null],
              ],
            },
          },
        ],
        limit: 3,
      }),
      payloadStore: { retrieve } as never,
    });
    // `standard` with a budget is neither combination, though each value is in one.
    expect(runs.map((r) => r.id)).toEqual([
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000001',
    ]);
  });

  it('refuses outputs compared together where a combination does not list one value per path', () => {
    for (const oneOf of [[['standard']], [['standard', null, 'x']]]) {
      expect(
        WorkflowRunListInputSchema.safeParse({
          ...PUSHED_HEAD,
          succeeded: [
            {
              taskId: 'review-commit',
              output: { paths: ['reviewed.depth', 'reviewed.maxTurns'], oneOf },
            },
          ],
        }).success,
      ).toBe(false);
    }
  });

  it('refuses an output naming both `equals` and `oneOf`, or neither', () => {
    for (const output of [
      { path: 'reviewed.depth', equals: 'deep', oneOf: ['deep'] },
      { path: 'reviewed.depth' },
    ]) {
      expect(
        WorkflowRunListInputSchema.safeParse({
          ...PUSHED_HEAD,
          succeeded: [{ taskId: 'review-commit', output }],
        }).success,
      ).toBe(false);
    }
  });

  it('refuses to compare an output with no payload store to read it from', async () => {
    const { db } = fakeDb([run('00000000-0000-4000-8000-000000000002', 'inline:x')]);
    await expect(
      listRunsByInput({
        db,
        tenantId: TENANT_ID,
        spaceId: SPACE_ID,
        sessionId: SESSION_ID,
        query: WorkflowRunListInputSchema.parse(PUSHED_HEAD),
      }),
    ).rejects.toThrow(/payload store/);
  });
});

describe('workflow.run.list — the runs started with several inputs', () => {
  it('holds every input a list names, and any one value of a `oneOf`, a `null` among them matching an input started absent', async () => {
    const { db, queries, parameters } = fakeDb([]);
    await listRunsByInput({
      db,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: WorkflowRunListInputSchema.parse({
        slug: 'review-local-changes',
        input: [
          { field: 'from', equals: HEAD },
          { field: 'bindingId', equals: 'folder-1' },
          { field: 'depth', oneOf: ['standard', 'deep', null] },
        ],
        status: ['completed'],
        limit: 1,
      }),
    });
    const index = queries.findIndex((query) => query.includes('FROM workflow_runs r'));
    const statement = queries[index]!;
    expect(statement.match(/'parentTaskInputs' -> 'inputs'/g)).toHaveLength(5);
    expect(statement).toMatch(
      /\(\(r\.metadata -> 'parentTaskInputs' -> 'inputs' -> \$\d+\) = \$\d+::jsonb OR \(r\.metadata -> 'parentTaskInputs' -> 'inputs' -> \$\d+\) = \$\d+::jsonb OR \(r\.metadata -> 'parentTaskInputs' -> 'inputs' -> \$\d+\) IS NULL\)/,
    );
    expect(parameters[index]).toEqual(
      expect.arrayContaining([
        'from',
        JSON.stringify(HEAD),
        'bindingId',
        JSON.stringify('folder-1'),
        'depth',
        JSON.stringify('standard'),
        JSON.stringify('deep'),
      ]),
    );
  });

  it('holds inputs compared together where every field holds its value of one combination, a `null` matching an input started absent', async () => {
    const { db, queries, parameters } = fakeDb([]);
    await listRunsByInput({
      db,
      tenantId: TENANT_ID,
      spaceId: SPACE_ID,
      sessionId: SESSION_ID,
      query: WorkflowRunListInputSchema.parse({
        slug: 'review-local-changes',
        input: [
          { field: 'from', equals: HEAD },
          {
            fields: ['depth', 'maxTurns'],
            oneOf: [
              ['brief', 8],
              ['deep', null],
            ],
          },
        ],
        status: ['completed'],
        limit: 1,
      }),
    });
    const index = queries.findIndex((query) => query.includes('FROM workflow_runs r'));
    const statement = queries[index]!;
    const input = String.raw`\(r\.metadata -> 'parentTaskInputs' -> 'inputs' -> \$\d+\)`;
    expect(statement).toMatch(
      new RegExp(
        String.raw`\(\(${input} = \$\d+::jsonb AND ${input} = \$\d+::jsonb\) OR \(${input} = \$\d+::jsonb AND ${input} IS NULL\)\)`,
      ),
    );
    expect(parameters[index]).toEqual(
      expect.arrayContaining([
        'depth',
        'maxTurns',
        JSON.stringify('brief'),
        JSON.stringify(8),
        JSON.stringify('deep'),
      ]),
    );
  });

  it('refuses inputs compared together where a combination does not list one value per field', () => {
    for (const oneOf of [[['deep']], [['deep', null, 'x']]]) {
      expect(
        WorkflowRunListInputSchema.safeParse({
          slug: 'review-local-changes',
          input: [{ fields: ['depth', 'maxTurns'], oneOf }],
        }).success,
      ).toBe(false);
    }
  });

  it('refuses a run input naming both `equals` and `oneOf`, or neither', () => {
    const query = { slug: 'review-local-changes' };
    for (const condition of [
      { field: 'depth', equals: 'deep', oneOf: ['deep'] },
      { field: 'depth' },
    ]) {
      expect(WorkflowRunListInputSchema.safeParse({ ...query, input: condition }).success).toBe(
        false,
      );
      expect(WorkflowRunListInputSchema.safeParse({ ...query, input: [condition] }).success).toBe(
        false,
      );
    }
  });
});
