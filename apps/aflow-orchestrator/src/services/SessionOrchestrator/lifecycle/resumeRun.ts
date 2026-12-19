import {
  type SessionId,
  type StepExecutionId,
  type StepId,
  type IdempotencyKey,
  type TraceId,
  type StepDefinition,
  mapResumeInput,
  type ResumeInputContract,
  isDeclinedResumePayload,
  questionDeclined,
} from '@aflow/schemas';
import {
  addStepResult,
  addControlMessage,
  appendSessionEvent,
  markSessionDirty,
  type SessionHotState,
  getSessionStateSafe,
  getStepState,
  isSessionCorrupt,
  atomicCompleteStep,
  setRunAccessGrant,
  updateSessionState,
  takeRoomMessagePosition,
} from '@aflow/redis';
import { chooseResumeInputRef } from '../helpers/resumeInputRef.js';
import { decideWriteApprovalResume } from '../scheduling/writeApprovalPause.js';
import {
  getEffectiveStateVariables,
  getVariableVersion,
  serializeOverlay,
  writeInlineVar,
} from '../helpers/runtimeState.js';
import { leaveChildInputToWaiting } from '../helpers/delegationState.js';
import { getOrchestratorLogger, logOrchestratorError } from '../../../lib/orchestratorLogger.js';
import type { SessionOrchestratorBindings } from '../lifecycle/context.js';
import type { SessionStatus, SessionOrchestrator } from '../types.js';
import { generateEventId } from '../helpers/ids.js';
import { fetchAgentDef } from '../helpers/fetchAgentDef.js';
import { loopVarKeys } from '../handlers/callSignature.js';
import { linkAskedByMetadata } from '../handlers/agentLinkAnswer.js';
import {
  extractUserMessageFromInput,
  agentChatInputVarId,
  ensureAgentChatInputOverlay,
} from '../helpers/inputPause.js';
import {
  messageOfResumeInput,
  queueMessageForNextTurn,
  type QueuedMessage,
} from '../helpers/queuedMessage.js';
import { buildRunStatusChangedRecoveryEvent } from '../helpers/recoveryEmitter.js';
import { hostContextRefAfterResume, resumeStartsReplyCycle } from '../helpers/hostContext.js';
import { AuthorityLostError, ControlConflictError } from '../../../lib/controlConflict.js';
import {
  buildAuthorityFromActor,
  readEstablishedAuthority,
  revalidateAuthority,
} from '../helpers/executionAuthority.js';

type ResumeParams = Parameters<SessionOrchestrator['resumeRun']>[0];

/** Paused steps whose resume input is stored as their output, as it stands. */
const INPUT_IS_STEP_OUTPUT: ReadonlySet<string> = new Set([
  'user.input.request',
  'user.interaction.ask',
  'user.interaction.approve',
  'agent.control.signal_blocked',
]);

/** A plain object with no keys is what a resume carrying nothing sends. */
function carriesInput(input: unknown): boolean {
  if (input === null || input === undefined) return false;
  if (typeof input === 'object' && !Array.isArray(input)) return Object.keys(input).length > 0;
  return true;
}

/**
 * A primary input bound for an agent's chat input that is not text: the turn
 * reads only text there, so it would run as if nothing had been said.
 */
function unreadableChatInput(
  mapping: { variables: Record<string, unknown> },
  contract: ResumeInputContract,
): boolean {
  const target = contract.targetVariableId;
  return (
    contract.mode === 'primary' &&
    target !== undefined &&
    target.startsWith('ai.agent.chatInput.') &&
    typeof mapping.variables[target] !== 'string'
  );
}

/** What a pause with a resume contract takes, as a caller writes it. */
function expectedContractShape(contract: ResumeInputContract): string {
  if (contract.mode === 'primary') {
    const target = contract.targetVariableId ?? '(none declared)';
    return target.startsWith('ai.agent.chatInput.')
      ? `This pause takes one message as text: \`{ "input": "<message>" }\`, mapped to \`${target}\`.`
      : `This pause takes one value: \`{ "input": <value> }\`, mapped to \`${target}\`.`;
  }
  const fields = contract.requiredFields.map((field) => `"${field.variableId}": <value>`);
  return `This pause takes these fields: \`{ "input": { ${fields.join(', ')} } }\`.`;
}

/** What a pause without a resume contract takes: an object keyed by its input variables. */
function expectedVariablesShape(variableIds: readonly string[]): string {
  return variableIds.length === 0
    ? 'This pause declares no input variables, so it takes no input: resume it with none.'
    : `This pause takes an object keyed by its input variables: ${variableIds.map((id) => `\`${id}\``).join(', ')}.`;
}

export function createResumeRun(bindings: SessionOrchestratorBindings) {
  const { deps } = bindings;
  const { db, redis, payloadStore, guardrailGate, manifestService } = deps;

  /**
   * Queue a message carried by a resume of a conversation parked on a
   * workflow run, where it carries one and someone it can be attributed to.
   * Otherwise says why it could not be queued, in words the refusal ends on.
   */
  async function queueWhileWaiting(
    params: ResumeParams,
  ): Promise<{ queued: QueuedMessage } | { refused: string }> {
    if (!params.inputRef) return { refused: 'this resume carried none' };
    let body: string | undefined;
    try {
      body = messageOfResumeInput(await payloadStore.retrieve(params.inputRef));
    } catch (err) {
      return {
        refused:
          `this resume's input could not be read from the payload store ` +
          `(${err instanceof Error ? err.message : String(err)}), so it was not queued`,
      };
    }
    if (body === undefined) return { refused: 'this resume carried none' };
    if (!params.actorContext) {
      return {
        refused: 'this resume carried text but no person to attribute it to, so it was not queued',
      };
    }
    const queued = await queueMessageForNextTurn(db, redis, {
      tenantId: params.tenantId,
      sessionId: params.runId,
      deliveryKey: params.idempotencyKey,
      actorUserId: params.actorContext.userId,
      ...(params.actorContext.displayName
        ? { actorDisplayName: params.actorContext.displayName }
        : {}),
      body,
      ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {}),
    });
    return queued
      ? { queued }
      : {
          refused:
            "this resume carried text, but the conversation's live state is gone, so it " +
            'could not be posted into its room',
        };
  }

  return async function resumeRun(params: ResumeParams) {
    const now = Date.now();

    if (await isSessionCorrupt(redis, params.tenantId, params.runId)) {
      throw new Error(`Run ${params.runId} is stalled (state corrupt); clear quarantine to retry`);
    }

    const runResult = await getSessionStateSafe(redis, params.tenantId, params.runId);
    if (!runResult.ok) {
      throw new ControlConflictError('run_not_found', `Run ${params.runId} not found in Redis`);
    }
    const runState = runResult.state;
    if (runState.status !== 'PAUSED') {
      throw new ControlConflictError(
        'run_not_paused',
        `Run ${params.runId} is not paused (status: ${runState.status}) — ` +
          `it was already resumed or advanced by someone else.`,
        { observedStatus: runState.status },
      );
    }

    if (runState.delegationPauseSource === 'child_input' && runState.pausedChildSessionId) {
      if (runState.interruptRequested) {
        getOrchestratorLogger().info(
          `[resumeRun] Parent ${params.runId} has interruptRequested=true; ` +
            `refusing to route resume to child ${runState.pausedChildSessionId}. ` +
            `Cancelling child and parent.`,
        );

        // Cascade cancel to the paused child first.
        await addControlMessage(redis, {
          messageVersion: 1,
          type: 'cancel_run',
          tenantId: params.tenantId,
          runId: runState.pausedChildSessionId as SessionId,
          traceId: (runState.traceId ?? crypto.randomUUID()) as TraceId,
          idempotencyKey:
            `interrupt-resume-cascade:${params.runId}:${runState.pausedChildSessionId}` as IdempotencyKey,
          requestedAtMs: Date.now(),
        }).catch((cascadeErr: unknown) => {
          logOrchestratorError(
            `[resumeRun] Failed to cascade cancel to paused child during interrupt:`,
            cascadeErr,
            {
              tenantId: params.tenantId,
              runId: params.runId,
              childId: runState.pausedChildSessionId,
            },
          );
        });

        // Then cancel the parent itself. The interrupt flag means the user
        // does not want this run to continue.
        await bindings.cancelRun({ tenantId: params.tenantId, runId: params.runId });
        return { status: 'CANCELLED' as SessionStatus };
      }

      // 1. Canonical leave-child-input → back to WAITING_ON_CHILD.
      await leaveChildInputToWaiting(redis, params.tenantId, params.runId, {
        fromStatus: runState.status,
        ...(params.activatedByPerson !== undefined
          ? { activatedByPerson: params.activatedByPerson }
          : {}),
      });

      // 2. Emit status event on parent (UI sees transition to WAITING_ON_CHILD)
      await appendSessionEvent(redis, params.tenantId, params.runId, {
        eventId: generateEventId(),
        eventType: 'SessionResumed',
        timestamp: now,
        sessionId: params.runId,
        metadata: { routedToChildRun: runState.pausedChildSessionId },
      });
      await markSessionDirty(redis, params.tenantId, params.runId);

      await addControlMessage(redis, {
        messageVersion: 1,
        type: 'resume_run',
        tenantId: params.tenantId,
        runId: runState.pausedChildSessionId as SessionId,
        stepExecutionId: (runState.childPausedStepExecutionId ?? '') as StepExecutionId,
        inputRef: params.inputRef,
        traceId: params.traceId,
        idempotencyKey: `child-resume:${params.idempotencyKey}` as IdempotencyKey,
        requestedAtMs: Date.now(),
        ...(params.hostContextRef ? { hostContextRef: params.hostContextRef } : {}),
        ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {}),
        ...(params.activatedByPerson !== undefined
          ? { activatedByPerson: params.activatedByPerson }
          : {}),
      });

      getOrchestratorLogger().debug(
        `[resumeRun] Routed resume to child run ${runState.pausedChildSessionId} ` +
          `(parent ${params.runId} → WAITING_ON_CHILD)`,
      );

      return { status: 'WAITING_ON_CHILD' as SessionStatus };
    }

    // CAS against the pause point: the run may have re-paused elsewhere between
    // the API check and here, and resuming the stale target would apply this
    // answer to a different question.
    if (
      runState.currentStepExecutionId &&
      runState.currentStepExecutionId !== params.stepExecutionId
    ) {
      throw new ControlConflictError(
        'resume_step_mismatch',
        `Run ${params.runId} is paused at a different step — this answer targets a pause ` +
          `that is no longer open.`,
        {
          observedStatus: runState.status,
          currentStepExecutionId: runState.currentStepExecutionId,
          requestedStepExecutionId: params.stepExecutionId,
        },
      );
    }

    // A step parked on a workflow run is woken by that run's waiter with the
    // run's outcome; a resume would complete it with an operator's empty
    // answer instead, and the run's own result would arrive for a step that
    // has moved on. A message is not lost to that: it is queued to the turn
    // the run's ending wakes, and the conversation goes on waiting.
    if (runState.pauseType === 'external_dependency' && runState.waitingOnWorkflowRunId) {
      const waitedRunId = runState.waitingOnWorkflowRunId;
      const outcome = await queueWhileWaiting(params);
      if ('queued' in outcome) {
        // The queued message starts the reply cycle the run's ending wakes.
        await updateSessionState(
          redis,
          params.tenantId,
          params.runId,
          hostContextRefAfterResume({
            startsReplyCycle: true,
            currentRef: runState.hostContextRef,
            carriedRef: params.hostContextRef,
            runId: params.runId,
          }),
        );
        // A durable row still owed is not a failure of this conversation: the
        // message is live, and the row is written by a redelivery of this
        // resume or by the turn the run's ending wakes, before it reads the room.
        const owed = 'durableOwed' in outcome.queued ? ' (its durable row is still owed)' : '';
        getOrchestratorLogger().info(
          `[resumeRun] Run ${params.runId} is waiting on workflow run ${waitedRunId}; ` +
            `queued the message ${outcome.queued.eventId} to its next turn${owed}.`,
        );
        return { status: 'PAUSED' as SessionStatus };
      }
      throw new ControlConflictError(
        'run_waiting_on_workflow_run',
        `This conversation is waiting on workflow run ${waitedRunId}, not on an answer, and ` +
          `resumes by itself when that run pauses or ends. A message sent as text, by a ` +
          `person, is queued to the turn that follows; ${outcome.refused}. ` +
          `To stop waiting, cancel the run ` +
          `(workflow.run.cancel with runId ${waitedRunId}) or interrupt this conversation ` +
          `(interruptRun).`,
        { observedStatus: runState.status, currentStepExecutionId: params.stepExecutionId },
      );
    }

    const stepState = await getStepState(redis, params.tenantId, params.stepExecutionId);
    if (!stepState) throw new Error(`Step execution ${params.stepExecutionId} not found in Redis`);

    const agentDef = await fetchAgentDef(
      db,
      payloadStore,
      params.tenantId,
      runState.target,
      runState.agentVersion,
    );

    if (runState.dynamicSteps) {
      try {
        const dynamicSteps = JSON.parse(runState.dynamicSteps) as StepDefinition[];
        for (const ds of dynamicSteps) {
          const existingIdx = agentDef.steps.findIndex((s) => s.stepId === ds.stepId);
          if (existingIdx >= 0) {
            agentDef.steps[existingIdx] = ds;
          } else {
            agentDef.steps.push(ds);
          }
        }
      } catch {
        getOrchestratorLogger().debug('[resumeRun] Failed to parse dynamicSteps from Redis', {
          tenantId: params.tenantId,
          sessionId: params.runId,
        });
      }
    }

    const targetStepId = (
      runState.pauseType === 'interrupted' && runState.currentStepId
        ? runState.currentStepId
        : stepState.stepId
    ) as StepId;

    // Approval pause (Plan 253; Plan 320 D7): a gated API write or browser
    // action parked as a `write_approval` PAUSE is driven ONLY by the grant
    // the authenticated Action Center resolve handler wrote — never by the
    // resume input, which a scheduled `{}` wake or an agent-driven resume
    // could forge. Decided before the PAUSED → RUNNING transition, so an
    // undecided resume leaves the session paused rather than running with
    // nothing scheduled. Approved → re-dispatch (the executor gate finds the
    // same grant and proceeds); denied → fail the step below so the agent sees
    // a tool error.
    const approval = runState.requestedInputRef
      ? await decideWriteApprovalResume(
          { payloadStore, redis },
          {
            tenantId: params.tenantId,
            runId: params.runId,
            requestedInputRef: runState.requestedInputRef,
          },
        )
      : null;
    if (approval?.decision === 'undecided') {
      return { status: 'PAUSED' as SessionStatus };
    }

    // Guardrail: on_user_message
    if (guardrailGate && params.inputRef) {
      const gr = await guardrailGate.check('on_user_message', params.inputRef, {
        tenantId: params.tenantId,
        runId: params.runId,
        target: runState.target,
      });
      if (!gr.passed && gr.action === 'block') {
        const { GuardrailBlockedError } = await import('../../GuardrailGate/index.js');
        throw new GuardrailBlockedError(gr.violations);
      }
    }

    const wasInterrupted = runState.pauseType === 'interrupted';

    const runUpdates: Partial<SessionHotState> & { sessionId: string } = {
      sessionId: params.runId,
      status: 'RUNNING',
      pauseReason: undefined,
      requestedInputRef: undefined,
      // Clear interrupt-related fields on resume (use empty strings / false —
      // undefined is skipped by serializeForHash and leaves stale values in Redis)
      interruptRequested: false,
      ...(params.activatedByPerson !== undefined
        ? { activatedByPerson: params.activatedByPerson }
        : {}),
      // Update voiceMode on every resume — allows toggling mid-conversation
      ...(params.voiceMode !== undefined ? { voiceMode: params.voiceMode } : {}),
      ...hostContextRefAfterResume({
        startsReplyCycle: resumeStartsReplyCycle(
          agentDef.steps.find((s) => s.stepId === targetStepId)?.operation ??
            (targetStepId === stepState.stepId ? stepState.operationId : undefined),
        ),
        currentRef: runState.hostContextRef,
        carriedRef: params.hostContextRef,
        runId: params.runId,
      }),
    };

    let runtimeState = runState.runtimeState;
    let userMessageText: string | undefined;
    // What the pause takes, where the input carried maps to none of it.
    let unmappedInput: string | undefined;
    if (params.inputRef && runtimeState) {
      try {
        const userInput = await payloadStore.retrieve(params.inputRef);
        const newVariables = { ...runtimeState.variables };
        let variablesChanged = false;

        // If target step is agent turn, ensure chatInput overlay exists
        const targetStepDef = agentDef.steps.find((s) => s.stepId === targetStepId);
        if (targetStepDef?.operation === 'ai.agent.turn') {
          const chatVarId = agentChatInputVarId(targetStepId);
          const effectiveVars = getEffectiveStateVariables(agentDef, runState);
          if (!effectiveVars.some((v: { variableId: string }) => v.variableId === chatVarId)) {
            const overlay = ensureAgentChatInputOverlay(runState, targetStepId);
            runUpdates.variableDefsOverlay = serializeOverlay(overlay);
            getOrchestratorLogger().debug(
              `[resumeRun] Auto-created chatInput overlay for agent step ${targetStepId}`,
            );
          }
        }

        // Try to read resumeContract from the pause payload
        let resumeContract: ResumeInputContract | undefined;
        if (runState.requestedInputRef) {
          try {
            const pausePayload = (await payloadStore.retrieve(
              runState.requestedInputRef,
            )) as Record<string, unknown>;
            const rc = pausePayload['resumeContract'] as ResumeInputContract | undefined;
            if (rc?.mode) {
              resumeContract = rc;
            }
          } catch {
            /* best-effort — fall back to legacy */
          }
        }

        if (resumeContract) {
          const mapping = mapResumeInput(userInput, resumeContract);
          if ('error' in mapping || unreadableChatInput(mapping, resumeContract)) {
            if (carriesInput(userInput)) {
              unmappedInput = expectedContractShape(resumeContract);
            } else if ('error' in mapping) {
              console.warn(`[resumeRun] Resume input mapping failed: ${mapping.error}`);
            }
          } else {
            for (const [varId, value] of Object.entries(mapping.variables)) {
              newVariables[varId] = {
                ref: { kind: 'inline' as const, value },
                updatedAtMs: now,
                updatedBy: {
                  stepExecutionId: params.stepExecutionId,
                  stepId: stepState.stepId,
                  actor: 'api' as const,
                },
                version: getVariableVersion(newVariables[varId]) + 1,
              };
              variablesChanged = true;
            }
            userMessageText = mapping.userMessage;

            if (mapping.configOverrides) {
              for (const [varId, value] of Object.entries(mapping.configOverrides)) {
                newVariables[varId] = {
                  ref: { kind: 'inline' as const, value },
                  updatedAtMs: now,
                  updatedBy: {
                    stepExecutionId: params.stepExecutionId,
                    stepId: stepState.stepId,
                    actor: 'api' as const,
                  },
                  version: getVariableVersion(newVariables[varId]) + 1,
                };
                variablesChanged = true;
              }
            }
          }
        } else {
          // Legacy fallback: match input keys against effective state variables
          const effectiveVars = getEffectiveStateVariables(agentDef, {
            ...runState,
            ...(runUpdates.variableDefsOverlay
              ? { variableDefsOverlay: runUpdates.variableDefsOverlay }
              : {}),
          });
          const inputObj =
            typeof userInput === 'object' && userInput !== null && !Array.isArray(userInput)
              ? (userInput as Record<string, unknown>)
              : {};

          let mappedAny = false;
          for (const [key, value] of Object.entries(inputObj)) {
            const varDef = effectiveVars.find((v: { variableId: string }) => v.variableId === key);
            if (varDef) {
              mappedAny = true;
              newVariables[key] = {
                ref: { kind: 'inline' as const, value },
                updatedAtMs: now,
                updatedBy: {
                  stepExecutionId: params.stepExecutionId,
                  stepId: stepState.stepId,
                  actor: 'api' as const,
                },
                version: getVariableVersion(newVariables[key]) + 1,
              };
              variablesChanged = true;
            } else {
              console.warn(`[resumeRun] input key "${key}" not in effective variables — skipped`);
            }
          }

          userMessageText = extractUserMessageFromInput(inputObj, agentDef, runState);
          // Only a turn reads the input as what was said; a paused tool step
          // resumes on its own input whatever this one carries.
          if (
            !mappedAny &&
            userMessageText === undefined &&
            carriesInput(userInput) &&
            targetStepDef?.operation === 'ai.agent.turn'
          ) {
            unmappedInput = expectedVariablesShape(
              effectiveVars.filter((v) => v.lifecycle.isInput).map((v) => v.variableId),
            );
          }
        }

        if (variablesChanged) {
          runtimeState = {
            ...runtimeState,
            variables: newVariables,
            version: runtimeState.version + 1,
            updatedAtMs: now,
          };
          runUpdates.runtimeState = runtimeState;
        }
      } catch (err) {
        logOrchestratorError(`[resumeRun] error processing input:`, err, {
          tenantId: params.tenantId,
          runId: params.runId,
        });
      }
    }

    // An input that maps to nothing would run the turn as if nothing had been
    // said — and the agent takes that silence as the word. Refused before the
    // PAUSED → RUNNING transition, so the pause stays open for the input it
    // takes. A resume carrying no input at all is not this, nor one whose
    // input is the paused step's answer itself, nor an approval the grant decides.
    const answersStepDirectly = INPUT_IS_STEP_OUTPUT.has(
      agentDef.steps.find((s) => s.stepId === targetStepId)?.operation ?? '',
    );
    if (unmappedInput !== undefined && !answersStepDirectly && approval === null) {
      throw new ControlConflictError(
        'resume_input_unmapped',
        `The input this resume carries maps to none of the variables the pause takes, so it ` +
          `was refused rather than delivered as an empty turn; the run is still paused. ` +
          unmappedInput,
        { observedStatus: runState.status, currentStepExecutionId: params.stepExecutionId },
      );
    }

    if (runtimeState) {
      const targetStepDef = agentDef.steps.find((s) => s.stepId === targetStepId);
      if (targetStepDef?.operation === 'ai.agent.turn') {
        const failuresVarKey = `ai.agent.toolFailures.${targetStepId}`;
        const counterVarKeys = [failuresVarKey, ...Object.values(loopVarKeys(targetStepId))];
        const variablesBefore = runtimeState.variables;
        const hadCounters = counterVarKeys.some((key) => variablesBefore[key] !== undefined);
        if (hadCounters) {
          const newVars = { ...runtimeState.variables };
          for (const key of counterVarKeys) delete newVars[key];
          runtimeState = {
            ...runtimeState,
            variables: newVars,
            version: runtimeState.version + 1,
            updatedAtMs: now,
          };
          runUpdates.runtimeState = runtimeState;
        }
      }
    }

    if (wasInterrupted && runtimeState) {
      const targetStepDef = agentDef.steps.find((s) => s.stepId === targetStepId);
      if (targetStepDef?.operation === 'ai.agent.turn') {
        const interruptVarKey = `ai.agent.wasInterrupted.${targetStepId}`;
        const newVars = { ...runtimeState.variables };
        writeInlineVar(newVars, interruptVarKey, true, {
          nowMs: now,
          stepExecutionId: params.stepExecutionId,
          stepId: stepState.stepId,
        });
        runtimeState = {
          ...runtimeState,
          variables: newVars,
          version: runtimeState.version + 1,
          updatedAtMs: now,
        };
        runUpdates.runtimeState = runtimeState;
      }
    }

    // The same steer advances the conversation's clock. A resume carrying no
    // words — a tool result landing, a scheduled continuation — is execution
    // moving, not the conversation, and leaves the clock where it was.
    if (userMessageText) runUpdates.lastActivityAt = now;

    // A steer typed into the room is a message in it, so it takes the next
    // position — otherwise the person it was aimed at is never told it arrived.
    const resumeMessageSeq = userMessageText
      ? await takeRoomMessagePosition(
          redis,
          params.tenantId,
          params.runId,
          params.actorContext?.userId,
        )
      : undefined;

    // Authority is revalidated BEFORE the PAUSED→RUNNING transition commits:
    // refusing after it would leave a RUNNING session with no scheduled step —
    // a zombie — while the refusal tells the caller the run stayed paused.
    const authority =
      readEstablishedAuthority(runState) ??
      (params.actorContext
        ? buildAuthorityFromActor(params.actorContext, {
            spaceId: params.actorContext.spaceId ?? runState.spaceId ?? params.tenantId,
            establishedReason: 'start',
          })
        : undefined);
    if (authority) {
      const check = await revalidateAuthority(db, redis, params.tenantId, authority);
      if (!check.ok) {
        // The run genuinely stays paused. Refusing here leaves it exactly
        // where a human can restore access and resume, rather than failing
        // work that is still valid.
        throw new AuthorityLostError(check.reason, check.detail);
      }
    }

    const resumeRecoveryEvents = await buildRunStatusChangedRecoveryEvent(
      redis,
      params.tenantId,
      params.runId,
      'PAUSED',
      'RUNNING',
    );

    await atomicCompleteStep(
      redis,
      params.tenantId,
      { stepExecutionId: params.stepExecutionId },
      runUpdates,
      {
        eventId: generateEventId(),
        eventType: 'SessionResumed',
        timestamp: now,
        sessionId: params.runId,
        stepId: stepState.stepId,
        stepExecutionId: params.stepExecutionId,
        stepType: stepState.stepType,
        attempt: stepState.attempt,
        metadata: {
          ...(userMessageText ? { userMessage: userMessageText } : {}),
          // A follow-up over a link names the agent and space that asked it.
          ...(userMessageText ? linkAskedByMetadata(runState) : {}),
          ...(resumeMessageSeq !== undefined ? { messageSeq: resumeMessageSeq } : {}),
          ...(params.clientMessageId ? { clientMessageId: params.clientMessageId } : {}),
          // Control is asynchronous, so the outcome carries the id of the
          // command that caused it — otherwise a client watching the stream
          // cannot tell whether what it sees is its own action or someone
          // else's landing at the same moment.
          ...(params.idempotencyKey ? { commandId: params.idempotencyKey } : {}),
          ...(params.actorContext
            ? {
                actorUserId: params.actorContext.userId,
                ...(params.actorContext.displayName
                  ? { actorDisplayName: params.actorContext.displayName }
                  : {}),
              }
            : {}),
        },
      },
      undefined, // ttlSeconds
      resumeRecoveryEvents,
    );

    // The grant is short-lived and recompiled here, but it is recompiled for
    // the authority this run was established under — not for whoever happened
    // to resume it. Otherwise a shared run would silently execute with the
    // access of whoever last clicked, which is the confused deputy in both
    // directions: personal credentials borrowed, or capabilities widened.
    if (authority) {
      try {
        const { compileRunAccessGrant } = await import('@aflow/authz');
        const grant = await compileRunAccessGrant(
          {
            tenantId: params.tenantId,
            spaceId: authority.spaceId,
            spaceRole: authority.spaceRole,
            userId: authority.principalUserId,
            tenantRole: authority.tenantRole,
            grantReason: 'resume',
          },
          db,
        );
        await setRunAccessGrant(redis, params.tenantId, params.runId, grant);
      } catch (grantErr) {
        console.warn(
          `[SessionOrchestrator] Grant re-stamp failed on resume for run ${params.runId}:`,
          grantErr instanceof Error ? grantErr.message : String(grantErr),
        );
      }

      if (!runState.executionAuthorityJson) {
        await updateSessionState(redis, params.tenantId, params.runId, {
          executionAuthorityJson: JSON.stringify(authority),
        });
      }
    }

    // Who the agent is talking to now, which in a shared room is not
    // necessarily who opened it. Held apart from the execution authority
    // above: this changes with every turn, that one never does.
    if (params.actorContext) {
      await updateSessionState(redis, params.tenantId, params.runId, {
        actorContextJson: JSON.stringify(params.actorContext),
      });
    }

    manifestService?.updateStatus(params.runId, params.tenantId, 'RUNNING');

    const targetStepDef = agentDef.steps.find((s) => s.stepId === targetStepId);
    if (targetStepDef && INPUT_IS_STEP_OUTPUT.has(targetStepDef.operation)) {
      // Store the user's input as the step output
      const outputRef = params.inputRef || '';

      // Reset step status from PAUSED → STARTED so applyResult's idempotency
      // guard doesn't discard the SUCCEEDED result ("already PAUSED" check).
      const { updateStepState } = await import('@aflow/redis');
      await updateStepState(redis, params.tenantId, params.stepExecutionId, {
        sessionId: params.runId,
        status: 'STARTED',
      });

      // A declined question fails its step whatever the step asked, so the
      // agent hears a refusal rather than one of the question's choices. An
      // approve step's rejection fails it too. If the resume payload is
      // malformed or absent, fall back to SUCCEEDED (safer to let the agent
      // see the raw payload than to silently fail an approved call).
      let resumePayload: unknown;
      if (params.inputRef) {
        try {
          resumePayload = await payloadStore.retrieve(params.inputRef);
        } catch {
          /* malformed payload — treat as an answer (legacy behavior) */
        }
      }
      let errorPayload: { code: string; message: string; timestamp: string } | null = null;
      if (isDeclinedResumePayload(resumePayload)) {
        errorPayload = questionDeclined({
          by: resumePayload.declinedBy ? 'operator' : 'cancellation',
          reason: resumePayload.reason,
        });
      } else if (
        targetStepDef.operation === 'user.interaction.approve' &&
        resumePayload &&
        typeof resumePayload === 'object' &&
        (resumePayload as { decision?: unknown }).decision === 'rejected'
      ) {
        const comment = (resumePayload as { comment?: unknown }).comment;
        errorPayload = {
          code: 'approval_denied',
          message:
            typeof comment === 'string'
              ? `User rejected approval: ${comment}`
              : 'User rejected approval',
          timestamp: new Date().toISOString(),
        };
      }

      if (errorPayload) {
        const errorRef = `inline:${Buffer.from(JSON.stringify(errorPayload)).toString('base64')}`;
        await addStepResult(redis, {
          messageVersion: 1,
          tenantId: params.tenantId,
          sessionId: params.runId,
          stepExecutionId: params.stepExecutionId,
          parentStepExecutionId: null,
          stepId: targetStepId,
          stepType: targetStepDef.stepType,
          operationId: targetStepDef.operation,
          attempt: stepState.attempt,
          idempotencyKey: `user-resume:${params.runId}:${params.stepExecutionId}` as IdempotencyKey,
          status: 'FAILED',
          errorRef,
          error: errorPayload,
          resolvedInputRef: stepState.inputRef || '',
          durationMs: 0,
          traceId: params.traceId,
          finishedAtMs: Date.now(),
        });
      } else {
        await addStepResult(redis, {
          messageVersion: 1,
          tenantId: params.tenantId,
          sessionId: params.runId,
          stepExecutionId: params.stepExecutionId,
          parentStepExecutionId: null,
          stepId: targetStepId,
          stepType: targetStepDef.stepType,
          operationId: targetStepDef.operation,
          attempt: stepState.attempt,
          idempotencyKey: `user-resume:${params.runId}:${params.stepExecutionId}` as IdempotencyKey,
          status: 'SUCCEEDED',
          outputRef,
          resolvedInputRef: stepState.inputRef || '',
          durationMs: 0,
          traceId: params.traceId,
          finishedAtMs: Date.now(),
        });
      }

      return { status: 'RUNNING' as SessionStatus };
    }

    if (targetStepDef && approval?.decision === 'denied') {
      const errorPayload = approval.error;
      const errorRef = `inline:${Buffer.from(JSON.stringify(errorPayload)).toString('base64')}`;
      // Reset PAUSED → STARTED so applyResult's idempotency guard accepts
      // the synthetic FAILED result (a PAUSED step's result is discarded).
      const { updateStepState } = await import('@aflow/redis');
      await updateStepState(redis, params.tenantId, params.stepExecutionId, {
        sessionId: params.runId,
        status: 'STARTED',
      });
      await addStepResult(redis, {
        messageVersion: 1,
        tenantId: params.tenantId,
        sessionId: params.runId,
        stepExecutionId: params.stepExecutionId,
        parentStepExecutionId: null,
        stepId: targetStepId,
        stepType: targetStepDef.stepType,
        operationId: targetStepDef.operation,
        attempt: stepState.attempt,
        idempotencyKey:
          `write-approval-resume:${params.runId}:${params.stepExecutionId}` as IdempotencyKey,
        status: 'FAILED',
        errorRef,
        error: errorPayload,
        resolvedInputRef: stepState.inputRef || '',
        durationMs: 0,
        traceId: params.traceId,
        finishedAtMs: Date.now(),
      });
      return { status: 'RUNNING' as SessionStatus };
    }

    const effectiveInputRef = chooseResumeInputRef({
      operation: targetStepDef?.operation,
      stepStatus: stepState.status,
      stepInputRef: stepState.inputRef,
      paramsInputRef: params.inputRef,
      runRequestedInputRef: runState.requestedInputRef,
    });

    await bindings.scheduleStep({
      context: {
        tenantId: params.tenantId,
        runId: params.runId,
        agentDefinition: agentDef,
        traceId: params.traceId,
      },
      stepId: targetStepId,
      inputRef: effectiveInputRef,
    });

    return { status: 'RUNNING' as SessionStatus };
  };
}
