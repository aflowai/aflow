/**
 * The harness bridge's gate at scheduling (Gap A §3.2), beside
 * `decideHarnessBrowserGating`. A run whose `capabilities` grant integrations
 * gets a surface no wider than its caller's own reach, or is refused whole
 * before any checkout. A refusal is a non-retryable permission error naming
 * the grant and the rule.
 *
 * The caller is read from what scheduled the step, never from a missing tag.
 * A run no execution scheduled is a step of the flow itself, as a schedule or
 * a deterministic flow step starts it. That run is held to the flow's own
 * `harnessIntegrations`, and a flow that declares none grants nothing. A run
 * an agent called carries the agent's `parent:` tag, or an agent turn is the
 * execution that scheduled it, as with a graph step the agent calls as a tool.
 * That run is held to the agent's discovery scope, and to the flow's
 * declaration as well when the flow has one. Any other scheduler is refused.
 */
import {
  buildOperationId,
  enforceGrant,
  getOperation,
  type HarnessIntegrationDeclaration,
  type RunAccessGrant,
  type StepDefinition,
  type TaskCapabilityGrant,
  TaskCapabilityGrantSchema,
} from '@aflow/schemas';
import type { Redis } from 'ioredis';
import { getStepState, type SessionHotState } from '@aflow/redis';
import { callerKindFromStep } from './decideStepGating.js';
import {
  bridgeGrantsOf,
  type BridgeScopeCheck,
  type BridgeSurfaceDecision,
  type BridgeSurfaceInputs,
  deriveHarnessBridgeSurface,
} from '../harnessBridge/surface.js';
import {
  DISCOVERY_SCOPE_VAR,
  type DiscoveryScope,
} from '../SessionOrchestrator/helpers/agentTurn.js';
import { checkIntegrationScope } from '../SessionOrchestrator/handlers/inlineOps/catalogToolPromote.js';

export const HOST_HARNESS_RUN_OPERATION_ID = buildOperationId('host', 'harness', 'run');
const API_CALL_OPERATION_ID = 'api.http.call';
const AGENT_TURN_OPERATION_ID = 'ai.agent.turn';

/**
 * The execution that scheduled the harness step, as its step state records
 * it. An agent's tool call is scheduled with the agent turn's execution as
 * its parent. A step the flow routes to, or a schedule starts, has none.
 */
export type HarnessRunParent =
  | { readonly kind: 'none' }
  | { readonly kind: 'step'; readonly stepId: string; readonly operationId: string }
  | { readonly kind: 'unread'; readonly stepExecutionId: string };

export const NO_HARNESS_RUN_PARENT: HarnessRunParent = { kind: 'none' };

/**
 * Reads the parent execution of a harness step. The read is skipped for any
 * other operation and for a step whose `parent:` tag already names its agent.
 */
export async function readHarnessRunParent(
  redis: Redis,
  tenantId: string,
  stepDef: StepDefinition,
  parentStepExecutionId: string | null | undefined,
): Promise<HarnessRunParent> {
  if (
    stepDef.operation !== HOST_HARNESS_RUN_OPERATION_ID ||
    callingAgentStepId(stepDef) !== undefined ||
    parentStepExecutionId === undefined ||
    parentStepExecutionId === null
  ) {
    return NO_HARNESS_RUN_PARENT;
  }
  try {
    const parent = await getStepState(redis, tenantId, parentStepExecutionId);
    return parent === null
      ? { kind: 'unread', stepExecutionId: parentStepExecutionId }
      : { kind: 'step', stepId: parent.stepId, operationId: parent.operationId };
  } catch {
    return { kind: 'unread', stepExecutionId: parentStepExecutionId };
  }
}

export type HarnessRunCaller =
  | { readonly kind: 'flow' }
  | { readonly kind: 'agent'; readonly agentStepId: string }
  | { readonly kind: 'refused'; readonly reason: string };

/** Who called the harness run: the flow itself, an agent, or a scheduler the gate refuses. */
export function harnessRunCaller(
  stepDef: StepDefinition,
  parent: HarnessRunParent,
): HarnessRunCaller {
  const tagged = callingAgentStepId(stepDef);
  if (tagged !== undefined) return { kind: 'agent', agentStepId: tagged };
  switch (parent.kind) {
    case 'none':
      return { kind: 'flow' };
    case 'step':
      return parent.operationId === AGENT_TURN_OPERATION_ID
        ? { kind: 'agent', agentStepId: parent.stepId }
        : {
            kind: 'refused',
            reason:
              'host.harness.run with `capabilities` is not authorized: step ' +
              `\`${parent.stepId}\` (${parent.operationId}) scheduled it, and only an agent ` +
              'turn or the flow itself may start a harness run that grants integrations. ' +
              'Nothing was checked out.',
          };
    case 'unread':
      return {
        kind: 'refused',
        reason:
          'host.harness.run with `capabilities` is not authorized: the state of step execution ' +
          `\`${parent.stepExecutionId}\`, which scheduled it, could not be read, so its caller ` +
          'is unknown. Nothing was checked out.',
      };
  }
}

/** The run's `capabilities` as the step will send them, or undefined when it names none. */
export function harnessRunCapabilities(
  resolvedInput: unknown,
): { ok: true; capabilities: TaskCapabilityGrant | undefined } | { ok: false; reason: string } {
  if (typeof resolvedInput !== 'object' || resolvedInput === null) {
    return { ok: true, capabilities: undefined };
  }
  const raw = (resolvedInput as Record<string, unknown>)['capabilities'];
  if (raw === undefined) return { ok: true, capabilities: undefined };
  const parsed = TaskCapabilityGrantSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      reason: `host.harness.run \`capabilities\` does not parse: ${parsed.error.message}`,
    };
  }
  return { ok: true, capabilities: parsed.data };
}

/** The step id of the agent whose tool call this step is, or undefined for a step of the flow itself. */
export function callingAgentStepId(stepDef: StepDefinition): string | undefined {
  return stepDef.tags.find((tag) => tag.startsWith('parent:'))?.slice('parent:'.length);
}

/** The discovery scope of the agent whose tool call this step is, read where its turn wrote it. */
export function callingAgentScope(
  agentStepId: string,
  runtimeState: SessionHotState['runtimeState'] | undefined,
): DiscoveryScope | undefined {
  const read = (key: string): DiscoveryScope | undefined => {
    const entry = runtimeState?.variables[key] as
      { ref?: { kind: string; value?: unknown } } | undefined;
    return entry?.ref?.kind === 'inline' && typeof entry.ref.value === 'object'
      ? (entry.ref.value as DiscoveryScope)
      : undefined;
  };
  return read(`${DISCOVERY_SCOPE_VAR}.${agentStepId}`) ?? read(DISCOVERY_SCOPE_VAR);
}

/**
 * Whether the flow's `harnessIntegrations` names one tool. Null when an entry
 * for the API, with no binding or this binding, has no `toolNames` or lists
 * the tool. Else the clause the surface's refusal ends with.
 */
export function checkHarnessDeclaration(
  declared: readonly HarnessIntegrationDeclaration[] | undefined,
  integrationId: string,
  bindingId: string,
  toolName: string,
  caller: 'flow' | 'agent' = 'flow',
): string | null {
  const hint =
    caller === 'flow'
      ? 'A harness run no agent called grants only what its flow names in `harnessIntegrations`. ' +
        'Name it there, or start the run from an agent that can reach it.'
      : 'A harness run an agent called grants only what the agent can reach and its flow names ' +
        'in `harnessIntegrations`. Name it there as well.';
  if (declared === undefined || declared.length === 0) {
    return `the flow cannot grant: it declares no \`harnessIntegrations\`. ${hint}`;
  }
  const matches = declared.filter(
    (entry) =>
      entry.integrationId === integrationId &&
      (entry.bindingId === undefined || entry.bindingId === bindingId),
  );
  if (matches.length === 0) {
    return (
      `the flow cannot grant: its \`harnessIntegrations\` names no entry for \`${integrationId}\` ` +
      `on binding \`${bindingId}\`. ${hint}`
    );
  }
  if (matches.some((entry) => entry.toolNames === undefined)) return null;
  if (matches.some((entry) => entry.toolNames?.includes(toolName) === true)) return null;
  return (
    `the flow cannot grant: its \`harnessIntegrations\` entry for \`${integrationId}\` does not ` +
    `list \`${toolName}\` in \`toolNames\`. ${hint}`
  );
}

export interface DecideHarnessBridgeGatingArgs {
  readonly stepDef: StepDefinition;
  readonly grant: RunAccessGrant | null;
  readonly resolvedInput: unknown;
  readonly spaceId: string | undefined;
  readonly runtimeState: SessionHotState['runtimeState'] | undefined;
  /** The execution that scheduled the step, from `readHarnessRunParent`. */
  readonly parent: HarnessRunParent;
  /** The `harnessIntegrations` of the flow the step belongs to. */
  readonly harnessIntegrations: readonly HarnessIntegrationDeclaration[] | undefined;
  readonly allSteps?: readonly StepDefinition[];
  /** Reads the space's definitions and bindings for the granted APIs. */
  readonly loadInputs: (
    spaceId: string,
    apiIds: readonly string[],
    bindingIds: readonly string[],
  ) => Promise<BridgeSurfaceInputs>;
}

export async function decideHarnessBridgeGating(
  args: DecideHarnessBridgeGatingArgs,
): Promise<BridgeSurfaceDecision> {
  if (args.stepDef.operation !== HOST_HARNESS_RUN_OPERATION_ID) {
    return { allowed: true, surface: null };
  }
  const read = harnessRunCapabilities(args.resolvedInput);
  if (!read.ok) return { allowed: false, reason: read.reason };
  const { integrations, operations } = bridgeGrantsOf(read.capabilities);
  if (integrations.length === 0 && operations.length === 0) {
    return { allowed: true, surface: null };
  }

  // Every bridged call is an `api.http.call` step under this run's grant.
  const callOp = getOperation(API_CALL_OPERATION_ID);
  const caller = callerKindFromStep(args.stepDef, args.allSteps);
  const covered = enforceGrant(
    args.grant,
    API_CALL_OPERATION_ID,
    callOp?.mutates ?? true,
    callOp?.privileged ?? false,
    callOp?.capabilityGroupId ?? 'api.http',
    'write',
    callOp?.riskModifiers ?? [],
    {},
    { kind: caller },
  );
  if (!covered.allowed) {
    return {
      allowed: false,
      reason:
        `host.harness.run with \`capabilities\` is not authorized: each call the harness makes ` +
        `is an api.http.call, which needs api.http:write, and this run's grant does not cover ` +
        `it — ${covered.reason.replace(/\.$/, '')}. Leave \`capabilities\` out to run the ` +
        'harness without its aflow tools.',
    };
  }
  if (args.spaceId === undefined) {
    return {
      allowed: false,
      reason:
        'host.harness.run with `capabilities` is not authorized: the run belongs to no space, ' +
        'and a binding is read in its space.',
    };
  }

  const runCaller = harnessRunCaller(args.stepDef, args.parent);
  if (runCaller.kind === 'refused') return { allowed: false, reason: runCaller.reason };

  const bindingIds = integrations.flatMap((grant) =>
    grant.binding.kind === 'binding' ? [grant.binding.bindingId] : [],
  );
  const inputs = await args.loadInputs(
    args.spaceId,
    [...new Set(integrations.map((grant) => grant.integrationId))],
    [...new Set(bindingIds)],
  );
  return deriveHarnessBridgeSurface({
    capabilities: read.capabilities,
    inputs,
    scope: bridgeScopeCheck(args, runCaller),
  });
}

function bridgeScopeCheck(
  args: DecideHarnessBridgeGatingArgs,
  caller: Exclude<HarnessRunCaller, { kind: 'refused' }>,
): BridgeScopeCheck {
  if (caller.kind === 'flow') {
    return (integrationId, bindingId, toolName) =>
      checkHarnessDeclaration(args.harnessIntegrations, integrationId, bindingId, toolName);
  }
  const scope = callingAgentScope(caller.agentStepId, args.runtimeState);
  return (integrationId, bindingId, toolName) => {
    const outOfScope = checkIntegrationScope(scope, 'api', integrationId, bindingId, toolName);
    if (outOfScope !== null) {
      return (
        `the calling agent cannot reach itself (${outOfScope}). ` +
        'A harness never holds a binding its caller could not call.'
      );
    }
    // The declaration may narrow an agent's run. It never widens one.
    return args.harnessIntegrations === undefined
      ? null
      : checkHarnessDeclaration(
          args.harnessIntegrations,
          integrationId,
          bindingId,
          toolName,
          'agent',
        );
  };
}
