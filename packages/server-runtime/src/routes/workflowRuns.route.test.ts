/**
 * The run-detail read returns what the platform stored. A guard the Local PR
 * Shepherd generates over its rule set carries more comparisons than a person
 * writes by hand, and its run must still read back whole.
 */
import { describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

import type { WorkflowRunDetailOutput } from '@aflow/schemas';

const mocks = vi.hoisted(() => ({
  buildWorkflowRunDetail: vi.fn<() => Promise<WorkflowRunDetailOutput | null>>(),
}));

vi.mock('@aflow/cybernetic-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aflow/cybernetic-runtime')>();
  return { ...actual, buildWorkflowRunDetail: mocks.buildWorkflowRunDetail };
});

const { extractWorkflowGraphHint } = await import('@aflow/cybernetic-runtime');
const { workflowRunsRoutes } = await import('./workflowRuns.js');

const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('authenticate', async () => {});
  app.decorate('appContext', { db: {}, payloadStore: {} } as never);
  app.decorateRequest('requireTenant', function (this: FastifyRequest) {
    return Promise.resolve({ tenantId: 'tenant-1' });
  });
  await app.register(workflowRunsRoutes, { prefix: '/v1' });
  await app.ready();
  return app;
}

describe('GET /v1/:spaceId/workflow-runs/:runId', () => {
  it('returns 200 and every clause of a guard with more than 10 comparisons', async () => {
    const rules = Array.from(
      { length: 14 },
      (_, i) => `tasks.classify.output.rule == 'rule-${String(i + 1)}'`,
    );
    const { graphFidelity, workflowGraph } = extractWorkflowGraphHint(
      [
        { taskId: 'classify', dependsOn: [], agent: 'runner' },
        {
          taskId: 'hand-over',
          name: 'Hand over',
          dependsOn: ['classify'],
          agent: 'runner',
          when: { anyOf: rules, onMissingRef: 'skip' },
        },
      ],
      ['classify'],
    );
    mocks.buildWorkflowRunDetail.mockResolvedValue({
      run: {
        runId: RUN_ID,
        workflowSlug: 'local-pr-shepherd',
        workflowRevision: 1,
        status: 'running',
        pauseVersion: 0,
        startedAt: '2026-12-12T10:00:00.000Z',
      },
      tasks: [],
      ...(graphFidelity ? { graphFidelity } : {}),
      ...(workflowGraph ? { workflowGraph } : {}),
      activeWaiters: [],
    });

    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: `/v1/${SPACE_ID}/workflow-runs/${RUN_ID}` });
    await app.close();

    expect(res.statusCode).toBe(200);
    const body = res.json<WorkflowRunDetailOutput>();
    const hint = body.workflowGraph?.taskHints?.find((h) => h.taskId === 'hand-over');
    expect(hint?.when).toEqual({
      mode: 'any',
      clauses: rules.map((rule) => rule.replace(/^tasks\./, '')),
      onMissingRef: 'skip',
    });
  });
});
