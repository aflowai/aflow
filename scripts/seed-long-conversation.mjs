#!/usr/bin/env node
/**
 * The seeded long conversation of Plan 352's S6 slices. It starts one Helmsman
 * conversation in a space and sends the same 40 operator turns, one at a time,
 * each after the previous turn has answered. Then it reads the last turn's
 * section-attributed prompt estimate from the Context tab's route and prints
 * it as JSON: system, context, tools, history, the total and history's share.
 *
 * Each S6 slice runs it once on the stack before the slice and once after, in
 * Full Circle's space. The turns ask for reads only, so the seed changes
 * nothing in the space. It exits 1 when history is under 65 percent of the
 * estimate, because such a seed does not hold the history gap the slice reads.
 *
 * Run:
 *   AFLOW_API_KEY=<key> node scripts/seed-long-conversation.mjs --space <spaceId> [--api <url>]
 */

const TURN_TIMEOUT_MS = 600_000;
const MIN_HISTORY_SHARE = 0.65;

const TOPICS = [
  'agents',
  'skills',
  'integrations',
  'memory roots',
  'active plan items',
  'triggers and schedules',
  'recent workflow runs',
  'pending approvals',
];

const ASKS = [
  (topic) => `List every one of this space's ${topic}, with one line on each.`,
  (topic) => `Open the details of the largest of the ${topic} you listed and summarise them.`,
  (topic) =>
    `Search the operation catalog for operations about ${topic} and name the three most relevant.`,
  (topic) => `Read the full input schema of the first operation you named for ${topic}.`,
  (topic) => `Summarise what you have read about ${topic} in five bullet points.`,
];

const OPERATOR_TURNS = TOPICS.flatMap((topic) =>
  ASKS.map((ask) => `${ask(topic)} Read only and change nothing.`),
);

function parseArgs(argv) {
  const args = { space: undefined, api: process.env['AFLOW_API_URL'] ?? 'http://localhost:3000' };
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (argv[i] === '--space' && value) args.space = value;
    else if (argv[i] === '--api' && value) args.api = value;
    else throw new Error(`Unexpected argument ${argv[i]}`);
  }
  if (!args.space) throw new Error('--space <spaceId> is required');
  return { space: args.space, api: args.api.replace(/\/$/, '') };
}

async function call(api, key, method, path, body) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function waitForInput(api, key, sessionId, sq, previousStepId) {
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const run = await call(api, key, 'GET', `/v1/sessions/${sessionId}?${sq}`);
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(run.status)) {
      throw new Error(`Session ${sessionId} ended ${run.status} before the seed finished`);
    }
    const stepId = run.requiredInput?.stepExecutionId;
    if (run.status === 'PAUSED' && !run.blockedOn && stepId && stepId !== previousStepId) {
      return stepId;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`Session ${sessionId} did not answer a turn within ${TURN_TIMEOUT_MS / 1000}s`);
}

async function main() {
  const { space, api } = parseArgs(process.argv.slice(2));
  const key = process.env['AFLOW_API_KEY'];
  if (!key) throw new Error('Set AFLOW_API_KEY to a key of a member of the space');
  const sq = `spaceId=${encodeURIComponent(space)}`;

  const [first, ...rest] = OPERATOR_TURNS;
  const started = await call(api, key, 'POST', `/v1/sessions?${sq}`, {
    mode: 'api',
    target: { kind: 'platform-role', systemRole: 'cybernetic-helmsman' },
    input: { input: first },
  });
  const sessionId = started.sessionId;
  let stepId = await waitForInput(api, key, sessionId, sq, undefined);
  for (const [index, message] of rest.entries()) {
    console.error(`turn ${index + 2} of ${OPERATOR_TURNS.length}`);
    await call(api, key, 'POST', `/v1/sessions/${sessionId}/resume?${sq}`, {
      stepExecutionId: stepId,
      input: { input: message },
    });
    stepId = await waitForInput(api, key, sessionId, sq, stepId);
  }

  const history = await call(api, key, 'GET', `/v1/sessions/${sessionId}/chat-history?${sq}`);
  const estimate = history.tokenEstimate ?? {};
  const read = {
    sessionId,
    operatorTurns: OPERATOR_TURNS.length,
    system: estimate.system,
    context: estimate.context,
    tools: estimate.tools,
    history: estimate.history,
    total: estimate.total,
    historyShare: estimate.total ? estimate.history / estimate.total : undefined,
    promptTokens: history.usage?.promptTokens,
  };
  console.log(JSON.stringify(read, null, 2));
  if (!(read.historyShare >= MIN_HISTORY_SHARE)) {
    console.error(`History is under ${MIN_HISTORY_SHARE * 100} percent of the estimate`);
    process.exit(1);
  }
}

main().catch((/** @type {unknown} */ err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
