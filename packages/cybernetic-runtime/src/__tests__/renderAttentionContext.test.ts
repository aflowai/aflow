import { describe, expect, it } from 'vitest';
import {
  renderAttentionContext,
  renderAttentionSections,
  type HelmsmanAttentionContext,
} from '../attentionBuilder.js';

/**
 * Plan 233 — surfaced items must carry their ids in the rendered attention block,
 * so Helmsman can act on them directly (proposal.get / human.action_center.focus /
 * workflow.run.*) instead of a proposal.list promote round-trip. The founding gap:
 * the renderer computed ids but never emitted them, and still told Helmsman to
 * "call proposal.ratify" after that op was removed from its ceiling.
 */
const PROPOSAL_ID = '53fafd07-b16e-4bb4-826a-c32576e8a8c9';
const RUN_ID = 'run-9c1f0a2b';
const ANOMALY_ID = 'anomaly-4d2e';

/** A conversation that has taken up no part of the plan. */
const COLD = { sessionId: 'c01d0000-0000-4000-8000-000000000233', planRootIds: [] };

function baseContext(): HelmsmanAttentionContext {
  return {
    activeWorkflowRuns: [],
    pendingProposals: 0,
    pendingPlatformIssues: 0,
    pendingAnomalies: 0,
    pendingPatternFlags: 0,
  };
}

describe('renderAttentionContext — surfaced items carry ids (Plan 233)', () => {
  it('renders the proposal id so Helmsman can act without proposal.list', () => {
    const text = renderAttentionContext(
      {
        ...baseContext(),
        pendingProposals: 1,
        pendingProposalDetails: [
          {
            id: PROPOSAL_ID,
            kind: 'workflow_refinement',
            summary: 'Make the execute goal prescriptive',
            confidence: 'high',
            proposedAt: '2026-07-03T11:17:15.469Z',
            resolutionRoute: 'tenant_ratification',
            authorityLevel: 'require_operator',
          },
        ],
      },
      COLD,
    );
    expect(text).toContain(PROPOSAL_ID);
    // The instruction points at the operator-resolution path, NOT the removed op.
    expect(text).toContain('human.action_center.focus');
    expect(text).not.toContain('proposal.ratify');
  });

  it('renders the runId for active workflow runs', () => {
    const text = renderAttentionContext(
      {
        ...baseContext(),
        activeWorkflowRuns: [
          {
            slug: 'kaggle-competition-optimizer',
            runId: RUN_ID,
            status: 'running',
            liveness: 'executing',
            startedAt: '2026-07-03T11:00:00.000Z',
            tasksSummary: '2/5 tasks',
            sessionId: COLD.sessionId,
            drivenByLiveConversation: true,
          },
        ],
      },
      COLD,
    );
    expect(text).toContain(RUN_ID);
  });

  it('renders the anomaly id', () => {
    const text = renderAttentionContext(
      {
        ...baseContext(),
        pendingAnomalies: 1,
        pendingAnomalyDetails: [
          {
            id: ANOMALY_ID,
            kind: 'drift',
            severity: 'high',
            summary: 'Eval pass rate dropped',
            reportedAt: '2026-07-03T10:00:00.000Z',
          },
        ],
      },
      COLD,
    );
    expect(text).toContain(ANOMALY_ID);
  });
});

describe('the attention block as sections — Plan 352 §5.1', () => {
  const withProposal = (): HelmsmanAttentionContext => ({
    ...baseContext(),
    pendingProposals: 1,
    pendingProposalDetails: [
      {
        id: PROPOSAL_ID,
        kind: 'workflow_refinement',
        summary: 'Make the execute goal prescriptive',
        confidence: 'high',
        proposedAt: '2026-07-03T11:17:15.469Z',
        resolutionRoute: 'tenant_ratification',
        authorityLevel: 'require_operator',
      },
    ],
    pendingAnomalies: 1,
    pendingAnomalyDetails: [
      {
        id: ANOMALY_ID,
        kind: 'drift',
        severity: 'high',
        summary: 'Eval pass rate dropped',
        reportedAt: '2026-07-03T10:00:00.000Z',
      },
    ],
  });

  it('gives each time as an absolute UTC minute, never a relative one', () => {
    const text = renderAttentionContext(withProposal(), COLD);
    expect(text).toContain('proposed 2026-07-03 11:17 UTC');
    expect(text).toContain('reported 2026-07-03 10:00 UTC');
    expect(text).not.toMatch(/\d+[mhd] ago|just now/);
  });

  it('keys each section by what it lists, and leaves out a section with nothing to say', () => {
    const sections = renderAttentionSections(withProposal(), COLD);
    expect(sections.map((s) => s.key)).toEqual(['Workflow runs', 'Pending proposals', 'Anomalies']);
    expect(sections[0]?.text).toBe('No active workflow runs.');
    expect(sections[1]?.text).toContain(PROPOSAL_ID);
    expect(sections.every((s) => s.text === s.text.trim())).toBe(true);
  });

  it('renders the same sections the block reads, in its order', () => {
    const text = renderAttentionContext(withProposal(), COLD);
    let at = 0;
    for (const section of renderAttentionSections(withProposal(), COLD)) {
      const found = text.indexOf(section.text, at);
      expect(found).toBeGreaterThanOrEqual(at);
      at = found + section.text.length;
    }
  });
});
