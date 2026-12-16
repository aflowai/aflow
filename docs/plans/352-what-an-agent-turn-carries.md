# Plan 352 — What an agent turn carries

**Status:** decided. S1 to S5, S6a and S6c are built, and S6b is held. S5 is built and met. It merged as #498, its agent names as #499 and its skill names as #501 (squash `bf43a25d`, 2026-12-16 13:18Z, two rounds). Its exit is met on the operator's ruling of 2026-12-16 13:22Z, and his word closes it. The recorded sample evidences one of the exit's six reads, the agents-and-skills read (§6, the S5 row). The owner's decisions of 2026-12-14 accept S1 to S5 (§6). The owner's decisions of 2026-12-15 make S6 a go as a sourced redesign and add an Anthropic slice after the token slices (§6, the next work). S2 was accepted on the condition that §5.1 now meets. S1's `x-session-affinity` header is built and live since #479. It is keyed to the conversation's run id and sent on each Fireworks request. S1's `prompt_cache_key` body key has merged as PR #483 (`a0881b21`). S1 fails its exit on the interim evidence of 2026-12-15 00:38Z (§6, S1's interim verdict). Once the stack runs #483, the operator's marks of 2026-12-15 grade the header and the body key together (§6, S1's exit on the body key). PR #480, which carries S2, has merged, and the stack has run it since the 01:20Z restart onto `fe395a1c` on 2026-12-15. S3 has merged as PR #485 (squash `5bd81bcb`, 2026-12-15). Its constant, `PROMOTED_TOOL_IDLE_TURNS`, landed with the code that reads it (§3.3). S4 has merged as PR #487 (squash of `ae81d934`, 2026-12-15 10:07Z). Its exit failed, and the S4 exit findings in §3.3 set out its fixes. S6's design document, [352-s6-what-history-a-turn-keeps.md](352-s6-what-history-a-turn-keeps.md), was read and decided by the owner on 2026-12-15. S6a has merged as PR #495 and S6c as PR #496. The owner held S6b, and it is not built. S5's browsable space context was built by `aflow/s5-browsable-space-context`. Its folds open through the `/run/outputs` path of S6a (§4, S5 as built). The operator decided on 2026-12-16 05:42Z that the block names the agents (§4, S5's agent names). The operator verified on 2026-12-16 09:30Z that the block named no skill when nothing was pinned, so it now names every installed skill (§4, S5's skill names). The Anthropic slice's breakpoints are built by `aflow/plan-352-anthropic-cache`. Its usage read-back, its pricing and the attention reminder's role are not built (§6, the Anthropic slice).

**Builds on:** Plan 349 (where Helmsman turn tokens go, options A1 to A5 and B to E), Plan 324 (tool placement, the schema budget and the promoted margin), Plan 351 (agent links, whose linked sessions start cold) and Plan 337 (the decision card).

**Reads with:** the owner's correction of 2026-12-14 18:26Z on measurement, which governs §1. The owner's decisions of 2026-12-14 on the slices, which govern §3 to §6. The owner's exception of 2026-12-15, which allows the 20-call probe of §6. The plan's second exception, `scripts/seed-long-conversation.mjs`, which S6's and the Anthropic slice's exits read (Not done on purpose).

**Leaves alone:** all code outside the files the decision card names, every stored row, the Runner and the Coach surfaces, the model each space runs, and `sessions.total_tokens` and `sessions.total_cost_cents`.

## Decision card

**What changes**

- Today: a long Helmsman turn sends about 99,000 to 129,000 prompt tokens, and a fresh one about 29,000. With no affinity key sent, 44% of prompt tokens were read from cache over 80 turns of one conversation (§1.1). On `fe395a1c`, with the affinity header and S2's appended volatile tier but no body key, 23% were read over 28 turns on 2026-12-15. That is the before window of S1's exit (§6). History is about two thirds of a long turn, and tools a seventh to a sixth.
- After: the stable part of the prompt is read from cache, and the every-turn tool set holds only the basics. The space context names every agent, skill, integration, active plan item and memory root, and folds each one's detail.

**Why**

- Token cost is a real issue in normal operation. Agents work well today, but at a cost the owner wants cut.
- Full Circle carries a large tool set and a large space context. Both are resent on every turn, and most of each goes unused on most turns.
- The cache reads about as far as the tool schemas and stops. The rest of each turn is billed at the full rate.

**What it affects**

- `packages/ai-client`: the Fireworks adapter sends the `x-session-affinity` header and the `prompt_cache_key` body key (S1). The body key merged as PR #483 on 2026-12-14.
- `apps/aflow-executor-ai`: the message order in `conversationStateStore.ts` (S2). S6's design document proposes the cleared-result pointer in `exchangeClearing.ts` and `compaction.ts`, and a Helmsman retention profile in `retentionPolicy.ts`, `conversationStateStore.ts` and `agentTurn.ts` (S6). It leaves the working budget as it is.
- `apps/aflow-orchestrator`: the promoted-tool record, its demotion and the constant `PROMOTED_TOOL_IDLE_TURNS` in `agentTurn.ts`, `catalogToolPromote.ts` and `applyAgentDecision.ts` (S3). Also the awareness block (S4) and `spaceContext.ts` (S5). S6's design document proposes that the Helmsman's turn send its retention profile (S6).
- `packages/cybernetic-runtime`: the attention block, appended after history as a marked message (S2). Also the SpaceContext generation bump after a Store write of skills or agents (S5).
- `packages/server-runtime`: the SpaceContext generation bump after a REST skill write and after a ratified proposal that writes a skill, in `lib/skillWriteInvalidation.ts` and `proposalResolution.ts` (S5).
- `packages/platform-artifacts`: the Helmsman's `coreOperations` and `LOCAL_PINNED_OPERATIONS` (S4).
- `packages/schemas`: `foldSpaceContextForModel`, its kept guidance constants and `purposeLine` in `spaceContextFold.ts`, and the agents section and the skills section's `items` in `spaceContext.ts` (S5). S5 adds no operation, no capability group and no stored column, so `packages/database` gains no migration.
- The help articles that describe the Helmsman's tools and the space context (S4, S5).
- `scripts/seed-long-conversation.mjs`: the seeded 40-turn conversation that S6's exits and the Anthropic slice's exit read (§6). It prints each turn's section split and each model call's usage, resolved model and catalog price. It also prints each turn's cost. It reads the model catalog of `packages/ai-client` and changes nothing there.

**Risks**

- A smaller tool set costs a promotion turn whenever the agent needs a demoted tool. One extra turn costs a whole prompt. Mitigation: the id index in the awareness block, the existing per-space placement control, and the owner's judgement in §3.2.
- A folded space context may hide a detail the agent needed, so it asks or guesses. Mitigation: the top level names every item, so the agent knows what exists. One pinned call opens any detail.
- Moving the attention block after history may give its instructions less weight. Mitigation: S2's exit reads the conversations §1.1 identifies by id after it lands.
- Appending the attention block to history adds tokens on each turn where it changed. Mitigation: after the first copy, only the changed items are appended (§5.1).
- A Fireworks affinity key may concentrate load on one replica. It saves nothing if routing is not the cause.
- A smaller history budget clears and compacts more often, and a long run may lose its working set. Mitigation: S6 is redesigned from the published form first, and its budget changes only as that design's consequence (§6, the next work).

**Open questions**

- Does S6 run at all? Decided by the owner on 2026-12-15: it runs, redone from a sourced design and not as one lower number (§6, the next work).
- What does the plan do if expiry at the provider is the standing cause of zero reads (§6, S1's interim verdict)? No slice addresses expiry. The remedy is a dependable cache, through a TTL, another model or another provider. Whether to send a TTL is the owner's choice. Sending one is a code change in the Fireworks adapter, which sends no TTL today. Recommended: decide once the next read of S1's exit or the owner's probe of §6 has tested expiry.

**Not done on purpose**

- No durable usage record, no per-space roll-up, no cross-conversation analytics, and no new storage, tables, writers or views.
- No benchmarks, sweeps or new instrumentation, with the two exceptions below. Plan 349's A1, logging the block hashes, is instrumentation and is left out.
- The first exception, the owner's of 2026-12-15. The owner directed one bounded probe as the separator between routing failure and expiry. It sends an identical prefix 20 times with the affinity header and 20 times without, and counts `cached_tokens` on each. It costs about half a dollar, and the probe keeps no tooling. It is excepted because the production turn read cannot separate those two causes (§6, S1's interim verdict).
- The second exception, the seed script `scripts/seed-long-conversation.mjs`. It is kept in the repository, because S6's slices and the Anthropic slice read it before and after each change (§6). It is excepted because the live conversation cannot be reproduced. Its file is in the decision card's affected files. The no-benchmarks decision otherwise stands.
- No fix to `sessions.total_tokens` or `total_cost_cents` (§1.3).
- No Anthropic conversation breakpoint (Plan 349 A4) in the token slices. The owner's decision of 2026-12-15 adds it as the Anthropic slice, after the token slices (§6, the next work).
- No change to the Runner, the Coach or a linked session's agent surface.
- No change to host context (Plan 348 §5.5). It keeps its unstored tail message, which is that plan's decision.
- No model change. A cheaper model is the owner's choice per space and is outside this plan.
- No shorter system prompt (Plan 349 E). It sits in the cached prefix once S1 or S2 works.

**Done when**

- The owner has read S6's design document, its own pull request, before any S6 slice is built.
- The missing cells of the baseline in §1.1 have been read from the Timeline and Context tabs.
- Each accepted slice meets its exit in §6.

## 1. The baseline

### 1.1 The representative conversations

One table, read from each conversation's own Timeline and Context tabs. The Timeline gives per turn the prompt tokens, the cached share and the cost. The Context tab (`GET /v1/sessions/:id/chat-history`) gives the current turn's `tokenEstimate` and `toolSurface`.

| Conversation                                           | Space weight | Prompt per turn                   | Cached share | Cost per turn, `glm-flash` | System      | Context      | Tools                                                                                                   | History                | Source                                                                            |
| ------------------------------------------------------ | ------------ | --------------------------------- | ------------ | -------------------------- | ----------- | ------------ | ------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| Full Circle Helmsman, `ef589e68`                       | Heaviest     | 129,375, estimated                | missing      | missing                    | 7,596       | 10,457       | 22,696: 51 active, 31 of 50 pinned, 19 of 20 promoted, 22,490 of 24,000 schema tokens, 121 discoverable | 88,626                 | Owner's read, Context tab 2026-12-14 21:20Z                                       |
| Full Circle, one linked question                       | Heaviest     | 262,691 in 6 turns, about 43,800  | missing      | missing                    | missing     | missing      | missing                                                                                                 | missing                | On record, 2026-12-14                                                             |
| apt115 Helmsman, `ec0d0432`                            | Heavy        | about 99,000, estimated           | missing      | missing                    | 7,600       | 10,100       | 14,300: 34 active, 28 of 50 pinned, 5 of 20 promoted                                                    | 67,000                 | On record, Context tab 2026-12-12. Live read of 2026-12-14 unavailable, see below |
| Plan 349's conversation, 329 turns                     | Not named    | 111,060, mean of the last 8 turns | see below    | about $0.015, derived      | about 7,600 | not measured | 13,795 pinned                                                                                           | about 68,000 to 87,000 | Plan 349, debug read 2026-12-10                                                   |
| Trading Joe, a fresh Helmsman conversation, `c5d479ab` | Medium       | 28,912, after 3 turns             | missing      | missing                    | 7,596       | 4,864        | 13,352: 30 active, 28 pinned, 1 promoted, 13,127 schema tokens, 119 discoverable                        | 3,100                  | Owner's read, Context tab 2026-12-14 21:20Z                                       |
| A fresh conversation, a quiet space                    | Light        | missing                           | missing      | missing                    | missing     | missing      | missing                                                                                                 | missing                | Not read, see below                                                               |

**The cache baseline.** One conversation, the Full Circle Helmsman's own, run `ef589e68`, one evening, 21:47Z to 23:00Z on 2026-12-14, 80 agent turns before #479 went live. 44% of prompt tokens were read from cache. 49 of the 80 turns read under 50%. 36 turns report no `cacheReadTokens` at all, and such a turn counts as zero (appendix). The 80 turns cost $0.756 in total, about $0.0095 a turn. Turns within five minutes of the previous one read 45% from cache. After a longer gap, they read 28%. This measured baseline replaces the 13% this document took from Plan 349's read. It is the unkeyed baseline: the cached share of these 80 turns, with no affinity key sent. It is not the before window of S1's exit. That window reads 23% over 28 turns of 2026-12-15 on `fe395a1c`, with the header and S2's appended volatile tier but no body key (§6).

The apt115 parts are given as recorded: System 7,600, Context 10,100, Tools 14,300 and History 67,000. They already sum to the 99,000 total. The same record also lists 7,600 tokens attributed to no part. That line cannot hold beside the total, so this document reads it as a discrepancy in the source record, not a fifth part. The next read of the Context tab settles which holds, once its route returns a body and not an error.

**Where the cells come from.** This document was written in a sandbox that refused every connection to the stack. Ports 3000, 3001, 3100 and 5433 were listening, and each connection failed with "Operation not permitted". So no conversation was read here. The Full Circle Helmsman and Trading Joe cells were filled from the owner's reads of 2026-12-14 21:20Z. Those reads came from `GET /v1/sessions/:id/chat-history`, the Context tab's source. The Full Circle read also gives a working utilisation of 0.696. For apt115 `ec0d0432` the route answers with an error body of 87 bytes, with keys `error` and `message`. So its live read is unavailable, and the 2026-12-12 figures stand. Each cell still missing is one read of an existing tab, and no slice waits on it.

**What else to read in the same look.** The first tool each conversation called, and each tool it promoted, from its Timeline. The owner judges the always-on set from reads of this kind (§3.2).

### 1.2 What the numbers say

Shares of the apt115 turn of about 99,000 tokens:

| Part    | Tokens | Share | Read from cache today                                    |
| ------- | ------ | ----- | -------------------------------------------------------- |
| History | 67,000 | 68%   | No, by Plan 349's reading                                |
| Tools   | 14,300 | 14%   | Probably. Plan 349's cached read of 14,016 matches them. |
| Context | 10,100 | 10%   | Probably not. It sits after the point the cache stops.   |
| System  | 7,600  | 8%    | Unclear                                                  |

So for a long conversation, history and the cache hit rate are the larger levers. Tools and space context, the two parts the owner named, are a quarter of the turn together.

A fresh conversation reads the other way. The linked question cost about 43,800 tokens a turn over 6 turns in Full Circle. A fixed part like apt115's would be 32,000 of that, about 73%. So for short conversations, tools and space context are the larger levers. The Full Circle Helmsman's split is now read: system 7,596, context 10,457 and tools 22,696, 40,749 together. A linked session starts cold and promotes fewer tools, so its fixed part likely sits below that. The linked question's own split is still missing, so its share is derived and not measured.

**The floor of a turn.** No quiet space has been read yet, so this document holds no quiet-space floor. The lightest conversation read so far is Trading Joe's fresh one, in a Medium space. Its floor is about 26,000 tokens before any history: system 7.6k, tools 13.4k and context 4.9k. A quiet space likely sits below it, and the quiet-space row of §1.1 settles by how much. Every linked question and every fresh conversation pays a floor of this kind per turn.

**Full Circle's promoted set.** In Full Circle the promoted set is full, 19 of 20, and the schema budget is at 94 percent. That set holds about 9,000 tokens, derived: 22,490 schema tokens less a pinned tier of about 13,000 to 14,000, by Trading Joe's 28 pins at 13,127. So S3, demotion, has about 9,000 tokens to recover there. That is more than §3's estimate of about 1,100 for apt115. It breaches no cap. The promoted set is capped by the 24,000-token schema budget less the pinned tier (§3), not by the 8,000 margin alone.

**What a turn costs.** The catalog prices `glm-flash` at $0.15 a million prompt tokens, $0.03 cached and $0.50 completion. A 99,000-token turn with 44% cached, the unkeyed baseline's share over §1.1's 80 turns, then costs about $0.0098. With 85% cached it would cost about $0.0049, about 50% less, for the same tokens. Both figures are derived.

### 1.3 `sessions.total_tokens` and `total_cost_cents`

They read 0 because no code writes them, so this is a gap and not a design. The columns default to 0, and no caller passes them to `SessionRepository.update`. The spend lives in the session's hot-state `usageSummary` and in each `StepSucceeded` event's `usage`, which `readSessionUsage` sums. `evalBatchStore.ts` already says the roll-up "is not populated". `plan/loopMeasure.ts` still reads `sessions.total_cost_cents` for Helmsman wakes, so it reports 0 cents. This plan does not fix it.

## 2. The facets, ranked by saving per risk

Every saving below is per turn and derived from §1. None is measured. "Sent" means fewer tokens sent. "Cached" means the same tokens billed at a fifth of the price.

| Rank | Facet                | Share of a long turn       | Expected saving                                                             | Risk to how the agent works | Switch-back                                |
| ---- | -------------------- | -------------------------- | --------------------------------------------------------------------------- | --------------------------- | ------------------------------------------ |
| 1    | The cache (§5)       | All of it                  | Up to about 41,000 more tokens moved to cached, about 50% of the price      | Low to medium               | Revert one pull request                    |
| 2    | Tools (§3)           | 14%                        | About 8,000 sent, net of the id index                                       | Medium                      | Space Settings placement, per space, today |
| 3    | Space context (§4)   | 10%                        | About 8,000 sent in Full Circle, its 10,457 less a top level of about 2,500 | Medium                      | Revert one pull request                    |
| 4    | History (§6, S6)     | 68%                        | Up to about 39,000 sent at the plateau, by Plan 349's option B              | High                        | One constant                               |
| 5    | Everything else (§7) | Outside the per-turn split | Each avoided turn saves a whole prompt                                      | Varies                      | Varies                                     |

History is the largest part and ranks fourth. Its saving is large, but its risk is the highest, and once the cache works most of it reads at the cached price. The cache ranks first because it cuts the price of every part without changing what the agent sees.

Tools rank above space context although their savings per turn are similar. Tools already have a switch-back an operator can use today, so their risk is lower. Space context probably sits outside today's cached prefix, so its saving is worth more in price until S1 or S2 lands.

_Rejected — rank by share of the turn alone:_ history would then come first at 68%. Its risk is the highest of the five, and once the cache works most of it reads at a fifth of the price.

## 3. Tools

### What a turn carries today

The Helmsman on the local edition pins 28 operations: 23 authored in `cyberneticAgents.ts` and 5 local ones in `helmsmanSurface.ts`. Promoted tools add up to 20 (`MAX_VIRTUAL_TOOLS`), inside the 24,000-token schema budget (`MAX_CAPABILITY_SCHEMA_TOKENS` in `skillDiscovery.ts`). That budget is the 16,000-token pinned budget plus an 8,000-token margin only promoted tools can spend. So the promoted set may pass 8,000 whenever the pinned tier sits under 16,000. The apt115 turn carried 34 active tools at 14,300 tokens, with 122 more discoverable.

A promoted tool never leaves on its own. `lastUsedAtTurn` moves only when the tool is promoted again (`catalogToolPromote.ts`), never when it is called. So the cap of 20 evicts by promotion order, not by use. A long conversation keeps every tool it has promoted, up to that cap.

The awareness block, `DiscoverableTools`, gives the Helmsman counts by step type and tells it to search. So reaching an on-demand tool usually takes three turns: search, promote, call.

### 3.1 The basic always-on set

The basics are the tools without which on-demand tools, cleared results or folded context cannot be reached at all. Each would cost a turn on every conversation that lacked it.

1. **`catalog.tool.search`.** It finds an on-demand tool or an integration endpoint by purpose. Without it the agent knows only ids.
2. **`catalog.tool.promote`.** It loads what search or the id index named, for the next turn. It is the one way an on-demand tool becomes callable.
3. **`catalog.skill.search`.** It finds an installed skill. Running skills is the Helmsman's main job, and no skill summary is pinned by default.
4. **`memory.store.get`.** It re-reads a cleared tool result or a memory document, so folded history stays recoverable. It also serves as the read floor. `withGuaranteedReadOps` adds `memory.run_output.get` only to an agent that pins neither.
5. **`space.context.open`,** proposed for S5 and not built. S5 opens a fold through `memory.store.get`, item 4, on a `/run/outputs/space-context` path (§4, S5 as built). So opening a fold stays one pinned call.

Items 1 to 4 are the pinned floor, `HELMSMAN_PINNED_FLOOR`. The floor is how every other tool, cleared result and skill is reached. So a conversation needs it before it has called anything, and counts cannot earn it. Every other basic follows the conversation's call counts (§3.3, the S4 exit's mechanism). A promotable operation called at least `HELMSMAN_COUNTED_PIN_MIN_CALLS` times, 2, in the recent turns is pinned beside the floor. A counted pin takes only the room the pinned tier has left, so an overflow trims counted pins and never fails the turn. The S4 exit's three run tools, `workflow.run.start`, `workflow.wait` and `workflow.run.detail`, are on demand until their counts pin them.

Two kinds of tool stay outside this rule. Graph tools, such as the hand-off to the Coach, belong to the agent's graph. Connections an operator pins, such as an agent link under Plan 351 D2, are the operator's choice.

_Rejected — basics of `catalog.tool.search` and `catalog.tool.promote` only:_ a cleared tool result or a fold could then be reached only after a promotion turn. `memory.store.get` is already every agent's floor, so leaving it out saves nothing.

_Rejected — apply the basics rule to graph tools and operator pins too:_ a hand-off is how the agent's graph moves, and a pin records the operator's choice for one space. Demoting either would override a decision this plan does not own.

### 3.2 Everything else is on demand by default

The floor of §3.1 is always on. Everything else is on demand by default. A tool joins the floor when a need for it is confirmed from use, by judgement. Within one conversation, its call counts pin a tool too, while the pinned tier has room (§3.3).

The owner judges. The evidence is what the existing tabs show for the conversations §1.1 identifies by id. A tool the Timeline shows promoted early in most of them is a need confirmed from use. So is a tool promoted again soon after S3 dropped it. A tool operators pin in Space Settings in more than one space is a third sign. The owner adds such a tool to the always-on set in a pull request that names the reads it rests on.

The arithmetic frames the judgement and does not replace it. A median tool costs about 225 schema tokens a turn (Plan 324). Over a conversation of a few hundred turns, that is about one turn's prompt, the cost of one promotion. So a tool most conversations promote costs about as much on demand as pinned.

_Rejected — a fixed share of conversations as the line for joining:_ no frequency is measured, so any share would be applied by guess. Its number would then read as measured when it is not.

_Rejected — measure each tool's frequency before judging:_ that needs new instrumentation, which this plan leaves out under the owner's correction on measurement. The Timeline and Context tabs exist today.

Each of today's 28 pinned operations follows. For each row, the rejected alternative is the other placement, and the Reason column says why it lost.

| Operation                                                                      | Decision  | Reason                                                                                                                                         |
| ------------------------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog.tool.search`, `catalog.tool.promote`                                  | Basic     | §3.1                                                                                                                                           |
| `catalog.skill.search`                                                         | Basic     | §3.1                                                                                                                                           |
| `memory.store.get`                                                             | Basic     | §3.1                                                                                                                                           |
| `catalog.tool.list`                                                            | On demand | The id index in the awareness block replaces it.                                                                                               |
| `memory.store.query`                                                           | On demand | It is the likeliest to return. The owner pins it again if the S4 exit reads show it promoted early in the conversations §1.1 identifies by id. |
| `memory.context.list`                                                          | On demand | It lists the standing-note register, an occasional read.                                                                                       |
| `plan.node.get`, `list`, `create`, `update`, `link`                            | On demand | S5 as built names no plan item. `plan.node.list` reads them on demand.                                                                         |
| `workflow.run.start`, `workflow.run.detail`, `workflow.wait`                   | By count  | Hand-pinned at the S4 exit, then moved to the counted pins (§3.3). A conversation that calls one twice in its recent turns pins it.            |
| `workflow.manage.get`, `run.resume`, `run.cancel`                              | On demand | A skill run starts after a skill search. Promoting in the same turn as that search costs no extra turn.                                        |
| `proposal.get`                                                                 | On demand | The attention block lists pending proposals. This is the drill-in.                                                                             |
| `human.chat.ask`, `human.action_center.focus`                                  | On demand | A plain reply reaches the operator in a conversation. The structured ask is occasional.                                                        |
| `search.web.search`, `search.web.fetch`                                        | On demand | Most conversations are about the space, not the web.                                                                                           |
| `host.harness.run`                                                             | On demand | It costs about 2,028 tokens (Plan 324), and most conversations commission no coding work.                                                      |
| `host.file.list`, `host.file.get`, `browser.page.open`, `model.runtime.status` | On demand | These local reads serve some turns, not the start of most conversations.                                                                       |

### 3.3 What changes

- **S3.** A call to a promoted tool records the turn it was called. A promoted tool not called in its last 16 turns leaves the surface. It leaves only on a turn whose tool schemas change anyway, or where retention already rewrites history. So demotion causes no cache miss of its own. The cap of 20 then evicts by use.
- **The 16 is a derived starting value, not a measured one.** It is twice the history floor of 8 (`RECENT_TURNS_FLOOR` in `retentionPolicy.ts`), and nothing else sets it. It is one named constant, `PROMOTED_TOOL_IDLE_TURNS`, in `agentTurn.ts` beside `MAX_VIRTUAL_TOOLS`. The orchestrator does not import the executor's floor, so a comment on the constant says it is twice that floor. The demotion slice introduces the constant, together with the code that reads it and records the call turn. A constant lands with its reader, not before. Measured turn counts of discovery and eviction per conversation length would move it (S3's exit in §6). A tool promoted again soon after it was dropped means the window is too short.
- **S4.** The every-turn set becomes the floor of §3.1 and the counted pins below, and every other operation is on demand by default (§3.2). The awareness block lists every on-demand operation id by group, about 700 tokens, so the agent promotes by id with no search. That cuts the path to an on-demand tool from three turns to two. Integration endpoints stay behind search. Listing them too lost, because a space may bind hundreds.

_Rejected for S3 — a threshold of 8 unused turns, the history floor itself:_ a tool could leave while its last call still sits in the 8 turns retention always keeps (`RECENT_TURNS_FLOOR`). The agent would then read its own recent use of a tool it no longer holds. At 16, that call has been outside the floor's window for 8 turns.

_Rejected for S3 — a threshold of 64 unused turns:_ each unused tool would cost about 225 tokens a turn for 64 turns, about 14,400 tokens, before it leaves. Only the longest conversations would reach the threshold, so S3 would save little in the rest.

_Rejected for S3 — demote a tool on the turn it reaches 16 unused turns:_ that turn's tool schemas change, so the whole prefix misses cache once for each demotion. Waiting for a turn that changes anyway costs nothing.

_Rejected for S3 — lower the cap of 20:_ the cap still evicts by promotion order, so a tool in use can leave while an unused one stays.

_Rejected for S4 — keep the 28 pinned operations and cut only the largest schemas, such as `host.harness.run`:_ that saves part of the 8,900 tokens. It also leaves no default, so the next operation added joins the pinned set unjudged.

_Rejected for S4 — drop the pinned operations with no id index:_ every on-demand tool then takes three turns, search, promote and call. Each extra turn costs a whole prompt, more than the index's 700 tokens.

**Exit findings.** S4's exit failed. Its row in §6 fails a third `catalog.tool.promote` call, and the driving conversation made 3. The basics were cut too far. A Helmsman's working set includes starting runs, waiting on them and verifying them, and promoting on demand. The evidence is the driving conversation after #487 went live, read from its post-#487 window and its compressed summary. That conversation carried 13 tools. It called `workflow.wait` about 40 times, the dominant call, and the loop guard stopped identical repeats twice. It called `workflow.run.detail` 6 times, `catalog.tool.promote` 3 times, `workflow.run.start` 2 times and `memory.store.get` several times. Under the cut-down surface, the failure observed was substitution, not promotion. Wanting `workflow.run.start`, which was not loaded, the model called `workflow.run.detail` four times in a row. It did not promote the tool it needed. The awareness block listed that id, and that alone did not prevent the substitution. So `workflow.run.start`, `workflow.wait` and `workflow.run.detail` joined the basics beside `catalog.tool.promote`. Those pins were set by hand from one conversation's counts. The counted pins below have since replaced them. The loop guard's identical-call warning now names `catalog.tool.promote` when the turn carries it. A call to an operation the turn did not load is refused with the promotion call for its exact id. The refusal names the promotion only for an id this agent may promote. Any other id gets the unknown-tool refusal, which lists the loaded tools.

_Rejected at the S4 exit — pin all 28 operations again:_ it gives back about 10,000 estimated tokens a turn to fix a cut the evidence locates in three tools. `estimateToolSchemaTokens` puts the 28 at 12,966 schema tokens and the seven basics at 2,939. The conversation called `workflow.wait` about 40 times, `workflow.run.detail` 6 times and `workflow.run.start` 2 times. The findings record a count for no other on-demand operation, so only those three join.

_Rejected at the S4 exit — leave the three run tools on demand and rely on the id index:_ the index listed `workflow.run.start`, and the model still called `workflow.run.detail` in its place. A tool needed on most working turns would cost a promotion in nearly every conversation.

_Rejected at the S4 exit — teach promotion only in the refusal, and leave the identical-call warning as it was:_ the observed substitution called a loaded tool, `workflow.run.detail`. No refusal fires on a loaded tool. Only the identical-call warning sees that repeat, so the warning must name the promotion too.

_Rejected at the S4 exit — teach promotion only in the identical-call warning:_ the warning fires only once the same call repeats. A model that names an operation it has not loaded would get no promotion line on its first call. The refusal teaches it on that first call, before any repeat.

_Rejected at the S4 exit — leave the refusal as it was:_ it called the operation an unknown tool and listed only the loaded tools. That points the model at the nearest loaded tool, which is the substitution observed.

**S4's exit finding, 2026-12-15.** S4 is live and has not met its exit. Full Circle's Tools part reads 18 tools and about 9,400 tokens, against 51 and 22,696 in §1.1. That is about 13,000 tokens less a turn. The retired Helmsman conversation `ef589e68` stalled three times on 2026-12-15:

- 11:39Z to 11:59Z, a `workflow.run.detail` loop.
- 14:45Z, a `plan.node.get` loop of four calls.
- 14:46Z, a `workflow.run.start` loop of four calls. One stray run was cancelled.

Three gaps stood at that read. This change closes the first two:

- A demotion was silent. `buildToolsDemotingIdle` returned the demoted ids, and nothing read them. A turn that demotes now carries a `DemotedTools` block in the volatile tier, so it reaches the model as the appended reminder of §5.1. It names each id removed and says each is one `catalog.tool.promote` call away.
- The loop guard's first identical-call warning now lists, as data, the tools the agent called in the last 8 turns that the turn's surface no longer carries (`recentToolsOffSurface`). The catch sits on the loop guard, not on a text matcher, because the guard already holds the surface and the recent calls.
- The basics should follow call counts. The hand-set seven-pin list did not. It pinned the three run tools from one conversation's counts and left `plan.node.update` and the memory writes unpinned. The authored basics pin no echo or learner tool, so such a tool on a live surface comes from the space's placements or its promoted set.

**The basics follow call counts.** A later change closes the third gap. It replaces the hand-set seven-pin list, `HELMSMAN_BASIC_OPERATIONS`, with a list computed on every turn. The mechanism reads no database. The turn builder already holds the conversation's recent tool calls, the loop guard's signature window of the last 8 turns (`SIGNATURE_WINDOW`). `toolCallCounts` counts each tool's calls in that window. `withCountedPins` pins every promotable operation called at least `HELMSMAN_COUNTED_PIN_MIN_CALLS` times, 2, beside the floor. One call is a single use, which the promoted record already carries. A second call shows a tool the agent works with. So the list follows the counts as the agent works, and no list is set by hand.

- **The floor** is `HELMSMAN_PINNED_FLOOR`: `catalog.tool.search`, `catalog.tool.promote`, `catalog.skill.search` and `memory.store.get`, items 1 to 4 of §3.1. Each is how the agent reaches a tool, a cleared result or a skill. A fresh conversation has no counts, so the floor keeps its surface from being bare.
- **The ceiling bounds the counts.** Only an operation in the promotable ceiling is pinned by count, so counts never widen what the agent may reach. The three run tools join that ceiling and leave the authored pins.
- **The operator still wins.** The counted pins are added before the space's placements, so an Off or on-demand placement overrides a count.
- **An overflow trims counted pins.** The assembler admits them after the rest of the pinned tier, most-called first. Each needs a free slot under `MAX_PINNED_TOOLS` and room under `MAX_PINNED_SCHEMA_TOKENS` (`fitCountedPins` in `schemaBudget.ts`). One that fits neither stays off the pinned tier and is logged, as an unloaded promoted tool is. It stays promotable, and a promoted record loads it in the promoted tier. A count is not a setting, so its overflow is no settings error. The floor and every other pinned operation still throw on overflow, because that overflow is a settings error.
- **Exit.** The counted pins pass when four conditions hold. A tool called at least twice in the last 8 turns is pinned beside the floor. A tool never called is not pinned. A fresh conversation pins the floor. An overflow of counted pins trims them, and the turn completes. Any miss fails. The S4 row of §6 reads each condition.
- **A counted pin lapses quietly.** The tool was on the surface when it was called, almost always through promotion. Its promoted record keeps it loaded after its count falls, until S3's 16 idle turns demote it with the `DemotedTools` reminder. A loop-guard pause or a retry restarts the window, so the counts start again from zero.
- **Risk.** A fresh conversation reaches a run tool through one promotion, as before the S4 exit. The substitution the exit observed may recur on that first call. The refusal and the identical-call warning now name the promotion for that case.

_Rejected — read the counts from the stored conversation or from Postgres:_ the signature window is already in the turn's runtime state. A payload or database read would add a round trip to every turn for the same recent calls.

_Rejected — keep the seven pins as the floor:_ the three run tools would stay pinned in conversations that never start a run. The floor holds only what reaches everything else.

_Rejected at the S4 exit — rely on the id index, which lists a demoted tool again:_ the index listed `workflow.run.start`, and the model still called `workflow.run.detail` in its place. A listing says a tool exists, not that the agent has lost one it was using.

_Rejected at the S4 exit — rely on the refusal that now teaches promotion:_ the refusal fires only when the model names the demoted tool. A model that calls a loaded tool in its place gets no refusal, which is the substitution observed.

_Rejected at the S4 exit — note the demotion in the stable context tier:_ that tier is the same for every conversation in one space, and a demotion belongs to one conversation. The note would break the prefix a fresh conversation reads from cache.

### Saving, risk and switch-back

- **Saving.** S4 cuts the pinned set from 28 operations to the seven basics, 12,966 to 2,939 estimated schema tokens. It drops about 10,000 and adds about 700 for the id index, so about 9,300 a turn net. In apt115 that is about 9% of a long turn. S3 saves up to the promoted set: about 1,100 tokens in apt115 and about 9,000 in Full Circle. Its ceiling is the 24,000-token schema budget less the pinned tier, not the 8,000 margin. Tools are probably read from cache today, so S4 saves little in price until the cache work lands. The token count falls either way.
- **Risk.** Each demoted tool the agent needs costs a promotion turn. A promotion changes the tool schemas, so the whole prefix misses once. An agent that does not know a tool exists may answer without it.
- **Switch-back.** For S4, the operator pins any operation again in Space Settings, per space, with the control Plan 324 built. A revert restores the default list. For S3, revert one pull request.

## 4. Space context

### What a turn carries today

`buildSpaceContext` sends one block on every turn. It is rebuilt when a step changes the space, and when its one-hour cache expires. It holds the space and its rules, memory roots and counts, the memory map of up to 50 entries, and up to 15 integrations. It also holds ready repositories, host folders, triggers with their cron schedule and target, compute policy, pinned skill summaries, applets, autonomy and the Store. Beside the data sit six guidance strings that teach memory, integrations, repositories, triggers, host folders and the sandbox. apt115's Context part read 10,100 tokens, and Full Circle's read 10,457.

The memory map's `updatedAt` breaks the cache (Plan 349 §2.3). A trigger's `nextFireAt` and `lastFiredAt` broke it too, while they sat in this stable tier. #481 moved them out. They now ride the current-time note at the tail, which is never stored, so a firing changes no byte of the block.

### What changes (S5)

This section is the design the owner accepted. "S5 as built", below, records where the built slice departs from it, and that record governs S5's exit in §6.

**The principle.** The top level holds what the assistant must know to know itself and what it can do, without opening anything. It mostly will not open things. So names are surfaced and details are folded. Every agent and every skill is named, with a few words on what it is for. So are the integrations, the plan's active items and the memory roots. The detail of each sits in a fold that `space.context.open` opens.

**Each section, surfaced and folded.** One row each says what the top level shows, what it folds, and why.

| Section                  | Surfaced in the top level                                                     | Folded                                                   | Why                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Space                    | Name, one-line description, rules up to 10 as today, and the autonomy posture | Nothing                                                  | They govern every turn.                                                                  |
| Agents                   | Every agent by name, with a few words on what it is for                       | Its prompt, tools, model and schedule                    | The assistant hands work to agents it knows by name. Today the context names no agent.   |
| Skills                   | Every installed skill by name, with a few words on what it is for             | Its `usage` block, inputs and steps                      | Running skills is the Helmsman's main job. Today the context names only the pinned ones. |
| Integrations             | Every bound integration by name, marked where it needs setup                  | Its endpoints, MCP tools and credential detail           | The assistant must know what it can reach. An endpoint list may run to hundreds.         |
| Plan                     | Every active item by title, with its path                                     | A node's body, criteria and links                        | The plan is the work in hand. A body is read only when that item is worked on.           |
| Memory                   | Every memory root by name, with its description where it has one              | A directory's entries, the memory map and the index note | Roots say where knowledge lives. Entries grow with the space and carry times.            |
| Triggers                 | Every schedule and webhook by name                                            | Its cron and input                                       | A name says what fires. Its times ride the current-time note at the tail (#481).         |
| Repositories and folders | Every ready repository and host folder by name                                | Its permissions, branch prefix and merge posture         | The assistant must know where it can work. Its policy matters only once it works there.  |
| Applets                  | Every installed applet by name                                                | Its definition and live instances                        | A name says what it can open. Live instances belong to the attention block.              |
| Compute                  | One line saying whether the sandbox is available                              | Its policy and limits                                    | Whether it can run code is part of what it can do. The limits matter only when it does.  |
| Store                    | One line with its path                                                        | Its listings                                             | The Store holds what the space could install, not what it has.                           |

Each surfaced line names the path that opens its detail. One line says that `space.context.open` opens any path. A few words on what an agent or skill is for means the first sentence of its description, cut at 12 words. A skill an operator pins keeps its summary in the top level, as Plan 324's placement records. No time value sits in the top level, so it stays a stable prefix. The six guidance strings leave the context. What each teaches moves to the `usage.whenToUse` and `pitfalls` of the operations it is about, as `CLAUDE.md` asks.

**The size that results in Full Circle.** This document holds no count of Full Circle's agents, skills, active plan items or memory roots, because no read of them was made here. The known parts are the platform roles and the Coding Loop bundle: four skills, the Local PR Shepherd agent and the GitHub integration. So the counts below are assumed ceilings, and the first Context tab read after S5 replaces them. Each line is estimated at 3.5 characters a token, as the Context tab estimates.

| Part                                                     | Assumed count | Tokens a line | Tokens          |
| -------------------------------------------------------- | ------------- | ------------- | --------------- |
| Space, rules, autonomy, compute, Store and the open line | 1             | about 450     | 450             |
| Agents                                                   | 8             | 25            | 200             |
| Skills                                                   | 30            | 25            | 750             |
| Integrations                                             | 5             | 10            | 50              |
| Active plan items, with their paths                      | 20            | 35            | 700             |
| Memory roots                                             | 10            | 10            | 100             |
| Triggers, repositories, folders and applets              | 25            | 10            | 250             |
| **The top level**                                        |               |               | **about 2,500** |

So Full Circle's top level is about 2,500 estimated tokens, against 10,457 today. That is about 8,000 tokens less a turn.

**The growth test holds per item.** A test holds each line of the top level to one named ceiling, `SPACE_CONTEXT_LINE_TOKEN_CEILING`, of 40 estimated tokens. It also fails on any folded detail found in the top level: a `usage` block, an endpoint, a time value, a memory entry or a plan body. It sets no total. A space with twice the skills gets a skills section twice as long, and every skill stays named.

**One operation to open a fold.** `space.context.open { path }` returns one level: that node's own lines, and each child as one folded line with its path. Paths work the same way for each kind:

- `agents` and `agents/<agentId>` open agents with their tools and schedules.
- `plan` and `plan/<nodeId>` open plan nodes.
- `memory` and `memory/<dir>` open memory directories and the map.
- `skills` and `skills/<slug>` open installed skills with their `usage` blocks.
- `integrations` and `integrations/<bindingId>` open one binding with its lowered endpoints or MCP tools.
- `integrations/<bindingId>/<endpointId>` opens one endpoint, with the tool id that `catalog.tool.promote` takes.
- `triggers` and `triggers/<id>` open schedules and webhooks with their cron and input. Their times stay in the current-time note.

The operation is read-only. It declares `path` as its `readTargetArgs`, so the same-target read rule counts it. It is pinned (§3.1).

_Rejected — one line per section with its count, and every name folded:_ the assistant mostly does not open folds. It would then not know its own agents and skills, and would answer as if it had none.

_Rejected — a fixed total target for the top level, such as 1,500 tokens:_ a total forces counts in place of names as a space grows. The per-line ceiling holds growth per item and keeps every name.

_Rejected — no growth test at all:_ with nothing holding it, details creep back into the top level as sections are added. Today's block grew that way.

_Rejected — return the whole subtree under a path:_ opening `integrations` would return every endpoint of every binding. That is the size the fold exists to avoid.

_Rejected — keep the first 10 entries of the memory map in the top level:_ entries are details, they carry times, and they grow with the space. The roots say where knowledge lives, and the fold holds the entries.

_Rejected — keep the six guidance strings in the top level:_ they are resent on every turn, and each teaches a subject most turns do not touch. In an operation's hints, a string arrives with the operation it is about. S5 as built reverses this for five of them, and "The guidance that stays", below, records why.

_Rejected — virtual paths in `memory.store.get`:_ a stored document and a derived view would share one namespace. Every memory write would then need a refusal for those paths.

_Rejected — fold only the guidance strings:_ that saves a few hundred tokens and makes nothing browsable.

### S5 as built, the browsable space context

The commission for S5 named the fold's opening path: the existing envelope and ref path that S6a made a one-call reopen. So the fold opens through `/run/outputs`, and no `space.context.open` operation, capability group or migration is added.

- **Whose turn folds.** Only the Helmsman's turn carries the folded block. Runners, the Coach and every other role keep the full block, as before S5. They keep it until this plan measures and covers their turns.
- **Where the detail lives.** Each Helmsman turn stores the model-facing space context at its content address. It indexes the stored context in the run's `_tool_outputs` under `space-context`, beside the run's tool results (`helpers/spaceContextFold.ts`). `persistAgentTurnToolSurface` merges that one entry into the run's index, so the turn's first call can open it.
- **What the block carries.** `foldSpaceContextForModel` in `packages/schemas` renders the block. Space, rules, pinned skill summaries, autonomy and navigation stay whole. Agents name each agent with its purpose line, as "S5's agent names" below sets out. Skills name each installed skill with its purpose line, as "S5's skill names" below sets out. Memory names its roots and the size of the memory map. Integrations name each item with its source kind and status. Repositories name each coordinate. Host folders name each folder with its id, access and MCP server count, and the installed harnesses. Triggers name each one with its kind and target. Compute says the sandbox is available and names its egress. Applets name each one with its `artifactId`. The Store names each update with its versions, and each followed update with its outcome and the skills to reconcile.
- **How a fold opens.** Each folded section carries an `open` path, such as `/run/outputs/space-context/triggers`. `memory.store.get { path, view: 'content' }` reads it in one call, and `memory.run_output.get` reads it the same way. The block's `open` line says so. The memory map opens at `/run/outputs/space-context/memories/indexNote`.
- **The guidance that stays.** Integrations keep the line on which items are callable and which wait on the operator. Host folders keep the line that an unlisted folder is refused. Triggers keep the lines that say when to mention them, where their times are and which operations read or stop them. Compute keeps the line that names `compute.sandbox.exec`. Applets keep the line that names `ui.applet.instantiate`. Repositories keep their whole guidance, and autonomy keeps its meaning. Each kept line is one constant, and the full guidance in the fold is composed from it.
- **Why the rejection of kept guidance lost.** §4 rejected keeping the guidance strings in the top level. These lines change behaviour on every turn: they say what is callable and what waits on the operator. An agent that must open a fold to learn that may call what it cannot reach, so they stay in the block. The rejection's cost was a second copy of each string. Each kept line is one shared constant, and the fold's full guidance is composed from it, so no copy exists and that cost no longer applies.
- **A fold nobody could open is not sent.** When the payload store refuses the write, or the turn has no store, the turn carries the whole context.
- **Not built, on purpose.** This slice deliberately leaves out three parts of the design above. #498 also left out the agent list, and "S5's agent names" below builds it.
  - Every installed skill by name. #498 kept the skills section whole, with only the pinned skills named. "S5's skill names" below builds the list.
  - The active plan items. The block names no plan item, because plan items change every turn and the fold would chase them.
  - The per-line ceiling, `SPACE_CONTEXT_LINE_TOKEN_CEILING`, and its growth test. A ceiling needs a growth baseline, and no slice has measured one.
- **Where the guidance lives.** The full text of the six guidance strings stays in the fold, and none moved to an operation's hints. Compaction's threshold (S6b) and the counted pins of #497 are unchanged.
- **Tests.** `helpers/__tests__/spaceContextFold.test.ts` holds the slice's checks. The block names each item and holds no folded detail. Each `open` path resolves to the full section through `resolveMemoryPath`, the path the read operations run. The kept guidance lines survive.

The path reuses the read-only `/run/` namespace, which already refuses writes. So the rejection above of virtual paths in `memory.store.get` does not apply: no stored document shares the namespace.

### S5's agent names

The operator decided on 2026-12-16 05:42Z, quoting the owner: "i should know about agents and skills, their names, and maybe details could be folded". Skills were already named in the block, and agents were not. This is the names-only surface that #498 left undesigned.

- **Which agents.** Every agent of the space, as its agent list shows them. The platform roles come first, from the registry in `packages/platform-artifacts`. Then come the agents the operator made, from the space's `agents` rows, with archived ones left out. No cap applies, so every agent is named. _Rejected — a cap on the section:_ a cap hides an agent from the question the exit asks, what each agent is for. So the section stays uncapped until a measured space makes it dear.
- **The line.** Each agent is one line: its name and its purpose. The name is the stored name. For a platform role it is the definition's `metadata.name`, and for an agent the operator made it is the row's `name`.
- **The purpose line.** `purposeLine` takes the first sentence of the stored description and cuts it at 12 words, as §4 designed. A cut line ends in "…" and never on a comma. A mark with no letter or digit, such as a dash, is not counted as a word. An agent with no description is named with no purpose line. No model writes or rewrites a line, so each one is the record's own words.
- **The fold.** The agents section opens at `/run/outputs/space-context/agents`, as the other sections open. `memory.store.get` or `memory.run_output.get` reads it in one call. It holds each agent's stored record: name, slug, full description and the `target` that `agent.control.delegate` takes. Its guidance says that `agent.manage.get` reads the definition, with its prompt, tools and model.
- **Why the fold holds the record and not the definition.** §4's table folds an agent's prompt, tools, model and schedule. A prompt may run to thousands of tokens, and the whole context sits in the session's hot state. So the fold holds the record, and `agent.manage.get` reads the definition in one call. Each schedule is already in the triggers fold, with its target.
- **Whose turn names them.** Only the Helmsman's block names the agents. `spaceContextBlockForTurn` leaves the agents section out of every other role's block, so a Runner, the Coach and every other role carry the whole block they carried before. A Helmsman turn whose store refuses the write carries the whole context, the agents section with it.
- **Freshness.** The section is built with the rest of the context, so it follows the context's one-hour cache and its generation counter. An agent create, update or archive invalidates that cache, as the other space writes do. In a run, `stepResultInvalidatesSpaceContext` matches `agent.manage.create`, `agent.manage.update` and `agent.manage.delete`. The result path then clears the run's cache and bumps the space's generation. The agent routes in `routes/flows.ts` bump the generation after a publish, an edit or an archive. So the next turn's block names an agent made a turn earlier and drops an archived one. _Rejected — a stale cache in a running conversation:_ the guidance says the block names every agent of the space. A block that misses a new agent or keeps an archived one makes that line false until the cache expires.
- **Still parked.** The active plan items and the per-line ceiling stay parked, for the reasons "Not built, on purpose" records above.
- **Tests.** The same test file holds the exit check. The block names every agent of the space, the platform roles and the operator's agents. Each purpose line is `purposeLine` of the stored description and is found word for word in it. The rendered block alone holds every name and purpose line, so no fold is needed to answer. The agents fold resolves to the full record of each agent. Another role's block holds no agents section and is otherwise unchanged.

_Rejected — a purpose line a model writes:_ the owner asked for the agents' own names and purposes. A written line drifts from the record and costs a model call each time an agent changes.

_Rejected — the whole description in the block:_ a description runs to several sentences, and the first says what the agent is for. The rest is detail and sits in the fold.

_Rejected — name only, with the purpose folded:_ the exit asks what each agent is for. An answer that needs a fold opened per agent fails it.

_Rejected — the agents section for every role:_ the commission leaves the other roles' whole block alone, and no slice has measured those turns.

### S5's skill names

The operator verified on 2026-12-16 09:30Z that a fresh conversation named four skills only from the attention block's usage lines and could not name the other two. The skills section named only pinned skills, and nothing was pinned. The owner requires knowing agents and skills by name with no tool call.

- **Which skills.** Every skill counted in the section's `total`: the platform skills and the space's installed skills, with archived and abandoned ones left out. A skill set Off is left out, as `total` and search leave it out. No cap applies, for the reason the agents section gives. _Rejected — name only the pinned skills:_ with nothing pinned, the block names no skill. That is the failure the operator verified at 09:30Z.
- **One read.** `buildInstalledSkillAwareness` reads the skills in one `querySkillDiscovery` call with `limit: 'all'`, and the pinned summaries are drawn from that same read. _Rejected — a second read for the list beside the pinned read:_ it adds a query to every build. Two reads can also disagree, so a pinned skill could be missing from the list.
- **The line.** Each skill is one line: its stored name and its `purposeLine`, the same rule as an agent's. Every line comes from the skill's `skill_discovery` record. _Rejected — a purpose line drawn from usage counts:_ a count says how often a skill ran, not what it is for. The operator's 09:30Z conversation answered from those usage lines and could not name what the rest were for. _Rejected — a purpose line a model writes:_ no model runs in the write path of a skill. A written line would add a model call to each skill write, and it drifts from the record, as the agents section records.
- **The fold.** The skills section opens at `/run/outputs/space-context/skills`. It holds each skill's slug, name, full description, mode, status, origin and `usage` summary, beside the pinned summaries. `workflow.manage.get` with `view: 'invocation'` returns the input contracts, as before. _Rejected — the whole description and usage in the block:_ the first sentence says what a skill is for. The rest is detail, and the block would grow with every skill installed.
- **The pinned summaries stay.** Each pinned skill keeps its full summary in the block, on top of its line. The block's skills guidance, `NAMED_SKILLS_GUIDANCE`, says that every installed skill is named. _Rejected — replace the pinned summaries with the lines:_ the operator pins a skill to keep its usage in front of the Helmsman on every turn. A purpose line drops the `whenToUse` and `next` that the pin keeps.
- **Whose turn names them.** Only the Helmsman's block names every skill. `spaceContextBlockForTurn` drops the section's `items` from every other role's block, and keeps each key in its place, so their block is unchanged. _Rejected — the skill lines for every role:_ the reason is the agents section's. The commission leaves the other roles' block alone, and no slice has measured those turns.
- **Freshness.** A skill install, update or archive moves the space's generation. In a run, a skill write is a `workflow` or `memory` step, and both already invalidate. The Store paths call `invalidateSpaceContextForStoreWrites` after commit. It counts the skills and agents each bundle install, Store update, uninstall or template install wrote. The REST skill routes, create, clone, edit, activation, authoring save, archive, unarchive and purge, bump the generation before their reply (`lib/skillWriteInvalidation.ts`). A ratified proposal that creates or revises a skill bumps it too, once its apply has committed (`ratifyProposal`, through `invalidateSpaceContextOnRatifiedSkillWrite`). That covers a composed skill and a Coach revision, from the proposals route and from the Action Center. A ratified Store install is left to the Store path, which already bumps. _Rejected — leave the block stale until the one-hour TTL:_ the guidance says every installed skill is named. A block that misses a new skill, or keeps an old purpose line, makes that line false, and the Helmsman may tell the operator a skill does not exist. _Rejected — rebuild the context on every turn instead of caching it:_ each turn would read the whole skill library again. Any change it picked up would also rewrite the stable context tier, which the provider reads from cache, and so undo the cached prefix that S1 and S2 built.
- **A deploy that changes the shape.** A running conversation rebuilds its cached context on three events only: the one-hour TTL passes since the last build, the space's generation moves, or its own run writes the space. A deploy is none of these. A cached context from before a new section parses as the current schema, because each section is optional. So a conversation could carry the old shape for up to an hour after its last rebuild. Each cache now records `spaceContextShape`, a hash of the `SpaceContextSchema` JSON Schema (`helpers/spaceContextShape.ts`). `readCachedSpaceContext` rebuilds a cache whose shape differs. A schema change therefore rebuilds every running conversation's block on its next turn. A change to a builder or a guidance string that leaves the schema alone still waits for the TTL or a generation move. _Rejected — bump every space's generation at startup:_ that walks every tenant's spaces, and its cost grows with the spaces stored. It also rebuilds every block on every deploy, even one that leaves the schema alone.
- **Tests.** `spaceContextFold.test.ts` holds the exit check. The block names every installed skill, each with `purposeLine` of its stored description. The rendered block alone answers what each agent and skill is for. The skills fold resolves to each skill's record, and another role's block holds no skill lines. `spaceContext.test.ts` covers the shape check. The Store tests cover the bump on a skill install, update and archive. `lib/__tests__/skillWriteInvalidation.test.ts` covers the REST routes. `services/cybernetic/__tests__/ratifyProposalSpaceContext.test.ts` ratifies a skill-revising proposal and asserts the generation moved. It also asserts that a proposal writing no skill, or a stale one, leaves the generation alone.

### An unreachable MCP server (follow-on defect)

The operator found on 2026-12-16 that a turn calling a planner MCP server that was down failed silently. The reply named neither the server nor the cause, nothing was logged, and the integrations list still showed the server as available. The MCP executor failed a connect as an `internal` error, and `toAgentToolError` hides an internal error's message from the agent.

- **The reply.** `classifyUnreachable` (`apps/aflow-executor-mcp/src/handlers/unreachable.ts`) reads the cause from the transport error and its `cause` chain: a refused connection, a timeout, DNS, a closed connection, an unreachable network, or a gateway's 502, 503 or 504. Such a failure becomes a `provider` error that names the server and the cause. It says whether the tool ran, and hedges when the call failed in flight. It is not retryable, so the orchestrator does not send it again. _Rejected — a `transient` error:_ the agent reads only "temporary issue" from one, which names nothing.
- **The log.** The executor logs `MCP server unreachable` on the step logger, every tool-call error's lane. The line names the server, binding, tool, cause, space and session.
- **The mark.** A failed call writes the binding to one Redis hash per space (`StreamKeys.mcpUnreachableKey`). The next call that succeeds deletes it, a refresh of the tools included. A new mark or a clear moves the space's generation, so every live conversation reads it on its next turn. No loop probes a server. _Rejected — a Postgres column:_ clearing it would add a database write to every successful call.
- **What reads the mark.** `SpaceContext.integrations` lists a marked bound server as `unreachable` with the mark. The fold names its cause. The integrations page shows **Unreachable** with the cause. Tool discovery and promotion never read the mark, so the server's tools stay listed and callable, and a call can clear the mark.

### Saving, risk and switch-back

- **Saving.** About 8,000 tokens a turn in Full Circle, its 10,457 less a top level of about 2,500. The context probably sits outside today's cached prefix, so the cut saves at the full price now. Taking time values out of it also removes a cache breaker.
- **Risk.** Each fold opened costs a turn. An agent that does not open a fold may get a detail wrong, though it knows the item exists. A guidance sentence left only in a fold is read only once that fold is opened. A new item in a section the block names changes the block, so each conversation of the space rereads from there once.
- **Switch-back.** Revert one pull request.

## 5. The cache

### What a turn carries today

`assembleRequest` sends tools, then the system prompt, the stable context tier, the run-stable tier, the volatile tier, history and an unstored tail. The volatile tier holds the attention block and any loop or interrupt notice. It sits before history, so any change in it makes the provider reread all of history uncached. Plan 349 found the cached read near 14,000 tokens a turn, about the size of the tool schemas. Since #479 the Fireworks adapter sends `x-session-affinity`, set to the conversation's run id, on every Fireworks request.

**Why the cached share is 44 percent: known and supposed.** Known: 44% of prompt tokens were read from cache over the 80 unkeyed turns of §1.1, and 36 of those turns read nothing. Turns after a gap longer than five minutes read 28%, against 45% after a short gap. Supposed before S1: that routing across Fireworks replicas causes the misses, because no affinity key was sent. S1's exit tests that supposition, and its interim read fell under 50% (§6). The appendix sorts each cause the code supports into three classes.

**Whether concurrent conversations invalidate each other's cache today.** At the provider, they do not overwrite each other. Fireworks matches an exact prefix and evicts the oldest entries first, so they compete only for room, and whether they evict each other under load is not known. In this platform's own request, they can. A space-visible change in one run bumps the space's generation, so every other conversation of the space rebuilds its `SpaceContext` (`readCachedSpaceContext` in `spaceContext.ts`). If the content moved, that conversation rereads its context and history uncached. A run or proposal that moves also changes the attention block of every Helmsman conversation of the space. How often either happens is not measured.

### 5.1 What providers and harnesses publish about per-turn context

The owner accepted S2 on the condition that it follows the published form. Each source below was read on 2026-12-14.

| Source                                                                                                                       | Where per-turn context goes                                                                                 | Role                                  | How it is marked                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- |
| Fireworks, Prompt caching guide (docs.fireworks.ai/guides/prompt-caching)                                                    | Static content first, variable content last. Its third option moves the current time into the user message. | User                                  | Plain labelled text, such as "Current time:"                                                 |
| OpenAI, Prompt caching guide (platform.openai.com/docs/guides/prompt-caching)                                                | Timestamps and other dynamic content at the end, or in later conversation messages                          | Not prescribed                        | Not prescribed                                                                               |
| Anthropic, Mid-conversation system messages (platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages) | Appended at the end of the history. A sent one is never edited, and a changed instruction is appended anew. | System, on the Claude models it names | The role itself. Turn-scoped messages carry `clear_at` and are resent verbatim once cleared. |
| Claude Code, glossary entry "System reminder" (code.claude.com/docs/en/glossary)                                             | Inserted into the conversation where it arose, and kept there                                               | User, or system on some models        | Wrapped in `<system-reminder>` tags                                                          |
| OpenAI Codex CLI, `codex-rs/core/src/context` (github.com/openai/codex)                                                      | Appended as a new message when the state changed, rendered as the change since the last copy                | Developer or user                     | Wrapped in a named tag, such as `<current_time_reminder>`                                    |
| Manus, "Context Engineering for AI Agents" (manus.im/blog)                                                                   | No timestamp in the prefix. The context is append-only. Objectives are recited at its end.                  | Not prescribed                        | Not prescribed                                                                               |

**The published form.** Every source puts per-turn changing context after the stable content, at the end. No source edits a message already sent. Those that say how, Anthropic, Claude Code, Codex and Manus, append a new one when the state changes and keep the old. The harnesses wrap it in a named tag. Where the model offers no mid-conversation system or developer role, it goes in a user-role message, as Fireworks' guide shows. This plan calls that form the appended reminder.

**How it differs from this plan's earlier form.** The placement and the user role match. Two parts differ. The earlier form rebuilt one unstored tail message on every turn and dropped the last one, where the published form appends and keeps. The earlier form named no mark. So S2 changes to the appended reminder.

_Rejected for S2 — a mid-conversation system-role message, as Anthropic publishes:_ the default model runs on Fireworks, whose guide names no such role. Anthropic also warns against untrusted text in a system message. The attention block carries summaries that models wrote.

_Rejected for S2 — keep the unstored tail:_ it differs from the published form. History would then not show what the model read when it answered. The sources keep that record.

### What changes

- **S1, Plan 349 A2.** The Fireworks adapter sends the session-affinity key Fireworks documents in two places. The `x-session-affinity` header, set to the conversation's run id, is built and live since #479. The `prompt_cache_key` body key, set to the conversation id, merged as PR #483 on 2026-12-14, and the adapter sends it. If routing is the cause, the conversation's prefix stays on one replica and is read from cache. S1's verdict is the recorded fail of 2026-12-15 00:38Z (§6). Once the stack runs #483, the operator's marks of 2026-12-15 grade the header and the body key together (§6).
- **S2, Plan 349 A3 and A5, as the appended reminder of §5.1.** The volatile tier leaves the system messages before history. On each turn where it changed, it is appended after the newest message as a user-role message wrapped in `<helmsman_attention>` tags. It is stored in history like any other message and never edited. The first copy holds the whole block, and each later copy holds only the items added, changed or removed since the last one. After a compaction, the next copy holds the whole block again. A turn where nothing changed appends nothing. Relative times leave every prefix block. "Proposed 3m ago" becomes an absolute time. The current-time note at the tail carries the clock, and the triggers' times ride it there (#481). They do not move into the triggers fold of §4.

The stable part is then tools, system prompt and the space's top level, in that order. It is the same for every conversation in one space, so a fresh conversation reads it from cache too.

_Rejected for S1 — set the affinity key to the space id:_ every conversation of one space would share one replica, the load risk of S1 at a larger scale. Most of a long turn is the conversation's own history, which a shared key does not help.

_Rejected for S1 — the Anthropic conversation breakpoint (Plan 349 A4):_ the default model runs on Fireworks, so the breakpoint does not reach the turns this plan measures. The owner's decision of 2026-12-15 takes it up as the Anthropic slice, after the token slices (§6).

_Rejected for S2 — keep the volatile tier before history and change it less often:_ any change still makes the provider reread all of history uncached. The attention block changes whenever the operator or a run acts, so the misses stay.

_Rejected for S2 — take the attention block off the turn and let the agent read it with a tool:_ each look then costs a turn. An agent that does not look may miss a pending item.

_Rejected for S2 — round relative times to coarser steps, such as "today":_ the text still changes at each step's edge and breaks the prefix there. It also loses the precision the agent reads.

### Saving, risk and switch-back

- **Saving.** Up to about 85,000 of 99,000 tokens a turn read from cache, against about 44,000 at the unkeyed baseline of §1.1. That is about 50% of the price. S1 reaches that only if routing is the cause. S2 reaches it on turns where the volatile tier moved. The token count stays as it was.
- **Risk.** S1 may concentrate load on one replica, and it does nothing on another provider. S2 may give the attention block's instructions less weight, because a user-role message after history reads differently from a system message. Each appended copy also adds to history. Appending only the changed items keeps that growth small.
- **Switch-back.** Revert one pull request each. Tests that pin the message order change with S2 and change back with its revert.

## 6. Slices

Ordered by saving per risk. Each is one pull request and can be reverted alone. Each exit is one read of the Timeline and Context tabs after the merge. S1's exit reads the two windows of the operator's marks of 2026-12-15, set out below the table. Every other exit reads about ten turns of the conversations §1.1 identifies by id: Full Circle `ef589e68`, apt115 `ec0d0432` and Trading Joe `c5d479ab`. The other three rows carry no id, so no exit reads them. Where an exit names a long Helmsman conversation, it reads Full Circle `ef589e68`, whose turn reads 129,375 tokens.

**Blocked: apt115's live Context read.** apt115's Context route answers with the error body §1.1 records, so no exit can read its Context tab today. Its Context baseline is the stored 2026-12-12 figures in §1.1: Tools 14,300, Context 10,100 and History 67,000. Its Timeline read stays in each exit. A condition that needs apt115's live Context read is blocked, not failed, and the slice passes on its other conditions. That condition counts again once the route returns a body with `tokenEstimate` and `toolSurface`.

The S2 exit and the S5 exit each also send one plain message per conversation. No other exit needs a new tool. The S6 and Anthropic exits read `scripts/seed-long-conversation.mjs`, added by this plan as the second exception to §8, beside the 20-call probe. The decision card names its file among the affected files.

| Slice | Change                                                                                                                                                                                                                                | Expected saving per turn                           | Exit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1    | The Fireworks adapter sends the `x-session-affinity` header, built in #479, and the `prompt_cache_key` body key, merged as PR #483 on 2026-12-14, per conversation.                                                                   | Up to about 50% of the price, or nothing           | S1's verdict is the recorded fail of 2026-12-15 00:38Z, the interim verdict below. Once the stack runs #483, the operator's marks of 2026-12-15 grade the header and the body key together. They sit below the table, under S1's exit on the body key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| S2    | The volatile tier is appended after the newest message as the appended reminder of §5.1, and no relative time sits in a prefix block.                                                                                                 | Up to history, on turns where that tier moved      | Pass: over ten turns of Full Circle `ef589e68`, the mean cached share on the Timeline is at least 50% on turns whose attention block changed, against the unkeyed 44% of §1.1's 80 turns. The Context tab shows each change as a `<helmsman_attention>` user-role message after the newest message, and no earlier copy edited. Then one message asks what is pending, and the reply names each pending item the attention block lists. Any miss fails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| S3    | A call records its turn. A promoted tool unused for `PROMOTED_TOOL_IDLE_TURNS` turns, 16 to start, leaves on a turn whose surface changes anyway.                                                                                     | Up to the promoted set, about 9,000 in Full Circle | Pass: over ten turns of Full Circle `ef589e68`, on each turn whose tool surface changed, the Context tab lists no promoted tool that the Timeline shows uncalled for more than 16 turns. No tool is promoted twice in those ten turns. Either miss fails. The 16 is derived, not measured. The evidence that would move it is measured turn counts of discovery and eviction per conversation length. A tool promoted again soon after it was dropped, within the ten turns read, is one such count. It means the window is too short, and the constant rises.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| S4    | The every-turn set becomes the floor of §3.1 and the counted pins of §3.3, everything else is on demand by default, and the awareness block lists on-demand ids by group. A counted pin takes only the room the pinned tier has left. | About 9,300 sent                                   | Pass: in each of the three conversations §1.1 identifies by id, the Context tab's Tools part reads at least 6,000 tokens below its §1.1 cell. So Full Circle `ef589e68` reads at most 16,696 and Trading Joe `c5d479ab` at most 7,352. apt115 `ec0d0432` reads at most 8,300, 6,000 below its stored 14,300 of 2026-12-12. That condition is blocked on its Context route's error until the route is fixed. Over the ten turns, the Timeline of each of the three shows at most two `catalog.tool.promote` calls. A smaller fall or a third promotion fails. A tool promoted early in all three is evidence for the owner's judgement in §3.2, not a failure. The counted pins pass on four reads. On each turn of Full Circle `ef589e68`, the Context tab lists as pinned, beside the floor, each promotable tool the Timeline shows called at least twice in the last 8 turns. It lists as pinned no tool the Timeline shows never called, unless the operator pinned it. A fresh conversation's Context tab lists the four floor tools as pinned. The tests `trims counted pins past the pinned ceiling instead of throwing, and keeps the floor` and `trims counted pins past MAX_TOTAL_TOOLS instead of throwing` in `buildAvailableTools.test.ts` pass. A missed pin, a pin with no count behind it, a missing floor tool or a turn failed by a count fails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| S5    | The space context names each item with the state it routes on, and folds each section's detail behind an `open` path under `/run/outputs/space-context`, as §4's "S5 as built" records. Built in #498, #499 and #501.                 | About 8,000 sent in Full Circle                    | Met on the operator's ruling of 2026-12-16 13:22Z. His word is the authority that closes this exit. The recorded sample evidences one of the six reads below, the agents-and-skills read. A fresh Helmsman conversation, `057526f4`, named all five agents and all six skills with their purposes from its SpaceContext block alone. It made no tool call and opened no fold. No sample is recorded for the other five reads, which rest on the operator's ruling alone. They are the Context tab's `open` paths and agent purpose lines, the two purpose-line tests, the fold-detail reply, the kept guidance lines and the store-refusal test. Pass on six reads. In Full Circle `ef589e68`'s Context tab, each folded section of the space context carries an `open` path, such as `/run/outputs/space-context/triggers`. The block names each agent of the Agents page with its purpose line, the first sentence of its stored description cut at 12 words. Then one message asks "what agents and skills do you have and what is each for". The reply names each agent and each skill the block names, and says what each is for as the block says it. The Timeline shows no `memory.store.get` or `memory.run_output.get` call before that reply. The recorded read of this message ran in the fresh Helmsman conversation `057526f4`, not in `ef589e68`. The tests of `the block names every agent with its purpose line` in `spaceContextFold.test.ts` pass, so the block names every agent with its purpose line and the agents fold resolves to each agent's full record. The tests of `the block names every installed skill with its purpose line` pass the same way for skills. Then one message asks about a detail only a fold holds, such as a trigger's cron schedule. The reply gives the value Space Settings show, after one `memory.store.get` or `memory.run_output.get` call on that path on the Timeline. The block still holds the guidance lines on which integrations are callable and which wait on the operator, and the other kept lines §4 names. The test `sends the whole context when the store refuses the write` in `spaceContextFold.test.ts` passes, so a turn whose payload store refuses the write sends the whole context. A section with no `open` path, a fold that takes more than one call, a wrong value or a missing guidance line fails. So does an agent missing from the block, a purpose line not drawn from its stored description, or an answer that opens a fold. The Context part's tokens are recorded against its 10,457 in §1.1 and are not graded, because the built block keeps the pinned skill summaries whole. |
| S6    | The Helmsman's working budget falls from 185,904 to about 120,000 tokens, for the Helmsman only.                                                                                                                                      | Up to about 39,000 sent at the plateau             | Replaced by the owner's decisions of 2026-12-15. The exits of S6's design document, S6's slices and the Anthropic slice sit beside each phase, below the table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

**S1's interim verdict, 2026-12-15 00:38Z.** S1 fails its exit on the interim evidence. Routing is not shown to be the cause of the nothing-cached class. The baseline is the 80 unkeyed turns of §1.1, read 21:47Z to 23:00Z on 2026-12-14, before #479.

- The interim read covers 42 agent turns of the Helmsman conversation `ef589e68`, from 23:00Z on 2026-12-14 to 00:37Z on 2026-12-15, with the affinity key live. They read the header alone, before the body key of #483.
- They read 31% of prompt tokens from cache. 20 turns read nothing, and 12 more read under 50%. A turn cost $0.0122, against about $0.0095 at the baseline.
- The key did not raise the cached share, 31% against the unkeyed 44%. Nothing-cached turns are as frequent with it as without it, 20 of 42 against 36 of 80.
- The read is short of the 80 turns the exit asks for, but it does not point at a pass.

Two causes remain standing (appendix):

- A head change from tool order. The LRU sort is scoped to the virtual tools the session discovered, so a change there gives a partial read, not a zero one.
- Expiry or eviction at the provider. The code sends Fireworks no TTL, so the provider's short default applies. The observed shape fits an entry that expires and is rebuilt: runs at 95 to 100%, then nothing, then runs again.

The next read looks for the observation that separates them:

- A nothing-cached turn should follow a gap longer than the TTL.
- Equal tool surfaces on two consecutive turns, a short gap between them and a zero read point at the provider.
- A changed tool surface points at the head change.

A controlled probe separates a routing or key failure from expiry. The owner directed it on 2026-12-15, as the first of two exceptions to the no-benchmarks decision (Not done on purpose). It sends an identical prefix 20 times with the affinity header and 20 times without, and counts `cached_tokens` on each. Its result lands in this plan when it runs. The second exception is the seed script that S6's and the Anthropic slice's exits read.

**S1's exit on the body key.** PR #483 merged on 2026-12-14. The Fireworks adapter sends `prompt_cache_key` in every chat completion body, set to the conversation id. The operator set these exit marks on 2026-12-15. They grade S1 once the stack runs #483, and until then S1's verdict is the recorded fail of 00:38Z:

- Cached share is one number: the sum of `cacheReadTokens` over the sum of `promptTokens` across the agent turns in the window, a turn without the field counting zero.
- Window after: the first 30 agent turns of the Full Circle Helmsman conversation of the aflowai workspace, after the stack is restarted onto #483.
- Window before: the 28 turns of 01:20Z to 01:40Z on 2026-12-15, in the Full Circle Helmsman conversation of the aflowai workspace, 23 percent. The window ran on `fe395a1c`, which carries #479's affinity header and #480's appended volatile tier of S2, with no body key. So the exit compares `fe395a1c` against `fe395a1c` plus the body key, and the body key is the one change.
- Pass: 50 percent or more. Fail: under 50, and the plan records that this provider's serverless cache did not respond to the header or the body key, with both numbers.

**Two measurements, not one baseline.** The before window's 23 percent is the cached share of 28 turns on 2026-12-15, on `fe395a1c`. That commit carries the `x-session-affinity` header and S2's appended volatile tier, with no body key. The 44% of §1.1 is the cached share of 80 turns of `ef589e68` before #479, with no affinity key sent. S1's exit compares against the 23 percent only. §1.1, S2's exit and the proof section compare against the unkeyed 44%.

**The next work, decided by the owner on 2026-12-15.** History is about 70 percent of a Full Circle turn, so S6 goes ahead of S5. The Anthropic slice follows the token slices. The order is S6's design, S6's slices, S5 and then the Anthropic slice.

**S6, the history budget.** S6 is a go, but not as "lower one number". It is redone the way S2 was. The design document comes first, as its own pull request for the owner to read. It holds three parts:

1. A sourced section, like §5.1, on what the providers and widely used harnesses publish and do about long-conversation history. Its sources are read, not recalled. It covers four subjects:
   - (a) Folding or clearing old tool results: which ones, by size threshold, age or exempt tool. It also covers what is left in their place, and how the agent gets a cleared result back.
   - (b) Summarising or compacting history: when it triggers, whether it runs automatically or on demand, what the summary preserves and what stays verbatim.
   - (c) Notes or memory outside the context as the durable record.
   - (d) How each of (a) to (c) interacts with the prompt cache, since a history rewrite invalidates it.
2. One table. For each subject it sets what Aflow does today against the published form, and names the gaps. Today's rows are clearing, with its 2,000-token floor and its last-8-turns rule, compaction, the working budget and active memory.
3. The slices that close the gaps, each small and reversible, ordered by saving per risk.

The design answers two questions explicitly. Where does folding pay, with its threshold and the basis for that threshold? Does a summarise-on-demand operation belong on the agent's surface? The working budget changes only as a consequence of that design, if at all.

The design starts from the existing tool-result envelope and ref, not new machinery. A tool result reaches the agent as an envelope (`toolResultEnvelope.ts`): status, summary, `outputFields`, and `outputPath` `/run/outputs/<toolCallId>` when the result is stored by reference. A cleared exchange leaves a one-line note with a ref tail (`buildClearedToolLine`, and `formatResultStatus` with `withRefTail`, in `exchangeClearing.ts`). The table's "today" column states exactly what the agent sees for a large result:

- At the moment the result arrives: how much is inline, what is behind the path, and how the agent opens the rest.
- After clearing: what the note shows.
- After clearing: whether the agent can get the result back through the ref today, or only by running the call again.

The gaps are stated against this, and the slices reuse the envelope and the ref.

The design document is [352-s6-what-history-a-turn-keeps.md](352-s6-what-history-a-turn-keeps.md).

_Exit of the design document:_ the owner reads and approves three parts. They are the sourced section, the table of today against the published form with its gaps, and the slices ordered by saving per risk. The document answers both questions explicitly: the folding threshold with its basis, and whether a summarise-on-demand operation belongs on the agent's surface.

_The gap the S6 slices close:_ history is 70 percent of a Full Circle turn's prompt tokens. The figure is measured on this conversation's own turn events. They are the per-turn prompt-token counts the provider reports, attributed to sections by the request build.

_Exit of each S6 slice:_ one read of the seed below, the same section-attributed read before and after the slice. A slice's tests passing is necessary but not sufficient. The read is the exit.

- The seed is `scripts/seed-long-conversation.mjs`. Run it as `AFLOW_API_KEY=<key> node scripts/seed-long-conversation.mjs --space <Full Circle's space id>`.
- The first read, before any S6 slice runs, passes `--first-read`, the default. It exits 1 when history is under 65 percent. Every later read passes `--slice-read`, which has no floor and exits 0 whatever the share.
- It starts one Helmsman conversation and sends 40 operator turns, one after each answer. The turns are fixed in the script and ask for reads only.
- It then reads the last turn's estimate from `GET /v1/sessions/:id/chat-history` and prints four sections: system, context, tools and history.
- System, context and tools are Full Circle's fixed parts as the stack builds them. The 40 operator turns are one sentence each, under 1,500 tokens of history together.
- The seed is valid only if history is at least 65 percent of the estimate on the first read, taken before any S6 slice runs. That is within five points of the gap's 70 percent. Below 65 on that read, the seed is invalid and no slice is read against it.
- The 65 percent gate is a precondition of the seed only. A slice's after-read has no floor of its own. A slice that closes its claimed share lowers history's share, and its after-read still counts.
- A slice's after-read is compared to its before-read and to the slice's claimed share.
- The history-token gap is the history section of the read before the slice. A slice's closed share is that section's fall after the slice, over its value before.

Each S6 slice claims the share in this table. The design document may change a row, with its basis, before the read taken ahead of that slice. A brief restates the row and does not set it.

| S6 slice | Subject of the design                     | Claimed share of the history-token gap | Basis, derived and not measured                                                                                                                                                                                                            |
| -------- | ----------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S6a      | Folding or clearing old tool results, (a) | 0 percent                              | Set by S6's design document. S6a fixes the cleared-result pointer and sends no token. Where history stays, clearing has already taken every eligible result.                                                                               |
| S6b      | Summarising or compacting history, (b)    | At least 25 percent                    | Set by S6's design document. Compaction starts at 102,247 after a clear, so history reads at most 61,498 plus one turn's growth of about 5,000. That is 66,498 against Full Circle's 88,626 (§1.1). A read lower in the cycle closes more. |
| S6c      | Notes or memory outside the context, (c)  | 0 percent                              | A note outside the context removes no history by itself. The claim is that it adds none.                                                                                                                                                   |

A slice that claims an exact share passes when the closed share is within five points of it. A read that misses by more than five points, either way, fails its exit. A slice that claims a floor, such as S6b's "at least 25 percent", passes when the closed share is at least the floor less five points. Its read has no upper limit, because a read lower in S6b's sawtooth closes more.

_Rejected for S6 — read the live Full Circle conversation in place of the seeded 40-turn one:_ the live conversation cannot be reproduced, so a before-read and an after-read would not read the same turns.

_Rejected for S6 — no floor on the seed's history share:_ a seed that is mostly context would then pass, and a slice's share of its history would say little about a Full Circle turn.

_Rejected for S6 — one shared mark for every slice in place of the claimed-share table:_ the slices close different shares of the gap, so one mark fits no slice.

_Rejected for S6 — an exact match to the claimed share in place of the five-point band:_ the read is a character estimate, which cannot support an exact match.

**The Anthropic slice.** Anthropic is fully enabled, as a slice inside this plan after the token slices. On an Anthropic model, the request carries the provider's explicit cache breakpoints at the places S2's order gives:

- After tools, the system prompt and the stable context.
- After the run-stable tier.
- At the end of stored history.

The slice respects the provider's documented limits and lifetimes. It reads usage back, cache read and cache write both, priced as the catalog has them. It also does whatever else that cache needs to be dependable on Anthropic. That includes the attention reminder's role on models that take a mid-conversation system message, which §5.1's table already notes. Which models take breakpoints is catalog data, not a string match in the adapter. No space switches to an Anthropic model.

_The gap the Anthropic slice closes:_ on an Anthropic model the request today already pins the stable tiers. `cacheStrategy` in `agentTurnModel.ts` marks the last tool and each system block: the system prompt, the stable tier and the run-stable tier. `applyCacheStrategy` in `anthropic.ts` places those marks, four at most. Three things stay open. No breakpoint sits at the end of stored history, so no call can read history from the cache. The tool mark and the three system marks spend all four, so no mark is left for a history cut. Which requests carry breakpoints follows a `provider === 'anthropic'` match in `agentTurnModel.ts`, not catalog data.

_The breakpoints, as built on `aflow/plan-352-anthropic-cache`:_ the catalog's `cacheBreakpoints` capability decides which models take breakpoints, and the four Anthropic models carry it. `agentTurnCacheStrategy` in `agentTurnModel.ts` asks for three marks, and `applyCacheStrategy` in `anthropic.ts` places them, four at most. The first sits on the system block that ends the stable context, so it covers the tools and the system prompt. The second sits on the run-stable tier. The third sits on the last block of stored history. `assembleRequest` finds that message, and the newest messages of the turn sit after it. A turn on any other model carries no strategy and no flag, so its request is unchanged. This change leaves the usage read-back, its pricing and the attention reminder's role as they were.

_The TTL each mark carries, as built:_ Anthropic bills a cache write at 1.25 times the base input price under its standard five-minute TTL. It bills a write under the 1h TTL at 2 times. The platform prices every cache write at 1.25 times, whatever its TTL.

- The end-of-history mark always carries the five-minute TTL. History moves every turn, so only the next call reads its entry. The back-to-back turns of a tool loop fall within five minutes, so the five-minute entry covers them at the 1.25 times write. Under the 1h TTL each of those writes would cost 2 times, and the platform would record it at 1.25 times.
- The two system tier marks, after the stable context and after the run-stable tier, take the 1h TTL when the previous turn completed within 10 minutes. Otherwise they take the five-minute TTL. Their prefix stays fixed across turns and across a person's pauses, so a 1h entry is read past five minutes. That reuse horizon justifies the 2 times write.
- A 1h write on a system tier mark is still recorded at 1.25 times, so recorded cost may under-report the call that writes it. Such a write comes only when the stable prefix is cold or has changed.
- Anthropic requires a longer TTL to precede a shorter one. The history mark follows the system marks, so the order holds.

_Exit of the Anthropic slice:_ one read of a conversation run on an Anthropic model. The exit run is arranged with the owner when the slice is ready. These terms fix what is read:

- The space is a scratch space created for the exit run. The owner configures it with an Anthropic model. No space in use switches models.
- The conversation is the one `scripts/seed-long-conversation.mjs` starts in that space, the same seed as S6's exits.
- Run it as `AFLOW_API_KEY=<key> node scripts/seed-long-conversation.mjs --space <scratch space id> --model <Anthropic model id> --slice-read`.
- `--space` names the scratch space. `--model` names the model the owner configured, and the seed exits 1 when any model call reports another model.
- `--slice-read` drops the 65 percent floor, which is a precondition of S6's seed only.
- For every turn in the window, the seed prints the section split: system, context, tools, history, the total and history's share.
- Beside the split, each turn prints the usage read-back's `promptTokens`, `cacheReadTokens` and `cacheWriteTokens`, summed over the turn's model calls and listed per call.
- Each call also prints `resolvedModel`, the catalog model its reported id resolves to, and `completionTokens`. It prints `price`, the catalog prices applied to it per million tokens: `promptPer1M`, `cacheReadPer1M`, `cacheWritePer1M`, `completionPer1M` and `currency`. It prints `cost`, its `promptUsd`, `completionUsd` and `totalUsd` under those prices.
- Beside `cost`, each call prints `recordedCost`, the cost the platform recorded for that call. It is read from the event's usage: `promptCostUsd`, `completionCostUsd` and `totalCostUsd`, printed as `promptUsd`, `completionUsd` and `totalUsd`. It also prints `costBasis`, which is `unpriced` where the platform priced nothing.
- Each turn prints a `cost` line: `promptUsd`, `completionUsd` and `totalUsd` summed over its calls, with `currency` and `unpricedCalls`, the calls on a model the catalog lacks.
- Each call also prints `breakpoints`, where each `cache_control` breakpoint sat in its request: the system section, the tools section or a history cut. The session events record no breakpoint positions, so every call prints `breakpoints: "absent"`.
- So the exit reads the positions from the request build's code path at the commit under test. `cacheStrategy` in `apps/aflow-executor-ai/src/handlers/ai/handlers/agentTurnModel.ts` sets them for each call. `applyCacheStrategy` in `packages/ai-client/src/providers/anthropic.ts` places them, four at most.
- The split, the usage and the cost read from the seed's output. The breakpoint positions read from that code path. The per-call rule reads both, so the warm turn and both pass conditions read both.
- The turn window is the 40 seeded turns. The read is taken on the last of them.
- The rule maps tokens to tiers by breakpoint position, not by model. A stable breakpoint is one that sat on the system or the tools section. A breakpoint at a history cut is not stable.
- The stable prefix is the tools, the system prompt and the context tiers, in the request's order. Its length is the turn's tools, system and context sections in the printed split.
- A breakpoint model is one the catalog marks as taking breakpoints. The reader looks up each call's printed `resolvedModel` in the catalog.
- A call counts as a stable-tier write when four things hold. Its printed `cacheWriteTokens` exceed zero. Its `resolvedModel` is a breakpoint model. The code-path read shows its marks at the three planned positions. Its printed `cacheReadTokens` fall short of the stable prefix under the five-percent reach rule below, so its write starts at or before a stable breakpoint.
- A history-cut write is a separate class. It is a call whose `cacheWriteTokens` exceed zero while its `cacheReadTokens` already reach the stable prefix. Its write lies past the stable breakpoints, at the history cut. The reader counts it, but it is not a stable-tier write.
- A call counts as a stable-tier read when its `resolvedModel` is a breakpoint model and its printed `cacheReadTokens` reach the stable prefix under the five-percent reach rule. A read that stops at the tool breakpoint, short of the stable prefix, is not a stable-tier read.
- The per-call rule reads what the seed prints for that call and the stable prefix length from its turn's printed split. It takes the marks' positions from the code-path read, which fixes where a breakpoint model's marks sit.
- The split is a character estimate, so a read reaches the stable prefix when it is within five percent of the prefix's length or above it.
- The reader applies the rule to each call from its own printed `resolvedModel`, `cacheReadTokens` and `cacheWriteTokens` and its turn's stable prefix length, never from the turn's sums.
- A turn shows a cache read on the stable tiers when one of its calls shows one.
- Warm is the first turn of the window after which every later turn shows a cache read on the stable tiers.

The read passes on all three of these:

- The code-path read at the commit under test shows exactly the three planned positions: after tools, the system prompt and the stable context, after the run-stable tier and at the end of stored history. The pre-slice code fails this, because it marks no history cut. The read also shows catalog data, not the `provider === 'anthropic'` match, deciding which models take breakpoints. On every turn after the warm turn, at least one call prints `cacheReadTokens` above the stable prefix by more than five percent of the prefix's length. No call can show that before the slice, because no breakpoint sits past the stable tiers.
- Over the window's turns after the warm turn, the cached share of prompt tokens is at least 50 percent. That is the same bar S1's exit set.
- On every call, `recordedCost.totalUsd` is within one percent of `cost.totalUsd`, and `recordedCost.costBasis` is `priced`. So the platform records cache read and cache write tokens at the catalog's prices, and the read shows the saving, not only the share.

_Rejected for the Anthropic slice — one breakpoint at the head in place of the three positions:_ it pins nothing on the stable tiers.

_Rejected for the Anthropic slice — read the live production conversation in place of the seeded exit in a scratch space:_ the live conversation cannot be reproduced.

_Rejected for the Anthropic slice — S1's bar restated per turn in place of the 50 percent bar over the warm window:_ no turn meets it on a cold start.

**S6 as first designed.** The owner's decision above replaces the design that follows. It stays as the record of the earlier one-number analysis.

S6 changes one number, `RETENTION_POLICY.workingBudgetTokens` in `apps/aflow-executor-ai/src/handlers/retentionPolicy.ts`. Each claim below can be read against that file and the callers it names.

_What the budget is today:_ `hardBudgetTokens(200_000)`, which is 200,000 less the 4,096 completion reserve and a 5% margin of 10,000 (lines 5 to 20, and 53). That gives 185,904.

_What the budget does:_ it caps no prompt. `turnBudgets` (line 101) and its comment (line 89) say it drives only the clearing trigger, the clearing stop point and the compaction trigger. Only the hard budget forces a clear (`forceClearExcess` in `conversationStateStore.ts`). So a turn above the working budget breaches nothing. It only meets each threshold sooner.

_What clearing measures:_ `pressureTokens` in `agentTurn.ts` is the prompt the provider reported for the turn just answered. That is system, context, tools and history together. Clearing runs after that turn, so it shrinks the next turn's history.

_The thresholds:_ each is a share of the working budget (lines 55 to 59). `clearUnderPressure` in `conversationStateStore.ts` starts above `clearHighWater` and stops at `clearLowWater`. `agentTurn.ts` compacts when the prompt left after clearing stays above `compactHighWater`.

| Threshold                              | Share | At 185,904 | At 120,000 | At 80,000 |
| -------------------------------------- | ----- | ---------- | ---------- | --------- |
| Clearing starts above                  | 55%   | 102,247    | 66,000     | 44,000    |
| Clearing stops at                      | 40%   | 74,362     | 48,000     | 32,000    |
| Compaction starts above, after a clear | 70%   | 130,133    | 84,000     | 56,000    |

_What clearing may take:_ `clearableExchanges` in `exchangeClearing.ts` takes only an exchange with a tool result. It skips the last 8 turns (line 29), the current run, and any result under 2,000 tokens (line 38). A clear must also save at least 1,500 net (line 45). So a pass runs out of candidates, and ends above its stop point, when too little history is eligible.

_At 120,000, on apt115's turn:_ the fixed parts are 32,000 and history is 67,000 (§1.2). The first turn reads 99,000, above 66,000, so clearing starts. It stops at 48,000, which leaves 16,000 of history, if enough history is eligible. A pass that frees less than 15,000 leaves the turn above 84,000, and compaction then runs. History then grows about 18,000, from 16,000 to 34,000, before the prompt passes 66,000 again. So clearing runs in bursts, one for each 18,000 of history growth, not on most turns. Line 56 names that intent: "bursts, not per-turn churn".

_Fit:_ the 99,000 turn is the steady state of today's budget, where it sits below the 102,247 trigger. At 120,000 that steady state ends. After the first burst, turns run between about 48,000 and just over 66,000. That is 33,000 to 51,000 below 99,000, and the 39,000 in the table sits inside that range. 120,000 fits because the fixed 32,000 sits 16,000 below its stop point. A burst can then reach the stop point, and 18,000 of growth separates two bursts. Each clear rewrites history at its note, so the provider reads every later message uncached once (line 41). Bursts keep those misses rare.

_Why the exit can fail:_ today clearing starts only above 102,247. The apt115 turn of about 99,000 sits below it, so no clear runs on it today. Plan 349's 111,060 sits above it, so clearing already starts on that conversation today. So neither a total nor a fall in history alone shows the slice has landed. A `workingBudget` of 185,904 shows it has not. A fall of 10,000 sits well under the 51,000 a full burst removes, so a burst cut short by the last 8 turns still passes. Two turns running above 84,000 show that neither clearing nor compaction holds the turn.

_Rejected for S6 — a budget of about 80,000 tokens:_ its stop point of 32,000 equals apt115's fixed parts. Clearing reaches it only by removing all history, and it never takes the last 8 turns. So every pass clears every eligible exchange and still ends above its stop point. Clearing starts again on any turn whose history passes 12,000, the gap from 32,000 to 44,000. Compaction runs whenever more than 24,000 of history survives a clear, the gap from 32,000 to 56,000. The hysteresis then collapses into the per-turn churn that line 56 exists to prevent. Each clear misses cache once from its note, so misses return on nearly every turn. That is the cost S1 and S2 cut. Fit does not reject 80,000, because the working budget caps no prompt. Its cadence does. 80,000 becomes workable once S4 and S5 cut the fixed parts to about 18,400: 7,600 system, about 2,500 context and at most 8,300 tools. A burst then leaves about 13,600 of history, and 12,000 of growth separates two bursts.

_Rejected for S6 — lower the working budget for every agent:_ the baseline of §1.1 holds Helmsman turns only. No exit here could show the change is safe for the Runner or the Coach.

_Rejected for S6 — decide it now, before S2:_ once S2 lands, history may read from cache at a fifth of its price. Its saving and its risk can be weighed only from the cached share S2 shows.

S1 is small: two keys in `packages/ai-client/src/providers/fireworks.ts`, each with a test that it is sent. The header landed with #479, and the body key with PR #483.

## 7. Everything else the code shows

- **Turns.** Each tool call costs one turn, and each turn resends the whole prompt: 308 calls in 329 turns in Plan 349's conversation. An avoided turn saves more than any per-turn cut here. S4's id index removes one turn from each promotion. S5's folds add one turn for each fold opened. Neither is measured.
- **Linked sessions start cold.** One linked question cost 262,691 tokens in 6 turns on Full Circle. A linked session carries the target's whole Helmsman surface, so S1, S2, S4 and S5 lower it with no change of their own. A lighter answering agent is Plan 351's open question and stays there.
- **The Coach.** Plan 349 put its fixed prompt at about 36,200 tokens from code, 27,719 of them tools. It runs per review, not per turn. This plan leaves its surface as it is (§8).
- **The system prompt.** It is about 7,600 tokens, 4,450 of them `registerMapping`. Once S1 or S2 works it is read from cache, so shortening it saves little in price.

## 8. Left out on purpose

Each item left out says why doing it lost.

- Any durable usage record, per-space roll-up, cross-conversation analytics, storage, table, writer or view. Building one lost, because the Timeline already shows per-turn spend for one conversation.
- Later option, not a slice: persist each turn's usage, or a view of it over time, once the owner wants spend across conversations.
- Benchmarks, sweeps and new instrumentation, Plan 349's A1 included. They lost to reads of existing tabs, under the owner's correction on measurement. There are two exceptions, both recorded under Not done on purpose. The first is the probe the owner directed on 2026-12-15. The second is `scripts/seed-long-conversation.mjs`, kept for S6's and the Anthropic slice's exits (§6).
- Plan 349's A4, the Anthropic breakpoint, in the token slices. It lost there because the default model runs on Fireworks. The owner's decision of 2026-12-15 adds it as the Anthropic slice after them (§6).
- Plan 349's C, clearing mid-size results sooner. It rewrites history more often and misses cache from each rewrite, the risk S6 already carries.
- A fix to `sessions.total_tokens` and `total_cost_cents`. It lost because it cuts no token a turn sends.
- The Runner, the Coach and the agent a linked session runs. Changing them lost, because §1.1 holds no baseline for them. A lighter linked agent is Plan 351's open question.
- A model change. It lost because the model is the owner's choice per space.
- A shorter system prompt. It lost because S1 or S2 puts it in the cached prefix, so shortening it saves little in price.

## How it is proven

The case that fails if this plan is wrong: after S1 and S2, the mean cached share on the Timeline of a long Helmsman conversation stays under 50%, against the unkeyed 44% of §1.1, read over 80 turns with no affinity key sent. Then neither routing nor the volatile tier is the cause, and §5 is wrong. S1 alone is decided by the operator's marks of 2026-12-15. Their before window is a different measurement, 23% over 28 turns of 2026-12-15 on `fe395a1c`, with the header and S2's volatile tier but no body key (§6).

For S4 and S5, the cases that fail are their exits in §6. A Tools part that falls by less than 6,000, or a third promotion in ten turns, shows the always-on set of §3.1 is too small. For S5, a fold that takes more than one call, or a reply that gets a folded value wrong after opening it, shows the `/run/outputs` path does not serve as the fold's opening.

## Appendix: the evidence for the cache classification

**A missing field reads as zero.** `extractUsage` in `packages/ai-client/src/providers/fireworks.ts` (about lines 232 to 254) writes `cacheReadTokens` only when the provider's `cached_tokens` is greater than 0. So a turn with no `cacheReadTokens` read nothing from cache.

**Class (a), nothing cached.** The whole prefix misses, so the break sits at the very start of the prompt, in the model identity or at the provider.

- Model identity change. The head is re-resolved on each turn, and a change in the resolved model misses the whole prefix.
- Routing across replicas. #479's affinity key addresses it only if the provider honours sticky routing on that key.
- Expiry or eviction at the provider. The code sends Fireworks no TTL, so the provider's short default applies. No read has measured it yet. A zero read after a long gap convicts it, and the controlled probe of §6 separates it from a routing or key failure.

**Class (b), the read stops at 28,000 to 36,000 tokens.**

- The volatile tier sat as a system message before history.
- The attention block carried relative times.

**Class (c), history rewrites.** Each one makes every later message miss once.

- Clearing under pressure.
- Compaction.
- The hard-budget pass.
- Dropping an interrupted turn.

**Three more breakers.**

- Head change in the tool surface. A change there breaks the cache from the changed section onward, so it gives a partial read, never zero. The LRU sort is scoped to virtual tools only. A change in the re-resolved model sits in class (a).
- `SpaceContext` carried each trigger's `nextFireAt` and `lastFiredAt` in the stable tier. #481 fixed it.
- The `tool_loop` reasoning strip breaks the cache mid-history (`reasoningContinuity.ts`, about lines 121 to 131).
