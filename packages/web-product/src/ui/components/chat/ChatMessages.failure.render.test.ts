/**
 * @vitest-environment jsdom
 */
/**
 * A conversation that failed ends on a card saying that it stopped, why, and
 * what to do next. It never ends on "Working…", which reads the same as a long
 * turn. A running conversation keeps its activity row unchanged.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialRunViewState, type RunViewState } from '@aflow/run-view';
import type { Message } from '../../lib/types.js';

vi.mock('../providers.js', () => ({
  useApi: () => ({
    apiUrl: 'http://api',
    headers: () => ({}),
    authFetch: () => Promise.resolve(new Response()),
    blockedSession: null,
  }),
  useSpace: () => ({ activeSpaceId: 'space-1', activeSpace: { id: 'space-1', slug: 'main' } }),
  useViewedSpaceId: () => 'space-1',
}));
vi.mock('../../hooks/useApiQuery.js', () => ({
  useApiQuery: () => ({ data: undefined, error: null, isError: false, isSuccess: false }),
}));
vi.mock('../content-renderer.js', () => ({
  ContentRenderer: ({ content }: { content: string }) => content,
}));

const { ChatMessages } = await import('./ChatMessages.js');
const { conversationFailureOf } = await import('./conversationFailure.js');

const SESSION = 'd91b04ca-0000-4000-8000-000000000001';
const SUCCESSOR = 'e02c15db-0000-4000-8000-000000000002';

const messages: Message[] = [
  { id: 'u1', role: 'user', content: 'Rebalance the book.', timestamp: '2026-12-08T14:20:00Z' },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Retrying the write.',
    timestamp: '2026-12-08T14:27:00Z',
  },
];

const loopFailed: RunViewState = {
  ...initialRunViewState,
  status: 'FAILED',
  messages,
  errorMessage: 'The assistant attempted the same action 5 times in a row without progress.',
  errorDetail: {
    errorCode: 'AGENT_LOOP_DETECTED',
    retryable: false,
    failureDetails: { rule: 'identical_call', count: 5 },
  },
};

const toolLimitFailed: RunViewState = {
  ...initialRunViewState,
  status: 'FAILED',
  messages,
  errorMessage: 'Tool(s) "write" have exceeded the failure limit.',
  errorDetail: { errorCode: 'TOOL_FAILURE_LIMIT', retryable: false },
};

const providerFailed: RunViewState = {
  ...initialRunViewState,
  status: 'FAILED',
  messages,
  errorMessage: 'The provider timed out. Try again later.',
  errorDetail: { errorCode: 'STEP_FAILED', stepName: 'Draft reply' },
};

const persistFailed: RunViewState = {
  ...initialRunViewState,
  status: 'FAILED',
  messages,
  errorMessage: 'This run failed due to an internal platform error. The failure has been logged.',
  errorDetail: { errorCode: 'OUTPUT_CONTRACT_RETRY_PERSIST_FAILED', retryable: false },
};

let container: HTMLDivElement;
let root: Root;
const acts = { startFresh: vi.fn(), retry: vi.fn(), inspect: vi.fn() };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

function show(runStatus: string, state: RunViewState | null): void {
  act(() => {
    root.render(
      createElement(ChatMessages, {
        items: messages.map((message) => ({ kind: 'message' as const, message })),
        runStatus,
        activity: null,
        requiredInput: null,
        sessionId: SESSION,
        failure: state
          ? {
              failure: conversationFailureOf(SESSION, state),
              ...(state.successorSessionId
                ? { successorHref: `/chat?session=${state.successorSessionId}` }
                : {}),
              onStartFresh: acts.startFresh,
              onRetry: acts.retry,
              onInspect: acts.inspect,
            }
          : null,
      }),
    );
  });
}

function card(): HTMLElement | null {
  return container.querySelector('[data-conversation-failure]');
}

function buttons(): string[] {
  return Array.from(card()?.querySelectorAll('button') ?? []).map((b) => b.textContent.trim());
}

describe('ChatMessages for a failed conversation', () => {
  it('says it stopped, with the reason and the next act, and not "Working…"', () => {
    show('FAILED', toolLimitFailed);

    expect(container.textContent).not.toContain('Working…');
    expect(card()?.textContent).toContain('Stopped: a tool it called kept failing.');
    expect(card()?.textContent).toContain("Start a fresh conversation with this one's context.");
  });

  it('offers retry after a loop stop, because the retry restarts the loop window', () => {
    show('FAILED', loopFailed);

    expect(card()?.textContent).toContain('Stopped: it repeated the same action five times.');
    expect(buttons()).toEqual(['Start fresh with this context', 'Retry', 'Inspect']);
  });

  it('offers only the fresh conversation where the failure is not retryable', () => {
    show('FAILED', toolLimitFailed);

    expect(buttons()).toEqual(['Start fresh with this context', 'Inspect']);
    const startFresh = Array.from(card()?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent.includes('Start fresh'),
    );
    act(() => {
      startFresh?.click();
    });
    expect(acts.startFresh).toHaveBeenCalledTimes(1);
    expect(acts.retry).not.toHaveBeenCalled();
  });

  it('offers retry beside the fresh conversation where the failure is retryable', () => {
    show('FAILED', providerFailed);

    expect(card()?.textContent).toContain('Stopped: the provider timed out. Try again later.');
    expect(card()?.textContent).toContain('Step: Draft reply');
    expect(buttons()).toEqual(['Start fresh with this context', 'Retry', 'Inspect']);
  });

  it('offers retry for a failure stored as not retryable that a retry can clear', () => {
    show('FAILED', persistFailed);

    expect(buttons()).toEqual(['Start fresh with this context', 'Retry', 'Inspect']);
  });

  it('links to the conversation that continues it once one exists', () => {
    show('FAILED', { ...toolLimitFailed, successorSessionId: SUCCESSOR });

    const link = card()?.querySelector('a');
    expect(link?.getAttribute('href')).toBe(`/chat?session=${SUCCESSOR}`);
    expect(link?.textContent).toBe('Open the newer conversation');
    expect(card()?.textContent).toContain('This work continues in a newer conversation.');
    expect(buttons()).toEqual(['Inspect']);
  });
});

describe('ChatMessages for a running conversation', () => {
  it('keeps the in-progress row and shows no failure card', () => {
    show('RUNNING', null);

    expect(card()).toBeNull();
    const row = Array.from(container.querySelectorAll('[aria-hidden]')).find((el) =>
      el.textContent.includes('Working…'),
    );
    expect(row?.getAttribute('aria-hidden')).toBe('false');
  });
});
