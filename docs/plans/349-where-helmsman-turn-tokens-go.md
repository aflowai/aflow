# Plan 349 — Where Helmsman turn tokens go

**Status:** a measurement, with no code change. The owner chooses which candidate in §5 to build, if any.

**Builds on:** Plan 324 (the tool schema budget), Plan 331 (the always-on Helmsman), Plan 337 (the decision card). The retention section numbers cited in source comments (§4.1 to §4.10) and Plan 259 (reasoning continuity) predate the published archive, so they are cited by number and not quoted.

**Leaves alone:**

- Every file of code. No constant named here has changed.
- The decision of what to build, which is the owner's.

## Decision card

**What changes**

- Today: a Helmsman turn draws about 91,000 tokens, and over 99% of them are prompt. About 13% of the prompt is read from cache.
- After: the owner has picked a candidate from §5 to build, and the plan states what it is expected to save per turn.

**Why**

- The owner asked whether Helmsman sessions draw a lot of tokens. One conversation resent 77,000 to 99,000 uncached prompt tokens on every turn.
- No operator surface shows what a conversation that never ends has spent. `sessions.total_tokens` reads 0 for it.

**What it affects**

- Nothing until the owner picks. The document changes no code.
- `apps/aflow-executor-ai`: A1 records hashes in `agentTurn.ts`, A3 reorders `conversationStateStore.ts` and A4 adds a breakpoint in `agentTurnModel.ts`.
- `apps/aflow-executor-ai`: B and C change constants in `retentionPolicy.ts`.
- `packages/ai-client`: A2 adds a key in `fireworks.ts`.
- The Helmsman's pinned tool set and system prompt: D and E shorten them.

**Risks**

- A1 saves nothing alone. Mitigation: the hashes are computed already, and only recording them is new.
- A2 is untested, and pinning one conversation to a replica may concentrate load there. It does nothing if the cause is content or the provider is not Fireworks.
- A3 moves the attention block to a user-role message, so its instructions may carry less weight. Mitigation: the block stays unstored, as host context is under Plan 348 §5.5.
- A4 takes a breakpoint from one system tier, and a cache write costs more than an uncached read. A turn that is never followed pays more than today.
- A5 takes the agent's sense of time from prefix blocks. Mitigation: the current time note at the tail can carry absolute times.
- B clears and compacts more often, so history misses the cache more often and a long run may lose its working set. It saves less money once A2 to A5 land.
- C may clear a result the agent still needs, which costs a turn and the result again.
- D makes promotions more frequent. One extra promotion costs more than many turns of its saving.
- E may let behaviour drift where the prose taught something no schema carries.

**Open questions**

- Which candidate in §5 does the owner build first? Recommended: A1. Its risk is small, and its result decides between A2 to A5, the candidates with the largest ceilings.
- Does the owner build B before A1 reports? Recommended: no. B saves less money once a cache change lands, and its costs fall on the cache it would then undercut.

**Not done on purpose**

- No file of code changes, and no constant named here has changed.
- No live session of its own was read. Every number not marked Live is an estimate.
- No Runner or Coach session was measured. §4 gives code-derived figures and names the read that would replace them.
- No record of a live conversation's spend is proposed as a ranked candidate. §5 lists it outside the per-turn ranking.

**Done when**

- The owner has picked a candidate from §5, or has declined all of them.
- The stored `tokenEstimate` of the eight measured turns has been read against §1, as "How it is proven" describes.

## The problem

The owner asked whether Helmsman sessions draw a lot of tokens. One long-lived Helmsman conversation was read through `GET /v1/sessions/:id/debug` at 2026-12-10 22:50Z:

| Fact                        | Value                                |
| --------------------------- | ------------------------------------ |
| Turns                       | 329                                  |
| Tool calls                  | 308                                  |
| Tokens, whole conversation  | 30,040,089, about 91,000 a turn      |
| Prompt, last 8 turns        | 96,765 to 115,162, mean 111,060      |
| Completion, last 8 turns    | mean 367                             |
| Cache read, last 8 turns    | mean 14,016, about 13% of the prompt |
| `uncachedPromptTokens`      | 77,000 to 99,000 on every turn       |
| Tool schema budget          | `maxTokens` 24,000, 13,795 pinned    |
| `sessions.total_tokens`     | 0                                    |
| `step_executions.cost_json` | empty                                |

By token count, over 99% of each turn is the prompt, and it is resent on every turn. Postgres holds none of it for a live conversation. So no operator surface can show what a conversation that never ends has spent.

## Sources

Every number below names one of these sources:

- **Live:** the owner's debug read above.
- **Scanner:** `yarn context:scan` (`scripts/context-budget/scan.ts`), run on this checkout on 2026-12-11.
- **Code-derived:** read from the code, or computed in this checkout by calling the builder that assembles that part of the prompt.

The scanner and every code-derived count use the platform's estimate of 3.5 characters a token (`ESTIMATED_CHARS_PER_TOKEN`), not the provider's tokenizer. The live `maxTokens` and pinned figures use the same estimate. The live prompt, completion and cache figures are the provider's counts.

No live session was reachable from the sandbox. Ports 3000 and 3100 did not answer, and no paired stack exists here. So this document read no session of its own, and every number not marked Live is an estimate.

The debug excerpt does not name the model or the provider. The default for every cybernetic role is `glm-flash`, GLM-5.3 Flash on Fireworks (`DEFAULT_CYBERNETIC_MODEL`). A space may assign another model. Section 2 treats Fireworks and Anthropic apart, because their cache rules differ.

## 1. What one Helmsman prompt holds

The table splits a mean last-8-turn prompt of 111,060 tokens. Each row names its source.

| Item                                                | Tokens                                  | Source                                                                                                                                                       |
| --------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tool schemas, pinned                                | 13,795                                  | Live, estimated at 3.5 characters a token                                                                                                                    |
| Tool schemas, pinned, cross-check                   | 13,192                                  | Scanner, `tools.helmsman.community-local.native_fc`                                                                                                          |
| Tool schemas, promoted                              | not in the excerpt, at most 10,205      | Code-derived: 24,000 less 13,795                                                                                                                             |
| System prompt, Helmsman sections                    | 6,825                                   | Scanner, against `baseline-space`                                                                                                                            |
| System prompt, the native function-calling wrapper  | 772                                     | Code-derived, `buildNativeFCSystemPrompt`                                                                                                                    |
| `SpaceContext` and `DiscoverableTools`, stable tier | not measured                            | Code-derived: set by the space's memories, integrations, skills and triggers                                                                                 |
| `FlowRunContext`, run-stable tier                   | about 100 to 300                        | Code-derived                                                                                                                                                 |
| `HelmsmanAttention`, volatile tier                  | not measured                            | Code-derived: set by the plan, runs and pending items                                                                                                        |
| Active memory pair, personal spaces only            | at most about 1,300                     | Code-derived: 4,096 bytes of statements plus the frame                                                                                                       |
| Tail: the current time note and host context        | under 50, and host context when present | Code-derived                                                                                                                                                 |
| Conversation history                                | about 68,000 to 87,000                  | Derived: 111,060 less the rows above. The unmeasured context is put at 3,000 to 10,000. Promoted schemas and the memory pair run from none to their maximum. |

The system prompt totals about 7,600 tokens. Its largest section is `registerMapping` at 4,450 tokens (scanner). Governance and the self-model count 100 and 88 in the scanner's space, and a real space may write more.

History holds four kinds of message: the assistant's replies, the user's messages, tool results, and the notes and summary that clearing and compaction leave. The code gives no split between them. A code-derived reading follows, and it is an inference and not a measurement:

- 308 tool calls in 329 turns means almost every turn adds a tool result.
- A result passes into history whole up to 12,288 characters, about 3,500 tokens (`TOOL_RESULT_INLINE_MAX_CHARS`). A memory read may run to 15,800 characters, about 4,500 tokens.
- An assistant reply averages 367 completion tokens on the last 8 turns. Reasoning may count in that figure. On Fireworks and Anthropic, retained reasoning is replayed only inside the current tool loop.

So tool results are probably the largest kind in history. The stored estimate in the next paragraph separates history from the rest, but not by kind. The stored history atoms, behind each turn's `conversationStateRef`, would settle it.

**The three largest items**, by the estimate above:

1. Conversation history, about 68,000 to 87,000, with tool results probably the largest part of it.
2. Tool schemas, 13,795 pinned.
3. The system prompt, about 7,600.

`SpaceContext` may outrank the system prompt in a space with many memories, integrations or skills. Nothing here measured it.

**The real split needs no code change.** Each turn's output payload already stores `tokenEstimate` with `system`, `context`, `history` and `tools`, beside `model`, `promptCaching` and `contextEngineering` (`finishAgentTurn` in `apps/aflow-executor-ai/src/handlers/ai/handlers/agentTurn.ts`). The debug endpoint lists each turn's output ref, and `GET /v1/payloads?ref=` returns it. Reading those for the same eight turns replaces every estimate in this table. It also names the model and provider.

## 2. Why only about 13% is read from cache

### 2.1 What a provider needs for a hit

- **A prefix-caching provider** (Fireworks, and the OpenAI-compatible routes): the provider reuses the request from its first token up to the first token that differs. Tool schemas come before the messages. Fireworks' documentation says a hit also needs the request to reach a replica that holds the prefix, and it describes a session-affinity key for that. This document has not tested that claim. The Fireworks adapter sends no affinity key (`packages/ai-client/src/providers/fireworks.ts`).
- **Anthropic:** the provider reads from cache only at a `cache_control` breakpoint, at most four a request, and only where the whole prefix up to it matches. `agentTurnModel.ts` marks the last tool and the leading system blocks. It marks no message. So on Anthropic, history is never read from cache, by construction. `CacheStrategy.automatic` is declared in `packages/ai-client/src/types.ts`, and no code reads it.

### 2.2 The order the request is sent in

`assembleRequest` in `conversationStateStore.ts` builds the messages in this order:

1. Tool schemas, sent beside the messages.
2. The system prompt.
3. The stable context tier: `SpaceContext`, `DiscoverableTools`, and any caller or participant blocks.
4. The run-stable tier: `FlowRunContext`.
5. The volatile tier: `HelmsmanAttention`, and when present `LoopWarning`, `SameTargetReadWarning`, `InterruptNotice` and `ToolAvailability`.
6. History, with the active memory pair spliced in before the newest user message.
7. The tail: host context and the current time note, never stored.

The volatile tier sits before history. A change anywhere in it makes a prefix-caching provider reread all of history uncached.

### 2.3 What changes from turn to turn, by position

| Block                      | Changes when                                                                                                                    | Rereads uncached from there     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Tool schemas               | A promotion, or a promoted tool that no longer fits                                                                             | Everything                      |
| System prompt              | The directives, self-model or reachable capabilities change                                                                     | Everything after the tools      |
| `SpaceContext`             | It is rebuilt and its content moved, such as a trigger's `nextFireAt` or `lastFiredAt`, or the index note's `updatedAt`         | All context and history         |
| `FlowRunContext`           | A schedule's `nextFireAt` moves, where the flow has a schedule                                                                  | The volatile tier and history   |
| `HelmsmanAttention`        | An item is shown and then consumed, a run's status or task summary moves, a count moves, or a "proposed 3m ago" text ticks over | All history                     |
| Loop and interrupt notices | One appears or clears                                                                                                           | All history                     |
| History                    | Clearing or compaction rewrites it, a new user message moves the active memory pair, or a reasoning boundary moves              | History from the rewritten atom |
| Tail                       | Every turn                                                                                                                      | Only the tail                   |

`SpaceContext` is rebuilt after any memory, API, workflow, compute or UI step in this conversation. It is also rebuilt when any other run in the space bumps the space's generation, and after an hour. A rebuild with the same content costs nothing.

### 2.4 What the measured numbers say

The mean cache read of 14,016 is close to the tool schemas alone: 13,795 live, 13,192 by the scanner. Tool schemas plus the system prompt come to about 21,400 by the same estimate. So the hit appears to end inside the first 14,000 or so tokens, at or just past the tool schemas. The estimate is not the provider's tokenizer, so this does not place the break inside one block.

The numbers argue against some explanations:

- A change in the volatile tier alone would leave tool schemas, system prompt and stable context cached, about 21,400 or more. The measured read is lower. So the volatile tier alone may not explain the whole miss.
- On Anthropic, the system prompt breakpoint would be read whenever the system prompt repeats. A read of about 14,000 there would mean the system prompt changed. The code that builds it reads only directives, self-model and capabilities, and gives no reason for a change each turn.

Two explanations fit the numbers. Neither is established:

- **Routing, if the model ran on Fireworks.** The tool schemas are shared by every Helmsman turn in the space, so many replicas may hold them. The long conversation prefix may sit on one replica only, and with no affinity key a turn may land elsewhere.
- **The estimate overstates the provider's count.** Tool schemas and the system prompt come to about 72,800 characters. They fit in 14,016 tokens only at about 5.2 characters a token, more than English text usually takes. If they did fit, the break would sit just after the system prompt. A moved `SpaceContext` would put it there, and it may move often in a busy space.

`assembleRequest` already computes `systemHash`, `contextHash` and `historyHash` for each request and drops them. Logging them beside `promptCaching` would show which block moved on each turn (candidate A1 in §5).

## 3. How history grows and where it is trimmed

**Growth.** Each turn appends the assistant's reply with its tool calls and any retained reasoning, one atom per tool result, and any user, room or run-wakeup message. Nothing trims history as it is appended. The Helmsman's step config names `historyPolicy` with `maxMessages: 100` and a sliding window. Only the legacy path for non-agent AI steps reads it, so it trims nothing here (`applyHistoryUpdate.ts`).

**Trimming.** After each turn, `finishAgentTurn` runs the retention tiers in `retentionPolicy.ts`. It measures pressure with the provider's prompt count, which includes the tool schemas.

- The working budget is the smaller of the model's hard budget and 185,904 tokens. A 1,048,576-token window, as GLM-5.3 has, gives a hard budget of 992,051. So the working budget is 185,904 whatever the window.
- **Clearing** starts above 55% of the working budget, 102,247 tokens. It replaces whole exchanges with a note of at most 200 tokens that names a re-read pointer. It takes only an exchange older than 8 turns, outside the current run, not pinned, whose every result measures 2,000 tokens or more. Each clear must save at least 1,500 tokens, or twice its note. It stops at 40%, 74,362 tokens.
- **Compaction** runs when pressure after clearing is above 70%, 130,133 tokens, or above the hard budget. It also runs when history holds more than 200 atoms. A summary model writes it: the space's Clerk model where one resolves, otherwise `flash-lite`.
- **Forced clearing** runs only above the hard budget. It may take any unpinned exchange.

The measured prompts of 96,765 to 115,162 sit just above the clearing trigger of 102,247. That is consistent with a prompt that is cleared back toward 74,362 and then refills. Small results and the current run's results cannot be cleared, so a long run keeps the prompt above the trigger until compaction at 130,133. About 14,000 of the 102,247 trigger is tool schemas, which clearing cannot relieve. The fallback estimate excludes tool schemas for that reason, and the main path does not.

Every clear and every compaction rewrites history at the first changed atom. The provider then rereads everything after it uncached once. The code accepts that cost on purpose. The 1,500-token floor exists so that a clear saves more than that reread costs.

## 4. Runner and Coach, for comparison

| Role     | Prompt mean  | Completion mean | Cache-read share | Source                                                    |
| -------- | ------------ | --------------- | ---------------- | --------------------------------------------------------- |
| Helmsman | 111,060      | 367             | 12.6%            | Live                                                      |
| Runner   | not measured | not measured    | not measured     | No debug endpoint reachable. Code-derived estimate below. |
| Coach    | not measured | not measured    | not measured     | No debug endpoint reachable. Code-derived estimate below. |

**Runner, code-derived.** The fixed part of a Runner prompt is about 3,700 tokens:

- The system prompt is 2,905 tokens: the Runner prompt of 2,235 (scanner) and its wrapper.
- The `memory.store.get` floor prices at 816 tokens through `buildToolSurface`.

The rest is set by the task, and it varies from task to task:

- The task's output contract, rendered into the system prompt.
- The task's declared operations, and the four graph tools: `submit_output`, `draft_patch`, `draft_get`, `signal_blocked`.
- `TaskInputs`, `DelegationContext` and `SpaceContext`.

A Runner has no attention block and no active memory pair. The code gives no figure for its prompt mean, and none for its completion mean.

**Coach, code-derived.** The fixed part of a Coach prompt is about 36,200 tokens before any context or history:

- Tool schemas price at 27,719 tokens (scanner, `tools.coach.native_fc`). That is about twice the Helmsman's pinned set.
- The system prompt is 8,505 tokens: the Coach prompt of 6,476, its completion prompt of 313, its output schema of 945, and the wrapper.

`SpaceContext`, the review brief and history add to that. The code gives no figure for its completion mean. Its final turn writes the whole review outcome against that 945-token schema, so that turn's completion is likely larger than a Helmsman turn's.

**Cache share, code-derived.** Neither Runner nor Coach has a volatile block before history, except a loop warning when one fires. Within one session their prefix changes only when history is cleared or compacted. So on a provider that caches the conversation, their read share should be higher than the Helmsman's. That expectation is code-derived. The routing question in §2.4 applies to them too. On Anthropic their history is never read from cache, as for the Helmsman.

**To measure them.** Read one Runner session and one Coach session through the debug endpoint. Take the same three numbers over each session's turns, and read `tokenEstimate` from each turn's output as §1 describes.

## 5. Candidate changes, ranked

Two quantities matter, and the candidates move different ones:

- **Sent tokens** are the prompt as counted. `total_tokens` counts these.
- **Uncached tokens** are the part billed at the full rate.

A cache change moves tokens from uncached to cache read, and it leaves the sent count as it was. A trimming change lowers the sent count.

**The ceiling for any cache change.** New content each turn is the last reply (mean 367), the new tool results (up to about 3,500 each), the volatile tier and the tail. A code-derived estimate is 1,000 to 6,000 tokens. So a cache change can move at most about 91,000 to 96,000 tokens a turn from uncached to cache read.

The ceilings of A2 to A5 overlap, and they do not add. Each reaches its ceiling only if it removes the cause that binds, and A1 shows which cause that is. The table ranks by estimated tokens saved per turn.

| Rank  | Change                                                            | Saved per turn, estimated                                                   | Kind                        | Holds only if                                         |
| ----- | ----------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------- |
| A1    | Log each request's block hashes beside `promptCaching`            | 0, and it decides between A2 to A5                                          | Measurement                 | Nothing                                               |
| 1. A2 | Send a Fireworks session-affinity key per conversation            | Up to about 91,000 to 96,000                                                | Uncached to cache read      | The model runs on Fireworks, and routing is the cause |
| 2. A3 | Move the volatile tier after history, as an unstored tail message | Up to the history, about 68,000 to 87,000, on turns where that tier changed | Uncached to cache read      | The provider caches beyond the system messages        |
| 3. A4 | Add a breakpoint on the conversation for Anthropic                | Up to the history, about 68,000 to 87,000                                   | Uncached to cache read      | The model runs on Anthropic                           |
| 4. A5 | Remove time-varying text from prefix blocks                       | Up to the history and context, on turns where only that text moved          | Uncached to cache read      | That text is what changes                             |
| 5. B  | Lower the Helmsman's working budget from 185,904 to about 120,000 | About 39,000                                                                | Sent                        | The prompt scales with the budget                     |
| 6. C  | Clear mid-size tool results sooner                                | Not measured. Each result cleared saves its size less a note of up to 200.  | Sent                        | Mid-size results fill much of history                 |
| 7. D  | Move occasional operations off the pinned tool set                | Up to about 4,000                                                           | Sent, mostly cached already | Nothing                                               |
| 8. E  | Shorten `registerMapping` in the system prompt                    | Up to 4,450                                                                 | Sent, mostly cached already | Nothing                                               |

### What each change risks

**A1, log the block hashes.** It saves nothing alone. It adds a few fields to each turn's output or log. The risk is small: the hashes are computed already, and only recording them is new.

**A2, a Fireworks affinity key.** Fireworks' documentation describes the key, and this document has not tested it. Pinning one conversation to a replica may concentrate load there. It does nothing if the cause is content, and nothing on another provider.

**A3, the volatile tier after history.** The attention block moves from a system message to a user-role message at the tail, as host context did under Plan 348 §5.5. Its instructions may then carry less weight with the model. A model may also weigh recent text more, which may change how it acts on attention items. The block must stay unstored, or it would grow history each turn. Tests that pin the message order would change.

**A4, an Anthropic conversation breakpoint.** Anthropic allows four breakpoints, and the tools and three system tiers already use them all. So one system tier would lose its breakpoint. By Anthropic's published prices, a cache write costs more than an uncached read: 1.25 times for five minutes and 2 times for an hour. So a turn that is never followed pays more than today. It helps only on Anthropic.

**A5, no time-varying text in prefix blocks.** This text moves with time or with routine writes:

- "proposed 3m ago" and its like in the attention block.
- A trigger's `nextFireAt` and `lastFiredAt` in `SpaceContext`.
- A schedule's `nextFireAt` in `FlowRunContext`.
- The index note's `updatedAt` in `SpaceContext`.

Without it the agent loses a sense of time, unless absolute times replace it. The current time note at the tail can serve that. An item shown once and then consumed still changes the attention block, so A5 does not replace A3.

**B, a smaller working budget.** The saving assumes the prompt scales with the budget: 111,060 × 120,000 ÷ 185,904 is about 71,700. More clears mean more rewrites of history, each a cache miss from that point. More re-reads of cleared results may follow, and each costs a turn. More compaction means more summary calls and lost detail. A long run may lose its working set. Once A2 to A5 land, B saves less money, because the tokens it removes would by then be billed at the cached rate. The budget is one constant for every agent today, so a Helmsman-only budget needs a per-role setting.

**C, clear mid-size results sooner.** This means lowering `LARGE_RESULT_MIN_TOKENS` from 2,000, or the 12,288-character pass-through limit. The saving depends on how big the results are, and that distribution has not been measured. A cleared result the agent still needs costs a turn and the result again. The comment on `LARGE_RESULT_MIN_TOKENS` gives that reason for the limit.

**D, fewer pinned tools.** Every promotion costs a turn, about 111,000 tokens at today's plateau. It also changes the tool schemas, so the whole prefix misses once. One extra promotion therefore costs more than many turns of this saving. The saved tokens are mostly cached already, so the price falls by little.

**E, a shorter system prompt.** Moving guidance into operation pitfalls and schemas is the direction `CLAUDE.md` asks for. Behaviour may drift where the prose taught something no schema carries. The saved tokens are mostly cached already.

### Outside the per-turn ranking

- **Fewer turns.** Each tool call costs one turn and so one full prompt: 308 calls in 329 turns. Each avoided turn saves about 111,000 sent tokens at the plateau. The Helmsman may already call five tools at once (`maxParallel: 5`). How often it does, and which turns could merge, has not been measured.
- **Record a live conversation's spend.** This saves no tokens. Today an operator cannot see the spend of a conversation that never ends. Postgres is written by the terminal flush, as `CLAUDE.md` describes, and this conversation has not ended. Each turn already returns its usage, so the numbers exist before then.

### What the price may be

Catalog prices give a sense of scale. The model of the measured conversation is unknown, so both rows are illustrations and not measurements.

| Model                                                            | Price a turn today | Price a turn with 6,000 uncached |
| ---------------------------------------------------------------- | ------------------ | -------------------------------- |
| `glm-flash` ($0.15, $0.03 cached, $0.50 completion, per million) | about $0.015       | about $0.004                     |
| `glm-pro` ($1.40, $0.26 cached, $4.40 completion, per million)   | about $0.14        | about $0.037                     |

Both rows take the mean prompt of 111,060 and the mean completion of 367. A cache fix at its ceiling would cut about 72% to 74% of the price of a turn and leave its token count as it was.

## What this document does not settle

- The model and provider of the measured conversation, which the `model` field beside the stored `tokenEstimate` gives. Recommended: read it from the eight measured turns before any candidate is built. A2 holds only on Fireworks, and A4 only on Anthropic.
- The real split of §1, which the stored `tokenEstimate` gives. Recommended: read it in the same pass as the model. History is about 68,000 to 87,000 of 111,060 by the estimate, and the split shows whether C is worth measuring.
- Which block ends the cached prefix, which A1 gives. Recommended: build A1 first. The mean cache read of 14,016 sits near the tool schemas alone, and no content change in the code explains that.
- The Runner and Coach numbers, which a debug read of one session each gives. Recommended: read a Coach session first. Its fixed prompt of about 36,200 tokens is ten times the Runner's 3,700.
- Whether a Fireworks affinity key raises the read share, which only a trial shows. Recommended: run the trial only if the `model` field names Fireworks and A1 shows no block moved on turns that still miss.

## How it is proven

The stored `tokenEstimate` of the same eight turns tests §1. Where it puts tool schemas, the system prompt or history outside the ranges above, §1 is wrong. Where it ranks another item among the three largest, §1 is wrong.

A1 tests §2. Suppose the hashes of tools, system prompt and every context tier stay the same on turns that still read about 14,000 from cache. Then no content change explains the miss, and routing or the provider's own rules remain. Suppose only the volatile hash changes on those turns. Then the cached prefix should hold the tools, the system prompt and the stable context. A read near 14,000 would then mean the token estimates of §2.4 are wrong, or the provider stops short of a matching prefix.
