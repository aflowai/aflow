/**
 * An outputMapping key is a path into the step's output, and the variable it
 * maps to stores only the value at that path. These cases hold a downstream
 * step to receiving what the author named and nothing beside it.
 */
import { describe, it, expect, vi } from 'vitest';
import { createMemoryPayloadStore, type PayloadStore } from '@aflow/payload-store';
import { isRunScopedPayloadRef, parsePayloadRef } from '@aflow/schemas';
import type { AgentDefinition, SessionId, StepExecutionId, TenantId } from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import { CAPABILITY_FLOWS as SEEDED_CAPABILITY_FLOWS } from '@aflow/database';
import { CAPABILITY_FLOWS as PLATFORM_CAPABILITY_FLOWS } from '@aflow/platform-artifacts';
import {
  OUTPUT_MAPPING_FAILED,
  OutputMappingError,
  applyOutputMapping,
  selectOutputPath,
} from '../runtimeState.js';
import { getOrchestratorLogger } from '../../../../lib/orchestratorLogger.js';

const TENANT = 'tenant-output-mapping' as TenantId;
const SESSION = 'run-output-mapping' as SessionId;
const STEP_EXECUTION = 'step-output-mapping' as StepExecutionId;
const EXECUTION = {
  tenantId: TENANT,
  sessionId: SESSION,
  stepExecutionId: STEP_EXECUTION,
  attempt: 0,
};
const STEP_ID = 'draft';
const NOW = 1_800_000_000_000;
const INLINE_BUDGET_BYTES = 32768;

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

function agentDef(outputMapping: Record<string, string>): AgentDefinition {
  return {
    stateVariables: [
      { variableId: 'reply', semanticType: 'text', lifecycle: { isOutput: true } },
      { variableId: 'score', lifecycle: { isOutput: false } },
      { variableId: 'firstItem', lifecycle: { isOutput: false } },
    ],
    steps: [{ stepId: STEP_ID, outputMapping }],
  } as unknown as AgentDefinition;
}

function emptyState(): RuntimeState {
  return { schemaVersion: 1, variables: {}, version: 3, updatedAtMs: 0 } as RuntimeState;
}

async function storeOutput(payloadStore: PayloadStore, data: unknown): Promise<string> {
  return payloadStore.store({
    tenantId: TENANT,
    runId: SESSION,
    stepExecutionId: STEP_EXECUTION,
    attempt: 0,
    kind: 'output',
    data,
  });
}

async function apply(
  payloadStore: PayloadStore,
  outputMapping: Record<string, string>,
  outputRef: string,
  state: RuntimeState = emptyState(),
) {
  return applyOutputMapping(
    payloadStore,
    state,
    agentDef(outputMapping),
    STEP_ID,
    EXECUTION,
    outputRef,
    false,
    NOW,
  );
}

function refOf(state: RuntimeState, key: string): Record<string, unknown> {
  return (state.variables[key] as { ref: Record<string, unknown> }).ref;
}

const OUTPUT = {
  response: 'The lantern is lit.',
  usage: { inputTokens: 120, outputTokens: 9 },
  evaluation: { score: 0.82, notes: 'kept short' },
  items: [{ id: 'a' }, { id: 'b' }],
};

describe('applyOutputMapping', () => {
  it('stores only the field its key names', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);

    const { updatedState, patch } = await apply(
      payloadStore,
      { response: 'state.reply' },
      outputRef,
    );

    expect(refOf(updatedState, 'reply')).toEqual({
      kind: 'inline',
      value: 'The lantern is lit.',
      semanticType: 'text',
    });
    expect(patch.changed.map((c) => c.key)).toEqual(['reply']);
    expect(patch.version).toBe(4);
  });

  it('follows a dotted key into nested objects and arrays', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);

    const { updatedState } = await apply(
      payloadStore,
      { 'evaluation.score': 'state.score', 'items.0': 'firstItem' },
      outputRef,
    );

    expect(refOf(updatedState, 'score')).toEqual({ kind: 'inline', value: 0.82 });
    expect(refOf(updatedState, 'firstItem')).toEqual({ kind: 'inline', value: { id: 'a' } });
  });

  it('reads the path from an output carried in an inline ref', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = `inline:${Buffer.from(JSON.stringify(OUTPUT)).toString('base64')}`;

    const { updatedState } = await apply(payloadStore, { response: 'state.reply' }, outputRef);

    expect(refOf(updatedState, 'reply')['value']).toBe('The lantern is lit.');
  });

  it('leaves the variable as it was when the output does not hold the path', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);
    const prior = {
      ref: { kind: 'inline', value: 'earlier reply' },
      updatedAtMs: 1,
      updatedBy: { actor: 'orchestrator' },
      version: 2,
    };
    const state = { ...emptyState(), variables: { reply: prior } } as RuntimeState;

    const { updatedState, patch } = await apply(
      payloadStore,
      { content: 'state.reply', 'items.5': 'firstItem' },
      outputRef,
      state,
    );

    expect(updatedState.variables['reply']).toEqual(prior);
    expect(updatedState.variables['firstItem']).toBeUndefined();
    expect(patch.changed).toEqual([]);
  });

  it('stores a large selected value on its own, never the whole output', async () => {
    const payloadStore = createMemoryPayloadStore();
    const longReply = 'the lantern burns on. '.repeat(2000);
    const output = { ...OUTPUT, response: longReply, transcript: 'x'.repeat(40_000) };
    expect(JSON.stringify(longReply).length).toBeGreaterThan(INLINE_BUDGET_BYTES);
    const outputRef = await storeOutput(payloadStore, output);

    const { updatedState } = await apply(payloadStore, { response: 'state.reply' }, outputRef);

    const ref = refOf(updatedState, 'reply');
    expect(ref['kind']).toBe('ref');
    expect(ref['payloadRef']).not.toBe(outputRef);
    expect(ref['preview']).toEqual({ text: longReply.slice(0, 200) });
    await expect(payloadStore.retrieve(ref['payloadRef'] as never)).resolves.toBe(longReply);
  });

  it('stores a large selected value under the run, where the payloads route serves it', async () => {
    const payloadStore = createMemoryPayloadStore();
    const longReply = 'the lantern burns on. '.repeat(2000);
    const outputRef = await storeOutput(payloadStore, { ...OUTPUT, response: longReply });

    const { updatedState } = await apply(payloadStore, { response: 'state.reply' }, outputRef);

    const parsed = parsePayloadRef(refOf(updatedState, 'reply')['payloadRef'] as string);
    expect(isRunScopedPayloadRef(parsed)).toBe(true);
    expect(isRunScopedPayloadRef(parsed) ? [parsed.tenantId, parsed.runId] : []).toEqual([
      TENANT,
      SESSION,
    ]);
  });

  it('keeps two large values of one step apart', async () => {
    const payloadStore = createMemoryPayloadStore();
    const longReply = 'the lantern burns on. '.repeat(2000);
    const longNotes = 'the wick is trimmed. '.repeat(2000);
    const outputRef = await storeOutput(payloadStore, {
      ...OUTPUT,
      response: longReply,
      evaluation: { score: 0.82, notes: longNotes },
    });

    const { updatedState } = await apply(
      payloadStore,
      { response: 'state.reply', 'evaluation.notes': 'state.score' },
      outputRef,
    );

    const replyRef = refOf(updatedState, 'reply')['payloadRef'] as never;
    const notesRef = refOf(updatedState, 'score')['payloadRef'] as never;
    expect(replyRef).not.toBe(notesRef);
    await expect(payloadStore.retrieve(replyRef)).resolves.toBe(longReply);
    await expect(payloadStore.retrieve(notesRef)).resolves.toBe(longNotes);
  });

  it('reports an output it cannot read under the output mapping code and writes nothing', async () => {
    const payloadStore = createMemoryPayloadStore();
    const missingRef = payloadStore.buildRef({
      tenantId: TENANT,
      runId: SESSION,
      stepExecutionId: STEP_EXECUTION,
      attempt: 0,
      kind: 'output',
    });
    const state = emptyState();

    const { updatedState, patch, unreadOutput } = await apply(
      payloadStore,
      { response: 'state.reply' },
      missingRef,
      state,
    );

    expect(unreadOutput).toBeInstanceOf(OutputMappingError);
    expect(unreadOutput?.code).toBe(OUTPUT_MAPPING_FAILED);
    expect(unreadOutput?.message).toContain('read the step output');
    expect(updatedState).toBe(state);
    expect(patch).toEqual({ version: state.version, changed: [] });
  });

  it('reads the output again after a transient read failure', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);
    const retrieve = payloadStore.retrieve.bind(payloadStore);
    let failures = 1;
    const flakyStore: PayloadStore = {
      ...payloadStore,
      retrieve: (ref) => {
        if (failures > 0) {
          failures -= 1;
          return Promise.reject(new Error('connection reset'));
        }
        return retrieve(ref);
      },
    };

    const { updatedState } = await apply(flakyStore, { response: 'state.reply' }, outputRef);

    expect(refOf(updatedState, 'reply')['value']).toBe('The lantern is lit.');
  });

  it('fails under the output mapping code when a large selected value cannot be stored', async () => {
    const payloadStore = createMemoryPayloadStore();
    const longReply = 'the lantern burns on. '.repeat(2000);
    const outputRef = await storeOutput(payloadStore, { ...OUTPUT, response: longReply });
    const failingStore: PayloadStore = {
      ...payloadStore,
      retrieve: payloadStore.retrieve.bind(payloadStore),
      store: () => Promise.reject(new Error('bucket unavailable')),
    };

    const failure = await apply(failingStore, { response: 'state.reply' }, outputRef).catch(
      (err: unknown) => err,
    );

    expect(failure).toBeInstanceOf(OutputMappingError);
    expect((failure as OutputMappingError).code).toBe(OUTPUT_MAPPING_FAILED);
    expect((failure as OutputMappingError).message).toContain('store the value at "response"');
  });

  it('logs a warning naming each key the output holds no path for', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);
    const warn = vi.spyOn(getOrchestratorLogger(), 'warn').mockImplementation(() => {});

    try {
      await apply(
        payloadStore,
        { response: 'state.reply', content: 'state.score', 'items.5': 'firstItem' },
        outputRef,
      );

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain('"content", "items.5"');
      expect(warn.mock.calls[0]?.[1]).toMatchObject({
        stepId: STEP_ID,
        unmatchedPaths: ['content', 'items.5'],
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the whole output for a terminal step without a mapping', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);

    const { updatedState } = await applyOutputMapping(
      payloadStore,
      emptyState(),
      { ...agentDef({}), steps: [{ stepId: STEP_ID }] } as unknown as AgentDefinition,
      STEP_ID,
      EXECUTION,
      outputRef,
      true,
      NOW,
    );

    expect(refOf(updatedState, 'reply')['value']).toEqual(OUTPUT);
  });

  it('keeps the whole output for a terminal step whose mapping matched no path', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);

    const { updatedState, patch } = await applyOutputMapping(
      payloadStore,
      emptyState(),
      agentDef({ content: 'state.score' }),
      STEP_ID,
      EXECUTION,
      outputRef,
      true,
      NOW,
    );

    expect(refOf(updatedState, 'reply')['value']).toEqual(OUTPUT);
    expect(updatedState.variables['score']).toBeUndefined();
    expect(patch.changed.map((c) => c.key)).toEqual(['reply']);
  });

  it('stores only the mapped path for a terminal step whose mapping matched one', async () => {
    const payloadStore = createMemoryPayloadStore();
    const outputRef = await storeOutput(payloadStore, OUTPUT);

    const { updatedState, patch } = await applyOutputMapping(
      payloadStore,
      emptyState(),
      agentDef({ 'evaluation.score': 'state.score', content: 'state.reply' }),
      STEP_ID,
      EXECUTION,
      outputRef,
      true,
      NOW,
    );

    expect(refOf(updatedState, 'score')['value']).toBe(0.82);
    expect(updatedState.variables['reply']).toBeUndefined();
    expect(patch.changed.map((c) => c.key)).toEqual(['score']);
  });
});

describe('selectOutputPath', () => {
  it('selects nothing for an empty key or an empty segment', () => {
    expect(selectOutputPath(OUTPUT, '')).toEqual({ found: false });
    expect(selectOutputPath(OUTPUT, 'evaluation..score')).toEqual({ found: false });
  });

  it('selects nothing through a scalar or with a non-numeric array segment', () => {
    expect(selectOutputPath(OUTPUT, 'response.length')).toEqual({ found: false });
    expect(selectOutputPath(OUTPUT, 'items.first')).toEqual({ found: false });
  });

  it('selects nothing for an inherited property', () => {
    expect(selectOutputPath(OUTPUT, 'toString')).toEqual({ found: false });
  });

  it('selects a null the output holds', () => {
    expect(selectOutputPath({ answer: null }, 'answer')).toEqual({ found: true, value: null });
  });
});

/**
 * The outputs agent.control.delegate reports as SUCCEEDED, in the shapes
 * resumeParentOnChildComplete, bubbleChildPause and the fire-and-forget branch
 * of inlineOps/delegate build. Only a completed child carries its result.
 */
const CHILD_RESULT = { answer: 'The model scored 0.91 AUC.' };
const DELEGATE_OUTPUTS = {
  completed: { childSessionId: 'child-1', status: 'SUCCEEDED', childOutput: CHILD_RESULT },
  paused: { childSessionId: 'child-1', status: 'PAUSED', pausePrompt: 'Which column?' },
  fireAndForget: { childSessionId: 'child-1', status: 'RUNNING' },
};

describe.each([
  ['platform-artifacts', PLATFORM_CAPABILITY_FLOWS],
  ['database seed', SEEDED_CAPABILITY_FLOWS],
])('the delegate steps of the %s capability flows', (_source, flows) => {
  const delegateFlows = flows.filter((flow) =>
    flow.steps.some((step) => step['operation'] === 'agent.control.delegate'),
  );

  it('has delegate steps to hold', () => {
    expect(delegateFlows.length).toBeGreaterThan(0);
  });

  it.each(delegateFlows.map((flow) => [flow.flowId, flow] as const))(
    '%s stores the sub-agent result of a completed delegation in state.result',
    async (_flowId, flow) => {
      const def = flow as unknown as AgentDefinition;
      const delegateStep = flow.steps.find(
        (step) => step['operation'] === 'agent.control.delegate',
      )!;
      const stepId = delegateStep['stepId'] as string;
      const payloadStore = createMemoryPayloadStore();

      const run = async (output: unknown) =>
        applyOutputMapping(
          payloadStore,
          emptyState(),
          def,
          stepId,
          EXECUTION,
          await storeOutput(payloadStore, output),
          false,
          NOW,
        );

      const completed = await run(DELEGATE_OUTPUTS.completed);
      expect(refOf(completed.updatedState, 'result')['value']).toEqual(CHILD_RESULT);
      expect(completed.patch.changed.map((c) => c.key)).toEqual(['result']);

      const warn = vi.spyOn(getOrchestratorLogger(), 'warn').mockImplementation(() => {});
      try {
        for (const output of [DELEGATE_OUTPUTS.paused, DELEGATE_OUTPUTS.fireAndForget]) {
          const { updatedState, patch } = await run(output);
          expect(updatedState.variables['result']).toBeUndefined();
          expect(patch.changed).toEqual([]);
        }
        expect(warn).not.toHaveBeenCalled();

        await run({ childSessionId: 'child-1', status: 'SUCCEEDED' });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]?.[1]).toMatchObject({ unmatchedPaths: ['childOutput'] });
      } finally {
        warn.mockRestore();
      }
    },
  );
});
