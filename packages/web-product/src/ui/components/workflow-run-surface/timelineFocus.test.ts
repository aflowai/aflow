import { describe, expect, it } from 'vitest';
import type { WorkflowSurfaceTaskStatus } from '../../lib/types.js';
import type { TimelineRow } from './workflowRunSurfaceHelpers.js';
import {
  distanceToSpan,
  focusFalloff,
  focusLineOffset,
  focusPointOfSpan,
  FOCUS_PLATEAU,
  FOCUS_REACH,
  scrollTopForFocus,
  selectFocusRowId,
} from './timelineFocus.js';

function row(taskId: string, status: WorkflowSurfaceTaskStatus | 'forward'): TimelineRow {
  if (status === 'forward') {
    return { taskId, label: taskId, forward: true, task: undefined, dependsOn: [] };
  }
  return {
    taskId,
    label: taskId,
    forward: false,
    task: { taskId, label: taskId, status, attempt: 1, lastMutatedAtMs: 0 },
    dependsOn: [],
  };
}

describe('selectFocusRowId', () => {
  it('prefers the task waiting on the operator over one that is running', () => {
    const rows = [row('a', 'succeeded'), row('b', 'running'), row('c', 'paused')];
    expect(selectFocusRowId(rows, false)).toBe('c');
  });

  it('picks the running task while nothing is paused', () => {
    const rows = [row('a', 'succeeded'), row('b', 'running'), row('c', 'forward')];
    expect(selectFocusRowId(rows, false)).toBe('b');
  });

  it('picks the next task to start between two tasks of a live run', () => {
    const rows = [row('a', 'succeeded'), row('b', 'skipped'), row('c', 'forward')];
    expect(selectFocusRowId(rows, false)).toBe('c');
  });

  it('picks the first task of a run that has not started', () => {
    expect(selectFocusRowId([row('a', 'forward'), row('b', 'forward')], false)).toBe('a');
  });

  it('picks the failed task of a settled run, not the tasks it never reached', () => {
    const rows = [row('a', 'succeeded'), row('b', 'failed'), row('c', 'cancelled')];
    expect(selectFocusRowId(rows, true)).toBe('b');
  });

  it('picks the last task that ran in a completed run', () => {
    const rows = [row('a', 'succeeded'), row('b', 'succeeded'), row('c', 'skipped')];
    expect(selectFocusRowId(rows, true)).toBe('b');
  });

  it('has nothing to focus in an empty timeline', () => {
    expect(selectFocusRowId([], false)).toBeNull();
  });
});

describe('focus line', () => {
  const VIEWPORT = 400;
  const CONTENT = 1400;

  it('sits on the top edge at the start and the bottom edge at the end', () => {
    expect(focusLineOffset(0, VIEWPORT, CONTENT)).toBe(0);
    expect(focusLineOffset(CONTENT - VIEWPORT, VIEWPORT, CONTENT)).toBe(CONTENT);
  });

  it('is reached by every offset in the content, first and last rows included', () => {
    for (const offset of [0, 30, 700, 1370, CONTENT]) {
      const scrollTop = scrollTopForFocus(offset, VIEWPORT, CONTENT);
      expect(scrollTop).toBeGreaterThanOrEqual(0);
      expect(scrollTop).toBeLessThanOrEqual(CONTENT - VIEWPORT);
      expect(focusLineOffset(scrollTop, VIEWPORT, CONTENT)).toBeCloseTo(offset, 6);
    }
  });

  it('shows the whole of a followed row, wherever it sits in the content', () => {
    const ROW = 110;
    for (const viewport of [240, VIEWPORT]) {
      for (let top = 0; top + ROW <= CONTENT; top += 43) {
        const bottom = top + ROW;
        const scrollTop = scrollTopForFocus(
          focusPointOfSpan(top, bottom, CONTENT),
          viewport,
          CONTENT,
        );
        expect(scrollTop).toBeLessThanOrEqual(top + 1e-6);
        expect(scrollTop + viewport).toBeGreaterThanOrEqual(bottom - 1e-6);
        const line = focusLineOffset(scrollTop, viewport, CONTENT);
        expect(distanceToSpan(line, top, bottom)).toBeLessThan(1e-6);
      }
    }
  });

  it('does not scroll content that fits', () => {
    expect(scrollTopForFocus(120, VIEWPORT, 300)).toBe(0);
    expect(focusLineOffset(0, VIEWPORT, 300)).toBe(0);
  });
});

describe('focusFalloff', () => {
  const VIEWPORT = 400;

  it('leaves a row on or near the focus line at full size', () => {
    expect(focusFalloff(distanceToSpan(100, 80, 140), VIEWPORT)).toBe(0);
    expect(focusFalloff(VIEWPORT * FOCUS_PLATEAU, VIEWPORT)).toBe(0);
  });

  it('grows with distance and stops at one', () => {
    const near = focusFalloff(VIEWPORT * 0.2, VIEWPORT);
    const far = focusFalloff(VIEWPORT * 0.4, VIEWPORT);
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(near);
    expect(focusFalloff(VIEWPORT * FOCUS_REACH, VIEWPORT)).toBe(1);
    expect(focusFalloff(VIEWPORT * 3, VIEWPORT)).toBe(1);
  });
});
