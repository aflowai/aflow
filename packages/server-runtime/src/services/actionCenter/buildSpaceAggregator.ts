import type { Database } from '@aflow/database';
import type { Redis } from 'ioredis';
import type { PayloadStore } from '@aflow/payload-store';
import type { SessionService } from '../sessions.js';
import type { ActionCenterAuditRecorder } from './types.js';
import { buildAggregator, type ActionCenterAggregator } from './aggregator.js';
import { createDecisionPlaneStore } from './decisionPlane.js';
import { createPausedStepSource } from './sources/pausedStepSource.js';
import { createPausedQuestionStandingReader } from './sources/pausedQuestionStanding.js';
import { createCoachProposalSource } from './sources/coachProposalSource.js';
import { createComputeEgressSource } from './sources/computeEgressSource.js';
import { createIntegrationHostRequestSource } from './sources/integrationHostRequestSource.js';
import { createCoachActivitySource } from './sources/coachActivitySource.js';
import { createTriggerArmedSource } from './sources/triggerArmedSource.js';
import { createWorkflowHumanTaskSource } from './sources/workflowHumanTaskSource.js';
import { createWorkflowOAuthConsentSource } from './sources/workflowOAuthConsentSource.js';
import { createWorkflowWriteApprovalSource } from './sources/workflowWriteApprovalSource.js';
import { createSessionInvitationSource } from './sources/sessionInvitationSource.js';
import { createBrowserHandoffSource } from './sources/browserHandoffSource.js';
import { createPlanAskSource } from './sources/planAskSource.js';
import { createPlanDecisionSource } from './sources/planDecisionSource.js';

export interface BuildSpaceActionCenterAggregatorDeps {
  db: Database;
  redis: Redis;
  payloadStore: PayloadStore;
  sessionService: SessionService;
  audit?: ActionCenterAuditRecorder;
}

export function buildSpaceActionCenterAggregator(
  deps: BuildSpaceActionCenterAggregatorDeps,
): ActionCenterAggregator {
  const sourceDeps = {
    db: deps.db,
    redis: deps.redis,
    payloadStore: deps.payloadStore,
    ...(deps.audit ? { audit: deps.audit } : {}),
  };
  return buildAggregator({
    db: deps.db,
    redis: deps.redis,
    decisionPlane: createDecisionPlaneStore(deps.db),
    sources: [
      createPausedStepSource({
        ...sourceDeps,
        sessionService: deps.sessionService,
        readStanding: createPausedQuestionStandingReader(deps.db),
      }),
      createCoachProposalSource(sourceDeps),
      createComputeEgressSource(sourceDeps),
      createIntegrationHostRequestSource(sourceDeps),
      createCoachActivitySource(sourceDeps),
      createTriggerArmedSource(sourceDeps),
      createWorkflowHumanTaskSource(sourceDeps),
      createWorkflowOAuthConsentSource(sourceDeps),
      createWorkflowWriteApprovalSource(sourceDeps),
      createSessionInvitationSource(sourceDeps),
      createBrowserHandoffSource(sourceDeps),
      createPlanDecisionSource(sourceDeps),
      createPlanAskSource(sourceDeps),
    ],
  });
}
