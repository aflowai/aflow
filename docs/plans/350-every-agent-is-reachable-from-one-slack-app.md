# Plan 350 — Every agent is reachable from one Slack app

**Status:** accepted by the owner on 2026-12-13, and built slice by slice (§6). S1 to S4 are built. S5 and S6 are not built yet.

**Builds on:** Plan 327 (the channel lane, its decisions D1 to D7 and its phases P0 to P2c as built), the thread routing note `docs/dev/slack-thread-routing.md` (#427, approved, with its P0 measurement built and not recorded), and Plan 316 and Plan 319 (`ai.decision.decide`).

**Reads with:** the help article `packages/platform-artifacts/src/helpCenter/articles/channels.ts`, which tells the owner what a message and a reply do today.

**Leaves alone:** the channel lane and its composition (Plan 327 D1), `channel.message.send` and its derived recipient (D2), the card table and its ceiling (D3), the owner's link and key (D5), the app's own store (D6) and absence (D7). The orchestrator, session hot state and every tenant table stay as they are.

**Sources.** The #427 hold is read from what merged: the note's status line and its §12, Plan 327 §8, and the commits of #427 and #434. The review thread on GitHub could not be read from this checkout. Where the thread holds a reason this note does not name, the owner should add it before deciding.

## Decision card

**What changes**

- Today: one Slack app reaches one space's Helmsman at a time. A message that names no space goes to a current space that sticks, and a reply in a thread can never leave the thread's space.
- After: one Slack app and one connection serve every space and agent of the tenant. Each message reaches a space by a rule the owner can see, and every agent message names its space.

**Why**

- The sticky space trapped the owner on apt115. A thread reached the wrong space, and nothing in Slack let him leave it.
- The current space is a silent default. The owner cannot see where an unnamed message goes until the wrong space answers.
- Only the Helmsman answers from Slack today. Every other agent is unreachable from the phone.

**What it affects**

- `apps/aflow-channel-slack`: `conversation.ts`, `spaceAddress.ts`, `store.ts`, `aflowApi.ts`, `sendHandler.ts`, `inbound.ts` and `slack.ts`.
- `packages/platform-artifacts`: the help article `channels.ts`.
- Plan 327 D4 and the #427 note, which record each decision here as it is built.
- The owner, who writes a one-line description for each space in Space Settings.

**Risks**

- The decision step may pick the wrong space, and that space's agent may act before the owner taps. **Not this one** cancels the session, which stops later work. It cannot undo a tool call or a send the agent has already made. Mitigation: the step asks below a confidence threshold, so a sure pick is rarer than a question. Before the tap the agent acts with the owner's own posture, as the same message typed in that space at Aflow would. A write the space's policy gates waits for the owner's approval (Plan 253), so a cancelled session leaves it unsent. A write the policy does not gate, such as a low-tier write, may run before the tap. The note accepts that, because a sure pick that proves wrong should be rare and the `inbound` record counts each one.
- A space with no description gives the step only its name. Mitigation: `spaces` marks each space without one.
- The step costs a model call on each new message that names no space. Mitigation: a named space or a single reachable space makes no call, and a decision model bills input only (Plan 319 §2).
- The owner may expect the old current space. Mitigation: the help article and the first question after the change say that a message reaches no space it does not name or the step does not pick.

**Open questions**

- Which space pays for the decision step? Recommended: the home space, as billing only and never as a destination.
- Is an address the first word only, or any name in the message? Recommended: the first word only. A name elsewhere is evidence the decision step reads.
- Does a space need aliases beyond its slug? Recommended: no, until the inbound record shows names the slug and the description miss.
- What confidence threshold starts a conversation without a question? Recommended: 0.7 to start, set again from the picks and the **Not this one** taps the inbound record holds.

**Not done on purpose**

- No current space and no fixed default. A message reaches no space it does not name or the step does not pick.
- No Slack app, bot user or Slack channel per space.
- No agent picked by the model. The decision step picks a space, and the space's Helmsman answers unless the owner names an agent.
- No move of a thread an agent started.
- No second store of space descriptions.
- No recovery of missed messages. History catch-up stays Plan 327 P3.
- No new tenant table and no new server route.

**Done when**

- The owner accepts or amends D1 to D7.
- Each slice in §6 meets its exit, and the apt115 replay in §7 passes.

## 1. Problem

The owner talks to Aflow from his phone through one Slack app. Plan 327 P2c gave each direct message channel a current space. Two rules set it. A message that names a space makes that space current (`apps/aflow-channel-slack/src/conversation.ts:764`). An answer the watch posts makes the thread's space current (`conversation.ts:938`). A message that names no space goes to the current space, and to the home space when there is none (`apps/aflow-channel-slack/src/spaceAddress.ts:85-92`).

So one answer from apt115 made apt115 the destination of every later message that named no space. Nothing in the next message said so. The bracketed name arrived only with the answer, after the wrong space had already run a turn.

Inside a thread there was no way out. A reply names no space, because only a message that opens a thread may (`conversation.ts:752-754`). The #427 note keeps that rule as its second invariant: a placed thread never moves. A reply such as `#trading-joe status?` in an apt115 thread went to apt115 as text. The way out was a new message outside the thread that opened with a slug, and nothing in the thread said so.

The trap is two rules together: a destination that sticks without being seen, and a thread with no exit.

## 2. What stands and what changes

### Plan 327

| Decision                                              | Verdict                                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| D1 — a channel is an executor lane in an optional app | Stands.                                                                                                |
| D2 — one operation, `channel.message.send`            | Stands. The #427 `replyTo` field (§6.2 of the note) adds the agent that keeps the thread.              |
| D3 — an item becomes a card the owner can decide from | Stands.                                                                                                |
| D4 — a message continues a Helmsman conversation      | Stands. A thread keeps one session, each event is handled once, a late message asks, the watch relays. |
| D4, P2b — a run's message owns its thread             | Stands. It is rule 1 of this note (D2).                                                                |
| D4, P2b — every message names its space               | Stands, and widens to the agent's name (D5).                                                           |
| D4, P2c — a new message picks its space               | Stands as the address (D3). The address no longer sets anything.                                       |
| D4, P2c — the current space sticks                    | Changes. It is removed (D4).                                                                           |
| D4 — the home space serves a message that names none  | Changes. The home space is no destination (D4).                                                        |
| D5 — one operator per install, linked at setup        | Stands, stated per tenant (D1).                                                                        |
| D6 — the app owns its storage                         | Stands. The `currentSpaces` record set is dropped.                                                     |
| D7 — absent is proven                                 | Stands.                                                                                                |

### The #427 routing note

| Decision                                                      | Verdict                                                                                                                                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| §4.2 — an owner record in Slack metadata on each post         | Stands. It is how rule 1 finds the sending agent when the store has pruned the thread. This note calls it the metadata record (§5).       |
| §4.1 — three lookups: store, metadata record, parent's author | Stands, with step 3 changed. A parent the owner wrote is placed by D3 or D4 here, not by the current space.                               |
| §5 — the hold: an unplaced reply asks, then waits in an inbox | Stands as the decision step's answer when it is not sure (D4). Its trigger narrows from every unplaced reply to an unsure or failed pick. |
| §5.3 — narrow the current-space rule                          | Superseded. No current space is left to narrow.                                                                                           |
| §3, invariant 2 — a placed thread never moves                 | Changes for one case. A thread the decision step placed moves on **Not this one** until the owner's first reply in it (D4).               |
| §3, invariant 3 — the lane never guesses an owner             | Changes to: the lane never guesses silently. A pick by the decision step is shown with its reason and a way to undo it.                   |
| §6 — `replyTo` and `yarn channel:slack post`                  | Stands.                                                                                                                                   |
| §7 — `#space/agent`, `agents`, no sticky agent                | Stands. `#/agent`, which addressed the current space, is dropped.                                                                         |
| §10 — the build hold: P1 waits on P0's recorded measurement   | Stands for the work that reads the metadata record. Removing the sticky space reads none, so it does not wait (§6).                       |

### The rule that sets the current space from a space

The rule lives in `conversation.ts:764` and `:938`, `spaceAddress.ts:82-92`, the `currentSpaces` record set (`store.ts:20`, `:536-545`, migration `0006-current-spaces`), `spaceRouting.test.ts` and the help article's "Talking to the Helmsman" section. It changes in full. Naming a space addresses one message. An answer from a space sets nothing. `spaces` lists the reachable spaces with no current one marked. A message that names a space and holds nothing else starts nothing, and the app answers that the message goes after the name.

## 3. Decisions

### D1 — One Slack app and one connection serve the tenant

One Slack app, one Socket Mode connection, one owner link and one owner key serve every space of the tenant. Every agent sends through it, and every space answers through it. No space holds a Slack app, a bot user, a token or a Slack channel of its own.

A Slack thread speaks for one space. The direct message channel speaks for the tenant, and no longer holds a space of its own.

_Rejected — a Slack app per space:_ the owner would install, link and watch one bot per space, and each new space would need work in Slack's admin pages.

_Rejected — a Slack channel per space:_ the bot would need channel scopes and a join per space. The owner would choose the channel before writing, which is the same choice an address makes in one word.

### D2 — A thread an agent starts keeps that agent and its space (rule 1)

The owner's first rule is confirmed and sharpened. The agent is the sending session's agent where the send names one, through `replyTo` or a Helmsman root session. Otherwise it is the space's Helmsman. A reply resumes that session when it is paused on the owner. Otherwise it starts a conversation with that agent in that space, with the run and the message as its first input (Plan 327 P2b). Where the store has pruned the thread, the metadata record restores it (#427 §4.2).

Such a thread never moves, and it offers no **Not this one**. The agent that wrote the message holds its context, and the context belongs to the sending space.

_Rejected — let a reply in an agent's thread move it:_ the reply carries the run and the message into the new space. One space's content would then reach another without the owner choosing it.

### D3 — A message the owner starts reaches the space it names (rule 2)

The owner's second rule is confirmed with one narrowing. The address is the message's first word: `#slug`, `@slug` or the space's name and a colon (Plan 327 P2c). `#slug/agent` reaches that agent in that space (#427 §7.2). The slug is the alias. A mention is the typed `@slug` or a Slack channel link that reads back as `#slug`, because a direct message to one bot has no Slack mention of a space. An address that names no reachable space gets the fixed reply, and nothing is sent. A named space makes no call to the decision step.

A space name later in the message is not an address. The decision step reads it as evidence.

_Rejected — any name anywhere in the message routes it:_ "compare apt115 with Trading Joe" names two spaces. A name such as "Joe" may also be a person.

_Rejected — an alias list on each space now:_ it adds a field and an edit surface before any measured miss asks for one.

### D4 — Otherwise a decision step picks the space, and the first answer says so (rule 3)

The owner's third rule is confirmed. A new message that names no space goes to a decision step. A reply under a parent that no lookup places goes there too, with the parent's text as evidence.

- **The input.** The message, and for each reachable space its id, its name and the first line of its description (D6).
- **The step.** The app starts a run of `ai.decision.decide` through the session route with the owner's key, as #427 §6.1 starts a run. The run holds one `choice` question. Its values are the space ids, each described as its name and its line. The step's answer is a choice with a confidence, or a refusal (Plan 319 D4).
- **One reachable space.** No call is made, and the message goes there. That is the only choice, not a default.
- **A sure pick.** At or above the threshold, the conversation starts in the picked space. Its first answer opens with the stamp (D5) and one line: "Picked [Space] from its description." It carries one button, **Not this one**.
- **An unsure pick.** Below the threshold, on a refusal or on a failed call, nothing starts. The app asks the #427 question in the thread, with buttons for the three likeliest spaces, a select of every reachable space and **Discard**. A question with no answer after ten minutes waits in the #427 inbox.
- **Not this one.** A tap opens a select of the other reachable spaces. The app cancels the first session (`POST /v1/sessions/:sessionId/cancel`) and records the thread in the chosen space. It starts a conversation there with the same message, and the answer arrives in the same thread under the new stamp. The button works until the owner's first reply in the thread. A reply accepts the pick.
- **The record.** The `inbound` record keeps the pick, its confidence and any **Not this one**. The threshold is set again from that record.

_Rejected — the sticky current space (Plan 327 P2c):_ it is silent, and it trapped the owner on apt115.

_Rejected — the home space for a message that names none:_ it is a fixed default, and it fails the same way.

_Rejected — the home space's Helmsman reads the message and hands it on:_ a Helmsman turn costs about 91,000 tokens (Plan 349). It would also answer from the wrong space before it handed anything on.

_Rejected — match the text against names and descriptions without a model:_ a word match misses "the apartment" for apt115. A similarity score gives no refusal to ask on.

_Rejected — always ask:_ every message would cost a tap before the answer. A sure pick with an undo costs one tap only when it is wrong.

### D5 — The stamp: every agent message in Slack carries the space's name

Every message an agent sends, and every answer and note a space's agent writes, opens with the space's name in brackets: `[Trading Joe] …`. When the agent is not the space's Helmsman, its name follows a middle dot: `[Ops · Keeper] …`. That holds for sends, cards, answers, notes, the pick line and notices in a placed thread. The app's own notices in a thread no space owns, such as the #427 question, name no space. A card's notices under the card keep the Plan 327 P2b exception.

The name comes from `GET /v1/spaces/:spaceId` and is kept five minutes (Plan 327 P2b). The agent's name comes from the agent list #427 §7.3 reads.

The stamp is visible text. It is not the metadata record of #427 §4.2, which holds ids for the app to read.

_Rejected — the name on the first message of a thread only:_ Slack shows each message alone on the lock screen (Plan 327 P2b).

### D6 — A space description is one line the owner writes, kept on the space

A space description says what the space is for and what it holds, in words the owner would use: "The apartment at 115 — rent, repairs, the building's door system." The decision step reads its first line, cut at 200 characters. `spaces` shows the same line beside each slug.

It is kept where it is kept today: the `description` column of the tenant `spaces` table (`packages/database/src/schema/tenant/spaces.ts:27`). The API returns it as `description` on `SpaceSchema` (`packages/schemas/src/identity/user.ts:88`). `POST` and `PATCH /v1/spaces` write it, up to 2,000 characters (`packages/server-runtime/src/routes/spaceCrudRoutes.ts:83`, `:615`). The owner edits it in Space Settings → General (`packages/web-product/src/ui/screens/space-settings-general.tsx`). The app reads it from `GET /v1/spaces`, which it already calls. `listedSpacesOf` drops it today (`apps/aflow-channel-slack/src/aflowApi.ts:435`).

The agent-links design card needs the same data, one line on what each space is for. It reads the same field. Neither keeps a copy.

A space with no description gives the step its name alone, and `spaces` marks it "(no description)".

_Rejected — a description kept in the app's store for Slack:_ two copies drift, and the agent-links card could not read it.

_Rejected — a description a model writes from the space's memory:_ it costs a call on each read, and it changes without the owner.

### D7 — Every thread has an exit

A reply in a placed thread whose first word addresses another reachable space is not sent. It does not go to the thread's space as text either. The app answers in the thread: "This thread stays with [X]." It carries one button, **Start it in [Y]**. The tap posts the message as a new message in the direct message channel and starts the conversation in Y there.

This is the exit the owner lacked on apt115. It applies to every placed thread, an agent's included. The thread itself never moves, so D2 holds.

_Rejected — let the address move the thread:_ an agent's thread would then carry its run into another space, which D2 refuses.

_Rejected — keep sending the reply as text to the thread's space:_ that is the silent stay that trapped the owner.

## 4. What is left out on purpose

- **No current space and no fixed default.** Nothing a message or an answer does changes where the next message goes.
- **No per-space Slack presence.** No app, bot user, token or channel per space (D1).
- **No agent picked by a model.** The decision step picks a space. An agent other than the Helmsman answers only when the owner names it or the thread is its own.
- **No move of an agent's thread.** D7 starts a new message instead.
- **No alias field.** The slug serves until a measured miss asks for more.
- **No second description store.** The `spaces.description` column is the one place (D6).
- **No server-side trust level.** Plan 327 D5 keeps it open for P3.
- **No recovery of missed messages.** Plan 327 D4 keeps it for P3.
- **No hosted-edition Slack app.** Plan 327 P3 keeps it.
- **No change to the orchestrator, session hot state or any tenant table.**

## 5. Words used here

- **Space:** an Aflow space.
- **Thread:** a Slack thread the app holds a record for.
- **Placed:** a thread whose space is recorded.
- **The stamp:** the visible `[Space]` or `[Space · Agent]` opening of a message (D5).
- **The metadata record:** the ids #427 §4.2 writes into Slack message metadata. The #427 note calls it the owner stamp.
- **The decision step:** the `ai.decision.decide` run of D4.

## 6. Build slices

Each slice lands as its own pull request and proves one thing.

**S1 — Remove the sticky space.** Drop `currentSpaces` and both writes to it. The home space is no destination. A new message that names no space gets the #427 question, because the decision step does not exist yet. A store migration drops the record set, and the help article says the new rule.

_Built:_ the question holds the message as `held_unplaced`, and a tap records `placed`. It offers the first three reachable spaces as buttons, a select of all of them past three, and **Discard**. The #427 inbox and a typed `#slug` answer in the thread are not built. Migration `0007-no-current-space` drops the record set. `spaceRouting.test.ts` replays apt115 with Night Desk in its place.

_Proves:_ the apt115 replay. After an answer from apt115, "status?" starts nothing and asks. A tap on Trading Joe starts the conversation there. No answer and no address changes where the next message goes.

**S2 — An exit from every thread (D7).**

_Built:_ `threadExit.ts` holds the question and its one button. A reply in a placed thread whose first word addresses another reachable space is held as `held_exit`, and the thread's record stays as it was. The question opens with the thread's stamp and names both spaces. A late reply gets this one question, which says it arrived late. The tap posts the reply as a new message under the other space's stamp, starts the conversation there and records `exited`. An address of the thread's own space or of an unreachable space stays text. A reply that may address a space while `GET /v1/spaces` fails is not sent. Only a reply that opens with `#` or `@`, or holds a colon, reads the spaces. `spaceRouting.test.ts` replays the proof with Night Desk in apt115's place.

_Proves:_ `#trading-joe status?` replied in an apt115 thread is not sent to apt115. **Start it in Trading Joe** posts a new message and starts the conversation in Trading Joe.

**S3 — Descriptions reach Slack (D6).** `listedSpacesOf` reads `description`, and `spaces` shows each first line.

_Built:_ `ListedSpace` carries `description`, the first line that holds text, cut at 200 characters by code point. A null or blank description leaves it absent. `spaces` shows the line after each slug, escaped for Slack, and marks a space without one "(no description)". The reply to an unknown address lists the slugs alone. The app reads the line from `GET /v1/spaces` on each list and writes it nowhere. `spaceRouting.test.ts` changes a description between two `spaces` reads and finds no description in the store file.

_Proves:_ a description written in Space Settings shows in `spaces` on the next read. A space without one is marked. The app's store holds no description.

**S4 — The decision step (D4).**

_Built:_ `spacePick.ts` runs `ai.decision.decide` through the `mcp-runner` role with the owner's key, in the tenant's default space where the owner reaches it, else the first space they reach. The step reads the message, a reply's parent text, and one `choice` whose values are the space ids, each its name and description line. The app reads the runner session until it ends, for at most 30 reads a second apart. A choice at or above 0.7 starts the conversation there. The thread records the pick, and its first answer opens with the stamp, "Picked [Space] from its description." and **Not this one**. A choice below 0.7, a refusal, a failed run or a run past its reads holds the message as `held_unplaced` and asks the S1 question, likeliest space first. One reachable space and a named space make no call. **Not this one** posts a select of the other reachable spaces. A choice cancels the first session, records the thread in that space and starts the same message there with the key `slack-event:<id>:space:<space>`. The thread keeps the text until the owner's first reply or a move, and then **Not this one** moves nothing. The `inbound` record keeps `pick`: the result, the space, the confidence and `notThisOne`. The #427 inbox and a reason in `spaces` for a home space with no decision model are not built. `decisionStep.test.ts` replays the proof with Night Desk as apt115.

_Proves:_ a message about rent goes to apt115 when its description names the apartment, and the first answer carries the pick line and **Not this one**. A pick below the threshold starts nothing and asks. A failed call asks. One reachable space makes no call. **Not this one** cancels the first session, and the second space's answer arrives in the same thread under its stamp.

**S5 — An agent's thread keeps its agent (D2, D5).** The #427 P1 metadata record and the #427 P2 `replyTo`, with the agent's name in the stamp. It waits on the #427 P0 measurement being recorded.

_Proves:_ a reply under a post whose thread record was pruned reaches the sending agent. A reply under `[Ops · Keeper]` reaches Keeper. Such a thread offers no **Not this one**.

**S6 — The owner addresses an agent.** The #427 P3 address `#space/agent` and `agents`, without `#/agent`.

_Proves:_ `#ops/keeper status?` is answered under `[Ops · Keeper]`, and a reply in that thread continues with Keeper.

S1 and S2 need no Slack metadata, so they do not wait on the #427 hold. S3 needs nothing from the others. S4 needs S1 and S3. S5 and S6 follow the #427 order.

## 7. How it is proven

Each case fails if the design is built wrong.

- **The apt115 replay.** After an answer from apt115, a message that names no space never starts a conversation in apt115 unless the decision step picked it and said so.
- **No silent pick.** Every conversation the decision step started has a first answer that carries the pick line and **Not this one**.
- **Never a fixed default.** With the decision step failing, no conversation starts, and the owner is asked.
- **The owner's address wins.** A message that opens with `#ops` makes no decision call.
- **An agent's thread never moves.** It offers no **Not this one**, and an address in a reply gets the D7 exit.
- **Every thread has an exit.** A reply in any placed thread that opens with another reachable space's address is sent nowhere until the owner taps.
- **Every agent message names its space.** Sends, cards, answers, notes and the pick line open with the stamp.
- **One description.** The app reads `description` from `GET /v1/spaces`, and its store schema has no description field.

## 8. Decision points for the owner

1. **Remove the current space (D4, S1).** _Recommended:_ approve. It is the trap's cause, and S1 needs no Slack metadata.
2. **Ask until the decision step exists (S1).** _Recommended:_ approve. The question is the #427 hold, already approved.
3. **The decision step with a threshold and Not this one (D4).** _Recommended:_ approve, with 0.7 to start.
4. **Which space pays for the step (D4).** _Recommended:_ the home space, as billing only. Where it holds no key for a decision model, the app asks every time and `spaces` says why.
5. **A thread the step placed may move until the owner's first reply (D4).** _Recommended:_ approve. It is the one change to #427 invariant 2.
6. **The exit from every thread (D7).** _Recommended:_ approve.
7. **The description is the `spaces.description` column, shared with the agent-links card (D6).** _Recommended:_ approve.
8. **The address stays the first word, and the slug is the alias (D3).** _Recommended:_ approve.
