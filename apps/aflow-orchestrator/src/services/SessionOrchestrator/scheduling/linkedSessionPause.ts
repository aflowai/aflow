/**
 * A linked session never waits on a person (Plan 351 D5). The executor parks a
 * gated write as a `write_approval` pause, as it does for any session, and this
 * turns that pause into the step's failure before any pause state, card or
 * Action Center item exists. The target agent reads the refusal as a tool
 * error and says in its answer what it would have done.
 */
import type { Redis } from 'ioredis';
import { addStepResult } from '@aflow/redis';
import type { PayloadStore } from '@aflow/payload-store';
import type {
  IdempotencyKey,
  StepResultMessage,
  WriteApprovalRequestPayload,
} from '@aflow/schemas';
import { readWriteApprovalRequest } from './writeApprovalPause.js';

export const LINKED_WRITE_REFUSED = 'LINKED_SESSION_WRITE_REFUSED';
export const LINKED_PAUSE_REFUSED = 'LINKED_SESSION_PAUSE_REFUSED';

export interface LinkedSessionRefusal {
  code: string;
  message: string;
  classification: 'permission';
  retryable: false;
}

/** The refusal for a pause in a linked session, naming the policy that gated a write. */
export function linkedSessionPauseRefusal(
  request: WriteApprovalRequestPayload | null,
): LinkedSessionRefusal {
  if (request === null) {
    return {
      code: LINKED_PAUSE_REFUSED,
      message:
        'This session answers a question asked over a link, and it asks no person anything. ' +
        'Answer from what this space holds, and say what is missing.',
      classification: 'permission',
      retryable: false,
    };
  }
  const what =
    request.target === 'api'
      ? `${request.method} ${request.endpointName ?? request.endpointId} on ${request.urlHost}, ` +
        `a ${request.writeRiskTier}-tier write`
      : request.target === 'browser'
        ? `the browser action ${request.action} on ${request.pageOrigin}`
        : `the change ${request.change.action} to this computer's model runtime`;
  return {
    code: LINKED_WRITE_REFUSED,
    message:
      `This space's write policy gates ${what}, so it needs an operator's approval. ` +
      'This session answers a question asked over a link, and it parks no write for approval. ' +
      "Say in your answer what you would have written. This space's operator may act on it.",
    classification: 'permission',
    retryable: false,
  };
}

/**
 * Fail the paused step of a linked session in place of pausing it. The FAILED
 * result runs the ordinary failure path, so the agent reads the refusal as a
 * non-retryable tool error and the failure accounting counts it.
 */
export async function refuseLinkedSessionPause(
  deps: { redis: Redis; payloadStore: Pick<PayloadStore, 'retrieve'> },
  result: StepResultMessage & { sessionId: string },
): Promise<LinkedSessionRefusal> {
  const request = result.requestedInputRef
    ? await readWriteApprovalRequest(deps.payloadStore, result.requestedInputRef)
    : null;
  const refusal = linkedSessionPauseRefusal(request);
  const error = { ...refusal, timestamp: new Date().toISOString() };
  const {
    requestedInputRef: _requested,
    pauseType: _pauseType,
    resumeSchema: _resumeSchema,
    outputRef: _outputRef,
    ...rest
  } = result;
  await addStepResult(deps.redis, {
    ...rest,
    status: 'FAILED',
    idempotencyKey: `${result.idempotencyKey}:linked-refusal` as IdempotencyKey,
    errorRef: `inline:${Buffer.from(JSON.stringify(error)).toString('base64')}`,
    error,
    finishedAtMs: Date.now(),
  });
  return refusal;
}
