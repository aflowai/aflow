import type { Redis } from 'ioredis';
import type {
  TenantId,
  SessionId,
  StepExecutionId,
  TraceId,
  AgentDefinition,
  StepDefinition,
} from '@aflow/schemas';
import type { SessionHotState } from '@aflow/redis';
import type { PayloadStore } from '@aflow/payload-store';
import { waitForInput as stepServiceWaitForInput } from '../../StepService/index.js';
import type { RequiredVariable } from '../../StepService/index.js';
import { parseOverlay, serializeOverlay } from '../helpers/runtimeState.js';
import { agentChatInputVarId } from '../helpers/inputPause.js';
import { loopFindingForModel, loopFindingQuestion, type LoopFinding } from './loopFinding.js';
import { restartLoopWindows } from './loopTurnState.js';

export interface LoopGuardPauseArgs {
  redis: Redis;
  payloadStore: PayloadStore;
  result: {
    tenantId: string;
    sessionId: string;
    stepId: string;
    stepExecutionId: string;
    attempt: number;
    traceId: string;
    outputRef?: string | null | undefined;
  };
  finding: LoopFinding;
  agentDef: AgentDefinition;
  stepDef: StepDefinition;
  runHotState: SessionHotState;
  currentRuntimeState: NonNullable<SessionHotState['runtimeState']>;
  now: number;
}

/**
 * Pauses a conversation whose agent a loop guard stopped, asking its person
 * the guard's finding. A failed conversation takes no message, so failing it
 * left the operator no way to send the sentence that would fix it. The
 * windows restart with the pause, and the model reads the finding beside the
 * person's answer. The caller's post-`handled` sweep in applyResult routes
 * the pause to its subscriber.
 */
export async function pauseForLoopFinding(args: LoopGuardPauseArgs): Promise<string> {
  const { redis, payloadStore, result, finding, agentDef, stepDef, runHotState, now } = args;
  const question = loopFindingQuestion(finding);

  const overlay = parseOverlay({});
  const chatVarId = agentChatInputVarId(result.stepId);
  const description = 'Tell the assistant how to go on';
  overlay[chatVarId] = {
    variableId: chatVarId,
    name: 'Message',
    description,
    typeSchema: { type: 'string' },
    semanticType: 'text',
    lifecycle: { isInput: true, isOutput: false },
    required: true,
  };
  const requiredVars: RequiredVariable[] = [
    { variableId: chatVarId, name: 'Message', description, required: true },
  ];

  const runtimeState = {
    ...args.currentRuntimeState,
    variables: restartLoopWindows(
      args.currentRuntimeState.variables,
      result.stepId,
      loopFindingForModel(finding, 'pause'),
      { nowMs: now, stepExecutionId: result.stepExecutionId },
    ),
    version: args.currentRuntimeState.version + 1,
    updatedAtMs: now,
  };

  await stepServiceWaitForInput(
    { redis, payloadStore },
    {
      tenantId: result.tenantId as TenantId,
      runId: result.sessionId as SessionId,
      agentDef,
      traceId: result.traceId as TraceId,
      stepDef,
      stepExecutionId: result.stepExecutionId as StepExecutionId,
      attempt: result.attempt,
      runState: runHotState,
    },
    requiredVars,
    {
      prompt: question,
      stepStateUpdates: {
        status: 'PAUSED' as const,
        endedAt: now,
        ...(result.outputRef ? { outputRef: result.outputRef } : {}),
      },
      runStateUpdates: { variableDefsOverlay: serializeOverlay(overlay) },
      runtimeState,
      pauseType: 'guardrail_escalation',
    },
  );
  return question;
}
