# Plan 345 — Nothing waits on the operator

**Status:** A, B, C and D built in one change. A later change, on 2026-12-05, revised A and C: a review that could not finish no longer asks, and the shepherd merges the head its publication then pushed once CI passes. Three exits on the live stack are open, and the Proof section names the same three. D's exit is first: Full Circle and Trading Joe answer `full` after a raise on a message the operator sent. A's exit depends on it: the bootstrap PR merges, and the next green `comment` pull request of Full Circle merges with no Action Center item. B's exit depends on it too: Trading Joe's first run after the Plan 343 merge starts on the new bundle version with no click. Both read `full`, so neither can pass before D's.

**Builds on:** Plan 321 (D6, the shepherd's merge), Plan 253 (the write approval), Plan 315 D22 (the push gate), Plan 330 (Store readiness), Plan 333 (D2's writing rules).

**Leaves alone:** the secret scan and its asks, a folder's push approval `always`, the operator's own word at a push approval, a person's GitHub review requesting changes, the high-tier write gate, the eval plane (operator-owned by CLAUDE.md), the hosted coding lane's skills.

## The rule

The operator's standing rule, 2026-11-21 19:15Z, verbatim: "absolute autonomy please.. nothing waits on me." Their one remaining act is supplying secrets through Settings → Credentials. The rule is data: the space setting `autonomy` (D). No prompt carries it.

## Decision card

**What changes**

- Today: a `comment` review verdict sends a green pull request's merge to the operator. A Store install waits on ratification, and only the operator applies an update. Every merge waits on a medium-tier write approval.
- After: under `autonomy: full` a `comment` verdict merges. `store.listing.install` installs, `store.listing.update` updates, and a space following the catalog takes each update itself. A medium-tier write is not gated unless the write policy gates it.

**Why**

- PR #348 (comment verdict, CI green) sits on the operator today, and #344 did before it.
- Trading Joe needed two Store clicks today, and Plan 343 needs another before Monday 2026-11-23 08:30 ET.

**What it affects**

- `@aflow/schemas`: `models/spaceAutonomy.ts` (the setting, its meanings, `storedSpaceAutonomyPolicy`, `mergeSpaceAutonomyPolicy` and `effectiveSpaceWritePolicy`), `space.autonomy.update` and its `space.autonomy` capability group, the `space_autonomy` task binding, `HostMergePostureSchema`'s description, the `store.listing.install` output union, `store.listing.update`, `StoreFollowedUpdateSchema`, and the space context's `autonomy` and `store` sections. `workflow.run.decide` takes 16 comparisons a rule, up from 10.
- `@aflow/database`: migration 239, `spaces.autonomy_policy` (JSONB, NULL takes every default), and no posture written for any space. Migration 240 grants `space.autonomy` write to the Full Access and Standard profiles.
- `@aflow/cybernetic-runtime`: `readSpaceAutonomyPolicy`, `readSpaceOwnerUserId`, `writeSpaceAutonomyPolicy`, `updateSpaceAutonomySettingRow`, `readSpaceRole`, `isSpaceAdmin` and `canWriteSpace`, `followStoreCatalog` and its binding's static schema.
- `@aflow/platform-artifacts`: the shepherd's rules, merge task and abandon claim, the push gate, the Helmsman's operation list, bind-capability's install task and the help articles `this-computer.ts`, `skills.ts` and `approvals.ts`. The skills `publish-local-changes` (version 57) and `local-pr-shepherd` (version 23) move, so the listings `local-publish` (60), `local-shepherd` (29, revision 6) and `coding-loop` (117) move. `coding-with-github` moves to version 2.
- `aflow-orchestrator`: the Store inline handlers, the `space.autonomy.update` handler, the `space_autonomy` resolver, the follow-catalog hook before a run starts and before a Helmsman turn, and the space context's two sections.
- `aflow-executor-api`: the write gate reads the write policy with the autonomy composed in. It reads the two apart, so a schema without `autonomy_policy` keeps its stored write policy and takes only the autonomy's default.
- `@aflow/server-runtime`: `GET` and `PUT /v1/spaces/:spaceId/autonomy`. The `PUT` body takes `autonomy` and `storeUpdates`, and the row stores it as given.
- `@aflow/web-product`: the Autonomy page (the Write Policy page renamed) sets the posture and the Store updates with two selects, and reads the autonomy through `useApiQuery`.

**Risks**

- A space-wide update replaces a skill a schedule or campaign runs. Mitigation: the update is applied, and `reconcile` names each skill for the Helmsman.
- An update fails on a transient error. Mitigation: the space tries it again after a wait that starts at one minute and doubles up to six hours. It lists a failure that repeats as `failed` once (B5).
- An update finds another use of the space applying it, `STORE_MUTATION_IN_PROGRESS`. Mitigation: that is not a failure. It is not listed and writes no retry record, since the other use records it (B5).
- A space whose installs are customized gets no update. Mitigation: it is listed as `customized`, and the Helmsman chooses `replace_customized` or `keep`.

**Open questions**

**Not done on purpose**

- No background task walks tenants for updates (Plan 180). The space follows the catalog on its next use: a workflow run starting, or a Helmsman turn.
- No Settings control for the setting. The Helmsman sets it with `space.autonomy.update`, and the REST pair sets it too. The Write Policy page reads it and shows each tier's default as the autonomy composes it.
- The store_install StagedChange stays. A space under `ratify` still proposes.

**Done when**

- Full Circle and Trading Joe answer `full` after a raise on a message the operator sent (D).
- The bootstrap PR merges, and the next green `comment` pull request of Full Circle merges with no Action Center item (A).
- Trading Joe's first run after the Plan 343 merge starts on the new bundle version with no click (B).

## A — merge on any verdict that is not `request_changes`

Under `when-green`, a green head whose publication review returned `approve` or `comment` merges by squash pinned to that head. The `comment` findings are on the pull request and brief the next node. `request_changes` holds the head. No verdict holds it too, but for one head, which the next paragraph names. The `overrideCheck: operator` with `pushDecision: ask` branch merges as before. A person's GitHub review requesting changes still holds the merge, because a person is speaking. Under `ratify` a `comment` merge is the operator's, as before. An `approve` merge's reason names the autonomy that applies. Under `full` the merge waits on no approval unless the write policy gates medium writes. Under `ratify` it waits on the operator's approval at the medium-tier write gate, unless the write policy lets medium writes through.

The `does_not_merge` hand-over now holds for a `comment` head where the autonomy is `full`, and goes to the Helmsman there. Under `ratify` a conflicting `comment` head falls through to the rule that leaves its merge to the operator, as before. The rule reads the autonomy as an eleventh comparison, so `workflow.run.decide` now takes 16 comparisons a rule. The cap of 10 guarded no storage limit.

**Revised 2026-12-05.** A head whose publication decided its own push over a review that could not finish merges once every required check passes. The publication records it as `incompleteReview: push` with `pushDecision: push` (Plan 315 D22). That decision stands in for the verdict, as the operator's word at the push does, under `full` and under `ratify` alike. CI is the build of record there. Under `ratify` the merge still waits on the medium-tier write approval, unless the write policy lets medium writes through. A `comment` head is still the operator's under `ratify`. A review the platform refused, or one a person cancelled, records no such decision, so its head still holds.

_Rejected, 2026-11-21:_ merging on any verdict but `request_changes`, a review with no verdict included. A review that could not judge the head has cleared nothing, so the merge would rest on CI alone. The 2026-12-05 revision reverses this for one head only: the head whose publication decided its push over a review that could not finish. Every other head with no verdict still holds.

_Rejected, 2026-12-05:_ holding that head for the operator under `ratify`, as a `comment` head is held. It lost because the publication pushed it without asking under every autonomy. A hold at the merge would put the operator back in front of the same environmental failure, with nothing to judge but the CI result the rule already reads. A `comment` head differs: its findings are a judgement the operator ratifies.

_Rejected:_ asking the Helmsman to decide each `comment` merge. The findings already brief the next node, and a model call per merge adds cost and a failure path for no new judgement.

_Exit:_ in the shepherd's decision table (`localPrShepherd.test.ts`), a green `comment` head decides `merge` under `full` and `leave` under `ratify`. A conflicting `comment` head is handed to the Helmsman under `full` and left to the operator under `ratify`. A `request_changes` head decides `leave` under both. On the live stack: the bootstrap PR merges, and the next green `comment` pull request of Full Circle merges with no Action Center item.

**Bootstrap.** This plan's own PR may return a `comment` verdict, and the rule it replaces still holds until it merges. One click on it ends the clicks.

## B — the Store without a click

1. `store.listing.install` runs `executeStoreInstall`, the path the Store page takes, under `full`. Its output is `status: installed` with the setup checklist. A credential in it is the operator's, and the Helmsman names it to them. The Store's routes ask for space `write`, so the op does too. It runs as the session's user, and a user below `write`, a viewer or a non-member, is refused with `STORE_LISTING_NEEDS_SPACE_WRITE`.

   _Rejected:_ keeping Action Center ratification, with an auto-approve under `full`. It lost because it keeps a dead step in the flow and in the record the operator sees.

2. `store.listing.update` runs `executeStoreUpdate`, the path `POST /v1/spaces/:id/store/update` takes. Its output names the skills to reconcile. The Helmsman learns of an update from `store.listing.get` and from the space context's `store.updatesAvailable`. It asks for space `write` as the install does, and refuses a user below it with `STORE_LISTING_NEEDS_SPACE_WRITE`.

   _Rejected:_ a bespoke update path for the op that duplicates the route's logic. It lost because two paths drift, and the op would then update differently from the Store page.

3. `storeUpdates: follow-catalog | manual`, default `follow-catalog`. A space following the catalog compares the catalog it last followed, one Redis read, before each workflow run start and Helmsman turn. Another agent's turn does not follow the catalog. Behind it, the space updates each install through `executeStoreUpdate` under its owner's id, records it, and lists it under `store.followed` with what to reconcile. An update that ends a campaign or invalidates a schedule is applied all the same.

   _Rejected:_ `manual` as the default. It lost because it recreates the click this plan removes.

   _Rejected:_ skipping an update that ends a campaign or invalidates a schedule, and asking the operator. It lost because it waits on the operator. The update is applied, and `reconcile` names each skill for the Helmsman.

   The alternatives rejected for when the space follows the catalog, a tenant walk and the Helmsman's call alone, follow this list.

4. Under `ratify`, `store.listing.update` is refused and follow-catalog applies nothing. The operator applies an update from the Store page, as before this plan. A space keeping its updates manual, or under `ratify`, writes a hold marker in place of the catalog it followed, so each later use pays the one Redis read and no Postgres read. `PUT /v1/spaces/:spaceId/autonomy` clears the marker, and it expires after an hour. Switched to follow the catalog, the space takes the pending updates on its next use.

   _Rejected:_ applying the update and asking the operator after. It lost because it discards the space's customizations before the operator can speak.

5. A failed update is tried again after a wait that starts at one minute and doubles with each failure, up to six hours. A failure that repeats is listed for the Helmsman once and moves the space context's generation once. An update another use of the space is applying, `STORE_MUTATION_IN_PROGRESS`, is not a failure. It is not listed, moves no generation and writes no retry record, since that other use records it.

   _Rejected:_ failing fast on every retry, with no wait. It lost because each use of the space would try the update again. The failure would fill the `followed` list and rebuild the space context on each turn.

_Rejected:_ a background task that walks every tenant's spaces when the catalog moves. Plan 180 forbids a tenant walk, and its idle cost would grow with spaces that never run.

_Rejected:_ applying an update only when the Helmsman calls `store.listing.update`. Trading Joe's schedule runs at 08:30 with no Helmsman turn before it, so the update would wait on a conversation.

_Rejected:_ replacing customized installs on follow. That discards the space's own changes unasked. The Helmsman is told and decides instead.

_Exit:_ `storeListing.test.ts` installs and updates under `full` and refuses the update under `ratify`. It installs and updates for a user who may write the space, and refuses both for a user below `write`. `spaceRole.test.ts` gives `write` to an editor, an admin and the owner, and refuses it to a viewer and a non-member. `storeFollowCatalog.test.ts` applies, backs off, lists a repeated failure once, and takes a pending update after a switch from `manual`. On the live stack: Trading Joe's first run after the Plan 343 merge starts on the new bundle version with no click.

## C — the audit

Kinds seen in this tenant: `trigger_armed`, `ratification`, `human_approval`.

| Ask                                                           | Where                          | Disposition under `full` (2026-11-21)                                   |
| ------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------- |
| Merge on a `comment` verdict                                  | Local PR Shepherd rules        | Merges (A).                                                             |
| Merge write approval, medium tier                             | API executor gate              | Not gated unless the write policy gates medium (D).                     |
| Budget spent, "take over the pull request" item               | Local PR Shepherd abandon      | Handed to the Helmsman as `budget_spent`, and no item is raised.        |
| Push over a blocker or a major                                | Publish Local Changes gate     | Branch stays local, and the run records `fixRound` for the Helmsman.    |
| Push where the review found nothing and did not approve       | Publish Local Changes gate     | No ask under any autonomy since 2026-12-05: the publication decides.    |
| Push where the review gave no result twice, or did not finish | Publish Local Changes gate     | No ask under any autonomy since 2026-12-05: the publication decides.    |
| Push where a person cancelled the review                      | Publish Local Changes gate     | Branch stays local, and the Helmsman publishes again.                   |
| Push where the platform refused the review                    | Publish Local Changes gate     | Branch stays local, and the Helmsman publishes again.                   |
| Push over an uncleared scan                                   | Publish Local Changes gate     | Kept: a secret.                                                         |
| Push from a folder whose push approval is `always`            | Publish Local Changes gate     | Kept: the folder asks for it.                                           |
| Push on the operator's own word                               | Publish Local Changes gate     | Kept: the operator is speaking.                                         |
| Store install ratification                                    | `store.listing.install`        | Installs (B1).                                                          |
| Store update click                                            | Store page                     | `store.listing.update` and follow-catalog (B2, B3).                     |
| Commission Change, Local Code Review                          | their skills                   | No ask found.                                                           |
| Daily Trading Cycle approved set                              | `dailyTradingCycleApproved.ts` | A document a review run writes, not an item. Plan 343 holds the bundle. |
| `trigger_armed` notices                                       | Action Center                  | A notice, which waits on no one.                                        |

Product rules changed, 2026-11-21: "the merge is the operator's" on a `comment` verdict, "installation requires operator ratification", "updates are operator actions in the Store", and "the shepherd leaves the pull request to a person" are now the Helmsman's or the skill's decisions under `full`.

_Rejected:_ removing the asks over an uncleared scan, an `always` folder and the operator's own word. The first guards a secret. The other two are the operator's own choice to be asked.

_Rejected:_ turning the shepherd's spent budget into a silent stop. A pull request nobody tends stays red, so the case goes to the Helmsman, which acts with the skills it has.

Product rule changed, 2026-12-05: a review that could not finish no longer asks under any autonomy. Its build or checks failed outside the change, its harness died, or it found nothing and did not approve. The publication rules push, fix or hold from the evidence, and records the decision and its reason on the pull request and the run (Plan 315). The merge still waits for CI. A review the platform refused is not one that could not finish. An edited copy of the review and a capability the run lacks are such refusals. It asks under `ratify` and keeps the branch local under `full`, as a cancelled review does.

_Rejected, 2026-12-05:_ removing the ask over a review that could not finish under `full` alone, and keeping it under `ratify`. It lost because the ask gave the operator nothing to judge under either autonomy. It carried no finding, and the operator's answer to an environmental failure was always to push and let CI build the change.

_Exit:_ thirteen rows of the table above are decided by test under `full`. The `comment` merge row is decided by the decision table in `localPrShepherd.test.ts`. The medium-tier write row is decided by `spaceLoader.test.ts` (D). The spent budget row is decided by the abandon tests in `localPrShepherd.test.ts`. The eight push rows are decided by the push gate tests in `publishLocalChanges.test.ts`. The two Store rows are decided by the Store tests of B. Under `ratify`, the tests decide as follows. The two rows of a review that could not finish ask nothing, as under `full`: the publication decides them, and no Action Center item is raised. The rows of a blocker or a major, a cancelled review and a refused review ask the operator at `approve-push`, as before this plan. A spent budget raises the Action Center item and hands nothing to the Helmsman. Every other row decides as before this plan. Three rows hold no ask, so no test can decide them, and the audit's record decides them. Those rows are Commission Change and Local Code Review, the Daily Trading Cycle approved set, and the `trigger_armed` notices. Each records where the audit looked and what it found there.

## D — the rule as data

`spaces.autonomy_policy` holds `{ autonomy?: 'full' | 'ratify', storeUpdates?: 'follow-catalog' | 'manual' }`. NULL, and any field left out, takes `ratify` and `follow-catalog` each time it is read, so a space that never chose keeps asking as before. Migration 239 adds the column and writes no posture for any space. The shepherd, the push gate and the abandon claim read it through the `space_autonomy` binding. The Store handlers and the write gate read the column. The Helmsman reads it in the space context's `autonomy` section, whose guidance is `SPACE_AUTONOMY_MEANING` and `SPACE_STORE_UPDATES_MEANING`.

**Who sets it.** It is a space setting, and an admin of the space sets it as they set any other: the **Posture** and **Store updates** controls on **Settings → Autonomy** (the Write Policy page, which already read the autonomy for its tier defaults) write `PUT /v1/spaces/:spaceId/autonomy { "autonomyPolicy": { "autonomy": "full" } }`. The Helmsman sets it with `space.autonomy.update` when an admin tells it to in chat; the op writes only the space the conversation runs in, and only where the session's user is an admin of that space. A field named replaces its stored value and a field left out keeps it. Both paths write the row, move the space context generation and drop the Store hold marker.

_Rejected:_ a raise to `full` that needs the operator's whole message quoted verbatim, verified against the space's conversation record, with an ask rule of five steps, a spent record and a clock of raisings and lowerings. It shipped in #355 and lost the same night: the operator's own message of 2026-11-21 did not pass its rule, the Helmsman conversation that held it could not see the op, and the setting had no control in the product, so the only way to the posture the operator had asked for three times was an API call. The operator's word: "at most it could be a check box or a drop down option for posture". The hardening answered a prompt-injected Helmsman quoting an admin out of context; the admin check and the operator's own control answer it with no ceremony, because a Helmsman that writes `full` on its own reasoning is the same defect under either rule, and the operator sees the setting on the page.

_Rejected:_ writing `full` in the migration for spaces named Full Circle and Trading Joe in one tenant. It lost because every local-edition install shares the fixed tenant `00000000-0000-4000-8000-0000000ed1c0`. Any local install with a space of either name would stop asking for medium writes, comment merges and Store installs, unasked.

_Rejected:_ a global default of `full`, read for every space whose `autonomy_policy` is NULL. It lost because it changes the safety defaults of spaces that never chose: every space in every tenant and edition would stop asking for a medium-tier write.

_Rejected:_ one setting per surface, such as a merge flag, a Store flag and a push flag. Three flags drift apart, and a space choosing to be asked would need all three set.

_Rejected:_ rule prose in the Helmsman's prompt. Prompts drift across model versions, and CLAUDE.md puts a rule in the schema before the prompt.

_Rejected:_ storing the setting in `spaces.directives`. Directives steer the orchestrator and the model, and their writes go through the directives editor's snapshot check. A policy column follows the write policy's route and cache rule.

Under `ratify` the guidance is `SPACE_AUTONOMY_MEANING.ratify` alone, since the Store update setting applies nothing there. The Autonomy page shows each tier's default as `effectiveSpaceWritePolicy` composes it for the posture being chosen. The merge is a medium-tier write, so the stored write policy composes first and the autonomy sets only the default. `HostMergePostureSchema` and the machine page's merge line say so, and the line names a medium-tier override where one is stored. The machine page shows no merge line until it has read the autonomy and the write policy. A failed read shows an error, as on the Autonomy page. Both pages read the autonomy through `useApiQuery` under the key `['space', spaceId, 'autonomy']`.

_Rejected:_ the autonomy overriding the stored write policy. It lost because an explicit policy the operator set must not be silently reversed. A space whose write policy gates medium writes keeps that gate under `full`.

_Exit:_ `spaceAutonomy.test.ts` resolves the defaults to `ratify`, composes the write policy under both values, holds the stored value to its two fields, and keeps a field a write leaves out. `spaceLoader.test.ts` lets a medium write through under `full` and pauses it under `ratify` and under no stored setting. It keeps a stored write policy that gates low writes where the schema has no `autonomy_policy`. `migration239.test.ts` adds the column and writes no autonomy row in the local-edition tenant or any other. `spaceAutonomyUpdate.test.ts` raises and lowers the run's own space for an admin session, keeps the field a call leaves out, and refuses a session whose user is not an admin, a session with no user and an input that carries a directive. `computePolicyGuardRoute.test.ts` stores the `PUT` body as given, NULL for an empty one, and refuses a body with a field the setting does not have. `migration240.test.ts` grants the op's group. `spaceSettingsTabs.test.ts` names the tab Autonomy. On the live stack: an admin sets Full Circle and Trading Joe to full on **Settings → Autonomy**, and `GET /v1/spaces/:spaceId/autonomy` answers `{ "autonomyPolicy": { "autonomy": "full" } }` for each.

## Proof

The plan is proven in two parts.

- **In the checkout.** The tests each exit names pass, and `scripts/verify-commit.mjs` passes on the branch, once plainly and once under the `ts-source` condition. The type check, the linter, the formatter, the large-file check and the context-budget check pass.
- **On the live stack.** The three open live exits close the plan, each recorded here with its date.
  - D: Full Circle and Trading Joe answer `full` after a raise on a message the operator sent.
  - A: the bootstrap PR merges, and the next green `comment` pull request of Full Circle merges with no Action Center item.
  - B: Trading Joe's first run after the Plan 343 merge starts on the new bundle version with no click.

A failure of any one reopens its phase. A `ratify` space that is not asked as before reopens D.
