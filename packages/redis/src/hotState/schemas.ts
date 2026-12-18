import { z } from 'zod';
import {
  StepUsageBreakdownSchema,
  RunUsageSummarySchema,
  WorkflowTaskUpdatePayloadSchema,
  WorkflowRunUpdatePayloadSchema,
  WorkflowTaskActivityPayloadSchema,
  WorkflowTaskSurfaceUpdatePayloadSchema,
  StepOutputPresentationSchema,
  SessionAgentTargetSchema,
  McpCredentialBlockSchema,
  StepJobMessageSchema,
  RunTriggerSchema,
  ChatIdSchema,
} from '@aflow/schemas';

/** Default TTL for hot state (24 hours) */
export const HOT_STATE_TTL_SECONDS = 24 * 60 * 60;

export const CORRUPT_MARKER_TTL_SECONDS = 24 * 60 * 60;

// ============================================================================
// Run Hot State
// ============================================================================

/**
 * Session hot state schema - full session state stored in Redis.
 */
export const SessionHotStateSchema = z.object({
  // Core identifiers
  sessionId: z.string().uuid(),
  tenantId: z.string(),
  target: SessionAgentTargetSchema,
  /** Agent version (only meaningful for custom-agent target; '1' for platform). */
  agentVersion: z.string(),

  // Status tracking
  status: z.enum([
    'QUEUED',
    'RUNNING',
    'PAUSED',
    'WAITING_ON_CHILD',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'CANCELLING',
    'STALLED',
  ]),
  currentStepId: z.string().optional(),
  currentStepExecutionId: z.string().uuid().optional(),

  // Timing
  createdAt: z.number(), // epoch ms
  startedAt: z.number().optional(), // epoch ms
  endedAt: z.number().optional(), // epoch ms

  // Payload refs
  inputRef: z.string().optional(),
  finalOutputRef: z.string().optional(),
  errorRef: z.string().optional(),
  agentDefinitionRef: z.string().optional(),

  // Pause state
  pauseReason: z.string().optional(),
  requestedInputRef: z.string().optional(),

  pauseType: z.string().optional(), // PauseType enum value
  pauseMetadataJson: z.string().optional(), // JSON-serialized PauseMetadata

  // Metadata
  createdBy: z.string().optional(),
  traceId: z.string().optional(),
  idempotencyKey: z.string().optional(),

  // Space scope (immutable after creation)
  spaceId: z.string().uuid().optional(),

  // Sub-agent linkage: child sessions store their parent's session and step execution IDs
  // so the orchestrator can resume the parent when the child completes.
  parentSessionId: z.string().uuid().optional(),
  parentStepExecutionId: z.string().uuid().optional(),

  // Agent role override: set by agent.control.delegate to override the child flow's
  // default agentRole. When present, the orchestrator uses this instead of the step config value.
  agentRoleOverride: z.enum(['assistant', 'subagent']).optional(),

  waitingForChildSessionIds: z.array(z.string().uuid()).optional(),
  delegationPauseSource: z.enum(['child_running', 'child_input']).optional(),
  pausedChildSessionId: z.string().uuid().optional(),
  childPausedStepExecutionId: z.string().uuid().optional(),

  waitingOnWorkflowRunId: z.string().uuid().optional(),

  pendingCredentialBlock: McpCredentialBlockSchema.optional(),

  delegationWaitMode: z.enum(['true', 'until_pause', 'false']).optional(),

  delegationDepth: z.number().int().nonnegative().optional(),

  delegationContextJson: z.string().optional(),

  finalOutputSchemaOverrideJson: z.string().optional(),

  // Registered output validatorRefs (Plan 206) for the delegated task — run
  // after the JSON-Schema check at submit_output. Rides alongside
  // finalOutputSchemaOverrideJson from the delegate envelope.
  finalOutputValidatorRefs: z.array(z.string().min(1).max(120)).max(10).optional(),

  // Display-only delegation metadata for the chat UI. Set by the parent on
  // delegate so the child's forwarded events can render with workflow + task
  // labels (and a per-child accent color) instead of an opaque "cybernetic-runner"
  // badge — matters when multiple sub-agent sessions interleave in chat.
  delegationDisplayWorkflowSlug: z.string().max(128).optional(),
  delegationDisplayTaskId: z.string().max(128).optional(),
  delegationDisplayTaskName: z.string().max(256).optional(),
  delegationDisplayAgentName: z.string().max(128).optional(),

  /**
   * Highest room-message position handed out for this session.
   *
   * Lives on hot state rather than a side key so it rides the snapshot that
   * flushes at rest and rehydrates on resume — a counter that reset on Redis
   * expiry would hand two messages the same position.
   */
  lastMessageSeq: z.number().int().nonnegative().optional(),

  // How this session was triggered (immutable after creation)
  trigger: RunTriggerSchema.optional(),
  planResident: z.boolean().optional(),
  /** Resident provenance survives resume independently of caller-authored config. */
  planResidentScheduleId: z.string().uuid().optional(),
  /**
   * Whether this session is attended as of its latest activation. When a run
   * sets another run going — delegating to it, starting it as a workflow task,
   * resuming or answering it, re-parenting it — the target is attended exactly
   * as the acting run is at that moment. When a person's authenticated request
   * sets a run going, it is attended — a user's own API key included, so a
   * conversation the MCP server starts with the operator's key is attended.
   * When nothing with a person behind it does — a schedule, a webhook, a
   * timer, a sweep, a service principal — it is not. A child returning to the parent that waited on it changes
   * nothing in the parent, and neither does a resume that knows nothing of
   * who is present (finishing an OAuth consent). The orchestrator writes it in the same write that
   * starts or resumes the session and stamps it on every job the session
   * schedules; absent reads as nobody.
   */
  activatedByPerson: z.boolean().optional(),
  // Whether the user is currently interacting via voice (mutable — toggled on start/resume)
  // Stored as string 'true'/'false' in Redis, deserialized to boolean by deserializeFromHash
  voiceMode: z.boolean().optional(),

  /**
   * The host context of the reply cycle in progress (Plan 348 §5.4), as a
   * payload ref. A resume of an agent turn writes the message's ref or clears
   * the field, and every agent turn of the cycle renders it as untrusted data.
   * Engine plumbing, not a state variable: `${state.*}` cannot read it.
   */
  hostContextRef: z.string().optional(),

  /**
   * The host's chat this session belongs to (Plan 348 slice 3), set in the
   * create literal from the start command or inherited from the delegating
   * session, and never changed. Every job the session schedules carries it.
   * Engine plumbing, not a state variable: `${state.*}` cannot read it.
   */
  chatId: ChatIdSchema.optional(),

  actorContextJson: z.string().optional(),

  /**
   * Everyone who has spoken in this session — `SessionParticipant[]`,
   * insertion-ordered, deduped by userId, bounded.
   *
   * Distinct from `actorContextJson` (one scalar, whoever acted last): with
   * two people alternating, the scalar silently flips identity, so the agent
   * needs the accumulated set to know who is in the room at all.
   */

  /**
   * `ExecutionAuthoritySnapshot`, established once for the run.
   *
   * Distinct from `actorContextJson`, which is whoever acted most recently.
   * Advancing a run must never re-point the authority it executes under.
   */
  executionAuthorityJson: z.string().optional(),

  workflowExecution: z
    .object({
      runId: z.string(),
      taskId: z.string(),
      attempt: z.number().int().min(1),
    })
    .optional(),

  // Runtime state (flow variables)
  runtimeState: z
    .object({
      schemaVersion: z.literal(1).default(1),
      variables: z.record(z.string(), z.unknown()).default({}),
      version: z.number().int().nonnegative().default(0),
      updatedAtMs: z.number(),
    })
    .optional(),

  // Run-scoped variable definition overlay. Allows the orchestrator to
  // register additional variable definitions at runtime (e.g., agent chat
  // input) without mutating the flow artifact in Postgres. Stored as
  // serialized JSON keyed by variableId.
  variableDefsOverlay: z.string().optional(),

  // Dynamic steps injected at runtime (e.g., by agent.control.run_step).
  // Stored as serialized JSON array of StepDefinition objects so they survive
  // across result consumer iterations (which re-fetch flow from Postgres).
  dynamicSteps: z.string().optional(),

  grantJson: z.string().optional(),

  // The pinned SimulationRunContext is NOT a field here: it is keyed per
  // simulation as `simulationRunContextJson:<simulationId>` so HSETNX can pin
  // each one independently. Read it through `getSimulationRunContext`.

  // `SimulationRunInput` as the run was STARTED with — seed, rule profile,
  // baseline version, clock anchor. Written only in the create literal, from
  // the start-run command, so the environment a run is graded in is fixed by
  // whoever started it and never by the agent being graded.
  simulationRunInputJson: z.string().optional(),
  simulationDisclosedCallersJson: z.string().optional(),

  /**
   * The dry run this session works for: a workflow run id. Set in the create
   * literal of a Runner session a dry run dispatches, and inherited by every
   * session it delegates to. The orchestrator holds each platform write the
   * session schedules, and the API executor each API write tier it calls.
   */
  dryRunOf: z.string().optional(),
  /**
   * The dry-run task this session works for, set and inherited beside
   * `dryRunOf`. A held write is recorded with it, so the run's detail names the
   * task of a write held in a delegated session or in a retried attempt's one.
   */
  dryRunTaskId: z.string().optional(),

  /**
   * Who asked, on a session the platform started to answer a question over an
   * agent link (Plan 351 D4): an `AgentLinkCaller`, stamped from the calling
   * session's own state in the create literal and never changed. Its presence
   * makes the session a linked one: it asks no person, holds no links of its
   * own, and a write its space's policy gates is refused rather than parked.
   * A session it delegates to inherits it. Engine plumbing, not a state
   * variable: `${state.*}` cannot read it.
   */
  linkCallerJson: z.string().optional(),
  /**
   * Who answers, on the same linked session: an `AgentLinkParty` naming its
   * agent and its space, stamped by `agent.link.ask` beside `linkCallerJson`.
   * Events forwarded to the asking session carry it as `linkAnsweredBy`, so
   * the asking space names the answering agent with its space.
   */
  linkAnsweredByJson: z.string().optional(),
  /**
   * The model turns each question over a link may take (Plan 351 D9's
   * `budget_limit`), set by `agent.link.ask` in the create literal. Each
   * question counts its own turns from its `turnsBase` (P5). A session the
   * linked session delegates to inherits it with `linkTurnsOf`, so its turns
   * count against the question too.
   */
  linkTurnBudget: z.number().int().positive().optional(),
  /**
   * The linked session whose turn ledger this session's turns count against
   * (`countAgentLinkTurn`). The linked session names itself, and a session it
   * delegates to inherits it.
   */
  linkTurnsOf: z.string().optional(),
  /**
   * The conversation this linked session holds (Plan 351 P5): a JSON
   * `{ rootRunId, halfId }`. Present only on the linked session itself, never
   * on a session it delegates to. With it, an answer leaves the session
   * resting for the next question instead of ending it.
   */
  linkConversationJson: z.string().optional(),
  /**
   * The question the linked session answers now: a JSON
   * `{ continued, turnsBase, tokensBase, costUsdBase, turnCeilingReached?, messageVersionBase? }`,
   * written by `agent.link.ask` on each call. The answer reports its cost from
   * these bases, and the turn ceiling counts the question's turns from them.
   */
  linkQuestionJson: z.string().optional(),
  /**
   * The call whose answer the resting linked session holds: the
   * `parentStepExecutionId` it answered, written with the rest (P5). A follow-up
   * points the session at its own call before its resume lands, so a rest that
   * names an earlier call holds no answer to the call it names now.
   */
  linkAnsweredStepExecutionId: z.string().optional(),

  usageSummary: RunUsageSummarySchema.optional(),

  spaceContextJson: z.string().optional(),
  spaceContextBuiltAt: z.number().optional(), // epoch ms
  spaceContextGen: z.number().optional(), // per-space generation at build time
  spaceContextShape: z.string().optional(), // fingerprint of the SpaceContext schema it was built in

  coreAgentMetasJson: z.string().optional(),

  interruptRequested: z.boolean().optional(),

  retryCount: z.number().int().nonnegative().optional(),

  /**
   * When a person last said something here, or the agent last answered them.
   *
   * The conversation's clock, kept apart from `lastUpdatedAt` — which every
   * tool result, heartbeat and projection advances, and which therefore sorts
   * a room nobody has spoken in since Tuesday above one answered an hour ago.
   *
   * Absent until a human speaks, and that absence is load-bearing: a Runner
   * working through a skill's tasks, a scheduled job and a delegated child
   * executing a brief never acquire one, which is how the metadata plane knows
   * they are not conversations without enumerating them.
   */
  lastActivityAt: z.number().optional(), // epoch ms

  // Sync tracking
  lastUpdatedAt: z.number(), // epoch ms
});

export type SessionHotState = z.infer<typeof SessionHotStateSchema>;

// ============================================================================
// Step Hot State
// ============================================================================

/**
 * Step execution hot state schema.
 */
export const StepHotStateSchema = z.object({
  // Core identifiers
  stepExecutionId: z.string().uuid(),
  tenantId: z.string(),
  sessionId: z.string().uuid(),
  stepId: z.string(),
  stepType: z.string(),
  operationId: z.string(),

  // Execution tracking
  attempt: z.number().int().min(1),
  status: z.enum(['SCHEDULED', 'STARTED', 'SUCCEEDED', 'FAILED', 'PAUSED']),

  // Timing
  scheduledAt: z.number(), // epoch ms
  startedAt: z.number().optional(), // epoch ms
  endedAt: z.number().optional(), // epoch ms

  // Payload refs
  inputRef: z.string(),
  outputRef: z.string().optional(),
  errorRef: z.string().optional(),

  // Idempotency
  idempotencyKey: z.string(),

  // Metadata
  traceId: z.string().optional(),
  parentStepExecutionId: z.string().uuid().optional(),

  /**
   * Set while this SCHEDULED step waits for its executor, which had no
   * heartbeat when the step was dispatched: since when (epoch ms), and the job
   * it waits to dispatch. Its `executor_wait` timer is its completion path
   * until `EXECUTOR_WAIT_LOOKS` have been taken; absent on a step whose job is
   * in its stream. The job is kept whole so a wait whose timer is lost is armed
   * again with the job that was parked, not one rebuilt without what only a
   * dispatch carries.
   */
  executorWait: z
    .object({
      sinceMs: z.number(),
      job: StepJobMessageSchema,
    })
    .optional(),

  /**
   * The attention items an agent turn's attention block shows. The block is
   * never written to history, so they are consumed by the session only when
   * this turn succeeds; a turn that fails or is retried shows them again.
   */
  attentionItemIds: z.array(z.string()).optional(),

  // Sync tracking
});

export type StepHotState = z.infer<typeof StepHotStateSchema>;

// ============================================================================
// Run Event (for SSE stream)
// ============================================================================

/**
 * Run event schema for the per-run event stream.
 */
export const SessionEventSchema = z.object({
  eventId: z.string(),
  eventType: z.enum([
    'SessionQueued',
    'SessionStarted',
    'StepScheduled',
    'StepStarted',
    'StepSucceeded',
    'StepFailed',
    'StepPaused',
    'StepWaitingOnExecutor',
    'SessionCompleted',
    'SessionFailed',
    'SessionPaused',
    'SessionCancelled',
    'SessionResumed',
    'SessionRetried',
    'SessionContinued',
    'ControlRejected',
    'RoomMessage',
    'WorkflowRunWakeup',
    'AuthorityLost',
    'SessionStalled',
    'GuardrailViolation',
    'GuardrailRunSummary',
    'SubflowEventForwarded',
    'SurfaceUpdate',
    'WorkflowTaskUpdate',
    'WorkflowRunUpdate',
    'WorkflowTaskActivity',
    'WorkflowTaskSurfaceUpdate',
    'McpElicitationRequested',
    'McpElicitationResolved',
    'McpElicitationTimedOut',
    'McpElicitationExecutorLost',
  ]),
  timestamp: z.number(), // epoch ms
  sessionId: z.string().uuid(),
  stepId: z.string().optional(),
  stepExecutionId: z.string().uuid().optional(),
  stepType: z.string().optional(),
  attempt: z.number().int().optional(),
  outputRef: z.string().optional(),
  errorRef: z.string().optional(),
  requestedInputRef: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),

  usage: StepUsageBreakdownSchema.optional(),

  usageSummary: RunUsageSummarySchema.optional(),

  runtimeStatePatch: z
    .object({
      version: z.number().int().nonnegative(),
      changed: z.array(
        z.object({
          key: z.string(),
          value: z.unknown(),
        }),
      ),
    })
    .optional(),

  surfaceMutations: z.array(z.record(z.unknown())).optional(),
  surfaceId: z.string().optional(),

  // Output variables for FlowRunSucceeded/FlowRunCompleted events
  outputVariables: z
    .array(
      z.object({
        key: z.string(),
        name: z.string().optional(),
        value: z.unknown(), // StateValueRef (inline or ref)
        semanticType: z.string().optional(),
      }),
    )
    .optional(),

  workflowTaskUpdate: WorkflowTaskUpdatePayloadSchema.optional(),
  workflowRunUpdate: WorkflowRunUpdatePayloadSchema.optional(),
  workflowTaskActivity: WorkflowTaskActivityPayloadSchema.optional(),
  workflowTaskSurfaceUpdate: WorkflowTaskSurfaceUpdatePayloadSchema.optional(),
  presentation: StepOutputPresentationSchema.optional(),
});

export type SessionEvent = z.infer<typeof SessionEventSchema>;
