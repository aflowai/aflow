'use client';

import { Button, Icon } from '@aflow/design-system';

interface RunCompletionBannerProps {
  onStartNewRun: () => void;
  onInspect: () => void;
}

/**
 * What a conversation offers once it has come to rest without failing. A
 * failed one ends on `ConversationFailureCard` in the transcript instead.
 */
export function RunCompletionBanner({ onStartNewRun, onInspect }: RunCompletionBannerProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 'var(--space-3)',
        padding: 'var(--space-4) var(--space-5)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <Button variant="secondary" size="sm" onClick={onStartNewRun}>
          New run
        </Button>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={<Icon name="info" size="sm" />}
          onClick={onInspect}
        >
          Inspect
        </Button>
      </div>
    </div>
  );
}
