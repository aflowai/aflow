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
 *
 * A run an `agent.control.run_step` starts is called by whatever scheduled
 * that run_step. Its `parent:` tag names the run_step, which is no agent, so
 * the caller is read from the run_step's own execution. A run_step the flow
 * runs itself (the `mcp-runner` role a schedule or `run_operation` starts, or
 * an authored run_step) makes the flow the caller. A run_step an agent turn
 * scheduled makes that agent the caller.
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
  type BridgeGrantReach,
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
 * its parent. A step the flow routes to, or a schedule starts, has none. For
 * a run_step's child it is the execution that scheduled the run_step.
 */
export type HarnessRunParent =
  | { readonly kind: 'none' }
  | { readonly kind: 'step'; readonly stepId: string; readonly operationId: string }
  | { readonly kind: 'unread'; readonly stepExecutionId: string };

export const NO_HARNESS_RUN_PARENT: HarnessRunParent = { kind: 'none' };

const ROUTING_TAG_PREFIX = '_routing:';

/**
 * The execution of the `agent.control.run_step` whose child this step is, or
 * undefined for any other step. `runStep.ts` tags each child `run_step` and
 * `_routing:<the run_step's execution>`.
 */
export function runStepExecutionOf(stepDef: StepDefinition): string | undefined {
  if (!stepDef.tags.includes('run_step')) return undefined;
  return stepDef.tags
    .find((tag) => tag.startsWith(ROUTING_TAG_PREFIX))
    ?.slice(ROUTING_TAG_PREFIX.length);
}

async function readParentStep(
  redis: Redis,
  tenantId: string,
  stepExecutionId: string,
): Promise<HarnessRunParent> {
  try {
    const parent = await getStepState(redis, tenantId, stepExecutionId);
    return parent === null
      ? { kind: 'unread', stepExecutionId }
      : { kind: 'step', stepId: parent.stepId, operationId: parent.operationId };
  } catch {
    return { kind: 'unread', stepExecutionId };
  }
}

/**
 * Reads the parent execution of a harness step. The read is skipped for any
 * other operation and for a step whose `parent:` tag already names its agent.
 * A run_step's child is read through the run_step: its parent is the
 * execution that scheduled the run_step, and none when the flow ran it.
 */
export async function readHarnessRunParent(
  redis: Redis,
  tenantId: string,
  stepDef: StepDefinition,
  parentStepExecutionId: string | null | undefined,
): Promise<HarnessRunParent> {
  if (stepDef.operation !== HOST_HARNESS_RUN_OPERATION_ID) return NO_HARNESS_RUN_PARENT;
  const runStepExecutionId = runStepExecutionOf(stepDef);
  if (runStepExecutionId !== undefined) {
    let runStep;
    try {
      runStep = await getStepState(redis, tenantId, runStepExecutionId);
    } catch {
      return { kind: 'unread', stepExecutionId: runStepExecutionId };
    }
    if (runStep === null) return { kind: 'unread', stepExecutionId: runStepExecutionId };
    return runStep.parentStepExecutionId === undefined
      ? NO_HARNESS_RUN_PARENT
      : await readParentStep(redis, tenantId, runStep.parentStepExecutionId);
  }
  if (
    callingAgentStepId(stepDef) !== undefined ||
    parentStepExecutionId === undefined ||
    parentStepExecutionId === null
  ) {
    return NO_HARNESS_RUN_PARENT;
  }
  return await readParentStep(redis, tenantId, parentStepExecutionId);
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
  const viaRunStep = runStepExecutionOf(stepDef) !== undefined;
  const tagged = callingAgentStepId(stepDef);
  if (tagged !== undefined && !viaRunStep) return { kind: 'agent', agentStepId: tagged };
  switch (parent.kind) {
    case 'none':
      // A run_step lowered from an agent's tool call is always scheduled by
      // that agent's turn, and its child copies the call's id. Such a child
      // that resolves to no scheduler is never the flow's own run.
      return viaRunStep && stepDef.tags.some((tag) => tag.startsWith('_toolCallId:'))
        ? {
            kind: 'refused',
            reason:
              'host.harness.run with `capabilities` is not authorized: an agent tool call ' +
              'started it, and the agent turn that made the call could not be read. Nothing ' +
              'was checked out.',
          }
        : { kind: 'flow' };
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
 * the tool. Else the clause the surface's refusal ends with. Where the agent
 * definition declares integrations but not this one, the clause names the
 * declaration to add. That entry admits the whole grant the tool belongs to,
 * so following it does not refuse the next tool of the same grant. No remedy
 * admits more than the grant's own binding. Past an entry with no `bindingId`,
 * the remedy is a new entry on the grant's binding, never a change to that entry.
 */
export function checkHarnessDeclaration(
  declared: readonly HarnessIntegrationDeclaration[] | undefined,
  integrationId: string,
  bindingId: string,
  toolName: string,
  grant: BridgeGrantReach,
  caller: 'flow' | 'agent' = 'flow',
): string | null {
  const hint = (remedy: string): string =>
    caller === 'flow'
      ? 'A harness run no agent called grants only what its flow names in `harnessIntegrations`. ' +
        `${remedy}, or start the run from an agent that can reach it.`
      : 'A harness run an agent called grants only what the agent can reach and its flow names ' +
        'in `harnessIntegrations`. The agent can reach this tool, so only the declaration ' +
        `lacks it. ${remedy}.`;
  const refuse = (missing: string, remedy: string): string =>
    `the flow cannot grant (out_of_scope: ${missing}). ${hint(remedy)}`;
  if (declared === undefined || declared.length === 0) {
    return refuse('it declares no `harnessIntegrations`', 'Name it there');
  }
  const matches = declared.filter(
    (entry) =>
      entry.integrationId === integrationId &&
      (entry.bindingId === undefined || entry.bindingId === bindingId),
  );
  const addEntry = (): string => {
    const entry = JSON.stringify(
      grant.allTools
        ? { integrationId, bindingId }
        : { integrationId, bindingId, toolNames: grant.toolNames },
    );
    return `Add \`${entry}\` to the agent definition's \`harnessIntegrations\``;
  };
  if (matches.length === 0) {
    return refuse(
      `its \`harnessIntegrations\` names no entry for \`${integrationId}\` on binding \`${bindingId}\``,
      addEntry(),
    );
  }
  if (matches.some((entry) => entry.toolNames === undefined)) return null;
  if (matches.some((entry) => entry.toolNames?.includes(toolName) === true)) return null;
  const missing = `its \`harnessIntegrations\` entry for \`${integrationId}\` does not list \`${toolName}\` in \`toolNames\``;
  // Widening an entry with no `bindingId` would admit every binding of the
  // API, so past one the remedy is a new entry on the grant's binding.
  if (!matches.some((entry) => entry.bindingId === bindingId)) {
    const names = grant.allTools ? 'sets `allTools`' : 'names its tools';
    return refuse(missing, `The grant ${names} on binding \`${bindingId}\`. ${addEntry()}`);
  }
  const entryFor =
    `the agent definition's \`harnessIntegrations\` entry for \`${integrationId}\` ` +
    `on binding \`${bindingId}\``;
  const listed = new Set(matches.flatMap((entry) => entry.toolNames ?? []));
  const unlisted = grant.toolNames.filter((name) => !listed.has(name));
  return refuse(
    missing,
    grant.allTools
      ? `The grant sets \`allTools\`, so drop \`toolNames\` from ${entryFor}`
      : `Add ${unlisted.map((name) => `\`${name}\``).join(', ')} to the \`toolNames\` of ${entryFor}`,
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
    return (integrationId, bindingId, toolName, grant) =>
      checkHarnessDeclaration(args.harnessIntegrations, integrationId, bindingId, toolName, grant);
  }
  const scope = callingAgentScope(caller.agentStepId, args.runtimeState);
  return (integrationId, bindingId, toolName, grant) => {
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
          grant,
          'agent',
        );
  };
}
