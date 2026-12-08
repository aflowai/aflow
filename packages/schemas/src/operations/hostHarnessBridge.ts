/**
 * What `host.harness.run` takes and returns for its integration bridge
 * (`docs/dev/harness-integration-bridge.md`, Plan 328 D4): the grant the
 * harness's `aflow` server is derived from, and the log of the calls it made.
 */
import { TaskCapabilityGrantSchema } from '../cybernetic/context.js';
import { PayloadRefSchema } from '../runtime/payloadRef.js';

export const HOST_HARNESS_CAPABILITIES_FIELD = TaskCapabilityGrantSchema.optional().describe(
  'Bound API endpoints the harness may call through its `aflow` MCP server, as the ' +
    '`integrations` grants an agent task carries: a binding, its `integrationId` and the ' +
    'endpoint ids in `toolNames`. Each call becomes an `api.http.call` step under this one, ' +
    "gated as an agent's call is. No credential reaches the machine. The grant reaches no " +
    'further than the calling agent reaches. A call to an endpoint that changes data passes ' +
    "the space's write gate as an agent's call does. A write the gate holds for an operator is " +
    'refused, and the harness reads why. A `direct_url` grant, an MCP grant and `operations` ' +
    'are refused before any checkout. A harness that a workflow task starts cannot take them ' +
    'yet. Absent, the harness has no `aflow` server.',
);

export const HOST_HARNESS_BRIDGE_LOG_REF_FIELD = PayloadRefSchema.optional().describe(
  'Every call the harness made through its `aflow` server, one JSON record per line: the ' +
    'callId, the tool, its target, the step it became and the outcome the run last saw. Present ' +
    'when the run was granted `capabilities` and the harness used them. A call the run last saw ' +
    'running may have ended after it, and its step in the run view says how it ended.',
);
