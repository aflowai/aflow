import type { TimelineRow } from './workflowRunSurfaceHelpers.js';

/** Fraction of the viewport height around the focus line that stays at full size. */
export const FOCUS_PLATEAU = 0.08;
/** Fraction of the viewport height at which a row is as far as it gets. Past half, so the rows at the edges of a centred view are still on the slope. */
export const FOCUS_REACH = 0.6;

/**
 * The row the timeline brings into focus: the one waiting on the operator,
 * else the one running, else the next to start, else the last that ran.
 */
export function selectFocusRowId(
  rows: readonly TimelineRow[],
  runTerminal: boolean,
): string | null {
  const firstWithStatus = (status: string) => rows.find((r) => r.task?.status === status)?.taskId;
  const inFlight =
    firstWithStatus('paused') ?? firstWithStatus('running') ?? firstWithStatus('blocked');
  if (inFlight) return inFlight;

  let lastExecuted = -1;
  rows.forEach((row, index) => {
    if (row.task?.status === 'succeeded' || row.task?.status === 'failed') lastExecuted = index;
  });

  if (runTerminal) {
    return firstWithStatus('failed') ?? rows[lastExecuted]?.taskId ?? rows.at(-1)?.taskId ?? null;
  }
  const next = rows
    .slice(lastExecuted + 1)
    .find((r) => r.forward || r.task?.status === 'scheduled');
  return next?.taskId ?? rows[lastExecuted]?.taskId ?? rows[0]?.taskId ?? null;
}

/**
 * Where the focus line sits in content coordinates. It travels the viewport
 * with the scroll — at its top edge when scrolled to the top, at its bottom
 * edge when scrolled to the end — so the first and last rows can reach it,
 * which a line fixed at the centre never lets them do.
 */
export function focusLineOffset(
  scrollTop: number,
  viewportHeight: number,
  contentHeight: number,
): number {
  const maxScroll = contentHeight - viewportHeight;
  if (maxScroll <= 0) return 0;
  const clamped = Math.min(maxScroll, Math.max(0, scrollTop));
  return clamped + viewportHeight * (clamped / maxScroll);
}

/** The scroll position that puts the focus line on `offset` — the inverse of `focusLineOffset`. */
export function scrollTopForFocus(
  offset: number,
  viewportHeight: number,
  contentHeight: number,
): number {
  const maxScroll = contentHeight - viewportHeight;
  if (maxScroll <= 0 || contentHeight <= 0) return 0;
  return Math.min(maxScroll, Math.max(0, (offset * maxScroll) / contentHeight));
}

/**
 * The point of a row to put on the focus line. It slides from the row's top
 * edge for a row at the start of the content to its bottom edge for one at the
 * end, as the line itself slides down the viewport. A row followed by its
 * centre would hang over the viewport's edge near either end.
 */
export function focusPointOfSpan(top: number, bottom: number, contentHeight: number): number {
  const height = bottom - top;
  const travel = contentHeight - height;
  if (travel <= 0) return top;
  return top + height * Math.min(1, Math.max(0, top / travel));
}

/** Distance from a point to a span, zero while the point is inside it. */
export function distanceToSpan(point: number, top: number, bottom: number): number {
  if (point < top) return top - point;
  if (point > bottom) return point - bottom;
  return 0;
}

/** 0 for a row on the focus line, easing to 1 for a row a viewport away. */
export function focusFalloff(distance: number, viewportHeight: number): number {
  if (viewportHeight <= 0) return 0;
  const t = (distance / viewportHeight - FOCUS_PLATEAU) / (FOCUS_REACH - FOCUS_PLATEAU);
  const clamped = Math.min(1, Math.max(0, t));
  return clamped * clamped * (3 - 2 * clamped);
}
