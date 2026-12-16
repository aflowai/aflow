/**
 * Stage 1 — load conversation state, assemble messages, sanitize for provider submission.
 */
import type { ExecutorContext } from '@aflow/executor-runtime';
import type { ChatMessage } from '@aflow/ai-client';
import {
  ConversationStateStore,
  type ContextBlock,
  type ReasoningContinuityContext,
  type TokenBreakdown,
} from '../../conversationStateStore.js';
import { ConversationHistoryHydrationError } from '../../historyHydrationError.js';
import { dropInterruptedTurnOutput } from '../../interruptedTurnOutput.js';
import { appendRunWakeups } from '../../runWakeupsInTurn.js';
import type { ReasoningContinuityResetReason } from '../../reasoningContinuity.js';
import { ESTIMATED_CHARS_PER_TOKEN } from '../../tokenEstimate.js';
import type { AgentTurnInput } from '../schema.js';
import { appendHostContextMessage, renderUntrustedData, type ToolSurface } from '@aflow/schemas';
import type { HandlerDeps } from './types.js';
import {
  aiMessageToChatMessage,
  mergeConsecutiveMessages,
  flagStoredHistoryEnd,
  confineHistoryBreakpoint,
  chatMessageToAiMessage,
} from './agentMessageConversion.js';
import {
  buildNativeFCSystemPrompt,
  convertOrphanToolMessages,
  enforceToolResultAdjacency,
  emptySanitizationStats,
} from './agentNativeFunctionCalling.js';
import { buildGenerateJsonSystemPrompt } from './agentTurnPrompts.js';
import { buildToolSurface } from './agentToolSurface.js';

export interface PreparedAgentRequest {
  store: ConversationStateStore;
  fullSystemPrompt: string;
  originalMessages: ChatMessage[];
  mergedMessages: ChatMessage[];
  sanitizedMessages: ChatMessage[];
  modelMessagesSnapshot: Array<ReturnType<typeof chatMessageToAiMessage>>;
  tokenBreakdown: TokenBreakdown;
  toolSurface: ToolSurface;
  /** The system block counts that end a cached tier — see `AssembledRequest`. */
  cacheTierEnds: number[];
  /** Provider-native reasoning retained into this request (Plan 259), if any. */
  reasoningContinuityStats?: {
    stateBytes: number;
    stateItems: number;
    resetReason?: ReasoningContinuityResetReason;
  };
}

function utcSeconds(iso: string): string {
  return iso.slice(0, 19).replace('T', ' '); // "2026-04-07 13:42:56"
}

/**
 * The tail note: the clock, then each trigger's next and last firing. The
 * trigger times sit here, not in the space context, because that block is in
 * the stable tier and these times move on every firing (Plan 352 §4).
 */
export function renderCurrentTimeNote(
  turnTimestamp: string | undefined,
  triggerTimes: AgentTurnInput['triggerTimes'],
): string | undefined {
  const lines: string[] = [];
  if (turnTimestamp) lines.push(`[Current time: ${utcSeconds(turnTimestamp)} UTC]`);
  const triggerLines = (triggerTimes ?? []).flatMap((trigger) => {
    const times = [
      ...(trigger.nextFireAt ? [`next ${utcSeconds(trigger.nextFireAt)}`] : []),
      ...(trigger.lastFiredAt ? [`last ${utcSeconds(trigger.lastFiredAt)}`] : []),
    ];
    return times.length > 0 ? [`- ${trigger.name} (${trigger.id}): ${times.join(', ')}`] : [];
  });
  if (triggerLines.length > 0) {
    lines.push(`[Trigger times, UTC:\n${triggerLines.join('\n')}]`);
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}

export async function prepareAgentRequest(
  ctx: ExecutorContext,
  deps: HandlerDeps,
  params: AgentTurnInput,
  options: {
    useNativeFC: boolean;
    provider: string;
    model: string;
    /** The model's catalog `assistantPrefill` capability. */
    acceptsAssistantPrefill: boolean;
    /** The model's catalog `cacheBreakpoints` capability: flag the end of stored history. */
    cacheBreakpoints: boolean;
    continuity?: ReasoningContinuityContext;
  },
): Promise<PreparedAgentRequest> {
  const contextBlocks: ContextBlock[] = [];
  if (params.contextBlocks && params.contextBlocks.length > 0) {
    for (const block of params.contextBlocks) {
      contextBlocks.push({
        key: block.key,
        content: block.content,
        ...(block.cacheHint ? { cacheHint: block.cacheHint } : {}),
      });
    }
  }

  const store = await ConversationStateStore.loadOrCreate(
    {
      payloadStore: deps.payloadStore,
      tenantId: ctx.job.tenantId,
      runId: ctx.runId,
      stepId: ctx.job.stepId,
      stepExecutionId: ctx.job.stepExecutionId,
      attempt: ctx.job.attempt,
    },
    params.conversationStateRef,
  );

  const droppedOutput = await dropInterruptedTurnOutput(
    store.getState(),
    deps.payloadStore,
    params.turnNumber,
  );
  for (const dropped of droppedOutput) {
    ctx.log.warn('agent_turn_interrupted_output_dropped', {
      tenantId: ctx.job.tenantId,
      runId: ctx.runId,
      stepExecutionId: ctx.job.stepExecutionId,
      turnNumber: params.turnNumber,
      interruptedTurnNumber: dropped.interruptedTurnNumber,
      atomId: dropped.atomId,
      sourceId: dropped.sourceId,
      sourceKind: dropped.sourceKind,
      ref: dropped.ref,
      textBytes: dropped.textBytes,
      toolCallNames: dropped.toolCallNames,
    });
  }

  const fullSystemPrompt = options.useNativeFC
    ? buildNativeFCSystemPrompt({
        ...(params.systemPrompt ? { systemPrompt: params.systemPrompt } : {}),
        ...(params.flowName ? { flowName: params.flowName } : {}),
        ...(params.flowDescription ? { flowDescription: params.flowDescription } : {}),
        turnNumber: params.turnNumber,
        totalToolCallsSoFar: params.totalToolCallsSoFar,
        policy: params.policy,
        agentRole: params.agentRole,
        completionPrompt: params.completionPrompt,
        ...(params.finalOutputSchema ? { finalOutputSchema: params.finalOutputSchema } : {}),
      })
    : buildGenerateJsonSystemPrompt(params);

  store.setTurnNumber(params.turnNumber);

  await store.updateSystem(fullSystemPrompt);
  if (contextBlocks.length > 0) {
    await store.updateContext(contextBlocks);
  }

  if (params.newToolResults && params.newToolResults.length > 0) {
    store.appendToolResults(params.newToolResults);
  }

  // The room first, then whatever the agent was directly asked. A person who
  // wakes the agent is answered in the context of what everyone else said
  // while it was busy, which is the order the exchange actually happened in.
  if (params.newRoomMessages && params.newRoomMessages.length > 0) {
    store.appendRoomMessages(params.newRoomMessages);
  }

  if (params.newRunWakeups && params.newRunWakeups.length > 0) {
    appendRunWakeups(store, params.newRunWakeups);
  }

  if (params.newUserInput) {
    store.appendUserInput(params.newUserInput);
  }

  // Last, so it sits after the newest message (Plan 352 §5.1).
  store.appendAttentionUpdate(contextBlocks);

  try {
    const assembledRequest = await store.assembleRequest(
      fullSystemPrompt,
      contextBlocks,
      params.activeMemoryInjection,
      options.continuity,
    );
    if (params.activeMemoryInjection && !assembledRequest.activeMemoryInjected) {
      ctx.log.info('agent_turn_active_memory_skipped_no_user_anchor', {
        tenantId: ctx.job.tenantId,
        runId: ctx.runId,
        stepExecutionId: ctx.job.stepExecutionId,
        turnNumber: params.turnNumber,
      });
    }
    // Plan 348 §5.5: a user-role message after the history, never a system
    // block, so the host's words gain no instruction-level authority. Never
    // committed as an atom, so each turn of the cycle renders it afresh and
    // the next cycle carries none.
    const messages: ChatMessage[] = appendHostContextMessage(
      flagStoredHistoryEnd(
        assembledRequest.messages.map(aiMessageToChatMessage),
        options.cacheBreakpoints ? assembledRequest.storedHistoryEndIndex : undefined,
      ),
      params.hostContext,
    );
    const hostContextBlock = params.hostContext
      ? renderUntrustedData('host_context', params.hostContext)
      : undefined;

    // On every turn, not only one with a new message: no block before history
    // carries a time that moves (Plan 352 §5.1), so this note is the turn's
    // clock. Never stored, so it moves without breaking the prefix.
    const currentTimeNote = renderCurrentTimeNote(params.turnTimestamp, params.triggerTimes);
    if (currentTimeNote) {
      messages.push({ role: 'user' as const, content: currentTimeNote });
    }

    const deliveryMode = options.useNativeFC ? 'native_fc' : 'generate_json';
    const { surface, toolsTokens, toolsChars } = buildToolSurface({
      params,
      provider: options.provider,
      model: options.model,
      deliveryMode,
    });

    const raw = assembledRequest.tokenBreakdown;
    // JSON mode renders tool schemas INTO the system string, so subtract their
    // chars out of `system`; native-FC declarations live outside it, so `system`
    // stays as-is and `tools` is purely additive. Either way system+tools never
    // double-counts.
    const systemTokens =
      deliveryMode === 'generate_json'
        ? Math.ceil(Math.max(0, fullSystemPrompt.length - toolsChars) / ESTIMATED_CHARS_PER_TOKEN)
        : raw.system;
    const contextTokens =
      raw.context +
      (hostContextBlock ? Math.ceil(hostContextBlock.length / ESTIMATED_CHARS_PER_TOKEN) : 0);
    const tokenBreakdown: TokenBreakdown = {
      system: systemTokens,
      context: contextTokens,
      history: raw.history,
      tools: toolsTokens,
      total: systemTokens + contextTokens + raw.history + toolsTokens,
    };

    const merged = mergeConsecutiveMessages(messages);
    const stats = emptySanitizationStats();
    const sanitized = convertOrphanToolMessages(merged, stats);
    const patched = endOnUserTurn(
      confineHistoryBreakpoint(sanitized, enforceToolResultAdjacency(sanitized, stats)),
      options.acceptsAssistantPrefill,
    );

    if (
      stats.orphanToUserConversions > 0 ||
      stats.rawUuidNameRemaps > 0 ||
      stats.syntheticPlaceholders > 0 ||
      stats.resultsRelocatedAcrossNonTool > 0
    ) {
      const logFields = {
        tenantId: ctx.job.tenantId,
        runId: ctx.runId,
        stepExecutionId: ctx.job.stepExecutionId,
        turnNumber: params.turnNumber,
        ...stats,
      };
      // Placeholders/orphan conversions mean an exchange was split upstream —
      if (stats.syntheticPlaceholders > 0 || stats.orphanToUserConversions > 0) {
        ctx.log.warn('agent_turn_message_sanitization', logFields);
      } else {
        ctx.log.info('agent_turn_message_sanitization', logFields);
      }
    }

    return {
      store,
      fullSystemPrompt,
      originalMessages: messages,
      mergedMessages: merged,
      sanitizedMessages: patched,
      modelMessagesSnapshot: patched.map(chatMessageToAiMessage),
      tokenBreakdown,
      toolSurface: surface,
      cacheTierEnds: assembledRequest.cacheTierEnds,
      ...(assembledRequest.reasoningContinuity
        ? { reasoningContinuityStats: assembledRequest.reasoningContinuity }
        : {}),
    };
  } catch (err) {
    if (err instanceof ConversationHistoryHydrationError) {
      ctx.log.error('conversation_history_hydration_failed', {
        tenantId: ctx.job.tenantId,
        runId: ctx.runId,
        stepExecutionId: ctx.job.stepExecutionId,
        turnNumber: params.turnNumber,
        failedBatches: err.failedBatches,
        integrityIssues: err.integrityIssues,
      });
    }
    throw err;
  }
}

/** What a model that takes no assistant prefill reads after a reply nothing has answered. */
export const NO_NEW_MESSAGE_NOTE =
  '[No new message has arrived since your last reply. Continue from where it left off.]';

/**
 * A request for a model without `assistantPrefill` must end on a user turn: the
 * provider refuses one that ends on the assistant's, and every retry replays
 * the same list. The assistant message stays, because it is a finished reply.
 */
export function endOnUserTurn(
  messages: ChatMessage[],
  acceptsAssistantPrefill: boolean,
): ChatMessage[] {
  if (acceptsAssistantPrefill || messages[messages.length - 1]?.role !== 'assistant') {
    return messages;
  }
  return [...messages, { role: 'user', content: NO_NEW_MESSAGE_NOTE }];
}
