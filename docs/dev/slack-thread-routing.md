# Slack threads route to their owning conversation

**Status:** approved as §12 recommends. P0's measurement command is built, and its answers are not recorded yet. P1, P2 and P3 are not built.

**Plan node:** Plan 327, node `321a6d50`.

**Builds on:** Plan 327 D4 as built in P2, P2b and P2c (`docs/plans/327-the-operator-is-reachable-away-from-the-machine.md`). Each decision of D4 stands. This note proposes additions, and it narrows the current-space rule to the messages that rule was written for. The proposal awaits the operator's design read. Plan 327 stands as written until the operator approves it.

**Revised by:** Plan 350 (`docs/plans/350-every-agent-is-reachable-from-one-slack-app.md`) proposes changes to invariants 2 and 3, to §4.1 step 3, to §5 and to `#/agent` in §7. The owner accepted Plan 350 on 2026-12-13. Its S1 has removed the current space, so §5.3 has nothing left to narrow, and a reply the lane cannot place asks today. Its S2 has added the exit from a placed thread (Plan 350 D7). A reply that addresses another space starts there as a new message once the owner taps, and the thread itself never moves, so invariant 2 holds for it. Its S4 has added the decision step (Plan 350 D4). A reply the lane cannot place now goes to the step with its parent's text, and the §5 question asks only when the pick is unsure or the call fails. A thread the step placed moves on **Not this one** until the owner's first reply in it, which is the one change to invariant 2.

**Reads with:** the help article `packages/platform-artifacts/src/helpCenter/articles/channels.ts`, which tells the operator what a reply in a thread does.

**Leaves alone:** the decided rule that a channel speaks for a space (Plan 327 D4, P2b). Every message the lane posts still names its space, and a thread the lane has placed still stays in that space. The orchestrator, session hot state, every tenant table and the Action Center's items stay as they are (Plan 327 §2).

## 1. Problem

On 2026-12-07 at about 09:10Z the operator replied in a Slack thread about an Anthropic API key. The reply opened a new Helmsman conversation, `89795d46`, in the space `trading-joe`. The alert had nothing to do with Trading Joe, so the reply reached the wrong agent.

An alert script had posted the thread's parent to the operator's direct message channel, outside any conversation. The reply arrived in the app's own direct message channel, so the script must have posted with the app's bot token. The lane never saw that post and kept no record of it.

The code took the reply down this path:

1. Socket Mode passed the reply on as a direct message with a `threadTs` (`apps/aflow-channel-slack/src/socketMode.ts:40-66`).
2. The thread held no card, so the reply went to the conversation (`apps/aflow-channel-slack/src/inbound.ts:76-91`).
3. `converse` looked the thread up and found no record (`apps/aflow-channel-slack/src/conversation.ts:533`).
4. A thread with no record is handled as a new message (`conversation.ts:563`), so `start` ran.
5. `start` reads no address from a reply, because only a message that opens a thread may name a space (`conversation.ts:752-754`).
6. It sent the reply to the channel's current space (`conversation.ts:747-751`, `:759`, and `apps/aflow-channel-slack/src/spaceAddress.ts:85-92`). The current space was `trading-joe`.
7. It recorded the thread as owned by that space and session (`conversation.ts:777-792`). Every later reply in the thread continued the wrong conversation, under the name `[Trading Joe]`.

Nothing told the operator that the lane had guessed. The help article promises the opposite: "A reply inside a thread always stays in that thread's space" (`channels.ts:36`). No test covers a reply under a thread the store does not hold. `spaceRouting.test.ts` and `postedThread.test.ts` cover only threads the lane opened.

## 2. What the lane knows about a thread today

A thread is known only when the store holds a `thread` record for its channel and parent timestamp (`apps/aflow-channel-slack/src/store.ts:146-198`, `:488-492`). The table lists each kind of parent and what a reply under it does today.

| Parent of the thread                                                            | Record today                                                                          | A reply today              |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------- |
| A `channel.message.send` post                                                   | `posted`, in the run's space (`apps/aflow-channel-slack/src/sendHandler.ts:263-277`)  | Placed in the run's space  |
| The operator's own message that started a conversation                          | `answering`, in the space it went to (`conversation.ts:777-792`)                      | Placed in that space       |
| A `channel.message.send` post whose record is older than 30 days                | Pruned (`store.ts:567-571`, with `SENT_RETENTION_MS` at `:273`)                       | The current space, guessed |
| A send that may have posted but drew no answer from Slack                       | None, because no timestamp came back (`sendHandler.ts:220-231`)                       | The current space, guessed |
| The app's own key-expiry notice                                                 | None (`apps/aflow-channel-slack/src/index.ts:139-149`)                                | The current space, guessed |
| The operator's own message whose start Aflow refused                            | None, because `start` records a thread only after a start (`conversation.ts:771-775`) | The current space          |
| The operator's own message sent while the app was down                          | None, because missed messages are not recovered (Plan 327 D4)                         | The current space          |
| A post by anything else that holds the bot token, the 2026-12-07 alert included | None                                                                                  | The current space, guessed |

The last six rows reach `start` as if the reply were new. Where the parent is the operator's own message, the current space is the decided rule, because the parent was a new message to the bot. In every other row it is a guess.

## 3. Invariants the design keeps

1. **A channel speaks for a space.** One space owns each thread the lane places, and every post in it names that space.
2. **A placed thread never moves.** Once a thread has an owner, no later message changes it.
3. **The lane never guesses an owner.** The lane asks about a reply it cannot place, or holds it. That reply never reaches a conversation the operator did not choose.
4. **The operator's own posture.** Every call still carries the owner's key. Every space offered is one the operator reaches (`spaceAddress.ts:64`, `:76`).
5. **The recipient is never chosen.** No input names a Slack user or channel (`packages/schemas/src/operations/channel.ts:6-9`).
6. **Free text approves nothing.** A reply in a card's thread still goes to the card first (`inbound.ts:76-90`).

## 4. Want 1 — a reply in a thread reaches the owner of its parent

### 4.1 Mechanism: three lookups, in order

A reply under a thread asks three sources, in order, and stops at the first answer.

1. **The store.** `threadAt` holds every thread the lane opened and still keeps (`store.ts:488-492`). This is today's path, and it stays first.
2. **The parent's own record in Slack.** Every message the lane posts carries an owner stamp in Slack's message metadata (§4.2). The lane reads the parent once with `conversations.replies`, with the channel, `ts` set to the thread's timestamp, `limit` 1 and `include_all_metadata`. A stamp names the space, and it may name a session, a run or an agent. The lane then writes the `thread` record the store lacked, with the parent's text as `postedText`.
3. **The parent's author.** When the linked operator wrote the parent, the parent was a new message to the bot. The decided rule for new messages then places the reply: the space the parent's first word names, else the current space. The `inbound` record for the parent shows the app received it (`store.ts:105-141`, `:447-458`). The `conversations.replies` read shows the author when the app did not receive it.

A reply that none of the three places is unplaced, and §5 answers it.

### 4.2 The owner stamp

`SlackClient.postMessage` gains an optional `metadata` argument (`apps/aflow-channel-slack/src/slack.ts:177-196`). Slack's `chat.postMessage` takes it as `{ event_type, event_payload }`. The lane writes `event_type: "aflow_thread_owner"` with this payload:

```json
{ "v": 1, "spaceId": "…", "sessionId": "…", "runId": "…", "agentId": "…" }
```

Only `spaceId` is required. The stamp holds ids, never text. The lane stamps every message that can open a thread:

- each `channel.message.send` post (`sendHandler.ts:214-219`), with the run's space, the run and any session the thread names. A card is the same post.
- the key-expiry notice (`index.ts:139-149`), with the home space and no session.

A post inside a thread the lane opened carries no stamp. Its parent already carries one, and a Slack thread has one level.

**Why a stamp closes four rows of §2.** A pruned record, a lost answer from Slack, a crash between the post and `addThread`, and another process that writes the stamp all leave the parent in Slack. The parent then still says who owns it. The store becomes a cache of the stamp, and the stamp becomes the record.

**Trust.** Whoever holds the bot token can write a stamp. That holder can already post anything to the operator. A stamp only chooses among the spaces the operator reaches, and the lane checks that before it uses one. The lane uses a stamped `sessionId` only as `continuePosted` uses one today (`conversation.ts:581-592`). It resumes that session only when its newest event is a pause that asks the operator. Otherwise the reply starts a Helmsman conversation in the stamped space.

### 4.3 What it costs

- One `conversations.replies` read for each reply under a thread the store does not hold. That is rare, and it never runs for a thread the store holds. The bot already holds `im:history` (`channels.ts:53`), so the Slack app needs no new scope.
- One more field on each post. The stamp holds ids only, so it adds tens of bytes.
- A store migration, `0007-thread-owners`, that records how each thread was placed: `opened`, `stamp`, `author` or `asked`. The operator can then read in the store why a thread went where it went.
- The lookup is unproven against Slack. This note assumes `conversations.replies` returns the metadata of a bot message in a direct message channel. P0 measures that before anything else is built (§10).

### 4.4 Alternatives

- _Rejected — keep thread records for ever:_ it fixes the pruned row only. A lost answer, the key notice and every outside post still have no record.
- _Rejected — write the owner into the visible text, such as a hidden link:_ the operator reads it, and an edit of the text loses it. Metadata is the field Slack keeps for this.
- _Rejected — read the parent's text and let a model choose the space:_ that is a guess with more steps, and §3 forbids a guess.

## 5. Want 2 — a message the lane cannot place asks, or waits in an inbox

### 5.1 Mechanism: the question

The lane sends no unplaced reply. It holds the reply's text on the `inbound` record, as it holds a late message (`conversation.ts:439-452`). It posts one question in the thread:

> Aflow did not send the message above, so it does not know which space should get your reply. Choose one, or reply with `#slug` or `#slug/agent`.

The question carries one button for each of up to five spaces: the current space, the home space and the spaces most recently answered in the channel. A select lists every space the operator reaches, because one row holds at most 25 buttons. A **Discard** button drops the text.

A tap places the thread. The lane writes the `thread` record in the chosen space, with owner source `asked`, and starts a Helmsman conversation there. Its first input carries the reply and the parent's text, as `postedReplyText` carries a run's message (`conversation.ts:228-235`). The parent's text comes from the read §4.1 already made.

A typed reply in the thread that opens with `#slug` or `#slug/agent` answers the question too. That is the one place where a reply in a thread may name a space, because the thread has no owner yet. Every other thread keeps the rule that a reply names no space (`conversation.ts:752-754`).

The question reuses the late question's parts: `promptTs`, `heldText`, `claimLate` and `releaseLate` (`store.ts:134-140`, `:470-486`), and the tap route `answerTap` (`inbound.ts:109-115`). A new `inbound` outcome, `held_unplaced`, marks the held reply. A tap ends it as `placed` or as the existing `discarded`. A reply that is late and unplaced gets one question, not two. The question says the reply arrived late, and the late line is added when it runs (`conversation.ts:216-222`).

### 5.2 The open question: ask in the moment, or a routable inbox

**Recommended: both. Ask when the operator is present, and hold the reply in an inbox when they are not.**

The lane cannot read presence from Slack without a new scope, and Slack's presence on a phone tells little. So the lane reads presence from the operator's own behaviour:

- **Present.** A reply that reaches the app within the late threshold of ten minutes (`conversation.ts:87`) was just written. The operator is likely still looking, so the question asks at once.
- **Not present.** A question with no answer after ten minutes goes to the inbox, and so does a reply that arrived late. The question stays in its thread, and the operator can still answer it there.

The inbox is the set of `inbound` records whose outcome is `held_unplaced`. It needs no new record set. Two things show it:

- `inbox`, sent alone, lists each held reply, oldest first, with its time, its first line and a link to its thread. Each line carries the same space buttons and **Discard**.
- While the inbox holds a reply, the operator's next new direct message gets one context line under its answer: "2 replies wait for a space. Send `inbox` to place them."

A held reply is pruned after 30 days with every `inbound` record (`store.ts:564-566`). Its text is kept only until it is placed or discarded, as a late message's text is.

_Rejected — ask only:_ a question asked of an operator who has left scrolls out of sight, and nothing lists the reply again.

_Rejected — inbox only:_ the operator who replied a minute ago waits on a list they must ask for.

_Rejected — an inbox at Aflow, as an Action Center item:_ it would need a new Action Center source and a record outside the app. Plan 327 §2 keeps the Action Center's items and every tenant table as they are. It would also leave the phone, which is where the operator is.

### 5.3 The narrowing of the current-space rule

Today the current space serves every message `start` receives, replies under an unknown thread included (`conversation.ts:747-759`). After this change it serves only a message that opens a thread, and a reply that its parent's author places (§4.1, step 3). The decided rule for new messages is unchanged. A reply never reaches the current space on a guess.

### 5.4 What it costs

- One more held state, `held_unplaced`, beside `held_late`, with its tap route and its question blocks.
- An `inbox` command beside `spaces` (`spaceAddress.ts:21`, `:41-44`), and a reminder line on the next answer.
- A store migration that adds `held_unplaced` and `placed` to the `inbound` outcomes (`store.ts:115-133`).
- One question for each thread the lane cannot place. After §6 the lane places most outside posts, so the question should be rare.

## 6. Want 3 — a tool or agent outside a conversation posts through the lane

### 6.1 What exists today

A tool outside any conversation can already post through the lane. It starts a run of `channel.message.send` in a space, as the MCP server's `run_operation` does. That call is `POST /v1/sessions?spaceId=…` with the `mcp-runner` platform role and the operation in `config` (`apps/aflow-mcp/src/client/FlowRunner.ts:183-192`). The lane records a `posted` thread in that space (`sendHandler.ts:263-277`). A reply then starts a Helmsman conversation in that space, with the alert's text as context (`conversation.ts:594-624`).

So the lane would have placed the 2026-12-07 reply, had the script posted that way. Three things kept the script from it, and the design answers each:

1. **No short path for a script.** A script must know the session route, the `mcp-runner` role and the `config` shape.
2. **No way to name who gets the replies.** A thread names a session only when the step's session is a Helmsman root session (`sendHandler.ts:286-296`). A run started for one post is an `mcp-runner` session, so its thread names no session. A script cannot ask for an existing conversation or for an agent to get the replies.
3. **Nothing points a script away from the bot token.** The token sits in `~/.aflow/channel-slack.env`, which any script run as the operator can read (`apps/aflow-channel-slack/src/config.ts:16`, `:41`).

### 6.2 Mechanism

**`replyTo` on `channel.message.send`.** The input gains one optional field (`packages/schemas/src/operations/channel.ts:20-41`):

```ts
replyTo?: { sessionId: string } | { agentSlug: string }
```

- `sessionId` names a conversation in the run's own space. The lane accepts it only when `GET /v1/sessions/:id` reads it in that space (`apps/aflow-channel-slack/src/aflowApi.ts:350-359`). That read must then return the session's target as well as `helmsmanRoot`. A reply resumes the session when it is paused on the operator. Otherwise the reply starts a conversation with that session's agent.
- `agentSlug` names an agent in the run's own space. A reply starts a conversation with that agent through `targetRef` (`packages/server-runtime/src/routes/runs.ts:92-95`, `:424-432`). The lane reads the space's agents before it posts. A slug the space lacks fails the send with `CHANNEL_REPLY_TARGET_NOT_FOUND`, and nothing is posted.
- Without `replyTo`, nothing changes. The thread names the Helmsman root session where today's rule finds one, and the space's Helmsman otherwise.

`replyTo` names no space. The space is always the run's, so the rule that a channel speaks for a space holds. It names no recipient either, so Plan 327 D2's rule stands. The thread record gains `agentId`, and the owner stamp carries it.

**`yarn channel:slack post`.** A command for scripts, beside `setup` and `start` (`apps/aflow-channel-slack/scripts/cli.mjs:18-41`):

```bash
yarn channel:slack post --space ops --text "The Anthropic key fails with 401." [--agent keeper] [--session <id>]
```

It starts the `channel.message.send` run through the session route with the owner's key, as `run_operation` does. It prints the `messageRef`, and it exits non-zero on a failure. It never posts to Slack itself, so the lane stamps and records every post it makes.

**The bot token is the app's alone.** Setup and the help article say so, and they name `post` as the way a script reaches the operator. This is a statement, not a guard. A script run as the operator can still read the file.

### 6.3 The node's named mechanism, weighed

The node's risk names the likely mechanism: outbound posts register their message id, so the lane learns about parents it did not receive. Three forms of it were weighed.

- **A — Post through the lane, which registers its own post (chosen).** The lane already registers each post it makes (`sendHandler.ts:263-277`). Outside posts sent through it get the same record, the space prefix, the repeat rule and idempotency. It needs `replyTo`, the `post` command and nothing in the engine.
- **B — Post anywhere, then register the message id with the lane (rejected).** The app has no listener but Socket Mode (`socketMode.ts:102-192`), so it would need a local server with its own credential. The store is one process's file, written whole through a rename (`store.ts:25-26`, `:574-579`), so a second writer would lose records. A reply can also land before the registration does. And it keeps the bot token spread across scripts.
- **C — The post describes itself with the owner stamp (kept as the fallback).** The stamp of §4.2 lets the lane place a parent it never recorded. A script that must post with the bot token can write the same stamp, and the lane then places its replies. The help article documents this as a fallback, not as the path to use.

### 6.4 What it costs

- One optional field on a core schema, with its teaching error, its `whenToUse` line and a contract test. The capability group exists already (Plan 327 P0, migration 236), so no tenant migration is needed.
- One more read on a send that names `replyTo`: the session read or the agent list.
- The `post` command, which holds the owner's key as the app does.
- A post through the lane is a run, so it takes one session start longer than a raw Slack post. An alert that fires once a day does not notice.

## 7. Want 4 — the operator addresses a space or an agent by name

### 7.1 What exists today

A new message may name a space with `#slug`, `@slug` or `Name:` (`spaceAddress.ts:51-79`). Every conversation it starts is a Helmsman conversation (`aflowApi.ts:166-169`, `:361-379`). No message can reach another agent.

### 7.2 Mechanism

- **`#space/agent`.** A new message that opens with `#slug/agent-slug` starts a conversation with that agent in that space. The session route takes the space and `targetRef: { agentSlug }` (`runs.ts:92-95`, `:424-432`). A slug holds no `/` (`spaceAddress.ts:38`), so no message that addresses a space today changes meaning. Such a word reaches the Helmsman as text today, and prose seldom opens with one. `@` stays a space prefix, because `@slug` already names a space (`spaceAddress.ts:4-5`).
- **`#/agent`.** A message that opens with `#/agent-slug` reaches that agent in the current space.
- **`agents`.** Sent alone, it lists the agents of the current space with their slugs, from `GET /v1/agents?spaceId=…` (`packages/server-runtime/src/routes/flows.ts:129`). `agents #slug` lists another space's agents.
- **An unknown agent** gets one fixed reply that lists the space's agents, as an unknown space does (`spaceAddress.ts:25-26`, `:110-113`). Nothing is sent.
- **The thread keeps the agent.** The thread record's `agentId` names it, so a reply resumes that agent's session. The watch reads any session's events, so it needs no change for another agent. Each post still opens with the space's name, and it adds the agent's name after it, such as `[Trading Joe · Keeper]`. The operator then always knows who answers.

The current space stays a space. The lane keeps no current agent, because a sticky agent would send a later "status?" to an agent the operator has forgotten they named.

### 7.3 What it costs

- One more read on each addressed message, the agent list, kept five minutes as space names are (`apps/aflow-channel-slack/src/spaceNames.ts`).
- The owner key reads one more route, `GET /v1/agents`. Setup and the help article must say so, as they list every route the key calls today.
- The watch expects an answer as a pause with `agentResponse` or a `chatInput` request (`conversation.ts:303-305`). A Helmsman in mode `api` answers that way. Whether every custom agent does is unmeasured, and P0 measures it.

## 8. What changes where

| Where                                                               | Change                                                                                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `apps/aflow-channel-slack/src/slack.ts`                             | `postMessage` takes `metadata`. A new `parentOf(channel, threadTs)` reads the parent, its author and its stamp.        |
| `apps/aflow-channel-slack/src/sendHandler.ts`                       | Stamps each post. Reads and checks `replyTo`, and records `agentId`.                                                   |
| `apps/aflow-channel-slack/src/index.ts`                             | Stamps the key-expiry notice with the home space.                                                                      |
| `apps/aflow-channel-slack/src/conversation.ts`                      | The three lookups before `start`. The question, its taps and its typed answer. `inbox`, `agents` and the agent target. |
| `apps/aflow-channel-slack/src/spaceAddress.ts`                      | Parses `#slug/agent` and `#/agent`, and the `inbox` and `agents` commands.                                             |
| `apps/aflow-channel-slack/src/aflowApi.ts`                          | `startConversation` takes a target. A new `agents(spaceId)` read. `readSession` returns the session's target.          |
| `apps/aflow-channel-slack/src/store.ts`                             | Migration `0007-thread-owners`: `agentId` and the owner source on each thread, and two new `inbound` outcomes.         |
| `apps/aflow-channel-slack/scripts/cli.mjs`                          | The `post` command.                                                                                                    |
| `packages/schemas/src/operations/channel.ts`                        | `replyTo` on `channel.message.send`, with its `whenToUse` line and its teaching error.                                 |
| `packages/platform-artifacts/src/helpCenter/articles/channels.ts`   | The question, the inbox, `#space/agent`, `agents`, `post`, and the bot token as the app's alone.                       |
| `docs/plans/327-the-operator-is-reachable-away-from-the-machine.md` | D4 gains the decisions the operator approves.                                                                          |

No server route, orchestrator path or tenant table changes. The session route already takes `targetRef`, and the agent list route already exists.

## 9. What stays unbuilt

- **No recovery of missed messages.** A reply sent while the app is down is still lost, as Plan 327 D4 decides. History catch-up stays a P3 item.
- **No inbox at Aflow.** The inbox lives in Slack and in the app's store. The Action Center gains no item kind.
- **No guard on the bot token.** Nothing stops a script that reads `channel-slack.env` from posting around the lane. The lane places its replies only when it writes the stamp, and asks about them otherwise.
- **No sticky agent.** The current space stays the only thing a message leaves behind.
- **No reply target in another space.** `replyTo` names a session or an agent in the run's own space only.
- **No move of a placed thread.** A thread placed in the wrong space stays there. The operator sends a new message to reach another space.
- **No other provider.** The stamp is Slack's message metadata. Another channel would need its own record.

## 10. Phases

**P0 — Measure.** Against a live Slack workspace:

- `conversations.replies` with `include_all_metadata` reads back the metadata of a bot message posted into a direct message channel.
- The same read names the parent's author for a message the operator wrote.
- A custom agent started in mode `api` through `targetRef` pauses with `agentResponse` or a `chatInput` request.

_Exit:_ each of the three has a recorded answer. A failed first or second item sends §4 back to the operator before P1 starts.

_How to measure:_ run `yarn channel:slack measure --space <slug> --agent <slug>` on the machine that holds `~/.aflow/channel-slack.env`, with the stack running. The command posts one stamped message into the operator's direct message channel and reads it back with `parentOf`. It reads the author of the newest message the operator opened a thread with, from the store, which it never writes. It starts one conversation with the named custom agent through `targetRef` in mode `api`. It prints the three answers and writes them to `~/.aflow/channel-slack.p0.json`. It exits non-zero until P0 has met its exit.

_Record:_ not measured yet. The build round that added the command had no Slack workspace, so P1 has not started.

**P1 — Place or ask.** The stamp on every post, the three lookups, the question, the inbox and the narrowing of §5.3.

_Exit:_ the incident, replayed. A message posted with the bot token and no stamp gets a reply, and the reply starts nothing and asks. A tap on a space starts a conversation there, with the parent's text in its first input. A stamped parent places its reply with no question. A reply under a pruned thread is placed by its stamp.

**P2 — Post through the lane.** `replyTo`, the `post` command and the help article.

_Exit:_ `yarn channel:slack post --space ops --agent keeper --text …` posts `[Ops · Keeper] …`. A reply under it reaches Keeper in Ops.

**P3 — Address an agent.** `#space/agent`, `#/agent`, `agents` and the agent's name on each post.

_Exit:_ `#ops/keeper status?` gets Keeper's answer under `[Ops · Keeper]`. A reply in the thread continues with Keeper.

## 11. How it is proven

Each case below fails if the design is built wrong.

- **No guess.** A reply under a parent with no record, no stamp and another author starts no session. `startConversation` is never called, and the thread gets the question (a new case in `spaceRouting.test.ts`).
- **The stamp places.** A reply under a stamped parent the store lacks starts a conversation in the stamped space, never the current one.
- **The stamp is checked.** A stamp that names a space the operator does not reach counts as no stamp, and the lane asks about the reply.
- **The author places.** A reply under the operator's own message, whose start Aflow refused, goes to the current space as a new message would.
- **A placed thread never moves.** A reply that opens with `#other` in a placed thread stays in the thread's space. `spaceRouting.test.ts:340` and `:358` keep holding.
- **One question.** Two replies under one unplaced thread get one question. The second is held behind it and runs in the chosen space after the tap.
- **The inbox holds.** A question with no answer after ten minutes is listed by `inbox`, and a tap there places its thread.
- **`replyTo` stays in the space.** A `replyTo.sessionId` from another space fails the send, and nothing is posted.
- **An agent address changes no text that works today.** `@slug`, a member mention and `#1` keep the meanings `spaceRouting.test.ts:142`, `:212` and `:232` hold.

## 12. Decision points for the operator

Read these before implementation starts. Each names the recommendation.

1. **Narrow the current-space rule (§5.3).** A reply under a thread the lane cannot place no longer goes to the current space. _Recommended:_ approve. It is the one change to a built behaviour, and it is the incident's cause.
2. **Ask and inbox, together (§5.2).** Ask at once when the reply is fresh. Hold it in an inbox after ten minutes without an answer. _Recommended:_ approve, with the ten-minute late threshold as the presence window.
3. **The owner stamp as the thread's record (§4.2).** The store becomes a cache of Slack's metadata. _Recommended:_ approve, on the condition that P0 confirms the metadata reads back in a direct message channel.
4. **Trust in a stamp (§4.2).** A stamp chooses a space only among those the operator reaches. The lane resumes a stamped session only when it is paused on the operator. _Recommended:_ approve. The holder of the bot token can already post anything to the operator.
5. **`replyTo` on `channel.message.send` (§6.2).** One optional field, a session or an agent, in the run's own space only. _Recommended:_ approve. It changes a core schema, so read it as a change to the input Plan 327 D2 decided.
6. **The post path for scripts (§6.2, §6.3).** `yarn channel:slack post` through the lane, B rejected, and the stamp as the fallback. _Recommended:_ approve. Decide too whether the 2026-12-07 alert script moves to `post` as its first user.
7. **The agent address (§7.2).** `#space/agent` and `#/agent`, with no sticky agent. _Recommended:_ approve. The alternative, `Agent:` in the current space, collides with the `Name:` space address.
8. **Which space owns an alert about a platform credential.** The Anthropic key belongs to no space. _Recommended:_ the sender names a space the operator keeps for operations, such as `ops`. The lane asks about a reply to an alert that names none, as §5 decides.
9. **The order of phases (§10).** _Recommended:_ P0, then P1 alone, because P1 alone stops a reply from reaching the wrong agent. P2 and P3 follow as separate pull requests.
