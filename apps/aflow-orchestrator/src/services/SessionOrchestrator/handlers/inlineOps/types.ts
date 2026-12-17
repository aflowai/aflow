import type { Redis } from 'ioredis';
import type {
  StepExecutionId,
  StepDefinition,
  IdempotencyKey,
  WorkflowExecutionRef,
} from '@aflow/schemas';
import type { PayloadStore } from '@aflow/payload-store';
import type { FlowExecutionContext } from '../../types.js';

export interface InlineHandlerArgs {
  redis: Redis;
  payloadStore: PayloadStore;
  context: FlowExecutionContext;
  stepDef: StepDefinition;
  stepExecutionId: StepExecutionId;
  idempotencyKey: IdempotencyKey;
  resolvedInputRef: string;
  attempt: number;
  scheduledAtMs: number;
  parentStepExecutionId?: StepExecutionId;
  workflowExecution?: WorkflowExecutionRef;
  /**
   * A line `emitStepError` appends to every refusal it writes, naming the call
   * and what it received, so a field the caller sent but the handler never saw
   * shows at call time. An internal error keeps its public message alone.
   */
  refusalReceipt?: string;
}
