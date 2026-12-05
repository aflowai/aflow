import { describe, expect, it, vi } from 'vitest';
import type { TenantId, WorkflowTask, Workflow } from '@aflow/schemas';
import type { WorkflowTaskRow } from '@aflow/cybernetic-runtime';
import { getSkillCatalogEntry } from '@aflow/platform-artifacts';
import { buildDryRunHeldOutput } from '@aflow/schemas';
import { applyOpTaskOutputContract } from '../opTaskOutputContract.js';
import type { HarnessDeps } from '../types.js';

const TENANT = '00000000-0000-0000-0000-000000000001' as TenantId;
const RUN_ID = 'run-1';
const TASK_ID = 'poll-lb';
const ATTEMPT = 1;
const RAW_REF = 'ref:raw-output';
const INPUT_REF = 'ref:resolved-input';

const workflowExecution = { runId: RUN_ID, taskId: TASK_ID, attempt: ATTEMPT };

function opTaskDef(over?: Partial<WorkflowTask>): WorkflowTask {
  return {
    taskId: TASK_ID,
    name: 'Poll LB',
    goal: 'poll',
    type: 'operation',
    operation: 'mcp.tool.call',
    ...over,
  } as WorkflowTask;
}

function taskRow(over?: Partial<WorkflowTaskRow>): WorkflowTaskRow {
  return {
    id: 'row-1',
    runId: RUN_ID,
    taskId: TASK_ID,
    status: 'running',
    attempt: ATTEMPT,
    sessionId: null,
    workerSessionId: 'worker-1',
    startedAt: new Date(),
    completedAt: null,
    durationMs: null,
    costCents: null,
    metricsJson: null,
    summary: null,
    failureReason: null,
    outputRef: null,
    inputRef: INPUT_REF,
    reflectionJson: null,
    operationId: 'mcp.tool.call',
    errorCode: null,
    errorClassification: null,
    errorRetryable: null,
    failedAt: null,
    priorFailures: null,
    pollCycle: 1,
    ...over,
  } as WorkflowTaskRow;
}

function makeDeps(payloadsByRef: Record<string, unknown>) {
  const stored: Array<{ stepExecutionId: string; kind: string; data: unknown; attempt: number }> =
    [];
  let storeSeq = 0;
  const payloadStore = {
    retrieve: vi.fn((ref: string) => {
      if (ref in payloadsByRef) return Promise.resolve(payloadsByRef[ref]);
      return Promise.reject(new Error(`no payload for ${ref}`));
    }),
    store: vi.fn(
      (params: { stepExecutionId: string; kind: string; data: unknown; attempt: number }) => {
        stored.push(params);
        storeSeq += 1;
        return Promise.resolve(`ref:stored-${String(storeSeq)}`);
      },
    ),
  };
  const deps = { db: {}, redis: {}, payloadStore } as unknown as HarnessDeps;
  return { deps, stored, payloadStore };
}

const SUCCEEDED = { kind: 'succeeded' as const, outputRef: RAW_REF };

async function run(
  deps: HarnessDeps,
  taskDef: WorkflowTask | null,
  over?: { workflow?: Workflow | null; row?: Partial<WorkflowTaskRow>; dryRun?: boolean },
) {
  return applyOpTaskOutputContract(deps, {
    tenantId: TENANT,
    taskRow: taskRow(over?.row),
    workflow: over?.workflow ?? null,
    taskDef,
    workflowExecution,
    outcome: SUCCEEDED,
    ...(over?.dryRun !== undefined ? { dryRun: over.dryRun } : {}),
  });
}

describe('applyOpTaskOutputContract — pass-through lanes', () => {
  it('passes through non-operation tasks (Runner terminals validate elsewhere)', async () => {
    const { deps, payloadStore } = makeDeps({});
    const agentDef = { ...opTaskDef(), type: 'agent', operation: undefined } as WorkflowTask;
    const result = await run(deps, agentDef);
    expect(result).toEqual(SUCCEEDED);
    expect(payloadStore.retrieve).not.toHaveBeenCalled();
  });

  it('passes through when neither projection nor outputContract.schema exists', async () => {
    const { deps, payloadStore } = makeDeps({});
    const result = await run(deps, opTaskDef());
    expect(result).toEqual(SUCCEEDED);
    expect(payloadStore.retrieve).not.toHaveBeenCalled();
  });

  it('passes through on a payload retrieve failure for a VALIDATION-ONLY task (infra noise is not a violation)', async () => {
    const { deps } = makeDeps({}); // RAW_REF not present → retrieve rejects
    const result = await run(
      deps,
      opTaskDef({
        outputContract: { schema: { type: 'object', required: ['x'] } },
      }),
    );
    expect(result).toEqual(SUCCEEDED);
  });

  it('passes through when the task definition is unresolvable', async () => {
    const { deps } = makeDeps({});
    const result = await run(deps, null);
    expect(result).toEqual(SUCCEEDED);
  });
});

describe('applyOpTaskOutputContract — output validation invariant (raw)', () => {
  const SCHEMA = {
    type: 'object',
    properties: { status: { type: 'string' } },
    required: ['status'],
  };

  it('passes a conforming raw output through with the ORIGINAL ref (no new payload)', async () => {
    const { deps, stored } = makeDeps({ [RAW_REF]: { status: 'COMPLETE' } });
    const result = await run(deps, opTaskDef({ outputContract: { schema: SCHEMA } }));
    expect(result).toEqual(SUCCEEDED);
    expect(stored).toHaveLength(0);
  });

  it('pauses (task_contract_violation) on a raw output violating the schema', async () => {
    const { deps, stored } = makeDeps({ [RAW_REF]: { wrong: true } });
    const result = await run(deps, opTaskDef({ outputContract: { schema: SCHEMA } }));
    expect(result.kind).toBe('paused');
    if (result.kind !== 'paused') return;
    expect(result.taskOutputRef).toBe(RAW_REF);
    // Two persisted payloads: the structured error (kind 'error') and the
    const errorPayload = stored.find((s) => s.kind === 'error')!.data as { code: string };
    expect(errorPayload.code).toBe('OUTPUT_CONTRACT_VIOLATION');
    const contract = stored.find((s) => s.kind === 'output')!.data as {
      pauseCause: string;
      resumePrompt: string;
    };
    expect(contract.pauseCause).toBe('task_contract_violation');
    expect(contract.resumePrompt).toContain('status');
  });

  it('excludes the reserved _poll stamp from raw validation (strict schemas still pass)', async () => {
    const { deps } = makeDeps({
      [RAW_REF]: { status: 'PENDING', _poll: { cycles: 5, exhausted: true, conditionMet: false } },
    });
    const result = await run(
      deps,
      opTaskDef({ outputContract: { schema: { ...SCHEMA, additionalProperties: false } } }),
    );
    expect(result).toEqual(SUCCEEDED);
  });

  it('fails closed (OUTPUT_SCHEMA_INVALID) when the schema cannot compile', async () => {
    const { deps } = makeDeps({ [RAW_REF]: { status: 'COMPLETE' } });
    const result = await run(
      deps,
      opTaskDef({
        outputContract: { schema: { type: 'object', required: 'not-an-array' as never } },
      }),
    );
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.errorCode).toBe('OUTPUT_SCHEMA_INVALID');
    expect(result.errorRetryable).toBe(false);
  });
});

describe('applyOpTaskOutputContract — projection', () => {
  const KAGGLE_RAW = {
    status: 'COMPLETE',
    content: [{ type: 'text', text: '{"publicScore":"0.124"}' }],
  };
  const PROJECTION = {
    status: { path: 'status', onMissing: 'error' as const },
    lbValue: {
      path: 'content[0].text',
      parse: ['json' as const, 'number' as const],
      select: 'publicScore',
      onMissing: 'null' as const,
    },
  };
  const SCHEMA = {
    type: 'object',
    properties: { status: { type: 'string' }, lbValue: { type: ['number', 'null'] } },
    required: ['status', 'lbValue'],
    additionalProperties: false,
  };

  it('writes the projected object as a NEW payload and repoints the outcome', async () => {
    const { deps, stored } = makeDeps({ [RAW_REF]: KAGGLE_RAW });
    const result = await run(
      deps,
      opTaskDef({ outputProjection: PROJECTION, outputContract: { schema: SCHEMA } }),
    );
    expect(result.kind).toBe('succeeded');
    if (result.kind !== 'succeeded') return;
    expect(result.outputRef).not.toBe(RAW_REF);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.stepExecutionId).toBe(`${TASK_ID}:projected`);
    expect(stored[0]!.kind).toBe('output');
    expect(stored[0]!.data).toEqual({ status: 'COMPLETE', lbValue: 0.124 });
  });

  it('projects without a schema (projection alone is allowed)', async () => {
    const { deps, stored } = makeDeps({ [RAW_REF]: KAGGLE_RAW });
    const result = await run(deps, opTaskDef({ outputProjection: PROJECTION }));
    expect(result.kind).toBe('succeeded');
    expect(stored[0]!.data).toEqual({ status: 'COMPLETE', lbValue: 0.124 });
  });

  it("onMissing: 'null' lands null for a legitimately-absent terminal value", async () => {
    const { deps, stored } = makeDeps({
      [RAW_REF]: { status: 'ERROR', content: [{ type: 'text', text: '{"status":"ERROR"}' }] },
    });
    const result = await run(
      deps,
      opTaskDef({ outputProjection: PROJECTION, outputContract: { schema: SCHEMA } }),
    );
    expect(result.kind).toBe('succeeded');
    expect(stored[0]!.data).toEqual({ status: 'ERROR', lbValue: null });
  });

  it('carries the _poll stamp onto the projected object but validates without it', async () => {
    const stamp = { cycles: 3, exhausted: false, conditionMet: true };
    const { deps, stored } = makeDeps({ [RAW_REF]: { ...KAGGLE_RAW, _poll: stamp } });
    const result = await run(
      deps,
      opTaskDef({ outputProjection: PROJECTION, outputContract: { schema: SCHEMA } }),
    );
    // additionalProperties: false + _poll present — validation must still pass.
    expect(result.kind).toBe('succeeded');
    expect(stored[0]!.data).toEqual({ status: 'COMPLETE', lbValue: 0.124, _poll: stamp });
  });

  it('echoes fromInput fields from the resolved op input (task row inputRef)', async () => {
    const { deps, stored } = makeDeps({
      [RAW_REF]: KAGGLE_RAW,
      [INPUT_REF]: { submissionId: 'sub-42', competitionName: 'titanic' },
    });
    const result = await run(
      deps,
      opTaskDef({
        inputBindings: { submissionId: { kind: 'run_input', path: 'submissionId' } },
        outputProjection: {
          status: { path: 'status', onMissing: 'error' as const },
          submissionId: { fromInput: 'submissionId' },
        },
      }),
    );
    expect(result.kind).toBe('succeeded');
    expect(stored[0]!.data).toEqual({ status: 'COMPLETE', submissionId: 'sub-42' });
  });

  it('PROJECTION_FAILED with no resolution FAILS rather than pausing', async () => {
    const { deps, stored } = makeDeps({
      [RAW_REF]: { content: [{ type: 'text', text: '{}' }] }, // no status field
    });
    // Default fixture: no outputContract.schema (so no replaceOutputSchema) and
    // retryability 'unknown' (so re_execute is not advertisable) — a pause here
    // would have offered nothing but `fail`.
    const result = await run(deps, opTaskDef({ outputProjection: PROJECTION }));
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.errorCode).toBe('PROJECTION_FAILED');
    expect(result.errorRetryable).toBe(false);
    expect(result.failureReason).toContain('status');
    // No resume contract is written — there is nothing to resume.
    expect(stored.find((s) => s.kind === 'output')).toBeUndefined();
    const errorPayload = stored.find((s) => s.kind === 'error')!.data as {
      code: string;
      retryable: boolean;
      failures: Array<{ field: string; source: string }>;
    };
    expect(errorPayload.code).toBe('PROJECTION_FAILED');
    // The payload the agent reads must not contradict the row the run surface
    // reads — a retryable error here would invite retrying an unsafe op.
    expect(errorPayload.retryable).toBe(false);
    expect(errorPayload.failures[0]!.field).toBe('status');
    expect(errorPayload.failures[0]!.source).toBe('status');
  });

  it("PROJECTION_FAILED pauses when re_execute is a real resolution (retryability: 'safe')", async () => {
    const { deps, stored } = makeDeps({
      [RAW_REF]: { content: [{ type: 'text', text: '{}' }] },
    });
    const result = await run(
      deps,
      opTaskDef({ outputProjection: PROJECTION, retryability: 'safe' }),
    );
    expect(result.kind).toBe('paused');
    if (result.kind !== 'paused') return;
    expect(result.taskOutputRef).toBe(RAW_REF);
    const contract = stored.find((s) => s.kind === 'output')!.data as {
      pauseCause: string;
      resumePrompt: string;
    };
    expect(contract.pauseCause).toBe('task_contract_violation');
    expect(contract.resumePrompt).toContain('status');
    // A pause that can be resolved keeps the error payload retryable.
    const errorPayload = stored.find((s) => s.kind === 'error')!.data as { retryable: boolean };
    expect(errorPayload.retryable).toBe(true);
  });

  it("leads a projection failure with the op's own HTTP failure", async () => {
    const raw = {
      statusCode: 403,
      data: { code: 403, message: 'You must accept the rules for this competition' },
    };
    // Unresolvable shape → the peer's refusal leads the failure reason.
    const bare = makeDeps({ [RAW_REF]: raw });
    const failed = await run(bare.deps, opTaskDef({ outputProjection: PROJECTION }));
    expect(failed.kind).toBe('failed');
    if (failed.kind !== 'failed') return;
    expect(failed.failureReason).toBe(
      'The call failed with HTTP 403: You must accept the rules for this competition.',
    );
    // A refused call carries none of the projected fields, so the refusal is
    // the account: the fields stay in the error payload, out of the reason.
    expect(failed.failureReason).not.toContain('PROJECTION_FAILED');
    const errorPayload = bare.stored.find((s) => s.kind === 'error')!.data as {
      message: string;
      failures: Array<{ field: string }>;
    };
    expect(errorPayload.message).toBe(failed.failureReason);
    expect(errorPayload.failures[0]!.field).toBe('status');

    // Resolvable shape → the same reading leads the resume prompt.
    const safe = makeDeps({ [RAW_REF]: raw });
    const paused = await run(
      safe.deps,
      opTaskDef({ outputProjection: PROJECTION, retryability: 'safe' }),
    );
    expect(paused.kind).toBe('paused');
    const contract = safe.stored.find((s) => s.kind === 'output')!.data as { resumePrompt: string };
    expect(contract.resumePrompt).toContain('HTTP 403');
    expect(contract.resumePrompt).toContain('You must accept the rules for this competition');
    expect(contract.resumePrompt).not.toContain('outputProjection could not resolve');
  });

  it("fails Local Publish's open-pr on GitHub's refusal, in GitHub's words and status, not on prNumber", async () => {
    const openPr = getSkillCatalogEntry('publish-local-changes')?.bundle.workflow.tasks.find(
      (t) => t.taskId === 'open-pr',
    );
    expect(openPr).toBeDefined();
    const refused = {
      statusCode: 422,
      apiId: 'github',
      endpointId: 'createPullRequest',
      data: {
        message: 'Validation Failed',
        errors: [
          {
            resource: 'PullRequest',
            code: 'custom',
            field: 'body',
            message: 'body is too long (maximum is 65536 characters)',
          },
        ],
        documentation_url: 'https://docs.github.com/rest/pulls/pulls#create-a-pull-request',
        status: '422',
      },
    };
    const expected =
      'The call failed with HTTP 422: Validation Failed — body is too long (maximum is 65536 characters).';

    const failing = makeDeps({ [RAW_REF]: refused });
    const failed = await run(failing.deps, openPr as WorkflowTask, { dryRun: true });
    expect(failed.kind).toBe('failed');
    if (failed.kind !== 'failed') return;
    expect(failed.failureReason).toBe(expected);
    expect(failed.failureReason).not.toContain('prNumber');
    expect(failed.failureReason).not.toContain('PROJECTION_FAILED');

    // A live run pauses on it, as before, and the pause says the same.
    const pausing = makeDeps({ [RAW_REF]: refused });
    const paused = await run(pausing.deps, openPr as WorkflowTask);
    expect(paused.kind).toBe('paused');
    const contract = pausing.stored.find((s) => s.kind === 'output')!.data as {
      resumePrompt: string;
    };
    expect(contract.resumePrompt.startsWith(expected)).toBe(true);
    expect(contract.resumePrompt).not.toContain('prNumber');
  });

  it('lists the reasons a refusal names by resource, field and code where it gives no message', async () => {
    const { deps } = makeDeps({
      [RAW_REF]: {
        statusCode: 422,
        data: {
          message: 'Validation Failed',
          errors: [{ resource: 'PullRequest', field: 'head', code: 'invalid' }],
        },
      },
    });
    const failed = await run(deps, opTaskDef({ outputProjection: PROJECTION }));
    expect(failed.kind).toBe('failed');
    if (failed.kind !== 'failed') return;
    expect(failed.failureReason).toBe(
      'The call failed with HTTP 422: Validation Failed — PullRequest head invalid.',
    );
  });

  it("carries the task's own failure instruction after the op's failure", async () => {
    const instruction = 'The credential bound to this space cannot see the resource.';
    const { deps } = makeDeps({ [RAW_REF]: { statusCode: 404, data: { message: 'Not Found' } } });
    const failed = await run(
      deps,
      opTaskDef({ outputProjection: PROJECTION, failureInstruction: instruction }),
    );
    expect(failed.kind).toBe('failed');
    if (failed.kind !== 'failed') return;
    expect(failed.failureReason).toBe(`The call failed with HTTP 404: Not Found. ${instruction}`);
  });

  it("fails Local Publish's repository read naming the credential when GitHub answers 404", async () => {
    const read = getSkillCatalogEntry('publish-local-changes')?.bundle.workflow.tasks.find(
      (t) => t.taskId === 'read-repository',
    );
    expect(read).toBeDefined();
    const { deps } = makeDeps({ [RAW_REF]: { statusCode: 404, data: { message: 'Not Found' } } });
    const failed = await run(deps, read as WorkflowTask);
    expect(failed.kind).toBe('failed');
    if (failed.kind !== 'failed') return;
    expect(failed.failureReason).toContain('HTTP 404');
    expect(failed.failureReason).toContain(
      'The GitHub credential bound to this space cannot see `owner`/`repo`',
    );
    expect(failed.failureReason).toContain(
      "that credential's repository access is the thing to check",
    );
    expect(failed.failureReason).toContain('Nothing has been pushed');
  });

  // A task that starts a run and waits on it succeeds however that run ended,
  // so a projection that cannot resolve on its output fails the task naming
  // how the run ended — the one account the run's own output cannot give.
  for (const outcome of ['failed', 'cancelled', 'paused'] as const) {
    it(`names how the run a task waited on ended where its projection cannot resolve: ${outcome}`, async () => {
      const instruction = 'The run this task started did not finish; its run says why.';
      const { deps } = makeDeps({
        [RAW_REF]: { runId: 'child-run', outcome, waiterId: 'waiter-1' },
      });
      const failed = await run(
        deps,
        opTaskDef({
          outputProjection: {
            result: { path: 'result.output.value', onMissing: 'error' as const },
            outcome: { path: 'outcome', onMissing: 'error' as const },
          },
          failureInstruction: instruction,
        }),
      );
      expect(failed.kind).toBe('failed');
      if (failed.kind !== 'failed') return;
      expect(
        failed.failureReason?.startsWith(
          `The run it started, child-run, ended ${outcome}. ${instruction} PROJECTION_FAILED: `,
        ),
        failed.failureReason,
      ).toBe(true);
    });
  }

  it('reads a stored operator cancel wake-up through the parse and never names the stored policy', async () => {
    const { deps } = makeDeps({
      [RAW_REF]: {
        runId: 'child-run',
        outcome: 'cancelled',
        waiterId: 'waiter-1',
        cancellation: {
          cancelledBy: 'operator',
          retryPolicy: 'do_not_restart_without_explicit_user_instruction',
        },
      },
    });
    const failed = await run(
      deps,
      opTaskDef({
        outputProjection: {
          result: { path: 'result.output.value', onMissing: 'error' as const },
        },
      }),
    );
    expect(failed.kind).toBe('failed');
    if (failed.kind !== 'failed') return;
    expect(failed.failureReason).toContain('The run it started, child-run, ended cancelled.');
    expect(failed.failureReason).not.toContain('do_not_restart');
  });

  it('fails Local Publish at the scan on a finding, naming where and saying nothing left the machine', async () => {
    const scan = getSkillCatalogEntry('publish-local-changes')?.bundle.workflow.tasks.find(
      (t) => t.taskId === 'scan-commit',
    );
    expect(scan).toBeDefined();
    const summary =
      'What looks like a secret is in 2 places in the 1 commit of `a..c`: ' +
      'src/a.ts line 3 (github-token), .env line 1 (env-secret).';
    const dirty = makeDeps({
      [RAW_REF]: {
        clean: false,
        findings: [
          { file: 'src/a.ts', line: 3, pattern: 'github-token' },
          { file: '.env', line: 1, pattern: 'env-secret' },
        ],
        unscanned: [],
        allowed: [],
        summary,
      },
    });
    const failed = await run(dirty.deps, scan as WorkflowTask);
    expect(failed.kind).toBe('failed');
    if (failed.kind !== 'failed') return;
    // The scan's own summary leads, closed once rather than twice.
    expect(failed.failureReason?.startsWith(`${summary} What the push would carry`)).toBe(true);
    expect(failed.failureReason).toContain(
      'The branch stayed on the machine and nothing was pushed.',
    );
    expect(failed.errorRetryable).toBe(false);

    const range = `${'a'.repeat(40)}..${'c'.repeat(40)}`;
    const clean = makeDeps({
      [RAW_REF]: {
        clean: true,
        findings: [],
        unscanned: [],
        allowed: [],
        summary: 'No secret found.',
        unflaggedRange: range,
        clearedRange: range,
        receipt: 'receipt-clean',
      },
    });
    const cleared = await run(clean.deps, scan as WorkflowTask);
    expect(cleared.kind).toBe('succeeded');

    // Nothing found in what was read: the scan succeeds, and `clean: false`
    // sends the run to the approval rather than failing it here.
    const unread = makeDeps({
      [RAW_REF]: {
        clean: false,
        findings: [],
        unscanned: [{ file: 'bundle.js', reason: 'too-large' }],
        allowed: [],
        summary: 'No secret found in the lines read, but not every file was read.',
        unflaggedRange: range,
        receipt: 'receipt-unscanned',
      },
    });
    const partial = await run(unread.deps, scan as WorkflowTask);
    expect(partial.kind).toBe('succeeded');

    // A line marked allowed is not a finding: the scan succeeds, and
    // `clean: false` sends the run to the operator, never past them.
    const marked = makeDeps({
      [RAW_REF]: {
        clean: false,
        findings: [],
        unscanned: [],
        allowed: [{ file: 'fixture.ts', line: 4, pattern: 'secret-assignment' }],
        summary: 'No secret found, apart from lines marked allowed.',
        unflaggedRange: range,
        receipt: 'receipt-allowed',
      },
    });
    const allowed = await run(marked.deps, scan as WorkflowTask);
    expect(allowed.kind).toBe('succeeded');
  });

  it('pauses (task_contract_violation) when the PROJECTED output violates the schema', async () => {
    const { deps, stored } = makeDeps({
      // status projects to a number → violates { status: string }.
      [RAW_REF]: { status: 42, content: [{ type: 'text', text: '{"publicScore":"0.1"}' }] },
    });
    const result = await run(
      deps,
      opTaskDef({ outputProjection: PROJECTION, outputContract: { schema: SCHEMA } }),
    );
    expect(result.kind).toBe('paused');
    if (result.kind !== 'paused') return;
    // The attempted task output is the PROJECTED payload (replace_output base).
    const projectedStore = stored.find((s) => s.stepExecutionId === `${TASK_ID}:projected`);
    expect(projectedStore).toBeDefined();
    expect(result.taskOutputRef).not.toBe(RAW_REF);
    const contract = stored.find((s) => s.stepExecutionId === TASK_ID && s.kind === 'output')!
      .data as { pauseCause: string };
    expect(contract.pauseCause).toBe('task_contract_violation');
  });

  it('fails loud (PROJECTION_PERSIST_FAILED) when the projected payload cannot be stored', async () => {
    const { deps, payloadStore } = makeDeps({ [RAW_REF]: KAGGLE_RAW });
    payloadStore.store.mockRejectedValueOnce(new Error('gcs down'));
    const result = await run(deps, opTaskDef({ outputProjection: PROJECTION }));
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.errorCode).toBe('PROJECTION_PERSIST_FAILED');
    expect(result.errorRetryable).toBe(true);
  });

  it('fails transient (PROJECTION_SOURCE_UNAVAILABLE) when the raw output cannot be retrieved and a projection is declared', async () => {
    // RAW_REF absent → retrieve rejects. With a declared projection this must
    // NOT pass through succeeded on the raw ref (that would silently skip
    // projection AND validation) — same posture as PROJECTION_PERSIST_FAILED.
    const { deps, stored } = makeDeps({});
    const result = await run(
      deps,
      opTaskDef({ outputProjection: PROJECTION, outputContract: { schema: SCHEMA } }),
    );
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.errorCode).toBe('PROJECTION_SOURCE_UNAVAILABLE');
    expect(result.errorClassification).toBe('transient');
    expect(result.errorRetryable).toBe(true);
    expect(stored).toHaveLength(0);
  });

  it('projects a path under data from the body behind dataRef', async () => {
    const BODY_REF = 'ref:offloaded-body';
    const bars = { AAPL: [{ c: 190.1 }] };
    const { deps, stored } = makeDeps({
      [RAW_REF]: {
        statusCode: 200,
        data: { _type: 'object', _keys: ['bars'], _sample: { bars: '{Object(1 keys)}' } },
        dataRef: BODY_REF,
        truncated: true,
      },
      [BODY_REF]: { bars, next_page_token: null },
    });
    const result = await run(
      deps,
      opTaskDef({ outputProjection: { bars: { path: 'data.bars', onMissing: 'error' } } }),
    );
    expect(result.kind).toBe('succeeded');
    expect(stored[0]!.data).toEqual({ bars });
  });

  it('fails transient (PROJECTION_SOURCE_UNAVAILABLE) when the body behind dataRef cannot be retrieved', async () => {
    const { deps, stored } = makeDeps({
      [RAW_REF]: { statusCode: 200, data: { _type: 'object' }, dataRef: 'ref:gone' },
    });
    const result = await run(
      deps,
      opTaskDef({ outputProjection: { bars: { path: 'data.bars', onMissing: 'error' } } }),
    );
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.errorCode).toBe('PROJECTION_SOURCE_UNAVAILABLE');
    expect(result.errorRetryable).toBe(true);
    expect(stored).toHaveLength(0);
  });

  it('fails transient (PROJECTION_SOURCE_UNAVAILABLE) when the fromInput echo input cannot be retrieved', async () => {
    // INPUT_REF absent → echo-input retrieve rejects. An infra flake must not
    // masquerade as a validation failure (PROJECTION_FAILED).
    const { deps } = makeDeps({ [RAW_REF]: KAGGLE_RAW });
    const result = await run(
      deps,
      opTaskDef({
        outputProjection: {
          status: { path: 'status', onMissing: 'error' as const },
          submissionId: { fromInput: 'submissionId' },
        },
      }),
    );
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.errorCode).toBe('PROJECTION_SOURCE_UNAVAILABLE');
    expect(result.errorClassification).toBe('transient');
    expect(result.errorRetryable).toBe(true);
  });
});

describe('applyOpTaskOutputContract — a dry run held the write', () => {
  const DOC = '/portfolio/cycles/2026-11-24-open.json';
  const HELD = buildDryRunHeldOutput(
    { runId: RUN_ID, operationId: 'memory.store.put', target: `memory.store.put ${DOC}` },
    { path: DOC },
  );
  const PROJECTION = {
    path: { path: 'path', onMissing: 'error' as const },
    version: { path: 'version', onMissing: 'error' as const },
    tradingDay: { fromInput: 'tradingDay' },
  };
  const SCHEMA = {
    type: 'object',
    properties: {
      path: { type: 'string' },
      version: { type: 'number' },
      tradingDay: { type: 'string' },
    },
    required: ['path', 'version', 'tradingDay'],
  };
  const heldTask = () =>
    opTaskDef({
      operation: 'memory.store.put',
      outputProjection: PROJECTION,
      outputContract: { schema: SCHEMA },
    });

  it('completes the task a live run would pass, projecting what the held result carries', async () => {
    const { deps, stored } = makeDeps({
      [RAW_REF]: HELD,
      [INPUT_REF]: { tradingDay: '2026-11-24' },
    });
    const result = await run(deps, heldTask(), { dryRun: true });
    expect(result).toEqual({ kind: 'succeeded', outputRef: 'ref:stored-1' });
    expect(stored[0]!.data).toEqual({ path: DOC, version: null, tradingDay: '2026-11-24' });
  });

  it("still fails a fromInput echo the task's own input does not carry", async () => {
    const { deps } = makeDeps({ [RAW_REF]: HELD, [INPUT_REF]: {} });
    const result = await run(deps, heldTask(), { dryRun: true });
    expect(result).toMatchObject({ kind: 'failed', errorCode: 'PROJECTION_FAILED' });
  });

  it('applies the contract in full to an output no hold produced', async () => {
    const { deps } = makeDeps({
      [RAW_REF]: { path: DOC, version: 'three' },
      [INPUT_REF]: { tradingDay: '2026-11-24' },
    });
    const result = await run(deps, heldTask(), { dryRun: true });
    expect(result).toMatchObject({ kind: 'failed', errorCode: 'OUTPUT_CONTRACT_VIOLATION' });
  });

  it('reads a held-shaped output in a live run as the operation output it claims to be', async () => {
    const { deps } = makeDeps({
      [RAW_REF]: HELD,
      [INPUT_REF]: { tradingDay: '2026-11-24' },
    });
    const result = await run(deps, heldTask(), { dryRun: false });
    expect(result.kind).not.toBe('succeeded');
  });
});
