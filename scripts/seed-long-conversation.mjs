#!/usr/bin/env node
/**
 * The seeded long conversation of Plan 352's S6 slices and its Anthropic slice.
 * It starts one Helmsman conversation in a space and sends the same 40
 * operator turns, one at a time, each after the previous turn has answered.
 * The turns ask for reads only, so the seed changes nothing in the space.
 *
 * After each turn it reads that turn's section-attributed prompt estimate from
 * the Context tab's route. It also reads the usage of each model call the turn
 * made from the session's events. It prints JSON with one entry per turn: the
 * section split and the calls' prompt, cache-read and cache-write tokens. Each
 * call also prints the catalog model its id resolves to, the catalog prices
 * applied to it and its cost. Beside that cost it prints the cost the platform
 * recorded for the call in the event's usage. Each turn prints its cost summed
 * over its calls.
 * Each call prints `breakpoints`, where each cache_control breakpoint sat in
 * its request. The session events record no breakpoint positions, so every call
 * prints `breakpoints: "absent"`. The Anthropic slice's exit reads the positions
 * from the request build's code path instead, as Plan 352 names it.
 * The last turn's section split is printed again at the top as the read.
 *
 * The prices come from the model catalog of the built `@aflow/ai-client`, so
 * run `yarn build` after a change to the catalog.
 *
 * Modes:
 *   --first-read  The default. The read taken before any S6 slice runs. It
 *                 exits 1 when history is under 65 percent of the estimate,
 *                 because such a seed does not hold the history gap.
 *   --slice-read  Any later read: a slice's before-read or after-read, or the
 *                 Anthropic slice's read. It prints the same output with no
 *                 floor and exits 0 whatever history's share is. The reader
 *                 compares the before-read and the after-read.
 *
 * --model <id> names the model the space runs. The seed does not set the
 * model. It exits 1 when any model call reports another model.
 *
 * Run:
 *   AFLOW_API_KEY=<key> node scripts/seed-long-conversation.mjs --space <spaceId>
 *     [--first-read | --slice-read] [--model <modelId>] [--api <url>]
 */

import { createDefaultModelCatalog, effectiveModelPricing } from '@aflow/ai-client';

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
  /** @type {{ space?: string, model?: string, mode?: string, api: string }} */
  const args = { api: process.env['AFLOW_API_URL'] ?? 'http://localhost:3000' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--first-read' || flag === '--slice-read') {
      const mode = flag.slice(2);
      if (args.mode && args.mode !== mode) {
        throw new Error('Pass --first-read or --slice-read, not both');
      }
      args.mode = mode;
      continue;
    }
    const value = argv[i + 1];
    if (flag === '--space' && value) args.space = value;
    else if (flag === '--model' && value) args.model = value;
    else if (flag === '--api' && value) args.api = value;
    else throw new Error(`Unexpected argument ${flag}`);
    i += 1;
  }
  if (!args.space) throw new Error('--space <spaceId> is required');
  return {
    space: args.space,
    model: args.model,
    mode: args.mode ?? 'first-read',
    api: args.api.replace(/\/$/, ''),
  };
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

function sectionSplit(estimate) {
  return {
    system: estimate.system,
    context: estimate.context,
    tools: estimate.tools,
    history: estimate.history,
    total: estimate.total,
    historyShare: estimate.total ? estimate.history / estimate.total : undefined,
  };
}

const EVENTS_PAGE = 1000;

const catalog = createDefaultModelCatalog();

/**
 * The prices per million tokens the catalog applies to one model. The cache
 * rates are read back from the catalog's own cost rule on a million tokens of
 * each kind, because the catalog derives them where a model carries no rate.
 */
function catalogPrice(modelId) {
  const model = catalog.getModel(modelId);
  if (!model) return undefined;
  const million = { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 };
  const pricing = effectiveModelPricing(model.pricing);
  return {
    resolvedModel: model.id,
    price: {
      promptPer1M: pricing.promptPer1M,
      cacheReadPer1M: catalog.calculateCost(model.id, { ...million, cacheReadTokens: 1_000_000 })
        ?.promptCost,
      cacheWritePer1M: catalog.calculateCost(model.id, { ...million, cacheWriteTokens: 1_000_000 })
        ?.promptCost,
      completionPer1M: pricing.completionPer1M,
      currency: pricing.currency,
    },
  };
}

/** One call's cost under the catalog's prices, or undefined for a model it lacks. */
function callCost(resolvedModel, usage) {
  if (!resolvedModel) return undefined;
  const cost = catalog.calculateCost(resolvedModel, {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.promptTokens + usage.completionTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    ...(usage.uncachedPromptTokens === undefined
      ? {}
      : { uncachedPromptTokens: usage.uncachedPromptTokens }),
  });
  if (!cost) return undefined;
  return {
    promptUsd: cost.promptCost,
    completionUsd: cost.completionCost,
    totalUsd: cost.totalCost,
  };
}

/** The cost the platform recorded for one call, as the event's usage carries it. */
function recordedCost(usage) {
  return {
    promptUsd: usage.promptCostUsd,
    completionUsd: usage.completionCostUsd,
    totalUsd: usage.totalCostUsd,
    costBasis: usage.costBasis ?? 'priced',
  };
}

/**
 * The usage of each model call not yet seen, from the newest page of the
 * session's events. One operator turn writes far fewer events than a page.
 */
async function readNewCalls(api, key, sessionId, sq, seen) {
  const path = `/v1/sessions/${sessionId}/events?limit=${EVENTS_PAGE}&${sq}`;
  const page = await call(api, key, 'GET', path);
  const calls = [];
  for (const event of page.events ?? []) {
    if (!event.usage || seen.has(event.eventId)) continue;
    if (event.eventType !== 'StepSucceeded' && event.eventType !== 'StepCompleted') continue;
    seen.add(event.eventId);
    const usage = {
      promptTokens: event.usage.promptTokens,
      completionTokens: event.usage.completionTokens ?? 0,
      cacheReadTokens: event.usage.cacheReadTokens ?? 0,
      cacheWriteTokens: event.usage.cacheWriteTokens ?? 0,
      uncachedPromptTokens: event.usage.uncachedPromptTokens,
    };
    const priced = catalogPrice(event.usage.model);
    calls.push({
      sequenceNumber: event.sequenceNumber,
      provider: event.usage.provider,
      model: event.usage.model,
      resolvedModel: priced?.resolvedModel ?? null,
      price: priced?.price ?? null,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      cost: callCost(priced?.resolvedModel, usage) ?? null,
      recordedCost: recordedCost(event.usage),
      // The event carries usage only, not the request it answered, so where
      // each cache_control breakpoint sat cannot be read from it.
      breakpoints: 'absent',
    });
  }
  calls.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  return calls.map(({ sequenceNumber: _sequenceNumber, ...rest }) => rest);
}

/**
 * One turn's cost, summed over its calls. A call on a model the catalog lacks
 * adds nothing and is counted in `unpricedCalls`, so a partial sum is visible.
 */
function turnCost(calls) {
  const priced = calls.filter((c) => c.cost);
  const sum = (field) => priced.reduce((total, c) => total + c.cost[field], 0);
  return {
    promptUsd: sum('promptUsd'),
    completionUsd: sum('completionUsd'),
    totalUsd: sum('totalUsd'),
    currency: priced[0]?.price.currency ?? null,
    unpricedCalls: calls.length - priced.length,
  };
}

/** One turn's section split, beside the cache usage and cost of the model calls it made. */
async function readTurn(api, key, sessionId, sq, seen, turn) {
  const history = await call(api, key, 'GET', `/v1/sessions/${sessionId}/chat-history?${sq}`);
  const calls = await readNewCalls(api, key, sessionId, sq, seen);
  const sum = (field) => calls.reduce((total, c) => total + (c[field] ?? 0), 0);
  return {
    turn,
    ...sectionSplit(history.tokenEstimate ?? {}),
    promptTokens: sum('promptTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'),
    cost: turnCost(calls),
    calls,
  };
}

async function main() {
  const { space, model, mode, api } = parseArgs(process.argv.slice(2));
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
  const seen = new Set();
  let stepId = await waitForInput(api, key, sessionId, sq, undefined);
  const turns = [await readTurn(api, key, sessionId, sq, seen, 1)];
  for (const [index, message] of rest.entries()) {
    console.error(`turn ${index + 2} of ${OPERATOR_TURNS.length}`);
    await call(api, key, 'POST', `/v1/sessions/${sessionId}/resume?${sq}`, {
      stepExecutionId: stepId,
      input: { input: message },
    });
    stepId = await waitForInput(api, key, sessionId, sq, stepId);
    turns.push(await readTurn(api, key, sessionId, sq, seen, index + 2));
  }

  const { turn: _turn, calls: _calls, ...last } = turns[turns.length - 1];
  const read = { sessionId, mode, operatorTurns: OPERATOR_TURNS.length, ...last, turns };
  console.log(JSON.stringify(read, null, 2));

  if (model) {
    const others = turns.flatMap((t) => t.calls.filter((c) => c.model !== model));
    if (others.length > 0) {
      console.error(`${others.length} model calls ran on a model other than ${model}`);
      process.exit(1);
    }
  }
  // The gate is the seed's precondition, read once before any S6 slice runs.
  // A later read has no floor: a slice that closes its share lowers history's.
  if (mode === 'first-read' && !(read.historyShare >= MIN_HISTORY_SHARE)) {
    console.error(`History is under ${MIN_HISTORY_SHARE * 100} percent of the estimate`);
    process.exit(1);
  }
}

main().catch((/** @type {unknown} */ err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
