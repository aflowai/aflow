/**
 * A session's chat rides two Redis streams: the start command on the control
 * stream, and every step job of the session on a job stream. The reader
 * JSON-parses each field, so a chat id JSON can read would arrive as a number
 * or a boolean and fail the message schema, and the session would never run.
 * `ChatIdSchema` refuses those ids, and a numbered chat named "chat-17"
 * survives both streams as the string it was.
 */
import { describe, expect, it } from 'vitest';
import {
  ChatIdSchema,
  ControlMessageSchema,
  StepJobMessageSchema,
  type ControlMessage,
  type StepJobMessage,
} from '@aflow/schemas';

import { deserializeMessage, serializeMessage } from '../streams/serialization.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const SESSION = '00000000-0000-4000-8000-0000000000aa';
const STEP = '00000000-0000-4000-8000-0000000000bb';

/** What a consumer reads back after XADD: the fields as a record of strings. */
function throughStream(message: Record<string, unknown>): Record<string, unknown> {
  const fields = serializeMessage(message);
  const record: Record<string, string> = {};
  for (let i = 0; i < fields.length; i += 2) record[fields[i]!] = fields[i + 1]!;
  return deserializeMessage(record);
}

function startCommand(chatId: string): ControlMessage {
  return ControlMessageSchema.parse({
    messageVersion: 1,
    type: 'start_run',
    tenantId: TENANT,
    runId: SESSION,
    target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
    agentVersion: '1',
    inputRef: 'inline:e30=',
    traceId: 'trace-1',
    idempotencyKey: 'start-1',
    requestedAtMs: 1_700_000_000_000,
    activatedByPerson: true,
    chatId,
  });
}

function stepJob(chatId: string): StepJobMessage {
  return StepJobMessageSchema.parse({
    messageVersion: 1,
    tenantId: TENANT,
    sessionId: SESSION,
    stepExecutionId: STEP,
    stepId: 'call_planner',
    stepType: 'mcp',
    operationId: 'mcp.tool.call',
    attempt: 1,
    idempotencyKey: 'job-1',
    inputRef: 'inline:e30=',
    traceId: 'trace-1',
    scheduledAtMs: 1_700_000_000_000,
    chatId,
  });
}

describe('a numbered chat on the Redis streams', () => {
  it.each(['chat-17', '12345678-1234-4123-8123-123456789abc', '.5', '017'])(
    'keeps %s through the start command and a step job',
    (chatId) => {
      const command = ControlMessageSchema.safeParse(throughStream(startCommand(chatId)));
      const job = StepJobMessageSchema.safeParse(throughStream(stepJob(chatId)));

      expect(command.success).toBe(true);
      expect(job.success).toBe(true);
      expect(command.data).toMatchObject({ type: 'start_run', chatId });
      expect(job.data?.chatId).toBe(chatId);
    },
  );

  it.each(['17', '42', 'true'])(
    'refuses %s at the schema, since the stream would hand it back as JSON',
    (chatId) => {
      expect(ChatIdSchema.safeParse(chatId).success).toBe(false);
      // What the reader would have made of it, had the schema let it through.
      expect(typeof deserializeMessage({ chatId })['chatId']).not.toBe('string');
    },
  );
});
