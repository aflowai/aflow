/**
 * The harness bridge's gate at scheduling (Gap A §3.2), beside
 * `decideHarnessBrowserGating`. A run whose `capabilities` grant integrations
 * gets a surface no wider than its caller's own reach, or is refused whole
 * before any checkout. A refusal is a non-retryable permission error naming
 * the grant and the rule.
 *
 * The caller is the agent whose tool call the run is, held to its discovery
 * scope. A run no agent called is a step of the flow itself, as a schedule
 * starts it. That run is held to the flow's own `harnessIntegrations`, and a
 * flow that declares none grants nothing.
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
import type { SessionHotState } from '@aflow/redis';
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
  stepDef: StepDefinition,
  runtimeState: SessionHotState['runtimeState'] | undefined,
): DiscoveryScope | undefined {
  const parent = callingAgentStepId(stepDef);
  if (parent === undefined) return undefined;
  const read = (key: string): DiscoveryScope | undefined => {
    const entry = runtimeState?.variables[key] as
      { ref?: { kind: string; value?: unknown } } | undefined;
    return entry?.ref?.kind === 'inline' && typeof entry.ref.value === 'object'
      ? (entry.ref.value as DiscoveryScope)
      : undefined;
  };
  return read(`${DISCOVERY_SCOPE_VAR}.${parent}`) ?? read(DISCOVERY_SCOPE_VAR);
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
): string | null {
  const hint =
    'A harness run no agent called grants only what its flow names in `harnessIntegrations`. ' +
    'Name it there, or start the run from an agent that can reach it.';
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
    scope: bridgeScopeCheck(args),
  });
}

function bridgeScopeCheck(args: DecideHarnessBridgeGatingArgs): BridgeScopeCheck {
  if (callingAgentStepId(args.stepDef) === undefined) {
    return (integrationId, bindingId, toolName) =>
      checkHarnessDeclaration(args.harnessIntegrations, integrationId, bindingId, toolName);
  }
  const scope = callingAgentScope(args.stepDef, args.runtimeState);
  return (integrationId, bindingId, toolName) => {
    const outOfScope = checkIntegrationScope(scope, 'api', integrationId, bindingId, toolName);
    return outOfScope === null
      ? null
      : `the calling agent cannot reach itself (${outOfScope}). ` +
          'A harness never holds a binding its caller could not call.';
  };
}
