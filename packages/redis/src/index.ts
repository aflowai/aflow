/**
 * @aflow/redis - Redis client and streams helpers for Aflow
 *
 * This package provides:
 * - Redis connection management
 * - Redis Streams for job scheduling and result transport
 * - Timer/delayed scheduling using sorted sets
 * - Hot state caching for run/step data
 *
 * @packageDocumentation
 */

// Connection management
export {
  type RedisConfig,
  type BlockingRedisConnection,
  getRedisConfig,
  getExecutorRedisConfig,
  getRedisConnection,
  createBlockingRedisConnection,
  streamIdToTimestampMs,
  closeRedisConnection,
  createRedisConnection,
  createSubscriberConnection,
  quitRedisWithTimeout,
  attachRedisErrorGuard,
  pingRedis,
  type RedisErrorGuardLogger,
} from './connection.js';

// Streams operations
export {
  type StreamEntry,
  type PendingEntry,
  ensureConsumerGroup,
  ensureJobStreamGroups,
  // Executor availability
  registerExecutorHeartbeat,
  unregisterExecutorHeartbeat,
  hasAvailableExecutor,
  hasExecutorEverBeenSeen,
  isExecutorConsumerAlive,
  registerStepInFlight,
  extendStepInFlight,
  clearStepInFlight,
  getStepInFlight,
  type StepInFlightStatus,
  listPendingStepJobs,
  claimPendingStepJobsByIds,
  NoExecutorAvailableError,
  EXECUTOR_UNAVAILABLE_CODE,
  EXECUTOR_WAIT_LOOKS,
  EXECUTOR_WAIT_FIRST_LOOK_MS,
  EXECUTOR_WAIT_LONGEST_LOOK_MS,
  executorWaitGapMs,
  executorWaitClockJumped,
  executorWaitHasLooksLeft,
  WAKE_MIN_SLEEP_MS,
  EXECUTOR_WAKE_HOLD_MS,
  createWakeDetector,
  type WakeClock,
  type WakeDetector,
  // Stream hygiene
  type StreamCleanupResult,
  cleanupStaleConsumers,
  // Orchestrator heartbeat
  registerOrchestratorHeartbeat,
  unregisterOrchestratorHeartbeat,
  isOrchestratorAlive,
  isInstanceAlive,
  listLiveOrchestrators,
  INSTANCE_LEASE_TTL_MS,
  type OrchestratorHealth,
  getOrchestratorHealth,
  orchestratorHealthFrom,
  orchestratorAbsentNotice,
  ORCHESTRATOR_ABSENT_NOTICE,
  // Engine health
  type EngineHealthStatus,
  type QueueStats,
  getEngineHealth,
  // Job operations
  addStepJob,
  readStepJobs,
  ackStepJob,
  releaseStepJob,
  StepJobNotPendingError,
  claimPendingStepJobs,
  addControlMessage,
  publishStepAbort,
  markStepCancelled,
  wasStepCancelled,
  claimControlDispatchIdempotency,
  releaseControlDispatchIdempotency,
  type StartRunIdempotencyClaim,
  addStepResult,
  addHarnessBridgeCall,
  armRetentionCandidate,
  claimRetentionCandidates,
  computeAckedFrontier,
  execAckPipeline,
  firstReplyString,
  peekRetentionCandidates,
  rearmRetentionCandidates,
  trimToAckedFrontier,
  type StreamRetentionResult,
  readShardControlMessages,
  readShardPendingControlMessages,
  ackShardControlMessage,
  readShardStepResults,
  readShardPendingStepResults,
  type ShardResultEntry,
  ackShardStepResult,
  batchAckShardStepResults,
  buildResultStreamSet,
  buildControlStreamSet,
  EMPTY_SHARD_STREAM_SET,
  type ShardStreamSet,
  ensureShardStreamGroups,
  scheduleShardTimer,
  getShardTimer,
  claimDueShardTimers,
  ackShardTimer,
  ackShardTimerById,
  rescheduleClaimedTimer,
  repairDueShardIndex,
  migrateLegacyShardTimers,
  TIMER_CLAIM_PER_SHARD,
  TIMER_CLAIM_MAX_TOTAL,
  timerId,
  TIMER_LEASE_MS,
  TIMER_MAX_CLAIMS,
  timerShardKey,
  type TimerIdentity,
  type ShardStreamType,
  listShardPendingMessages,
  claimShardPendingMessages,
  setSessionHotState,
  getSessionHotState,
  deleteSessionHotState,
  refreshSessionHotStateTtl,
  setRunMeta,
  getRunMeta,
  compareStreamIds as compareRedisStreamIds,
  isValidStreamId,
  nextStreamId,
  parseStreamId,
  tryParseStreamId,
  type ParsedStreamId,
} from './streams.js';

// DLQ utilities
export {
  type DLQMessage,
  type DLQStats,
  type ReplayResult,
  DLQInspector,
  DLQReplayer,
  createDLQInspector,
  createDLQReplayer,
} from './dlq.js';

// Hot state operations (Redis-first session execution)
export {
  type SessionHotState,
  SessionHotStateSchema,
  type SessionEvent,
  SessionEventSchema,
  type StepHotState,
  StepHotStateSchema,
  HOT_STATE_TTL_SECONDS,
  CORRUPT_MARKER_TTL_SECONDS,
  getSessionStateSafe,
  isSessionCorrupt,
  clearQuarantineMark,
  salvageCorruptStateFields,
  type SalvagedCorruptFields,
  type GetSessionStateSafeResult,
  setSessionState,
  setSessionStateIfAbsent,
  getSessionState,
  getSessionWorkflowExecution,
  getSessionSpaceId,
  getSessionTarget,
  updateSessionState,
  casUpdateSessionRuntimeState,
  readSpaceContextGen,
  bumpSpaceContextGen,
  setStepState,
  setStepStateIfAbsent,
  getStepState,
  updateStepState,
  casUpdateStepState,
  markSessionDirty,
  appendSessionEvent,
  readSessionEvents,
  readSessionEventEntries,
  readSessionEventEntriesBefore,
  type SessionEventEntry,
  type ReadSessionEventEntriesResult,
  type ReadSessionEventEntriesBeforeResult,
  readDurableEventEntries,
  compareStreamIds,
  type DurableEventEntry,
  readLatestSessionPosition,
  deleteSessionEvents,
  appendLiveDelta,
  publishLiveDeltaWake,
  readLiveDeltaFrom,
  clearLiveBuffers,
  type LiveStreamChannel,
  type LiveStreamRead,
  appendRoomMessage,
  allocateMessageSeq,
  type AppendRoomMessageInput,
  type AppendRoomMessageResult,
  atomicCreateSession,
  atomicCompleteStep,
  atomicScheduleStep,
  pauseHalfPausedSession,
  addWaitingChild,
  removeWaitingChild,
  claimProjectionCandidates,
  ackProjection,
  dropProjectionCandidate,
  dropProjectionCandidateIfVersion,
  countProjectionCandidates,
  carryOverLegacyDirtySessions,
  type LegacyDirtyCarryOver,
  PROJECTION_CLAIM_LEASE_MS,
  type ProjectionCandidate,
  sessionCandidateMember,
  parseSessionCandidateMember,
  claimDueQueuedSessions,
  rearmQueuedSessionCandidate,
  dropQueuedSessionCandidate,
  QUEUED_SESSION_CLAIM_LEASE_MS,
  type QueuedSessionCandidate,
  claimSessionMetadataCandidates,
  settleSessionMetadata,
  requestSessionMetadataNow,
  dropSessionMetadataCandidate,
  sessionMetadataLeaseHeld,
  countSessionMetadataCandidates,
  SESSION_METADATA_CLAIM_LEASE_MS,
  type SessionMetadataCandidate,
  type SessionMetadataOutcome,
  type SettleSessionMetadataResult,
  peekDueStepStallCandidates,
  refreshStepStallCandidate,
  refreshHalfPausedSessionLook,
  armStrandedHalfPausedSessionLook,
  dropStepStallCandidate,
  stepStallEarliestReapAtMs,
  stepStallNextCheckAtMs,
  STEP_STALL_SCAN_INTERVAL_MS,
  STEP_SCHEDULED_STALL_GRACE_MS,
  STEP_STARTED_DEAD_EXECUTOR_GRACE_MS,
  STEP_SCHEDULED_DEAD_EXECUTOR_GRACE_MS,
  STEP_DEADLINE_BACKSTOP_MS,
  HALF_PAUSED_SESSION_GRACE_MS,
  type StepStallCandidate,
  peekDueDelegationSupervisionCandidates,
  refreshDelegationSupervisionCandidate,
  dropDelegationSupervisionCandidate,
  purgeDelegationSupervisionCandidate,
  countDelegationSupervisionCandidates,
  carryOverWaitingParents,
  DELEGATION_SUPERVISION_CHECK_INTERVAL_MS,
  type DelegationSupervisionCandidate,
  mayWake,
  claimEventDrivenTurn,
  returnEventDrivenTurn,
  type EventDrivenTurnClaim,
} from './hotState.js';

export {
  type DelegationPendingData,
  type ClaimedDelegation,
  upsertPendingDelegationCompletion,
  claimDuePendingDelegations,
  releasePendingDelegation,
  releasePendingDelegationAfterEscalation,
  completeDelegationLifecycle,
  abortDelegationLifecycle,
  getPendingDelegationData,
  getDelegationParent,
  getPendingDelegationCount,
} from './delegationPending.js';

// (re-open hotState block to keep grouped exports)
export {
  registerBarrierWatchdog,
  removeBarrierWatchdog,
  peekStaleBarriers,
  claimBarrier,
  refreshBarrier,
  dropBarrier,
  RUN_ACCESS_GRANT_FIELD,
  serializeRunAccessGrant,
  parseRunAccessGrant,
  getRunAccessGrant,
  setRunAccessGrant,
  simulationRunContextField,
  SIMULATION_RUN_INPUT_FIELD,
  getSimulationRunInput,
  serializeSimulationRunContext,
  parseSimulationRunContext,
  getSimulationRunContext,
  pinSimulationRunContext,
  DISCLOSED_CALLERS_FIELD,
  serializeDisclosedCallers,
  getDisclosedCallers,
  DRY_RUN_OF_FIELD,
  DRY_RUN_TASK_ID_FIELD,
  getSessionDryRunLink,
  type SessionDryRunLink,
} from './hotState.js';
export type { StaleBarrier } from './hotState.js';

// Write-action approval grants (Plan 253)
export {
  writeApprovalGrantKey,
  setWriteApprovalGrant,
  getWriteApprovalGrant,
  hostPushRequestHash,
  spendWriteApprovalGrant,
  writeApprovalSpentKey,
} from './writeApproval.js';
export { browserAskKey, rememberBrowserAsk, readBrowserAsk } from './browserApproval.js';

// Memory v2 doc embedding operations
export {
  MEMORY_DOC_EMBED_CONSUMER_GROUP,
  ensureMemoryDocEmbedConsumerGroup,
  publishMemoryDocEmbedJob,
  readMemoryDocEmbedJobs,
  ackMemoryDocEmbedJob,
  claimPendingMemoryDocEmbedJobs,
} from './memoryDocEmbed.js';

// API catalog cache invalidation (Pub/Sub)
export {
  type ApiCatalogInvalidation,
  type ApiCatalogInvalidationCallback,
  publishApiCatalogInvalidation,
  subscribeApiCatalogInvalidation,
} from './apiCatalogCache.js';

export {
  type McpCatalogInvalidation,
  type McpCatalogInvalidationCallback,
  publishMcpCatalogInvalidation,
  subscribeMcpCatalogInvalidation,
} from './mcpCatalogCache.js';

export {
  markMcpBindingUnreachable,
  clearMcpBindingUnreachable,
  forgetMcpBindingsUnreachable,
  readMcpUnreachable,
} from './mcpReachability.js';

export {
  type ProviderCredentialInvalidation,
  type ProviderCredentialInvalidationCallback,
  publishProviderCredentialInvalidation,
  subscribeProviderCredentialInvalidation,
} from './providerCredentialCache.js';

export {
  acquireMcpElicitationLease,
  refreshMcpElicitationLease,
  readMcpElicitationLease,
  releaseMcpElicitationLease,
  forceDeleteMcpElicitationLease,
} from './mcpElicitationLease.js';

export {
  MCP_ELICITATION_RECHECK_MS,
  type McpElicitationLeaseCandidate,
  mcpElicitationCandidateMember,
  parseMcpElicitationCandidateMember,
  mcpElicitationNextCheckAtMs,
  peekDueMcpElicitationLeaseCandidates,
  claimMcpElicitationLeaseCandidate,
  refreshMcpElicitationLeaseCandidate,
  dropMcpElicitationLeaseCandidate,
} from './mcpElicitationLeaseCandidates.js';

export {
  type McpElicitationLeaseSeedResult,
  seedMcpElicitationLeaseCandidatesOnce,
} from './mcpElicitationLeaseRollout.js';

export {
  type McpElicitationRequestEnvelope,
  type McpElicitationRequestCallback,
  publishMcpElicitationRequest,
  subscribeMcpElicitationRequests,
  publishMcpElicitationResponse,
  subscribeMcpElicitationResponse,
} from './mcpElicitation.js';

export {
  type StoredMcpElicitationRequest,
  setMcpElicitationRequest,
  getMcpElicitationRequest,
  deleteMcpElicitationRequest,
} from './mcpElicitationRequest.js';

export { appendGuardrailCheck, readGuardrailLog } from './guardrailLog.js';

export {
  markPresent,
  markAway,
  readPresence,
  readPresenceForSessions,
  subscribeToPresence,
} from './presence.js';

export { publishAppletInstanceDelta, subscribeToAppletInstance } from './appletInstance.js';

export { setAppletFocus, getAppletFocus, clearAppletFocus } from './appletFocus.js';

export {
  buildCatchUpDelta,
  markSeen,
  markSeenThroughMessage,
  readLastSeen,
  takeRoomMessagePosition,
  type SeenMarker,
} from './catchUp.js';

export {
  buildTranscript,
  type TranscriptBuilderDeps,
  type PayloadRetriever,
} from './evalTranscript.js';

export {
  allocateRecoverySeq,
  allocateRecoverySeqBatch,
  buildRecoveryEvent,
  appendRecoveryEvent,
  appendRecoveryEventsToPipeline,
  readRecoveryEvents,
  getRecoveryEventCount,
  resetRecoveryEventCount,
  trimRecoveryStream,
  deleteRecoveryData,
} from './recoveryStream.js';

export {
  SHARD_COUNT,
  SHARD_LEASE_TTL_SECONDS,
  shardFor,
  acquireShard,
  acquireAvailableShards,
  releaseShards,
  getShardOwnerMap,
  getShardRegistryEntry,
  getShardOwners,
  renewLegacyShardHeartbeats,
  clearLegacyShardHeartbeats,
  getShardFencingToken,
  validateShardOwnership,
  type ShardLeaseEntry,
  markRunActive,
  markRunInactive,
  getActiveShardIds,
  reconcileActiveRuns,
  readActiveRuns,
  getShardActiveRuns,
  getSystemLoad,
  type SystemLoad,
} from './shard.js';

export { appendErrorReport } from './errorReports.js';

export {
  publishActionCenterFocus,
  publishActionCenterWake,
  type ActionCenterFocusMessage,
  type ActionCenterWakeMessage,
} from './actionCenterFocus.js';

export {
  type WorkspaceManifest,
  type WorkspaceManifestEntry,
  type WorkspaceManifestScope,
  type WorkspaceManifestScopeValue,
  WorkspaceManifestSchema,
  WorkspaceManifestEntrySchema,
  WorkspaceManifestScopeSchema,
  WORKSPACE_MANIFEST_DEFAULT_TTL_SECONDS,
  workspaceManifestKey,
  setWorkspaceManifest,
  getWorkspaceManifest,
  deleteWorkspaceManifest,
} from './computeWorkspace.js';

export {
  ENTITY_EVENTS_MAXLEN,
  ENTITY_EVENTS_TTL_SECONDS,
  ENTITY_EVENTS_STREAM_KEY,
  ENTITY_EVENTS_PUBSUB_CHANNEL,
  appendEntityEvent,
  readEntityEvents,
  readEntityEventStreamEntries,
  readEntityEventStreamTail,
  type EntityStreamEntry,
} from './entityEvents.js';

export {
  relabelEntityEventStreams104a,
  relabelEntityEventStream104aForSpace,
} from './entityEventsLegacyRelabel.js';

export {
  WAIT_WINDOWS_KEY,
  WAIT_FIRED_SUBJECTS_KEY,
  WAIT_WAITERS_KEY,
  WAIT_FIRED_KEY,
  WAIT_EVENT_SEQ_KEY,
  WAIT_DELIVERING_KEY,
  WAIT_DELIVERING_DATA_KEY,
  WAIT_DELIVERY_LEASE_MS,
  prepareWaitEventRecording,
  recordWaitEventInto,
  recordWaitEvent,
  readRecordedWaitEvent,
  readSubjectWaits,
  registerWait,
  cancelWait,
  claimDueDeliveries,
  claimFiredWaits,
  claimClosedWindows,
  rearmEndedWait,
  settleEndedWait,
  WAIT_SESSION_MARK_KEY,
  markSessionDeclaredWait,
  sessionHasDeclaredWait,
  type RegisterWaitResult,
  type EndedWait,
} from './waits.js';

export {
  PULL_REQUEST_WATCH_DUE_KEY,
  PULL_REQUEST_WATCH_TTL_SECONDS,
  PULL_REQUEST_WATCH_KEY,
  PULL_REQUEST_WATCH_HOLDER_KEY,
  PULL_REQUEST_WATCH_LEASE_KEY,
  PULL_REQUEST_WATCH_SPACE_KEY,
  PullRequestWatchSchema,
  PullRequestReadStateSchema,
  PullRequestChecksStateSchema,
  armPullRequestWatch,
  clearPullRequestWatch,
  savePullRequestWatch,
  reschedulePullRequestWatch,
  claimDuePullRequestWatches,
  countPullRequestWatches,
  readPullRequestWatch,
  disownPullRequestWatch,
  listSpacePullRequestSubjects,
  type PullRequestWatch,
  type PullRequestReadState,
  type PullRequestChecksState,
} from './pullRequestWatch.js';

// Re-export Redis type for convenience
export type { Redis } from 'ioredis';

export {
  consumeEmbeddingBudget,
  estimateEmbeddingTokens,
  estimateEmbeddingTokensFromChars,
  type EmbeddingBudgetLimits,
  type EmbeddingBudgetResult,
} from './embeddingBudget.js';

export {
  reserveComputeSeconds,
  settleComputeSeconds,
  type ComputeBudgetLimits,
  type ComputeBudgetResult,
} from './computeBudget.js';

export * from './hostInventory.js';
export * from './hostRequests.js';
export * from './browserHandoff.js';
export * from './harnessBridge.js';
export * from './sessionResidue.js';
export * from './agentLinkCalls.js';
export {
  acquireRuntimeLease,
  countRuntimeRequests,
  runtimeAdmission,
  RuntimeLeaseAbortedError,
  RUNTIME_LEASE_TTL_MS,
  RUNTIME_LEASE_RENEW_MS,
  RUNTIME_LEASE_POLL_MS,
  type RuntimeLease,
  type AcquireRuntimeLeaseInput,
} from './localRuntimeAdmission.js';
export {
  claimLocalPull,
  recordLocalPullProgress,
  requestLocalPullCancel,
  endLocalPull,
  readLocalPulls,
  LOCAL_PULL_LEASE_MS,
  LOCAL_PULL_ENDED_TTL_MS,
} from './localModelPulls.js';
