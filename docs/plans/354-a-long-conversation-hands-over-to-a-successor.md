# Plan 354 — A long Helmsman conversation hands over to a successor

**Status:** a design note, nothing built. The owner reads it before any build follows from it.

**Builds on:** the loop guard (`SOFT_WARNING_IDENTICAL_CONSECUTIVE` in `callSignature.ts`), Plan 352 S6 (compaction) and the run and pull request ownership rules of `docs/dev/driving-work-through-the-loop.md`.

**Leaves alone:** the loop guard and its thresholds, compaction and its thresholds, and the rule of one Helmsman conversation per stream of work.

## Decision card

**What changes**

- Today: a conversation runs until the operator replaces it by hand. The successor starts from whatever note the operator asks the old conversation to write.
- After: the platform offers a successor when a trigger fires. The old conversation writes the hand-over, and the platform moves its waits, runs and queue to the successor.

**Why**

- Conversation ef589e68 ran about 1,200 turns and degraded past about 1,000. On one day it stalled three times, and each time the call it made was not the call it named.
- The stalls were a `workflow.run.detail` loop at 11:39Z, a `plan.node.get` loop of four calls at 14:45Z and a `workflow.run.start` loop of four calls at 14:46Z. The last one started a stray run, which was cancelled.
- The operator replaced it by hand on 2026-12-15 at 15:05Z, with a hand-over note the old conversation wrote. Nothing offered that step, and nothing moved its runs.

**What it affects**

- `apps/aflow-orchestrator`: the trigger reads, and the transfer of waits, runs and pull request ownership.
- `@aflow/schemas`: one hand-over note schema.
- The web conversation view, and the help article that describes a conversation.

**Risks**

- A degraded conversation may write a poor note. Mitigation: the platform fills every list a record holds (D3), and the operator reads the note before the successor starts (D4).
- A run may have two owners, or none, during the transfer. Mitigation: one write moves every owned item and ends the old conversation.

**Open questions**

- What turn count offers a successor? Recommended: 800, a margin below the 1,000 where ef589e68 degraded. One conversation is one data point, so later conversations set the figure again.
- Does a standing rule move into the space's memory? Recommended: no. The note carries it, and the operator may save it with one click.

**Not done on purpose**

- No automatic replacement. The platform offers, and the operator decides.
- No change to the loop guard, to compaction or to their thresholds.
- No copy of the old transcript into the successor.

**Done when**

- The owner accepts or amends D1 to D4.
- Replayed against ef589e68's record, a trigger offers a successor before the 14:46Z stray run.

## D1 — Three triggers offer a successor

Any one trigger offers a successor, and the offer names the trigger that fired.

1. **Turn count.** The conversation reaches 800 turns.
2. **Repeated guard trips.** The loop guard's identical-call warning fires a second time within 24 hours. The warning fires when the same call is sent a third time. If the 11:39Z loop tripped it, the 14:45Z loop would have brought the offer, one minute before the stray run.
3. **Compaction no longer holds history down.** A compaction leaves the next turn above the compaction point. Two compactions within 20 turns count the same.

An offer the operator dismisses returns only when another trigger fires. _Rejected:_ the guard's pause at five identical calls as the trigger, because the 14:45Z and 14:46Z loops stopped at four.

## D2 — The old conversation writes the hand-over

The old conversation writes the note in one turn, as ef589e68 did. The note holds what only that conversation knows: the standing rules, the reasons behind open work and the next step it would take. The note is a schema with required sections, not free prose. _Rejected:_ a summary the platform writes alone, because it cannot see a rule the operator gave in chat. _Rejected:_ a successor that reads the old transcript, because that transcript is what degraded.

## D3 — What carries over

The platform fills the first three lists from its records. The old conversation writes the fourth.

- **Waits.** Each open wait moves to the successor, with the `pull_request.changed` wait of each pull request the old conversation owns.
- **Runs in flight.** Each run the old conversation owns moves to the successor. Today a conversation gives up its runs only when it succeeds or is cancelled, so the move is explicit.
- **The queue.** Operator messages queued behind the old conversation's turn move, and so do the stream roots it has taken up.
- **Standing rules not in the space's memory.** Each rule the operator gave in chat is quoted with the turn it came from.

The transcript, tool results and promoted tools do not carry. The successor's tool surface is computed as any new turn's is.

## D4 — What the operator sees and clicks

A banner above the composer names the trigger, such as "Turn 812" or "The guard stopped `plan.node.get` twice today". It offers **Hand over** and **Not now**. **Hand over** waits until no turn is in flight, then runs the writing turn. The operator reads the note beside the counts of waits, runs and queued messages, and each standing rule offers **Save to memory**. **Start successor** makes the transfer write, ends the old conversation and opens the successor with the note as its first message. The old conversation stays readable and links to the successor.
