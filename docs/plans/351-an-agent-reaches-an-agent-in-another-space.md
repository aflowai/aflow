# Plan 351 — An agent reaches an agent in another space

**Status:** a design note for the owner to read before any build. Nothing is built. It extends Plan 350 and is not accepted yet.

**Builds on:** Plan 350 (accepted on 2026-12-13, with S1 and S2 built), Plan 327 D2 and D4 as Plan 350 amends them, and the thread routing note `docs/dev/slack-thread-routing.md` (#427).

**Reads with:** the help article `packages/platform-artifacts/src/helpCenter/articles/channels.ts`. Each slice updates it as it lands.

**Leaves alone:** Plan 350 D1 to D7 as accepted, and its slices S3 and S4 as written. The decision step, its threshold and its billing stay as Plan 350 D4 and §8 decide them. The orchestrator, session hot state, every tenant table and every server route stay as they are.

## Decision card

**What changes**

- Today: an agent's `channel.message.send` reaches the owner only. No agent can reach an agent in another space.
- After: an agent's message whose first word addresses another space reaches that space's agent once the owner taps. The answer goes back the same way.

**Why**

- Plan 350 made every agent reachable by the owner. An agent that needs another space's agent still waits until the owner retypes its message there.
- A crossing between spaces carries one space's content into another. Plan 350 D2 lets that happen only when the owner chooses it, and this note keeps that rule.
- The same Slack app, address rule and stamp already serve the owner. A second path between agents would need trust rules of its own.

**What it affects**

- `apps/aflow-channel-slack`: `sendHandler.ts`, `conversation.ts`, `store.ts`, `aflowApi.ts`, `spaceAddress.ts` and a new `agentLink.ts`.
- `packages/schemas`: two optional output fields on `channel.message.send`, `heldFor` and `unknownAddress`, with their pitfall line.
- `packages/platform-artifacts`: the help article `channels.ts`.
- The owner, who taps once for each message that crosses between spaces.

**Risks**

- The owner may tap without reading, and the text may steer the receiving agent. Mitigation: the receiving agent reads the text as another agent's words and acts with the owner's posture. A write the space's policy gates still waits for approval (Plan 253).
- **Withdraw** cancels the receiving session, but it cannot undo a tool call or a send already made. Mitigation: the receiving agent acts only after the tap. Plan 350 D4 accepts the same limit for **Not this one**.
- An agent's message to the owner may open with a space's name and a colon by chance. Mitigation: the message still reaches the owner as today. The only extra is one button the owner can ignore.
- An agent's message may open with a slug-shaped `#word` or `@word` that names no reachable space. Today it reaches the owner, and a failed step would lose it. Mitigation: the send still reaches the owner, with one line that says nothing was held (D1). The agent learns the reachable slugs from `unknownAddress` and may send again.
- Two agents may ask each other back and forth. Mitigation: every crossing waits on a tap, so the owner bounds the exchange. The repeat rule of Plan 327 D2 still holds for each run.

**Open questions**

- What happens to a send whose address names no reachable space? Recommended: it reaches the owner as today, and nothing is held. Its output lists each reachable slug with its description's first line (Plan 350 D6).
- Does the answer go back without a tap? Recommended: no. The answer goes back only when the owner taps **Send to [Space]**.
- May the owner approve a pair of spaces once for all later messages? Recommended: no, until the store shows how often the owner taps **Discard**.
- Does a send with no address ask the decision step for a space? Recommended: no. The model never picks a destination for an agent.

**Not done on purpose**

- No aliases. The slug serves, as Plan 350 D3 decides.
- No #427 inbox. A held message stays in the direct message channel until the owner taps.
- No change to Plan 350 S3 or S4.
- No decision step for an agent's send, and no new threshold.
- No standing approval between two spaces.
- No address of another agent in the sender's own space.
- No path between agents outside the Slack app.
- No move of any thread, and no undo of a hand-back.

**Done when**

- The owner accepts or amends D1 to D7.
- Each slice in §6 meets its exit, and every case in §7 passes.

## 1. Problem

Plan 350 lets the owner reach every space and every agent from one Slack app. An agent has no such path. `channel.message.send` posts to the owner alone (`packages/schemas/src/operations/channel.ts:6-9`). It records a thread in the run's own space (`apps/aflow-channel-slack/src/sendHandler.ts:263-277`). A reply under it stays in that space (Plan 350 D2).

So an agent in Ops that needs Trading Joe's Helmsman writes to the owner. The owner then copies the text into a new message that opens with `#trading-joe`. The answer comes back in Trading Joe's thread. The owner copies it again into a reply in the Ops thread. Each copy is a tap the design could offer, and each crossing is a choice the owner already makes.

The owner's accepted answers set the shape. A crossing between spaces is held and asked, as the exit of Plan 350 D7 is. A step the app takes for the owner is shown and undoable, as **Not this one** in Plan 350 D4 is. The address is the first word (Plan 350 D3). The home space is billing only and never a destination (Plan 350 §8, point 4).

## 2. What stands and what changes

| Decision                                                       | Verdict                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Plan 327 D2 — the recipient is derived, never chosen           | Stands. An addressed send still posts to the owner. The owner, not the agent, sends it on.             |
| Plan 350 D1 — one app and one connection serve the tenant      | Stands. A crossing uses the same app, owner link and owner key.                                        |
| Plan 350 D2 — a thread an agent starts keeps its space         | Stands. The sender's thread stays in its space, and the receiving space gets a thread of its own.      |
| Plan 350 D3 — the address is the first word                    | Stands, and now applies to an agent's send too. An unknown address still reaches the owner (D1).       |
| Plan 350 D4 — the decision step and its threshold              | Stands, and this note does not use it. No send of an agent reaches the step.                           |
| Plan 350 D5 — every agent message carries the stamp            | Stands. The forwarded message opens with the receiving space's stamp and names the sender in its text. |
| Plan 350 D6 — one description per space                        | Stands. An unknown address's output lists each slug with its description's first line.                 |
| Plan 350 D7 — every thread has an exit                         | Stands. A forward posts a new message, as the exit does, so no thread moves.                           |
| #427 §9 — `replyTo` names a target in the run's own space only | Stands. An address is not a `replyTo`, and nothing names a session in another space.                   |

## 3. Decisions

### D1 — An agent addresses another space with the first word of its send

An agent addresses another space as the owner does (Plan 350 D3). The first word of the send's `text` is `#slug`, `@slug` or the space's name and a colon. `#slug/agent` addresses that agent in that space, once Plan 350 S6 has built the parse. A slug alone addresses the space's Helmsman.

The lane reads the address with the parser the owner's messages use (`apps/aflow-channel-slack/src/spaceAddress.ts:51`). It reads the spaces with the owner's key, so the reachable spaces are the owner's.

- **Another reachable space.** The send is held for the owner (D3).
- **The sender's own space.** The address is text, as Plan 350 D7 treats an address of the thread's own space. The send posts as today.
- **No reachable space, or no such agent.** The send posts to the owner as today, with no block, so no message is lost. The post carries one line under the text: "`#nowhere` names no space you reach, so nothing was held." The output's `unknownAddress` lists each reachable slug with its description's first line, cut at 200 characters (Plan 350 D6).
- **No address.** The send posts to the owner as today.

The parser reads `#nowhere` or `@nowhere` as an address because the word has a slug's shape. Today such a send reaches the owner, because the lane reads no address. A failed step would post nothing and lose a message that reaches the owner today. So an unknown address falls back to the owner, and the step succeeds.

The recovery is the agent's. It reads `unknownAddress` and may send again with a listed slug. The owner reads the post and the line, and may copy the text into a message that opens with the right slug.

This differs from the owner's own message on purpose. An owner's message with an unknown address is not sent, and the owner can retype it (`apps/aflow-channel-slack/src/spaceAddress.ts:27`). An agent's send has no one to retype it, so it falls back to the owner.

The address stays in the text the owner reads. The forwarded text drops it, as a new message's text drops it today.

_Rejected — a `to` field on the send:_ it gives an agent a second way to name a destination, with rules of its own. Plan 350 D3 chose one rule so the owner can read it.

_Rejected — the step fails on an unknown address:_ the send would post nothing. A message that reaches the owner today would then be lost, because the agent might never send it again.

_Rejected — any space name anywhere in the text:_ Plan 350 D3 rejects it for the owner, and the same reasons hold for an agent.

### D2 — A crossing posts a new message, and each thread keeps its space

The sender's post opens a thread in the sender's space, under the sender's stamp, as Plan 350 D2 decides. That thread never receives the other space's agent.

The forward posts a new message in the direct message channel, under the receiving space's stamp. It reads: `[Trading Joe] Keeper in Ops wrote, and you sent it on: …`. Its thread is placed in the receiving space and holds the receiving session. The receiving agent's notes and answers land in that thread, as the watch posts them today (Plan 327 D4).

The receiving space owns that thread. Its record holds a `link` to the sender's channel, thread, space and run, so the hand-back knows where to go (D4).

_Rejected — the receiving agent answers in the sender's thread:_ one thread would then speak for two spaces. That breaks Plan 350 D1, and the stamp would no longer say who owns the thread.

_Rejected — the receiving session is a child of the sender's session:_ the engine would carry a session across spaces. That needs an orchestrator change and a new trust rule for each space's memory and tools.

### D3 — The owner taps before anything reaches the other space

An addressed send posts to the owner as today, with one more block under the text. The block says that nothing has reached the other space yet. It carries two buttons:

- **Send to [Trading Joe]**, or **Send to [Trading Joe · Scout]** for an agent address.
- **Discard**, which leaves the post and sends nothing on.

The tap checks the space against the spaces the owner reaches when it lands, as the exit tap does (`apps/aflow-channel-slack/src/threadExit.ts`). It then posts the new message of D2. It starts the conversation with `startConversation` (`apps/aflow-channel-slack/src/aflowApi.ts:358`), with an `agentSlug` for an agent address. Its idempotency key is `send:<runId>:<executionId>:forward`, so a second tap starts nothing more.

The step does not wait on the tap. A send stays synchronous, and Plan 327 D2 rejects a send that pauses. Its output gains one optional field here, `heldFor`, which names the addressed space and agent. D1 adds the other, `unknownAddress`. The pitfall line says that the other agent reads the message only once the owner sends it on.

_Rejected — deliver without a tap:_ one space's content would reach another without the owner choosing it. Plan 350 D2 refuses exactly that.

_Rejected — pause the sender until the answer comes:_ a paused resident wake gives up its wake guard (Plan 327 D2).

### D4 — The answer goes back when the owner taps

Each answer the receiving agent writes in its thread carries one button, **Send to [Ops]**. Once Plan 350 S5 records the agent, the button reads **Send to [Ops · Keeper]**. A later answer moves the button to itself, so only the newest answer carries it.

The tap hands the answer to the sender's thread. The lane treats it as an owner reply in that thread, through the path Plan 327 P2b built. It resumes the sender's session when that session is paused on the owner. Otherwise it starts a conversation in the sender's space, with the sender's run and message as its first input. Before S5 that conversation is the space's Helmsman, unless the thread names a Helmsman root session. The sender's thread then gets one line under its own stamp: `[Ops] You sent the answer from Trading Joe here.`

The hand-back text names its source: "Scout in Trading Joe answered, and the operator sent the answer here." The receiving space's ids stay in the app's store. Neither agent reads the other space's ids, run or memory.

A hand-back to a thread the store has pruned says so and sends nothing. After S5 the metadata record restores that thread first.

_Rejected — return the answer without a tap:_ the answer is content from the receiving space, so it needs the owner's choice as much as the forward does.

_Rejected — an undo of the hand-back that cancels the sender's session:_ it would end the sender's own work in its own space. The owner replies in the sender's thread instead.

### D5 — What is shown, and how the owner undoes it

Everything a crossing does appears in the owner's direct message channel.

- **Before the tap.** The sender's post, its stamp and the block of D3. Nothing has left the sender's space.
- **After the tap.** The block reads "Sent to [Trading Joe] by you", with a link to the new message. The new message opens with the receiving space's stamp and names the sender.
- **Withdraw.** The new message carries one button, **Withdraw**. A tap cancels the receiving session (`POST /v1/sessions/:sessionId/cancel`, `packages/server-runtime/src/routes/runs.ts:1202`). The message then reads "Withdrawn by you". The button works until the first hand-back or the owner's first reply in that thread. Either one accepts the forward.
- **After the hand-back.** The answer reads "Sent to [Ops] by you", and the sender's thread carries the line of D4.

Withdraw is no move. The thread stays in the receiving space, and nothing goes to a third space. So Plan 350 D2 holds, and no forwarded thread offers **Not this one**.

_Rejected — no undo after the tap:_ the owner taps from a phone, and a wrong tap would then run to its end.

### D6 — Billing and identity follow the space where the turn runs

- **The owner's key.** Every call the lane makes carries the owner's key (Plan 327 D5). The receiving conversation runs as the owner started it, in mode `api`, with the owner's posture. It gains nothing from the sender.
- **The sender's name is text.** The receiving agent reads the sender's space and agent as words in its first input. They come from the app's store, not from the sent text. No principal, token or session id crosses.
- **Billing.** The sender's space pays for the send, as today. The receiving space pays for the receiving conversation, as for any conversation the owner starts there. The sender's space pays for the turn the hand-back starts.
- **The home space.** It pays for the decision step as billing only and never as a destination (Plan 350 §8, point 4). This note starts no decision step, so the home space pays nothing new.
- **One tenant.** The app serves one tenant (Plan 350 D1), so a crossing never leaves it.

_Rejected — the sender's space pays for the receiving turn:_ the receiving space's model keys and policy run the turn, so its bill belongs there.

### D7 — No routing decision, so no threshold

An agent's send reaches another space only by its address. A send with no address never reaches the decision step of Plan 350 D4. So this note neither reads nor changes the threshold of 0.7.

A model writes the sender's text, and the text may hold content from outside the space. A decision step that reads it to pick a destination is a path that content could steer. An address is the agent's explicit choice, and the owner reads it before the tap.

A later plan may let an agent ask the decision step. That plan keeps three rules. The home space pays as billing only. The pick sets the buttons of D3 and never skips the tap. The `inbound` record sets the threshold again, as Plan 350 D4 decides.

_Rejected — a decision step for a send with no address:_ the owner would face a crossing the agent did not ask for.

## 4. What is left out on purpose

- **No aliases.** The slug is the alias (Plan 350 D3).
- **No #427 inbox.** A held forward waits under its post in the direct message channel. `inbox` does not list it.
- **No change to S3 or S4.** Descriptions in Slack and the decision step arrive as Plan 350 §6 writes them. D1 reads the description only in `unknownAddress`, once S3 has built the read.
- **No decision step for an agent's send** (D7).
- **No standing approval between two spaces.** Every crossing asks.
- **No address within the sender's own space.** `#ops/scout` from Ops stays text.
- **No path between agents outside Slack.** The engine gains no call from one session to another.
- **No move of any thread.** A forwarded thread offers no **Not this one**.
- **No new tenant table, server route or orchestrator change.**

## 5. Words used here

- **The sender:** the agent whose `channel.message.send` addresses another space, and its space.
- **The receiver:** the agent the address names, and its space.
- **A crossing:** a forward or a hand-back.
- **The forward:** the new message and conversation in the receiving space, after the owner's tap.
- **The hand-back:** the receiver's answer, sent to the sender's thread after the owner's tap.
- **The stamp** and **the metadata record:** as Plan 350 §5 defines them.

## 6. Build slices

Each slice lands as its own pull request and proves one thing.

**L1 — An address is held and asked (D1, D3).** The send handler reads the address. It posts the block, holds the forward on the `sent` record and posts an unknown address to the owner with its line. The output gains `heldFor` and `unknownAddress`. The next store migration adds the forward's state to the `sent` record: `held`, `sent`, `discarded` or `withdrawn`.

_Proves:_ a send from Ops that opens with `#trading-joe` posts under `[Ops]` with **Send to [Trading Joe]**. No session starts in Trading Joe before the tap.

**L2 — The forward and Withdraw (D2, D5).** The tap posts the new message, starts the conversation and records the `link` on the receiving thread. **Withdraw** cancels the receiving session.

_Proves:_ the tap starts one Trading Joe conversation under `[Trading Joe]`, and a second tap starts nothing. **Withdraw** cancels it.

**L3 — The hand-back (D4).** The newest answer carries **Send to [Ops]**, and the tap reaches the sender's thread as an owner reply.

_Proves:_ the answer reaches the Ops thread as input to the sender's session or a new Ops conversation. No Trading Joe id reaches Ops.

**L4 — An agent address (D1).** `#slug/agent` in a send, with the agent's name in each stamp. It waits on Plan 350 S5 and S6.

_Proves:_ a send that opens with `#trading-joe/scout` starts Scout, and its answers arrive under `[Trading Joe · Scout]`.

L1 and L2 need nothing from S3 to S6. L1's `unknownAddress` shows the description line once S3 is built, and the slug alone before then. L3 needs L2. L4 needs S5 and S6.

## 7. How it is proven

Each case fails if the design is built wrong.

- **The first word addresses.** A send that opens with `#trading-joe` is held. A send that names Trading Joe later in its text posts as today and holds nothing.
- **The own space is text.** A send from Ops that opens with `#ops` posts as today, with no block.
- **An unknown address still reaches the owner.** A send from Ops that opens with `#nowhere`, or `@nowhere`, succeeds and posts its full text to the owner under `[Ops]`. The post carries the line that nothing was held and no **Send to** block. The output holds `unknownAddress` with each reachable slug and no `heldFor`. No session starts in any other space.
- **Nothing crosses before the tap.** After an addressed send, `startConversation` is never called for the receiving space until **Send to** is tapped.
- **Discard sends nothing on.** After **Discard**, no session starts in the receiving space, and the sender's post stays.
- **One tap, one conversation.** Two taps on **Send to** start one receiving session.
- **Each thread keeps its space.** The receiver's answers land in the forwarded thread under the receiver's stamp, and never in the sender's thread.
- **The receiver gets the sender's name, not its ids.** The receiving session's first input names Ops and Keeper. It holds no Ops run id, session id or space id.
- **Withdraw cancels.** A tap on **Withdraw** before any hand-back cancels the receiving session. After a hand-back, the button is gone.
- **Nothing returns before the tap.** The receiver's answer reaches no session in the sender's space until **Send to [Ops]** is tapped.
- **The hand-back is an owner reply.** With the sender's session paused on the owner, the hand-back resumes it. Without one, it starts one conversation in the sender's space.
- **The home space pays nothing new.** A full crossing starts no `ai.decision.decide` run and no session in the home space, unless the home space is the sender or the receiver.
- **No decision step and no threshold.** A send with no address never starts `ai.decision.decide`.
- **The owner's key throughout.** Every API call of a crossing carries the owner's key, and the receiving session's `createdBy` is the owner.

## 8. Decision points for the owner

1. **An agent's first word addresses another space (D1).** _Recommended:_ approve. It is Plan 350 D3, applied to an agent's send.
2. **A crossing posts a new message in the receiving space (D2).** _Recommended:_ approve. No thread then speaks for two spaces.
3. **Every forward waits on the owner's tap (D3).** _Recommended:_ approve, with no standing approval until the store shows how often the owner discards.
4. **The answer goes back only on a tap (D4).** _Recommended:_ approve.
5. **Withdraw until the first hand-back or reply (D5).** _Recommended:_ approve. It gives the owner the undo **Not this one** gives, without a move.
6. **Each space pays for the turns it runs, and the home space pays only for a decision step (D6).** _Recommended:_ approve, as the owner's answer to Plan 350 §8, point 4.
7. **No decision step for an agent's send (D7).** _Recommended:_ approve. The threshold stays 0.7 and applies to the owner's messages only.
8. **An unknown address reaches the owner, and its output lists reachable slugs and description lines to the sender (D1).** _Recommended:_ approve. The owner wrote each line for the decision step to read, and the sender works for the owner.
