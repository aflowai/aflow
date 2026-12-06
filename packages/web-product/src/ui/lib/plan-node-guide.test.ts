/**
 * Who a plan step is for, read from its state alone, and the line under each
 * action button of the rail.
 */
import { describe, expect, it } from 'vitest';
import { PLAN_NODE_LIVE_CHECK_HEAD, type PlanNodeWaitsOn } from '@aflow/schemas';
import {
  PLAN_ACTION_CONSEQUENCE,
  PLAN_AUDIENCE_BLOCKED_ACTION,
  PLAN_AUDIENCE_DECIDE_ACTION,
  PLAN_AUDIENCE_FYI_LINE,
  PLAN_AUDIENCE_STRANDED_ACTION,
  PLAN_AUDIENCE_WAIT_ACTION,
  planNodeAudience,
  planReopenAction,
} from './plan-node-guide.js';

const WAITS_ON: PlanNodeWaitsOn = {
  reason: 'design_decision',
  decision: 'Pick the storage for the outcome.',
};

describe('planNodeAudience', () => {
  it('names the action a blocked step’s card asks, of you', () => {
    expect(
      planNodeAudience({
        status: 'blocked',
        kind: 'execute',
        reason: 'blocked',
        waitsOn: WAITS_ON,
      }),
    ).toEqual({
      audience: 'needs_you',
      label: 'Needs you',
      action: 'You are asked for a design decision.',
      decision: WAITS_ON.decision,
    });
  });

  it('names every wait reason in one complete sentence', () => {
    const actions = Object.fromEntries(
      (Object.keys(PLAN_AUDIENCE_WAIT_ACTION) as PlanNodeWaitsOn['reason'][]).map((reason) => {
        const shown = planNodeAudience({
          status: 'blocked',
          kind: 'execute',
          reason: 'blocked',
          waitsOn: { reason, decision: WAITS_ON.decision },
        });
        return [reason, shown.audience === 'needs_you' ? shown.action : undefined];
      }),
    );
    expect(actions).toEqual({
      design_decision: 'You are asked for a design decision.',
      design_approval: 'You are asked to read and approve a merged design document.',
      decision_change: 'You are asked to approve a change to a decision in a plan document.',
      authority:
        'You are asked to approve work that touches policy, egress, write authority or confinement.',
      operator_question: 'You are asked to answer a question.',
    });
  });

  it('says a blocked step with no card needs you to act', () => {
    expect(planNodeAudience({ status: 'blocked', kind: 'execute', reason: 'blocked' })).toEqual({
      audience: 'needs_you',
      label: 'Needs you',
      action: PLAN_AUDIENCE_BLOCKED_ACTION,
    });
  });

  it('says an open decision needs you, and its card’s waitsOn names it where blocked', () => {
    expect(planNodeAudience({ status: 'active', kind: 'decide', reason: 'decide' })).toMatchObject({
      audience: 'needs_you',
      action: PLAN_AUDIENCE_DECIDE_ACTION,
    });
    expect(
      planNodeAudience({ status: 'blocked', kind: 'decide', reason: 'decide', waitsOn: WAITS_ON }),
    ).toMatchObject({ audience: 'needs_you', decision: WAITS_ON.decision });
  });

  it('says a step under a closed step needs you, whatever its card asks', () => {
    expect(
      planNodeAudience({
        status: 'blocked',
        kind: 'execute',
        reason: 'stranded',
        waitsOn: WAITS_ON,
      }),
    ).toEqual({ audience: 'needs_you', label: 'Needs you', action: PLAN_AUDIENCE_STRANDED_ACTION });
  });

  it('says an active or waiting step with no person waiting is FYI', () => {
    for (const status of ['active', 'waiting'] as const) {
      expect(planNodeAudience({ status, kind: 'execute' })).toEqual({
        audience: 'fyi',
        label: 'FYI',
        line: PLAN_AUDIENCE_FYI_LINE,
      });
    }
  });

  it('reads a waitsOn on an open step that is not blocked as asking nothing', () => {
    expect(
      planNodeAudience({ status: 'active', kind: 'execute', waitsOn: WAITS_ON }).audience,
    ).toBe('fyi');
  });

  it('says a done or dropped step needs nothing, whatever it asked before', () => {
    expect(
      planNodeAudience({ status: 'done', kind: 'decide', reason: 'decide', waitsOn: WAITS_ON }),
    ).toMatchObject({ audience: 'closed', label: 'Done' });
    expect(planNodeAudience({ status: 'dropped', kind: 'execute' })).toMatchObject({
      audience: 'closed',
      label: 'Dropped',
    });
  });
});

describe('planReopenAction', () => {
  it('says a reopened live check waits on a person, and any other step goes to the agents', () => {
    const liveCheck = planReopenAction(`${PLAN_NODE_LIVE_CHECK_HEAD}waits on a person.`);
    expect(liveCheck).toBe('reopen_live_check');
    expect(PLAN_ACTION_CONSEQUENCE[liveCheck]).toBe(
      'Opens the check again as blocked. It waits for a person to read the folder head again.',
    );
    for (const note of ['Merged.', undefined]) {
      const other = planReopenAction(note);
      expect(other).toBe('reopen');
      expect(PLAN_ACTION_CONSEQUENCE[other]).toBe(
        'Opens the step again. The agents start work on it again.',
      );
    }
  });
});

describe('PLAN_ACTION_CONSEQUENCE', () => {
  it('says each consequence in short sentences with no semicolon', () => {
    for (const line of Object.values(PLAN_ACTION_CONSEQUENCE)) {
      expect(line).not.toContain(';');
      expect(line.endsWith('.')).toBe(true);
      for (const sentence of line.split('. ')) {
        expect(sentence.split(' ').length).toBeLessThanOrEqual(25);
      }
    }
  });
});
