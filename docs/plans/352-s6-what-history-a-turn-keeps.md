# Plan 352 — S6 design: what history a turn keeps

**Status:** read and decided by the owner, 2026-12-15, on the operator's recommendation. He approved S6a and S6c. He held S6b, and Part 3's S6b section records his decision. S6a and S6c are built under that approval.

**Builds on:** Plan 352 §6, which sets this document's three parts and its two questions. Plan 342, which states the retention tiers the executor runs today. Plan 352 §5.1, whose form this document's sourced section follows.

**Reads with:** Plan 352's rules on measurement and its rejected alternatives, which bind this document. The relevant ones are the no-benchmarks decision, §8's rejection of Plan 349's C and the rejections listed under S6 as first designed.

**Leaves alone:** Plan 342's decisions D1, the recency floor of 8, D2, the current run, and D7, the restore list. Also the 2,000-token size floor, the working budget, the tool-result envelope's fields, active memory's trust model (Plan 251), and every stored message.

## Decision card

**What changes**

- Today: a clearing pass that runs out of eligible results leaves the turn between 102,247 and 130,133 tokens, where neither clearing nor compaction acts. A cleared result's pointer fails for some results, and one note form carries no pointer at all.
- After: every cleared or compacted result is readable again in one call through its existing `/run/outputs` path. A Helmsman turn that clearing cannot bring under 102,247 compacts instead of waiting for 130,133. The compaction restore names each memory document the agent wrote.

**Why**

- History is about 70 percent of a Full Circle turn (Plan 352 §6). The Full Circle turn of 129,375 tokens sits in the band where neither mechanism acts (Part 2, G5).
- The owner asked for S6 to start from the published form and the existing envelope and ref, not from one lower number.

**What it affects**

- `apps/aflow-executor-ai`: `exchangeClearing.ts` (S6a), `retentionPolicy.ts`, `conversationStateStore.ts` and `ai/handlers/agentTurn.ts` (S6b), and `compaction.ts` (S6a, S6c).
- `apps/aflow-orchestrator`: the Helmsman's turn sends a retention profile with its other overrides (S6b, S6c).
- `PinnedState` in `@aflow/schemas` gains one optional field, `notesWritten` (S6c). No stored row, no tool and no help article changes.

**Risks**

- S6b compacts sooner, and a summary loses detail a raw transcript kept. Mitigation: S6a makes every compacted result readable again in one call, and the recency floor of 8 still holds verbatim.
- S6b adds a summariser call per compaction, at about $0.019 (derived). Mitigation: it pays back within about 5 to 23 turns (Part 3, S6b).
- The claimed share of S6b rests on §1.1's Full Circle figures, not on the seed's first read, which nobody has recorded. Mitigation: the same formula is restated from that read before S6b's before-read.

**Open questions**

- Does S6a's pointer fix reach every agent, or the Helmsman only? Recommended: every agent. It fixes a pointer that fails, sends no extra token and changes no tool.
- S6b's effect is a sawtooth, so one read at turn 40 lands at an unknown phase. Should its exit pass when the closed share is at least the claim less five points? Recommended: yes, one-sided, because the claim is the bound the design guarantees.
- Should S6b's claimed share be restated from the seed's first read? Recommended: yes, with the formula in Part 3, before S6b's before-read.

**Not done on purpose**

- S6b, held by the owner on 2026-12-15. Part 3 records his words, the reasons and what would reopen it.
- No summarise-on-demand operation on the agent's surface (the second question, answered in Part 3).
- No lower size floor, recency floor or inline limit, and no clearing of the current run. Each is a decision recorded elsewhere, named in Part 3's rejected alternatives.
- No change to the working budget of 185,904.
- No Anthropic server-side context editing. That provider belongs to the Anthropic slice.
- No compaction point below S6b's, and no per-model or per-space threshold in S6. Claude Code's lower default of 2026-12-15 is about price, and Aflow already sits under it (Part 3, "Where compaction sits, and why").

**Done when**

- The owner has read and approved the three parts and the answers to the two questions.

## Part 1. What providers and harnesses publish

Each source below was read on 2026-12-15, at the address given. The two open-source harnesses were read at a fixed commit. C2 is the one exception: the operator quoted it on 2026-12-15, and it is reproduced as quoted. Nothing in this part is recalled.

| Id  | Source                                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Anthropic, Context editing (platform.claude.com/docs/en/build-with-claude/context-editing)                                                                                                                              |
| A2  | Anthropic, Compaction overview, Compaction at a token threshold, Compaction on demand and Compaction that keeps recent turns (platform.claude.com/docs/en/build-with-claude/compaction, and the three pages it links)   |
| A3  | Anthropic, Memory tool (platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)                                                                                                                              |
| A4  | Anthropic Engineering, "Effective context engineering for AI agents", 29 September 2025 (anthropic.com/engineering/effective-context-engineering-for-ai-agents)                                                         |
| C1  | Claude Code docs: Context window, How Claude Code works, Prompt caching, Manage costs, Model configuration, MCP and Tools reference (code.claude.com/docs/en/context-window and its siblings)                           |
| C2  | Claude Code release note on autocompact, quoted by the operator on 2026-12-15. Its full text is under (b).                                                                                                              |
| O1  | OpenAI, Compaction guide (developers.openai.com/api/docs/guides/compaction)                                                                                                                                             |
| O2  | OpenAI Codex CLI, `codex-rs/core/src/compact.rs` and `codex-rs/prompts/templates/compact/` at commit `8c0af20c` (github.com/openai/codex), with its config reference and slash commands (developers.openai.com/codex)   |
| GM  | Gemini CLI, `toolOutputMaskingService.ts` and `chatCompressionService.ts` in its core package's context directory, at commit `a637190d` (github.com/google-gemini/gemini-cli)                                           |
| M1  | Manus, "Context Engineering for AI Agents: Lessons from Building Manus", 18 July 2025 (manus.im/blog)                                                                                                                   |
| J1  | Lindenbauer and others, JetBrains Research, "The Complexity Trap: Simple Observation Masking Is as Efficient as LLM Summarization for Agent Context Management" (arXiv 2508.21433). A study of SWE-agent and OpenHands. |
| F1  | Fireworks, Prompt caching guide (docs.fireworks.ai/guides/prompt-caching)                                                                                                                                               |

### (a) Folding or clearing old tool results

| Source | Which results                                                                                                                                                                                                        | Trigger                                                                                                                                | What is left in their place                                                                                                                         | How the agent gets one back                                                                                                       |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A1     | The oldest tool results first. `keep` holds the newest 3 tool uses by default. `exclude_tools` names tools never cleared. `clear_tool_inputs` clears the calls too, and is off by default. No per-result size floor. | `trigger`, 100,000 input tokens by default, or a count of tool uses. `clear_at_least` skips a pass that cannot clear that many tokens. | "Placeholder text indicating to Claude that it was removed." The page gives no wording.                                                             | Not by the API. With the memory tool, Claude is warned near the threshold and saves what it needs to memory files first (A1, A3). |
| C1     | At arrival: a Bash result past about 30,000 characters, and an MCP result past 25,000 tokens. Later: Claude Code also clears old tool results, which its cost page counts as an expected cache rebuild.              | At arrival, the size. The page does not give the trigger for clearing old results.                                                     | At arrival, the path of a file in the session directory and a preview of up to 2,000 characters. An MCP result gets a message naming the file path. | Claude reads or searches the file.                                                                                                |
| O2     | Each tool output stored in history is held to `tool_output_token_limit`. Compaction drops tool outputs and keeps user messages.                                                                                      | At arrival, the size.                                                                                                                  | The configuration reference does not say.                                                                                                           | Not stated.                                                                                                                       |
| GM     | Tool outputs older than the newest 50,000 tool-output tokens, and outside the latest turn. Four tools are exempt: skill activation, asking the user, and entering and leaving plan mode.                             | A batch runs only once at least 30,000 tokens are prunable. So masking starts near 80,000 tokens of tool output.                       | A `<tool_output_masked>` block: the first and last 250 characters and "Output too large. Full output available at: <path>".                         | The full output is written to a file in the session's `tool-outputs` directory, and the agent reads it.                           |
| M1     | Observations such as a web page or a document.                                                                                                                                                                       | Not stated.                                                                                                                            | The URL or the file path. "Our compression strategies are always designed to be restorable."                                                        | The agent opens the URL or the file again.                                                                                        |
| J1     | Environment observations older than a rolling window of M turns. M of 10 did best in SWE-agent, and the window needs tuning per scaffold.                                                                            | Every turn, as the window rolls.                                                                                                       | A placeholder such as "Previous 8 lines omitted for brevity."                                                                                       | None. The study finds masking halves cost against the raw agent and matches LLM summarisation's solve rate.                       |

**The published form for (a).** Results are folded twice. A result past a size limit is folded at arrival into a preview and a path. Later, the oldest results are cleared in batches, never the newest few, and never an exempt tool's. A batch runs only when it frees enough to be worth it (A1's `clear_at_least`, GM's 30,000 prunable). What is left names where the full result lives, so the fold is restorable (C1, GM, M1). Only A1 publishes a placeholder with no path, and it pairs clearing with a memory tool.

### (b) Summarising or compacting history

| Source | When it triggers                                                                                                                                                                           | Automatic or on demand                                                                                                                                    | What the summary preserves                                                                                                                                                                | What stays verbatim                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A2     | Threshold compaction: 150,000 input tokens by default, and at least 50,000. On demand: after any completed turn the application chooses.                                                   | Both. The overview says "Use on-demand compaction wherever it is available". "Who decides when" is "You, by sending a request", that is, the application. | The default prompt asks for "the state, next steps, learnings etc." The client-side SDK's default asks for task overview, current state, discoveries, next steps and context to preserve. | Recent turns, when the application cuts the history and sends them after the summary block. "No parameter sets which turns are kept."                                           |
| C1     | Automatically at the auto-compact window: the model's limit, the 200,000 boundary on some models, near 400,000 on 1M models. Also when a session sits idle on the one-hour cache lifetime. | Both. `/compact` with an optional focus is the person's command. The guidance is to run it "at a natural break in your work".                             | "Your requests and key code snippets". A4 adds architectural decisions, unresolved bugs and implementation details.                                                                       | System prompt, CLAUDE.md, auto memory, skills and the plan reload from disk. Up to five recently modified files come back as text or as a path.                                 |
| O1     | `compact_threshold` in a Responses request, when the rendered token count crosses it.                                                                                                      | Both. A `compaction_trigger` input item, appended by the developer, compacts now. A standalone compact endpoint is stateless.                             | An encrypted compaction item, "not intended to be human-interpretable", carrying prior state and reasoning.                                                                               | The returned window "can also include retained items from the previous window".                                                                                                 |
| O2     | `model_auto_compact_token_limit`, the model's default when unset. Optionally after a final response at a percentage of the window.                                                         | Both. `/compact` is the person's command.                                                                                                                 | "Current progress and key decisions made", constraints and preferences, next steps, and "critical data, examples, or references needed to continue".                                      | User messages, newest first, up to 20,000 tokens (`COMPACT_USER_MESSAGE_MAX_TOKENS`). The session's initial context is inserted again.                                          |
| GM     | Half of the model's token limit (`DEFAULT_COMPRESSION_TOKEN_THRESHOLD` 0.5).                                                                                                               | Automatic.                                                                                                                                                | Not read here. The prompt lives in another file.                                                                                                                                          | The latest 30 percent of history (`COMPRESSION_PRESERVE_THRESHOLD`). Its tool outputs keep a 50,000-token budget, and older large ones are cut to 30 lines and saved to a file. |
| J1     | LLM summary every 21 turns with a tail of 10. A hybrid masks first and summarises only on long trajectories.                                                                               | Automatic.                                                                                                                                                | An OpenHands-style summary.                                                                                                                                                               | The last 10 turns.                                                                                                                                                              |

**The published form for (b).** Compaction is automatic at a threshold, and the threshold sits at or below the window (A2 150,000 by default, GM half the window). Every product except GM offers an on-demand form, and in each the application or the person calls it, never the model. A recent tail stays verbatim, and the durable context reloads from where it lives, not from the summary (C1, O2). Where a harness runs both, it folds results first and summarises once folding no longer bounds the context (GM, J1's hybrid, A4's "lightest touch").

**A data point of 2026-12-15 (C2).** Claude Code's release note, as the operator quoted it on 2026-12-15:

> "Autocompact now defaults to 400k tokens. Auto will now compact near 400k tokens instead of 1M. Quality should stay the same for most tasks at lower usage and cost, especially on long sessions. You can change your model's compaction threshold at any time with /autocompact."

What the note states, and no more:

- The default threshold on a 1M model has moved from the window to near 400,000. That is about 40 percent of a 1,000,000 window. C1's row above already reads "near 400,000 on 1M models".
- Its stated gain is usage and cost. It says quality "should stay the same for most tasks". It gives no evidence for any threshold below 400,000.
- The threshold is the operator's to change, per model, with `/autocompact`.

The operator's reading, 2026-12-15: the note hints that a smaller context is possible without losing accuracy. But 400,000 is still far above Aflow's points, and he asked for the pattern behind it. Part 3 answers under "Where compaction sits, and why".

**Aflow's points at a window of that size, read from the code at `3793fd35`.** `turnBudgets` takes the smaller of the model's hard budget and `RETENTION_POLICY.workingBudgetTokens` (`apps/aflow-executor-ai/src/handlers/retentionPolicy.ts`, lines 53 and 101). That constant is `hardBudgetTokens(WORKING_BUDGET_REFERENCE_WINDOW_TOKENS)`, 200,000 less the 4,096 reserve and a 10,000 margin (lines 11 to 20). The reserve is `MIN_ANSWER_TOKENS` in `packages/ai-client/src/providers/ollamaPromptSize.ts`. So every model whose window is 200,000 or more gets the same working budget of 185,904. The catalog lists seven models at 1,048,576 tokens, the first at line 463 of `packages/ai-client/src/catalogModels.ts`.

| Point, for a model with a window of 1,048,576 | Share of the working budget | Tokens        | Share of the window |
| --------------------------------------------- | --------------------------- | ------------- | ------------------- |
| Clearing starts, `clearHighWater`             | 55%                         | 102,247       | 9.8%                |
| Compaction starts today, `compactHighWater`   | 70%                         | 130,133       | 12.4%               |
| Compaction starts under S6b                   | 55%                         | 102,247       | 9.8%                |
| C2's default, for a window of 1,000,000       | Not a share of a budget     | About 400,000 | About 40%           |

Derived: C2's point is about 3.1 times today's compaction point and about 3.9 times S6b's. Aflow already compacts three to four times earlier than the harness that has just lowered its own.

### (c) Notes or memory outside the context

| Source | Where the record lives                                                                                         | Who writes it                                                                                          | When it comes back                                                                                    |
| ------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| A3     | Files under `/memories`, served by the application's handler.                                                  | The model, with create, view, edit and delete commands.                                                | "Claude automatically checks its memory directory before starting a task", and reads files on demand. |
| A1, A3 | The same files, used with context editing.                                                                     | The model, after "an automatic warning to preserve important information" near the clearing threshold. | When a cleared result is needed, the model reads its memory file in its place.                        |
| A4     | A to-do list or a `NOTES.md` file.                                                                             | The agent, regularly.                                                                                  | "Pulled back into the context window at later times."                                                 |
| C1     | CLAUDE.md, auto memory and the plan file on disk.                                                              | The person, and Claude for auto memory.                                                                | At session start and again after every compaction, from disk.                                         |
| M1     | The sandbox file system, "unlimited in size, persistent by nature". A `todo.md` rewritten as the task goes on. | The agent.                                                                                             | On demand by path. Rewriting `todo.md` recites the objectives "into the end of the context".          |

**The published form for (c).** The durable record lives outside the history and is named by a path. The agent writes it, and it is read back on demand or reloaded after a compaction. A summary is not the record (C1: "detailed instructions from early in the conversation may be lost. Put persistent rules in CLAUDE.md").

### (d) How each interacts with the prompt cache

| Source | Clearing                                                                                                                                      | Compaction                                                                                                                                                                                                    | Notes                                                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A1, A2 | "Invalidates cached prompt prefixes when content is cleared." Clear enough each time, through `clear_at_least`, to make the break worthwhile. | The summary is new content to write. A breakpoint at the end of the system prompt keeps that prefix cached across compactions.                                                                                | Not covered.                                                                                                              |
| C1     | Counted as an "expected rebuild", like compaction.                                                                                            | It invalidates the conversation layer. While the cache is warm, the summarisation request reads the prefix from it. Run it at a natural break. A session left idle on the one-hour lifetime can be compacted. | Editing CLAUDE.md mid-session keeps the prefix. It loads again at `/clear` or `/compact`.                                 |
| O1     | Not covered.                                                                                                                                  | Matching settings help "the compact request reuse the cached prefix". "The compacted window can change the prefix for later requests."                                                                        | Not covered.                                                                                                              |
| M1     | "Make your context append-only. Avoid modifying previous actions or observations."                                                            | Not covered.                                                                                                                                                                                                  | The file system holds what compression drops, so compression stays restorable.                                            |
| J1     | A rolling window rewrites every turn, and the study reports its worse cache behaviour.                                                        | Summary calls are up to 7.2 percent of an instance's cost, and their unique input limits cache reuse to the system prompt.                                                                                    | Not covered.                                                                                                              |
| F1     | Not covered.                                                                                                                                  | Not covered.                                                                                                                                                                                                  | Caching is an exact prefix match. Entries stay "at least several minutes", up to hours, and the oldest are evicted first. |

**The published form for (d).** Any rewrite of history breaks the cache from the rewritten point onward. So clearing runs in batches large enough to pay for the break, compaction runs rarely and preferably at a natural break or a cold cache, and the stable prefix sits before history so a rewrite leaves it cached. No source reports a cache cost for notes, which tool calls write like any other call.

## Part 2. Aflow today against the published form

### The envelope and the ref, exactly

What follows is the agent's view of one tool result, read from the code at `71b70d43`. Sizes in tokens use the platform's estimate of 3.5 characters a token.

**At the moment the result arrives.** `buildToolResultEnvelopes` (`toolResultEnvelope.ts`) writes the envelope. Its `summary` comes from `buildToolResultSummaryWithMeta` (`outputSummary.ts`).

- Inline: a result whose JSON, internal refs removed, is at most 12,288 characters (`TOOL_RESULT_INLINE_MAX_CHARS`, about 3,500 tokens) is the `summary` whole. Long base64 runs are replaced by a size.
- Larger: the `summary` is a shaped preview, at most 12,000 characters. It has a size header and the read lines below. It then shows the first 5 lines, or an outline of up to 40 keys.
- An explicit read, `memory.store.get` or `memory.run_output.get`, shows up to 15,000 characters of content with a continuation line. No summary passes 15,800 characters, so no result in history passes about 4,500 tokens.
- Behind the path: `outputPath` is `/run/outputs/<toolCallId>` whenever the step stored an output. `outputFields` lists its top-level fields. The path resolves through the session's `_tool_outputs` index (tool call id to payload ref) and the payload store.
- How the agent opens the rest: the preview names the call, for example `memory.store.get({ target: { path: "/run/outputs/<id>/data" }, view: "content", lineRange: { startLine: 1, endLine: 100 } })`. It also names an outline read with `jsonPath` and `itemRange`, a compute `inputPaths` entry, a `memory.store.put` `fromPath` and a `$ref` for an output field.

**After clearing, what the note shows.** `clearedExchangeNoteMessage` in `exchangeClearing.ts` writes one user-role note at the cleared call's slot, at most 200 tokens (`noteMaxTokens`). Two forms exist.

- The usual form, when the exchange still holds its assistant call. A header reads "[Context note — earlier tool exchange (1 tool call) cleared to save space. Results remain readable — see below.]". Each call gets a line `• <operation>(<first 120 characters of its arguments>) [<toolCallId>] → succeeded (<duration>) — <first 80 characters of the summary>`. That status comes from `formatResultStatus` with `withRefTail: false`. Then `read: memory.store.get { path: '/run/outputs/<id>/data', view: 'outline' }`, with a one-level shape hint. A non-idempotent call adds "do NOT re-run this call. Re-read the stored result instead."
- The result-only form, when the assistant call was cleared earlier. A header reads "[Context note — 1 earlier tool result cleared to save space.]". `buildClearedToolLine` writes `• <toolName> → succeeded (<duration>) — <80 characters>`, through `formatResultStatus` with `withRefTail: true`. That tail would add ". Full: $ref <outputRef>" or ". Error: $ref <errorRef>". `buildToolResultEnvelopes` never writes `outputRef` or `errorRef`, so the tail is always empty. This form carries no pointer at all.

**After clearing, getting the result back.** For the usual form, yes, through the ref, without running the call again. `memory.store.get` on the note's path reads the `_tool_outputs` index in the session's hot state and returns the stored payload. A payload under 64 KB is inline in its ref and never expires. A larger one lives in the configured store. The file and GCS stores are durable, and the Redis fallback expires a non-persistent payload after 24 hours. Three flaws stand:

- The pointer always appends `/data`. A result with no `data` field, the generic shape, is refused as `NOT_FOUND`, naming the root path. Getting it back costs a second call.
- The pointer teaches `view: 'outline'`, even for a result the agent first saw whole. Reading its content back costs a second call.
- The result-only form names no path. The agent can list `/run/outputs/`, which nothing teaches, or run the call again. The resurrection counter (`detectResurrections`) logs such a re-run as a note that failed.

The compaction restore lists the same `/run/outputs/<id>/data` pointers (`compactedResultPointers`), so the `/data` flaw reaches compacted results too.

### The table

Each row sets one of today's mechanisms against the published form of its subject. Each gap has an id that Part 3 cites.

| Subject                | Aflow today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Published form                                                                                                                                                       | Gap                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Folding at arrival | Inline up to 12,288 characters, else a preview and the `/run/outputs` path, as set out above.                                                                                                                                                                                                                                                                                                                                                                                                                                         | A preview and a path past a size limit: about 30,000 characters (C1), 25,000 tokens (C1 MCP), a token budget (O2).                                                   | None. Aflow folds at a lower size than any source that states one.                                                                                                                                                                                                                                                                                                                                   |
| (a) Clearing           | After a turn whose provider-reported prompt passes 55 percent of the working budget, 102,247 tokens, a greedy pass clears exchanges until 40 percent, 74,362. A candidate carries a tool result, spans no turn of the last 8 (`RECENT_TURNS_FLOOR`) and predates the current run. Each of its results is at least 2,000 tokens (`LARGE_RESULT_MIN_TOKENS`, about 7,000 characters), and it saves more than twice its note and at least 1,500. Idempotent results clear first, failed ones last.                                       | Oldest first, keeping the newest few (A1 3 tool uses, GM 50,000 tokens), exempt tools kept, in batches that clear at least a set amount (A1, GM).                    | G4: no per-pass minimum. A pass that frees little still rewrites history, and just above its trigger it repeats each turn. G5: a pass that runs out of candidates leaves the turn between 102,247 and 130,133, where nothing acts until compaction's higher bar.                                                                                                                                     |
| (a) The note           | The two forms above, at most 200 tokens, in the cleared call's slot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | A placeholder that names the path or URL of the full result (C1, GM, M1).                                                                                            | G1: the result-only form names no path, because its ref tail reads fields no envelope carries. G2: every pointer appends `/data`, which fails for a result with no `data` field. G3: the pointer teaches an outline read first, even for a result the agent saw whole.                                                                                                                               |
| (b) Compaction         | Automatic only. It runs after a turn when the prompt left after clearing passes 70 percent, 130,133 tokens, or the hard budget, or when history holds more than 200 atoms. Everything older than 8 turns and unpinned is summarised, the current run's turns included. The summariser is the space's Clerk model, else `flash-lite`, with six sections and 1,500 tokens at most. Verbatim: the opening request, the latest direct request, the last 8 turns, and a verified state of objective, sub-goal, written variables and refs. | Automatic at a threshold at or below the window, an on-demand form for the application or person, a verbatim tail, and durable context reloaded from where it lives. | G5 again: compaction's bar sits 27,886 tokens above clearing's, and the published harnesses that run both summarise once folding no longer bounds the context. G6: compaction runs at a pressure point mid-task, never at a cold cache or a natural break (C1). G7: the restore names the agent's own memory documents only as write receipts, and as bare `/run/outputs` paths after 40 newer refs. |
| The working budget     | 185,904 tokens, `hardBudgetTokens(200_000)`. It caps no prompt. It sets the three trigger points above, and nothing else.                                                                                                                                                                                                                                                                                                                                                                                                             | Clearing at 100,000 by default (A1). Compaction at 150,000 by default (A2), at half the window (GM), or at the window (C1).                                          | None. Its points sit inside the published range. The gap is where compaction sits relative to clearing (G5), not the budget.                                                                                                                                                                                                                                                                         |
| (c) Active memory      | Plan 251's register: up to 8 active entries, 512 bytes each and 4,096 in all. The agent proposes candidates with `memory.context.remember`, and only a person's promotion makes one active. It is injected only in a single-owner space, as an unstored user and assistant pair before the newest operator message, on every turn.                                                                                                                                                                                                    | Agent-written notes, read back on demand or reloaded after compaction (A3, C1, M1).                                                                                  | G8: a shared space carries none, and the agent cannot make an entry active. That is Plan 251's trust model, and this design leaves it. Its pair moves once per operator message, which breaks the cache from the previous message onward (d).                                                                                                                                                        |
| (c) Notes generally    | Memory documents through `memory.store.put`, an on-demand operation. Plan items. The space context and the attention block, rebuilt each turn outside history, so a compaction never touches them.                                                                                                                                                                                                                                                                                                                                    | The same, with the record named by path after a compaction (C1).                                                                                                     | G7, above. No warning before a clear or a compaction, where A1 warns. Part 3 rejects that warning.                                                                                                                                                                                                                                                                                                   |
| (d) The cache          | A clear breaks the cache from the earliest note's slot onward, once. A compaction breaks it from the first compacted atom, and its summariser call uses another model and prompt, so it reads nothing cached. The tiers before history are unchanged by either, since S2. Active memory's pair moves once per operator message.                                                                                                                                                                                                       | Batches that pay for the break (A1), compaction rarely and at a cold cache or a natural break (C1), append-only notes (M1).                                          | G4 and G6 above. The rest matches.                                                                                                                                                                                                                                                                                                                                                                   |

**Why the Full Circle turn sits in the band (G5), derived.** The turn of 129,375 tokens is above clearing's trigger of 102,247. A pass that reached its stop point would leave about 74,362. A pass ran after the previous turn, so the turn stays above the trigger only when the pass ran out of candidates. It is still under compaction's 130,133, so compaction did not run on pressure. Every remaining result is then small, recent or part of the current run. Those leave only through compaction, and its bar is the next 27,886 tokens.

## Part 3. The slices

Ordered by saving per risk. Each is one pull request, reuses the envelope's `outputPath` and the `_tool_outputs` ref, and can be reverted alone. S6b applies to the Helmsman only. The Helmsman's turn already carries overrides from the orchestrator, and S6b adds one retention profile there. Every other agent keeps today's policy. S6c reaches every agent, with no orchestrator change. The retention profile that would scope it to the Helmsman belongs to S6b, which is held.

### S6a — a cleared result comes back in one call

**Change.** One pointer builder in `exchangeClearing.ts` serves the note, the result-only line and the compaction restore.

- It points at `outputPath` itself, and adds `/data` only when the envelope's `outputFields` names `data`. That closes G2.
- It teaches `view: 'content'` when the stored result fits one read. That holds when the result arrived whole: a `summary` that parses as JSON, as `parseInlineResultData` already tests. Otherwise it teaches `view: 'outline'`, as today. The parser beside it, `extractNoteReadPointers`, matches only the outline form today, so it learns both. That closes G3.
- The result-only line gets the same `read:` pointer from the envelope's `outputPath`. The dead `withRefTail` branch and its `outputRef` and `errorRef` reads leave. That closes G1.

**What it reuses.** The envelope's `outputPath` and `outputFields`, and `memory.store.get` on the `_tool_outputs` ref. No field is added.

**Saving.** No token a turn. It removes the second call each flaw costs, and a call is a whole prompt, about 100,000 tokens in Full Circle. How often the flaws fire is not measured. The resurrection counters, `agent_turn_cleared_refetch` and `agent_turn_cleared_reexecution`, already log refetches and re-runs.

**Cache.** Only notes written after the merge change. Every stored note keeps its bytes, so the slice causes no cache break.

**Risk.** Very low. A note's text changes, and a pointer that resolved still resolves.

**Exit.** Met. A cleared or compacted result opens again in one call through its existing `/run/outputs` path. The slice's new tests are the check.

**Switch-back.** Revert one pull request.

### S6b — compact when clearing cannot relieve the turn

**Held by the owner, 2026-12-15.** S6b is not built. The owner held it in these words:

> "you mean changing from 130 to 102? of real context … is it worth it? likely this will trigger more often and cost more in summarization .. and friction … i would keep it unless it is broken today .. and the fix is to shorten it"

The reasons for the hold:

- Nothing is broken at 130,133. A turn between 102,247 and 130,133 is dearer, not wrong.
- S6b buys about 27,000 tokens a turn, and only on long conversations.
- Its price is a summariser call per compaction and detail lost to a summary.
- No evidence shows the work survives compaction that early.
- S4 already took about 13,000 tokens off every turn.
- The harness that compacts at 40 percent of its window (C2) is not Aflow. Aflow compacts at 12 percent of a 1M window.

Two findings together would reopen S6b:

- A measured case where long Helmsman conversations sit above 102,247 for long stretches after S6a and S4.
- A rehearsal that shows the work survives the earlier compaction.

The design below stands as written, for that case.

**Change.** Two rules in the Helmsman's retention profile, in `retentionPolicy.ts` and `conversationStateStore.ts`. `agentTurn.ts` in the executor reads them.

- Compaction starts when the prompt left after clearing passes `clearHighWater`, 55 percent, in place of `compactHighWater`'s 70 percent. At the working budget of 185,904 that is 102,247 in place of 130,133. That closes G5.
- A pressure pass whose selected exchanges free less than `MIN_CLEAR_PASS_TOKENS`, 15,000, clears nothing. The turn then compacts. If compaction finds no range of 3 content turns, the pass clears as today. That closes G4.

**Basis for 15,000, derived and not measured.** A pass breaks the cache from its earliest note, so the history after it is read uncached once. At `glm-flash`'s catalog prices a cached token costs a fifth of an uncached one ($0.03 against $0.15 a million). So the break costs 0.8 of the history after the note, and each freed token saves 0.2 a turn. The pass should repay its break within 16 turns, the window S3 took as twice the recency floor. At Full Circle's trigger point, history is 102,247 less the fixed 40,749, so 61,498. The floor is then 61,498 × 0.8 ÷ (0.2 × 16), about 15,375. A full burst frees 27,886, so a pass with enough candidates is never held.

**Why no per-turn churn, derived.** After a compaction the turn holds the fixed 40,749, a restore of about 4,000 and the last 8 turns. Each result is at most about 4,500 tokens, so 8 turns hold at most about 40,000. The worst case is about 84,749, under the 102,247 that would compact again.

**Cost of a compaction, derived.** The summariser reads about 50,000 tokens at `flash-lite`'s $0.30 a million, and writes up to 1,500 at $2.50. That is about $0.019, near two `glm-flash` turns at §1.1's $0.0095. At the bound below it saves at least 27,128 tokens a turn. That repays the call in about 5 turns uncached, or about 23 turns fully cached.

**What it reuses.** Compaction as Plan 342 runs it, with its floor of 8, its pins, its restore and the `/run/outputs` pointers S6a fixed. The working budget stays at 185,904. Only the trigger share moves.

**Saving.** History at any read stays at or under 61,498 plus one turn's growth, against 88,626 in §1.1. That is at least 27,128 tokens a turn in Full Circle, more at a lower phase of the cycle.

**Risk.** High, as Plan 352 §2 rates history. A summary loses detail, and the agent may then read a result again or ask. The verbatim tail of 8 turns, the pins and S6a's one-call pointers bound the loss.

**Exit.** S6b is held, so its exit is the reopen condition. Both findings must stand before it is built.

- A measured case where long Helmsman conversations sit above 102,247 for long stretches after S6a and S4.
- A rehearsal that shows the work survives the earlier compaction.

**Switch-back.** Revert one pull request. The Helmsman's profile then falls back to the default policy.

### S6c — the restore names the agent's notes

**Change.** `extractPinnedState` in `compaction.ts` adds one verified-state line, "Notes written", listing each memory document the agent wrote with `memory.store.put` in the compacted range. Each line holds its path and the first line the put receipt reports. The paths come from the envelope's `summary` header, `[Memory <path> — …]`, which `buildMemorySummary` writes. That closes G7.

**What it reuses.** The envelope's `operationId` and `summary`, and the restore's verified state. No new store and no new tool.

**As built.** `notesWrittenIn` in `compaction.ts` reads each succeeded put in the compacted range. A receipt that fits inline is JSON, so its `path` and the first line of its `data` are read there. A folded receipt gives its path from the `[Memory <path> — …]` header and its first line from the preview. `PinnedState` gains an optional `notesWritten` field, so the compaction artifact carries each note into the next restore. A later write to one path replaces the earlier entry. The line reaches every agent, because the retention profile that would scope it to the Helmsman belongs to S6b, which is held. It adds a line only for an agent that wrote a note.

**Saving.** None. It adds about 15 tokens for each document written. The seed asks for reads only, so it writes none and adds nothing there.

**Risk.** Low. The restore grows by one line for each note the agent chose to write.

**Exit.** Two reads after the merge, and both must pass.

- The seed's after-read closes a share within five points of 0 percent, S6c's row in "Claimed shares".
- The seed writes no note, so a second read shows G7 closed. In one Helmsman conversation the agent writes a memory document with `memory.store.put`. The conversation then runs until a compaction takes the turn that wrote it.
- One read of that conversation's Context tab after the compaction shows the restore's "Notes written" line. It names the document's path and the first line its put receipt reported. A restore that omits the document fails the exit.

**Switch-back.** Revert one pull request.

### The two questions

**Where does folding pay?** In two places, and nowhere else.

- At arrival, for a result past 12,288 characters, about 3,500 tokens. This is built. Basis: a result folded at arrival never enters history whole, so it costs no cache break. Claude Code, Codex and Gemini CLI fold at arrival too, at larger sizes (Part 1 (a)). Folding lower would cost a second call whenever the agent needs the content, as the constant's own comment says.
- In history, for a result of at least 2,000 tokens, older than 8 turns and outside the current run, in a pass that frees at least 15,000. Basis for 2,000: the note costs up to 200 tokens, a clear must save at least twice its note and never less than 1,500, and a re-read costs a whole turn. Basis for 15,000: the break-even above. Below either floor folding does not pay, and compaction relieves the turn instead (S6b).

**Does a summarise-on-demand operation belong on the agent's surface?** No.

- No source read gives the model a tool to compact its own history. In each, the application (A2, O1) or the person (C1 `/compact`, O2 `/compact`) decides when.
- The right moment is a cold cache or a natural break (C1). The agent sees neither its cache state nor its prompt size.
- A pinned operation costs about 225 schema tokens on every turn (§3.2), and S4 has just cut the pinned set. An on-demand one costs a promotion turn before each use.
- The agent's own summary would run at the main model's price, inside its turn. The summariser runs at `flash-lite`'s.
- What the agent needs is already on its surface: `memory.store.get` reads any cleared result back (a basic), and `memory.store.put` writes a note.

An operator's "compact now" control, like `/compact`, is a later option and not a slice. Nothing measures its saving, and S6b already compacts where clearing cannot relieve the turn.

### Where compaction sits, and why

C2 lowers a published threshold, so it can read as a case for going lower than S6b. It is not one. The four points below weigh it. They change no slice.

**1. S6b is not a step towards a lower point.** Three reasons in this document set S6b's 102,247, and C2 moves none of them.

- It closes G5. Compaction starts where clearing starts, so no band is left where neither acts. A trigger below clearing's would summarise before the cheaper fold has run.
- It is the lowest point free of per-turn churn. After a compaction the turn holds about 84,749 ("Why no per-turn churn", S6b). A trigger near or below that compacts again within a few turns, and each compaction breaks the cache (Part 1 (d)).
- Plan 352 §6 records where a lower point leads. At a working budget of 80,000 the hysteresis collapses into the per-turn churn that `clearLowWater`'s comment exists to prevent.

C2 claims unchanged quality at 400,000. It gives no evidence for a point four times lower, where Aflow already sits. S6b's exit rule is unchanged: it claims at least 25 percent and passes at that floor less five points.

**2. The reason is price, not quality.** C2 names usage and cost as its gain. Aflow's point sits lower for the same reason, and each history token costs Aflow more.

- That harness runs on Anthropic. In Aflow's catalog an Anthropic cached prompt token costs 2.5 to 10 percent of an uncached one (`packages/ai-client/src/catalogModels.ts`, lines 389 to 449). Claude Code reads its prefix from that cache while it is warm (C1, Part 1 (d)). So a long history is cheap for it on each warm turn.
- Aflow's default model, `glm-flash` on Fireworks, prices a cached token at a fifth of an uncached one (line 925). Its cache is not dependable. 36 of 80 unkeyed turns and 20 of 42 keyed turns read nothing from it (Plan 352 §5 and §6, S1's interim verdict).
- So about one turn in two pays every history token in full. Over the windows Plan 352 read, 56 to 77 percent of prompt tokens were paid in full, at cached shares of 44 down to 23 percent.
- Derived: one history token carried for one turn costs Aflow 0.65 to 0.82 of its uncached price (1 − 0.8 × the cached share). On a warm Anthropic cache it costs 0.025 to 0.1. Relative to each model's own price, carrying history is about 6 to 30 times dearer for Aflow.

The operator put the miss rate at two turns in three on 2026-12-15. The reads recorded in Plan 352 show about one in two, so this document cites those reads.

**The pattern.** The compaction point is a function of the model's window and of how dependable its cache is. The window sets the ceiling. The cache sets what each token under that ceiling costs on every turn. A dependable cache makes history cheap and lets the point rise towards the window, as C2's 40 percent does. A cache that reads nothing one turn in two prices every carried token near full, and pulls the point down. C2 still lowered its point, because a cached history still costs something on a long session. It does not show that a lower point keeps quality.

**3. The threshold belongs with the model's catalog data.** Today `WORKING_BUDGET_REFERENCE_WINDOW_TOKENS` gives every model of 200,000 tokens or more the same points (Part 1 (b)). The catalog entry already holds both inputs of the pattern: `contextWindow`, and `cachedPromptPer1M` beside `promptPer1M`. So the threshold should come from the model's catalog entry, not from one constant for every model. Today's points stay the default for a model whose cache has not been shown dependable.

- An install on a provider with a dependable cache should compact later, nearer C2's 40 percent, and keep more of its history verbatim. That provider is the Anthropic slice's (Plan 352 §6).
- That slice has to earn the later point first. Today no breakpoint sits at the end of stored history, so no Anthropic call reads history from the cache (Plan 352 §6, the gap the Anthropic slice closes). Its exit asks for a cached share of at least 50 percent over the warm window.
- The Anthropic slice already makes "which models take breakpoints" catalog data. A per-model threshold sits beside it in the same entry.

This document changes no slice for it. S6b keeps its 55 percent for the Helmsman on today's default model.

**4. The threshold is the operator's to change.** C2's `/autocompact` lets the operator set the model's threshold. "Later options" below already lists an operator's "compact now" control. A per-space compaction threshold joins it there, as the same kind of later option.

- Both are published. "Compact now" is C1's and O2's `/compact`, A2's compaction on demand and O1's `compaction_trigger`. A setting that overrides a default threshold is C2's `/autocompact` and O2's `model_auto_compact_token_limit`.
- The pattern C2 adds supports the per-space threshold. It is a default the catalog would hold (point 3), which the operator overrides for a space whose model or cache differs.
- "Compact now" stays a later option too. Its saving is still unmeasured, as stated above.

### Rejected alternatives

_Rejected — lower the 2,000-token size floor, or clear mid-size results sooner:_ it is Plan 349's C, which Plan 352 §8 rejects. Each extra clear rewrites history and misses cache once.

_Rejected — lower the recency floor from 8 to the published 3 (A1, GM):_ Plan 342 D1 records the evidence. With 3 turns, a result the agent was still acting on became a stub it then read again.

_Rejected — let pressure clearing take the current run:_ Plan 342 D2 rejects it, because compaction already relieves the run. S6b brings that relief sooner instead.

_Rejected — lower the working budget:_ it moves all three trigger points at once, the clearing stop point included. S6 as first designed would have reached its plateau through compaction at 84,000 whenever clearing ran out of candidates. S6b moves only compaction's trigger, which is the part that acted.

_Rejected — fold at arrival below 12,288 characters:_ each folded result the agent needs then costs a second call, a whole prompt.

_Rejected — warn the agent before a clear or a compaction so it writes notes, as A1 does:_ each warning costs a turn, a whole prompt, and it teaches by prompt text. S6c names the notes the agent has written, and S6a makes every result readable again.

_Rejected — a rolling window that masks every turn (J1):_ it rewrites history on every turn, and J1 itself reports its worse cache behaviour. Plan 352's cache work would lose to it.

_Rejected — a pass floor that scales with the history after the earliest note:_ it fits the break-even more closely, but it adds a computation to every pass. One constant set at the trigger point's history is the larger value, so it holds every smaller case.

_Rejected — Anthropic's server-side context editing:_ the default model runs on Fireworks, and two clearing systems on one history would contend. It belongs to the Anthropic slice, if anywhere.

### Later options, not slices

- Compaction at a cold turn (G6). The first turn after a gap longer than the provider's cache lifetime reads history uncached anyway, so a compaction there costs no extra break. C1 compacts a session left idle, which is the nearest published form. It waits on S1's verdict on expiry, which sets that lifetime.
- One line pointing at the `/run/outputs/` listing in place of the restore's bare older paths. The listing names each result's operation, which a bare path does not. It reopens Plan 342 D7, which costs about 15 tokens a path on every turn.
- An operator's "compact now" control.
- A per-space compaction threshold, which overrides the default the model's catalog entry would hold. C2's `/autocompact` is its published form, and the pattern C2 adds supports it ("Where compaction sits, and why", point 4).
- A compaction point read from the model's catalog entry, its window and its cache, in place of one constant for every model. An Anthropic install whose cache the Anthropic slice's exit shows dependable compacts later, nearer 40 percent (point 3).

### Claimed shares

This replaces the claimed-share rows of Plan 352 §6. Each basis is derived and not measured.

| S6 slice | Claimed share of the history-token gap | Basis                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S6a      | 0 percent                              | It changes what a note points at and sends no token. In the band where history stays, clearing has already taken every eligible result (G5), so a clearing slice has nothing left there to take. The 44 percent came from the one-number budget, whose plateau came through compaction. That share moves to S6b.                                                                                                                      |
| S6b      | At least 25 percent                    | After S6b, the prompt left after a turn's passes never stays above 102,247. A read can sit one turn's growth above that, at most about 5,000, since 8 turns hold at most about 40,000. So history at a read is at most 102,247 plus 5,000 less the fixed parts. With §1.1's Full Circle figures that is 66,498 against 88,626, a closed share of 22,128 ÷ 88,626, about 25 percent. A read at a lower phase of the cycle closes more. |
| S6c      | 0 percent                              | A note's name adds about 15 tokens and removes none. The seed writes no note, so it adds nothing there.                                                                                                                                                                                                                                                                                                                               |

**The formula behind S6b's row.** With the before-read's history H, fixed parts F and one turn's growth g, about 5,000, the claim is at least (H − (102,247 + g − F)) ÷ H, and zero when that is negative. The seed's first read has not been recorded. If its H or F differs from §1.1's, the owner restates S6b's row from that read before S6b's before-read. A before-read under 102,247 in total leaves S6b nothing to close in the seed.

## How it is proven

The case that fails if this design is wrong: after S6b, the seed's after-read still shows history above 102,247 less its fixed parts. Then clearing and compaction together do not bound the turn, and G5 is not the cause.

For S6a, the case that fails is a cleared result in a later read whose pointer is refused, or a result-only note with no `read:` line. The chat-history route returns the messages a turn sent, so one read of the Context tab shows either.

For S6c, the case that fails is a restore after a compaction that lists no document the agent wrote in its range.
