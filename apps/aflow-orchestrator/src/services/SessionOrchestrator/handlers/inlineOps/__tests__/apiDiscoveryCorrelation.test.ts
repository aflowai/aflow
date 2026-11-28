import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryPayloadStore } from '@aflow/payload-store';
import type {
  IdempotencyKey,
  StepDefinition,
  StepExecutionId,
  WorkflowExecutionRef,
} from '@aflow/schemas';

const mocks = vi.hoisted(() => ({
  addStepResult: vi.fn(),
  definitionRows: [] as Array<Record<string, unknown>>,
  bindingRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('@aflow/redis', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addStepResult: mocks.addStepResult,
}));

// The tenant tables the handler reads, answered from memory.
vi.mock('@aflow/database', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const DEFINITIONS = { table: 'api_definitions', spaceId: 'space_id' };
  const BINDINGS = { table: 'api_bindings', spaceId: 'space_id' };
  const CREDENTIALS = { table: 'api_credentials', credentialKey: 'credential_key' };
  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const rows =
          table === DEFINITIONS
            ? mocks.definitionRows
            : table === BINDINGS
              ? mocks.bindingRows
              : [];
        const answer = Promise.resolve(rows);
        return Object.assign(answer, { where: () => Promise.resolve(rows) });
      },
    }),
  };
  return {
    ...actual,
    getDatabase: () => ({}),
    createTenantContext: () => ({}),
    withTenantSchema: async (_db: unknown, _ctx: unknown, fn: (t: typeof tx) => unknown) => {
      return fn(tx);
    },
    apiDefinitions: DEFINITIONS,
    apiBindings: BINDINGS,
    apiCredentials: CREDENTIALS,
  };
});

import { dispatchInlineOp } from '../../dispatchInlineOp.js';
import type { FlowExecutionContext } from '../../../types.js';

const WORKFLOW_EXECUTION: WorkflowExecutionRef = {
  runId: 'wf-run-1',
  taskId: 'read-definitions',
  attempt: 1,
  dispatchAttemptToken: 'dispatch:wf-run-1:read-definitions:1',
};

const payloadStore = createMemoryPayloadStore();

const CONTEXT = {
  tenantId: 'a0000000-0000-0000-0000-000000000001',
  runId: 'worker-session-1',
  spaceId: 'space-1',
  traceId: 'trace-1',
} as unknown as FlowExecutionContext;

const STEP: StepDefinition = {
  stepId: 'read-definitions',
  stepType: 'api',
  operation: 'api.definition.list',
  config: {},
} as unknown as StepDefinition;

/** An absent input ref reads as {}, so the list takes its defaults. */
async function dispatch(
  workflowExecution?: WorkflowExecutionRef,
  context: FlowExecutionContext = CONTEXT,
) {
  await dispatchInlineOp(
    {} as never,
    payloadStore,
    context,
    STEP,
    'exec-1' as StepExecutionId,
    'idem-1' as IdempotencyKey,
    '',
    1,
    Date.now(),
    undefined,
    workflowExecution,
  );
  expect(mocks.addStepResult).toHaveBeenCalledTimes(1);
  return mocks.addStepResult.mock.calls[0]![1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.definitionRows = [
    {
      apiId: 'complaints',
      name: 'Complaints',
      version: '1',
      enabled: 1,
      tags: [],
      definitionJson: {
        endpoints: [{ endpointId: 'export', name: 'export', method: 'GET', pathTemplate: '/x' }],
      },
    },
  ];
  mocks.bindingRows = [{ apiId: 'complaints', authJson: { type: 'none' } }];
});

/**
 * A workflow operation task runs api.definition.list inline. Its result is
 * routed to the task by the `workflowExecution` it carries. A result without
 * it routes to no task, and the task never completes.
 */
describe('api.definition.list run by a workflow task', () => {
  it('completes the task: the result carries its workflowExecution and the definitions', async () => {
    const result = await dispatch(WORKFLOW_EXECUTION);
    expect(result).toMatchObject({
      status: 'SUCCEEDED',
      operationId: 'api.definition.list',
      workflowExecution: WORKFLOW_EXECUTION,
    });
    expect(result).not.toHaveProperty('sessionId');
    const output = (await payloadStore.retrieve(result['outputRef'] as string)) as {
      apis: Array<{ apiId: string; endpoints: Array<{ method: string }> }>;
      count: number;
    };
    expect(output.count).toBe(1);
    expect(output.apis[0]).toMatchObject({ apiId: 'complaints', endpoints: [{ method: 'GET' }] });
  });

  it('routes a failure to the task the same way', async () => {
    const noSpace = { ...CONTEXT, spaceId: undefined } as unknown as FlowExecutionContext;
    const result = await dispatch(WORKFLOW_EXECUTION, noSpace);
    expect(result).toMatchObject({ status: 'FAILED', workflowExecution: WORKFLOW_EXECUTION });
    expect(result).not.toHaveProperty('sessionId');
  });

  it('still answers a session caller on its session', async () => {
    const result = await dispatch();
    expect(result).toMatchObject({ status: 'SUCCEEDED', sessionId: CONTEXT.runId });
    expect(result).not.toHaveProperty('workflowExecution');
  });
});
