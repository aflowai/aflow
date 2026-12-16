# Plan 353 — A run knows what is scheduled for it

**Status:** design, nothing built. The owner reads this document before any build. No slice is started, and no exit has been read (§6).

**Builds on:** the trading desk's report of 2026-12-16 15:45Z and the owner's direction given with it. The direction is the smallest general form. A run reads this agent's upcoming firings from the schedules table at its start, as a value a flow step passes into its inputs.

**Reads with:** Plan 352, whose slices set the form of §6. Also PR #504, which adds `ScheduleCreateStore.activeForTarget`, the newest reader of the schedules table.

**Leaves alone:** the Helmsman's SpaceContext block, which already names triggers. The schedules table, every schedule operation, the evaluator and the `start_run` control message also stay as they are.

**Sources.** Every claim about today's code was read in this checkout at `658c58ea`, the head of `main`. PR #504 was read at its commit `7dc71e1e`, on branch `aflow/schedule-collision-refusal`. That commit is not in `658c58ea`, so its lines are cited at `7dc71e1e`. This branch's head, `b2dc97be`, changes no source file since `658c58ea`, so every line cited at `658c58ea` holds at the head. The trading desk's definition is space data, not a file of this repository. What this document says of the desk comes from the desk's report.

## Decision card

**What changes**

- Today: a flow agent whose first step is not an agent turn starts with no knowledge of its own schedules. The desk keeps its standing times as prose in its brief.
- After: every run start reads this agent's upcoming firings once and holds them as the state variable `run.scheduled`. A flow step passes them into its inputs with `${state.run.scheduled}`.

**Why**

- The owner asked on 2026-12-16: "does the agent have upcoming schedules in its context? it should".
- The desk's prose goes stale when a schedule changes, and each agent needs its own copy written by hand.
- A passable value composes with any flow. An agent that does not reference it sends no extra token.

**What it affects**

- `apps/aflow-orchestrator`: `startRun` writes one state variable, and a new helper reads the schedules table (S1).
- The automation help article gains one line naming `${state.run.scheduled}` (S1).
- `packages/schemas`: the flow validator accepts `${state.run.scheduled}` without a declaration (S2). Today it flags that reference as an error, and the flow editor refuses to publish a flow with one.
- The trading desk's harness step gains one input line, `scheduled`. That is an edit of space data, not of this repository (S3).

**Risks**

- The value is as of run start, and a long or resumed run reads it late. Mitigation: it carries `readAt`, and D2 names the call that reads the table again.
- A failed read could pass for an empty schedule. Mitigation: a failed read sets `unreadable` and leaves out `firings`, so no reader takes it for "nothing scheduled".
- Each run start of a persistent agent makes one more indexed read. Mitigation: it reads at most 21 rows, and runs a count only when the page is full.

**Open questions**

- Should the agent-turn context's `schedules` field read this value in place of its own query? Recommended: yes, in a later slice, so one reader decides what "upcoming" means.
- Should the value name the schedule that started this run? Recommended: not in this step. The `start_run` message carries no schedule id today, and adding one changes a message contract.
- PR #504 counts a cron firing at the exact instant of `expiresAt`, and the evaluator does not fire it. Should #504 follow the evaluator? Recommended: yes, in #504 or straight after it.

**Not done on purpose**

- No context block for flow agents, and no change to the Helmsman block.
- No expansion of a cron schedule into its later firings. The value carries the cron expression and its timezone instead.
- No `on_completion` schedule and no `resume_run` schedule in the value. Neither has a fire time that starts this agent.
- No new read on a later step, a retry or a resume.
- No change to workflow (skill) runs. They do not start through `startRun`.

**Done when**

- The owner has read and approved D1 to D4.
- S1 and S2 have merged with the tests §6 names, and S3's read in §6 passes.

## 1. The problem

A run started by a schedule cannot tell what else is scheduled for its agent. The desk reported this on 2026-12-16 at 15:45Z.

An agent-turn flow already gets part of the answer. `startRun` builds the flow context only when the start step is `ai.agent.turn` (`apps/aflow-orchestrator/src/services/SessionOrchestrator/lifecycle/startRun.ts`, lines 260 and 311 to 339). That context holds `schedules`, read by `resolveAgentSchedules` (`helpers/agentFlowContext.ts`, lines 55 to 111). The read takes up to 10 active rows of the target, in no order, with no id and no `expiresAt` (lines 66 to 107). `buildFlowRunContext` renders them into the turn (`helpers/agentTurn.ts`, lines 2034 to 2036).

A flow agent like the desk has `host.harness.run` as its first step. `isAgentTurn` is false for it (`startRun.ts`, line 260), so the flow context is never built. The desk receives nothing about its schedules. Its stopgap is prose in its brief, which goes stale when a schedule changes.

## 2. Where the schedules table is read today

Every path below is under `apps/aflow-orchestrator/src/services/SessionOrchestrator/` unless it names another root.

| Reader                     | File and lines                                                                | What it reads                                                                                                                                                                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The table                  | `packages/database/src/schema/tenant/schedules.ts`, lines 9 to 73             | `agent_schedules`. `nextFireAt` is line 48 and `expiresAt` is line 49.                                                                                                                                                                                |
| `activeForTarget`, PR #504 | `handlers/inlineOps/scheduleCreateStore.ts` at `7dc71e1e`, lines 103 to 127   | Active `start_run` rows of the space and target, of any creator, unordered and uncapped.                                                                                                                                                              |
| #504's collision check     | `handlers/inlineOps/scheduleCollision.ts` at `7dc71e1e`, lines 29 to 47       | A cron's next firing, computed from its expression. A firing after `expiresAt` does not count (line 44).                                                                                                                                              |
| The agent-turn context     | `helpers/agentFlowContext.ts`, lines 55 to 111                                | Up to 10 active rows of the target, of any kind, unordered.                                                                                                                                                                                           |
| The Helmsman's triggers    | `helpers/spaceContext.ts`, lines 733 to 771                                   | Every active schedule of the space, for every agent.                                                                                                                                                                                                  |
| `agent.schedule.list`      | `handlers/inlineOps/scheduleCrud.ts`, lines 657 to 721                        | Rows of the space, filtered by target and kind, newest created first (line 705), 20 by default (line 665).                                                                                                                                            |
| The Workbench              | `packages/server-runtime/src/routes/schedules/upcoming.ts`, lines 37 to 66    | Active rows of the space with a next firing, soonest first (line 55), capped at 20 with a count (lines 16 and 57 to 65). `GET /v1/schedules/upcoming` serves it (`packages/server-runtime/src/routes/schedules/registerRoutes.ts`, lines 305 to 330). |
| The evaluator              | `apps/aflow-orchestrator/src/services/ScheduleEvaluator.ts`, lines 438 to 467 | It retires rows past `expiresAt`, then selects due rows whose `expiresAt` is later than now.                                                                                                                                                          |

The index `idx_agent_schedules_space` on `(space_id, status)` serves a read by space (`packages/database/src/tenant/migrations/migration018.ts`, lines 68 and 69).

## 3. Where a run's start reads its inputs, and where a step takes them

- `startRun` parses the run input (`startRun.ts`, lines 124 to 134). It builds the runtime state from the declared state variables (lines 177 to 184, and `helpers/runtimeState.ts`, lines 344 to 413).
- It then looks for `${state.X}` references in the start step's config that do not resolve (`startRun.ts`, lines 186 to 193). An unresolved variable the flow does not declare counts as required (`helpers/inputPause.ts`, line 41). The run then pauses at start (`startRun.ts`, lines 194 to 258).
- For an agent turn only, `startRun` writes a variable the orchestrator owns, `ai.agent.chatInput.<stepId>` (lines 262 to 283, and `helpers/inputPause.ts`, lines 126 to 128). That is the precedent for a variable the platform writes.
- `startRun` resolves the start step's input at line 401. For a step that is not an agent turn, `resolveStepInput` resolves `${...}` in the step config (`helpers/stepInputResolution.ts`, line 108).
- `resolveRef` reads `${state.<id>}` from the runtime variables (`helpers/configResolution.ts`, lines 57 to 69). A reference that is the whole value keeps its type, so an object stays an object (lines 91 to 96).
- `atomicCreateSession` stores the runtime state with the session (`startRun.ts`, line 640, with `runtimeState` at line 721). Later steps read it from there.
- `startRun` is the one caller of `initializeRuntimeState` (`startRun.ts`, line 177). Retry and resume keep the state the run already holds.

The desk's harness step takes its values through the `inputs` field of `host.harness.run` (`packages/schemas/src/operations/host.ts`, lines 935 to 944). The host executor appends them to the task as JSON (`apps/aflow-executor-host/src/handlers/harnessHandlers.ts`, lines 1127 to 1139). Inputs past 16,000 bytes go to a file in the checkout instead (`apps/aflow-executor-host/src/harnessInputs.ts`, lines 13 and 51 to 60).

## 4. Decisions

### D1 — The value's shape

The value is one object:

```json
{
  "readAt": "2026-12-16T15:45:02.118Z",
  "firings": [
    {
      "scheduleId": "0b6f…",
      "name": "close review",
      "kind": "cron",
      "nextFireAt": "2026-12-16T16:05:00.000Z",
      "cronExpression": "5 17 * * 1-5",
      "timezone": "Europe/Berlin",
      "expiresAt": "2027-01-31T00:00:00.000Z"
    },
    {
      "scheduleId": "93c1…",
      "name": "recheck fills",
      "kind": "one_shot",
      "nextFireAt": "2026-12-17T08:00:00.000Z"
    }
  ],
  "total": 2
}
```

- **One firing** carries `scheduleId`, `name`, `kind`, `nextFireAt` as a UTC instant, and `expiresAt` where the row sets one. A cron firing also carries `cronExpression` and `timezone`, so a reader can derive the firings after the next. `kind` keeps the stored spelling, `cron` or `one_shot` (`apps/aflow-orchestrator/src/services/scheduleAdvance.ts`, lines 16 and 20).
- **Order:** soonest `nextFireAt` first, then `scheduleId`. That is the Workbench's order (`upcoming.ts`, line 55), so the two surfaces list one agent's schedules in the same order.
- **Cap:** 20 firings, the Workbench's `UPCOMING_SCHEDULE_LIST_LIMIT` (`upcoming.ts`, line 16). `total` counts every firing the rules admit, so a reader knows how many the cap left out.
- **A failed read** gives `readAt` and `unreadable`, which holds the reason, and no `firings`. The run still starts, as it does when caller disclosure fails (`startRun.ts`, lines 302 to 308).
- **A run that no schedule can start** gives an empty `firings` and a `total` of 0. That is an inline agent, or a run with no space, as `agentFlowContext.ts` already rules (lines 60 to 63).

The value always stays inline in the runtime state. A firing holds at most a 200-character name (`packages/schemas/src/schedules/schedule.ts`, line 68) and a 100-character cron expression (`packages/schemas/src/schedules/operations.ts`, line 257). Twenty firings come to about 10 KB, under the 32,768-byte inline limit (`helpers/runtimeState.ts`, line 22). That figure is derived, not measured.

Rejected:

- **A bare array.** It loses `readAt`, which the staleness contract of D2 needs. It also loses how many firings the cap left out.
- **Every occurrence of a cron over a horizon.** It needs a horizon and a second cap, on occurrences as well as on schedules. The cron expression and the timezone say the same in two fields.
- **The agent-turn context's `FlowScheduleSummary`** (`helpers/agentTurn.ts`, lines 120 to 126). It has no schedule id and no `expiresAt`. Its read is capped at 10 in no order, so those 10 need not be the soonest.
- **The order of `agent.schedule.list`,** newest created first (`scheduleCrud.ts`, line 705). It answers "what was armed lately", not "what fires next".
- **No cap.** Nothing bounds how many schedules one agent holds, and each step input that references the value copies it.

### D2 — Where it is read, and when

`startRun` reads it once, straight after `initializeRuntimeState` (`startRun.ts`, line 177) and before the look for unresolved references (line 186). Read there, the value is seen by that look and by the start step.

The read selects rows of the `agent_schedules` table where all of these hold:

- The space is the run's space.
- `status` is `active`, and `action` is `start_run`.
- The target columns match the run's target, as `activeForTarget` matches them (`scheduleCreateStore.ts` at `7dc71e1e`, lines 122 to 124). Any creator counts, as on the Workbench (`upcoming.ts`, lines 27 and 28).
- `kind` is `cron` or `one_shot`, and `nextFireAt` is set.
- `expiresAt` is unset, or `nextFireAt` is earlier than `expiresAt`.

It orders and caps as D1 says. It runs the count only when the page is full, as `upcoming.ts` does (lines 57 to 65). It shares the target predicate with `activeForTarget`, so the two readers cannot disagree on which rows start this agent.

**What a firing's `nextFireAt` means.** It is the column, which the evaluator advances when it records an occurrence. A row whose `nextFireAt` has passed is due, not gone. It stays listed and sorts first, as on the Workbench (`upcoming.ts`, lines 30 and 31).

**The firing that started this run is not listed.** The evaluator advances the row and records the occurrence in one transaction before it dispatches (`ScheduleEvaluator.ts`, lines 494 to 503). A cron then holds its next time. A one-shot is `expired` (`scheduleAdvance.ts`, lines 19 to 23).

**A cron schedule with `expiresAt`.** Its next firing is `nextFireAt`, listed only when it is strictly earlier than `expiresAt`. The advance computes the next time from the cron alone (`scheduleAdvance.ts`, line 17), so the row can hold a time past its end. The row stays `active` until the evaluator's sweep retires it once `expiresAt` has passed (`ScheduleEvaluator.ts`, lines 438 to 449). The evaluator fires a due row only while `expiresAt` is later than now (line 463). So a firing at or after `expiresAt` never happens, and the value leaves it out. A schedule that has reached `maxFirings` is out already, because the advance sets its `nextFireAt` to null (`scheduleAdvance.ts`, lines 89 to 94).

**The staleness contract.** The value is true as of `readAt`, and nothing updates it. No later step, retry or resume reads it again, because only `startRun` builds the runtime state (line 177). A step that needs the table as it is now calls `agent.schedule.list` with this agent as `target` (`scheduleCrud.ts`, lines 676 to 691). That call lists newest created first and applies no expiry rule, so its reader sorts and filters as above.

Rejected:

- **Read when the schedule fires, carried in the schedule's input.** Only runs a schedule started would get it. A run started from chat or a webhook has the same question.
- **Read on every step.** One run would then see two answers, and every step would pay a read.
- **Read only when the trigger is `schedule`.** The owner's question is about the agent, not about what started one run.
- **Read only when the flow references `run.scheduled`.** A missed scan would leave the reference unresolved, and an unresolved undeclared variable pauses the run at start (`helpers/inputPause.ts`, line 41).

### D3 — How a flow step receives it

The value is the state variable `run.scheduled`. `startRun` writes it into the runtime state as the orchestrator, as it writes `ai.agent.chatInput.<stepId>` (`startRun.ts`, lines 269 to 282). A step references it as `${state.run.scheduled}`, which `resolveRef` already reads (`configResolution.ts`, lines 57 to 69).

The name cannot collide with a variable a flow declares. A declared id must match `^[a-zA-Z][a-zA-Z0-9_]*$` (`packages/schemas/src/artifact/stateVariable.ts`, lines 16 to 20), which has no dot. The variable is always written, even on a failed read, because an unwritten one would pause the run (D2).

**The flow validator refuses the reference today, so S2 changes it.** The rule is in `validateExpression` (`packages/schemas/src/artifact/flowValidation.ts`, lines 669 to 683). It takes the first segment after `state.` (line 670). It raises `UNKNOWN_VARIABLE_REF` as an error unless a declared variable has that id (line 674). For `${state.run.scheduled}` the segment is `run`, which no flow declares as this value. `validateConfigRefs` walks nested config objects (lines 605 to 634), so the desk's `inputs.scheduled` meets the rule. The editor disables Publish while the result holds an error (`packages/web-product/src/ui/components/agent-editor/EditorToolbar.tsx`, lines 188 and 196, and `FlowEditor.tsx`, line 73).

In S2 the schema package exports the name `run.scheduled` as the one variable the platform writes for every run. `validateExpression` accepts a reference to exactly that name before the declared-id test at line 674. `startRun` writes the variable under the same export, so the writer and the validator cannot drift apart. Every other undeclared `state.` reference stays an error, `${state.run}` and `${state.run.other}` included. The editor and `agent.manage.validate` call the same validator (`apps/aflow-orchestrator/src/services/SessionOrchestrator/handlers/inlineOps/agentCrud.ts`, lines 270 and 271), so both accept the reference.

It appears on the run's surface at `GET /v1/sessions/:id/state` (`packages/server-runtime/src/routes/runs.ts`, line 669). That route lists each runtime variable with a summary of its first 100 characters (`packages/server-runtime/src/services/sessions.ts`, lines 1964 to 1988).

The desk adopts it with one line in its harness step's `inputs`:

```json
"inputs": { "scheduled": "${state.run.scheduled}" }
```

The executor then appends the object to the harness's task as JSON, under `scheduled` (`harnessHandlers.ts`, lines 1133 to 1139).

Rejected:

- **A new reference root, `${run.scheduled}`.** The roots are `state` and `steps` (`packages/schemas/src/catalog/validation.ts`, line 45), and the resolver knows `input` and `state` (`configResolution.ts`, lines 53 to 69). A new root changes the parser, the validator and every graph check for one value.
- **A field of the run input, `${input.scheduled}`.** The raw input passes into the start step's operation input by default (`stepInputResolution.ts`, lines 118 to 123). A start step that does not bind it would receive a `scheduled` key its operation schema may refuse.
- **A context block injected into every flow agent.** It costs tokens for agents that never read it. The owner's direction rules it out for this step.
- **A name the validator accepts today, kept with no validator change.** No undeclared name passes line 674, with or without a dot. A flow could pass only by declaring a variable under the platform's name, and the platform would then overwrite a declared variable. Every adopting flow would also need that declaration written by hand, which is the per-agent copy the owner's direction removes.

### D4 — The exit a reader can check

§6 holds the exit in Plan 352's form: a row in the slices, a Tests bullet and a line in the status.

The exit's reference list is D2's read itself. A reader runs it by hand on `agent_schedules`, with D2's five conditions for the desk's target and D1's order and cap. It selects the same rows by the same rule as the build, so the exit passes only when the build does what D2 says.

Rejected:

- **The Workbench's list, `GET /v1/schedules/upcoming`, as the reference.** It reads every agent of the space, not one target (`upcoming.ts`, lines 44 to 49). It admits any `action` and any `kind`, and it compares `expiresAt` with now, not with `nextFireAt` (line 48). Its cap of 20 holds for the whole space, so other agents' rows can push the desk's out. A build that follows D2 could fail that exit, and a wrong build could pass it.
- **The S1 tests alone as the exit.** The tests read rows they set up themselves. Only the desk's own run shows that the value reaches a harness task from the desk's real schedules.

## 5. What it affects

- `apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/`: a new `upcomingFirings.ts` holds the read and the value's type. It shares the target predicate with `scheduleCreateStore.ts`.
- `lifecycle/startRun.ts`: one call after line 177 writes `run.scheduled`.
- `packages/platform-artifacts/src/helpCenter/articles/automation.ts`: one line says a flow step can pass `${state.run.scheduled}`.
- `packages/schemas/src/artifact/flowValidation.ts`: `validateExpression` accepts `state.run.scheduled` before its declared-id test at line 674 (S2). The schema package exports the name, and `startRun` writes the variable under that export.
- No operation, migration, stored row or message contract changes. The validator rule and the exported name are the only changes in the schema package.

## 6. Slices

| Slice | Change                                                                                                                                                                                                                  | Exit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1    | `startRun` reads this agent's upcoming firings once and writes `run.scheduled`, as D1 to D3 set out.                                                                                                                    | Pass on the tests below, then on S3's read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| S2    | The flow validator accepts `${state.run.scheduled}` with no declaration, as D3 sets out. The schema package exports the name, and S1 writes the variable under it. Whichever of S1 and S2 merges first adds the export. | Pass on the tests below. In the flow editor, a step whose config holds `${state.run.scheduled}` shows no error and Publish stays enabled.                                                                                                                                                                                                                                                                                                                                                                        |
| S3    | The desk's harness step passes `${state.run.scheduled}` as `scheduled`, and the prose times leave its brief. This edits the desk in the trading space, not this repository.                                             | Pass: on the desk's next run that a schedule starts, `GET /v1/sessions/:id/state` lists `run.scheduled`. Its `firings` and `total` equal D2's read run by hand on `agent_schedules` for the desk, in D1's order and cap (D4). The harness's task carries the same object under `scheduled`. A missing, extra or misordered firing fails. A desk schedule fired or edited after `readAt` voids the read, which then waits on the next scheduled run. A firing sets `lastFiredAt` (`scheduleAdvance.ts`, line 88). |

- **Tests.** `helpers/__tests__/upcomingFirings.test.ts` holds the reader's checks. It lists an active cron and an active one-shot of the agent, soonest first, with `total`. It leaves out another agent's schedule, an `on_completion` schedule, a `resume_run` schedule, a paused one and one with a null `nextFireAt`. It leaves out a cron whose `nextFireAt` equals or passes its `expiresAt`, and keeps one whose `nextFireAt` is earlier. It caps at 20 and counts 21. A failed query gives `unreadable` and no `firings`. A SQL test beside the `activeForTarget` one in `scheduleCreateReplace.test.ts` pins the predicate the read runs. `__tests__/flowStepScheduledInput.test.ts` runs a `host.harness.run` start step through `startRun`, as `flowStepHarnessBridge.test.ts` does. Its `inputs.scheduled` holds the value, and the run does not pause. A failed read starts the run with the `unreadable` form. An inline-agent run holds an empty `firings`. `packages/schemas/src/__tests__/flowValidation.test.ts` holds S2's checks. A step config with `${state.run.scheduled}`, nested under `inputs`, gives no issue. `${state.run}`, `${state.run.other}` and `${state.runScheduled}` each still give `UNKNOWN_VARIABLE_REF`.

Once S1 and S2 merge, the status line reads: "S1 is built and merged as #N, and S2 as #M. S3's read waits on the desk's next run that a schedule starts."

## 7. How it is proven

The case that fails if the change is wrong is S3's read. The desk's next scheduled run shows its other schedules in its state and in its harness's task, and they match D2's read run by hand on the table for the desk. It fails on a firing past its schedule's `expiresAt` that appears, or on a schedule of the desk that does not.
