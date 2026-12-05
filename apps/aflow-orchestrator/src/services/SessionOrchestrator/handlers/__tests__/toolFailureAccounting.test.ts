import { describe, expect, it } from 'vitest';
import type { SessionHotState } from '@aflow/redis';
import { readInlineVar } from '../../helpers/runtimeState.js';
import {
  MAX_CONSECUTIVE_TOOL_FAILURES,
  MAX_TOTAL_TOOL_FAILURES,
  recordToolFailure,
  recordToolSuccess,
  toolFailureVarKeys,
  toolsOverFailureCap,
} from '../toolFailureAccounting.js';

type RuntimeState = NonNullable<SessionHotState['runtimeState']>;

const AGENT_STEP = 'chat';
const TOOL = 'workflow.run.start';
const KEYS = toolFailureVarKeys(AGENT_STEP);

type Event = { fail: string } | 'succeed';

/** Applies results as applyResult and applyStepSucceeded do, carrying the state through. */
function drive(events: readonly Event[], tool = TOOL): RuntimeState {
  let state: RuntimeState = { schemaVersion: 1, variables: {}, version: 0, updatedAtMs: 0 };
  events.forEach((event, i) => {
    const meta = { nowMs: i, stepExecutionId: `sex-${String(i)}`, stepId: `tool-${String(i)}` };
    const variables =
      event === 'succeed'
        ? recordToolSuccess(state, AGENT_STEP, tool, meta)
        : recordToolFailure(state, AGENT_STEP, tool, event.fail, meta);
    if (variables) state = { ...state, variables };
  });
  return state;
}

const capped = (state: RuntimeState, tool = TOOL): boolean =>
  toolsOverFailureCap(state, AGENT_STEP, [tool]).length > 0;

/** Distinct messages, so the consecutive counter restarts on each and never trips. */
const cycling = (n: number): Event[] =>
  Array.from({ length: n }, (_, i) => ({ fail: `error ${String(i % 2 === 0 ? 'A' : 'B')}` }));

describe('MAX_TOTAL_TOOL_FAILURES counts failures since the tool last succeeded', () => {
  it('never trips on scattered failures that a later success recovers', () => {
    const events: Event[] = [];
    for (let i = 0; i < MAX_TOTAL_TOOL_FAILURES; i++) {
      events.push({ fail: `publication ${String(i)} refused` }, 'succeed');
    }
    const state = drive(events);
    expect(capped(state)).toBe(false);
    expect(readInlineVar<Record<string, number>>(state, KEYS.live, {})[TOOL]).toBeUndefined();
  });

  it('trips on failures with no later success', () => {
    const below = drive(cycling(MAX_TOTAL_TOOL_FAILURES - 1));
    expect(capped(below)).toBe(false);

    const at = drive(cycling(MAX_TOTAL_TOOL_FAILURES));
    expect(toolsOverFailureCap(at, AGENT_STEP, [TOOL])).toEqual([
      { toolId: TOOL, consecutive: 1, live: MAX_TOTAL_TOOL_FAILURES },
    ]);
  });

  it('starts a later failure streak from zero after a success', () => {
    const state = drive([
      ...cycling(MAX_TOTAL_TOOL_FAILURES - 1),
      'succeed',
      ...cycling(MAX_TOTAL_TOOL_FAILURES - 1),
    ]);
    expect(capped(state)).toBe(false);
    expect(readInlineVar<Record<string, number>>(state, KEYS.live, {})[TOOL]).toBe(
      MAX_TOTAL_TOOL_FAILURES - 1,
    );

    const tripped = drive([
      ...cycling(MAX_TOTAL_TOOL_FAILURES - 1),
      'succeed',
      ...cycling(MAX_TOTAL_TOOL_FAILURES),
    ]);
    expect(capped(tripped)).toBe(true);
  });

  it("resets only the tool that succeeded, not another tool's count", () => {
    let state = drive(cycling(MAX_TOTAL_TOOL_FAILURES), 'memory.store.put');
    const cleared = recordToolSuccess(state, AGENT_STEP, TOOL, {
      nowMs: 99,
      stepExecutionId: 'sex-99',
      stepId: 'tool-99',
    });
    expect(cleared).toBeNull();
    state = { ...state, variables: cleared ?? state.variables };
    expect(capped(state, 'memory.store.put')).toBe(true);
  });

  it('keeps the last error message after a success, for diagnostics', () => {
    const state = drive([{ fail: 'refused: plan node locked' }, 'succeed']);
    expect(readInlineVar<Record<string, string>>(state, KEYS.messages, {})[TOOL]).toBe(
      'refused: plan node locked',
    );
  });

  it('does not charge a converging draft repair', () => {
    const state = drive([
      { fail: '[draft rev 1 · 5 unmet] fix the cases' },
      { fail: '[draft rev 2 · 3 unmet] fix the cases' },
    ]);
    expect(readInlineVar<Record<string, number>>(state, KEYS.live, {})[TOOL]).toBe(1);
  });

  it('charges the first failure after a success even when its draft marker improves', () => {
    const live = (events: readonly Event[]): number | undefined =>
      readInlineVar<Record<string, number>>(drive(events), KEYS.live, {})[TOOL];
    const afterReset: Event[] = [
      { fail: '[draft rev 1 · 5 unmet] fix the cases' },
      'succeed',
      { fail: '[draft rev 2 · 3 unmet] fix the cases' },
    ];
    expect(live(afterReset)).toBe(1);

    const sameStreak: Event[] = [...afterReset, { fail: '[draft rev 3 · 1 unmet] fix the cases' }];
    expect(live(sameStreak)).toBe(1);
  });
});

describe('MAX_CONSECUTIVE_TOOL_FAILURES is unaffected by the success reset', () => {
  const identical = (n: number): Event[] =>
    Array.from({ length: n }, () => ({ fail: 'same error' }));

  it('trips on identical consecutive failures well under the total cap', () => {
    const state = drive(identical(MAX_CONSECUTIVE_TOOL_FAILURES));
    expect(toolsOverFailureCap(state, AGENT_STEP, [TOOL])).toEqual([
      {
        toolId: TOOL,
        consecutive: MAX_CONSECUTIVE_TOOL_FAILURES,
        live: MAX_CONSECUTIVE_TOOL_FAILURES,
      },
    ]);
  });

  it('restarts at one when the message changes, as before', () => {
    const state = drive([...identical(MAX_CONSECUTIVE_TOOL_FAILURES - 1), { fail: 'new error' }]);
    expect(readInlineVar<Record<string, number>>(state, KEYS.consecutive, {})[TOOL]).toBe(1);
    expect(capped(state)).toBe(false);
  });

  it('trips again on a fresh identical streak after a success', () => {
    const state = drive([
      ...identical(MAX_CONSECUTIVE_TOOL_FAILURES - 1),
      'succeed',
      ...identical(MAX_CONSECUTIVE_TOOL_FAILURES),
    ]);
    expect(toolsOverFailureCap(state, AGENT_STEP, [TOOL])).toEqual([
      {
        toolId: TOOL,
        consecutive: MAX_CONSECUTIVE_TOOL_FAILURES,
        live: MAX_CONSECUTIVE_TOOL_FAILURES,
      },
    ]);
  });
});
