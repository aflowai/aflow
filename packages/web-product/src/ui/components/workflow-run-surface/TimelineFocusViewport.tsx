'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import {
  distanceToSpan,
  focusFalloff,
  focusLineOffset,
  focusPointOfSpan,
  scrollTopForFocus,
} from './timelineFocus.js';

/** Attribute a timeline row carries so the viewport can find it by task id. */
export const FOCUS_ROW_ATTRIBUTE = 'data-focus-row';

const EDGE_FADE_PX = 28;
/** Time constants of the exponential easing, in milliseconds. */
const SCROLL_EASE_MS = 140;
const FALLOFF_EASE_MS = 70;
const SETTLED = 0.002;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

interface TimelineFocusViewportProps {
  /** The row to bring to the focus line whenever it changes. */
  focusRowId: string | null;
  children: ReactNode;
}

interface FocusController {
  follow: (rowId: string | null) => void;
  dispose: () => void;
}

function isTextEntry(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  return (
    element.isContentEditable ||
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.tagName === 'SELECT'
  );
}

/** Layout offset of `element` inside `ancestor`, which transforms do not move. */
function offsetTopWithin(element: HTMLElement, ancestor: HTMLElement): number {
  let top = 0;
  let node: HTMLElement | null = element;
  while (node && node !== ancestor) {
    top += node.offsetTop;
    node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
  }
  return top;
}

function createFocusController(viewport: HTMLElement, content: HTMLElement): FocusController {
  const reducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const shown = new WeakMap<HTMLElement, number>();
  let targetRowId: string | null = null;
  let following = false;
  let jump = true;
  // Sub-pixel scroll position of the follow animation: `scrollTop` rounds, so
  // easing on it stalls once a frame's step drops under a pixel.
  let followPosition: number | null = null;
  let frameId = 0;
  let lastFrameAt = 0;

  const schedule = () => {
    if (frameId === 0) frameId = window.requestAnimationFrame(frame);
  };

  function frame(now: number) {
    frameId = 0;
    const elapsed = lastFrameAt === 0 ? 16 : Math.min(64, now - lastFrameAt);
    lastFrameAt = now;

    const viewportHeight = viewport.clientHeight;
    const contentHeight = viewport.scrollHeight;
    const scrollable = contentHeight - viewportHeight > 1;
    const rows = Array.from(viewport.querySelectorAll<HTMLElement>(`[${FOCUS_ROW_ATTRIBUTE}]`));
    const spans = rows.map((row) => {
      const top = offsetTopWithin(row, viewport);
      return { row, top, bottom: top + row.offsetHeight };
    });

    let animating = false;
    if (following && scrollable) {
      const target = spans.find((s) => s.row.getAttribute(FOCUS_ROW_ATTRIBUTE) === targetRowId);
      if (target) {
        const desired = scrollTopForFocus(
          focusPointOfSpan(target.top, target.bottom, contentHeight),
          viewportHeight,
          contentHeight,
        );
        const from = followPosition ?? viewport.scrollTop;
        if (jump || reducedMotion || Math.abs(desired - from) < 0.5) {
          followPosition = null;
          if (Math.abs(viewport.scrollTop - desired) >= 0.5) viewport.scrollTop = desired;
        } else {
          followPosition = from + (desired - from) * (1 - Math.exp(-elapsed / SCROLL_EASE_MS));
          viewport.scrollTop = followPosition;
          animating = true;
        }
      }
    }
    if (spans.length > 0) jump = false;

    const scrollTop = viewport.scrollTop;
    const focusLine = focusLineOffset(scrollTop, viewportHeight, contentHeight);
    const ease = reducedMotion ? 1 : 1 - Math.exp(-elapsed / FALLOFF_EASE_MS);
    for (const span of spans) {
      const wanted = scrollable
        ? focusFalloff(distanceToSpan(focusLine, span.top, span.bottom), viewportHeight)
        : 0;
      const current = shown.get(span.row) ?? wanted;
      let next = current + (wanted - current) * ease;
      if (Math.abs(wanted - next) < SETTLED) next = wanted;
      else animating = true;
      if (next !== current || !shown.has(span.row)) {
        shown.set(span.row, next);
        if (next === 0) span.row.style.removeProperty('--focus-far');
        else span.row.style.setProperty('--focus-far', next.toFixed(3));
      }
    }

    const maxScroll = Math.max(0, contentHeight - viewportHeight);
    viewport.style.setProperty('--fade-top', `${String(Math.min(EDGE_FADE_PX, scrollTop))}px`);
    viewport.style.setProperty(
      '--fade-bottom',
      `${String(Math.min(EDGE_FADE_PX, Math.max(0, maxScroll - scrollTop)))}px`,
    );
    if (scrollable) {
      viewport.dataset['scrollable'] = 'true';
      viewport.tabIndex = 0;
    } else {
      delete viewport.dataset['scrollable'];
      viewport.removeAttribute('tabindex');
    }

    if (animating) schedule();
    else lastFrameAt = 0;
  }

  const release = () => {
    following = false;
    followPosition = null;
  };
  const onPointerDown = (event: PointerEvent) => {
    // The scrollbar is the one part of the viewport that is not a child of it.
    if (event.target === viewport) release();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (SCROLL_KEYS.has(event.key) && !isTextEntry(document.activeElement)) release();
  };

  viewport.addEventListener('scroll', schedule, { passive: true });
  viewport.addEventListener('wheel', release, { passive: true });
  viewport.addEventListener('touchmove', release, { passive: true });
  viewport.addEventListener('pointerdown', onPointerDown);
  viewport.addEventListener('keydown', onKeyDown);
  const observer = new ResizeObserver(schedule);
  observer.observe(viewport);
  observer.observe(content);

  return {
    follow(rowId) {
      targetRowId = rowId;
      // A task change must not scroll the form the operator is typing in.
      if (
        rowId !== null &&
        !(viewport.contains(document.activeElement) && isTextEntry(document.activeElement))
      ) {
        following = true;
        followPosition = null;
      }
      schedule();
    },
    dispose() {
      if (frameId !== 0) window.cancelAnimationFrame(frameId);
      observer.disconnect();
      viewport.removeEventListener('scroll', schedule);
      viewport.removeEventListener('wheel', release);
      viewport.removeEventListener('touchmove', release);
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('keydown', onKeyDown);
    },
  };
}

/**
 * Holds a long timeline to a maximum height and scrolls it. Rows shrink and
 * dim with their distance from a focus line that follows the scroll, and the
 * viewport brings `focusRowId` to that line whenever it changes. Scrolling by
 * hand releases the row until the next change.
 */
export function TimelineFocusViewport({ focusRowId, children }: TimelineFocusViewportProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<FocusController | null>(null);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return undefined;
    const controller = createFocusController(viewport, content);
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    controllerRef.current?.follow(focusRowId);
  }, [focusRowId]);

  return (
    <div
      ref={viewportRef}
      className="workflow-run-surface__viewport"
      role="group"
      aria-label="Run tasks"
    >
      <div ref={contentRef} className="workflow-run-surface__viewport-content">
        {children}
      </div>
    </div>
  );
}
