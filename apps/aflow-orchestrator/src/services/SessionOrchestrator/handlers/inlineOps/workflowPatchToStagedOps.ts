import type {
  Workflow,
  StagedChangeOp,
  SkillDiagnostic,
  SkillGoal,
  SkillCampaignContract,
} from '@aflow/schemas';
import {
  SkillGoalSchema,
  CampaignContractFieldSchema,
  StagedChangeOpSchema,
  WorkflowSchema,
} from '@aflow/schemas';
import type { WorkflowPatchInput } from '@aflow/schemas';
import { applyJsonPatch, JsonPatchError } from '@aflow/lib';
import {
  describeZodIssues,
  materializeAndValidateSkillConfig,
  renderSkillDiagnostics,
  type SkillCampaignManifestParams,
} from '@aflow/cybernetic-runtime';
import type { ZodIssue } from 'zod';
import { deriveTaskContracts } from './deriveTaskContracts.js';
import { authoredSystemFeedback, stageWorkflowDiff } from './stageWorkflowDiff.js';

/** The slice of the manifest a `workflow.manage.patch` may edit via `/goal` + `/campaign`. */
export interface ManifestPatchDoc {
  goal?: SkillGoal;
  campaign?: SkillCampaignContract;
}

/** A JSON-Patch op targets the manifest when its first segment is goal/campaign. */
export function isManifestPatchOp(op: WorkflowPatchInput['operations'][number]): boolean {
  const seg = parsePath(op.path).segments[0];
  return seg === 'goal' || seg === 'campaign';
}

export interface ConversionResult {
  ops: StagedChangeOp[];
  unsupported: string[];
}

interface ParsedPath {
  segments: string[];
  /** The original `/a/b/c` string for error messages. */
  raw: string;
}

function parsePath(path: string): ParsedPath {
  // RFC 6902 path: leading slash, segments split on /, ~0 → ~ and ~1 → /.
  const segments = path
    .split('/')
    .slice(1)
    .map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'));
  return { segments, raw: path };
}

function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * Hold a lowered op to the shape the proposal store reads back. An op the
 * store refuses would be written, return its id and then never be readable.
 */
function storable(
  jp: WorkflowPatchInput['operations'][number],
  out: StagedChangeOp | { unsupported: string },
): StagedChangeOp | { unsupported: string } {
  if ('unsupported' in out) return out;
  const parsed = StagedChangeOpSchema.safeParse(out);
  if (parsed.success) return out;
  return {
    unsupported: `${jp.op} ${jp.path} lowers to a ${out.op} op the proposal store refuses: ${describeZodIssues(parsed.error.issues)}`,
  };
}

/**
 * Convert one manifest JSON-Patch op (`/goal` or `/campaign/fields/{key}`) into
 * a manifest StagedChangeOp, against a shadow `{ goal, campaign }` doc. Whole-
 * field/whole-goal ops map directly; nested ops are applied to the shadow
 * subtree and re-emitted as the complete value (mirroring the task-context
 * lowering above).
 */
function convertManifestOne(
  op: WorkflowPatchInput['operations'][number],
  shadow: ManifestPatchDoc,
): StagedChangeOp | { unsupported: string } {
  const { segments } = parsePath(op.path);

  if (op.op === 'move' || op.op === 'copy' || op.op === 'test') {
    return {
      unsupported: `Op shape "${op.op} ${op.path}" is not supported for goal/campaign patches. Use replace/add/remove.`,
    };
  }

  // -- /goal (whole goal, or a nested field re-emitted as the whole goal) --
  if (segments[0] === 'goal') {
    if (op.op === 'remove') {
      return { unsupported: `remove ${op.path} is not allowed — a skill must always have a goal.` };
    }
    let nextGoalRaw: unknown;
    if (segments.length === 1) {
      nextGoalRaw = op.value;
    } else {
      const sub = tryApplySubPatch(shadow.goal, segments.slice(1), op);
      if (!sub.ok) return { unsupported: sub.unsupported };
      nextGoalRaw = sub.value;
    }
    const parsed = SkillGoalSchema.safeParse(nextGoalRaw);
    if (!parsed.success) {
      return {
        unsupported: `${op.op} ${op.path} requires a valid SkillGoal: ${parsed.error.message}`,
      };
    }
    return { op: 'update_goal', goal: parsed.data };
  }

  // -- /campaign/fields/{key} (whole field add/update/remove, or nested) --
  if (segments[0] === 'campaign' && segments[1] === 'fields' && segments.length >= 3) {
    const fieldKey = segments[2]!;
    if (op.op === 'remove' && segments.length === 3) {
      return { op: 'campaign.field.remove', fieldKey };
    }
    const existingField = shadow.campaign?.fields[fieldKey];
    let nextFieldRaw: unknown;
    if (segments.length === 3) {
      nextFieldRaw = op.value;
    } else {
      const sub = tryApplySubPatch(existingField, segments.slice(3), op);
      if (!sub.ok) return { unsupported: sub.unsupported };
      nextFieldRaw = sub.value;
    }
    const parsed = CampaignContractFieldSchema.safeParse(nextFieldRaw);
    if (!parsed.success) {
      return {
        unsupported: `${op.op} ${op.path} requires a valid campaign contract field: ${parsed.error.message}`,
      };
    }
    // A whole-field `add` on a new key is an add; otherwise (replace, or any
    // nested edit of an existing field) it is an update.
    const isAdd = op.op === 'add' && segments.length === 3 && existingField === undefined;
    return isAdd
      ? { op: 'campaign.field.add', fieldKey, field: parsed.data }
      : { op: 'campaign.field.update', fieldKey, field: parsed.data };
  }

  return {
    unsupported:
      `Op shape "${op.op} ${op.path}" is not supported for goal/campaign patches. ` +
      `Supported: replace /goal, and add/replace/remove /campaign/fields/{key}.`,
  };
}

type SubPatchResult = { ok: true; value: unknown } | { ok: false; unsupported: string };

/** Apply a single sub-path RFC op to a subtree, returning the new subtree or unsupported. */
function tryApplySubPatch(
  subtree: unknown,
  subSegments: string[],
  op: WorkflowPatchInput['operations'][number],
): SubPatchResult {
  if (subtree === undefined) {
    return {
      ok: false,
      unsupported: `${op.op} ${op.path} targets a nested field that does not exist yet.`,
    };
  }
  const subPath = `/${subSegments.map(escapePointerSegment).join('/')}`;
  try {
    const value = applyJsonPatch(subtree, [
      { ...op, path: subPath },
    ] as WorkflowPatchInput['operations']);
    return { ok: true, value };
  } catch (err) {
    const detail =
      err instanceof JsonPatchError
        ? `${err.message}${err.opPath ? ` (at ${err.opPath})` : ''}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, unsupported: `${op.op} ${op.path} cannot be applied: ${detail}` };
  }
}

/**
 * Convert the manifest-targeting subset of a patch (`/goal`, `/campaign/...`)
 * into manifest StagedChangeOps. Walks a shadow manifest doc so nested-field
 * ops and `add`-vs-`update` disambiguation resolve against prior ops.
 */
export function convertManifestPatchToStagedOps(
  jsonPatchOps: WorkflowPatchInput['operations'],
  manifest: ManifestPatchDoc,
): ConversionResult {
  const ops: StagedChangeOp[] = [];
  const unsupported: string[] = [];
  let shadow: ManifestPatchDoc = JSON.parse(JSON.stringify(manifest)) as ManifestPatchDoc;
  // A contract-less skill has no `campaign` object — seed an empty fields map so
  // `add /campaign/fields/{key}` (the first field) resolves at the JSON-Patch
  // level. The emitted op is still campaign.field.add; the engine creates the
  // contract. An all-removed contract is cleared back to undefined by the engine.
  if (!shadow.campaign) shadow.campaign = { fields: {} };
  for (const jp of jsonPatchOps) {
    const out = storable(jp, convertManifestOne(jp, shadow));
    if ('unsupported' in out) {
      unsupported.push(out.unsupported);
    } else {
      ops.push(out);
    }
    try {
      shadow = applyJsonPatch<ManifestPatchDoc>(shadow, [jp]);
    } catch (err) {
      const detail =
        err instanceof JsonPatchError
          ? `${err.message}${err.opPath ? ` (at ${err.opPath})` : ''}`
          : err instanceof Error
            ? err.message
            : String(err);
      unsupported.push(
        `Op "${jp.op} ${jp.path}" cannot be applied to the patched manifest: ${detail}`,
      );
      break;
    }
  }
  return { ops, unsupported };
}

type WorkflowTask = Workflow['tasks'][number];

/** Why a whole workflow patch is refused. Each code names the stage that refused it. */
export type WorkflowPatchRefusalCode =
  | 'WORKFLOW_PATCH_INVALID'
  | 'WORKFLOW_FIELD_TOO_LONG'
  | 'WORKFLOW_CONTRACT_UNDERIVABLE'
  | 'GRAPH_INVALID'
  | 'WORKFLOW_PATCH_UNSUPPORTED';

export type WorkflowPatchOutcome =
  | {
      ok: true;
      /** The ops a proposal stores, lowered from the patched copy as a whole. */
      ops: StagedChangeOp[];
      /** The patched copy with every derived contract derived again. */
      workflow: Workflow;
      /** The same copy materialized, as a run start would execute it. */
      materializedTasks: WorkflowTask[];
    }
  | {
      ok: false;
      code: WorkflowPatchRefusalCode;
      reason: string;
      diagnostics?: SkillDiagnostic[];
    };

/**
 * Stage a workflow patch by its outcome. Every edit is applied to a copy of
 * the workflow, the derived contracts are derived again on the copy, and the
 * copy runs the graph and contract validation a run start runs. The patch is
 * accepted or refused as a whole: an edit that is invalid alone and valid with
 * the rest of the patch passes, and nothing is validated op by op.
 */
export function convertWorkflowPatchToStagedOps(
  jsonPatchOps: WorkflowPatchInput['operations'],
  existing: Workflow,
  options: { campaign?: SkillCampaignManifestParams } = {},
): WorkflowPatchOutcome {
  const unsupportedShape = jsonPatchOps.find(
    (op) => op.op === 'move' || op.op === 'copy' || op.op === 'test',
  );
  if (unsupportedShape) {
    return {
      ok: false,
      code: 'WORKFLOW_PATCH_UNSUPPORTED',
      reason: `Op "${unsupportedShape.op} ${unsupportedShape.path}" is not supported in a definition patch. Express the same change with replace, add or remove.`,
    };
  }

  const parsedBefore = WorkflowSchema.safeParse(existing);
  const before = parsedBefore.success ? parsedBefore.data : existing;

  let patched: Workflow;
  try {
    patched = applyJsonPatch<Workflow>(before, jsonPatchOps);
  } catch (err) {
    const detail =
      err instanceof JsonPatchError
        ? `${err.message}${err.opPath ? ` (op ${String(err.opIndex ?? '?')} at ${err.opPath})` : ''}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { ok: false, code: 'WORKFLOW_PATCH_INVALID', reason: `Patch failed: ${detail}` };
  }

  const parsed = WorkflowSchema.safeParse(patched);
  if (!parsed.success) {
    const tooLong = tooLongFields(parsed.error.issues, patched);
    if (tooLong.length > 0) {
      return { ok: false, code: 'WORKFLOW_FIELD_TOO_LONG', reason: tooLong.join('\n') };
    }
    return {
      ok: false,
      code: 'WORKFLOW_PATCH_INVALID',
      reason: `The patched workflow fails schema validation, so the patch is refused as a whole: ${describeZodIssues(parsed.error.issues)}`,
    };
  }
  if (parsed.data.slug !== before.slug || parsed.data.id !== before.id) {
    return {
      ok: false,
      code: 'WORKFLOW_PATCH_INVALID',
      reason:
        'Patch may not change the workflow slug or id: they are fixed once the workflow exists.',
    };
  }

  const authoredFeedback = authoredSystemFeedback(before, parsed.data);
  if (authoredFeedback.length > 0) {
    return { ok: false, code: 'WORKFLOW_PATCH_INVALID', reason: authoredFeedback.join('\n') };
  }

  const derived = deriveTaskContracts(before, parsed.data);
  if (!derived.ok) {
    return {
      ok: false,
      code: 'WORKFLOW_CONTRACT_UNDERIVABLE',
      reason: `The patch is refused as a whole, because a derived contract cannot be derived on the patched workflow:\n${derived.reasons.join('\n')}`,
    };
  }
  const workflow: Workflow = { ...parsed.data, tasks: derived.tasks };

  const { materializedTasks, validity } = materializeAndValidateSkillConfig({
    tasks: workflow.tasks,
    stateVariables: workflow.stateVariables,
    output: workflow.output,
    runInputs: workflow.runInputs,
    ...(options.campaign ? { campaign: { ...options.campaign, outcomes: workflow.outcomes } } : {}),
  });
  if (validity.status === 'invalid') {
    return {
      ok: false,
      code: 'GRAPH_INVALID',
      reason: `Workflow validation failed after patch, so the patch is refused as a whole:\n${renderSkillDiagnostics(validity.diagnostics)}`,
      diagnostics: validity.diagnostics,
    };
  }

  const diff = stageWorkflowDiff(before, workflow);
  if (diff.unstageable.length > 0) {
    return { ok: false, code: 'WORKFLOW_PATCH_UNSUPPORTED', reason: diff.unstageable.join('\n') };
  }
  for (const op of diff.ops) {
    const stored = StagedChangeOpSchema.safeParse(op);
    if (!stored.success) {
      return {
        ok: false,
        code: 'WORKFLOW_PATCH_UNSUPPORTED',
        reason: `The patch lowers to a ${op.op} op the proposal store refuses: ${describeZodIssues(stored.error.issues)}`,
      };
    }
  }
  return { ok: true, ops: diff.ops, workflow, materializedTasks };
}

/**
 * Name each text field the patch made longer than the workflow stores. The
 * patch takes as much as storage does, so the stored limit is the patch limit.
 */
function tooLongFields(issues: readonly ZodIssue[], patched: Workflow): string[] {
  const out: string[] = [];
  for (const issue of issues) {
    if (issue.code !== 'too_big' || issue.type !== 'string') continue;
    const value = valueAt(patched, issue.path);
    const length = typeof value === 'string' ? value.length : undefined;
    const limit = Number(issue.maximum);
    out.push(
      `The patch sets ${pointer(patched, issue.path)} to ${length === undefined ? 'more than' : String(length)} characters. ` +
        `Its stored limit is ${String(limit)} characters, and the patch limit is the same ${String(limit)}. ` +
        `Shorten it to ${String(limit)} characters or fewer.`,
    );
  }
  return out;
}

function valueAt(doc: unknown, path: ReadonlyArray<string | number>): unknown {
  let node = doc;
  for (const segment of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string | number, unknown>)[segment];
  }
  return node;
}

/** The field as an agent addresses it: a task by its id rather than its position. */
function pointer(patched: Workflow, path: ReadonlyArray<string | number>): string {
  const segments = path.map((segment, i) => {
    if (i === 1 && path[0] === 'tasks' && typeof segment === 'number') {
      return patched.tasks[segment]?.taskId ?? String(segment);
    }
    return String(segment);
  });
  return `/${segments.join('/')}`;
}
