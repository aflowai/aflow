/**
 * A harness's bridged calls on the orchestrator (Plan 328 D2 and D3,
 * `docs/dev/harness-integration-bridge.md` §3.4 and §3.5).
 *
 * A call arrives on the results stream. It is verified against the harness
 * step's bridge — its token, its live step, its budget, its surface and its
 * arguments — and lowered to the `api.http.call` child an agent's call
 * becomes, scheduled through `scheduleStep` unchanged. The child's end takes a
 * branch of its own: it resumes no agent turn and does not wake the harness
 * step. It writes the call's record and publishes the wake.
 *
 * A write meets the gates an agent's write meets, in the same code: the grant
 * and the guardrails in `scheduleStep`, then the API executor's write gate. A
 * guardrail block refuses the call before it is scheduled. A write the gate
 * holds for an operator is refused with the gate's reason, because the wait
 * that answers such a pause (§5) is not built. A child that pauses never
 * parks its session: the session's running step is the harness.
 */
import AjvModule from 'ajv';
import type { Redis } from 'ioredis';
import type { PayloadStore } from '@aflow/payload-store';
import {
  type AflowError,
  BRIDGE_MAX_CALLS_PER_RUN,
  harnessBridgeWriteNeedsApproval,
  HARNESS_BRIDGE_CALL_ID_TAG_PREFIX,
  HARNESS_BRIDGE_PARENT_EXECUTION_TAG_PREFIX,
  HARNESS_BRIDGE_TAG,
  type HarnessBridgeCallError,
  type HarnessBridgeCallMessage,
  type HarnessBridgeCallRecord,
  harnessBridgeNotOnSurface,
  stableHash,
  type StepDefinition,
  type StepExecutionId,
  type TraceId,
} from '@aflow/schemas';
import {
  atomicCompleteStep,
  claimHarnessBridgeCall,
  countHarnessBridgeCall,
  endHarnessBridge,
  getSessionState,
  getStepState,
  harnessBridgeTokenMatches,
  readHarnessBridgeBinding,
  readHarnessBridgeCallRecord,
  type SessionEvent,
  type SessionHotState,
  type StepHotState,
  writeHarnessBridgeCallRecord,
} from '@aflow/redis';
import { getOrchestratorLogger } from '../../lib/orchestratorLogger.js';
import { GuardrailBlockedError } from '../GuardrailGate/index.js';
import type { SessionOrchestratorBindings } from '../SessionOrchestrator/lifecycle/context.js';
import { readWriteApprovalRequest } from '../SessionOrchestrator/scheduling/writeApprovalPause.js';
import { fetchAgentDef } from '../SessionOrchestrator/helpers/fetchAgentDef.js';
import { persistDynamicStep } from '../SessionOrchestrator/helpers/dynamicSteps.js';
import { lowerIntegrationToolCall } from '../SessionOrchestrator/helpers/lowerIntegrationToolCall.js';

const AjvCtor = ((AjvModule as unknown as { default?: typeof AjvModule }).default ??
  AjvModule) as unknown as new (opts?: Record<string, unknown>) => {
  compile: (schema: Record<string, unknown>) => ((data: unknown) => boolean) & {
    errors?: Array<{ instancePath: string; message?: string }> | null;
  };
};
const ajv = new AjvCtor({ allErrors: true, strict: false });

const LIVE_STEP_STATUSES: ReadonlySet<StepHotState['status']> = new Set(['SCHEDULED', 'STARTED']);

/** The bridge a child step belongs to, read from the tags its lowering gave it. */
export interface BridgeChild {
  readonly callId: string;
  readonly harnessStepExecutionId: string;
}

export function bridgeChildOf(
  stepDef: Pick<StepDefinition, 'tags'> | undefined,
): BridgeChild | null {
  if (!stepDef?.tags.includes(HARNESS_BRIDGE_TAG)) return null;
  const callId = stepDef.tags
    .find((tag) => tag.startsWith(HARNESS_BRIDGE_CALL_ID_TAG_PREFIX))
    ?.slice(HARNESS_BRIDGE_CALL_ID_TAG_PREFIX.length);
  const harnessStepExecutionId = stepDef.tags
    .find((tag) => tag.startsWith(HARNESS_BRIDGE_PARENT_EXECUTION_TAG_PREFIX))
    ?.slice(HARNESS_BRIDGE_PARENT_EXECUTION_TAG_PREFIX.length);
  return callId !== undefined && harnessStepExecutionId !== undefined
    ? { callId, harnessStepExecutionId }
    : null;
}

/** A session's dynamic step by id, where a bridged call's child is kept. */
export function dynamicStepOf(
  runState: Pick<SessionHotState, 'dynamicSteps'> | null | undefined,
  stepId: string,
): StepDefinition | undefined {
  if (!runState?.dynamicSteps) return undefined;
  try {
    return (JSON.parse(runState.dynamicSteps) as StepDefinition[]).find(
      (step) => step.stepId === stepId,
    );
  } catch {
    return undefined;
  }
}

/**
 * The refusal the harness reads, naming the call just attempted. A refused
 * call never runs, so the harness must learn which call it was and that what
 * it read before still stands.
 */
export function bridgeRefusal(
  call: Pick<HarnessBridgeCallMessage, 'tool' | 'callId'>,
  code: string,
  reason: string,
  classification: 'permission' | 'validation',
  details?: unknown,
): HarnessBridgeCallError {
  return {
    code,
    classification,
    message:
      `The call just attempted, \`${call.tool}\` (callId ${call.callId}), was refused and did ` +
      `not run. ${reason} Every result above still stands.`,
    ...(details !== undefined ? { details } : {}),
  };
}

/** Each field of a call's arguments that fails the tool's schema, as the harness reads it. */
export function bridgeArgumentIssues(
  inputSchema: Record<string, unknown>,
  args: unknown,
): Array<{ field: string; problem: string }> | null {
  const validate = ajv.compile(inputSchema);
  if (validate(args)) return null;
  return (validate.errors ?? []).map((error) => ({
    field: error.instancePath === '' ? '(arguments)' : error.instancePath,
    problem: error.message ?? 'is invalid',
  }));
}

function inlineRef(data: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(data)).toString('base64')}`;
}

async function loadAgentDefinition(
  bindings: SessionOrchestratorBindings,
  tenantId: string,
  runState: SessionHotState,
) {
  const { db, payloadStore } = bindings.deps;
  const agentDef = await fetchAgentDef(
    db,
    payloadStore,
    tenantId,
    runState.target,
    runState.agentVersion,
  );
  if (runState.dynamicSteps) {
    try {
      for (const step of JSON.parse(runState.dynamicSteps) as StepDefinition[]) {
        const at = agentDef.steps.findIndex((each) => each.stepId === step.stepId);
        if (at >= 0) agentDef.steps[at] = step;
        else agentDef.steps.push(step);
      }
    } catch {
      // A step that cannot be read back is found by its own result's fallback.
    }
  }
  return agentDef;
}

/**
 * Verifies a forwarded call and schedules its child, or refuses it. Never
 * throws for a call it refuses: a refusal is an answer, written to the call's
 * record. A call whose token verifies nothing is logged and dropped, because
 * a harness holds no token and only a forgery reaches that check.
 */
export function createHandleHarnessBridgeCall(bindings: SessionOrchestratorBindings) {
  return async function handleHarnessBridgeCall(call: HarnessBridgeCallMessage): Promise<void> {
    const { redis, payloadStore } = bindings.deps;
    const log = getOrchestratorLogger();
    const context = {
      tenantId: call.tenantId,
      sessionId: call.sessionId,
      harnessStepExecutionId: call.harnessStepExecutionId,
      callId: call.callId,
    };

    const binding = await readHarnessBridgeBinding(
      redis,
      call.tenantId,
      call.harnessStepExecutionId,
    );
    if (binding?.sessionId !== call.sessionId || !harnessBridgeTokenMatches(binding, call.token)) {
      log.warn('[harnessBridge] A forwarded call verified nothing and was dropped', context);
      return;
    }
    const harnessStep = await getStepState(redis, call.tenantId, call.harnessStepExecutionId);
    if (harnessStep === null || !LIVE_STEP_STATUSES.has(harnessStep.status)) {
      log.warn('[harnessBridge] A forwarded call named a harness step that has ended', context);
      return;
    }
    const runState = await getSessionState(redis, call.tenantId, call.sessionId);
    if (runState?.status !== 'RUNNING') {
      log.warn('[harnessBridge] A forwarded call named a session that is not running', context);
      return;
    }

    let args: unknown;
    try {
      args = await payloadStore.retrieve(call.argumentsRef);
    } catch {
      args = undefined;
    }
    const signature = stableHash({ target: call.target, arguments: args ?? null });
    if (
      !(await claimHarnessBridgeCall(
        redis,
        call.tenantId,
        call.harnessStepExecutionId,
        call.callId,
        signature,
      ))
    ) {
      return;
    }

    const write = async (record: Omit<HarnessBridgeCallRecord, 'updatedAt'>): Promise<void> => {
      await writeHarnessBridgeCallRecord(redis, {
        tenantId: call.tenantId,
        harnessStepExecutionId: call.harnessStepExecutionId,
        callId: call.callId,
        record: { ...record, updatedAt: Date.now() },
        signature,
      });
    };
    const refuse = async (error: HarnessBridgeCallError): Promise<void> => {
      log.info(`[harnessBridge] Refused a call: ${error.code}`, context);
      await write({ status: 'refused', error });
    };

    // From here the call is claimed, and a redelivery finds nothing to do. So
    // every outcome is written to its record, an internal failure included,
    // or the harness would wait on a call nobody answers.
    try {
      const count = await countHarnessBridgeCall(redis, call.tenantId, call.harnessStepExecutionId);
      if (count === null) {
        log.warn('[harnessBridge] A forwarded call arrived as its harness step ended', context);
        return;
      }
      if (count > BRIDGE_MAX_CALLS_PER_RUN) {
        await refuse(
          bridgeRefusal(
            call,
            'BRIDGE_BUDGET_SPENT',
            `This run has sent ${String(count)} calls, past its budget of ` +
              `${String(BRIDGE_MAX_CALLS_PER_RUN)}, refused calls included. Finish with what you ` +
              'have, and say in your answer which calls you could not make.',
            'permission',
          ),
        );
        return;
      }
      const entry = binding.surface.entries.find((each) => each.target === call.target);
      if (entry === undefined) {
        await refuse(
          bridgeRefusal(
            call,
            'TOOL_NOT_ON_SURFACE',
            harnessBridgeNotOnSurface(call.tool),
            'permission',
          ),
        );
        return;
      }
      const issues =
        args === undefined
          ? [{ field: '(arguments)', problem: 'could not be read' }]
          : bridgeArgumentIssues(entry.inputSchema, args);
      if (issues !== null) {
        await refuse(
          bridgeRefusal(
            call,
            'INVALID_TOOL_ARGUMENTS',
            `Its arguments do not match the tool's schema: ${issues
              .map((issue) => `${issue.field} ${issue.problem}`)
              .join(', ')}. Send it again with each field corrected.`,
            'validation',
            issues,
          ),
        );
        return;
      }

      const agentDef = await loadAgentDefinition(bindings, call.tenantId, runState);
      const { stepDef, inputRef } = lowerIntegrationToolCall({
        kind: 'api',
        toolId: entry.target,
        parentStepId: binding.harnessStepId,
        loweredBy: 'bridge',
        markerTags: [HARNESS_BRIDGE_TAG],
        callTags: [
          `${HARNESS_BRIDGE_CALL_ID_TAG_PREFIX}${call.callId}`,
          `${HARNESS_BRIDGE_PARENT_EXECUTION_TAG_PREFIX}${call.harnessStepExecutionId}`,
        ],
        next: [],
        apiId: entry.apiId,
        endpointId: entry.endpointId,
        bindingId: entry.bindingId,
        params: args as Record<string, unknown>,
      });
      agentDef.steps.push(stepDef);
      await persistDynamicStep(redis, call.tenantId, call.sessionId, stepDef);

      await write({ status: 'accepted' });
      const childStepExecutionId = await bindings.scheduleStep({
        context: {
          tenantId: call.tenantId,
          runId: call.sessionId,
          agentDefinition: agentDef,
          traceId: (harnessStep.traceId ?? call.callId) as TraceId,
          ...(runState.spaceId ? { spaceId: runState.spaceId } : {}),
        },
        stepId: stepDef.stepId,
        inputRef,
        parentStepExecutionId: call.harnessStepExecutionId,
        bridgeChild: true,
      });
      // A child refused at scheduling has answered already, through its own
      // failure branch. Only a call still merely accepted is now running.
      const now = await readHarnessBridgeCallRecord(
        redis,
        call.tenantId,
        call.harnessStepExecutionId,
        call.callId,
      );
      if (now?.status === 'accepted') {
        await write({ status: 'running', childStepExecutionId });
      }
    } catch (error) {
      // A guardrail on the call's input blocks an agent's call in the same
      // place, before the step exists. Here it refuses the call, with the
      // rails' own words, and the session goes on.
      if (error instanceof GuardrailBlockedError) {
        await refuse(
          bridgeRefusal(
            call,
            'GUARDRAIL_BLOCKED',
            `A safety policy on this space blocked it: ${error.message
              .replace(/^Guardrail blocked: /, '')
              .replace(/\.$/, '')}.`,
            'permission',
            error.violations.map(({ railId, type, message }) => ({
              railId,
              type,
              ...(message !== undefined ? { message } : {}),
            })),
          ),
        );
        return;
      }
      log.error(
        '[harnessBridge] A claimed call could not be handled',
        error instanceof Error ? error : undefined,
        context,
      );
      await write({
        status: 'failed',
        error: {
          code: 'BRIDGE_INTERNAL',
          message: `The platform could not handle the call ${call.callId}: ${
            error instanceof Error ? error.message : String(error)
          }. It may not have run. Check its step in the run before sending it again.`,
          classification: 'internal',
        },
      });
    }
  };
}

interface ChildResult {
  readonly tenantId: string;
  readonly sessionId: string;
  readonly stepId: string;
  readonly stepExecutionId: string;
  readonly stepType: string;
  readonly operationId: string;
  readonly attempt: number;
}

function childEvent(
  result: ChildResult,
  bridge: BridgeChild,
  eventType: SessionEvent['eventType'],
  extra: Partial<SessionEvent>,
  metadata: Record<string, unknown>,
): SessionEvent {
  return {
    eventId: crypto.randomUUID(),
    eventType,
    timestamp: Date.now(),
    sessionId: result.sessionId,
    stepId: result.stepId,
    stepExecutionId: result.stepExecutionId,
    stepType: result.stepType,
    attempt: result.attempt,
    ...extra,
    metadata: {
      operationId: result.operationId,
      parentStepExecutionId: bridge.harnessStepExecutionId,
      bridgeCallId: bridge.callId,
      ...metadata,
    },
  };
}

/**
 * Writes the child's answer to its call's record and publishes the wake. A
 * harness step that has ended took its records with it, and nothing is
 * written: the child stays a step of the run, with no harness left to answer.
 */
async function recordAnswer(
  redis: Redis,
  result: ChildResult,
  bridge: BridgeChild,
  record: Omit<HarnessBridgeCallRecord, 'updatedAt' | 'childStepExecutionId'>,
): Promise<boolean> {
  const binding = await readHarnessBridgeBinding(
    redis,
    result.tenantId,
    bridge.harnessStepExecutionId,
  );
  if (binding === null) return false;
  await writeHarnessBridgeCallRecord(redis, {
    tenantId: result.tenantId,
    harnessStepExecutionId: bridge.harnessStepExecutionId,
    callId: bridge.callId,
    record: {
      ...record,
      childStepExecutionId: result.stepExecutionId as StepExecutionId,
      updatedAt: Date.now(),
    },
  });
  return true;
}

/** The success branch (Plan 328 D3): the step ends, the record answers, nothing is scheduled. */
export async function applyBridgeCallSucceeded(
  deps: { readonly redis: Redis },
  result: ChildResult & { readonly outputRef: string | null | undefined },
  bridge: BridgeChild,
  stepName: string,
): Promise<void> {
  await atomicCompleteStep(
    deps.redis,
    result.tenantId,
    {
      stepExecutionId: result.stepExecutionId,
      status: 'SUCCEEDED',
      endedAt: Date.now(),
      ...(result.outputRef ? { outputRef: result.outputRef } : {}),
    },
    { sessionId: result.sessionId },
    childEvent(
      result,
      bridge,
      'StepSucceeded',
      result.outputRef ? { outputRef: result.outputRef } : {},
      { stepName },
    ),
  );
  await recordAnswer(deps.redis, result, bridge, {
    status: 'succeeded',
    ...(result.outputRef ? { outputRef: result.outputRef } : {}),
  });
}

/** The failure branch: the child fails with its own error, which the harness reads as an agent would. */
export async function applyBridgeCallFailed(
  deps: { readonly redis: Redis },
  result: ChildResult & {
    readonly errorRef?: string | null | undefined;
    readonly error?:
      | {
          code: string;
          message: string;
          classification?: string | undefined;
          details?: unknown;
        }
      | null
      | undefined;
  },
  bridge: BridgeChild,
  stepName: string,
  answer: 'failed' | 'refused' = 'failed',
): Promise<void> {
  const error: HarnessBridgeCallError = {
    code: result.error?.code ?? 'STEP_FAILED',
    message: result.error?.message ?? 'The call failed.',
    ...(result.error?.classification !== undefined
      ? { classification: result.error.classification }
      : {}),
    ...(result.error?.details !== undefined ? { details: result.error.details } : {}),
  };
  await atomicCompleteStep(
    deps.redis,
    result.tenantId,
    {
      stepExecutionId: result.stepExecutionId,
      status: 'FAILED',
      endedAt: Date.now(),
      ...(result.errorRef ? { errorRef: result.errorRef } : {}),
    },
    { sessionId: result.sessionId },
    childEvent(result, bridge, 'StepFailed', result.errorRef ? { errorRef: result.errorRef } : {}, {
      stepName,
      errorCode: error.code,
      errorMessage: error.message,
      ...(error.classification !== undefined ? { errorClassification: error.classification } : {}),
    }),
  );
  await recordAnswer(deps.redis, result, bridge, { status: answer, error });
}

function failedResult(
  result: ChildResult,
  error: AflowError,
): Parameters<typeof applyBridgeCallFailed>[1] {
  return { ...result, errorRef: inlineRef(error), error };
}

/**
 * A guardrail blocked the child's output. The harness gets the block as the
 * call's failure, and the output never reaches it. The session goes on: the
 * block belongs to one call, as a failed call does (Plan 328 D3).
 */
export async function applyBridgeCallBlocked(
  deps: { readonly redis: Redis },
  result: ChildResult,
  bridge: BridgeChild,
  stepName: string,
  reason: string,
): Promise<void> {
  await applyBridgeCallFailed(
    deps,
    failedResult(result, {
      code: 'GUARDRAIL_BLOCKED',
      message: `The call's result was withheld by a safety policy. ${reason}`,
      classification: 'content_policy',
      retryable: false,
      timestamp: new Date().toISOString(),
    }),
    bridge,
    stepName,
  );
}

/**
 * The pause branch. A child that stops to ask an operator for something fails
 * here and answers its harness, and its session stays RUNNING with its current
 * step unchanged, because the harness step is live on the host lane.
 *
 * A write the API executor's write gate held is refused with the gate's
 * reason: the endpoint, the method and the host it asked about, never the
 * tier. Any other ask, such as connecting an account, fails as operator
 * setup. The write-approval wait (§5) replaces this branch for the asks it
 * routes.
 */
export async function applyBridgeCallPaused(
  deps: { readonly redis: Redis; readonly payloadStore: Pick<PayloadStore, 'retrieve'> },
  result: ChildResult & { readonly requestedInputRef?: string | null | undefined },
  bridge: BridgeChild,
  stepName: string,
): Promise<void> {
  const request = result.requestedInputRef
    ? await readWriteApprovalRequest(deps.payloadStore, result.requestedInputRef)
    : null;
  if (request?.target === 'api') {
    const asked = {
      endpoint: (request.endpointName ?? request.endpointId).slice(0, 200),
      method: request.method,
      host: request.urlHost,
    };
    const refusal = harnessBridgeWriteNeedsApproval(bridge.callId, asked);
    await applyBridgeCallFailed(
      deps,
      failedResult(result, {
        code: refusal.code,
        message: refusal.message,
        classification: 'permission',
        retryable: false,
        timestamp: new Date().toISOString(),
        details: { asked },
      }),
      bridge,
      stepName,
      'refused',
    );
    return;
  }
  await applyBridgeCallFailed(
    deps,
    failedResult(result, {
      code: 'BRIDGE_NEEDS_OPERATOR_SETUP',
      message:
        'The call stopped to ask an operator for something a harness cannot answer, such as ' +
        'connecting an account. An operator has to set the binding up under Connections before ' +
        'a harness can call it. It is not a system error.',
      classification: 'permission',
      retryable: false,
      timestamp: new Date().toISOString(),
    }),
    bridge,
    stepName,
  );
}

/**
 * Ends a harness step's bridge with its terminal transition: the token is
 * revoked and the call records go. A call already sent still runs as a step of
 * the run.
 */
export async function endHarnessStepBridge(
  redis: Redis,
  args: { readonly tenantId: string; readonly harnessStepExecutionId: string },
): Promise<void> {
  if (await endHarnessBridge(redis, args.tenantId, args.harnessStepExecutionId)) {
    getOrchestratorLogger().info("[harnessBridge] Ended a harness step's bridge", {
      tenantId: args.tenantId,
      harnessStepExecutionId: args.harnessStepExecutionId,
    });
  }
}
