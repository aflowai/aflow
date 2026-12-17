/**
 * Tests for `normalizeFireworksError` — pin abort classification. SDK aborts
 * (APIUserAbortError) extend APIError, so without an early abort branch they
 * fall into the status-based tail as a terminal provider error.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import OpenAI from 'openai';
import { z } from 'zod';
import type { SessionId, StepExecutionId, TenantId } from '@aflow/schemas';
import { createFireworksAdapter, normalizeFireworksError, toOpenAIMessage } from './fireworks.js';

describe('Fireworks session affinity (Plan 352 S1)', () => {
  const MODEL = 'accounts/fireworks/models/glm-5p2';
  const request = {
    model: MODEL,
    messages: [{ role: 'user' as const, content: 'hello' }],
    tenantId: 'tenant' as TenantId,
    runId: 'conversation-ef589e68' as SessionId,
    stepExecutionId: 'step' as StepExecutionId,
  };

  const completion = {
    id: 'cmpl-1',
    object: 'chat.completion',
    created: 0,
    model: MODEL,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: '{"ok":true}' },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  };

  const streamBody =
    `data: ${JSON.stringify({
      id: 'cmpl-1',
      object: 'chat.completion.chunk',
      created: 0,
      model: MODEL,
      choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }],
    })}\n\n` + 'data: [DONE]\n\n';

  function stubFetch(body: string, contentType: string) {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(body, { status: 200, headers: { 'content-type': contentType } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function sentAffinity(fetchMock: ReturnType<typeof stubFetch>): string | null {
    const init = fetchMock.mock.calls[0]?.[1];
    return new Headers(init?.headers).get('x-session-affinity');
  }

  function sentCacheKey(fetchMock: ReturnType<typeof stubFetch>): unknown {
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== 'string') throw new Error('expected a JSON string body');
    return (JSON.parse(body) as { prompt_cache_key?: unknown }).prompt_cache_key;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keys generateText to the conversation', async () => {
    const fetchMock = stubFetch(JSON.stringify(completion), 'application/json');
    const adapter = createFireworksAdapter({ apiKey: 'not-a-real-key', maxRetries: 0 });
    await adapter.generateText(request);
    expect(sentAffinity(fetchMock)).toBe('conversation-ef589e68');
    expect(sentCacheKey(fetchMock)).toBe(request.runId);
  });

  it('keys generateJson to the conversation', async () => {
    const fetchMock = stubFetch(JSON.stringify(completion), 'application/json');
    const adapter = createFireworksAdapter({ apiKey: 'not-a-real-key', maxRetries: 0 });
    await adapter.generateJson({ ...request, schema: z.object({ ok: z.boolean() }) });
    expect(sentAffinity(fetchMock)).toBe('conversation-ef589e68');
    expect(sentCacheKey(fetchMock)).toBe(request.runId);
  });

  it('keys a streamed turn to the conversation', async () => {
    const fetchMock = stubFetch(streamBody, 'text/event-stream');
    const adapter = createFireworksAdapter({ apiKey: 'not-a-real-key', maxRetries: 0 });
    const { stream, response } = adapter.generateTextStream(request);
    for await (const _chunk of stream) {
      // drain
    }
    await response;
    expect(sentAffinity(fetchMock)).toBe('conversation-ef589e68');
    expect(sentCacheKey(fetchMock)).toBe(request.runId);
  });
});

describe('normalizeFireworksError', () => {
  it('classifies SDK APIUserAbortError as retryable timeout with diagnostics', () => {
    const normalized = normalizeFireworksError(new OpenAI.APIUserAbortError(), {
      model: 'accounts/fireworks/models/kimi-k3',
      startMs: Date.now(),
    });
    expect(normalized.code).toBe('timeout');
    expect(normalized.retryable).toBe(true);
    expect(normalized.message).toContain('Fireworks request aborted');
    expect(normalized.message).toContain('sdkErrorClass=APIUserAbortError');
    expect(normalized.message).toContain('model=accounts/fireworks/models/kimi-k3');
  });

  it('reports a platform timeout when the signal carries the executor marker', () => {
    const controller = new AbortController();
    controller.abort({ marker: 'phoenix.executor.timeout', timeoutMs: 30_000 });
    const normalized = normalizeFireworksError(new OpenAI.APIUserAbortError(), {
      model: 'accounts/fireworks/models/kimi-k3',
      signal: controller.signal,
    });
    expect(normalized.code).toBe('timeout');
    expect(normalized.retryable).toBe(true);
    expect(normalized.message).toContain('Platform timeout exceeded after 30000ms');
    expect(normalized.message).toContain('sdkErrorClass=APIUserAbortError');
  });

  it('classifies fetch AbortError as retryable timeout', () => {
    const err = new Error('This operation was aborted');
    err.name = 'AbortError';
    const normalized = normalizeFireworksError(err);
    expect(normalized.code).toBe('timeout');
    expect(normalized.retryable).toBe(true);
  });

  it('keeps status-based classification for HTTP errors that mention abort', () => {
    const message = 'request aborted by upstream policy';
    const apiError = new OpenAI.APIError(400, { message }, message, undefined);
    const normalized = normalizeFireworksError(apiError);
    expect(normalized.code).toBe('invalid_request');
    expect(normalized.retryable).toBe(false);
  });

  it('marks connection timeouts as retryable timeout', () => {
    const normalized = normalizeFireworksError(new OpenAI.APIConnectionTimeoutError());
    expect(normalized.code).toBe('timeout');
    expect(normalized.retryable).toBe(true);
  });
});

describe('toOpenAIMessage — reasoning_content continuity replay (Plan 259)', () => {
  it('replays reasoning_content on the assistant message when captured for fireworks', () => {
    const msg = toOpenAIMessage({
      role: 'assistant',
      content: 'answer',
      toolCalls: [{ id: 'a_0', type: 'function', function: { name: 'q', arguments: '{}' } }],
      providerReasoning: {
        provider: 'fireworks',
        model: 'glm-5.2',
        blocks: [{ reasoning_content: 'step-by-step reasoning' }],
      },
    }) as Record<string, unknown>;
    expect(msg['reasoning_content']).toBe('step-by-step reasoning');
    expect(msg['role']).toBe('assistant');
  });

  it('omits reasoning_content when there is no captured reasoning', () => {
    const msg = toOpenAIMessage({
      role: 'assistant',
      content: 'answer',
    }) as Record<string, unknown>;
    expect('reasoning_content' in msg).toBe(false);
  });

  it('never replays another provider’s reasoning', () => {
    const msg = toOpenAIMessage({
      role: 'assistant',
      content: 'answer',
      providerReasoning: {
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        blocks: [{ type: 'thinking', thinking: 'x', signature: 's' }],
      },
    }) as Record<string, unknown>;
    expect('reasoning_content' in msg).toBe(false);
  });
});
