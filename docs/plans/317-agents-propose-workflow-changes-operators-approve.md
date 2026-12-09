# Plan 317 — Agents propose workflow changes; operators approve them

**Status:** 🔨 built

## 1. Problem

A workflow runs only when its status is `approved`, and a definition change reaches it only when the operator ratifies a proposal. Three agent routes stepped around both.

- **`workflow.manage.put` writes directly.** Its default `upsert` replaces an existing workflow wholesale — an approved one included — with whatever `status` and `origin` the agent supplies. Helmsman, failing to express an edit through `workflow.manage.patch`, rewrote an approved skill this way; the new revision went live without a proposal.
- **A metadata `workflow.manage.patch` sets `status` directly.** An agent can create a draft and flip it to `approved` itself, and the classic workflow agent's instructions teach exactly that.
- **The generic memory tools write the same document.** `/workflows/{slug}/workflow.json` is what `workflow.run.start` reads, and `memory.store.put` / `memory.store.patch` — pinned for Helmsman — could write it, approving a draft or replacing an approved workflow without either workflow operation.

None was a validation gap — the workflow operations run the full skill-validity check. They are an authority gap. The platform then points agents at the bypass — `patch` answers an edit shape it cannot stage with "for wholesale rewrites use workflow.manage.put".

Once `put` stopped being a bypass, `patch` had to carry every edit, and three gaps showed on a composed skill of 35 tasks.

- **A patch was validated op by op (D7).** Changing a task's `type` failed in every order of ops, because each op left the task invalid alone. A bindings edit failed when its producer declared no output ports, and the refusal said to recompose a skill the agent could not recompose.
- **Redesigning one task had no route (D8).** compose-skill only creates skills, and `put` only creates workflows. The only repair left was to rewrite every task of the skill.
- **A patch capped a field below what storage holds (D9).** `update_task_goal` held 4,000 characters, while a stored task goal holds 12,000 and compose writes goals of 11,821. No patch could change such a task's goal, so the rules written in it were fixed for good.

## 2. Decisions

**D1 — An agent's `put` creates a draft and nothing else.** The operation takes no `writeMode`, `status`, `origin` or `expectedRevision`: it creates a workflow that does not exist yet, as a `draft`, with no origin claim. A slug that exists is refused with the remedy — `workflow.manage.patch`, whose definition changes become a proposal — and so is the slug of an archived skill, whose definition creating it again would overwrite. _Rejected:_ staging a whole-definition replacement as a proposal. A proposal is reviewed as a list of typed changes; a full replacement is one opaque change the operator cannot read, and it is what agents reach for when a targeted patch is hard to express — which is the problem to fix, in `patch`.

**D2 — Approving is ratifying.** An agent `patch` that moves a workflow into `approved` is refused; the operator approves from the skill's page. Moving a workflow out of `approved` (to `draft`, `completed` or `abandoned`) stays direct — it can only stop runs. _Rejected:_ staging an approval as a proposal the agent raises. Approving makes a skill runnable, and the operator already approves from the skill's page. A second route to the same decision would only add a card the operator answers twice.

**D3 — Refusals name the missing shape, never the bypass.** Every `patch` refusal that suggested `put` says instead which shape is unsupported and, for decisions reserved to the operator (turning `iteration.auto` on or off, renaming the slug), that they are the operator's. _Rejected:_ keeping the `put` hint for edit shapes `patch` cannot stage. Once D1 makes `put` create-only, that hint names a call the platform refuses, so the agent loops between two refusals.

**D4 — A task is addressable by its id.** `patch` accepts `/tasks/{taskId}/...` as well as `/tasks/{index}/...`. Operations apply in order and an earlier add, remove or move shifts every position after it, so each id is resolved against the task list as the operations before it leave it, never against the list as stored. A segment of digits is always an index, as RFC 6902 reads it. _Rejected:_ resolving every id against the task list as stored. An earlier remove in the same patch shifts each later position, so a stored-list index points at the wrong task.

**D5 — Helmsman does not hold `put`.** Helmsman creates skills through compose-skill, which already proposes; `put` in its promotable set served only as the bypass. _Rejected:_ keeping `put` in Helmsman's promotable set now that it only creates drafts. compose-skill already creates skills with a proposal and its validators, so a second create route would skip both.

**D6 — A workflow's definition is not memory an agent writes.** `workflow.json`, `activation.json` and `revisions/**` under `/workflows/{slug}/`, and a skill's `/skills/{id}/manifest.json` — which carries the goal and campaign contract `patch` sends through a proposal — are governed paths: the generic memory tools refuse to write, patch or delete them, and a directory whose removal takes one with it. The workflow handlers and ratification write them through the document repository, as before. Other documents a skill keeps under its folder — a data cache, notes — stay ordinary memory. _Rejected:_ governing all of `/workflows/`, which breaks skills that cache data there.

**D7 — A definition patch is validated by its outcome.** The patch applies whole to a copy of the workflow. Every derived `inputContract` is derived again on the copy, and the copy runs the graph and contract validation a run start runs. The proposal is lowered from the difference between the stored workflow and the copy, so no op is validated alone. An op that is invalid alone, such as changing a task's `type` while its operation fields remain, passes when the result is valid. A contract that cannot be derived is refused naming the producer task and the port or field it lacks, so the agent adds it in the same patch. A binding whose shape is unchanged carries its contract entry forward, and that entry is checked against the patched graph on every apply. A `system_feedback` binding the patch adds or sets is refused naming the task and the binding, because the platform injects that binding and no author writes one. The invalid-result refusal stays the one guard on everything else, and the operator still ratifies. _Rejected:_ a second edit surface, such as a rewire operation beside `patch`. It would split every edit rule across two paths that drift apart, and an agent would need to choose between them. _Rejected:_ a list of safe edit kinds that skip validation. Whether an edit is safe depends on the whole graph it lands in, so any fixed list both refuses valid edits and lets invalid ones through.

**D8 — Recompose is a mode of `patch`, not of compose-skill.** `workflow.manage.patch` takes `recompose.task`, one compose-skill draft task with the id of a task the skill holds. It is lowered as the assembler lowers it, against the producers the skill holds, and it joins the patch's operations as one replace. compose-skill stays create-only: its prepare step routes a modify intent to `patch`, and its proposal writes a new manifest, eval suite and activation that ratification refuses over an existing slug. _Rejected:_ a recompose mode on compose-skill. Its whole run, manifest and eval suite included, would run again to change one task, and its proposal would need a second apply path beside the refinement one.

**D9 — A patch takes as much as storage does.** Each staged op's length cap is at least the stored cap of the field it writes. `update_task_goal` holds `TASK_GOAL_MAX_CHARS` (12,000), the cap of a stored task goal, where it held 4,000 below the 11,821-character goals compose writes. `update_task_dependencies` holds as many ids as a stored task does, where it held 20. A text past the stored cap is refused naming the field, its length and both limits. A guard test holds each op to the stored cap of the field it writes, and the hint and trigger-pattern ops read their caps from the activation schema. _Rejected:_ falling back to `replace_task` whenever a narrow op refuses a value. It hides the cap rather than removing it, the operator reads a whole task where one field changed, and any other writer of the narrow op keeps the tighter cap. A narrow op its own schema refuses is therefore refused naming the op and the error, so a gap between its cap and the stored cap shows at once.

The operator's workflow routes are unchanged: the operator is the approver, and their direct edits there remain the escape hatch. The raw memory editor refuses these documents for everyone, as it already did the eval suite — a definition edited as a JSON document skips the validation the workflow routes run.

## 3. What this leaves alone

- The operator's workflow routes, which still edit directly.
- Ratification: every definition patch still becomes a proposal the operator ratifies.
- Goal and campaign edits under `/goal` and `/campaign`, which still lower op by op against the manifest.
- compose-skill, which still only creates skills.
- The stored caps themselves. A field's stored limit is unchanged, and only the patch side rose to meet it.
- Metadata patches, which still apply at once at the same revision.

## 4. Affected packages and contracts

`packages/memory-store` (governed workflow-definition paths), `packages/schemas` (the `workflow.manage.put` input and output, and both operations' usage), `apps/aflow-orchestrator` (the put and patch handlers, the patch-to-proposal refusals), `packages/platform-artifacts` (Helmsman's promotable set, the classic workflow agent's instructions), `packages/database` (the seeded copy of those instructions).

For D7–D9, `packages/schemas` also carries the `workflow.manage.patch` input, the staged op schemas in `stagedChange.ts`, and `RecomposeDraftTaskSchema`. `apps/aflow-orchestrator` carries the patch lowering in `workflowPatchToStagedOps.ts`, `stageWorkflowDiff.ts`, `deriveTaskContracts.ts` and `recomposeTask.ts`.

No stored data changes. The `put` operation's input narrows: an agent passing `writeMode`, `status`, `origin` or `expectedRevision` is refused by the schema.

The `workflow.manage.patch` input changes in three places.

- `operations` may be empty and defaults to `[]`. It held at least one op before.
- `recompose.task` is new and optional. It takes one compose-skill draft task, which the handler parses against `RecomposeDraftTaskSchema`.
- A patch with no operations and no `recompose` is refused with "The patch holds no change."

`RecomposeDraftTaskSchema` is the compose-skill draft task with an agent goal capped at `TASK_GOAL_MAX_CHARS` (12,000). A goal past it is refused naming the field, its length and both limits. The compose-skill draft keeps its own 4,000-character goal cap.

The staged op schemas widen to the stored caps (D9).

- `update_task_goal.newGoal` takes 1 to `TASK_GOAL_MAX_CHARS` (12,000) characters. It took up to 4,000 before, and an empty goal is now refused.
- `update_task_dependencies.dependsOn` takes any number of ids of up to 64 characters each. It took at most 20 ids before.
- `update_activation_hint.newHint` reads its cap from `ProcedureActivationSchema.activationHint` (500).
- `add_trigger_pattern.pattern` reads its cap from the `ProcedureActivationSchema.triggerPatterns` element (200).

`TASK_GOAL_MAX_CHARS` is exported from `@aflow/schemas`, and `WorkflowTaskSchema.goal` reads it. Every op cap rose except two new limits. The empty-goal floor refuses an empty goal, and the per-id cap refuses a dependency id past 64 characters. A proposal stored before #429 therefore still parses unless it sets an empty goal or a dependency id past 64 characters.

## 5. How it is proven

- An agent `put` on an existing slug is refused and writes nothing; on a new slug it writes a `draft` with no origin.
- An agent `patch` setting `/status` to `approved` is refused; setting it to `completed` applies.
- `memory.store.put`, `patch` and `delete` refuse a workflow's definition documents and a skill's manifest, and leave a skill's other documents writable.
- An agent `put` on an archived skill's slug is refused and writes nothing.
- With tasks `[a, b, c]`, "remove a, then set b's goal" sets `b`'s goal.
- No `patch` refusal names `workflow.manage.put`.
- `workflow.manage.put` is absent from Helmsman's promotable set.
- A binding to a producer with no ports is refused naming the producer and the port, and the same patch with the port added applies.
- A task turned from an operation into a task that reads two documents applies as one patch, and ratifying its ops yields the validated copy.
- A patch adding a `system_feedback` binding to an existing task is refused naming the task and the binding, and the same patch without it applies.
- A patch setting a task goal near 12,000 characters applies, both as `update_task_goal` and as `replace_task`, and one past 12,000 is refused naming the field and both limits.
- A narrow op past its own cap is refused naming the op and the error, and no `replace_task` is staged in its place.
