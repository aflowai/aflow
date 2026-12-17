import {
  MediaAssetSchema,
  RuntimeStateValueSchema,
  type AgentDefinition,
  type StateVariable,
  type StateValueRef,
  type StepUsageBreakdown,
  type RunUsageSummary,
  type StepDefinition,
  type TransitionConditionContext,
  evaluateTransitionCondition,
  parseTransitionCondition,
} from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import type { PayloadStore } from '@aflow/payload-store';
import type { TenantId, SessionId, StepExecutionId, PayloadRef } from '@aflow/schemas';
import { getOrchestratorLogger } from '../../../lib/orchestratorLogger.js';

/** Max serialized size for inline state variable values (32KB).
 * Raised from 4KB to accommodate structured data like operations catalogs (~15KB)
 * that must be available synchronously on the hot path for config resolution. */
const MAX_INLINE_STATE_VALUE_BYTES = 32768;

/** Longest string any preview keeps, however that preview was built. */
const MAX_PREVIEW_STRING_CHARS = 120;

/** The variable holding the last text an agent turn wrote. A turn whose message is blank leaves it alone. */
export const ASSISTANT_MESSAGE_VAR_KEY = 'chat.assistant_message';

// ============================================================================
// Variable value helpers (type-safe access to z.record(z.string(), z.unknown()))
// ============================================================================

/** Get version from a runtime state variable (unknown). Returns 0 if invalid. */
export function getVariableVersion(v: unknown): number {
  const parsed = RuntimeStateValueSchema.safeParse(v);
  return parsed.success ? parsed.data.version : 0;
}

/** Get ref from a runtime state variable (unknown). Returns null if invalid. */
export function getVariableRef(v: unknown): StateValueRef | null {
  const parsed = RuntimeStateValueSchema.safeParse(v);
  return parsed.success ? parsed.data.ref : null;
}

// ============================================================================

/**
 * Read a scalar inline variable from runtime state.
 * Returns `defaultValue` when the variable is absent, not inline, or the
 * wrong type. Eliminates the repeated `as { ref?: … } | undefined` cast
 * pattern used across the orchestrator.
 */
export function readInlineVar<T>(
  runtimeState: NonNullable<SessionHotState['runtimeState']>,
  key: string,
  defaultValue: T,
): T {
  const entry = runtimeState.variables[key] as
    { ref?: { kind: string; value?: unknown } } | undefined;
  if (entry?.ref?.kind !== 'inline') return defaultValue;
  const val = entry.ref.value;
  if (val === undefined || val === null) return defaultValue;
  // Type guard: only return if runtime type matches the default's type
  if (typeof val === typeof defaultValue) return val as T;
  // Special case: Array default — check if val is also an array
  if (Array.isArray(defaultValue) && Array.isArray(val)) return val as T;
  return defaultValue;
}

/**
 * Write an inline variable to a mutable variables record.
 * Returns the new entry (for chaining / patching).
 */
export function writeInlineVar(
  variables: Record<string, unknown>,
  key: string,
  value: unknown,
  meta: { nowMs: number; stepExecutionId: string; stepId: string; version?: number },
): void {
  variables[key] = {
    ref: { kind: 'inline', value },
    updatedAtMs: meta.nowMs,
    updatedBy: {
      stepExecutionId: meta.stepExecutionId,
      stepId: meta.stepId,
      actor: 'orchestrator',
    },
    version: meta.version ?? 1,
  };
}

/**
 * Build the context a transition edge's `when` reads: the step's `output` and
 * the inline values of `state`. A variable held as a payload reference is left
 * out, so a condition on it reads as missing. `unroutableEdgeError` refuses
 * an edge routing would reach that reads one.
 */
export function transitionConditionContext(
  runtimeState: SessionHotState['runtimeState'],
  output: unknown,
): TransitionConditionContext {
  const state: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(runtimeState?.variables ?? {})) {
    const ref = (entry as { ref?: { kind?: string; value?: unknown } } | undefined)?.ref;
    if (ref?.kind === 'inline') state[key] = ref.value;
  }
  return { output, state };
}

/**
 * Error code a run fails under when a `when` reads a value it cannot read: a
 * state variable held by reference, or a step output that could not be read.
 */
export const REF_STATE_ROUTING_FAILED = 'REF_STATE_ROUTING_FAILED';

/**
 * A step's output could not be read and a `when` on its success edges reads
 * it. The run fails rather than take a branch the real output may contradict.
 */
export class UnreadOutputRoutingError extends Error {
  readonly code = REF_STATE_ROUTING_FAILED;

  constructor(
    readonly stepId: string,
    cause: unknown,
  ) {
    super(
      `Step ${stepId} succeeded but its output could not be read, and a transition ` +
        `condition reads the output: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'UnreadOutputRoutingError';
  }
}

/**
 * A `when` on a step's edges reads a state variable held as a payload
 * reference. The run fails rather than take a branch the stored value may
 * contradict.
 */
export class RefStateRoutingError extends Error {
  readonly code = REF_STATE_ROUTING_FAILED;

  constructor(
    readonly stepId: string,
    readonly variable: string,
  ) {
    super(
      `Step ${stepId} has a transition condition that reads state.${variable}, but ` +
        `state.${variable} is held as a payload reference and a condition reads only ` +
        `inline state. Branch on the step's output or on a small inline variable.`,
    );
    this.name = 'RefStateRoutingError';
  }
}

/**
 * The error for the first edge routing would reach whose `when` reads a value
 * it cannot read, or null when routing settles before any such edge. Edges
 * are walked in the order `resolveNextStep` takes them. An edge after one
 * without a `when`, or after one whose `when` holds, never fails the run. A
 * state variable held as a payload reference, or an output that could not be
 * read, would read as missing: a negated condition on it would hold and a
 * comparison would fail.
 */
export function unroutableEdgeError(
  stepId: string,
  edges: StepDefinition['onSuccess']['next'] | undefined,
  runtimeState: SessionHotState['runtimeState'],
  context: TransitionConditionContext,
  unreadOutput: { cause: unknown } | null = null,
): RefStateRoutingError | UnreadOutputRoutingError | null {
  const variables = runtimeState?.variables ?? {};
  const ordered = [...(edges ?? [])].sort((a, b) => b.priority - a.priority);
  for (const edge of ordered) {
    if (!edge.when) return null;
    const [root, variable] = parseTransitionCondition(edge.when)?.path ?? [];
    if (unreadOutput && root?.kind === 'key' && root.key === 'output') {
      return new UnreadOutputRoutingError(stepId, unreadOutput.cause);
    }
    if (
      root?.kind === 'key' &&
      root.key === 'state' &&
      variable?.kind === 'key' &&
      Object.prototype.hasOwnProperty.call(variables, variable.key)
    ) {
      const ref = (variables[variable.key] as { ref?: { kind?: string } } | undefined)?.ref;
      if (ref?.kind !== 'inline') return new RefStateRoutingError(stepId, variable.key);
    }
    if (evaluateTransitionCondition(edge.when, context)) return null;
  }
  return null;
}

// ============================================================================

/**
 * Accumulate a step's usage into the run-level usage summary.
 * Returns a new RunUsageSummary (never mutates the input).
 */
export function accumulateUsageSummary(
  prev: RunUsageSummary | undefined,
  usage: StepUsageBreakdown | undefined,
): RunUsageSummary {
  const base: RunUsageSummary = prev ?? {
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    models: [],
  };
  if (!usage) return base;
  return {
    totalPromptTokens: base.totalPromptTokens + usage.promptTokens,
    totalCompletionTokens: base.totalCompletionTokens + usage.completionTokens,
    totalTokens: base.totalTokens + usage.totalTokens,
    totalCostUsd: base.totalCostUsd + usage.totalCostUsd,
    models: [...new Set([...base.models, usage.model])],
  };
}

// ============================================================================
// Run-scoped variable definition overlay
// ============================================================================

/**
 * Lightweight variable definition for the run-scoped overlay.
 * Compatible with StateVariable but does not enforce the strict variableId
 * regex (overlay IDs like `ai.agent.chatInput.ai-1` use dots/hyphens).
 */
export interface OverlayVariableDef {
  variableId: string;
  name: string;
  description?: string;
  typeSchema: Record<string, unknown>;
  semanticType?: string;
  lifecycle: { isInput: boolean; isOutput: boolean };
  required?: boolean;
}

/**
 * Parse the serialized overlay from SessionHotState.
 */
export function parseOverlay(runState: {
  variableDefsOverlay?: string | undefined;
}): Record<string, OverlayVariableDef> {
  if (!runState.variableDefsOverlay) return {};
  try {
    return JSON.parse(runState.variableDefsOverlay) as Record<string, OverlayVariableDef>;
  } catch {
    return {};
  }
}

/**
 * Serialize overlay for storage in SessionHotState.
 */
export function serializeOverlay(overlay: Record<string, OverlayVariableDef>): string {
  return JSON.stringify(overlay);
}

/**
 * Merge base flow stateVariables with the run-scoped overlay.
 * Overlay wins on variableId collision.
 *
 * Returns a unified array with the same shape as StateVariable (the overlay
 * entries are cast to match — they satisfy the structural contract even though
 * their IDs may not pass the strict artifact regex).
 */
export function getEffectiveStateVariables(
  agentDef: AgentDefinition,
  runState: { variableDefsOverlay?: string | undefined },
): StateVariable[] {
  const overlay = parseOverlay(runState);
  const overlayIds = new Set(Object.keys(overlay));

  // Start with base definitions (excluding any overridden by overlay)
  const base = agentDef.stateVariables.filter((v) => !overlayIds.has(v.variableId));

  // Add overlay entries, cast to StateVariable shape
  const overlayEntries = Object.values(overlay).map(
    (def) =>
      ({
        variableId: def.variableId,
        name: def.name,
        description: def.description,
        typeSchema: def.typeSchema,
        semanticType: def.semanticType ?? 'text',
        lifecycle: {
          isInput: def.lifecycle.isInput,
          isOutput: def.lifecycle.isOutput,
          persistOnPause: true,
        },
        tags: [],
        required: def.required ?? false,
        sensitive: false,
        immutable: false,
      }) as unknown as StateVariable,
  );

  return [...base, ...overlayEntries];
}

/**
 * Build RequiredVariable descriptors from a list of variable IDs.
 * Looks up definitions in effective state variables to populate metadata.
 */
export function buildRequiredVariables(
  missingVarIds: string[],
  agentDef: AgentDefinition,
  runState?: { variableDefsOverlay?: string | undefined },
): Array<{
  variableId: string;
  name?: string;
  description?: string;
  typeSchema?: Record<string, unknown>;
  semanticType?: string;
  required: true;
}> {
  const effectiveVars = getEffectiveStateVariables(agentDef, runState ?? {});
  return missingVarIds.map((varId) => {
    const varDef = effectiveVars.find((v) => v.variableId === varId);
    return {
      variableId: varId,
      ...(varDef?.name ? { name: varDef.name } : {}),
      ...(varDef?.description ? { description: varDef.description } : {}),
      ...(varDef?.typeSchema ? { typeSchema: varDef.typeSchema } : {}),
      ...(varDef?.semanticType ? { semanticType: varDef.semanticType } : {}),
      required: true as const,
    };
  });
}

// ============================================================================
// Runtime state initialization
// ============================================================================

/**
 * Initialize runtime state from a flow definition's stateVariables + input.
 * If the flow has no stateVariables, creates an implicit "result" output variable.
 *
 * State-variable-first: each isInput variable is populated from the corresponding
 * field in parsedInput by name-match (parsedInput[variableId]). Small values are
 * inlined; large values are stored per-variable in PayloadStore.
 */
export async function initializeRuntimeState(
  agentDef: AgentDefinition,
  inputRef: string | undefined,
  nowMs: number,
  parsedInput?: Record<string, unknown>,
  /** PayloadStore for storing large per-variable values */
  payloadStore?: PayloadStore,
  /** Context for PayloadStore (needed for large value storage) */
  payloadContext?: { tenantId: TenantId; runId: SessionId; stepExecutionId: StepExecutionId },
): Promise<SessionHotState['runtimeState']> {
  const variables: Record<string, unknown> = {};
  const stateVars = agentDef.stateVariables;

  // Initialize declared variables using name-match convention:
  // For each isInput variable, look up parsedInput[variableId] (not the whole payload).
  if (stateVars.length > 0) {
    for (const varDef of stateVars) {
      if (varDef.lifecycle.isInput && parsedInput) {
        const fieldValue = parsedInput[varDef.variableId];
        if (fieldValue !== undefined) {
          // Name-match: variable "prompt" reads from parsedInput["prompt"]
          const ref = await valueToStateRef(
            fieldValue,
            varDef.semanticType,
            payloadStore,
            payloadContext,
          );
          variables[varDef.variableId] = {
            ref,
            updatedAtMs: nowMs,
            updatedBy: { actor: 'api' as const },
            version: 1,
          };
        } else if (varDef.defaultValue !== undefined) {
          // Input variable not provided but has default
          variables[varDef.variableId] = {
            ref: {
              kind: 'inline' as const,
              value: varDef.defaultValue,
              semanticType: varDef.semanticType,
            },
            updatedAtMs: nowMs,
            updatedBy: { actor: 'orchestrator' as const },
            version: 0,
          };
        }
        // else: required input not provided — leave unset for gating (Phase B)
      } else if (varDef.defaultValue !== undefined) {
        variables[varDef.variableId] = {
          ref: {
            kind: 'inline' as const,
            value: varDef.defaultValue,
            semanticType: varDef.semanticType,
          },
          updatedAtMs: nowMs,
          updatedBy: { actor: 'orchestrator' as const },
          version: 0,
        };
      }
      // Otherwise leave the variable unset — it will be written by a step
    }
  }

  return {
    schemaVersion: 1,
    variables,
    version: 0,
    updatedAtMs: nowMs,
  };
}

/**
 * Convert a value to a state variable ref. Inlines small values (<4KB);
 * stores large values in PayloadStore and returns a ref.
 */
async function valueToStateRef(
  value: unknown,
  semanticType: string | undefined,
  payloadStore?: PayloadStore,
  payloadContext?: { tenantId: TenantId; runId: SessionId; stepExecutionId: StepExecutionId },
): Promise<Record<string, unknown>> {
  const serialized = JSON.stringify(value);
  const isSmall = serialized.length < MAX_INLINE_STATE_VALUE_BYTES;

  if (isSmall) {
    const ref: Record<string, unknown> = { kind: 'inline', value };
    if (semanticType) ref['semanticType'] = semanticType;
    return ref;
  }

  // Large value — store per-variable in PayloadStore
  if (payloadStore && payloadContext) {
    try {
      const payloadRef: PayloadRef = await payloadStore.store({
        tenantId: payloadContext.tenantId,
        runId: payloadContext.runId,
        stepExecutionId: payloadContext.stepExecutionId,
        attempt: 1,
        kind: 'state_variable',
        data: value,
      });
      const ref: Record<string, unknown> = { kind: 'ref', payloadRef };
      if (semanticType) ref['semanticType'] = semanticType;
      return ref;
    } catch {
      // Fall back to inline if PayloadStore fails (value may be truncated in display)
      console.warn(
        '[initializeRuntimeState] Failed to store large variable value, falling back to inline',
      );
    }
  }

  // Fallback: inline even if large (no PayloadStore available)
  const ref: Record<string, unknown> = { kind: 'inline', value };
  if (semanticType) ref['semanticType'] = semanticType;
  return ref;
}

// ============================================================================
// Preview truncation
// ============================================================================

function clampPreviewString(value: string): string {
  return value.length > MAX_PREVIEW_STRING_CHARS
    ? value.slice(0, MAX_PREVIEW_STRING_CHARS) + '…'
    : value;
}

/**
 * Recursively truncate a value to produce a valid JSON-serializable preview
 * that stays within `maxBytes`. Truncates long strings, limits array items,
 * and prunes deep objects — always producing a valid object, not broken JSON.
 */
function truncateForPreview(value: unknown, maxBytes: number): unknown {
  const MAX_ARRAY_ITEMS = 3;
  const MAX_DEPTH = 3;

  function truncate(val: unknown, depth: number): unknown {
    if (val === null || val === undefined) return val;
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    if (typeof val === 'string') return clampPreviewString(val);
    if (Array.isArray(val)) {
      if (depth >= MAX_DEPTH) return `[Array(${val.length})]`;
      const items = val.slice(0, MAX_ARRAY_ITEMS).map((item) => truncate(item, depth + 1));
      if (val.length > MAX_ARRAY_ITEMS) {
        items.push(`… +${val.length - MAX_ARRAY_ITEMS} more`);
      }
      return items;
    }
    if (typeof val === 'object') {
      if (depth >= MAX_DEPTH) {
        const keys = Object.keys(val);
        return `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? `, … +${keys.length - 3} more` : ''}}`;
      }
      const obj = val as Record<string, unknown>;
      const keys = Object.keys(obj);
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        result[key] = truncate(obj[key], depth + 1);
      }
      return result;
    }
    return String(val as string | number | boolean | bigint | symbol | null | undefined);
  }

  const result = truncate(value, 0);

  // If still too large, progressively trim keys from the top-level object
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    const obj = result as Record<string, unknown>;
    const keys = Object.keys(obj);
    while (JSON.stringify(result).length > maxBytes && keys.length > 1) {
      const removed = keys.pop()!;
      delete obj[removed];
      obj['_truncated'] = `… ${Object.keys(obj).length - 1} of original keys shown`;
    }
  }

  return result;
}

// ============================================================================
// Output ref resolution
// ============================================================================

/**
 * The fields the chat draws a generated asset from, taken off the asset schema
 * so a rename cannot leave this reading a key nothing writes.
 */
const previewAssetSchema = MediaAssetSchema.pick({
  kind: true,
  mimeType: true,
  docId: true,
  revisedPrompt: true,
});

/**
 * The renderable half of a media output, picked out by name.
 *
 * A generic truncator keeps these fields only by luck: it drops whole top-level
 * keys from the end until the preview fits and cuts everything below its depth
 * limit, so reordering the output's keys would empty the chat's media strip
 * without failing anything.
 */
function renderableAssetsPreview(data: unknown): Array<Record<string, unknown>> | undefined {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const assets = (data as Record<string, unknown>)['assets'];
  if (!Array.isArray(assets)) return undefined;

  const preview: Array<Record<string, unknown>> = [];
  for (const candidate of assets) {
    const parsed = previewAssetSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const { revisedPrompt, ...renderable } = parsed.data;
    preview.push(
      revisedPrompt === undefined
        ? renderable
        : { ...renderable, revisedPrompt: clampPreviewString(revisedPrompt) },
    );
  }
  return preview.length > 0 ? preview : undefined;
}

/**
 * Resolve a PayloadRef to an inline value if it's small enough.
 * Returns an inline StateValueRef if resolved, or a ref StateValueRef otherwise.
 */
export async function resolveOutputToValueRef(
  payloadStore: PayloadStore,
  outputRef: string,
  semanticType: string | undefined,
): Promise<Record<string, unknown>> {
  try {
    const data = await payloadStore.retrieve(outputRef);
    const serialized = JSON.stringify(data);

    // Inline if small enough
    if (serialized.length < MAX_INLINE_STATE_VALUE_BYTES) {
      const result: Record<string, unknown> = { kind: 'inline', value: data };
      if (semanticType) result['semanticType'] = semanticType;
      return result;
    }

    const assets = renderableAssetsPreview(data);
    if (assets !== undefined) {
      const result: Record<string, unknown> = {
        kind: 'ref',
        payloadRef: outputRef,
        preview: { json: { assets } },
      };
      if (semanticType) result['semanticType'] = semanticType;
      return result;
    }

    // Too large, non-media — keep as ref with a truncated object preview
    let preview: Record<string, unknown>;
    if (typeof data === 'string') {
      preview = { text: data.slice(0, 200) };
    } else {
      preview = { json: truncateForPreview(data, 2048) };
    }

    const result: Record<string, unknown> = { kind: 'ref', payloadRef: outputRef, preview };
    if (semanticType) result['semanticType'] = semanticType;
    return result;
  } catch {
    // Failed to resolve — keep as ref without preview
    const result: Record<string, unknown> = { kind: 'ref', payloadRef: outputRef };
    if (semanticType) result['semanticType'] = semanticType;
    return result;
  }
}

// ============================================================================
// Output mapping
// ============================================================================

/** What a mapping key selects from a step's output. */
type SelectedOutput = { found: true; value: unknown } | { found: false };

/**
 * Read the value an outputMapping key names out of a step's output.
 *
 * The key is a dot-separated path into the output — `content` selects
 * `output.content`, `result.items.0` selects the first item of
 * `output.result.items`. A numeric segment indexes an array. No key selects
 * the whole output, so a step stores only what its author named.
 */
export function selectOutputPath(output: unknown, path: string): SelectedOutput {
  let current: unknown = output;
  for (const segment of path.split('.')) {
    if (segment.length === 0) return { found: false };
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) return { found: false };
      const index = Number(segment);
      if (index >= current.length) return { found: false };
      current = current[index];
    } else if (current !== null && typeof current === 'object') {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) return { found: false };
      current = (current as Record<string, unknown>)[segment];
    } else {
      return { found: false };
    }
  }
  return current === undefined ? { found: false } : { found: true, value: current };
}

/** The step execution whose output a mapping reads, and under which it stores. */
export interface OutputMappingExecution {
  tenantId: TenantId;
  sessionId: SessionId;
  stepExecutionId: StepExecutionId;
  attempt: number;
}

/** Error code a run fails under when a step's output mapping cannot be applied. */
export const OUTPUT_MAPPING_FAILED = 'OUTPUT_MAPPING_FAILED';

/**
 * A step's output could not be mapped into runtime state. A run that fails on
 * it fails under `OUTPUT_MAPPING_FAILED`, so the failure names the mapping and
 * not the routing or scheduling that follows it.
 */
export class OutputMappingError extends Error {
  readonly code = OUTPUT_MAPPING_FAILED;

  constructor(
    readonly stepId: string,
    failure: string,
    cause: unknown,
  ) {
    super(
      `Step ${stepId} succeeded but its outputMapping could not ${failure}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = 'OutputMappingError';
  }
}

/**
 * Delays before each further read of a mapped step's output. A transient store
 * error gets these attempts before the output counts as unread.
 */
const OUTPUT_READ_RETRY_DELAYS_MS = [100, 400];

async function retrieveOutputForMapping(
  payloadStore: PayloadStore,
  outputRef: string,
): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await payloadStore.retrieve(outputRef);
    } catch (err) {
      const delayMs = OUTPUT_READ_RETRY_DELAYS_MS[attempt];
      if (delayMs === undefined) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * Turn the value a mapping key selected into the ref its variable stores.
 *
 * A value under the inline budget is inlined. A larger one is stored on its
 * own and run-scoped, because the payloads route authorizes a ref by its run
 * and serves no content-addressed ref. Each mapping entry stores under its own
 * step segment (`<stepExecutionId>:map:<index>`), so two keys of one step
 * cannot overwrite each other.
 */
async function selectedValueToStateRef(
  payloadStore: PayloadStore,
  execution: OutputMappingExecution,
  entryIndex: number,
  value: unknown,
  semanticType: string | undefined,
): Promise<Record<string, unknown>> {
  const serialized = JSON.stringify(value);
  if (serialized.length < MAX_INLINE_STATE_VALUE_BYTES) {
    const ref: Record<string, unknown> = { kind: 'inline', value };
    if (semanticType) ref['semanticType'] = semanticType;
    return ref;
  }

  const payloadRef = await payloadStore.store({
    tenantId: execution.tenantId,
    runId: execution.sessionId,
    stepExecutionId: `${execution.stepExecutionId}:map:${String(entryIndex)}` as StepExecutionId,
    attempt: execution.attempt,
    kind: 'state_variable',
    data: value,
  });
  const preview =
    typeof value === 'string'
      ? { text: value.slice(0, 200) }
      : { json: truncateForPreview(value, 2048) };
  const ref: Record<string, unknown> = { kind: 'ref', payloadRef, preview };
  if (semanticType) ref['semanticType'] = semanticType;
  return ref;
}

/** A paused child, or a fire-and-forget one still running. */
const UNFINISHED_DELEGATION_STATUSES: ReadonlySet<unknown> = new Set(['PAUSED', 'RUNNING']);

/**
 * Whether a delegate step's output holds no result because its child has not
 * finished. Its mapping keys then match nothing by design.
 */
function isUnfinishedDelegation(operation: string | undefined, output: unknown): boolean {
  return (
    operation === 'agent.control.delegate' &&
    output !== null &&
    typeof output === 'object' &&
    UNFINISHED_DELEGATION_STATUSES.has((output as Record<string, unknown>)['status'])
  );
}

/**
 * Apply output mapping from a step's output to the runtime state.
 * Returns the updated runtimeState and a RuntimeStatePatch for events.
 *
 * Rules:
 * - If the step has outputMapping, each key is a path into the output (see
 *   `selectOutputPath`) and its value names the state variable. The variable
 *   stores only the value at that path. A path the output does not hold
 *   leaves its variable as it was, reports no change for it and logs a
 *   warning naming the key. A delegation whose child has not finished logs no
 *   warning, because its output holds no result by design.
 * - An output that cannot be read after its retries leaves every variable as
 *   it was and returns `unreadOutput` instead of throwing. A tool step's
 *   caller then tells the agent the result is unavailable, and any other
 *   caller throws it. A selected value that cannot be stored throws
 *   `OutputMappingError`.
 * - On the terminal step, with no outputMapping or with one that matched no
 *   path, the whole output goes to the first declared output variable. No
 *   mapping key selects the whole output, so a flow that wants it declares no
 *   mapping on its terminal step.
 * - Small values are inlined. Large values stay as PayloadRefs.
 */
export async function applyOutputMapping(
  payloadStore: PayloadStore,
  runtimeState: NonNullable<SessionHotState['runtimeState']>,
  agentDef: AgentDefinition,
  stepId: string,
  execution: OutputMappingExecution,
  outputRef: string | undefined,
  isTerminalStep: boolean,
  nowMs: number,
): Promise<{
  updatedState: NonNullable<SessionHotState['runtimeState']>;
  patch: { version: number; changed: Array<{ key: string; value: unknown }> };
  /** Set when the mapped output could not be read. No variable was written. */
  unreadOutput?: OutputMappingError;
}> {
  const step = agentDef.steps.find((s) => s.stepId === stepId);
  const outputMapping = step?.outputMapping;
  const stateVars = agentDef.stateVariables;
  const { stepExecutionId } = execution;

  const newVersion = runtimeState.version + 1;
  const changed: Array<{ key: string; value: unknown }> = [];
  const newVariables = { ...runtimeState.variables };

  if (outputMapping && outputRef) {
    // Explicit output mapping: each key names the output path its variable stores
    let output: unknown;
    try {
      output = await retrieveOutputForMapping(payloadStore, outputRef);
    } catch (err) {
      return {
        updatedState: runtimeState,
        patch: { version: runtimeState.version, changed: [] },
        unreadOutput: new OutputMappingError(stepId, 'read the step output', err),
      };
    }
    const unmatchedPaths: string[] = [];
    for (const [entryIndex, [outputPath, statePath]] of Object.entries(outputMapping).entries()) {
      const selected = selectOutputPath(output, outputPath);
      if (!selected.found) {
        unmatchedPaths.push(outputPath);
        continue;
      }

      const varKey = statePath.startsWith('state.') ? statePath.slice(6) : statePath;
      const varDef = stateVars.find((v) => v.variableId === varKey);
      let valueRef: Record<string, unknown>;
      try {
        valueRef = await selectedValueToStateRef(
          payloadStore,
          execution,
          entryIndex,
          selected.value,
          varDef?.semanticType,
        );
      } catch (err) {
        throw new OutputMappingError(stepId, `store the value at "${outputPath}"`, err);
      }
      const stateValue = {
        ref: valueRef,
        updatedAtMs: nowMs,
        updatedBy: { stepExecutionId, stepId, actor: 'orchestrator' as const },
        version: getVariableVersion(newVariables[varKey]) + 1,
      };

      newVariables[varKey] = stateValue;
      changed.push({ key: varKey, value: stateValue });
    }
    if (unmatchedPaths.length > 0 && !isUnfinishedDelegation(step.operation, output)) {
      getOrchestratorLogger().warn(
        `[SessionOrchestrator] Step ${stepId} output holds no path for outputMapping keys ` +
          `${unmatchedPaths.map((p) => `"${p}"`).join(', ')}, so their variables were not written`,
        {
          tenantId: execution.tenantId,
          sessionId: execution.sessionId,
          stepExecutionId,
          stepId,
          unmatchedPaths,
          isTerminalStep,
        },
      );
    }
  }

  // Mapping keys are not checked against the output at save time, so a
  // terminal step whose mapping matched no path keeps the run's output the
  // way an unmapped terminal step does.
  if (isTerminalStep && outputRef && changed.length === 0) {
    const firstOutputVar = stateVars.find((v) => v.lifecycle.isOutput);
    if (firstOutputVar) {
      const targetKey = firstOutputVar.variableId;
      const semanticType = firstOutputVar.semanticType;

      const valueRef = await resolveOutputToValueRef(payloadStore, outputRef, semanticType);
      const stateValue = {
        ref: valueRef,
        updatedAtMs: nowMs,
        updatedBy: { stepExecutionId, stepId, actor: 'orchestrator' as const },
        version: getVariableVersion(newVariables[targetKey]) + 1,
      };

      newVariables[targetKey] = stateValue;
      changed.push({ key: targetKey, value: stateValue });
    }
  }

  return {
    updatedState: {
      ...runtimeState,
      variables: newVariables,
      version: newVersion,
      updatedAtMs: nowMs,
    },
    patch: { version: newVersion, changed },
  };
}

// ============================================================================
// Output variables extraction
// ============================================================================

/**
 * Build outputVariables array for SessionCompleted event.
 * Returns the declared output variables (or implicit "result") with their current values.
 */
export function buildOutputVariables(
  runtimeState: NonNullable<SessionHotState['runtimeState']>,
  agentDef: AgentDefinition,
): Array<{ key: string; name?: string; value: unknown; semanticType?: string }> {
  const stateVars = agentDef.stateVariables;
  const outputVars = stateVars.filter((v) => v.lifecycle.isOutput);

  return outputVars.map((v) => ({
    key: v.variableId,
    value: getVariableRef(runtimeState.variables[v.variableId]) ?? null,
    ...(typeof v.name === 'string' ? { name: v.name } : {}),
    ...(typeof v.semanticType === 'string' ? { semanticType: v.semanticType } : {}),
  }));
}
