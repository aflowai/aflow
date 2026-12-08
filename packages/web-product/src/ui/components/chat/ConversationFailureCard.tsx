'use client';

import Link from 'next/link';
import { Button, Icon, Text } from '@aflow/design-system';
import { endReasonSentence } from '@aflow/schemas';
import type { ConversationFailure } from './conversationFailure.js';

export interface ConversationFailureCardProps {
  failure: ConversationFailure;
  /** Where the conversation that continues this one opens. Shown only when one exists. */
  successorHref?: string | undefined;
  /** Starts a fresh conversation with this one's context waiting in its composer. */
  onStartFresh: () => void;
  /** Runs this conversation again. Offered only when the failure is retryable. */
  onRetry?: (() => void) | undefined;
  onInspect: () => void;
}

/**
 * The end of a conversation that failed: that it stopped, why, and what to do.
 *
 * It takes the place of the activity row, so a failed conversation never ends
 * on "Working…". It acts only when the operator presses something. A failure
 * that would repeat itself offers no Retry, so it cannot invite the same
 * failing write again.
 */
export function ConversationFailureCard({
  failure,
  successorHref,
  onStartFresh,
  onRetry,
  onInspect,
}: ConversationFailureCardProps) {
  const showRetry = failure.retryable && onRetry !== undefined;
  const successor = failure.successorSessionId !== null && successorHref !== undefined;
  let nextAct: string;
  if (successor) {
    nextAct = 'This work continues in a newer conversation.';
  } else if (showRetry) {
    nextAct = "Retry from where it stopped, or start a fresh conversation with this one's context.";
  } else {
    nextAct =
      "A retry would repeat what stopped it. Start a fresh conversation with this one's context.";
  }

  return (
    <div
      role="status"
      data-conversation-failure
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-2)',
        margin: 'var(--space-3) var(--space-5)',
        padding: 'var(--space-4)',
        borderRadius: 'var(--radius-xl)',
        border: '1px solid color-mix(in srgb, var(--color-danger-default) 40%, transparent)',
        backgroundColor: 'var(--color-accent-bg)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <img src="/frog.svg" alt="" style={{ width: 36, height: 30, opacity: 0.9 }} />
        <Text size="sm" style={{ fontWeight: 600, wordBreak: 'break-word' }}>
          Stopped: {endReasonSentence(failure.reason)}
        </Text>
      </div>
      {failure.stepName && (
        <Text size="xs" variant="muted">
          Step: {failure.stepName}
        </Text>
      )}
      <Text size="sm" variant="muted">
        {nextAct}
      </Text>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 'var(--space-2)',
          marginTop: 'var(--space-1)',
        }}
      >
        {successor ? (
          <Link href={successorHref} style={{ color: 'var(--color-link)' }}>
            <Text size="sm">Open the newer conversation</Text>
          </Link>
        ) : (
          <Button
            variant={showRetry ? 'secondary' : 'primary'}
            size="sm"
            leftIcon={<Icon name="plus" size="sm" />}
            onClick={onStartFresh}
          >
            Start fresh with this context
          </Button>
        )}
        {showRetry && (
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Icon name="undo" size="sm" />}
            onClick={onRetry}
          >
            Retry
          </Button>
        )}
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
