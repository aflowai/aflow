import type { Redis } from 'ioredis';
import type { ApiSessionEvent, ReconcileReason, SessionId, TenantId } from '@aflow/schemas';
import type { Database } from '@aflow/database';
import { createSessionEventPages, type SessionEventPages } from '@aflow/cybernetic-runtime';
import type { PubSubSubscriber } from './pubsub.js';
import { subscribeSessionWakeup } from './sessionWakeup.js';
import { createLiveDeltaReader, type LiveDeltaFrame } from './sessionLiveDeltas.js';

export interface SessionTailDeps {
  db: Database;
  redis: Redis | null;
  /**
   * Pub/Sub source for wakeups. `live` has no other trigger — there is no
   * safety poll behind it — so with `null` it drains once and then waits for
   * its abort signal. Only reachable when Redis itself is absent, where the
   * feature is inert anyway.
   */
  pubsubSubscriber: PubSubSubscriber | null;
}

export interface LiveTailOptions {
  /** Required — the position to resume from. Use `tailCursor` from the session
   *  snapshot, or the position a `tailBefore` page reports. */
  cursor: string;
  /** Stop iterating when this signal fires. */
  signal: AbortSignal;
  /** Bound per-wakeup work. Default 200. */
  perWakeupLimit?: number;
  /**
   * Events the caller already delivered before this tail started — the mount
   * page, and the catch-up burst behind it. The live reader observes them, so a
   * step that was already running when the reader arrived is one it knows to
   * read; without them a mid-run joiner waits for the next durable event before
   * anything it missed can reach it.
   */
  seedEvents?: readonly ApiSessionEvent[];
}

/**
 * One item on the live subscription. Durable events and live frames share the
 * subscription and the loop so they share one ordering decision: within a
 * wakeup the loop drains durable events before reading the live buffer, so a
 * step's terminal `event` is always emitted before — never after — any
 * `live_delta` for that step. The two are distinguished by `kind`, not by
 * transport.
 */
export type LiveTailItem =
  | { kind: 'event'; event: ApiSessionEvent; cursor: string }
  | { kind: 'live_delta'; frame: LiveDeltaFrame };

/** The session's pages, and the live subscription that follows them. */
export interface SessionTailService extends SessionEventPages {
  live(
    tenantId: TenantId,
    sessionId: SessionId,
    opts: LiveTailOptions,
  ): AsyncIterable<LiveTailItem>;
}

export function createSessionTailService(deps: SessionTailDeps): SessionTailService {
  const { db, redis, pubsubSubscriber } = deps;
  const pages = createSessionEventPages({ db, redis });

  async function* live(
    tenantId: TenantId,
    sessionId: SessionId,
    opts: LiveTailOptions,
  ): AsyncIterable<LiveTailItem> {
    const { signal } = opts;
    const perWakeupLimit = opts.perWakeupLimit ?? 200;
    let cursor = opts.cursor;

    // The live buffer rides this same subscription rather than a second one:
    // the reader is fed each durable event as it drains, and read after, so the
    // terminal event orders ahead of any late live frame for the same step.
    const liveReader = redis ? createLiveDeltaReader(redis, tenantId, sessionId) : null;
    for (const seeded of opts.seedEvents ?? []) liveReader?.observe(seeded);

    const wakeupSource = await subscribeSessionWakeup({
      pubsubSubscriber,
      tenantId,
      sessionId,
      signal,
    });

    async function* drainDurable(): AsyncGenerator<LiveTailItem> {
      while (!signal.aborted) {
        const result = await pages.tailAfter(tenantId, sessionId, cursor, {
          limit: perWakeupLimit,
        });
        if (result.kind === 'reconcile_required') {
          throw new SessionTailReconcileError(result.reason, result.cursor);
        }
        for (const [i, event] of result.events.entries()) {
          if (signal.aborted) return;
          liveReader?.observe(event);
          yield { kind: 'event', event, cursor: result.eventCursors[i] ?? result.nextCursor };
        }
        // Advance by what the reader positioned us at, never by the last
        // event's id: an event id is not a position, and deriving one from it
        // is what forced the whole-stream scan this reader exists to remove.
        cursor = result.nextCursor;
        if (!result.hasMore) break;
      }
    }

    async function* readLive(): AsyncGenerator<LiveTailItem> {
      if (!liveReader) return;
      for (const frame of await liveReader.read(signal)) {
        if (signal.aborted) return;
        yield { kind: 'live_delta', frame };
      }
    }

    try {
      // Initial drain — durable first, then the in-flight step's partial so a
      // mid-step joiner sees the text already streamed.
      yield* drainDurable();
      yield* readLive();

      // Wakeup loop. A live-delta flush wakes us to re-read the cheap buffer
      // but does NOT drain the durable stream; a durable notification — an
      // append, or a Pub/Sub reconnect — does both.
      while (!signal.aborted) {
        const signalKind = await wakeupSource.next();
        if (signalKind === 'abort' || signal.aborted) return;
        if (signalKind.durable) yield* drainDurable();
        // After the drain, so a terminal update in the same burst is observed
        // before a wake that still names its step.
        if (signalKind.taskSteps) liveReader?.track(signalKind.taskSteps);
        yield* readLive();
      }
    } finally {
      await wakeupSource.close();
    }
  }

  return { ...pages, live };
}

export class SessionTailReconcileError extends Error {
  constructor(
    readonly reason: ReconcileReason,
    readonly cursor?: string,
  ) {
    super(`SessionTail reconcile required: ${reason}`);
    this.name = 'SessionTailReconcileError';
  }
}
