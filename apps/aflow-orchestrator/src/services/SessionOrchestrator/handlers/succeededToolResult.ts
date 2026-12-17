/**
 * The agent-facing halves of a succeeded tool step: reading its output back
 * from the payload store, and the tool result the next agent turn receives.
 */
import type { PayloadStore } from '@aflow/payload-store';
import type { SessionHotState } from '@aflow/redis';
import {
  findStepImages,
  getOperation,
  StepOutputPresentationSchema,
  type AgentToolError,
  type StepOutputPresentation,
} from '@aflow/schemas';
import { detectOutputFields } from '@aflow/memory-paths';
import type { ToolResultSummary } from '../types.js';
import { readInlineVar } from '../helpers/runtimeState.js';
import { toolResultObservation } from '../helpers/toolResultObservation.js';
import {
  DISCOVERY_SCOPE_VAR,
  TOOL_SURFACE_VAR,
  type DiscoveryScope,
} from '../helpers/agentTurn.js';
import { checkPlatformOpScope } from './inlineOps/catalogToolPromote.js';

const OUTPUT_READ_ATTEMPTS = 2;
export const OUTPUT_READ_RETRY_BASE_MS = 100;
export const OUTPUT_READ_RETRY_MAX_MS = 1_000;

/**
 * The wait before the next read, after this many failed reads in a row. A
 * store fault that failed one read usually fails a read made at once.
 */
export function outputReadRetryDelayMs(failures: number): number {
  return Math.min(
    OUTPUT_READ_RETRY_BASE_MS * 2 ** Math.max(0, failures - 1),
    OUTPUT_READ_RETRY_MAX_MS,
  );
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A repeat of the call is safe only when it reads. The step that wrote this
 * output has already run, so repeating a write repeats its effect. A write
 * declared idempotent is not exempt: the agent's repeat is a new step, which
 * the platform cannot match to this one. An operation the registry does not
 * know counts as a write.
 */
function isSafeToRepeat(operationId: string): boolean {
  const op = getOperation(operationId);
  return op?.accessMode === 'read' && !op.mutates && op.idempotency !== 'non_idempotent';
}

/**
 * The agent's answer when a step succeeded but its output could not be read
 * back. The call has run, and what it returned is unknown. It fails the call
 * because a success with no content would read as an empty result. A read may
 * be repeated. A write may already have taken effect, so the agent must check
 * before it repeats one.
 */
export function unreadOutputToolError(operationId: string): AgentToolError {
  const unknownResult =
    `${operationId} ran, but its result could not be read back from the payload store, ` +
    'so what it returned is unknown. It is not an empty result.';
  if (isSafeToRepeat(operationId)) {
    return {
      error: 'unavailable',
      message: `${unknownResult} The call only reads, so repeating the same call is safe.`,
      retry: true,
    };
  }
  return {
    error: 'unavailable',
    message:
      `${unknownResult} Its effect may have already happened. ` +
      'Do not repeat the call blindly. Check whether the effect is in place first, ' +
      'and repeat the call only if it is not.',
    retry: false,
  };
}

/**
 * What a succeeded step's own event carries when the agent's call failed on
 * an unread output. The step ran, so its status stays SUCCEEDED. The run view
 * reads these fields to show that its output is unknown.
 */
export function unreadOutputStepMetadata(operationId: string): {
  outputUnread: true;
  errorMessage: string;
} {
  return {
    outputUnread: true,
    errorMessage:
      `${operationId} ran, but its result could not be read back from the payload store. ` +
      'The agent was told the call failed, because what it returned is unknown.',
  };
}

function extractPresentation(output: unknown): StepOutputPresentation | undefined {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return undefined;
  const candidate = (output as Record<string, unknown>)['presentation'];
  if (!candidate) return undefined;
  const parsed = StepOutputPresentationSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export interface StepOutputRead {
  output: unknown;
  presentation: StepOutputPresentation | undefined;
  /** Set when every read failed. The output the step wrote is then unknown. */
  readError: unknown;
}

/**
 * Reads a step's output back, retrying once after a short wait. An output the
 * step wrote and this read could not return is unknown. An agent told the call
 * succeeded with no content reads it as "nothing found".
 */
export async function readStepOutput(
  payloadStore: PayloadStore,
  outputRef: string | null | undefined,
  wait: (ms: number) => Promise<void> = waitMs,
): Promise<StepOutputRead> {
  let readError: unknown = undefined;
  for (let attempt = 0; outputRef && attempt < OUTPUT_READ_ATTEMPTS; attempt++) {
    if (attempt > 0) await wait(outputReadRetryDelayMs(attempt));
    try {
      const output = await payloadStore.retrieve(outputRef);
      return { output, presentation: extractPresentation(output), readError: undefined };
    } catch (err) {
      readError = err;
    }
  }
  return { output: undefined, presentation: undefined, readError };
}

export interface SucceededToolResultInput {
  toolCallId: string;
  attributionStepId: string;
  operationId: string;
  summary: string | undefined;
  displayedToUser: boolean;
  outputStoredIn: string[];
  durationMs: number | undefined;
  hasOutputRef: boolean;
  resolvedOutput: unknown;
  scope: { tenantId: string; sessionId: string; stepExecutionId: string };
  updatedState: NonNullable<SessionHotState['runtimeState']>;
  nextStepId: string;
}

export function buildSucceededToolResult(input: SucceededToolResultInput): ToolResultSummary {
  const { resolvedOutput, operationId, toolCallId } = input;
  const toolResult: ToolResultSummary = {
    toolCallId,
    toolId: input.attributionStepId,
    name: input.attributionStepId,
    status: 'SUCCEEDED',
    ...(input.summary != null ? { summary: input.summary } : {}),
    operationId,
    displayedToUser: input.displayedToUser,
  };
  if (input.outputStoredIn.length > 0) toolResult.outputStoredIn = input.outputStoredIn;
  if (input.durationMs != null) toolResult.durationMs = input.durationMs;
  if (input.hasOutputRef) {
    toolResult.hasOutputRef = true;
    // Surface detected fields so agents know exact virtual paths available
    const outputFields = resolvedOutput != null ? detectOutputFields(resolvedOutput) : undefined;
    if (outputFields && outputFields.length > 0) {
      toolResult.outputFields = outputFields;
    }
  }
  const opDescriptor = getOperation(operationId);
  if (opDescriptor?.imageOutputPaths && resolvedOutput != null) {
    const { images, withheld } = findStepImages(resolvedOutput, opDescriptor.imageOutputPaths, {
      tenantId: input.scope.tenantId,
      runId: input.scope.sessionId,
      stepExecutionId: input.scope.stepExecutionId,
    });
    if (images.length > 0) toolResult.images = images;
    if (withheld.length > 0) toolResult.imagesWithheld = withheld;
  }
  if (opDescriptor?.observation && resolvedOutput != null) {
    const observation = toolResultObservation(
      opDescriptor.observation,
      resolvedOutput,
      toolCallId,
      operationId,
    );
    if (observation) toolResult.observation = observation;
  }
  const followUp = opDescriptor?.usage.followUp;
  if (followUp && followUp.length > 0) {
    // A next step the agent would be refused is worse than none: it reads
    // as the platform's own recommendation. Reachable means on this turn's
    // surface or promotable under its discovery scope; a run carrying
    // neither is not an agent turn and keeps every follow-up.
    const surface = readInlineVar<string[]>(
      input.updatedState,
      `${TOOL_SURFACE_VAR}.${input.nextStepId}`,
      [],
    );
    const scope = readInlineVar<DiscoveryScope | null>(
      input.updatedState,
      DISCOVERY_SCOPE_VAR,
      null,
    );
    const reachable = (opId: string): boolean =>
      surface.includes(opId) ||
      (scope ? checkPlatformOpScope(opId, scope) === null : surface.length === 0);
    const steps: Array<{ action: string; note: string }> = [];
    for (const f of followUp) {
      if (steps.length >= 3) break;
      if (f.condition === 'always') {
        steps.push({ action: f.operationId, note: f.note });
      } else {
        const targetOp = getOperation(f.operationId);
        if (targetOp && targetOp.agentTool && !targetOp.internal && reachable(f.operationId)) {
          steps.push({
            action: f.operationId,
            note:
              f.note +
              (targetOp.privileged ? ' (use catalog.tool.search to check availability)' : ''),
          });
        }
      }
    }
    if (steps.length > 0) toolResult.nextSteps = steps;
  }
  return toolResult;
}
