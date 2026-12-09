/**
 * P0 of docs/dev/slack-thread-routing.md: three answers measured against the
 * operator's own Slack workspace and stack, before any owner stamp is built on.
 *
 * 1. `conversations.replies` with `include_all_metadata` reads back the
 *    metadata of a bot message in a direct message channel.
 * 2. The same read names the author of a message the operator wrote.
 * 3. A custom agent started in mode `api` through `targetRef` pauses with
 *    `agentResponse` or a `chatInput` request.
 *
 * It calls the client methods P1 builds on, so the answer is about that code.
 * It reads the app's store and never writes it, because the store has one
 * writer, the running app.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { z } from 'zod';

import type { AflowApi, ConversationEvent } from './aflowApi.js';
import { ownerStampMetadata, readOwnerStamp } from './ownerStamp.js';
import type { SlackClient } from './slack.js';

/** `unmeasured` when the measurement could not run, `error` when it ran and failed. */
export type MeasuredAnswer = 'yes' | 'no' | 'error' | 'unmeasured';

export interface MeasuredItem {
  answer: MeasuredAnswer;
  detail: string;
}

export interface P0Record {
  measuredAt: string;
  stampReadsBack: MeasuredItem;
  authorNamed: MeasuredItem;
  customAgentAnswers: MeasuredItem;
}

/** A message the operator wrote in the bot's direct message channel. */
export interface OperatorMessage {
  channel: string;
  ts: string;
}

export interface MeasureDeps {
  slack: SlackClient;
  api: AflowApi;
  /** The linked operator's Slack user. */
  slackUserId: string;
  operatorMessage?: OperatorMessage;
  /** The custom agent item 3 starts, named by slug in a space named by slug. */
  agent?: { spaceSlug: string; agentSlug: string };
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** How long item 3 waits for the agent's first pause or end. */
  agentWaitMs: number;
  pollMs: number;
}

/**
 * A space id no space carries. The running app reads no stamp yet, so a reply
 * under the measurement's post goes to the channel's current space today.
 */
export const MEASURE_SPACE_ID = 'p0-measurement';

export const MEASURE_POST_TEXT =
  'Aflow P0 measurement: the channel app reads back the owner stamp on this message. Nothing waits on it.';

export const MEASURE_AGENT_TEXT =
  'Aflow P0 measurement: answer with one short sentence, so the channel app can see how you answer.';

const PAUSE_OR_END: ReadonlySet<string> = new Set([
  'SessionPaused',
  'SessionCompleted',
  'SessionFailed',
  'SessionCancelled',
]);

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function measureStamp(deps: MeasureDeps): Promise<MeasuredItem> {
  const runId = `p0-${randomUUID()}`;
  try {
    const channel = await deps.slack.openDirectMessage(deps.slackUserId);
    const posted = await deps.slack.postMessage(channel, MEASURE_POST_TEXT, {
      metadata: ownerStampMetadata({ spaceId: MEASURE_SPACE_ID, runId }),
    });
    const parent = await deps.slack.parentOf(posted.channel, posted.ts);
    if (parent === undefined) {
      return { answer: 'no', detail: `conversations.replies returned no message at ${posted.ts}.` };
    }
    const stamp = readOwnerStamp(parent.metadata);
    if (stamp?.spaceId === MEASURE_SPACE_ID && stamp.runId === runId) {
      return {
        answer: 'yes',
        detail: `The stamp on ${posted.ts} in ${posted.channel} read back whole.`,
      };
    }
    return {
      answer: 'no',
      detail:
        parent.metadata === undefined
          ? `conversations.replies returned ${posted.ts} with no metadata.`
          : `conversations.replies returned other metadata: ${JSON.stringify(parent.metadata)}.`,
    };
  } catch (error) {
    return { answer: 'error', detail: failure(error) };
  }
}

async function measureAuthor(deps: MeasureDeps): Promise<MeasuredItem> {
  const message = deps.operatorMessage;
  if (message === undefined) {
    return {
      answer: 'unmeasured',
      detail:
        'The store holds no message the operator opened a thread with. Send the bot a direct message while the app runs, then measure again.',
    };
  }
  try {
    const parent = await deps.slack.parentOf(message.channel, message.ts);
    if (parent === undefined) {
      return {
        answer: 'no',
        detail: `conversations.replies returned no message at ${message.ts}.`,
      };
    }
    if (parent.user === deps.slackUserId) {
      return {
        answer: 'yes',
        detail: `The read named the operator as the author of ${message.ts}.`,
      };
    }
    return {
      answer: 'no',
      detail: `The read named ${parent.user ?? 'no user'} as the author of ${message.ts}.`,
    };
  } catch (error) {
    return { answer: 'error', detail: failure(error) };
  }
}

/** The newest pause or end among the events. */
function lastTurnEvent(events: readonly ConversationEvent[]): ConversationEvent | undefined {
  let last: ConversationEvent | undefined;
  for (const event of events) {
    if (!PAUSE_OR_END.has(event.eventType)) continue;
    if (last === undefined || Date.parse(event.timestamp) >= Date.parse(last.timestamp)) {
      last = event;
    }
  }
  return last;
}

/** A pause on a child run, during which the agent's turn goes on. */
function waitsOnChildRun(event: ConversationEvent): boolean {
  if (event.pauseType === 'external_dependency') return event.blockedOn === 'workflow_run';
  return event.pauseType === 'subflow_waiting' && event.subflowWaiting;
}

async function measureAgent(deps: MeasureDeps): Promise<MeasuredItem> {
  const agent = deps.agent;
  if (agent === undefined) {
    return {
      answer: 'unmeasured',
      detail: 'No custom agent was named. Measure again with --space <slug> --agent <slug>.',
    };
  }
  const spaces = await deps.api.spaces();
  if (!spaces.ok) return { answer: 'error', detail: spaces.message };
  const space = spaces.spaces.find((entry) => entry.slug === agent.spaceSlug && entry.reachable);
  if (space === undefined) {
    return {
      answer: 'error',
      detail: `The account reaches no space with the slug ${agent.spaceSlug}.`,
    };
  }
  const started = await deps.api.startConversation(
    space.id,
    MEASURE_AGENT_TEXT,
    `p0-measure-${randomUUID()}`,
    agent.agentSlug,
  );
  if (!started.ok) return { answer: 'error', detail: started.message };
  const deadline = deps.now().getTime() + deps.agentWaitMs;
  while (deps.now().getTime() < deadline) {
    await deps.sleep(deps.pollMs);
    const page = await deps.api.latestEvents(space.id, started.sessionId);
    if (!page.ok) continue;
    const last = lastTurnEvent(page.events);
    if (last === undefined || (last.eventType === 'SessionPaused' && waitsOnChildRun(last))) {
      continue;
    }
    const session = `session ${started.sessionId}`;
    if (last.eventType !== 'SessionPaused') {
      return { answer: 'no', detail: `The ${session} ended with ${last.eventType} and no pause.` };
    }
    if (last.agentResponse !== undefined) {
      return { answer: 'yes', detail: `The ${session} paused with agentResponse.` };
    }
    if (last.asksForReply) {
      return { answer: 'yes', detail: `The ${session} paused on a chatInput request.` };
    }
    return {
      answer: 'no',
      detail: `The ${session} paused as ${last.pauseType ?? 'an unnamed pause'} with no agentResponse and no chatInput request.`,
    };
  }
  return {
    answer: 'error',
    detail: `The session ${started.sessionId} neither paused nor ended within ${String(Math.round(deps.agentWaitMs / 1000))} s.`,
  };
}

export async function measureThreadRouting(deps: MeasureDeps): Promise<P0Record> {
  return {
    measuredAt: deps.now().toISOString(),
    stampReadsBack: await measureStamp(deps),
    authorNamed: await measureAuthor(deps),
    customAgentAnswers: await measureAgent(deps),
  };
}

const ITEMS: ReadonlyArray<readonly [keyof Omit<P0Record, 'measuredAt'>, string]> = [
  ['stampReadsBack', 'The metadata of a bot message reads back'],
  ['authorNamed', "The read names the operator's message's author"],
  ['customAgentAnswers', 'A custom agent pauses with an answer'],
];

/** P0's exit: each of the three has an answer. */
export function p0ExitMet(record: P0Record): boolean {
  return ITEMS.every(([key]) => ['yes', 'no'].includes(record[key].answer));
}

/** A failed first or second item sends §4 back to the operator before P1 starts. */
export function sendsDesignBack(record: P0Record): boolean {
  return record.stampReadsBack.answer === 'no' || record.authorNamed.answer === 'no';
}

/** The record as lines the operator copies into the design note. */
export function formatRecord(record: P0Record): string {
  const lines = [`P0 measured at ${record.measuredAt}:`];
  ITEMS.forEach(([key, label], index) => {
    const item = record[key];
    lines.push(`${String(index + 1)}. ${label}: ${item.answer}. ${item.detail}`);
  });
  if (!p0ExitMet(record)) {
    lines.push('P0 has not met its exit: an item has no answer yet. P1 does not start.');
  } else if (sendsDesignBack(record)) {
    lines.push('A first or second item failed. §4 goes back to the operator before P1 starts.');
  } else {
    lines.push('P0 has met its exit. P1 may start.');
  }
  return lines.join('\n');
}

const MeasureStoreSchema = z.object({
  link: z.object({ slackUserId: z.string().min(1) }).nullable(),
  inbound: z.array(
    z.object({
      channel: z.string().min(1),
      ts: z.string().min(1),
      threadTs: z.string().min(1),
      arrivedAt: z.string().min(1),
    }),
  ),
});

/**
 * The linked Slack user and the newest message the operator opened a thread
 * with, read from the store file without opening it for writing.
 */
export function readStoreForMeasure(
  path: string,
): { slackUserId: string; operatorMessage?: OperatorMessage } | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
  const parsed = MeasureStoreSchema.safeParse(raw);
  if (!parsed.success || parsed.data.link === null) return undefined;
  const newest = parsed.data.inbound
    .filter((entry) => entry.ts === entry.threadTs)
    .sort((a, b) => Date.parse(b.arrivedAt) - Date.parse(a.arrivedAt))[0];
  return {
    slackUserId: parsed.data.link.slackUserId,
    ...(newest === undefined
      ? {}
      : { operatorMessage: { channel: newest.channel, ts: newest.ts } }),
  };
}
