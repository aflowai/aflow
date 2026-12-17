/**
 * `AgentClient.resume` over the sidecar transport: fold the snapshot, then
 * tail the stream from the snapshot's end. Events the session wrote between
 * the snapshot and the subscribe arrive once each, and none the snapshot
 * already folded arrives again.
 */
import { initialRunViewState, type SessionEvent } from '@aflow/run-view';
import type { AgentClientEvent } from '@aflow/schemas';
import { describe, expect, it, vi } from 'vitest';

import { createAgentClient, type Session } from '../client.js';
import { AgentClientError } from '../errors.js';
import { CONFORMANCE_PROMPTS, ScriptedSidecar } from '../testing/scriptedSidecar.js';
import type { AgentTransport, TransportSink } from '../transport.js';

/** The sidecar's transport, recording every durable event its subscriptions deliver. */
function recordingTransport(
  sidecar: ScriptedSidecar,
  hooks: { afterSnapshot?: () => Promise<void> } = {},
) {
  const inner = sidecar.transport();
  const delivered: string[] = [];
  const transport: AgentTransport = {
    ...inner,
    capabilities: inner.capabilities,
    snapshot: async (sessionId, options) => {
      const snapshot = await inner.snapshot(sessionId, options);
      await hooks.afterSnapshot?.();
      return snapshot;
    },
    subscribe: (sessionId, cursor, sink: TransportSink) =>
      inner.subscribe(sessionId, cursor, {
        ...sink,
        event: (event, eventCursor) => {
          delivered.push(event.eventId);
          sink.event(event, eventCursor);
        },
      }),
  };
  return { transport, delivered };
}

function atRest(session: Session): boolean {
  return session.getState().status === 'PAUSED';
}

/** Long enough to cover the realtime client's first reconnect backoff. */
async function waitUntil(condition: () => boolean): Promise<void> {
  await vi.waitFor(
    () => {
      expect(condition()).toBe(true);
    },
    { timeout: 4000 },
  );
}

describe('reattaching with resume', () => {
  it('folds the snapshot, then tails from its end with no gap and no duplicate', async () => {
    const sidecar = new ScriptedSidecar();
    const writer = await createAgentClient({ transport: sidecar.transport() }).start({
      agent: sidecar.agentId,
      text: CONFORMANCE_PROMPTS.reply,
    });
    await waitUntil(() => atRest(writer));

    let snapshotLength = 0;
    const { transport, delivered } = recordingTransport(sidecar, {
      // The session moves on between the snapshot and the subscribe: these
      // events are past the snapshot's end, and only the tail can carry them.
      afterSnapshot: async () => {
        snapshotLength = sidecar.eventsOf(writer.id).length;
        await writer.send({ text: CONFORMANCE_PROMPTS.tool });
        await waitUntil(
          () => atRest(writer) && sidecar.eventsOf(writer.id).length > snapshotLength + 3,
        );
      },
    });

    const reattached = await createAgentClient({ transport }).resume(writer.id);
    const written = sidecar.eventsOf(writer.id).map(({ event }) => event.eventId);
    await waitUntil(() => delivered.length >= written.length - snapshotLength);

    expect(delivered).toEqual(written.slice(snapshotLength));
    expect(reattached.getState()).toEqual(sidecar.foldOf(writer.id));
    writer.detach();
    reattached.detach();
  });

  it('announces what the snapshot holds before the tail adds to it', async () => {
    const sidecar = new ScriptedSidecar();
    const writer = await createAgentClient({ transport: sidecar.transport() }).start({
      agent: sidecar.agentId,
      text: CONFORMANCE_PROMPTS.reply,
    });
    await waitUntil(() => atRest(writer));

    const reattached = await createAgentClient({ transport: sidecar.transport() }).resume(
      writer.id,
    );
    const announced: AgentClientEvent[] = [];
    for await (const event of reattached.events) {
      announced.push(event);
      if (event.type === 'status') break;
    }

    expect(announced.map((e) => e.type)).toEqual(['message.user', 'message.assistant', 'status']);
    const tailCursor = sidecar.eventsOf(writer.id).at(-1)?.cursor;
    expect(announced.every((e) => e.cursor === tailCursor)).toBe(true);
    writer.detach();
    reattached.detach();
  });

  it('resubscribes from its cursor after the socket drops, and folds nothing twice', async () => {
    const sidecar = new ScriptedSidecar();
    const { transport, delivered } = recordingTransport(sidecar);
    const session = await createAgentClient({ transport }).start({
      agent: sidecar.agentId,
      text: CONFORMANCE_PROMPTS.reply,
    });
    await waitUntil(() => atRest(session));

    sidecar.dropConnections();
    await waitUntil(() => sidecar.sockets.size === 1);
    await session.send({ text: CONFORMANCE_PROMPTS.reply });
    await waitUntil(
      () => atRest(session) && delivered.length === sidecar.eventsOf(session.id).length,
    );

    expect(new Set(delivered).size).toBe(delivered.length);
    expect(delivered).toEqual(sidecar.eventsOf(session.id).map(({ event }) => event.eventId));
    session.detach();
  });

  it('refuses a session the sidecar does not know', async () => {
    const sidecar = new ScriptedSidecar();
    const client = createAgentClient({ transport: sidecar.transport() });

    await expect(client.resume('00000000-0000-4000-8000-0000000000ff')).rejects.toMatchObject({
      code: 'session_not_found',
    });
  });
});

describe('a redelivered event', () => {
  it('folds once and derives its client events once', async () => {
    let sink: TransportSink | null = null;
    const transport: AgentTransport = {
      capabilities: new ScriptedSidecar().transport().capabilities,
      start: () => Promise.resolve({ sessionId: 'session-1' }),
      send: () => Promise.resolve(),
      respond: () => Promise.resolve(),
      interrupt: () => Promise.resolve(),
      stop: () => Promise.resolve(),
      snapshot: () => Promise.resolve({ state: initialRunViewState, cursor: null }),
      subscribe: (_sessionId, _cursor, given) => {
        sink = given;
        return () => undefined;
      },
      readPayload: () => Promise.resolve(null),
    };
    const session = await createAgentClient({ transport }).start({ agent: 'agent', text: 'hi' });
    const events: Array<AgentClientEvent | null> = [];
    session.subscribe((event) => events.push(event));

    const started = {
      eventId: 'evt-1',
      eventType: 'SessionStarted',
      sessionId: 'session-1',
      timestamp: '2026-01-01T00:00:00.000Z',
      sequenceNumber: 1,
      eventVersion: 1,
      data: {},
      metadata: { userMessage: 'hi', clientMessageId: 'm-1' },
    } as unknown as SessionEvent;
    sink!.event(started, 'c-1');
    const afterFirst = session.getState();
    sink!.event(started, 'c-1');

    expect(session.getState()).toBe(afterFirst);
    expect(events.filter((e) => e?.type === 'message.user')).toHaveLength(1);
    session.detach();
    await expect(session.send({ text: 'again' })).rejects.toBeInstanceOf(AgentClientError);
  });
});
