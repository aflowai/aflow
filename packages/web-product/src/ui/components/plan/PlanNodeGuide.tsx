'use client';

/**
 * The rail's answers to the operator's two questions about a step: is this
 * mine to act on, and what does each button do. The audience heads the rail,
 * and every action button carries its consequence on a line under its label.
 * The words live in `lib/plan-node-guide.ts`.
 */
import type { ReactNode } from 'react';
import { Column, Text } from '@aflow/design-system';
import {
  PLAN_ACTION_CONSEQUENCE,
  type PlanNodeAction,
  type PlanNodeAudience,
} from '../../lib/plan-node-guide.js';

const consequenceStyle = { maxWidth: '28ch' } as const;

/** A button with the line under it that says what pressing it does. */
export function WithConsequence({
  action,
  children,
}: {
  action: PlanNodeAction;
  children: ReactNode;
}) {
  return (
    <Column gap="xs" align="start">
      {children}
      <Text size="xs" variant="muted" style={consequenceStyle} data-plan-consequence={action}>
        {PLAN_ACTION_CONSEQUENCE[action]}
      </Text>
    </Column>
  );
}

const AUDIENCE_ACCENT: Record<PlanNodeAudience['audience'], string> = {
  needs_you: 'var(--color-warning-default)',
  fyi: 'var(--color-border-default)',
  closed: 'var(--color-border-subtle)',
};

/** Whether the step needs the operator, and if it does, what is asked of them. */
export function PlanAudienceBanner({ audience }: { audience: PlanNodeAudience }) {
  return (
    <Column
      gap="xs"
      role="status"
      data-plan-audience={audience.audience}
      style={{
        borderLeft: `3px solid ${AUDIENCE_ACCENT[audience.audience]}`,
        paddingLeft: 'var(--space-2)',
      }}
    >
      <Text
        size="xs"
        weight="medium"
        tone={audience.audience === 'needs_you' ? 'warning' : undefined}
        data-plan-audience-label
      >
        {audience.label}
      </Text>
      {audience.audience === 'needs_you' ? (
        <>
          <Text size="sm" data-plan-audience-action>
            {audience.action}
          </Text>
          {audience.decision !== undefined && (
            <Text size="sm" weight="medium" data-plan-approve-decision>
              {audience.decision}
            </Text>
          )}
        </>
      ) : (
        <Text size="sm" variant="muted" data-plan-audience-line>
          {audience.line}
        </Text>
      )}
    </Column>
  );
}
