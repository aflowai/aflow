import type { OperationId, StepDefinition, StepId } from '@aflow/schemas';

/**
 * A step id carrying a name this platform did not choose.
 *
 * `StepId` is lowercase letters, digits, `_` and `-`. A tool's name comes from
 * whoever wrote the server — camel case, a space, a slash are all ordinary
 * there — so interpolating it produces an id the schema rejects, and the
 * agent's call cannot be scheduled at all. Replacing only dots covered the
 * names that happened to be seen first.
 */
export function stepIdSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

interface LoweredCallBase {
  /** The tool id the caller named: `api:<binding>/<endpoint>` or `mcp:<binding>/<tool>`. */
  readonly toolId: string;
  /** The step the call is a tool of, which its `parent:` tag names. */
  readonly parentStepId: string;
  /** Who lowers it: an agent's turn, or a harness's bridge. Prefixes the step id. */
  readonly loweredBy: 'virtual' | 'bridge';
  /** Tags placed right after `dynamic`, naming what lowered the call. */
  readonly markerTags: readonly string[];
  /** Tags placed right after `_toolId`, naming the call within its caller. */
  readonly callTags: readonly string[];
  /** Where the result goes: the agent turn, or nowhere for a bridged call. */
  readonly next: ReadonlyArray<{ stepId: StepId; priority: number }>;
  readonly opTaskOnly?: boolean;
}

export interface LowerApiToolCall extends LoweredCallBase {
  readonly kind: 'api';
  readonly apiId: string;
  readonly endpointId: string;
  readonly bindingId?: string;
  /** The tool call's arguments, as the endpoint tool's schema shapes them. */
  readonly params: Record<string, unknown>;
}

export interface LowerMcpToolCall extends LoweredCallBase {
  readonly kind: 'mcp';
  readonly serverId: string;
  readonly toolName: string;
  readonly bindingId?: string;
  /** Set when the server runs on the operator's machine and the host lane carries the call. */
  readonly hostBindingId?: string;
  readonly args: Record<string, unknown>;
}

export interface LoweredIntegrationToolCall {
  readonly stepDef: StepDefinition;
  readonly inputRef: string;
}

function inlineRef(data: unknown): string {
  return `inline:${Buffer.from(JSON.stringify(data)).toString('base64')}`;
}

/**
 * The child step an integration tool call becomes, and its input. One
 * lowering for every caller — an agent's turn and a harness's bridge — so a
 * bridged call is exactly the step an agent's call is, gated the same way.
 */
export function lowerIntegrationToolCall(
  call: LowerApiToolCall | LowerMcpToolCall,
): LoweredIntegrationToolCall {
  const suffix = crypto.randomUUID().slice(0, 8);
  const route = { next: call.next.map((n) => ({ ...n })) };

  if (call.kind === 'api') {
    const { apiId, endpointId, bindingId } = call;
    return {
      inputRef: inlineRef({
        apiId,
        endpointId,
        ...(bindingId ? { bindingId } : {}),
        params: call.params,
      }),
      stepDef: {
        stepId:
          `${call.loweredBy}_api_${stepIdSlug(apiId)}_${stepIdSlug(endpointId)}_${suffix}` as StepId,
        stepType: 'api',
        operation: 'api.http.call' as OperationId,
        name: `↪ API ${apiId}.${endpointId}${bindingId ? ` (${bindingId})` : ''}`,
        config: {},
        tags: [
          'dynamic',
          ...call.markerTags,
          `parent:${call.parentStepId}`,
          `_toolId:${call.toolId}`,
          ...call.callTags,
          `_apiId:${apiId}`,
          `_endpointId:${endpointId}`,
          ...(bindingId ? [`_bindingId:${bindingId}`] : []),
          ...(call.opTaskOnly ? ['_opTaskOnly'] : []),
        ],
        optional: false,
        outputOptions: { displayToUser: true },
        onSuccess: route,
        onFailure: { next: call.next.map((n) => ({ ...n })) },
      },
    };
  }

  const { serverId, toolName, bindingId, hostBindingId } = call;
  // A server on the operator's machine is reached by the host lane, which is
  // where the process, its sandbox and its binding live. The tool is the same
  // either way; only the step that carries it out differs.
  const isLocal = hostBindingId !== undefined;
  return {
    inputRef: inlineRef(
      isLocal
        ? { bindingId: hostBindingId, serverId, toolName, arguments: call.args }
        : { serverId, toolName, ...(bindingId ? { bindingId } : {}), arguments: call.args },
    ),
    stepDef: {
      stepId:
        `${call.loweredBy}_mcp_${stepIdSlug(serverId)}_${stepIdSlug(toolName)}_${suffix}` as StepId,
      stepType: isLocal ? 'host' : 'mcp',
      operation: (isLocal ? 'host.mcp.call' : 'mcp.tool.call') as OperationId,
      name: isLocal
        ? `↪ ${serverId}.${toolName} (this computer)`
        : `↪ MCP ${serverId}.${toolName}${bindingId ? ` (${bindingId})` : ''}`,
      config: {},
      tags: [
        'dynamic',
        ...call.markerTags,
        `parent:${call.parentStepId}`,
        `_toolId:${call.toolId}`,
        ...call.callTags,
        `_serverId:${serverId}`,
        `_toolName:${toolName}`,
        ...(bindingId ? [`_bindingId:${bindingId}`] : []),
        ...(hostBindingId ? [`_hostBindingId:${hostBindingId}`] : []),
        ...(call.opTaskOnly ? ['_opTaskOnly'] : []),
      ],
      optional: false,
      outputOptions: { displayToUser: true },
      onSuccess: route,
      onFailure: { next: call.next.map((n) => ({ ...n })) },
    },
  };
}
