import type { RunViewState } from '@aflow/run-view';
import type { AgentClientEvent } from '@aflow/schemas';

import type { AgentClient, Session } from '../client.js';
import { clientStatus } from '../derive.js';
import { AgentClientError } from '../errors.js';
import type { AgentRef } from '../transport.js';
import { CONFORMANCE_PROMPTS } from './scriptedSidecar.js';

/**
 * What the suite needs from a transport under test: a fresh client for each
 * handle, and an agent scripted to `CONFORMANCE_PROMPTS`.
 */
export interface ConformanceHarness {
  client(): AgentClient;
  agent: AgentRef;
  close?(): void | Promise<void>;
}

export interface ConformanceScenario {
  name: string;
  run(): Promise<void>;
}

export class ConformanceFailure extends Error {
  constructor(scenario: string, message: string) {
    super(`[${scenario}] ${message}`);
    this.name = 'ConformanceFailure';
  }
}

interface Recorder {
  events: AgentClientEvent[];
  stop(): void;
}

function record(session: Session): Recorder {
  const events: AgentClientEvent[] = [];
  const stop = session.subscribe((event) => {
    if (event) events.push(event);
  });
  return { events, stop };
}

type Check = (message: string, condition: boolean) => void;

function checker(scenario: string): Check {
  return (message, condition) => {
    if (!condition) throw new ConformanceFailure(scenario, message);
  };
}

async function waitFor(
  scenario: string,
  what: string,
  condition: () => boolean,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline)
      throw new ConformanceFailure(scenario, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function lastStatus(events: readonly AgentClientEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.type === 'status') return event.status;
  }
  return null;
}

/**
 * The parts of the fold two handles on one session must agree on. A message's
 * id is left out on purpose: a reply that streamed keeps its streaming id,
 * and the same reply folded from a snapshot carries its event's.
 */
function conversation(state: RunViewState): unknown {
  return {
    status: state.status,
    waitingOn: state.requiredInput?.stepExecutionId ?? null,
    messages: state.messages
      .filter((m) => m.semanticType !== 'streaming_text' && m.semanticType !== 'streaming_thinking')
      .map((m) => ({ role: m.role, content: m.content, interim: m.isInterim === true })),
  };
}

async function rejectsWith(
  check: Check,
  what: string,
  code: string,
  call: () => Promise<unknown>,
): Promise<void> {
  try {
    await call();
  } catch (err) {
    check(
      `${what} rejects with ${code}, not ${err instanceof AgentClientError ? err.code : String(err)}`,
      err instanceof AgentClientError && err.code === code,
    );
    return;
  }
  check(`${what} rejects with ${code}`, false);
}

/**
 * The client scenarios of Plan 348 §7 that a transport without host context
 * runs. Each scenario takes a fresh harness, so a failure names one scenario.
 * The suite is framework-free: register each scenario with the test runner.
 */
export function conformanceSuite(
  makeHarness: () => ConformanceHarness | Promise<ConformanceHarness>,
  options: { timeoutMs?: number } = {},
): ConformanceScenario[] {
  const timeoutMs = options.timeoutMs ?? 10_000;

  const scenario = (
    name: string,
    body: (
      harness: ConformanceHarness,
      check: Check,
      wait: (what: string, c: () => boolean) => Promise<void>,
    ) => Promise<void>,
  ): ConformanceScenario => ({
    name,
    run: async () => {
      const harness = await makeHarness();
      try {
        await body(harness, checker(name), (what, condition) =>
          waitFor(name, what, condition, timeoutMs),
        );
      } finally {
        await harness.close?.();
      }
    },
  });

  return [
    scenario('start, stream deltas, finish', async (harness, check, wait) => {
      const session = await harness.client().start({
        agent: harness.agent,
        text: CONFORMANCE_PROMPTS.reply,
      });
      const rec = record(session);
      await wait('the reply to finish', () => lastStatus(rec.events) === 'waiting_for_user');
      rec.stop();
      session.detach();

      const deltas = rec.events.filter((e) => e.type === 'message.delta');
      const replies = rec.events.filter((e) => e.type === 'message.assistant');
      check('at least one message.delta arrives', deltas.length > 0);
      for (let i = 1; i < deltas.length; i++) {
        check(
          'each message.delta carries the text so far, grown from the last',
          deltas[i]!.text.startsWith(deltas[i - 1]!.text),
        );
      }
      check('exactly one message.assistant follows', replies.length === 1);
      const reply = replies[0]!;
      const lastDelta = deltas.at(-1)!;
      check(
        'the reply follows its deltas',
        rec.events.indexOf(reply) > rec.events.indexOf(lastDelta),
      );
      check('the reply carries the id its deltas carried', reply.messageId === lastDelta.messageId);
      check('the reply holds the streamed text', reply.text.startsWith(lastDelta.text));
      check(
        'no delta carries a cursor',
        deltas.every((d) => d.cursor === null),
      );
    }),

    scenario('one tool call', async (harness, check, wait) => {
      const session = await harness.client().start({
        agent: harness.agent,
        text: CONFORMANCE_PROMPTS.tool,
      });
      const rec = record(session);
      await wait('the reply to finish', () => lastStatus(rec.events) === 'waiting_for_user');
      rec.stop();
      session.detach();

      const started = rec.events.filter((e) => e.type === 'tool.started');
      const finished = rec.events.filter((e) => e.type === 'tool.finished');
      check('one tool.started arrives', started.length === 1);
      check('one tool.finished arrives', finished.length === 1);
      const [start, end] = [started[0]!, finished[0]!];
      check('both name the same step', start.stepExecutionId === end.stepExecutionId);
      check('both name the same operation', start.operation === end.operation);
      check('the tool call succeeds', end.outcome === 'succeeded');
      check('tool.started comes first', rec.events.indexOf(start) < rec.events.indexOf(end));
    }),

    scenario('interrupt', async (harness, check, wait) => {
      const session = await harness.client().start({
        agent: harness.agent,
        text: CONFORMANCE_PROMPTS.slow,
      });
      const rec = record(session);
      await wait('the reply to stream', () => rec.events.some((e) => e.type === 'message.delta'));
      await session.interrupt();
      await wait(
        'the session to wait for the user',
        () => lastStatus(rec.events) === 'waiting_for_user',
      );
      check(
        'the session says it was interrupted',
        rec.events.some((e) => e.type === 'notice' && e.code === 'interrupted'),
      );
      check(
        'the session is not cancelled',
        !rec.events.some((e) => e.type === 'status' && e.status === 'cancelled'),
      );

      const repliesBefore = rec.events.filter((e) => e.type === 'message.assistant').length;
      await session.send({ text: CONFORMANCE_PROMPTS.reply });
      await wait(
        'the reply to the next message',
        () =>
          rec.events.filter((e) => e.type === 'message.assistant').length > repliesBefore &&
          lastStatus(rec.events) === 'waiting_for_user',
      );
      rec.stop();
      session.detach();
    }),

    scenario('stop', async (harness, check, wait) => {
      const session = await harness.client().start({
        agent: harness.agent,
        text: CONFORMANCE_PROMPTS.slow,
      });
      const rec = record(session);
      await wait('the reply to stream', () => rec.events.some((e) => e.type === 'message.delta'));
      await session.stop();
      await wait('the session to be cancelled', () => lastStatus(rec.events) === 'cancelled');
      await rejectsWith(check, 'a send after stop', 'session_ended', () =>
        session.send({ text: CONFORMANCE_PROMPTS.reply }),
      );
      rec.stop();
      session.detach();
    }),

    scenario('reattach', async (harness, check, wait) => {
      const first = await harness.client().start({
        agent: harness.agent,
        text: CONFORMANCE_PROMPTS.reply,
      });
      // The unbroken stream: one handle attached from the first reply to the last.
      const unbroken = await harness.client().resume(first.id);
      const unbrokenRec = record(unbroken);
      await wait('the first reply', () => clientStatusOf(unbroken) === 'waiting_for_user');

      first.detach();
      await rejectsWith(check, 'a send on a detached handle', 'session_detached', () =>
        first.send({ text: CONFORMANCE_PROMPTS.reply }),
      );

      await unbroken.send({ text: CONFORMANCE_PROMPTS.tool });
      await wait(
        'the second reply',
        () =>
          unbrokenRec.events.some((e) => e.type === 'tool.finished') &&
          lastStatus(unbrokenRec.events) === 'waiting_for_user',
      );

      const reattached = await harness.client().resume(first.id);
      await wait(
        'the reattached handle to rest',
        () => clientStatusOf(reattached) === 'waiting_for_user',
      );
      check(
        'the reattached fold equals the unbroken one',
        JSON.stringify(conversation(reattached.getState())) ===
          JSON.stringify(conversation(unbroken.getState())),
      );

      await reattached.send({ text: CONFORMANCE_PROMPTS.reply });
      await wait(
        'both handles to see the third reply',
        () =>
          JSON.stringify(conversation(reattached.getState())) ===
            JSON.stringify(conversation(unbroken.getState())) &&
          reattached.getState().messages.filter((m) => m.role === 'user').length === 3 &&
          clientStatusOf(reattached) === 'waiting_for_user',
      );
      unbrokenRec.stop();
      unbroken.detach();
      reattached.detach();
    }),

    scenario('an approval', async (harness, check, wait) => {
      const client = harness.client();
      const session = await client.start({
        agent: harness.agent,
        text: CONFORMANCE_PROMPTS.approval,
      });
      const rec = record(session);

      if (!client.capabilities.approvals) {
        await wait('the session to come to rest', () => lastStatus(rec.events) !== 'running');
        await rejectsWith(check, 'an answer', 'approvals_unsupported', () =>
          session.respond('any', { decision: 'approved' }),
        );
        rec.stop();
        session.detach();
        return;
      }

      await wait('the approval', () => rec.events.some((e) => e.type === 'approval.requested'));
      const requested = rec.events.find((e) => e.type === 'approval.requested');
      check(
        'the status says an approval is waiting',
        lastStatus(rec.events) === 'waiting_for_approval',
      );
      check("the approval is a person's approval", requested?.kind === 'human_approval');
      await rejectsWith(check, 'a message while the approval is open', 'session_not_waiting', () =>
        session.send({ text: CONFORMANCE_PROMPTS.reply }),
      );

      await session.respond(requested!.approvalId, { decision: 'approved' });
      await wait('the approval to settle', () =>
        rec.events.some((e) => e.type === 'approval.settled'),
      );
      const settled = rec.events.find((e) => e.type === 'approval.settled');
      check('the settlement names the approval', settled?.approvalId === requested!.approvalId);
      check('the settlement says it was approved', settled?.outcome === 'approved');
      await wait(
        'the reply after the approval',
        () => lastStatus(rec.events) === 'waiting_for_user',
      );
      await rejectsWith(check, 'a second answer', 'approval_not_found', () =>
        session.respond(requested!.approvalId, { decision: 'approved' }),
      );
      rec.stop();
      session.detach();
    }),
  ];
}

function clientStatusOf(session: Session): string | null {
  return clientStatus(session.getState());
}
