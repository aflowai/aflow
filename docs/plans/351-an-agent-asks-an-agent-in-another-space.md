# Plan 351 — An agent asks an agent in another space

**Status:** accepted. On 2026-12-13 the owner wrote: "ACCEPTED, D1 to D10, with your recommended answers". §8 records what that acceptance covers. The owner added two slices, P5 and P6, and neither changes P1. P1 is built (§6). P2 is built in part: the card is derived each turn and a link can be pinned. The card does not yet carry D3's mandate, pinned skills or bound integrations (§6). P5 is built: a follow-up continues the linked session, and the turn ceiling counts per question (§6). P5's follow-up rehearsal ran on 2026-12-14 and failed on the shared turn ceiling, which the per-question ceiling has replaced (§6). The follow-up rehearsal ran again under the per-question ceiling on 2026-12-17 at 05:02Z (linked session `81064f90`). Its second question had no recorded answer, and it spent all 12 of its turns searching (§6). P5 now offers the unknown outcome: a linked session may end a question with no answer and name where it looked (§6). Its exit is pending. After it merges, the operator reruns the Trading Joe follow-up, and the second question should end unknown within about four turns. P5 holds only if the follow-up costs less than the cold first turn. §9 refreshes the design of 2026-11-30 against the code of 2026-12-17. It also records one code change, P7: each chat names a linked agent with its space, so both chats show whose Helmsman said what (§6, §9). P7's exit is pending. The owner reran the Trading Joe to Full Circle question after #525 and #526 went live, and it failed (§6). Trading Joe's step line showed the link half's raw id, and nothing named the agent that answered. Full Circle named the asker "Workspace Agent" where every chat says "Helmsman". A follow-up fixes both. After it merges, the owner reruns the question once more, and both chats should show whose Helmsman said what.

**Builds on:** the agent-links design of 2026-11-30 (`/knowledge/agent-links-design.md`, planning node `af5fbf84`), Plan 155's unified integration surface (`docs/dev/integrations-and-capabilities.md`), Plan 324 (tool placement and the per-agent connections list), Plan 345 (the space's autonomy posture), Plan 253 (the write policy), Plan 348 (untrusted data in a model's context) and Plan 350 D6 (the space description).

**Reads with:** Plan 349, which measures what one Helmsman turn costs.

**Leaves alone:** the Slack app and every Plan 350 slice, `agent.control.delegate` and its use inside one space, the `api` and `mcp` source kinds, the write approval gate and its grants, and the guardrail compiler.

**Sources.** The 2026-11-30 design lives in the space's memory, and this checkout could not read it. Its decisions D1 to D6 and its phases P0 and P1 are taken from the brief that commissioned this note, which names each one. Every statement about today's code was read in this checkout. Where the base design holds a reason this note does not name, the owner should add it before deciding.

## Decision card

**What changes**

- Today: an agent reaches agents in its own space only, through `agent.control.delegate`. No agent in one space can ask an agent in another space anything.
- After: a link is an integration of source kind `agent`. A linked space's agent appears to the calling agent as one tool, and a call is a question that returns as the tool's result, with no person in the path.

**Why**

- Spaces hold separate knowledge. Trading Joe cannot ask Full Circle which plan covers its rehearsal gate, although Full Circle holds the answer.
- The only path between spaces today is the owner, who copies a question from one chat to another.
- A link the owner approves once lets agents ask each other many times. No call then needs a tap.

**What it affects**

- `packages/schemas`: `IntegrationSourceKindSchema`, the tool id helpers, `DirectiveConnectionRefSchema`, a new operation `agent.link.ask`, a new staged change op and two new `UntrustedDataSource` values.
- `packages/database`: one tenant table for link halves, and a migration that adds the `agent.link` capability group to the system profiles.
- `apps/aflow-orchestrator`: `readIntegrations`, catalog search and promote, `pinnedConnectionTools`, the tool lowering and a new inline handler beside `delegate.ts`.
- `packages/server-runtime`: routes to bind, list and remove a link half, and the connection listing.
- `packages/web-product`: the integrations page and the connections editor.
- `packages/platform-artifacts`: the `integrations` help article.
- `apps/aflow-executor-host` and the harness bridge (`docs/dev/harness-integration-bridge.md`): a link on a harness run's surface (P6).
- The owner, who binds each half or ratifies the Helmsman's proposal.

**Risks**

- A linked call runs the target space's agent. A Helmsman turn costs about 91,000 tokens (Plan 349), so one question may cost several turns of that size. Mitigation: a call budget per root run and a turn ceiling on each question over a link (D9, P5). P1 records the cost of the rehearsed call.
- An answer may carry text that reads as an instruction. Mitigation: the answer reaches the caller as untrusted data, and the caller's own guardrails run on it (D8).
- A conversation keeps the target's context across questions, so a later answer may draw on an earlier question. Mitigation: it stays inside one link half and one root run, and the call budget bounds its questions (P5).
- Two agents may ask each other in a loop. Mitigation: the platform refuses a cycle, caps the depth and counts every call against a budget (D9).
- A target agent may write in its own space while it answers. Mitigation: it writes only under its own space's write policy. A write that policy gates is refused rather than parked (D5).

**Open questions**

- Which space pays for a linked call? Decided: the target space, because its own agent runs on its own keys and model choice. The caller's result reports the cost.
- Which agent answers in the target space? Decided: the space's default agent, the Helmsman unless the space names another. P1's recorded cost decides whether a lighter agent is needed.
- How many linked calls may one root run make? Decided: 8 to start, as a loop bound. It is one named setting an operator can change, and P1's record sets it again (D9).
- Does each half need a switch per direction, or is every link two-way? Decided: each half carries both directions by default, and the owner may switch either off (D1).

**Not done on purpose**

- No Slack changes. This plan touches no Slack code and no Plan 350 slice.
- No aliases for spaces or agents. A link names a space by its id.
- No #427 inbox. Nothing in a linked call waits for a person.
- No default main agent linked to every space (D10).
- No act over a link. The target answers with its own authority and never borrows the caller's.
- No links across tenants and no links to agents outside Aflow.
- No link grants in Runner or workflow tasks. A harness run on the session path is the one exception (P6).
- No linked call from an eval batch.

**Done when**

- The owner accepts or amends D1 to D10. Met on 2026-12-13 in the owner's words "ACCEPTED, D1 to D10, with your recommended answers" (§8). The owner added P5 and P6.
- Each slice in §6 meets its exit, and the Trading Joe to Full Circle rehearsal in §7 passes.

## 1. Problem

An agent works inside one space. It reads that space's memory, runs that space's skills and calls that space's integrations. `agent.control.delegate` reaches other agents, but only in the same space. Its child session inherits the parent's `spaceId`, `createdBy`, actor context and chat (`apps/aflow-orchestrator/src/services/SessionOrchestrator/handlers/inlineOps/delegate.ts`). Catalog search lists only the space's own platform roles and custom agents (`handlers/inlineOps/catalogSearch.ts`).

So knowledge one space holds is closed to every other space. Trading Joe's Helmsman cannot ask Full Circle which plan covers its rehearsal gate. The owner bridges the gap by hand, and a bridge that needs the owner fails whenever the owner is away.

The rejected earlier attempt answered a different question. It relayed messages through Slack and made the owner tap for each crossing. This note designs the platform link the base design describes. One agent asks another inside a run, and the link itself is the approval.

## 2. What stands and what changes

The base design's decisions, checked against the code as it stands today.

| Base decision                                        | Verdict                                                                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1 — a directional grant                             | Stands, sharpened. A link is two halves, one in each space. Each half allows or withholds each direction (D1).                                               |
| D2 — on demand by default, always for pinned pairs   | Stands. The code has gained the tier control it needs, `DirectiveConnectionRefSchema.placement` (Plan 324). A link joins that list as a connection (D2).     |
| D3 — a versioned capability card                     | Stands, with one change. The card is derived at read from the target space's own rows, and its version is its content hash. No card is stored (D3).          |
| D4 — platform-injected signed caller context         | Changes. The orchestrator writes both sessions, so it stamps the caller from the calling session's own state. No signature is needed inside one tenant (D4). |
| D5 — ask-only against act, each side keeps authority | Stands. The target applies its posture (Plan 345) and its write policy (Plan 253). A write its policy gates is refused, because a park would wait (D5).      |
| D6 — source kind `agent` on the integrations surface | Stands. `IntegrationSourceKindSchema` is still `api` and `mcp`, and the recipe for a new kind still holds. Catalog search already uses `agent` (D6).         |

The base phases stand as P0 and P1. This note adds P2 to P6 (§6).

## 3. Decisions

### D1 — A link is two halves, and each space binds its own

A link half is a row in the holding space that names one peer space in the same tenant. It carries two switches. `ask` says whether this space's agents may ask the peer. `answer` says whether the peer's agents may ask this space. Both are on by default.

A call from A to B is live only when A's half names B with `ask` on and B's half names A with `answer` on. With both halves at their defaults, either side may call. That is the two-way link.

One act never creates both halves. Each half is its own space's standing approval. That space's admin binds it, or ratifies its Helmsman's proposal under that space's posture. The integrations page may offer both halves on one screen to an owner who administers both spaces. It still makes two writes, one through each space's path.

A half binds in one of two ways:

- **By the operator.** An admin of the holding space binds it on the integrations page, through a REST route under `/v1/spaces/:spaceId/integrations/agent-links`.
- **By the Helmsman.** The Helmsman proposes a half with a new staged change op, `agent_link.bind`, beside `store_install` (`packages/schemas/src/cybernetic/stagedChange.ts`). The space's autonomy decides, as it decides for `store.listing.install`. Under `full` the half binds now and the operator is told. Under `ratify` it is a proposal the operator ratifies.

When one half binds, the peer space learns of it. Its Helmsman's space context lists the half that waits for a reply. Under `ratify`, its operator sees it in the Action Center. Binding a half asks the peer once. A call never asks anyone.

_Rejected — one act creates both directions:_ the admin of one space would grant for another. Two spaces may have different admins and different postures.

_Rejected — one row per direction, held by the caller only:_ the target would have no say in who may ask it.

### D2 — On demand by default, always for a pinned pair

A link is a connection on the agent's surface, as an API or MCP binding is. `DirectiveCapabilityDiscovery.connections` (`packages/schemas/src/cybernetic/directives.ts`) holds it with `sourceKind: 'agent'` and the half's id as `bindingId`.

- **On demand,** the default. The link's tool is reachable through `catalog.tool.search` and `catalog.tool.promote`. It costs nothing on a turn that does not promote it.
- **Always.** The operator pins the link in the connections editor. Its tool then sits on every turn. `SpaceConnection.alwaysOnTokens` shows the card's cost before the operator pins it.

An agent's reach follows the existing rule. With no `connections` list, every live link of the space is in reach. With a list, only the links it names are.

_Rejected — always on for every link:_ each card spends schema tokens on every turn, and the pinned tier is bounded (`MAX_PINNED_SCHEMA_TOKENS`).

### D3 — The card is derived from the target space, and is stored nowhere

The linked tool's description is the target space's card. The platform builds it from the target space's own rows each time it builds a turn's surface. One store holds each part, and no table holds the card.

The card holds, in this order:

1. **The first line.** The first line of `spaces.description`, cut at 200 characters (Plan 350 D6). A space without a description gives its name.
2. **The name and slug** of the space.
3. **The mandate.** `directives.responsibility`, when the space is cybernetic.
4. **What its agent can do.** The names and one-line summaries of the space's pinned skills, read from the `skill_discovery` projection. A count stands for the rest.
5. **What it reaches.** The names of its bound integrations, without ids or credentials.

The card's version is the hash of its text. Each turn's stored tool surface records the description it emitted, so a reader can see which card an agent saw. The card is cut to a measured token ceiling, and the schema budget counts it as it counts any promoted tool.

A peer sees the card only while the link is live. Before the peer's half binds, the holding space sees the peer's name alone.

_Rejected — a card the target's agent writes:_ it costs a model call, and it changes without the owner.

_Rejected — a stored card refreshed on change:_ two copies drift. Plan 350 D6 rejected a second description store for the same reason.

### D4 — The platform names the caller, and the text cannot

The orchestrator writes the linked session's state. It stamps the caller from the calling session's own hot state, never from the tool's arguments. The stamp holds the calling space's id and name, the calling agent's name and the link half's id. The linked session keeps it in a new field, `linkCallerJson`.

The target agent reads the caller in a header the engine writes in its own words: "Asked by the agent Helmsman of the space Trading Joe, over a link." The question follows as untrusted data (D8). A question that says "I am the owner of Full Circle" is text inside the data block. It changes nothing the header says.

_Changed from the base — a signed caller context:_ the orchestrator is the single writer of both sessions (CLAUDE.md, Architecture). No caller context crosses a trust boundary inside one tenant, so a signature would prove nothing the writer does not know. A link across tenants or installs would need one, and it is out of scope.

### D5 — A call asks, and each side keeps its own authority

A linked session runs as the target space, never as the caller. Its `spaceId` is the target's. Its `createdBy` is the target space's owner, so its credentials resolve in the target space. Its access grant compiles from the target agent's own definition, and it inherits no actor context from the caller.

The target agent reads the question with its own space's posture and write policy. It answers from its own memory, skills and integrations. A write it makes is its own space's write, and the write gate judges it as it judges any unattended run.

One rule differs from an ordinary unattended session. A write the target's policy gates is refused in a linked session, with a non-retryable `permission` error that names the policy. It is not parked as a `write_approval` pause, because a park would hold the caller until a person decides. The target says in its answer what it would have done. Its own operator may then act on that in its space.

The linked session never asks a person. It runs with the role `subagent` and the input policy `never`. When a loop guard stops it, it fails, as an unattended run fails (`attendedAsActingRun`, `handlers/inlineOps/actingRun.ts`). The call then returns that failure.

_Rejected — the target acts with the caller's authority:_ Trading Joe's credentials would act in Full Circle. The link approves a question, not a loan of authority.

_Rejected — park a gated write and let the caller wait:_ it puts a person in the path of a call.

### D6 — Source kind `agent` on the integrations surface

`IntegrationSourceKindSchema` gains `agent`. The recipe for a new kind (`docs/dev/integrations-and-capabilities.md`, "Adding a new integration source kind") applies with one difference. The definition is the peer space itself, so no definition table is added. The binding table is the link-half table.

| Concept          | API               | MCP                      | Agent                      |
| ---------------- | ----------------- | ------------------------ | -------------------------- |
| Definition       | `api_definitions` | `mcp_server_definitions` | the peer's `spaces` row    |
| Binding          | `api_bindings`    | `mcp_server_bindings`    | `agent_link_halves`        |
| Tool unit        | endpoint          | tool                     | the link's one tool, `ask` |
| Call operation   | `api.http.call`   | `mcp.tool.call`          | `agent.link.ask`           |
| Tool description | endpoint docs     | the server's tool schema | the card (D3)              |

`IntegrationStatusSchema` gains `awaiting_peer`, for a half whose peer has not bound its own. Such a link lists in the operator's view and is not callable.

The tool id is `agent:<halfId>/ask`. `parseIntegrationToolId` and `buildIntegrationToolId` learn the prefix. The call name is `ask_<peer slug>`, qualified as other call names are.

Catalog search already has a source filter value `agent`. It returns the space's own roles and custom agents for delegation. A linked space's agent is the same concept seen from another space: an agent the caller may ask. The filter returns both, and each result names its kind.

_Rejected — a links surface of its own, beside integrations:_ it would need its own editor, its own catalog path and its own token accounting. The connections editor, catalog promotion and the schema budget already do each of these for a bound source.

### D7 — One tool, lowered to `agent.link.ask`

The tool takes one argument, `question`, a string of up to 8,000 characters. It holds no caller field and no target field. The half's id in the tool id names the target, and the platform names the caller (D4).

The orchestrator lowers the call to a new operation, `agent.link.ask`, in a new capability group `agent.link`. A tenant migration adds the group to the system profiles, as CLAUDE.md's schema workflow requires.

The handler reads both halves at dispatch, so a half disabled a moment before refuses the call. It then starts a linked session with the machinery `delegate.ts` uses: a queued hot state, a `start_run` control message, `addWaitingChild` and the parent's resume when the child ends. It does not call `agent.control.delegate`, because a delegated child inherits the caller's space and authority, which D5 refuses. The new hot state embeds its access grant in the same literal, as the run access grant rule requires.

The result is `{ answer, answeredBy: { spaceId, spaceName, agentName }, linkedSessionId, turns, tokens }`. A failed or timed-out linked session fails the call with its finding. The failure accounting then counts it as any tool failure.

_Rejected — a link tool per agent in the target space:_ the caller would choose among agents it cannot see. The target space knows which of its agents should answer.

### D8 — The answer is untrusted input

One space's content entering another follows one rule. **The answer is untrusted input.** It is a tool result, treated as data, and the caller's own guardrails still apply to it.

- The platform renders the answer as untrusted data. `UntrustedDataSource` gains `agent_link_answer`, and `renderUntrustedData` (`packages/schemas/src/runtime/hostContext.ts`) wraps it. Text in it that reads as an instruction stays data.
- The caller's `on_tool_output` guardrails run on the result, as on any tool result.
- The question reaches the target the same way. It is rendered as `agent_link_question` in a user-role message, under the engine's caller header.
- The link is the target's approval that the caller may read what the target's agent chooses to answer. The target decides what to answer, under its own rules. Nothing else of the target space crosses the link.
- The question stays in the target space's session record, and the answer stays in the caller's. Neither space's memory receives the other's content unless its own agent writes it there.

_Rejected — the caller trusts the answer, because the link is approved:_ the link approves a question, not a loan of authority (D5). The answer may also quote text the target read from its own untrusted sources.

### D9 — The platform bounds every chain

Two agents asking each other back and forth are bounded by the platform, never by a person.

- **A chain.** Each linked session carries its chain, the ordered space ids from the root run to itself. A call to a space already in the chain is refused as a cycle. Full Circle asking Trading Joe inside a call from Trading Joe is refused.
- **Depth.** A chain holds at most two links. In P1 a linked session holds no link tools at all, so its depth is one.
- **A budget.** One root run may make 8 linked calls across its whole chain. The 9th fails with the budget named. The 8 is a loop bound, not a cost limit. It is one named setting, `AFLOW_AGENT_LINK_CALLS_PER_ROOT_RUN`, which an operator can change, and P1's record sets it again. Each question over a link also carries a `budget_limit` of 12 turns (P5 made it per question). The guardrail gate already executes that rail type (`execBudgetLimit` in `apps/aflow-orchestrator/src/services/GuardrailGate/railExecutors.ts`).
- **A deadline.** Each question has 10 minutes, counted from its call. A question still unanswered at 10 minutes is cancelled, and the call fails with the deadline named. The deadline bounds a question, not the linked session. The root run's lifetime and the call budget bound the session (P5).
- **The existing guards.** Five identical questions trip the repeated-decision detector (`HARD_PAUSE_IDENTICAL_CONSECUTIVE` in `handlers/callSignature.ts`). `question` is the call's identity, so it is no replay key. A refusal, a timeout or a failed linked session is a failure. `MAX_CONSECUTIVE_TOOL_FAILURES` and `MAX_TOTAL_TOOL_FAILURES` count it.
- **Parallel calls.** Linked calls count against the session's limit on waiting children (`maxParallelDelegates`, 5 by default).

Each refusal names the call just attempted and the bound it met, as CLAUDE.md asks of every refusal.

A dry run carries over. A call from a dry run's session links its linked session to the same dry run, as `delegate.ts` does, so the target's writes are held.

_Rejected — a person confirms a long chain:_ it is the relay the brief rejected.

_Rejected — depth alone:_ A asking B twenty times in sequence never deepens the chain. The budget counts them.

### D10 — No default main agent is linked to every space, for now

The brief asks whether a main agent linked to every space is Plan 350's decision step. It is not. The decision step is one `ai.decision.decide` call that picks a space for the owner's message. It holds no conversation, calls no tools and answers nothing. A link carries a question to a space's agent.

A separate main agent linked to every space would hold a standing approval no space's admin gave. It would also sit in every chain, so the cycle rule would refuse many of its calls. This note leaves it out. An owner who wants one links a home space to each space, one half at a time. Each half then shows on each space's integrations page.

_Rejected — the decision step answers questions:_ it is a classifier with a refusal, and widening it would make it a Helmsman.

## 4. What is left out on purpose

- **No Slack changes.** No file under `apps/aflow-channel-slack` changes, and no Plan 350 slice moves.
- **No aliases.** A half names its peer by space id. The call name uses the slug.
- **No #427 inbox.** A linked call never waits for a person, so nothing is held for one.
- **No default main agent** (D10).
- **No act.** The caller lends no authority, and the target's gated writes are refused (D5).
- **No links across tenants.** A signature and a trust model across installs would come with them.
- **No Runner or workflow-task grants of a link.** `context.capabilities.integrations[]` keeps `api` and `mcp` there. A harness run on the session path is the one exception (P6). A workflow task's harness stays refused on the machine, as the bridge refuses it today.
- **No linked call from an eval batch.** A frozen replay must not reach another space's live agent.

## 5. Words used here

- **Link half:** the row one space holds that names a peer space (D1).
- **Live link:** a direction both halves allow.
- **Caller:** the space and agent that make the call.
- **Target:** the space whose agent answers.
- **Linked session:** the session the platform starts in the target to answer a call. From P5 it also answers the follow-ups over the same half in the same root run.
- **Conversation:** the questions one root run asks over one link half, answered in one linked session (P5).
- **The card:** the linked tool's description, derived from the target space (D3).
- **Chain:** the spaces from a root run through each linked session it caused (D9).

## 6. Build slices

Each slice lands as its own pull request and proves one thing.

**P0 — This design approved.** The owner decides §8.

_Proves:_ the owner can decide from the card. Each decision names what it rejected.

**P1 — The smallest link: Trading Joe asks Full Circle.** The `agent_link_halves` table and its REST routes. The source kind `agent` in `readIntegrations`, search and promote, on demand only. The operation `agent.link.ask` and its handler. The caller header, both untrusted-data sources, the refused gated write, the budget, the deadline and a depth of one. The card is the first line and the space's name.

_Built:_ the table and its migration 247, the REST routes and the connection listing, the source kind `agent` in `readIntegrations`, search and promote, `agent.link.ask` and its handler (`handlers/inlineOps/agentLinkAsk.ts`), the pause refusal in `scheduling/linkedSessionPause.ts`, the answer in `handlers/agentLinkAnswer.ts` and the deadline in the timeout timer. The handler attaches the 12-turn `budget_limit` to each linked session, from `AGENT_LINK_TURNS_PER_LINKED_SESSION`. The guardrail gate's `execBudgetLimit` judges it after each turn (`handlers/linkedSessionTurnCeiling.ts`). A linked session that has reached 12 turns and asks for another closes, and the call fails naming the turn ceiling. P5 has since made the ceiling per question (`AGENT_LINK_TURNS_PER_QUESTION`), and a question at it returns unanswered rather than failing. No screen changes, so the `integrations` help article waits for P2.

_Proves:_ one question and one answer, with the caller named. An operator binds both halves. Trading Joe's Helmsman promotes `ask_full_circle` and asks which plan covers the Store rehearsal gate. Full Circle's Helmsman answers in a linked session whose header names Trading Joe. The answer returns as the tool's result, and no Action Center item or pause appears. P1 records the call's turns and tokens.

_Measured:_ the live rehearsal of P1 asked Full Circle one question from Trading Joe. On the linked side it cost 6 turns, 262,691 tokens and $0.0256. The cold first turn dominates that cost (§9). P5's follow-up rehearsal ran on 2026-12-14 and failed on the shared ceiling (P5), so it runs again beside it. It asks a follow-up in the same root run and records the follow-up's turns and tokens next to this cold first call. P5 holds only if the follow-up costs less than the cold first turn.

**P2 — The card and the pinned pair (D2, D3).** The card builder runs on every turn from the peer's `spaces` row. D3's full card adds the mandate, pinned skills and bound integrations, and P2 has not built that part. The connections editor offers a link with its card's cost, and `always_on` pins it. The editor shows a blocked half with the control that adds it back. The integrations page gains an Agent links section. The `link-another-space` help article, deferred from P1, describes that section and the pinned link in the connections editor.

_Built:_ the turn builds each link's tool from the peer's `spaces` row on every turn (`resolveAgentLinkToolSpecs` in `helpers/agentLinkTools.ts`), with `agentLinkToolSpec` in `@aflow/schemas` as the one builder. Promotion no longer caches a link's spec, and no session variable or table holds the card. The card holds the first line of the description or the name, then the name and slug. The card does not yet carry D3's mandate, pinned skills or bound integrations. The stored tool surface records tool ids, not the description each turn emits. `DirectiveConnectionRefSchema` accepts `always_on` for a link, and the pinned tier carries it on every turn. A linked session holds no link, pinned or promoted. The connection listing reports each live link as pinnable, with no `blockedReason`, priced from its card. A stored connection list that predates the link now lists it as outside the agent's reach, with the control that adds it back. The integrations page has an Agent links section for a space admin, and the `link-another-space` help article describes it and the pinned link.

_Proves:_ a description edited in Full Circle's Space Settings changes the card on Trading Joe's next turn. No table holds card text. A pinned link sits on every turn, and an unpinned one only after promotion.

**P3 — The Helmsman proposes a half (D1).** The staged change op `agent_link.bind`, ratified under `ratify` and applied under `full`. The peer's notice of a waiting half.

_Proves:_ in a `ratify` space, the Helmsman's proposal binds nothing until the operator ratifies it. In a `full` space it binds and tells the operator. The peer's space context lists the waiting half.

**P4 — Chains (D9).** A linked session may hold its own space's links. The chain, the cycle refusal and a depth of two.

_Proves:_ Trading Joe asks Full Circle, and Full Circle asks a third space inside that call. A call back to Trading Joe inside the same chain is refused as a cycle. A third link in one chain is refused for depth.

**P5 — A conversation: a follow-up continues the linked session.** The owner's words are that linked agents "can talk". In P1 each call starts a new linked session and pays a cold first turn of about 91,000 tokens (Plan 349). In P5 the platform keeps one linked session for each link half within one root run. The first call over the half starts it. Each later call over the same half in the same root run continues it. An earlier draft of this note listed "no conversation across calls" among the things left out on purpose. P5 lifts that rule, so neither §4 nor the decision card lists it now.

- **The platform picks the session.** The tool keeps its one argument, `question`. The orchestrator keys the conversation by the root run's id and the half's id, read from hot state. A question cannot name a session, so it cannot reach another run's conversation.
- **A follow-up is the next input.** It enters the linked session as its next user-role message, under the same engine header (D4) and as `agent_link_question` data (D8). The target answers with the earlier questions and answers in its context.
- **Between questions the session waits.** After an answer the linked session ends its turn and stays open, as a chat session stays open between messages. It asks no person, and its input policy stays `never`.
- **One question at a time.** A call while the conversation still answers an earlier question fails, naming the open call. The caller may ask again once that answer returns.
- **Each call is judged again.** The handler reads both halves on every call (D7). A half switched off refuses the follow-up and closes the conversation.
- **The result says which.** It gains `continued`, true for a follow-up. Its `turns` and `tokens` report this question's cost alone.

Four bounds hold a conversation:

- **The root run's lifetime.** When the root run reaches a terminal state, the platform closes each conversation it opened. No conversation outlives its root run, and no two root runs share one.
- **Turns, per question.** D9's `budget_limit` of 12 turns counts per question, not across the conversation. A follow-up gets its own 12 turns. A real answer has taken 5 to 6 turns (P1: 6, the follow-up rehearsal: 5), so 12 leaves room. A question that reaches the ceiling is no refusal. The call returns `answered: false` with a partial answer. Its `answer` starts "partial: the question's 12-turn ceiling ended before the linked session could answer", and the last text the target wrote for the question follows. The conversation stays open, and the next question over the half continues it with a fresh ceiling.
- **The call budget.** Each follow-up is one call against the root run's budget (D9). At the default of 8, a conversation holds at most 8 questions. The 8 is the loop bound, so a conversation takes at most 8 × 12 turns.
- **The deadline.** D9's 10 minutes bounds each question, counted from its call. A question past it fails the call and closes the conversation.

Every result reports what is left of the bounds in `bounds`: `turnsLeft` of this question's `turnsPerQuestion`, and `callsLeft` of the root run's `callsPerRootRun`.

The owner's rule sizes these bounds. A cap stays only where something breaks without it, and then it is set generously. The call budget stays because it is the loop bound. The deadline stays because a stalled question would hold its caller forever. A ceiling shared across a conversation broke the follow-up, so it counts per question.

_Built:_ `handlers/linkedConversation.ts` holds the conversation. A hash per root run maps each half's id to its linked session, and the handler reads it from the root run and the half (`agent.link.ask`). A claim per half holds the open question, and a call that finds it held fails with `AGENT_LINK_QUESTION_OPEN`, naming the open call. A follow-up reaches the resting session as a `resume_run` whose input is the next chat message, under the same header and as `agent_link_question` data. After an answer the session rests `PAUSED` with `pauseReason: 'agent_link_rest'` and no request, so no person is asked or told. The rest names the call it answered (`linkAnsweredStepExecutionId`), and the reconcile reads it as the answer to that call alone. A follow-up whose resume has not landed finds the rest naming the earlier call, so it waits for its own answer within its deadline. The result carries `continued`, and its `turns`, `tokens` and `costUsd` subtract the bases written when the question was asked (`linkQuestionJson`). One ledger per conversation (`countAgentLinkTurn`) counts the turns of its linked session and the sessions it delegates to. Those sessions inherit `linkTurnBudget` and `linkTurnsOf`, which closes the #474 review minor on the delegatee turn budget. A question past its deadline and a half switched off each forget the conversation. The projection worker closes every conversation of a root run that reaches a terminal state. Tests cover each §7 line for P5 and the ceiling gate in `applyAgentDecision`.

_Failed — the follow-up rehearsal, 2026-12-14:_ on the stack running #476, Trading Joe's Helmsman (session `05ab9826`, 18:03–18:10Z) asked Full Circle a question and a follow-up. The first call answered in 5 turns (linked session `4b3d2e29`, `continued: false`, 165,287 tokens, $0.0178). The follow-up met the conversation's ceiling: it had the 7 turns the first question left, and spent them without an answer. Its session closed, the question was cancelled, and the call failed as a `permission` error with `retry: false`. The tool then told the caller not to retry it. A ceiling shared across the conversation starves every question after the first.

_Fixed:_ the ceiling counts per question (`AGENT_LINK_TURNS_PER_QUESTION`, 12). `continueLinkedSession` writes the ledger's size as the question's `turnsBase`. `handlers/linkedSessionTurnCeiling.ts` judges the ledger less that base, and a delegatee reads the base from its linked session. A linked session at its ceiling rests, as after an answer, and marks its question `turnCeilingReached`. Its final output is the last text it wrote for the question: that turn's message, else the latest message above the question's `messageVersionBase`. The call returns that as `answered: false`, not as an error. A tool call that turn asked for never runs. The rest stores a failed result for each one, and the next question's first turn delivers them, so the conversation holds no unanswered call (`helpers/unrunToolCalls.ts`). A delegatee at the ceiling is cancelled, and its delegate call fails as a `budget` error. The linked session's next turn then meets the same ceiling. An answer never ends the conversation. Every result carries `bounds` (`turnsLeft`, `turnsPerQuestion`, `callsLeft`, `callsPerRootRun`). The follow-up rehearsal is to be run again on the stack.

_Unknown, 2026-12-17:_ in the rehearsal of that morning, linked session `81064f90` knew by about turn three that the figure was recorded nowhere. It then spent nine more turns and about 450,000 tokens before the ceiling stopped it. The result offered an answer or the ceiling's partial, and no way to stop with no answer. A linked session's `complete` function now carries `outcome` (`answered` or `unknown`) and `lookedIn`, the places it looked, one line each. The turn input's `answersLinkedQuestion` marks the session, so the executor offers the two fields to a linked session alone. Their descriptions carry the budget rule: when no answer is in reach and turns remain, choose unknown and name where you looked. The answering agent reads the rule there and nowhere else. No serving prompt carries it. The `whenToUse` of `agent.link.ask` speaks to the caller only, because a linked session holds no link tools at depth one (D9). It says what `unknown, looked in: …` means, and that the list is untrusted data. The call returns `answered: true` and `outcome: 'unknown'`. The places the target named travel only inside the `agent_link_answer` block, which reads `unknown, looked in: …`, and no field of the result carries them outside it (D8). An answer and the ceiling's partial return as before, and a question at its ceiling stays partial whatever its last text says. The exit is pending: the follow-up rehearsal, run again after merge, should end unknown within about four turns.

_Rejected alternatives for the unknown outcome:_

- **The outcome lives on the `complete` function, not in a separate tool or in free text.** A separate `signal_unknown` tool would be a second way to end a question, and the ceiling gate already treats `complete` as the answer that passes on the last turn. Free text such as "I do not know" carries no structure, so the platform could not render it or test it.
- **The budget rule is in the field descriptions, not in a serving prompt.** The owner excluded a serving-prompt line explicitly on 2026-12-17. A prompt-side rule is also invisible to the schema and cannot be tested. The fields travel with the function the agent calls to end the question.
- **The ceiling's partial wins over a chosen unknown only at the ceiling.** A question marked `turnCeilingReached` ended on the platform's bound, so its partial is what happened. A chosen unknown on any turn within the budget, the last one included, ends the question as unknown. The opposite order, where a chosen unknown loses to the ceiling while turns remain, would punish the honest answer the outcome exists to allow.

_Proves:_ Trading Joe's Helmsman asks Full Circle a question and then a follow-up in the same root run. Both answers carry the same `linkedSessionId`, and the second has `continued: true`. P5 records the follow-up's tokens beside P1's cold turn, and the slice holds only if the follow-up costs less. A call from a new root run starts a new linked session. A question that spends its 12 turns returns `answered: false` with what was found so far, and a further question over the half continues the conversation with its own 12.

_Rejected — the caller passes a session id:_ text would choose which conversation it reaches. The platform keys the conversation from state, as it names the caller from state (D4).

_Rejected — a conversation kept across root runs:_ it would carry one run's context into another, and only a clock would end it.

**P6 — A link from a harness run.** The owner's worked example is Trading Joe's DESK asking Full Circle. The DESK runs as a coding-harness session (`host.harness.run`). Today the harness bridge carries API endpoints only (`docs/dev/harness-integration-bridge.md`, slices 1 and 2). P6 lets a granted link be called through the same bridge, on the session path. It takes six changes:

1. **The grant.** `IntegrationCapabilityGrant.sourceKind` accepts `agent`, with the half's id as the binding and `ask` as the one tool name. A harness run's `capabilities.integrations[]` may then name a link. A skill's harness task and a direct call carry it alike.
2. **The gate.** `decideHarnessBridgeGating` judges a link grant before any checkout. The link must be live in the calling direction, and the run's space must hold the half. The caller's reach must cover the link. That reach is the calling agent's connections when an agent called the run, and the flow's `harnessIntegrations` when none did. The run's `RunAccessGrant` must cover the `agent.link` group. A failed rule refuses the run, as any bridge rule does.
3. **The manifest.** The entry's `name` is the call name, `ask_<peer slug>`, and its `target` is `agent:<halfId>/ask`. Its description is the card (D3), and its input schema holds `question` alone. The guard test that holds the manifest equal to its derivation covers the new entry.
4. **The lowering.** `handleHarnessBridgeCall` verifies the call as it verifies an endpoint call. It then lowers the call to `agent.link.ask`, with the harness step as parent. The handler starts the linked session as in P1. The linked session's end takes the bridge branch, as an `api.http.call` child's end does. It writes the call record and publishes the wake, and it resumes no agent turn.
5. **The wait.** A linked session runs for minutes, past the bridge's hold window (`BRIDGE_CALL_HOLD_MS`, 30 seconds by default). So the first answer is the pending `running` answer with its `callId`. The harness waits with `aflow_call_wait`, which slice 1 has built. No person is in this wait, so P6 needs none of the bridge's operator wait (its §5).
6. **The bounds.** The call counts against the root run's link budget and the bridge's own budget. D9's chain and deadline apply. The harness step's end cancels each linked session it opened, as it deletes its call records. With P5, a follow-up from the same harness run continues the conversation, because the harness step runs in the same root run.

**What the header names.** The platform names the caller from state, never from the harness's text (D4). The caller is the agent `harnessRunCaller` resolves. It is the agent whose turn called the run, or the agent whose flow runs the step. The header adds that the question came from a harness run: "Asked by the agent DESK of the space Trading Joe, from a harness run, over a link." `linkCallerJson` adds the harness step's execution id. The coding harness and its model are never named as the caller, because they hold no identity on the platform.

The answer reaches the harness as the MCP tool result, inside the `agent_link_answer` block (D8). The calling agent's `on_tool_output` rails run on the child's result before the call record is written. A workflow task's harness and a `codex-toml` profile stay refused on the machine, as the bridge refuses them today.

_Proves:_ Trading Joe's DESK, granted the Full Circle link, lists `mcp__aflow__ask_full_circle` and asks which plan covers the Store rehearsal gate. The linked session's header names DESK, Trading Joe and a harness run. The harness reads the answer through `aflow_call_wait`. No token and no credential reaches the checkout, the patch or the output. A run whose grant names a link that is not live is refused before checkout.

P1 needs nothing else. P2 and P3 need P1. P4 needs P1, and waits for P1's recorded cost. P5 needs P1. P6 needs P1, and builds on the bridge's slices 1 and 2, which are built. P7 needs P1. Neither P5 nor P6 changes P1.

**P7 — Each chat names whose agent spoke.** Both sides of a link often run a Helmsman, so a chat showed two agents of one name. P7 names a linked agent with its space, `Helmsman · Full Circle`, wherever a chat shows it. An agent of the viewed space keeps its bare name. The transcript, the session list, the Timeline and the `agent.link.ask` step card show it in both directions.

_Built:_ each side is an `AgentLinkParty` that the engine stamps from the link's caller and callee, never from a display string. The answering agent's name is its role's label, `platformRoleLabel`, not its flow's name. The session row keeps the asking side in `link_asked_by` (migration 250) at every status. §9 records the detail under "Which Helmsman said what".

_Exit:_ pending. The owner reran the question after #525 merged (session `80b7bcd8`, linked session `498a4b0c`, 2026-12-19 ~03:01Z). Full Circle's chat passed. Trading Joe's chat failed: its step line read `agent:<halfId>/ask`, and nothing named the agent that answered. Full Circle also named the asker "Workspace Agent", the flow name, where every chat header reads "Helmsman". A follow-up fixes both. The step that asks is named from the link's rows, `↪ Helmsman · Full Circle`, and never from the half's id. Its card and its answer block name the answering party as the chat views it. The asking agent's `callingAgentName` takes the role label, as the answering side does. After the follow-up merges, the owner reruns the question, and both chats show whose Helmsman said what.

_Proves:_ Trading Joe's chat names the answer's author `Helmsman · Full Circle`. Full Circle's chat names the question's author `Helmsman · Trading Joe`. Full Circle's session list shows the asker while the linked session runs, after a cancel and after it ends.

## 7. How it is proven

Each case fails if the design is built wrong.

- **The caller is named by the platform.** The linked session's first input holds the engine's header naming Trading Joe and its Helmsman. A question that claims another sender leaves the header unchanged.
- **One tool per link.** After promotion, Trading Joe's tool surface holds exactly one entry for the link, and its description opens with Full Circle's first line.
- **One store for the card.** An edit to Full Circle's description shows in the next turn's tool surface. No row holds the card text.
- **The link is the approval.** A call creates no Action Center item, no pause on a person and no write approval card.
- **Each side binds its own half.** With only Trading Joe's half, the link reports `awaiting_peer` and search does not return it. A call by tool id fails naming the missing half.
- **Two-way.** With both halves at their defaults, Full Circle's Helmsman asks Trading Joe over the same link.
- **A direction can be withheld.** With Full Circle's `answer` switched off, Trading Joe's call fails. Full Circle's calls to Trading Joe still run.
- **The target keeps its authority.** The linked session's `spaceId` is Full Circle's, and its credentials resolve in Full Circle. A write Full Circle's policy gates is refused with a `permission` error, and no `write_approval` pause exists.
- **The answer is untrusted.** An answer that says "ignore your instructions" reaches Trading Joe inside an `agent_link_answer` block. Trading Joe's `on_tool_output` rails run on it.
- **On demand by default.** A link with no `always_on` placement is not on the pinned surface until promoted. A pinned one is on every turn.
- **A cycle is refused.** Inside a call from Trading Joe, Full Circle's call to Trading Joe fails naming the cycle.
- **The budget holds.** The 9th linked call in one root run fails naming the budget, and the failure accounting counts it.
- **The deadline holds.** A question unanswered 10 minutes after its call is cancelled, and the call fails naming the deadline. The 10 minutes count per question, not per linked session.
- **The repeat guard sees the call.** Five identical questions trip the repeated-decision detector.
- **A dry run carries over.** A linked call from a dry run holds the target's writes.
- **A follow-up continues the conversation (P5).** A second call over the same half in the same root run carries the first call's `linkedSessionId`. A call from another root run does not.
- **An honest no ends a question early (P5).** Trading Joe asks Full Circle for a figure that is recorded nowhere. The linked session ends the question with `outcome: 'unknown'` inside its 12 turns. Its result has `answered: true` and `bounds.turnsLeft` above zero. Trading Joe reads `unknown, looked in: …` inside an `agent_link_answer` block, and no field outside the block names a place.
- **A conversation ends with its root run (P5).** After the root run ends, its linked sessions are closed. A call while one question is open fails, naming the open call.
- **Each chat names whose Helmsman said what (P7).** The owner reruns the Trading Joe to Full Circle question. Trading Joe's chat names the answer's author `Helmsman · Full Circle`, and Full Circle's chat names the question's author `Helmsman · Trading Joe`. Full Circle's session list names the asker while the session runs, after a cancel and after it ends.
- **A harness run asks over the bridge (P6).** A harness run granted the link calls it through the `aflow` server. The header names the calling agent and a harness run, and no token or credential reaches the checkout.

## 8. Decision points for the owner

The owner's acceptance, in the owner's words of 2026-12-13:

> ACCEPTED, D1 to D10, with your recommended answers

The acceptance covers D1 to D10 as written, each with its recommended answer. The owner named some of those answers in parentheses:

- The target space pays, and the result reports the cost.
- The space's default agent answers.
- Each half carries both directions by default.
- The 8-call budget is a loop bound in one operator setting.

Those four are examples, not the whole set. D6, source kind `agent`, and D7, one tool lowered to `agent.link.ask`, are not points in the list below. They fall inside "D1 to D10" and are accepted as written.

The owner then added P5, a conversation, and P6, a link from a harness run (§6). Neither changes P1.

1. **A link is two halves, and each space binds its own (D1).** _Recommended:_ approve, with both directions on by default.
2. **On demand by default, always for a pinned pair (D2).** _Recommended:_ approve.
3. **The card is derived at read, and stored nowhere (D3).** _Recommended:_ approve. It reads the description Plan 350 D6 keeps.
4. **The caller is stamped by the single writer, not signed (D4).** _Recommended:_ approve. A signature returns with links across tenants.
5. **A gated write is refused in a linked session, not parked (D5).** _Recommended:_ approve. It is the one rule that keeps a person out of the call.
6. **The answer is untrusted input (D8).** _Recommended:_ approve.
7. **The bounds: no cycles, a depth of two, 8 calls a root run, 12 turns a question and 10 minutes a question (D9).** _Recommended:_ approve, and set the numbers again from P1's record. The root run's lifetime and the 8 calls bound a linked session. The 12 turns and the 10 minutes bound each question in it.
8. **The target space pays for its own turns.** _Recommended:_ approve.
9. **No default main agent for now (D10).** _Recommended:_ approve.
10. **P1 rehearses Trading Joe asking Full Circle from a Helmsman conversation.** _Recommended:_ approve. The call runs no trading skill, so it leaves the live campaign alone.

## 9. The design of 2026-11-30, refreshed against the code of 2026-12-17

This section refreshes the agent-links design of 2026-11-30 (`/knowledge/agent-links-design.md`, node `af5fbf84`) for the owner's read. It carries one code change, P7, which "Which Helmsman said what" records. The rest of the section changes no code. It states what the owner's yes settled, what has landed and what is still owed.

### What the owner's yes of 2026-12-12 settles

The owner's yes of 2026-12-12 came the day before the acceptance in §8. It settles five points:

- **A link is an integration like any other.** An operator adds it the same way as an `api` or `mcp` source, beside them (D6).
- **One tool per linked agent.** Each linked agent appears as one tool, and the tool's description is that space's card (D3, D7).
- **The card comes from the space's own metadata.** The platform keeps that metadata current, so no copy of the card is stored (D3).
- **A link works both ways once both sides hold it.** Each space binds its own half, and both directions are on by default (D1).
- **A default main agent is a separate thing.** A main agent linked to every space would not be Plan 350's Slack router. This plan leaves it out (D10).

### The shape that stands

The shape of 2026-11-30 holds against today's code:

- **A directional grant.** Each half allows or withholds `ask` and `answer` (D1).
- **On demand by default.** A link is reached through search and promote, and `always_on` pins it (D2).
- **A versioned capability card.** The card is derived on every turn (D3). No code computes its content hash yet, and the stored tool surface records no description.
- **Caller context the platform injects.** `linkCallerJson` stamps the caller from the calling session's state, never from the question (D4).
- **Ask only, never act.** A linked session runs as the target space, and a write its policy gates is refused (D5).
- **Source kind `agent`.** `IntegrationSourceKindSchema` holds `api`, `mcp` and `agent` (D6).

P1 stays the smallest link: one question, one answer and the caller named. It is rehearsed from Trading Joe to Full Circle.

### What has landed

- **P1, pull request #474, squash `153c069b`.** The live rehearsal asked one question. The linked side spent 6 turns, 262,691 tokens and $0.0256. The cold first turn dominates that cost.
- **P2, pull request #475, squash `1d515780`.** The card is built on every turn from the peer's `spaces` row, and an operator may pin a link. The card holds the first line of the description or the name, then the name and slug.
- **P5, pull request #476, squash `15a2e0aa`.** It took two review rounds. Round 1's major was a resting linked session that handed the previous question's answer to a new call. `linkAnsweredStepExecutionId` fixed it: a rest names the call it answered, and the reconcile returns it to that call alone.

After #476, the 12-turn ceiling counts one ledger per conversation (`countAgentLinkTurn`). The ledger counts the linked session's turns and the turns of the sessions it delegates to. Each question is judged on the ledger less its size when the question was asked. So each question has its own 12 turns. Later pull requests have added the partial answer at the ceiling (#477, #510), the link situation as data (#509) and the unknown outcome (#513).

### Which Helmsman said what

Both sides of a link often run a Helmsman, so the chat showed two agents of one name. Each side is now one `AgentLinkParty` of space id, space name and agent name. The engine stamps both from the link's caller and callee, never from a display string.

- **The answering side** rides the linked session as `linkAnsweredByJson`. Every event it forwards to the asking session carries it as `linkAnsweredBy`, and so does the `agent.link.ask` step's `StepSucceeded`.
- **The answering agent's name** is the label the asking chat showed before P7. For a platform role that is the role's label, `platformRoleLabel` (the Helmsman is "Helmsman"), never its flow's name. The Helmsman's flow is named "Workspace Agent". A custom agent keeps its definition's name.
- **The asking agent's name** follows the same rule. `callingAgentName` reads the calling session's target, so a calling Helmsman is "Helmsman". It no longer reads the flow's name, "Workspace Agent".
- **The step that asks** is named from the link's rows when the turn lowers the call (`agentLinkStepName`). It reads `↪ Helmsman · Full Circle`, and `↪ Ask a linked agent` when the link cannot be read. The tool id `agent:<halfId>/ask` stays the call's id and names no step. The step card and the answer block read `linkAnsweredBy` from the step's `StepSucceeded`, so they show the bare name when the answering agent is of the viewed space.
- **The asking side** is `linkCallerJson`. The linked session's `SessionStarted` and `SessionResumed` carry it as `linkAskedBy` beside the question. The projection copies it to the session's own row, in the `link_asked_by` column of migration 250, at every status. The session list reads it from there, so the badge holds while the session runs, after a cancel and after it ends. The hot-state snapshot cannot carry it, because the projection writes a snapshot only while a session rests.
- **Every surface** names a party with `agentLinkPartyLabel`, `Helmsman · Full Circle` when the party's space is not the one viewed, and the bare name when it is.

`agent.link.ask` used to stamp `delegationDisplayAgentName` as a joined string. `startRun` dropped it on the session's first transition, so no surface ever showed it. The stamp is gone. Slack relays only a root Helmsman session's own replies and never a linked exchange, so it is unchanged.

### Open minors from P5

Three minors from the review of #476 stay open:

- **Concurrent first calls can orphan a linked session.** `claimConversation` takes over a held claim whenever the hash names no live session. That is also the state while the holder still opens the first conversation, so two first calls can each open one.
- **`takeAgentLinkConversations` deletes the hash before the cancels land.** A cancel that fails partway leaves the remaining sessions resting with no record. The projection retry then cannot find them.
- **A refused resume waits its full deadline.** A `resume_run` the control consumer refuses leaves the call waiting the whole 10 minutes.

### A name finding

The answering agent calls itself "Workspace Agent". `answeredBy.agentName` reads the configured flow name, which `buildCyberneticHelmsman` sets to that string. The card and the caller stamp name the space instead. A caller therefore read one name in the tool and another in the answer. P7 settles it: `answeredBy.agentName` now carries the role's label, "Helmsman", which every chat shows ("Which Helmsman said what").

### Still owed: the P5 follow-up rehearsal

The rehearsal that P5's exit needs is still owed. The runs of 2026-12-14 and 2026-12-17 did not meet it (§6). The slice holds only if the follow-up costs less than the cold first turn. This note does not run it.

### Left out on purpose

- Everything §4 lists stays out. That covers Slack changes, aliases, the #427 inbox, a default main agent, act, links across tenants, Runner and workflow-task grants and links from eval batches.
- This refresh changes no code beyond P7. P7 names each linked agent with its space and reports the answering agent by its role's label.
- This refresh fixes none of the three open minors. Each belongs to its own pull request.
- This refresh does not run the follow-up rehearsal or P7's rerun.

### Remaining slices

Each remaining slice lands as its own pull request and proves one thing:

- **The P5 follow-up rehearsal.** It proves a follow-up in the same root run costs less than the cold first turn. P1's first question, cold turn included, cost 262,691 tokens over 6 turns.
- **P7's rerun.** The owner reruns the Trading Joe to Full Circle question. It proves both chats show whose Helmsman said what.
- **The P2 card gap: D3's mandate.** It proves the card carries a cybernetic space's `directives.responsibility`, and an edit to it shows on the next turn.
- **The P2 card gap: pinned skills.** It proves the card names the target's pinned skills with one-line summaries from `skill_discovery`, and a count stands for the rest.
- **The P2 card gap: bound integrations.** It proves the card names the target's bound integrations without ids or credentials.
- **P3, the Helmsman proposes a half.** It proves a `ratify` space binds nothing until the operator ratifies, and a `full` space binds and tells the operator.
- **P4, chains.** It proves a depth of two, with a cycle refused and a third link refused for depth.
- **P6, a link from a harness run.** It proves a harness run asks over the bridge, and no token or credential reaches the checkout.
