# Driving a change through the loop

A change to this repository can be built by the platform itself: Helmsman commissions the
installed coding agent on the connected checkout, Local Code Review reads the range, and
Local Publish commits, scans, pushes and opens the pull request. The operator merges — or, where the folder's merge posture is `when-green`, the PR Shepherd does, through the space's write approval. This
page is the protocol every session that drives work this way follows, so two of them can
run side by side without taking each other's work down. Plan 315 is where the loop was
built and where its gaps are logged; the gaps that still bind are listed at the end.

## The pieces

| Piece            | Where                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| Space            | Full Circle, `a28f0887-c84a-43ac-87e1-c984eae9d3b9`                                                         |
| Connected folder | binding `hb_aflow` = `~/localhd/aflow`, branch prefix `aflow/`                                              |
| Push posture     | `unless-unreviewed`: a clean scan plus a child review `approve` pushes without asking                       |
| Merge posture    | `never`, the default: the operator merges; `when-green` has the PR Shepherd merge on `approve` or `comment` |
| Folder checks    | `node scripts/verify-commit.mjs`, declared on `hb_aflow`; run by every publication first                    |
| Sandbox posture  | `open`, the default: commissions and checks run sandboxed, network open (below)                             |
| Commission       | the catalog's Commission Change, on `host.harness.run`, model `claude-opus-5-5`                             |
| Review           | the catalog's Local Code Review, over `origin/<base>..<sha>`, checked out at `<sha>`                        |
| Publication      | the catalog's Local Publish, by `patchRef`, onto `aflow/<branch>`                                           |
| Pull requests    | opened through the space's GitHub binding; merged by the operator, or by the shepherd under `when-green`    |
| Dev stack        | one, from `~/localhd/aflow-worktrees/live`, branch `live` = `main` plus branches under test                 |
| Driving client   | the `aflow-local` MCP server from `.mcp.json`, set up by `yarn mcp:setup`                                   |

One Helmsman conversation per stream of work. A second stream starts its own conversation
in the same space; it never posts into another stream's conversation and never cancels
another stream's runs.

## A round

A round starts from the stream's node in the space's plan (Plan 322). Every Helmsman turn
reads the open plan tree at the head of its attention block, so a new conversation told only
which stream to continue reads that node first, with `plan.node.get` — its goal and criteria,
what is linked to it, and the runs in flight for it and the nodes under it — and briefs the
commission from the node's goal and criteria, plus what the operator adds; the brief no
longer restates where the work stands. The round names its node: the commission is started
with `planNodeId` beside its inputs, and so is its publication. A run started that way shows
under its node in the attention block, the review a publication starts serves the same node,
and each links itself to the node as it ends, the publication with the pull request it
opened. The block is the conversation's: its own runs and their attention items sit under
their nodes, and the work of every other stream in the space is one line —
`other work in this space, another conversation's to act on: N runs, M items` — naming
nothing to call. The runs on that line are another live Helmsman conversation's, placed in
the plan or not, and every run under a root this conversation has not taken up; a
conversation that failed still owns its runs, since it can be retried, and only one that
succeeded or was cancelled gives them up. A run in no plan that no live conversation owns —
the operator's, started from the web UI or through `run_operation`, or one whose
conversation has ended — is listed in full after the tree for every conversation, with its
attention items. `workflow.run.list_attention` lists the same items the block shows: by
default only this conversation's, and another conversation's only with `scope: 'space'`,
each marked `own: false`. A conversation that has started nothing for the
plan sees every run in it on that line until it starts one; `plan.node.get` on its node is
where it finds its stream's work in flight. When the round ends, `plan.node.update` records where the node now stands in
its note, against the revision the conversation read: a node another conversation wrote
meanwhile is refused with its current state rather than overwritten, and a node is marked
`done` only with the outcome that met its criteria. What a round taught that the next round
should start knowing — a failure's real cause, a check that needs setup — is recorded with
`plan.node.learn` on the node (or on the stream's root, for the whole stream), citing the
runs it came from; `plan.node.get` returns it to every later conversation that opens that
node or one under it, and `supersedes` replaces one that turned out wrong. A step that
cannot start until another lands waits on it with `plan.node.depend` (`done`, `dropped` or
`closed`), against the waiting node's revision; an edge that would close a loop is refused,
and `plan.node.get` shows each dependency with whether it is met. The Local PR Shepherd reads
its pull request's node too: a run in flight serving it, whoever started it, holds a pass at
`wait`, as a publication or commission on the branch does. The operator reads the same tree on the
space's **Plan** page: a list of plans with each one's state (`GET /v1/spaces/:spaceId/plan`:
every root with its steps counted by column), and the chosen plan's board
(`GET …/plan/roots/:rootId`: every node with its counts, review rounds and newest pull
request, done nodes by day), linkable as `?plan=<rootId>&node=<nodeId>`; it opens a
node in the side rail (`GET …/plan/nodes/:nodeId`, its links paged) for its goal, outcome,
runs and findings, with no Helmsman turn needed to ask. The operator writes it from the rail
(`PATCH /v1/spaces/:spaceId/plan/nodes/:nodeId`): **Mark done** with an outcome, or
**Drop** a node and the branch under it, and on a `blocked` node **Approve** (or **Resume**,
for a stop) through its own write (`PATCH …/plan/nodes/:nodeId/open`), each through the
same engine and against the revision of the node the rail read and shows — its goal and criteria above the field — so a conversation and
the page cannot overwrite each other. Only a person signed in writes there or answers a
decision; an API key, the MCP server's included, is refused. A node of kind
`decide` is the operator's: it raises a **Decide** item in the Action Center, the answer is
its outcome as it is marked done, and no firing commissions it (`wait`, `awaiting_decision`).

1. **Brief Helmsman**, one message, numbered. Part 1 is the commission: a run of the
   catalog's Commission Change started with `wait: 'none'` and the node's `planNodeId`, so
   the conversation stays free and the commission's end wakes it with `patchRef`,
   `baseSha`, `merge`, `sessionRef` and `summary` — a title line under 72 characters and
   one paragraph the coding agent writes of its change, whatever the brief asks.
   Its inputs are the binding, the model, `base` (`origin/main` for new work; the branch's
   name for a fix appended to a branch — the local branch holding the earlier round's
   commit, whether that commit was pushed or kept local on `fix_before_merge` — with
   `mergeFrom: origin/main` where `main` has moved past it), and `task`: the findings or the slice to build, each with
   the file, the line where it is known, what is wrong and what right looks like, and the
   tests to add. `harness` is named only to choose a coding agent other than the
   machine's default (`aflow harness default <id>`). Its two hours, and the operation's several hundred turns on an agent that
   takes a turn budget, are sized for a slice; name `timeoutMs` or `maxTurns` only to
   change them. The browser is never named in a brief: a slice whose brief names a file
   under the folder's `uiPaths` by its path — or whose branch already changes one — takes
   the browser and the folder's preview by rule where the folder declares one, and the
   brief gains one standard paragraph sending the agent to `previewUrl`, the app as of its
   base; its own edits are seen by the review once its range is committed. Name the UI
   files a slice touches by path, and no dev-server URL. A UI file changed without the
   preview, a folder with none declared, or a browser the harness or the grant cannot give
   is named in the result's `uiNotSeen`, and holds nothing back.
   Several commissions may run at once, within the machine's limit (below).
   The checks the agent must run are named in the brief, because the folder's checks
   only run once the commission is published: `yarn test:file` on touched and added tests, `npx tsc -p` per touched
   workspace, the two guards `scripts/verify-commit.mjs` runs
   (`node --import tsx scripts/large-files/cli.ts check`,
   `node --conditions=ts-source --import tsx scripts/context-budget/cli.ts check`), `npx eslint` on touched sources, `npx prettier
--write` with the `--check` output in the result — all run before the commission returns,
   and what fails is fixed in the same session rather than found by a publication, which
   costs that publication and a round. The standing rules go in too: comments
   only for non-obvious whys, copy in the system's voice, no shims, nothing written under
   `.aflow/` but the result file, and the agent starts or stops no process. Part 2 is the
   publication, started once the commission's end has woken the conversation: by
   `patchRef`, `baseSha` the commission's, `mergeFrom` its `merge.from` where it merged,
   the commission's run id as `commission`, the branch — the repository and the base
   branch are the folder's own `origin` and default branch, so `owner`, `repo` and `base`
   are passed only to publish elsewhere — the findings of the review rounds before it as `findings` — each as the
   review named it, marked `open`, or `closed` with its `closure` and `reason` — and what the commissions reported they left
   undone or could not verify as `gaps`, started with `wait: 'none'` and the same
   `planNodeId`, and the run id reported back. The pull request's title and body are
   composed from the branch as a whole: the slice's title, the subject of its first commit,
   and a body of every commit's message, those findings with the publication's own review,
   the check's results and the gaps; a fix appended to the branch rewrites the body. A
   `title` or `summary` is passed only to say it in the operator's own words. The commit is
   made under the commission's `summary` — its title, a blank line, its paragraph — read
   from the run of the commission on that folder that reported the `patchRef`; a
   `commission` naming any other run is refused before anything is committed. Pass
   `commitMessage` only to say it otherwise. A `patch` handed over, or a merge alone, has
   no commission to take one from, and `workflow.run.start` refuses it without
   `commitMessage` before the run exists. A commission whose coding agent wrote no valid
   `summary` still returns its change, with `resultProblem` saying why; its publication
   then takes `commitMessage`.
   For a branch that already has a pull request, name its number for the 422.
2. **Read the review**: `workflow.run.detail` on the child review run gives the verdict and
   every finding with file and line. A review that failed and was retried in place counts by
   its final attempt: the publication records the review run's verdict as it stands once the
   push went or the branch stayed local, as `verdict`, and a `workflow.run.detail` read of the
   publication's `review-commit` task re-reads it from the review run, marked `fromRun`. A
   review that ended without a result — its run failed, or its harness wrote none — the
   publication runs once more itself, as its `retry-review` task, and follows that verdict;
   its `reviewRunId` names whichever review counts. The depth is `decide-review-depth`'s,
   by rules over what the commit changes. Whether the findings want a fix round the publication
   decides by the rounds rule, records, and gates its push on (Plan 315 D22).
   `rule-after-review` looks the case up in the rounds rule's table (`ROUNDS_RULE`,
   `@aflow/schemas`) over the round, the severest finding and the verdict, with no model
   asked. A blocker or a major is `fix_before_merge` at any round. Minors and nits alone
   are `publish_as_is` at any round, the slice's first publication included, under every
   verdict. An `approve` over nothing is `publish_as_is`. Only a case no row covers
   reaches `decide-after-review`, the space's decision model, and an answer below its bar
   holds the branch. `settle-after-review` records the decision. The round is the
   publication's `round` input, 1 by default, which you pass one higher on each
   publication of a fix round. The run's `afterReview` and its pull request record the decision, and
   `decide-push` follows it — `fix_before_merge` pushes nothing and completes the run,
   `publish_as_is` pushes on its own over minor findings and nits but pauses at
   `approve-push` over a blocker or a major. A review that could not finish never
   pauses: one that found nothing and did not approve, or one whose retry ended without a
   result too. The publication decides it itself, by
   `decide-incomplete-review`: `push` on the folder's passed checks where the failure lies
   outside the change, `fix` where it lies in the change, and `hold` where the evidence
   does not decide. Its `incompleteReview` and `incompleteReviewReason`, and the pull
   request's body, record the decision and why, and a pushed head merges only once CI
   passes. A review the platform refused still pauses: a start it refused, an edited copy
   of Local Code Review or a capability the run lacks among the reasons, or a review that
   stopped for what only an operator can supply. So does a review a person cancelled.
   Follow the decision; set it aside
   only on one of three authorities, passing `override` with its `by` and a reason to the
   next publication, which verifies it from what it reads itself:
   - `operator`, the operator's recorded word — taken only from the operator, as their
     approval at that publication's `approve-push`; a decline pushes nothing.
   - `hands_off_label`, the `hands-off` label a person put on the pull request — it must
     be present on the branch's open pull request into the base as GitHub returns it.
   - `shepherd_rule`, the shepherd's `when` rule for a spent attempt budget — the
     shepherd's own pinned handoff on that pull request, from the author it was pinned
     as, must hold that rule's decision, `abandon`.

   An override it cannot verify fails the run with nothing pushed. The fix
   round is the conversation's: on `fix_before_merge`,
   once the publication has ended, its output names the round as `fixRound` — `branch`,
   `headSha`, `baseMovedSince`, `reviewRunId`, `findings` and `commissionInputs`, the exact
   Commission Change inputs: `base` the branch's name, plus `mergeFrom: origin/<base>` where
   the base moved past it. Commission the fix with those, briefed from every finding of the
   review run, whole, with its evidence. The branch already holds the earlier round's
   commit — on `fix_before_merge` only in the folder, unpushed — so its name resolves to
   that commit, the commission starts there, and its `baseSha` is the branch's head and its
   patch only the fix. Never brief a fix round from the earlier commission's `baseSha` or
   from `origin/main`: a branch kept local is not on `origin`, so a checkout of `main`
   cannot reach it and the commission comes back with no files changed; and a patch made
   there is the whole diff again, which the publication's commit refuses on the branch's
   position. Then
   publish the branch again — `patchRef` and `baseSha` the fix commission's, so the patch
   lands on the branch's head as one more commit and nothing is reset — passing the run's
   `findings`, with those the fix closed marked `closed` and `closure: 'fixed'`, each with a
   `reason` naming the commit that fixed it. A finding the operator ruled out of scope, or a
   round recorded as out of scope, is marked `closure: 'out_of_scope'`, its `reason` naming
   whose ruling it is. That list is for the pull request's
   record and the next review's context: the latest review's open findings, then the earlier
   rounds' closed ones, bounded to fit the next publication's inputs, with `findingsLeftOut`
   counting what the bound left out. The bound drops `fixed` closures first, then rulings, then open ones, and
   it cuts a closed one's reason before its claim. The publication's review re-checks each `fixed`
   closure against the range. It raises one again, at its original severity, where the range
   still holds its defect, whatever its reason says, and the re-raised finding replaces the
   closure in what the publication hands on. An `out_of_scope` ruling holds across rounds: no
   review raises it again, and each pull request lists it under its own heading. A publication never starts a
   commission or another publication.

3. **The publication runs the folder's checks.** `hb_aflow` declares
   `node scripts/verify-commit.mjs` (`aflow harness checks hb_aflow -- node
scripts/verify-commit.mjs`), and Local Publish runs it after the commit and before the
   scan, the review and the push, in a detached checkout of the commit with the folder's
   dependencies copied in, under the folder's sandbox posture (below). The script reads what changed from
   `AFLOW_CHECK_BASE...AFLOW_CHECK_SHA` and runs, each step named as it starts
   (`building @aflow/schemas`) and ended in one line, stopping at the
   first failure: the two CI guards; a build of every package the touched workspaces
   or the workspaces reading a touched package reference or import, since a checkout builds
   nothing, every time — no build outlives the check that made it; `tsc -p` per touched
   workspace (and `web-product`'s `src/ui`); the touched tests through the test runner on the machine's cores over its heavy-job slots (`scripts/heavy-job-gate.mjs`), each test given 30 s unless it
   declares its own time (`scripts/check-tests.mjs`), reporting only failures and the
   summary, with every test of the touched workspaces and of each workspace that reads a
   touched package whose imports reach a touched file, so a contract change meets its
   consumers before the push — such a package built first, such an application's build
   reported skipped by name — the catalog guards when `platform-artifacts` is touched and never a `*.pg.test.ts`;
   for a touched file outside every workspace, which no test imports, the repository-shape
   guards under `packages/schemas/src/edition`, reported as run for that file by name, or
   in a repository without that directory one line saying it has none to run;
   on macOS, where the sandbox gives a test no loopback, less the tests tagged `listener`,
   each named as skipped with one line saying CI runs them, their count carried in the
   check's receipt; ESLint,
   errors only, on touched sources; and Prettier on every touched file. A test running a
   touched file by path imports nothing from it, so every `.mjs` or `.ts` test of those
   workspaces whose source names a touched file's repository path, whole
   (`scripts/verify-commit.mjs`, not `verify-commit`), in a string literal runs too, counted
   and named in the same line as the tests imports reach. The script names the step
   that failed in its report, and the check's summary carries it. A machine runs one check
   at a time (`maxConcurrentChecks` in its host policy, 1 unless the operator set another),
   beside its coding agents and outside their count. The script, every test-runner mode,
   `yarn typecheck` and `yarn build` also take one of the machine's heavy-job slots
   (`scripts/heavy-job-gate.mjs`, `HEAVY_JOB_SLOTS`, 2 by default), shared with every
   checkout and repository that keeps the same protocol in the same temp directory. A third
   job prints one `gate:` line naming the slots' owners and waits. The wait comes before
   any test starts, so no test's time limit counts it. The folder's `checksTimeoutMs`
   counts it, because it times the whole script. A run whose TMPDIR is a sandbox scratch
   directory of its own takes its slots there and is gated only against itself. A run lost only to running out of
   time — tests, hooks or the test run's own workers, a named test or not — is run again
   by the publication itself as `recheck-commit`, with no retry from the conversation. That
   second run first waits until the one-minute load average is below the core count, ten
   minutes at most, and records the wait as `quietWait`. A failure there is read on that
   task. Any other
   failure fails the publication at `checks-failed` with the end of what the checks printed
   and nothing pushed, which is the conversation's to take up: read whether the change or
   the machine failed, then commission the fix onto the branch or put the machine right.
   No decision is made on a failed check until its measurement has labelled cases (Plan 316
   §7). The review is handed the check that counts as `publicationCheck`, with the commit
   it cleared as `sha`. Where that is the commit the review stands on, `decide-checks` puts
   the result in its brief as data, and the review reports it as reused and runs no suite
   again. It may still run a narrower check of its own. A check of another commit, or a
   folder that declares none, leaves the review running its own checks. The pull request's CI remains the proof. By
   hand, from a checkout, it measures `HEAD` against `origin/main`.
4. **The operator merges** — or, under the merge posture `when-green` (`aflow harness merge-posture hb_aflow when-green`), the PR Shepherd merges by squash once the required checks pass on the head, the publication's review returned `approve` for that head, or `comment` where the space's autonomy is `full`, and no person requests changes (Plan 321 D6, Plan 345 A). A `request_changes` verdict holds the head for a fix round. The merge asks the operator only where the space's write policy, composed with its autonomy, gates it. A merge lands on the dev stack only when the stream that runs it
   merges `origin/main` into `live` (below).

Approvals are held until the verdict is in; an approval given early pushes a commit the
review may still send back.

## The resident

The space's Helmsman takes the next approved node without a person (Plan 331 P1). The
operator creates its schedule once, in one action: `agent.schedule.create` with `action:
'start_run'`, target `{ kind: 'platform-role', systemRole: 'cybernetic-helmsman' }`, cron
`*/15 * * * *` unless they name another, and `input` `planResidentScheduleInput()` from
`@aflow/schemas` — the wake message, naming no root, and `config.scheduleId` set to `{
$schedule: 'id' }`, so each wake knows its schedule. That config is what marks the
schedule as the space's resident; the message may be worded any way. Nothing creates it for
a space by itself. A wake's first call is `plan.node.next` with no `rootNodeId`: every open root in
the board's order — the operator's priority, so moving a plan up the board reprioritises the
resident — each decided as the stream below decides one, and the decisions that are not
`wait` answered finish-first (a merge to record, a commission to publish, a pull request to
read, a stop to write, a failed round to commission again, then new work), at most three a
wake. A wake whose decisions are all `wait` writes nothing and replies nothing. A
`publish` names a commission that completed with a change: the wake starts Local Publish
with that `commission` and the node's `planNodeId`, and the commit takes the commission's
summary. A wake renews its schedule near the firing cap, as the shepherd's pass does; a
paused schedule is not renewed, and pausing it pauses the resident — heartbeats and the
wakes below alike — leaving runs in flight to finish. Pause it with `PATCH
/v1/schedules/:id` `{ status: 'paused', why }`, which stamps who and why on it.

A heartbeat that meets the space's previous wake not yet ended is skipped and recorded on
the schedule (`metadata.overlap`), with no catch-up. Heartbeats and the event wakes below
take one atomic guard, keyed by the space rather than the schedule, so only one wake per
space is ever starting or running, and a wake that renews its schedule mid-run still holds
it and still answers the pending mark when it ends. Only the resident's schedule takes this
guard; every other agent schedule, the shepherd's included, fires on time whatever its last
run is doing. A run a wake started for a node ending, and a
person's write to a node from the plan page, wake the resident at once; while a wake is in
flight they set the space's pending mark instead, and that wake starts exactly one more
when it ends, which reads the board and so sees every event the mark stood for. A node is
done on its merge: `record_merge` judges it with the merged change from GitHub, the next
commission is based on `origin/<base>`, and the connected folder is never asked for the
merge. A node whose runs cost its spend ceiling ($50 by default, counted since a person last
opened it) is stopped `blocked` with the spend and its runs in its note. On the plan page
a `blocked` node offers **Approve** — **Resume** where a stop blocked it — which is the open
write (`PATCH /v1/spaces/:spaceId/plan/nodes/:nodeId/open`, a person's only, against the
revision the rail read): the node goes `active`, the reason given heads its note, and the
resident takes it in its place. `GET /v1/spaces/:spaceId/plan/loop` reads, for a window,
the operator's actions per merged pull request, each node's idle time before its first
commission, and each node's cost with the wakes beside it.

## A stream that continues itself

A stream can wake itself (Plan 322 P2b), and `plan.node.next` with a `rootNodeId` decides
that one stream. Its schedule is a recurring `agent.schedule.create`
with `action: 'start_run'`, target `{ kind: 'platform-role', systemRole:
'cybernetic-helmsman' }` and the operator's `cron`, whose `input` is
`planStreamScheduleInput(rootNodeId, attempts)` from `@aflow/schemas`: one message naming the
stream's root node and its attempt budget, and nothing else. The interval and the stream are
the operator's knobs, set when the schedule is created and changed on it; the plan picks no
default for either. `maxFirings` is at most 50, and the operator renews the schedule.
Each stream's schedule carries a distinct `name`, the stream's own name. A create with the
same creator, target, name and kind replaces the active pending schedule, so two streams under one
name leave only the second waking.

Each firing is a Helmsman run whose first call is `plan.node.next` (discoverable, not pinned).
It walks from the root, by position, into the first open child and on, stopping at a node with
no open child or at the first node that is not `active`, and decides by rule from that node's
records — its runs (`workflow_runs.plan_node_id`, whoever drove them), its links, the space's
pending pauses in `attention_items`, and its newest pull request as GitHub answers it, which
the decision asks the firing to read (`read_pull_request`) and pass back:

- `record_merge` — the pull request merged, no commission of the node started since, none
  of its runs is in flight, and the node holds no `merge` link to it. The
  firing judges the node against its criteria: met, `done` with the pull request and merge
  commit in its outcome; not met, it stays `active` with `noteHead` opening its note. It then
  writes the decision's `link` with `plan.node.link`, the record that the merge was judged, and
  asks again, and the stream moves on. A write refused on the revision ends the firing as
  `wait`.
- `wait` — the node is `blocked`; it is a `decide` node, whose answer is the operator's
  (`awaiting_decision`); another firing claimed the same state for a `continue`
  (`claimed`); a run of it or of any node under it is in flight, or paused in the attention
  items; its pull request is open; a read failed — including a read of the nodes under it
  that stopped at its bound, which cannot show nothing runs below; a node the operator sent
  back still opens with their `Revise: ` line after a rewrite, or a wake was already asked
  to rewrite it at the revision it stands at (`revise_unanswered`); or its
  state is one no rule names.
- `stop` — its pull request was closed unmerged after its last write, its runs cost its
  spend ceiling, its push was declined, or more of its commissions ended without a pull
  request since its last write than `attempts` allows. The decision carries the `plan.node.update` that marks it `blocked` with
  why; the walk then holds the stream there until a person moves the node on.
- `publish` — its last commission completed with a change and nothing has published it:
  start Local Publish with the decision's `commission` and its `planNodeId`. A commission
  that made no change is a `stop`.
- `continue` — no commission since its last write, or its last round failed, was cancelled,
  or ended at `fix_before_merge`, within the budget: commission it with its `planNodeId`,
  based on `origin/<base>` (a fix round on its branch), briefed from its goal and criteria
  and, on a retry, from the run the decision names.

A person's write to a node starts its attempt count afresh.

## What a commission runs under

A commission, a review and the folder's checks run inside the machine's sandbox under the
folder's sandbox posture (Plan 315 D19), which `host.binding.inspect` shows. The posture is
what the network is. `open`, the default, is the sandbox the operator's own coding tool runs
under with every domain allowed — Claude Code's: every host but this machine, so the agent's
own search and fetch, Corepack, `yarn` and the registry work — Yarn through the sandbox's
proxy, which a `.yarnrc.yml` in each job's home names for it, since Yarn reads no
`HTTP_PROXY`. `confined` is the
workspace-write default of the other — Codex CLI's: the network off, a coding agent reaching
only the hosts it was allowed (`aflow harness allow`) and the checks none. Loopback to the
machine is never a job's under either: no list of ports could keep the stack's Redis, its MCP
server or the admin tools `yarn infra:tools` publishes out of reach, so none is kept. A job's
loopback is its own on Linux and absent on macOS, so a test that serves itself passes under
the check on Linux and cannot listen on macOS, where the check leaves it out (above). Under
both, each job writes a temporary directory of its own, where a shell records its working
directory after every command, and not the system's `/tmp`, where other jobs' checkouts
live; it writes its checkout and nothing of the folder or its `.git`, and cannot read or
write `~/.aflow/`, where the policy every gate reads, the pairing credential and the stack's
Redis password live. A
change to `.mcp.json` is made by hand, because the sandbox refuses the coding agent writes to
agent-configuration files in its checkout (F104). The executor's boot log
says whether a shell command and `yarn --version` work under `open` on this machine, and
whether a listener on the machine's loopback stays out of reach.
Choose on the machine with `aflow harness sandbox <folder> open|confined`; `hb_aflow` chose
none, so it takes the default, `open`. A push takes a check receipt only from checks run under the
folder's posture as it pushes, so a commit checked before the posture changed is checked again.

**How a folder is shown — declared once, used by the loop by rule (Plan 320 P6).** A person declares, once per connected folder, how its change is seen working:
`aflow folder <bindingId> preview --command … [--port …] [--ready …] [--ready-within …] [--ui …]` on the
machine, or the folder's preview on the machine page — the command that serves it, run in
the checkout (`yarn dev --port {port}`, or whatever that folder's project runs), the port
if it must be fixed (a fixed port serves one run at a time; left out, each run takes a free
one), the path that answers once it is up, and the files that count as its UI. No operation
sets it, and a port this stack serves on is refused. Declaring it starts nothing; a harness
run asking for `preview: true` has the executor start it in a snapshot of that run's checkout
— its commit, copied before the agent starts, so nothing the agent writes is run or shown
at `previewUrl`, and a change is seen working in its review's preview — open it
in that run's browser alone and stop it at the run's end (P6.b), and a run whose fixed port
another run holds is refused — start it again once that run ends. The skills ask for
it by rule (P6.c), so the loop is standardized:
a commission whose brief or branch names those files, and a review whose range touches
them, takes the ephemeral browser and the preview without being asked — neither the brief,
the Helmsman nor a review's `focus` adds one — the executor starts
the preview from a snapshot of that run's checkout and stops it at the run's end, and the
agent opens it. The snapshot is the commit the run started from, so a review sees the range
working, while a commission's preview shows its base: its own edits are seen by the review.
The preview runs unconfined, through the executor's supervised service, with the operator's
reach — a deliberate step beyond the checks' sandbox, which has no operator folder, no `.git`,
no `~/.aflow` and no loopback. The operator ruled it so (Plan 320 F49): the folder's sandbox
cannot listen on loopback on macOS, so a confined preview could not serve, and the loop's agents
already act with the operator's own posture — their git pushes, their folder, their machine — so
a stricter preview posture would only add friction to a review step that does not need it. A
review's preview therefore runs the committed range as the operator. No preview ever runs in the
agent's live checkout, executing files while the agent writes them; that stays rejected, and no
agent sees its own uncommitted edits through a preview.
A commission's trigger is best-effort — its change does not exist until it has run — so one
that changes those files unasked names each in its result's `uiNotSeen` and
`uiFilesNotSeen` ("UI change not seen in a browser by the commission"); the review's, over
the range, cannot miss them, and its screenshots are the ones the pull request links. A
folder with no declaration is not skipped in silence: the commission's result and the
review's say "UI change not seen in a browser: the folder declares no preview" with the
`aflow folder <bindingId> preview` command that declares one; a harness that takes no
browser says "browser unavailable on harness <id>", and a space whose grant lacks
`browser.page:write` says that, each the same way — the run goes on without a browser
rather than being refused. The review also ends its `findings` with the same line as a
finding of its own kind, `needs_setup`, severity `minor`: the publication's rounds rule
never takes a fix round for it and hands it on to none, a fix round started by another
finding is briefed from the review run without it, and the pull request's body says,
under its review, that the range is **Not seen in a browser** and why. None of these holds
back a push. The same step takes any port this stack serves
on off the Claude Code harness's browser ports: `aflow harness browser-ports claude <port> …`
sets the list to the ports that stay. The one to look for is this stack's web app, `3001`
by default, serving `main`: a coding agent sent there looks at the wrong code, so such a
port can no longer be declared and is refused at every connection while the file still
lists it.

## Sharing the machine

- **One stack.** The dev stack belongs to the stream that started it. No other stream runs
  `yarn start`, `yarn dev:*` or a host executor: two stacks on one Redis share consumer
  groups and run each other's work, and a second host executor takes the lane.
- **A merge into `live` restarts executors.** The host executor drains (Plan 315 D17): the
  stack's watcher sends it SIGUSR2, and it claims nothing new and restarts once its harness
  runs, checks and reviews have ended or their own timeouts have passed, so a merge waits
  for the steps in flight. It does not wait for a session between its turns: the restart
  discards every kept session's checkout, and with it whatever the coding agent left
  uncommitted, so a stream continuing a session (`continueFrom`) does not merge until that
  commission has published. Stopping the stack does not drain: SIGTERM
  and SIGINT end every harness run and discard every checkout at once, because whatever
  sends them kills soon after. So stop the stack only when no commission is in flight. A
  second SIGUSR2, or a SIGTERM during the drain, also ends everything at once. The other
  executors restart straight away, so merge only when no Helmsman turn is in flight. A stream that needs its branch
  on the stack asks the stream that runs it; that stream merges, runs `yarn db:migrate`
  when a migration arrived, rebuilds the `dist`s the web app reads, and updates the
  installed bundles through the Store when a catalog version moved.
- **A publication outlives a moved `main` and a restart** (Plan 315 F113, F117). Where
  `origin/main` moved on, or the host executor restarted, between a publication's scan and
  its push, the push scans the range it sends itself and goes ahead. Where `main` moved
  and merges into the commit without conflict, the push merges it, `--no-ff` under the
  operator's commit identity, and pushes the merge on the commit's check receipt
  (Plan 339 D3). The scan reads what the branch adds, not the lines `main` gained. The
  folder's branch then moves to the merge. Its output records the merge as `baseMerge`. Where the move conflicts
  with the commit, it is refused naming the merge round and the conflicting files. Checks do not survive a
  restart, so `hb_aflow`'s push after one is refused for its check receipt. A refused push
  leaves its reviewed commit on the branch, and Local Publish publishes it as it stands:
  the branch, its head as `baseSha`, and no patch, `mergeFrom` or `commitMessage` — never
  the patch again, which the branch already holds and its commit refuses.
- **Commissions can overlap**; each runs in its own detached checkout. The machine runs
  two coding agents at once unless `aflow harness concurrency <n>` says otherwise, and a
  review is a coding agent too; a commission or review past that waits for one to end,
  and its time counts from when it starts, so nothing needs holding back by hand.
- **Sleep** (Plan 315 D21). While it has work, and for thirty seconds after its last step ends, the host executor holds the machine awake on power (`aflow harness keep-awake on-ac|never|always`), and work dispatched while
  an executor is asleep or restarting waits up to ten minutes for it rather than failing.
- **Branch names carry the stream** (`aflow/320-…`, `aflow/publish-…`), and migration
  numbers are taken from `origin/main` at commission time, never from a branch.
- **CI minutes are billed.** Nothing is pushed to an open pull request outside the
  loop without the operator's word, and a fix to a pull request is one round appended
  onto its branch rather than a new pull request.
- **The shepherd tends the loop's pull requests** (Plan 321): a pass of Local PR Shepherd
  fixes a red check on a pull request Local Publish opened and publishes the fix through
  Local Publish. A stream that wants its branch left alone — a person working on it, a
  fix in hand — labels its pull request `hands-off`; the shepherd then writes nothing on
  it. A publication or commission in flight on the branch, whoever started it, holds it
  back too. The pull request's owner moves it on its events (Plan 339 D4). The owner is the
  Helmsman conversation that started the publication that opened it. A pull request has one
  owner: a later publication by another conversation takes it over only where the owner has
  ended or failed, so a conversation a hand-over started hears the next event once it
  publishes the branch. The platform holds a
  wait on `pull_request.changed` for that conversation and renews it after each delivery.
  Each event wakes the owner, which runs a pass aimed at the pull request. A case the pass
  cannot act on is not handed to a new conversation while the owner has neither ended nor
  failed, since two publications on one branch refuse each other. A failed owner holds the
  branch for nobody: the sweep tends its pull request and a pass hands its cases over. An
  owner that has ended is forgotten. The
  schedule (the Local PR Shepherd agent, `0 * * * *` by default) is the fallback sweep for
  the pull requests no conversation holds. A firing starts nothing while no loop pull
  request is open, or while each open one is held by its owner or by a waiter whose window
  closes before the next firing (D5). A firing that starts tends the next of the loop's pull
  requests in turn, and two passes on one meet at its branch's lease. The schedule renews itself: created with input
  `{ input: 'tend', config: { scheduleId: { $schedule: 'id' } } }`, each pass is handed
  the schedule that started it, and a pass within `SCHEDULE_RENEWAL_WINDOW` (5) firings of
  its `maxFirings` creates the successor (`agent.schedule.create` with `renews`), which
  takes over. A schedule has one successor, a paused one is not renewed, and the chain
  ends at its `expiresAt`. Once a pull request's attempt budget is spent and CI fails again,
  the shepherd stops on its head: the handoff comment says why, and one Action Center
  item asks for a person — answering it changes nothing; a push to the branch is what the
  shepherd reads again.

## Watching

- Session state: `docker exec aflow-redis redis-cli -a "$(grep AFLOW_DEV_REDIS_PASSWORD ~/.aflow/stack.env | cut -d= -f2)" --no-auth-warning HMGET
aflow:session:<tenant>:<sessionId>:state status waitingOnWorkflowRunId` — `PAUSED` with
  no run id is Helmsman free for the next message.
- Runs: `workflow_runs.run_id` (not `id`) in the tenant schema, and `workflow_run_tasks`
  by that `run_id`.
- A publication's `review-commit` task names the child run; `approve-push` skipped with the
  `anyOf` clause evaluated false is the autonomous push.

## What still binds (Plan 315 §6)

- **F57** — the MCP `start_session` call does not return for a conversation that pauses
  twice; the watch above is the way to read it.
- **F59** — a publication a newer one supersedes keeps its approval live; cancel it by
  hand before the next round, and say so in the brief.
- **F65** — a publication appended onto a branch with a pull request pushes and then fails
  on the 422; the push is done and the failure is the step after it.
- **F66** — nothing merges `origin/main` into an appended branch; a branch `main` moved
  past meets its conflicts at GitHub and the merge is made by hand.
