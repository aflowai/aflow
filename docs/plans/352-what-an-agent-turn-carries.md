# Plan 352 — What an agent turn carries

**Status:** decided in part, S1 built. The owner's decisions of 2026-12-14 accept S1 to S5 and leave S6 open (§6). S2 was accepted on the condition that §5.1 now meets. S1 sends the `x-session-affinity` header and the `prompt_cache_key` body key, both keyed to the conversation's run id, on each Fireworks request. The header alone failed its earlier exit on the interim read of §6. S1's exit reads the next 30 turns of conversation `ef589e68` after the body key goes live. Its unit is the mean cached share: summed `cached_tokens` over summed `prompt_tokens`, the unit §1.1 already uses. A turn with no cached-token read counts as zero. The plan holds two baselines. 44 percent is unkeyed, over the 80 turns of §1.1 before #479. 31 percent is header-alone, over the 42 turns of §6's interim verdict. Pass: the 30-turn mean cached share is at least 55 percent, 1.25 times the best measured baseline. Fail: it is at or below 31 percent, the header-alone level. The plan then records that this provider's serverless cache does not respond to the key. The lever then passes to the owner as a model or provider choice. Between 32 and 54 percent, the owner reads one further 30 turns and judges the 60-turn mean against the same two marks. Full-hit counting is not used, because the never-cached tail of each turn makes a near-full read unreachable by construction (§5). S3's deliverable so far is this document alone. Its constant, `PROMOTED_TOOL_IDLE_TURNS`, lands in the demotion slice with the code that reads it (§3.3). S2 to S6 are not built.

**Builds on:** Plan 349 (where Helmsman turn tokens go, options A1 to A5 and B to E), Plan 324 (tool placement, the schema budget and the promoted margin), Plan 351 (agent links, whose linked sessions start cold) and Plan 337 (the decision card).

**Reads with:** the owner's correction of 2026-12-14 18:26Z on measurement, which governs §1. The owner's decisions of 2026-12-14 on the slices, which govern §3 to §6. The owner's exception of 2026-12-15, which allows the one probe of §6 (Not done on purpose).

**Leaves alone:** all code outside the files the decision card names, every stored row, the Runner and the Coach surfaces, the model each space runs, and `sessions.total_tokens` and `sessions.total_cost_cents`.

## Decision card

**What changes**

- Today: a long Helmsman turn sends about 99,000 to 129,000 prompt tokens, and a fresh one about 29,000. Before S1, 44% of prompt tokens were read from cache over 80 turns of one conversation (§1.1). History is about two thirds of a long turn, and tools a seventh to a sixth.
- After: the stable part of the prompt is read from cache, and the every-turn tool set holds only the basics. The space context names every agent, skill, integration, active plan item and memory root, and folds each one's detail.

**Why**

- Token cost is a real issue in normal operation. Agents work well today, but at a cost the owner wants cut.
- Full Circle carries a large tool set and a large space context. Both are resent on every turn, and most of each goes unused on most turns.
- The cache reads about as far as the tool schemas and stops. The rest of each turn is billed at the full rate.

**What it affects**

- `packages/ai-client`: the Fireworks adapter sends two session-affinity keys, the `x-session-affinity` header and the `prompt_cache_key` body field (S1).
- `apps/aflow-executor-ai`: the message order in `conversationStateStore.ts` (S2) and the Helmsman's working budget in `retentionPolicy.ts` (S6).
- `apps/aflow-orchestrator`: the promoted-tool record, its demotion and the constant `PROMOTED_TOOL_IDLE_TURNS` in `agentTurn.ts`, `catalogToolPromote.ts` and `applyAgentDecision.ts` (S3). Also the awareness block (S4) and `spaceContext.ts` (S5).
- `packages/cybernetic-runtime`: the attention block, appended after history as a marked message (S2).
- `packages/platform-artifacts`: the Helmsman's `coreOperations` and `LOCAL_PINNED_OPERATIONS` (S4).
- `packages/schemas`: the top-level shape of `SpaceContext`, with an agent list it lacks today. Also one new operation, `space.context.open`, and its capability group (S5).
- `packages/database`: a tenant migration that adds the `space.context` group to the system profiles (S5).
- The help articles that describe the Helmsman's tools and the space context (S4, S5).

**Risks**

- A smaller tool set costs a promotion turn whenever the agent needs a demoted tool. One extra turn costs a whole prompt. Mitigation: the id index in the awareness block, the existing per-space placement control, and the owner's judgement in §3.2.
- A folded space context may hide a detail the agent needed, so it asks or guesses. Mitigation: the top level names every item, so the agent knows what exists. One pinned call opens any detail.
- Moving the attention block after history may give its instructions less weight. Mitigation: S2's exit reads the conversations §1.1 identifies by id after it lands.
- Appending the attention block to history adds tokens on each turn where it changed. Mitigation: after the first copy, only the changed items are appended (§5.1).
- A Fireworks affinity key may concentrate load on one replica. It saves nothing if routing is not the cause.
- A smaller history budget clears and compacts more often, and a long run may lose its working set. Mitigation: S6 comes last, after the cache slices have changed its economics.

**Open questions**

- Does S6 run at all? Recommended: decide after S2, from the cached share the Timeline then shows. History read from cache costs a fifth of its price today.
- What does the plan do if expiry at the provider is the standing cause of zero reads (§6, S1's interim verdict)? No slice addresses expiry. The remedy is a dependable cache, through a TTL, another model or another provider. Whether to send a TTL is the owner's choice. Sending one is a code change in the Fireworks adapter, which sends no TTL today. Recommended: decide once the next read of S1's exit or the owner's probe of §6 has tested expiry.

**Not done on purpose**

- No durable usage record, no per-space roll-up, no cross-conversation analytics, and no new storage, tables, writers or views.
- No benchmarks, sweeps or new instrumentation. Plan 349's A1, logging the block hashes, is instrumentation and is left out.
- The owner's exception of 2026-12-15. The owner directed one bounded probe as the separator between routing failure and expiry. It sends an identical prefix 20 times with the affinity header and 20 times without, and counts `cached_tokens` on each. It costs about half a dollar, and no new tooling is kept. It is excepted because the production turn read cannot separate those two causes (§6, S1's interim verdict). The no-benchmarks decision otherwise stands.
- No fix to `sessions.total_tokens` or `total_cost_cents` (§1.3).
- No Anthropic conversation breakpoint (Plan 349 A4). The default model runs on Fireworks.
- No change to the Runner, the Coach or a linked session's agent surface.
- No change to host context (Plan 348 §5.5). It keeps its unstored tail message, which is that plan's decision.
- No model change. A cheaper model is the owner's choice per space and is outside this plan.
- No shorter system prompt (Plan 349 E). It sits in the cached prefix once S1 or S2 works.

**Done when**

- The owner decides S6 after S2 lands.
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

**The cache baseline.** One conversation, the Full Circle Helmsman's own, run `ef589e68`, one evening, 80 agent turns before #479 went live. 44% of prompt tokens were read from cache. 49 of the 80 turns read under 50%. 36 turns report no `cacheReadTokens` at all, and such a turn counts as zero (appendix). The 80 turns cost $0.756 in total, about $0.0095 a turn. Turns within five minutes of the previous one read 45% from cache. After a longer gap, they read 28%. This measured baseline replaces the 13% this document took from Plan 349's read.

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

**What a turn costs.** The catalog prices `glm-flash` at $0.15 a million prompt tokens, $0.03 cached and $0.50 completion. A 99,000-token turn with 44% cached, the baseline's share, then costs about $0.0098. With 85% cached it would cost about $0.0049, about 50% less, for the same tokens. Both figures are derived.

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
4. **`memory.store.get`.** It is the floor every agent already holds (`withGuaranteedReadOps`). It re-reads a cleared tool result or a memory document, so folded history stays recoverable.
5. **`space.context.open`,** new in S5. It opens a fold of the space context. Folding is safe only while opening a fold is one pinned call.

Two kinds of tool stay outside this rule. Graph tools, such as the hand-off to the Coach, belong to the agent's graph. Connections an operator pins, such as an agent link under Plan 351 D2, are the operator's choice.

_Rejected — basics of `catalog.tool.search` and `catalog.tool.promote` only:_ a cleared tool result or a fold could then be reached only after a promotion turn. `memory.store.get` is already every agent's floor, so leaving it out saves nothing.

_Rejected — apply the basics rule to graph tools and operator pins too:_ a hand-off is how the agent's graph moves, and a pin records the operator's choice for one space. Demoting either would override a decision this plan does not own.

### 3.2 Everything else is on demand by default

The basics of §3.1 are always on. Everything else is on demand by default. A tool joins the always-on set when a need for it is confirmed from use, by judgement.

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
| `plan.node.get`, `list`, `create`, `update`, `link`                            | On demand | S5's top level names the active plan items, and its fold opens a node.                                                                         |
| `workflow.manage.get`, `run.start`, `run.resume`, `run.cancel`, `run.detail`   | On demand | A skill run starts after a skill search. Promoting in the same turn as that search costs no extra turn.                                        |
| `workflow.wait`                                                                | On demand | It is used after a run starts, not at the start of a conversation.                                                                             |
| `proposal.get`                                                                 | On demand | The attention block lists pending proposals. This is the drill-in.                                                                             |
| `human.chat.ask`, `human.action_center.focus`                                  | On demand | A plain reply reaches the operator in a conversation. The structured ask is occasional.                                                        |
| `search.web.search`, `search.web.fetch`                                        | On demand | Most conversations are about the space, not the web.                                                                                           |
| `host.harness.run`                                                             | On demand | It costs about 2,028 tokens (Plan 324), and most conversations commission no coding work.                                                      |
| `host.file.list`, `host.file.get`, `browser.page.open`, `model.runtime.status` | On demand | These local reads serve some turns, not the start of most conversations.                                                                       |

### 3.3 What changes

- **S3.** A call to a promoted tool records the turn it was called. A promoted tool not called in its last 16 turns leaves the surface. It leaves only on a turn whose tool schemas change anyway, or where retention already rewrites history. So demotion causes no cache miss of its own. The cap of 20 then evicts by use.
- **The 16 is a derived starting value, not a measured one.** It is twice the history floor of 8 (`RECENT_TURNS_FLOOR` in `retentionPolicy.ts`), and nothing else sets it. It is one named constant, `PROMOTED_TOOL_IDLE_TURNS`, in `agentTurn.ts` beside `MAX_VIRTUAL_TOOLS`. The orchestrator does not import the executor's floor, so a comment on the constant says it is twice that floor. The demotion slice introduces the constant, together with the code that reads it and records the call turn. A constant lands with its reader, not before. Measured turn counts of discovery and eviction per conversation length would move it (S3's exit in §6). A tool promoted again soon after it was dropped means the window is too short.
- **S4.** The every-turn set becomes the basics, and every other operation is on demand by default (§3.2). The awareness block lists every on-demand operation id by group, about 700 tokens, so the agent promotes by id with no search. That cuts the path to an on-demand tool from three turns to two. Integration endpoints stay behind search. Listing them too lost, because a space may bind hundreds.

_Rejected for S3 — a threshold of 8 unused turns, the history floor itself:_ a tool could leave while its last call still sits in the 8 turns retention always keeps (`RECENT_TURNS_FLOOR`). The agent would then read its own recent use of a tool it no longer holds. At 16, that call has been outside the floor's window for 8 turns.

_Rejected for S3 — a threshold of 64 unused turns:_ each unused tool would cost about 225 tokens a turn for 64 turns, about 14,400 tokens, before it leaves. Only the longest conversations would reach the threshold, so S3 would save little in the rest.

_Rejected for S3 — demote a tool on the turn it reaches 16 unused turns:_ that turn's tool schemas change, so the whole prefix misses cache once for each demotion. Waiting for a turn that changes anyway costs nothing.

_Rejected for S3 — lower the cap of 20:_ the cap still evicts by promotion order, so a tool in use can leave while an unused one stays.

_Rejected for S4 — keep the 28 pinned operations and cut only the largest schemas, such as `host.harness.run`:_ that saves part of the 8,900 tokens. It also leaves no default, so the next operation added joins the pinned set unjudged.

_Rejected for S4 — drop the pinned operations with no id index:_ every on-demand tool then takes three turns, search, promote and call. Each extra turn costs a whole prompt, more than the index's 700 tokens.

### Saving, risk and switch-back

- **Saving.** S4 drops about 8,900 tokens of pinned schemas and adds about 700 for the id index, so about 8,000 a turn net. In apt115 that is about 8% of a long turn. S3 saves up to the promoted set: about 1,100 tokens in apt115 and about 9,000 in Full Circle. Its ceiling is the 24,000-token schema budget less the pinned tier, not the 8,000 margin. Tools are probably read from cache today, so S4 saves little in price until the cache work lands. The token count falls either way.
- **Risk.** Each demoted tool the agent needs costs a promotion turn. A promotion changes the tool schemas, so the whole prefix misses once. An agent that does not know a tool exists may answer without it.
- **Switch-back.** For S4, the operator pins any operation again in Space Settings, per space, with the control Plan 324 built. A revert restores the default list. For S3, revert one pull request.

## 4. Space context

### What a turn carries today

`buildSpaceContext` sends one block on every turn. It is rebuilt when a step changes the space, and when its one-hour cache expires. It holds the space and its rules, memory roots and counts, the memory map of up to 50 entries, and up to 15 integrations. It also holds ready repositories, host folders, triggers with their cron schedule and target, compute policy, pinned skill summaries, applets, autonomy and the Store. Beside the data sit six guidance strings that teach memory, integrations, repositories, triggers, host folders and the sandbox. apt115's Context part read 10,100 tokens, and Full Circle's read 10,457.

The memory map's `updatedAt` breaks the cache (Plan 349 §2.3). A trigger's `nextFireAt` and `lastFiredAt` broke it too, while they sat in this stable tier. #481 moved them out. They now ride the current-time note at the tail, which is never stored, so a firing changes no byte of the block.

### What changes (S5)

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

_Rejected — keep the six guidance strings in the top level:_ they are resent on every turn, and each teaches a subject most turns do not touch. In an operation's hints, a string arrives with the operation it is about.

_Rejected — virtual paths in `memory.store.get`:_ a stored document and a derived view would share one namespace. Every memory write would then need a refusal for those paths.

_Rejected — fold only the guidance strings:_ that saves a few hundred tokens and makes nothing browsable.

### Saving, risk and switch-back

- **Saving.** About 8,000 tokens a turn in Full Circle, its 10,457 less a top level of about 2,500. The context probably sits outside today's cached prefix, so the cut saves at the full price now. Taking time values out of it also removes a cache breaker.
- **Risk.** Each fold opened costs a turn. An agent that does not open a fold may get a detail wrong, though it knows the item exists. A guidance sentence moved to an operation's hints is read only once that operation is on the surface. A new skill, agent or active plan item changes the top level, so each conversation of the space rereads from there once.
- **Switch-back.** Revert one pull request.

## 5. The cache

### What a turn carries today

`assembleRequest` sends tools, then the system prompt, the stable context tier, the run-stable tier, the volatile tier, history and an unstored tail. The volatile tier holds the attention block and any loop or interrupt notice. It sits before history, so any change in it makes the provider reread all of history uncached. Plan 349 found the cached read near 14,000 tokens a turn, about the size of the tool schemas. The Fireworks adapter sends two keys on every Fireworks request, both set to the conversation's run id. They are the `x-session-affinity` header, sent since #479, and the `prompt_cache_key` body field beside it.

**Why the cached share is 44 percent: known and supposed.** Known: 44% of prompt tokens were read from cache over the 80 turns of §1.1, and 36 of those turns read nothing. Turns after a gap longer than five minutes read 28%, against 45% after a short gap. Supposed before S1: that routing across Fireworks replicas causes the misses, because no affinity key was sent. The interim read failed the header-alone exit (§6). The body-key exit now replaces it, and that exit is the one being read. The appendix sorts each cause the code supports into three classes.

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

- **S1, Plan 349 A2.** The Fireworks adapter sends the session-affinity key Fireworks documents, set to the conversation id. If routing is the cause, the conversation's prefix stays on one replica and is read from cache. The adapter also sends `prompt_cache_key` in the request body, set to the same conversation id, beside the header. The header alone lost. It was the earlier state. §1.1's 80 turns came before #479 put the header live, so they sent no key. They are unkeyed, not header-alone, and the header-alone baseline excludes them. The header-alone window is §6's interim read, 42 turns of `ef589e68` from 23:00Z on 2026-12-14 to 00:37Z on 2026-12-15. Those turns read 31% of prompt tokens from cache, and 20 of them read nothing. That 31% is the header-alone baseline. It is a mean cached share, the unit of §1.1's 44% over the 80 unkeyed turns. An earlier figure of 7 fully cached turns in 28 rests on no read this plan records, so it is unmeasured. It stays as an observation only, and no exit mark rests on it. The exit does not count fully cached turns. Each turn's prompt ends in content no earlier request held: the newest assistant message, its tool results and the unstored tail. That never-cached tail makes a near-full read unreachable by construction. Fireworks' guide names the body key beside the header for the highest hit rates, and the header alone fell short of that on this traffic. The body key's exit reads the next 30 turns of conversation `ef589e68` after the body key goes live, as §6 states.
- **S2, Plan 349 A3 and A5, as the appended reminder of §5.1.** The volatile tier leaves the system messages before history. On each turn where it changed, it is appended after the newest message as a user-role message wrapped in `<helmsman_attention>` tags. It is stored in history like any other message and never edited. The first copy holds the whole block, and each later copy holds only the items added, changed or removed since the last one. After a compaction, the next copy holds the whole block again. A turn where nothing changed appends nothing. Relative times leave every prefix block. "Proposed 3m ago" becomes an absolute time. The current-time note at the tail carries the clock, and the triggers' times ride it there (#481). They do not move into the triggers fold of §4.

The stable part is then tools, system prompt and the space's top level, in that order. It is the same for every conversation in one space, so a fresh conversation reads it from cache too.

_Rejected for S1 — set the affinity key to the space id:_ every conversation of one space would share one replica, the load risk of S1 at a larger scale. Most of a long turn is the conversation's own history, which a shared key does not help.

_Rejected for S1 — the Anthropic conversation breakpoint (Plan 349 A4):_ the default model runs on Fireworks, so the breakpoint does not reach the turns this plan measures.

_Rejected for S2 — keep the volatile tier before history and change it less often:_ any change still makes the provider reread all of history uncached. The attention block changes whenever the operator or a run acts, so the misses stay.

_Rejected for S2 — take the attention block off the turn and let the agent read it with a tool:_ each look then costs a turn. An agent that does not look may miss a pending item.

_Rejected for S2 — round relative times to coarser steps, such as "today":_ the text still changes at each step's edge and breaks the prefix there. It also loses the precision the agent reads.

### Saving, risk and switch-back

- **Saving.** Up to about 85,000 of 99,000 tokens a turn read from cache, against about 44,000 at the baseline. That is about 50% of the price. S1 reaches that only if routing is the cause. S2 reaches it on turns where the volatile tier moved. The token count stays as it was.
- **Risk.** S1 may concentrate load on one replica, and it does nothing on another provider. S2 may give the attention block's instructions less weight, because a user-role message after history reads differently from a system message. Each appended copy also adds to history. Appending only the changed items keeps that growth small.
- **Switch-back.** Revert one pull request each. Tests that pin the message order change with S2 and change back with its revert.

## 6. Slices

Ordered by saving per risk. Each is one pull request and can be reverted alone. Each exit is one read of the Timeline and Context tabs after the merge. S1's exit reads the next 30 turns of one conversation, Full Circle `ef589e68`, after the body key goes live, against the 42 turns of its header-alone baseline. Every other exit reads about ten turns of the conversations §1.1 identifies by id: Full Circle `ef589e68`, apt115 `ec0d0432` and Trading Joe `c5d479ab`. The other three rows carry no id, so no exit reads them. Where an exit names a long Helmsman conversation, it reads Full Circle `ef589e68`, whose turn reads 129,375 tokens.

**Blocked: apt115's live Context read.** apt115's Context route answers with the error body §1.1 records, so no exit can read its Context tab today. Its Context baseline is the stored 2026-12-12 figures in §1.1: Tools 14,300, Context 10,100 and History 67,000. Its Timeline read stays in each exit. A condition that needs apt115's live Context read is blocked, not failed, and the slice passes on its other conditions. That condition counts again once the route returns a body with `tokenEstimate` and `toolSurface`.

The S2 exit also sends one plain message per conversation, and the S5 exit two. No exit needs a new tool.

| Slice | Change                                                                                                                                                                | Expected saving per turn                           | Exit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1    | The Fireworks adapter sends a session-affinity key per conversation. It lands in a day.                                                                               | Up to about 50% of the price, or nothing           | The read is the next 30 turns of conversation `ef589e68` on the Timeline after the body key goes live. The owner takes the read himself. The Timeline already shows `cached_tokens` and `prompt_tokens` from each turn's usage block. The unit is the mean cached share: summed `cached_tokens` over summed `prompt_tokens`, the unit §1.1 already uses. A turn with no cached-token read counts as zero. The baselines are 44% unkeyed, over the 80 turns of §1.1 before #479, and 31% header-alone, over the 42 turns of the interim read below. Every share gets one verdict. Pass: the 30-turn mean cached share is at least 55%, 1.25 times the best measured baseline. Fail at once: the 30-turn mean is at or below 31%, the header-alone level. Above 31% and below 55%, the owner reads one further 30 turns. Then the 60-turn mean passes at 55% or more and fails below 55%. Every outcome other than a pass is a fail. On a fail, the plan records that this provider's serverless cache does not respond to the key. The lever then passes to the owner as a model or provider choice. Full-hit counting is not used, because the never-cached tail of each turn makes a near-full read unreachable by construction. |
| S2    | The volatile tier is appended after the newest message as the appended reminder of §5.1, and no relative time sits in a prefix block.                                 | Up to history, on turns where that tier moved      | Pass: over ten turns of Full Circle `ef589e68`, the mean cached share on the Timeline is at least 50% on turns whose attention block changed, against 44% in §1.1. The Context tab shows each change as a `<helmsman_attention>` user-role message after the newest message, and no earlier copy edited. Then one message asks what is pending, and the reply names each pending item the attention block lists. Any miss fails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| S3    | A call records its turn. A promoted tool unused for `PROMOTED_TOOL_IDLE_TURNS` turns, 16 to start, leaves on a turn whose surface changes anyway.                     | Up to the promoted set, about 9,000 in Full Circle | Pass: over ten turns of Full Circle `ef589e68`, on each turn whose tool surface changed, the Context tab lists no promoted tool that the Timeline shows uncalled for more than 16 turns. No tool is promoted twice in those ten turns. Either miss fails. The 16 is derived, not measured. The evidence that would move it is measured turn counts of discovery and eviction per conversation length. A tool promoted again soon after it was dropped, within the ten turns read, is one such count. It means the window is too short, and the constant rises.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| S4    | The every-turn set becomes the basics of §3.1, everything else is on demand by default, and the awareness block lists on-demand ids by group.                         | About 8,000 sent                                   | Pass: in each of the three conversations §1.1 identifies by id, the Context tab's Tools part reads at least 6,000 tokens below its §1.1 cell. So Full Circle `ef589e68` reads at most 16,696 and Trading Joe `c5d479ab` at most 7,352. apt115 `ec0d0432` reads at most 8,300, 6,000 below its stored 14,300 of 2026-12-12. That condition is blocked on its Context route's error until the route is fixed. Over the ten turns, the Timeline of each of the three shows at most two `catalog.tool.promote` calls. A smaller fall or a third promotion fails. A tool promoted early in all three is evidence for the owner's judgement in §3.2, not a failure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| S5    | The space context becomes a top level that names every agent, skill, integration, active plan item and memory root, and `space.context.open` opens each one's detail. | About 8,000 sent in Full Circle                    | Pass: Full Circle `ef589e68`'s Context part reads at least 7,000 tokens below its 10,457 in §1.1, so at most 3,457. Then one message asks "what agents and skills do you have and what is each for". The reply names each agent and skill Space Settings list, with what each is for, and the Timeline shows no `space.context.open` call. Then one message asks about a detail only a fold holds, such as a trigger's cron schedule. The reply gives the value Space Settings show, after a `space.context.open` call on the Timeline. A smaller fall, a wrong or missing name, a fold opened for the first question, or a wrong value fails.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| S6    | The Helmsman's working budget falls from 185,904 to about 120,000 tokens, for the Helmsman only.                                                                      | Up to about 39,000 sent at the plateau             | Built only if the owner decides so after S2 (open question). Read ten turns of Full Circle `ef589e68`, whose turn of 129,375 tokens already passes 66,000. apt115's turn of about 99,000 passes it too, but its live Context read is blocked on its route's error. Pass: the Context tab's `tokenEstimate.workingBudget` reads about 120,000 on every turn, where today it reads 185,904. By the second turn, `tokenEstimate.history` falls by at least 10,000 from one turn to the next, the mark of a clear. After that fall, no two turns running read a `tokenEstimate.total` above 84,000, where compaction starts. The Timeline shows at most one `memory.store.get` re-read of a cleared tool result. A working budget of 185,904, no such fall, two turns running above 84,000, or a second re-read fails.                                                                                                                                                                                                                                                                                                                                                                                                                |

**S1's interim verdict.** The interim read covers 42 agent turns of the Helmsman conversation `ef589e68`, from 23:00Z on 2026-12-14 to 00:37Z on 2026-12-15. Those turns were a prefix of the header-alone exit's 80 turns, whose pass mark was 50% of prompt tokens read from cache. The body key's exit above replaces that exit. With the affinity header live, the 42 turns read 31% of prompt tokens from cache. 20 of them read nothing, and a turn cost $0.0122. So the header alone failed that exit on the evidence so far. A zero read means the cache broke at the very start of the prompt. Two causes of the 20 zero reads remain standing (appendix):

- Model identity change. The head is re-resolved on each turn, and a change in the resolved model misses the whole prefix. A change in the tool surface alone breaks the cache from the changed section onward, so it gives a partial read, never a zero read.
- Provider behaviour. The provider may not honour sticky routing on the affinity key. Or the cache may expire before reuse, because the code sends no TTL and the provider's short default applies.

No read in this plan separates model identity from provider behaviour. The gap test leaves both standing after short gaps. The probe holds the model fixed, so it tests routing against expiry only. The model id is observed stable across the read's turns, the same `glm-flash` every turn. That is why model identity is ranked the less likely of the two standing causes.

The next read tests the gap before each zero read, and that test has limits. Zero reads after gaps longer than the provider's retention convict expiry. Zero reads after short gaps leave both causes standing, so the turn read alone cannot separate them. A controlled probe separates a routing or key failure from expiry. The owner directed it on 2026-12-15, as the one exception to the no-benchmarks decision (Not done on purpose). It sends an identical prefix 20 times with the affinity header and 20 times without, and counts `cached_tokens` on each. Its result lands in this plan when it runs.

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

S1 is small enough to land in a day: two keys in `packages/ai-client/src/providers/fireworks.ts`, the `x-session-affinity` header and `prompt_cache_key`, and a test that both are sent.

## 7. Everything else the code shows

- **Turns.** Each tool call costs one turn, and each turn resends the whole prompt: 308 calls in 329 turns in Plan 349's conversation. An avoided turn saves more than any per-turn cut here. S4's id index removes one turn from each promotion. S5's folds add one turn for each fold opened. Neither is measured.
- **Linked sessions start cold.** One linked question cost 262,691 tokens in 6 turns on Full Circle. A linked session carries the target's whole Helmsman surface, so S1, S2, S4 and S5 lower it with no change of their own. A lighter answering agent is Plan 351's open question and stays there.
- **The Coach.** Plan 349 put its fixed prompt at about 36,200 tokens from code, 27,719 of them tools. It runs per review, not per turn. This plan leaves its surface as it is (§8).
- **The system prompt.** It is about 7,600 tokens, 4,450 of them `registerMapping`. Once S1 or S2 works it is read from cache, so shortening it saves little in price.

## 8. Left out on purpose

Each item left out says why doing it lost.

- Any durable usage record, per-space roll-up, cross-conversation analytics, storage, table, writer or view. Building one lost, because the Timeline already shows per-turn spend for one conversation.
- Later option, not a slice: persist each turn's usage, or a view of it over time, once the owner wants spend across conversations.
- Benchmarks, sweeps and new instrumentation, Plan 349's A1 included. They lost to reads of existing tabs, under the owner's correction on measurement. The one exception is the probe the owner directed on 2026-12-15, recorded under Not done on purpose.
- Plan 349's A4, the Anthropic breakpoint. It lost because the default model runs on Fireworks.
- Plan 349's C, clearing mid-size results sooner. It rewrites history more often and misses cache from each rewrite, the risk S6 already carries.
- A fix to `sessions.total_tokens` and `total_cost_cents`. It lost because it cuts no token a turn sends.
- The Runner, the Coach and the agent a linked session runs. Changing them lost, because §1.1 holds no baseline for them. A lighter linked agent is Plan 351's open question.
- A model change. It lost because the model is the owner's choice per space.
- A shorter system prompt. It lost because S1 or S2 puts it in the cached prefix, so shortening it saves little in price.
- The `user` request field, which Fireworks' guide also names. It lost because it duplicates the purpose of the affinity value, and `prompt_cache_key` is the documented cache key.

## How it is proven

The case that fails if this plan is wrong: after S1 and S2, the mean cached share on the Timeline of a long Helmsman conversation stays below S1's pass mark of 55%, against 44% in §1.1. A 30-turn mean at or below 31% fails at once, and a 60-turn mean below 55% fails too. Then neither routing nor the volatile tier is the cause, and §5 is wrong.

For S4 and S5, the cases that fail are their exits in §6. A Tools part that falls by less than 6,000, or a third promotion in ten turns, shows the always-on set of §3.1 is too small. A Context part that falls by less than 7,000 shows the top level in §4 holds details it should fold. A reply that misnames the agents and skills with no fold opened shows it folds names it should surface.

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
