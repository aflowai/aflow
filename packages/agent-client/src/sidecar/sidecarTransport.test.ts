/**
 * `TransportSink.error` means the subscription has stopped retrying. The
 * broker retries a refused subscribe with backoff and reconnects after a
 * reconcile, so neither reaches the sink until the broker gives up.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONFORMANCE_PROMPTS, ScriptedSidecar } from '../testing/scriptedSidecar.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('the sidecar transport sends host context', () => {
  it('in the resume body beside the message, and never inside its text', async () => {
    const sidecar = new ScriptedSidecar();
    const transport = sidecar.transport();
    const { sessionId } = await transport.start({
      agent: sidecar.agentId,
      text: CONFORMANCE_PROMPTS.reply,
    });
    const hostContext = { view: { mode: 'plan', level: 2 }, selection: ['wall-17'] };
    await vi.waitFor(() => {
      expect(sidecar.foldOf(sessionId).requiredInput?.stepExecutionId).toBeTruthy();
    });
    const stepExecutionId = sidecar.foldOf(sessionId).requiredInput!.stepExecutionId;

    await transport.send(sessionId, { stepExecutionId, text: 'Move it.', hostContext });

    const resume = sidecar.requests.find((r) => r.path.endsWith('/resume'));
    expect(resume?.body).toEqual({
      stepExecutionId,
      input: { input: 'Move it.' },
      hostContext,
    });
  });
});

describe('the sidecar transport sends the chat', () => {
  it('in the start body and the resume body, and the session refuses another chat or none', async () => {
    const sidecar = new ScriptedSidecar();
    const transport = sidecar.transport();
    const { sessionId } = await transport.start({
      agent: sidecar.agentId,
      text: CONFORMANCE_PROMPTS.reply,
      chatId: 'chat-a',
    });
    expect(sidecar.requests.find((r) => r.path === '/v1/sessions')?.body).toMatchObject({
      chatId: 'chat-a',
    });
    await vi.waitFor(() => {
      expect(sidecar.foldOf(sessionId).requiredInput?.stepExecutionId).toBeTruthy();
    });
    const stepExecutionId = sidecar.foldOf(sessionId).requiredInput!.stepExecutionId;

    await expect(
      transport.send(sessionId, { stepExecutionId, text: 'Hello.', chatId: 'chat-b' }),
    ).rejects.toMatchObject({ code: 'chat_mismatch', status: 409 });
    await expect(
      transport.send(sessionId, { stepExecutionId, text: 'Hello.' }),
    ).rejects.toMatchObject({ code: 'chat_mismatch', status: 409 });

    await transport.send(sessionId, { stepExecutionId, text: 'Hello.', chatId: 'chat-a' });
    const resumes = sidecar.requests.filter((r) => r.path.endsWith('/resume'));
    expect(resumes.map((r) => (r.body as { chatId?: string }).chatId)).toEqual([
      'chat-b',
      undefined,
      'chat-a',
    ]);
  });

  it('with an answer to an approval, and maps a refusal to chat_mismatch', async () => {
    const sidecar = new ScriptedSidecar();
    const transport = sidecar.transport();
    const { sessionId } = await transport.start({
      agent: sidecar.agentId,
      text: CONFORMANCE_PROMPTS.approval,
      chatId: 'chat-b',
    });
    await vi.waitFor(() => {
      expect(sidecar.foldOf(sessionId).requiredInput?.stepExecutionId).toBeTruthy();
    });
    const approval = {
      approvalId: sidecar.foldOf(sessionId).requiredInput!.stepExecutionId,
      kind: 'human_approval' as const,
      stepExecutionId: sidecar.foldOf(sessionId).requiredInput!.stepExecutionId,
    };

    await expect(
      transport.respond(sessionId, approval, { decision: 'approved' }, { chatId: 'chat-a' }),
    ).rejects.toMatchObject({ code: 'chat_mismatch', status: 409 });
    await expect(
      transport.respond(sessionId, approval, { decision: 'approved' }),
    ).rejects.toMatchObject({ code: 'chat_mismatch', status: 409 });

    await transport.respond(sessionId, approval, { decision: 'approved' }, { chatId: 'chat-b' });
    const answers = sidecar.requests.filter((r) => r.path.endsWith('/resume'));
    expect(answers.map((r) => (r.body as { chatId?: string }).chatId)).toEqual([
      'chat-a',
      undefined,
      'chat-b',
    ]);
  });
});

describe('the sidecar transport reports a stream error', () => {
  it('once, when the broker gives up, and not for the retries before it', async () => {
    vi.useFakeTimers();
    const sidecar = new ScriptedSidecar();
    const errors: Error[] = [];
    const unsubscribe = sidecar
      .transport()
      .subscribe('00000000-0000-4000-8000-0000000000ff', null, {
        event: () => {},
        delta: () => {},
        error: (error) => errors.push(error),
      });

    // The first retries back off by a second, then two, then four.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(errors).toEqual([]);

    await vi.advanceTimersByTimeAsync(300_000);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('subscribe_denied');
    unsubscribe();
  });

  it('not at all for a reconcile, after which the broker resubscribes from the start', async () => {
    const sidecar = new ScriptedSidecar();
    const transport = sidecar.transport();
    const { sessionId } = await transport.start({
      agent: sidecar.agentId,
      text: CONFORMANCE_PROMPTS.reply,
    });
    await vi.waitFor(() => {
      expect(sidecar.eventsOf(sessionId).length).toBeGreaterThan(3);
    });

    const errors: Error[] = [];
    const delivered: string[] = [];
    const unsubscribe = transport.subscribe(sessionId, 'a-cursor-the-gateway-never-wrote', {
      event: (event) => delivered.push(event.eventId),
      delta: () => {},
      error: (error) => errors.push(error),
    });

    await vi.waitFor(
      () => {
        expect(delivered).toEqual(sidecar.eventsOf(sessionId).map(({ event }) => event.eventId));
      },
      { timeout: 4000 },
    );
    expect(errors).toEqual([]);
    unsubscribe();
  });
});
