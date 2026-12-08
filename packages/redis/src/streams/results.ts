import type { Redis } from 'ioredis';
import {
  HarnessBridgeCallMessageSchema,
  type HarnessBridgeCallMessage,
  StepResultMessageSchema,
  StreamKeys,
  type StepResultMessage,
} from '@aflow/schemas';
import { shardFor } from '../shard.js';
import { serializeMessage } from './serialization.js';
import { armRetentionCandidate, firstReplyString } from './retention.js';
// ============================================================================
// Result Stream Operations (Executors → Orchestrator)
// ============================================================================

/**
 * Add a step result to the shard-scoped results stream.
 * Routes to aflow:shard:{shardId}:results based on runId.
 */
export async function addStepResult(redis: Redis, result: StepResultMessage): Promise<string> {
  // Validate the result message
  const validatedResult = StepResultMessageSchema.parse(result);

  const fields = serializeMessage(validatedResult);
  const shardKey = validatedResult.sessionId ?? validatedResult.workflowExecution!.runId;
  const shardId = shardFor(shardKey);
  const streamKey = StreamKeys.shardResultsStream(shardId);
  const pipeline = redis.pipeline().xadd(streamKey, '*', ...fields);
  armRetentionCandidate(pipeline, streamKey);
  const messageId = firstReplyString(await pipeline.exec());
  if (messageId === null) {
    throw new Error('Failed to add result to stream');
  }
  return messageId;
}

/**
 * Forward a call a harness made through its bridge (Gap A §3.4). It travels on
 * the results stream of the shard its session routes to, the road the host
 * executor already writes its step results on, as a message kind of its own.
 */
export async function addHarnessBridgeCall(
  redis: Redis,
  call: HarnessBridgeCallMessage,
): Promise<string> {
  const validated = HarnessBridgeCallMessageSchema.parse(call);
  const streamKey = StreamKeys.shardResultsStream(shardFor(validated.sessionId));
  const pipeline = redis.pipeline().xadd(streamKey, '*', ...serializeMessage(validated));
  armRetentionCandidate(pipeline, streamKey);
  const messageId = firstReplyString(await pipeline.exec());
  if (messageId === null) {
    throw new Error('Failed to add a harness bridge call to the results stream');
  }
  return messageId;
}
