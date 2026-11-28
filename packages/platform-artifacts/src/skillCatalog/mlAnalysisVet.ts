import type { RunDeriverResult } from '@aflow/schemas';

/**
 * The allowlist every API-lane call of the ML Analysis skill passes before it
 * is made. An agent proposes the calls, and this rule decides which run: only
 * an API the operator named in the run's `sources`, through the binding the
 * operator named where they named one, and only a read endpoint. A read
 * endpoint is one the space's definition gives as GET or HEAD, or one the
 * operator listed in that source's `readEndpoints`. A call that fails the rule
 * is never made. Its rejection goes to the reflection and the next round, and
 * the run goes on.
 */
export const ML_ANALYSIS_VET_DERIVER = 'ml-analysis.vet-api-calls' as const;

const READ_METHODS = new Set(['GET', 'HEAD']);

type Rec = Record<string, unknown>;

const asRec = (v: unknown): Rec | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null;

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export interface VetRejection {
  index: number;
  sourceId: string | null;
  apiId: string | null;
  endpointId: string | null;
  reason: string;
}

/** Why `call` may not run, or null where it may. */
function rejectionReason(call: Rec, sources: Rec[], apis: Rec[] | null): string | null {
  const apiId = text(call['apiId']);
  const endpointId = text(call['endpointId']);
  if (apiId === null || endpointId === null) return 'The call names no apiId or no endpointId.';
  const source = sources.find((s) => s['apiId'] === apiId);
  if (source === undefined) {
    return `API "${apiId}" is not among the sources the operator named for this run, so the run may not call it.`;
  }
  const grantedBinding = text(source['bindingId']);
  const callBinding = text(call['bindingId']);
  if (grantedBinding !== null && callBinding !== null && callBinding !== grantedBinding) {
    return `The operator granted API "${apiId}" through binding "${grantedBinding}", and the call names binding "${callBinding}".`;
  }
  if (apis === null) {
    return 'The space’s API definitions could not be read, so no endpoint can be confirmed as a read.';
  }
  const api = apis.find((a) => a['apiId'] === apiId);
  if (api === undefined) return `The space holds no enabled, bound definition for API "${apiId}".`;
  const endpoint = list(api['endpoints'])
    .map(asRec)
    .find((e) => e?.['endpointId'] === endpointId);
  if (!endpoint) return `API "${apiId}" has no endpoint "${endpointId}".`;
  const method = (text(endpoint['method']) ?? '').toUpperCase();
  const declaredRead = list(source['readEndpoints']).includes(endpointId);
  if (!READ_METHODS.has(method) && !declaredRead) {
    return `Endpoint "${endpointId}" of API "${apiId}" is a ${method || 'non-GET'} endpoint, and the operator did not list it in that source's readEndpoints, so it may write.`;
  }
  return null;
}

/**
 * Vets `args.calls` against `args.sources` (the run's sources input) and
 * `args.apis` (the space's definitions, as api.definition.list gives them).
 * `calls` keeps each call's position: an allowed call, through its granted
 * binding, or null where the call was rejected.
 */
export function vetApiCalls(args: Record<string, unknown>): RunDeriverResult {
  const sources = list(args['sources'])
    .map(asRec)
    .filter((s): s is Rec => s !== null);
  const apis = Array.isArray(args['apis'])
    ? list(args['apis'])
        .map(asRec)
        .filter((a): a is Rec => a !== null)
    : null;
  const calls: Array<Rec | null> = [];
  const rejections: VetRejection[] = [];
  list(args['calls']).forEach((raw, index) => {
    const call = asRec(raw);
    const reason =
      call === null ? 'The call is not an object.' : rejectionReason(call, sources, apis);
    if (call === null || reason !== null) {
      calls.push(null);
      rejections.push({
        index,
        sourceId: text(call?.['sourceId']),
        apiId: text(call?.['apiId']),
        endpointId: text(call?.['endpointId']),
        reason: reason ?? 'The call is not an object.',
      });
      return;
    }
    const granted = sources.find((s) => s['apiId'] === call['apiId']);
    calls.push({
      ...call,
      bindingId: text(granted?.['bindingId']) ?? text(call['bindingId']),
    });
  });
  return {
    ok: true,
    value: { calls, rejections, allowed: calls.filter((c) => c !== null).length },
  };
}
