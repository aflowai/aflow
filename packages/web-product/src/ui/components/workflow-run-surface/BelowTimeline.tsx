'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** Custom property on the card that carries the height of everything under the timeline. */
export const BELOW_TIMELINE_HEIGHT_PROPERTY = '--below-timeline-height';

/**
 * Wraps what the card shows under its timeline — the run output and the
 * controls — and reports its height to the card. The timeline viewport takes
 * that height out of its own maximum, so a tall output shortens the timeline
 * instead of pushing the focused task off the screen.
 */
export function BelowTimeline({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    const card = element?.closest<HTMLElement>('.workflow-run-surface');
    if (!element || !card) return undefined;
    const report = () => {
      card.style.setProperty(
        BELOW_TIMELINE_HEIGHT_PROPERTY,
        `${String(element.getBoundingClientRect().height)}px`,
      );
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => {
      observer.disconnect();
      card.style.removeProperty(BELOW_TIMELINE_HEIGHT_PROPERTY);
    };
  }, []);

  return (
    <div ref={ref} className="workflow-run-surface__below-timeline">
      {children}
    </div>
  );
}
