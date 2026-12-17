import { describe, it, expect } from 'vitest';
import AjvModule from 'ajv';
import { datetimeRegex } from 'zod';
import { emittedObjectFieldBounds } from '../../operations/workflow/emittedFieldBounds.js';
import { retryFailedTaskResolutionBranch } from '../../operations/workflow/registrations.js';
import { WorkflowRunResumeInputSchema } from '../../operations/workflow/runResume.js';
import { buildCoreToolSpec } from '../coreToolSpec.js';
import { getAllOperationIds, getOperation } from '../registry.js';

/**
 * Same construction the AI executor validates tool arguments with
 * (`apps/aflow-executor-ai/src/handlers/ai/ajv.ts`). If these two ever diverge,
 * this suite stops testing the thing that actually gates a tool call.
 */
type AjvCtor = new (opts: { allErrors?: boolean; strict?: boolean }) => {
  compile(schema: Record<string, unknown>): (data: unknown) => boolean;
};
const mod = AjvModule as unknown as { default?: AjvCtor };
const Ajv: AjvCtor = mod.default ?? (AjvModule as unknown as AjvCtor);
const ajv = new Ajv({ allErrors: true, strict: false });

/**
 * A full, nested value for every collapsed field — the shape the model would
 * send if it composed the argument from `catalog.tool.list` or from memory of
 * the real schema. Each must survive validation against the COLLAPSED emission.
 */
const FULL_CARD = {
  change: { today: 'The rail shows prose.', after: 'The rail shows the card.' },
  why: ['The operator reads all of the prose to find the decision.'],
  affects: ['The plan rail.'],
  risks: [{ risk: 'Items grow long.', mitigation: 'The guidance asks for short items.' }],
  questions: [{ question: 'Is the card optional?', recommended: 'Yes.' }],
  notDoing: ['No backfill.'],
};

const FULL_NESTED_ARGS: Record<string, Record<string, unknown>> = {
  'plan.node.create': {
    kind: 'decide',
    title: 'Decide the card',
    goal: 'Decide whether nodes carry a card.',
    criteria: 'The operator approves the card.',
    card: FULL_CARD,
  },
  'plan.node.update': {
    nodeId: '9a3e0000-0000-4000-8000-000000000001',
    expectedRevision: 1,
    card: FULL_CARD,
  },
  'host.harness.run': {
    bindingId: 'hb_project',
    task: 'Review the UI',
    browser: { profile: 'ephemeral' },
  },
  'host.file.patch': {
    bindingId: 'hb_project',
    patch: 'diff --git a/a b/a\n',
    commit: { branch: 'codex/test', message: 'Update a' },
  },
  'workflow.run.start': {
    slug: 'my-skill',
    simulationRunInput: { seed: 'test', baselineVersions: { world: 1 } },
  },
  'memory.store.query': {
    mode: 'search',
    query: 'anything',
    filters: {
      docType: ['markdown'],
      tagsAny: ['a'],
      updatedAfter: '2026-01-01T00:00:00Z',
      properties: { status: 'open' },
    },
    budget: { limit: 10, maxSnippetBytes: 500 },
    expand: { links: 1, direction: 'both' },
  },
  'workflow.run.resume': {
    runId: '9a3e0000-0000-4000-8000-000000000001',
    pauseVersion: 3,
    resolution: {
      mode: 'provide_input',
      taskId: 'ask-operator',
      inputs: { answer: 'yes' },
    },
  },
  'memory.store.get': {
    target: {
      path: '/x.md',
      version: 3,
      expectedContentHash: 'abc123',
    },
    view: 'content',
    lineRange: { startLine: 1, endLine: 20 },
    byteRange: { start: 0, end: 100 },
    itemRange: { start: 0, count: 10 },
  },
};

/**
 * The most chars one collapsed field may emit. `workflow.run.resume` alone
 * gets more room: its ceiling sits below the 1,578-char union it collapses and
 * leaves room for every payload field it declares, the Zod datetime regex its
 * `failedAt` carries as a `pattern` among them. Every other operation keeps
 * the 900-char bound.
 */
const DEFAULT_COLLAPSED_FIELD_CEILING = 900;
const COLLAPSED_FIELD_CEILING_BY_OPERATION: Readonly<Record<string, number>> = {
  'workflow.run.resume': 1500,
};
function collapsedFieldCeiling(operationId: string): number {
  return COLLAPSED_FIELD_CEILING_BY_OPERATION[operationId] ?? DEFAULT_COLLAPSED_FIELD_CEILING;
}

describe('collapsedFieldCeiling', () => {
  it('holds every operation but workflow.run.resume to 900 chars', () => {
    expect(Object.keys(COLLAPSED_FIELD_CEILING_BY_OPERATION)).toEqual(['workflow.run.resume']);
    const over900 = 'x'.repeat(900);
    for (const operationId of ['plan.node.create', 'memory.store.query', 'host.harness.run']) {
      expect(collapsedFieldCeiling(operationId)).toBe(900);
      expect(over900.length < collapsedFieldCeiling(operationId), operationId).toBe(false);
    }
    expect(over900.length < collapsedFieldCeiling('workflow.run.resume')).toBe(true);
  });
});

describe('agentCollapsedFields — emission narrows, acceptance does not', () => {
  const collapsed = getAllOperationIds().filter(
    (id) => getOperation(id)?.agentCollapsedFields !== undefined,
  );

  it('is in use — a passing suite over an empty set proves nothing', () => {
    expect(collapsed.length).toBeGreaterThan(0);
  });

  for (const operationId of collapsed) {
    describe(operationId, () => {
      const spec = buildCoreToolSpec(operationId);
      const schema = spec?.inputSchema as Record<string, unknown>;
      const fields = Object.keys(getOperation(operationId)?.agentCollapsedFields ?? {});

      it('emits each collapsed field as a described object with no nested shape', () => {
        const props = schema['properties'] as Record<string, Record<string, unknown>>;
        for (const field of fields) {
          expect(props[field], `${field} should still be emitted`).toBeDefined();
          expect(props[field]?.['type']).toBe('object');
          // The description is now the model's only shape information, so an
          // empty one would leave the argument genuinely unusable.
          expect(String(props[field]?.['description'] ?? '').length).toBeGreaterThan(40);
          // An object-form replacement may keep part of the shape typed (an
          // `enum` constrains generation in a way prose cannot). What must be
          // gone either way is the full nesting the collapse exists to remove.
          const emitted = JSON.stringify(props[field]);
          expect(emitted.length).toBeLessThan(collapsedFieldCeiling(operationId));
        }
      });

      it('still ACCEPTS the full nested value under the executor Ajv config', () => {
        const args = FULL_NESTED_ARGS[operationId];
        expect(args, `add a full-nested fixture for ${operationId}`).toBeDefined();
        expect(ajv.compile(schema)(args)).toBe(true);
      });

      it('leaves the server-side contract untouched', () => {
        // The emitted schema is a view. `inputZod` is the contract, and it must
        // still parse the same full value — that is what makes narrowing the
        // emission safe rather than a silent capability cut.
        const op = getOperation(operationId);
        expect(op?.inputZod.safeParse(FULL_NESTED_ARGS[operationId]).success).toBe(true);
      });
    });
  }
});

/**
 * `workflow.run.resume` collapses a seven-branch discriminated union, so one
 * fixture proves almost nothing — a wrapper that accidentally constrained the
 * payload would still pass on whichever branch happened to be chosen. Every
 * mode is checked, and each is validated against the COLLAPSED emission and
 * re-parsed by the real `inputZod`.
 */
describe('workflow.run.resume — every resolution mode survives the collapse', () => {
  const RUN_ID = '9a3e0000-0000-4000-8000-000000000001';
  const byMode: Array<[string, Record<string, unknown>]> = [
    ['replace_output', { mode: 'replace_output', output: { anything: true } }],
    [
      're_execute',
      {
        mode: 're_execute',
        instructions: [{ taskId: 't1', text: 'try again' }],
        remediationConfirmed: true,
      },
    ],
    ['acknowledge', { mode: 'acknowledge' }],
    ['provide_input', { mode: 'provide_input', taskId: 't1', inputs: { answer: 'yes' } }],
    ['fail', { mode: 'fail', reason: 'operator declined' }],
    ['reject', { mode: 'reject', comment: 'not now' }],
    [
      'retry_failed_task',
      {
        mode: 'retry_failed_task',
        taskId: 't1',
        failedAt: '2026-08-21T10:00:00.000Z',
        attempt: 2,
      },
    ],
  ];

  const spec = buildCoreToolSpec('workflow.run.resume');
  const validate = ajv.compile(spec?.inputSchema as Record<string, unknown>);
  const op = getOperation('workflow.run.resume');

  // This enum is the SOLE carrier of the resolution-mode set: the Helmsman
  // prompt no longer enumerates the modes, because an enum constrains
  // generation where prose only advised it. Collapsing `mode` to a plain
  // described object here would remove the set from the model's view entirely
  // with nothing failing in the prompt package.
  it('still advertises every mode as an enum — prose does not constrain generation', () => {
    const resolution = (
      spec?.inputSchema as Record<string, Record<string, Record<string, unknown>>>
    )['properties']?.['resolution'] as Record<string, Record<string, Record<string, unknown>>>;
    const modes = resolution['properties']?.['mode']?.['enum'] as string[] | undefined;
    expect(new Set(modes)).toEqual(new Set(byMode.map(([m]) => m)));
  });

  it('declares the retry_failed_task CAS fields, so a call carrying them validates intact', () => {
    const resolution = (
      spec?.inputSchema as Record<string, Record<string, Record<string, unknown>>>
    )['properties']?.['resolution'] as Record<string, Record<string, Record<string, unknown>>>;
    expect(resolution['properties']?.['taskId']).toMatchObject({ type: 'string' });
    expect(resolution['properties']?.['failedAt']).toMatchObject({
      type: 'string',
      format: 'date-time',
    });
    expect(resolution['properties']?.['attempt']).toMatchObject({ type: 'integer', minimum: 1 });

    const args = {
      runId: RUN_ID,
      resolution: {
        mode: 'retry_failed_task',
        taskId: 'round-4-review',
        failedAt: '2026-12-05T22:05:00.000Z',
        attempt: 1,
      },
    };
    expect(validate(args)).toBe(true);
    const parsed = op?.inputZod.safeParse(args);
    expect(parsed?.success).toBe(true);
    expect((parsed?.data as { resolution: unknown }).resolution).toEqual(args.resolution);
    expect(
      validate({ runId: RUN_ID, resolution: { ...args.resolution, attempt: 0 } }),
      'attempt is a positive integer on the emitted schema as on inputZod',
    ).toBe(false);
  });

  it('refuses at the tool gate every retry_failed_task CAS value that inputZod refuses', () => {
    const valid = {
      mode: 'retry_failed_task',
      taskId: 'round-4-review',
      failedAt: '2026-12-05T22:05:00.000Z',
      attempt: 1,
    };
    const refused: Array<[string, Record<string, unknown>]> = [
      ['failedAt with an offset', { failedAt: '2026-12-05T23:05:00+01:00' }],
      ['failedAt with no time', { failedAt: '2026-12-05' }],
      ['failedAt on a day the calendar lacks', { failedAt: '2026-02-30T10:00:00Z' }],
      ['failedAt as free text', { failedAt: 'yesterday' }],
      ['taskId empty', { taskId: '' }],
      ['taskId over 64 chars', { taskId: 'x'.repeat(65) }],
    ];
    for (const [label, patch] of refused) {
      const args = { runId: RUN_ID, resolution: { ...valid, ...patch } };
      expect(op?.inputZod.safeParse(args).success, `inputZod refuses ${label}`).toBe(false);
      expect(validate(args), `the tool gate refuses ${label}`).toBe(false);
    }
    const atBound = { runId: RUN_ID, resolution: { ...valid, taskId: 'x'.repeat(64) } };
    expect(validate(atBound)).toBe(true);
    expect(op?.inputZod.safeParse(atBound).success).toBe(true);
  });

  it('reads the CAS field bounds from inputZod, so a Zod bound change reaches the tool gate', () => {
    const resolution = (
      spec?.inputSchema as Record<string, Record<string, Record<string, unknown>>>
    )['properties']?.['resolution'] as Record<string, Record<string, Record<string, unknown>>>;
    const emitted = {
      taskId: resolution['properties']?.['taskId'],
      failedAt: resolution['properties']?.['failedAt'],
      attempt: resolution['properties']?.['attempt'],
    };
    expect(op?.inputZod).toBe(WorkflowRunResumeInputSchema);
    const branch = retryFailedTaskResolutionBranch(WorkflowRunResumeInputSchema);
    expect(emitted).toEqual(emittedObjectFieldBounds(branch, ['taskId', 'failedAt', 'attempt']));
    // The bounds RetryFailedTaskResolutionSchema sets today, in the bytes the
    // emitted schema has carried. A change to the Zod bounds moves this line.
    expect(JSON.stringify(emitted)).toBe(
      JSON.stringify({
        taskId: { type: 'string', minLength: 1, maxLength: 64 },
        failedAt: {
          type: 'string',
          format: 'date-time',
          pattern: datetimeRegex({ precision: null, offset: false, local: false }).source,
        },
        attempt: { type: 'integer', minimum: 1 },
      }),
    );
  });

  it('leaves the CAS fields optional at the tool gate, so inputZod refuses a mode-only call', () => {
    // Only retry_failed_task needs them, and the emitted schema has no per-mode
    // `required`. Dispatch is where an omitted field is refused.
    const args = { runId: RUN_ID, resolution: { mode: 'retry_failed_task' } };
    expect(validate(args)).toBe(true);
    expect(op?.inputZod.safeParse(args).success).toBe(false);
  });

  for (const [mode, resolution] of byMode) {
    it(`accepts mode "${mode}"`, () => {
      // `retry_failed_task` is the one mode that must NOT carry pauseVersion.
      const args =
        mode === 'retry_failed_task'
          ? { runId: RUN_ID, resolution }
          : { runId: RUN_ID, pauseVersion: 1, resolution };
      expect(validate(args), `collapsed emission rejected ${mode}`).toBe(true);
      expect(op?.inputZod.safeParse(args).success, `inputZod rejected ${mode}`).toBe(true);
    });
  }
});

/**
 * A provider that decodes tool arguments against the declared schema (Gemini
 * function calling, a grammar-constrained decoder) can only emit the
 * properties a schema declares. A payload field the emitted `resolution` omits
 * therefore never reaches validation, and the refusal names it as missing.
 */
function declaredOnly(value: unknown, schema: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const properties = (schema as { properties?: Record<string, unknown> } | undefined)?.properties;
  if (properties === undefined) return value;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (key in properties) out[key] = declaredOnly(field, properties[key]);
  }
  return out;
}

describe('workflow.run.resume — every payload field reaches validation as sent', () => {
  const RUN_ID = '9a3e0000-0000-4000-8000-000000000001';
  const spec = buildCoreToolSpec('workflow.run.resume');
  const op = getOperation('workflow.run.resume');
  const byMode: Array<[string, Record<string, unknown>]> = [
    [
      'retry_failed_task',
      {
        mode: 'retry_failed_task',
        taskId: 'checks',
        failedAt: '2026-12-12T09:10:00.000Z',
        attempt: 3,
        remediationNote: 'Fixed the lint rule the checks row failed on.',
        remediationConfirmed: true,
      },
    ],
    ['provide_input', { mode: 'provide_input', taskId: 't1', inputs: { answer: 'yes' } }],
    ['replace_output', { mode: 'replace_output', output: { verdict: 'pass', score: 4 } }],
    [
      're_execute',
      {
        mode: 're_execute',
        instructions: [{ taskId: 't1', text: 'try again' }],
        remediationConfirmed: true,
      },
    ],
    ['fail', { mode: 'fail', reason: 'operator declined' }],
    ['reject', { mode: 'reject', comment: 'not now' }],
  ];

  for (const [mode, resolution] of byMode) {
    it(`keeps every ${mode} payload field through a decoder bound to the emitted schema`, () => {
      const sent =
        mode === 'retry_failed_task'
          ? { runId: RUN_ID, resolution }
          : { runId: RUN_ID, pauseVersion: 1, resolution };
      const decoded = declaredOnly(sent, spec?.inputSchema) as { resolution: unknown };
      expect(decoded.resolution).toEqual(resolution);
      const parsed = op?.inputZod.safeParse(decoded);
      expect(parsed?.success).toBe(true);
      expect((parsed?.data as { resolution: unknown }).resolution).toEqual(resolution);
    });
  }
});
