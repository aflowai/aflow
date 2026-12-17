# Harness integration bridge (Gap A)

**Status:** design, approved and partly built. The operator approved it on 2026-12-07 ("drive it without me so we get a real trader"), and it merged as PR #421. Slice 1, the read call on the session path, is built. Slice 2, the write through the write gate an agent's write passes, is built. §13 says what each holds and where it departs from the text. The live paper order of §9 Path A runs after slice 2 merges. The write-approval wait (§5), MCP integrations, operations, the workflow path and Codex stay unbuilt.

**Builds on:** Plan 328 D1 to D5 (the `aflow` relay, the step token, child steps, the surface, tools derived from a registry). Plan 328 is itself a design, and slice 1 of this one is the first of its P1 work. This document answers two of its open questions, `integrations` and write approvals (Plan 328 §6). It replaces one of its decisions. Plan 328 P2 refused a relayed write that would ask for approval, and this design lets the write wait for the answer. With the operator's approval, that replacement and the amendment of Plan 328 D2 (§3.5) are decided.

**Reads with:** `docs/dev/integrations-and-capabilities.md` (grants, discovery, write-risk tiers), Plan 253 as `CLAUDE.md` states it (write approvals), Plan 320 D7 and D11 (the browser approval and the browser relay).

## 1. Problem

A harness run executes on the operator's machine, in a private clone of a connected folder. It has files, a shell and the folder's own MCP servers. It cannot reach the platform's API bindings, and it must not hold their credentials.

The Trading Joe space shows the cost. Its order, account and market-data endpoints are bound in the space (`alpacaThesisTrading.ts:583-667`). Every trading decision is one `glm-flash` `ai.agent.turn` of 6 to 28 seconds, because only an agent turn can call those bindings. A harness could hold the whole decision in one run, with the strategy files beside it. It cannot place the order.

The Plan 322 note names the next candidate: a Runner op surface for the harness, such as an MCP bridge to the run's granted operations. This document designs that bridge for bound integrations.

**Wanted behaviour.** A harness run granted the Alpaca bindings places an order through a call the platform resolves. The call gets the write approval and the audit trail an agent turn's call gets. No credential reaches the clone.

## 2. Invariants the design keeps

1. **Credentials stay on the platform in every path.** Only the API executor and the MCP executor read a binding's credential. Nothing this design adds carries one to the host lane, the relay, the clone or the harness's output. This holds under every sandbox posture, Plan 328's proposed `trusted` included, because no path puts the credential on the machine at all.
2. **Every call is a step the orchestrator scheduled.** A bridge call becomes an ordinary `api.http.call` (or `mcp.tool.call`) child step. It passes the gates an agent's tool step passes, in the same code.
3. **The approval grant is minted only at the authenticated resolve boundary.** Nothing on the host lane, and nothing the harness sends, can approve a write (Plan 253).
4. **The write-risk tier is never shown to the harness.** The tier lives in the executor plane, as it does for agents (`docs/dev/integrations-and-capabilities.md`, "Write-action safety").
5. **Grant enforcement never pauses a run.** A refused call fails that call. Only the API executor's write gate, after the body is resolved, can ask an operator (`runAccessGrant.ts:119-133`).

## 3. Mechanism

### 3.1 Overview

```
harness (in sandbox)            host executor (outside sandbox)      orchestrator                      API executor
────────────────────            ───────────────────────────────      ────────────                      ────────────
tools/list ─► relay `aflow`
              (answers from
              tools.json)
tools/call ─► relay ─ FIFO ───► bound the line, map tool → target
                                hold the step token
                                XADD harness_bridge_call ──────────► verify token, step live
                                                                     surface, arguments, budget
                                                                     lower to api.http.call child
                                                                     scheduleStep (grant, dry run) ──► resolve binding + credential
                                                                                                       validate body
                                                                                                       write gate (tier × policy)
                                                                                                       send, or PAUSE for approval
                                                                     child result ◄─────────────────── result
                                                                     write call record (durable)
                                ◄── PUBLISH wake (aflow:pubsub) ──── publish wake
                                read call record
tools/call answer ◄─ relay ◄────┘
```

The transport, the token and the child step are Plan 328 D1, D2 and D3 as written. Gap A adds four things: integrations on the surface (§3.2), a manifest the host reads (§3.3), a durable call record (§3.5) and a pending answer for a call that waits on an operator (§3.6).

### 3.2 Granting: what the run may call

The run's grant is a `TaskCapabilityGrant` (`packages/schemas/src/cybernetic/context.ts:92-112`). Plan 328 D4 uses its `operations`. Gap A uses its `integrations`, the same `IntegrationCapabilityGrant` entries an agent task carries (`context.ts:73-88`): a `binding`, a `sourceKind`, an `integrationId` and `toolNames`.

It reaches the run on one of two roads:

- **A skill's harness task** declares `context.capabilities` as an agent task does. Trading Joe's `execute-orders` task already declares the order grant this way for its agent (`dailyTradingCycle.ts:929-971`).
- **A direct call** passes `capabilities` on `host.harness.run`. The field is new on `HostHarnessRunInputObjectSchema` (`packages/schemas/src/operations/host.ts:934`) and is parsed by `TaskCapabilityGrantSchema`, as Plan 328 D4 already proposes.

Absent, the surface is empty and the run gets no `aflow` server. Nothing changes from today.

**The surface never exceeds the caller's own reach.** At scheduling, beside `decideHarnessBrowserGating` (`apps/aflow-orchestrator/src/services/gates/decideStepGating.ts:128-145`), a new `decideHarnessBridgeGating` judges each integration grant. It refuses the whole run, before any checkout, when one rule fails:

| Rule                                                                                                     | Where the rule already lives                                                                                                |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The binding exists, is enabled, and is scoped to the run's space                                         | `turnToolSurface.ts:337-369`, the readiness filter an agent's grant tools pass                                              |
| The endpoint or tool is named, or `allTools` is set where the grant allows it                            | `apiToolMapper.ts:39-49`                                                                                                    |
| On a direct call, the calling agent's discovery scope covers the integration                             | `buildIntegrationScopeFilter` (`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/integrationScope.ts:4`)    |
| The flow's `harnessIntegrations` names the tool. An agent's run needs it only when the flow declares one | `checkHarnessDeclaration` (`apps/aflow-orchestrator/src/services/gates/harnessBridgeGating.ts`)                             |
| The run's `RunAccessGrant` covers `api.http:write` (or `mcp.tool:write`)                                 | `enforceGrant` (`packages/schemas/src/runtime/runAccessGrant.ts:149`)                                                       |
| `grantKind` is `endpoint_tools`. A `direct_url` grant is refused                                         | `context.ts:51-58`. A direct-URL call is never write-gated (`writeApprovalGate.ts:54-56`), so the bridge does not carry one |

A refusal is a non-retryable `permission` error naming the grant and the rule, as `decideHarnessBrowserGating` words its own.

**A run no agent called is held to its flow's declaration.** A schedule or a deterministic flow step starts such a run, and no discovery scope exists for it. The agent definition's `harnessIntegrations` names each API it may grant, with an optional binding and optional `toolNames`. The gate admits a grant only for a tool that list names, and it refuses a flow that declares none.

**The gate reads the caller from what scheduled the step, never from a missing tag.** `harnessRunCaller` (`harnessBridgeGating.ts`) tells three callers apart:

- A step with no `parent:` tag and no parent execution is the flow's own step. The flow's declaration bounds it.
- An agent called the run when the step carries the agent's `parent:` tag. It also called the run when an `ai.agent.turn` execution scheduled it, as when the agent calls a static graph step as a tool. That agent's discovery scope bounds the run. A declaration, when the flow has one, narrows it further and never widens it.
- A step an `agent.control.run_step` created is judged by whatever scheduled that run_step. Its `parent:` tag names the run_step, which is no agent, so the tag does not decide the caller. `readHarnessRunParent` reads the run_step's execution from the child's `_routing:` tag, then reads what scheduled the run_step. A run_step the flow runs itself is the flow's own step. That covers the `mcp-runner` role that `run_operation` or a schedule starts to run one operation, and any authored run_step the flow reaches. A run_step an agent turn scheduled, a lowered tool call included, is that agent's call, and that agent's own scope is read.
- Any other parent execution, or one whose step state cannot be read, is refused. A child that carries an agent's `_toolCallId:` but resolves to no agent turn is refused too.

**Decision: a run_step child takes the run_step's caller.** Before this rule, a harness run from a flow's own run_step read as an agent's call. It was then refused with "the calling agent cannot reach itself (out_of_scope: no discovery scope configured)", because no agent turn had written a scope. A schedule that started the run, or a deterministic flow step, could grant nothing, whatever the agent definition declared. The declaration is static and reviewed with the agent definition, so the gate now holds such a run to it. A run may grant only what `harnessIntegrations` names. A refusal reads `the flow cannot grant (out_of_scope: …)` and names the API, binding or tool the declaration lacks. Where the agent definition declares other integrations, the refusal also names the declaration to add. That remedy admits the whole grant the refused tool belongs to. It is an entry for the grant's binding that lists every tool the grant names, or an entry with no `toolNames` where the grant sets `allTools`. Where an entry on the grant's binding exists, the remedy names every tool the grant names that the entries do not list, to add to that entry. Where the grant sets `allTools`, it says to drop `toolNames` from that entry instead. Where the only entries have no `bindingId`, it names a new entry for the grant's binding. That entry lists every tool the grant names, or has no `toolNames` where the grant sets `allTools`. Widening an entry with no binding would admit every binding of the API, so no remedy widens past the grant's binding. A run an agent called gets the same remedy, after a sentence saying the agent can reach the tool and only the declaration lacks it. An agent definition with no declaration still grants nothing. A run no agent called keeps its refusal's words, "Name it there", only where the agent definition declares no integrations. Where it declares some, that refusal names the entry to add instead. An agent's own run_step stays bound by that agent's scope, and the declaration never widens it.

`scheduleStep` reads the parent execution with `readHarnessRunParent`. A retry reads it from the timer's `parentStepExecutionId`, and reads a run_step child through the `_routing:` tag the timer keeps. A step that opens the flow has no parent, so `startRun` judges it as the flow's own run.

**The gate judges the resolved input, at dispatch.** A flow step names its `capabilities` in its config, so only the resolved input carries them. `bridgeHarnessStepAtDispatch` (`harnessBridge/dispatch.ts`) judges that input and binds the admitted surface. The start step in `startRun`, a step in `scheduleStep` and a timer each dispatch through it. A refusal fails the step `GRANT_DENIED` with the gate's reason, and no job is sent. A judgment or a bind that throws is a refusal too, because the step's state is committed by then. Without it the run would wait on a job that never left. `flowStepHarnessBridge.test.ts` runs a flow step from the gate decision to the job the host receives.

The judged surface is recorded under the harness step's id when the step is dispatched (Plan 328 D3). Every later call is checked against that record, never against the input again.

### 3.3 Discovery: the manifest and `tools/list`

At dispatch the orchestrator derives a **manifest** from the recorded surface and stores it as a payload. Its ref travels on the job message. The host lane may read payloads already (`redisAcl.ts:159`).

The manifest is derived, never written by hand:

- An API tool's input schema and description come from `mapGrantedEndpointsToToolSpecs` (`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/apiToolMapper.ts:33-79`) and `deriveEndpointToolSchema` (`packages/schemas/src/runtime/integrationToolSpecs.ts:65`). These build an agent's grant tools today (`turnToolSurface.ts:403-408`).
- An MCP tool's schema is the binding's cached tool schema, as `catalog.tool.search` serves it.

One manifest entry is:

```json
{
  "name": "alpaca-paper-orders-write__post_orders",
  "target": "api:alpaca-paper-orders-write-default/post_orders",
  "description": "Submit one order. … An operator may be asked to approve this call before it runs.",
  "inputSchema": { "type": "object", "properties": { "body": { "…": "…" } }, "required": ["body"] }
}
```

- `name` is MCP-legal (`[A-Za-z0-9_-]`, at most 64 characters). It is the agent's `callName` (`apiToolMapper.ts:55`) with `.` written as `__`. A name that collides or runs long takes a short hash of `target` as its suffix.
- `target` is the agent's `toolId` form, `api:<bindingId>/<endpointId>` (`apiToolMapper.ts:52`), or `mcp:<bindingId>/<toolName>`. It is the key the orchestrator checks. It is not secret.
- The description of every endpoint whose method is not GET or HEAD carries one sentence: an operator may be asked to approve the call. It is said of every write, so it reveals no tier.

The manifest holds no base URL, no credential key, no tier and no binding auth.

The host executor writes the manifest into the run's scratch as the relay's `tools.json`, as the browser relay's tool list is written (`apps/aflow-executor-host/src/browser/harnessBrowser.ts:316-318`). It adds one fixed tool, `aflow_call_wait` (§3.6). The relay answers `tools/list` from that file (`apps/aflow-executor-host/src/browser/harnessRelay.mjs:100-103`). That is how the harness discovers what its run was granted: its own MCP client lists the `aflow` server's tools, and its model sees them as `mcp__aflow__<name>`.

A guard test holds that the manifest for a surface equals what the two derivation functions produce for it. It is Plan 328 D5's guard, extended to integrations.

### 3.4 Calling: the path of one call

1. **Harness → relay.** The harness sends `tools/call`. The relay refuses a name its tool list lacks (`harnessRelay.mjs:104-115`). It numbers the call and writes one line, `{ id, tool, arguments }`, to its request pipe (`harnessRelay.mjs:120-124`).
2. **Relay → host executor.** The executor reads the line under the browser relay's bounds: `MAX_REQUEST_LINE_BYTES`, `MAX_CALLS_IN_FLIGHT_PER_TURN` and `MAX_CALLS_WAITING_PER_TURN` (`harnessBrowser.ts:77-84`, `:624-659`). The request pipe is writable from inside the sandbox, so every line is untrusted. The executor maps `tool` to `target` through its manifest and refuses an unknown name locally.
3. **Host executor → orchestrator.** The executor mints a `callId` and writes a `harness_bridge_call` message to its shard's results stream, the road Plan 328 D2 names (`redisAcl.ts:101`). The message carries the tenant, the run (`sessionId` or `workflowExecution`), the harness step's execution id, the `callId`, the step token, the `target` and an `argumentsRef`. The executor holds the token and never writes it into the sandbox (Plan 328 D2).
4. **Orchestrator: verify.** `ResultConsumer` routes the message kind before its step-result branches (`apps/aflow-orchestrator/src/services/ResultConsumer.ts:229-326`). A new `handleHarnessBridgeCall` checks, in this order:
   - The token's hash matches a live binding for that harness step, and the step is non-terminal (Plan 328 D2).
   - The `callId` is new for this step. The child's idempotency key is `bridge:<harnessStepExecutionId>:<callId>`, so a redelivered message schedules nothing twice.
   - The run's bridge budget is not spent (§7, "A harness that loops").
   - `target` is on the recorded surface. Otherwise the call is refused `TOOL_NOT_ON_SURFACE` with Plan 328 D3's teaching text.
   - The arguments validate against the manifest entry's `inputSchema`, as `validateToolArgs` validates an agent's promoted tool (Plan 210).
5. **Orchestrator: lower.** The call is lowered to the child step an agent's integration tool becomes. That lowering is extracted from `applyAgentDecision.ts:1444-1561` (API) and `:1562-1600` (MCP) into one shared `lowerIntegrationToolCall`, which both callers use. The bridge's step definition differs from an agent's in three ways:
   - Its tags carry `harness_bridge`, `parent:<harnessStepId>` and `_bridgeCallId:<callId>` beside the existing `_toolId`, `_apiId`, `_endpointId` and `_bindingId`.
   - `onSuccess.next` and `onFailure.next` are empty, so its result schedules no agent turn.
   - `parentStepExecutionId` is the harness step's execution id.
6. **Orchestrator: schedule.** The child goes through `scheduleStep` unchanged (`apps/aflow-orchestrator/src/services/SessionOrchestrator/scheduling/scheduleStep.ts`): grant renewal and `decideStepGating` (`:142-197`), the refusal path (`:238-330`), the dry-run hold (`:671-695`) and dispatch (`:758-783`). `callerKindFromStep` reads the `parent:` tag as `'agent'` (`decideStepGating.ts:40-43`), so an `opTaskOnly` binding refuses the call as it refuses an agent.
7. **API executor.** Nothing changes. `ApiCallHandler` resolves the binding and its credential from the space's credential store. It validates the body (`ApiCallHandler.ts:227-230`), holds it in a dry run (`:244-252`), gates it (`:265`), and sends it or pauses for approval (`:324-326`).
8. **Answer.** The child's terminal result takes the bridge branch Plan 328 D3 adds to `applyStepSucceeded` (`apps/aflow-orchestrator/src/services/SessionOrchestrator/handlers/applyStepSucceeded.ts:125`) and to the failure handler. The branch writes the call record (§3.5) and publishes a wake. It resumes no agent turn and does not wake the harness step.

### 3.5 Answers: the call record

Plan 328 D2 returns each answer on `aflow:pubsub:*` alone. A call that waits minutes for an operator needs an answer that survives a dropped subscription or an executor restart. So the orchestrator also writes a **call record**:

```
aflow:harness-bridge:call:<tenantId>:<harnessStepExecutionId>:<callId>
  status                accepted | refused | running | awaiting_operator | succeeded | failed | cancelled
  childStepExecutionId
  actionCenterItemId    while awaiting_operator
  asked                 { endpoint, method, host } while awaiting_operator, with no tier
  outputRef | error
  updatedAt
```

The orchestrator is its only writer. The host identity gains one read-only key family, `%R~aflow:harness-bridge:*`, on the precedent of `%R~aflow:write-approval:*` (`packages/server-runtime/src/bootstrap/redisAcl.ts:160-163`). This amends Plan 328 D2's "the ACL gains nothing" by one read-only pattern, as the operator approved, and slice 1 builds it. The host can read an answer and cannot write one, so a stolen host credential cannot forge an answer for a harness.

The wake is published on `aflow:pubsub:harness-bridge:<harnessStepExecutionId>`, inside the channel grant the host already holds (`redisAcl.ts:181-185`). The executor treats the wake as a hint and the record as the answer. It also re-reads the records of its pending calls every few seconds, so a lost wake delays an answer and never loses it.

A harness step's records are deleted when the step reaches a terminal state, in the transaction that revokes its token. Each key also carries a TTL of `HOST_HARNESS_TIMEOUT_MAX_MS` plus a margin (`host.ts:175`), as a backstop for an orchestrator that dies mid-transition.

The binding's lifetime counts from the harness step's dispatch. `bindHarnessBridge` writes the binding and sets its TTL at dispatch, and no binding exists before it. So time a run spends queued or paused before its harness step consumes none of the lifetime. A retry dispatches again and gets a fresh binding with a full lifetime. `flowStepHarnessBridge.test.ts` holds the first case: a run starts, its harness step waits with no binding past a whole lifetime, and its dispatch binds a full one. `bindingLifetime.test.ts` holds the retry. It also holds that a binding expires one lifetime after its dispatch.

### 3.6 What the harness sees: the pending answer and `aflow_call_wait`

An MCP client gives up on a tool call after a timeout of its own, and each harness sets it differently. A call that dies on the client's clock while the platform still runs it leaves the harness believing it failed. The harness then sends it again, and for an order that is a second order. So the bridge never holds a call open past a fixed window:

- The executor holds each `tools/call` for at most `BRIDGE_CALL_HOLD_MS`. P0 measures each profile's MCP tool timeout and sets the hold below the shortest.
- A call that ends inside the window is answered with its result, as any MCP tool is.
- A call still running at the end of the window is answered `{ "status": "running", "callId": "…" }`.
- A call whose record turns `awaiting_operator` is answered at once, without waiting for the window:

```json
{
  "status": "awaiting_operator",
  "callId": "hbc_7Q2…",
  "asked": { "endpoint": "Submit order", "method": "POST", "host": "paper-api.alpaca.markets" },
  "next": "An operator was asked to approve this call in the Action Center. It runs only if they approve it. Do not send it again. Call aflow_call_wait with this callId to wait for the answer, or go on with other work and wait later."
}
```

Both pending answers are ordinary results. The call has not failed and has not been refused.

`aflow_call_wait({ callId, waitSeconds })` waits on one call, for at most the same window. It returns the call's result, or its pending answer again. A `callId` stays valid for the whole run, across the harness's turns, because the record belongs to the harness step and not to a turn's pipes.

Two rules keep a waiting harness from raising a second card:

- A `tools/call` whose tool and argument hash equal those of a call still pending is not sent again. It is answered with the pending call's `callId` and status.
- A run holds at most `BRIDGE_MAX_OPEN_ASKS_PER_RUN` calls awaiting an operator. One past it is refused with a code that says so and names the calls already waiting.

While any call awaits an operator, the executor reports progress. The sliding idle deadline (`apps/aflow-executor-host/src/handlers/hostTimeout.ts:27`, 15 minutes) then does not reap a harness that waits by design. The run's own `timeoutMs` (`host.ts:1057-1063`, 30 minutes by default and 2 hours at most) still bounds it.

The harness's activity feed shows each call as a `tool` line, `aflow.<name>`, as it shows a browser call (`harnessBrowser.ts:330-340`). A call that waits adds a `status` line: "Waiting for the operator to approve POST paper-api.alpaca.markets Submit order in the Action Center."

## 4. Trust boundary

### 4.1 Where the credential lives, path by path

| Path                           | What it carries                                                    | Credential                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Job message to the host lane   | the manifest ref and the step token                                | none. The token authorises calls on this one step and is useless off the platform                                   |
| Manifest and `tools.json`      | names, descriptions, input schemas, targets                        | none                                                                                                                |
| Relay and executor pipes       | the tool name and arguments in, the result out                     | none. The token is never written to the pipes                                                                       |
| `harness_bridge_call` message  | the token, the target, the arguments                               | none                                                                                                                |
| Child step input               | `apiId`, `endpointId`, `bindingId`, `params`                       | none. It is the input an agent's lowered call has (`applyAgentDecision.ts:1504-1509`)                               |
| API executor                   | resolves the binding's credential from the space's store           | **here only**, as for every agent call (`apps/aflow-executor-api/src/handlers/api/headers.ts`, `credentials.ts:12`) |
| Child step output, call record | the response, with the executor's safe headers (`response.ts:378`) | none. A redirect off the API's host drops the credential headers (`execution.ts:253-267`)                           |

The harness's own model credential already reaches the machine (`apps/aflow-executor-host/src/credentialFetch.ts:28`). That road carries the harness's provider key, read on the machine. It never carries an integration credential, and this design adds nothing to it.

### 4.2 How grants are scoped to a run

- **To the harness step.** The token is bound to `(tenantId, runId, harnessStepExecutionId)` and dies with the step (Plan 328 D2). The surface is recorded under the same step id. A call naming another step, or arriving after this step ended, verifies nothing.
- **To the caller's reach.** §3.2's gate bounds the surface by the task's declaration, by the flow's `harnessIntegrations` or by the calling agent's own scope. A harness never holds a binding its caller could not call.
- **To the run's authority, at each call.** Each child is enforced against the run's current `RunAccessGrant` when it is scheduled, with renewal as for any step (`scheduleStep.ts:142-176`). A capability profile narrowed mid-run refuses the next call.
- **To the space's write policy, at each call.** The write gate reads `spaces.write_policy` when the child runs (`ApiCallHandler.ts:254-265`). A change in **Settings → Autonomy** applies to the next call.
- **Not to the clone.** Nothing in the checkout, the patch or the output can carry the token or a credential. Under `open` and `confined` that is guaranteed (Plan 328 D2). Under a `trusted` posture, if Plan 328 D6 lands, the token is a guardrail. The integration credential is still out of reach, because it is never on the machine.

### 4.3 What refuses a call outside the grant

Each layer refuses on its own. Only the orchestrator's layers are authoritative. The relay's and the executor's checks give a fast and clear answer.

| Layer                   | Refuses                                                                   | Answer the harness reads                                                                              |
| ----------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Relay                   | a tool name not in `tools.json`                                           | JSON-RPC `-32602`, naming the tools it has                                                            |
| Host executor           | an over-long line, a full queue, a name not in the manifest               | `BRIDGE_TOO_MANY_CALLS`, `TOOL_NOT_ON_SURFACE`                                                        |
| Orchestrator, token     | a token that matches no live harness step                                 | nothing is scheduled and the call is logged. A harness holds no token, so only a forgery reaches this |
| Orchestrator, surface   | a `target` off the recorded surface                                       | `TOOL_NOT_ON_SURFACE`                                                                                 |
| Orchestrator, arguments | arguments that fail the manifest's schema                                 | a `validation` error naming each field                                                                |
| `scheduleStep` gates    | `enforceGrant`, and `opTaskOnly` against an agent caller                  | `GRANT_DENIED`, with `enforceGrant`'s reason                                                          |
| API executor            | an egress host outside the binding, an invalid body, a missing credential | the executor's error, as an agent reads it                                                            |
| Write gate              | a gated write with no approval                                            | not a refusal: the call waits (§5)                                                                    |

Every refusal is a non-retryable `permission` or `validation` error. It is returned as an MCP result with `isError: true` and `{ error: { code, message, details } }`. The message names the refused call, its tool and its `callId`. It says the earlier results still stand, as `CLAUDE.md` asks of every refusal.

## 5. Write approval

The write gate is the API executor's, unchanged. What is new is where its pause lands.

**Today.** `enforceWriteApprovalGate` (`apps/aflow-executor-api/src/handlers/api/writeApprovalGate.ts:59-95`) composes the endpoint's tier (`effectiveWriteRiskTier`, `packages/schemas/src/models/apiDefinition.ts:244-249`) with the space's policy (`requiresWriteApproval`, `apiDefinition.ts:285-293`). A gated call with no approved grant for `(tenant, ctx.runId, requestHash)` throws `ApiWriteApprovalRequired`, and the handler returns a `write_approval` PAUSE (`ApiCallHandler.ts:324-326`). For an agent's tool step, the orchestrator's PAUSED branch (`apps/aflow-orchestrator/src/services/SessionOrchestrator/scheduling/applyResult.ts:222`) parks the session. `pausedStepSource` shows the card, and its `resolve` mints the grant and resumes the session (`packages/server-runtime/src/services/actionCenter/sources/pausedStepSource.ts:75-174`).

**Why that path does not fit.** A bridge child's parent is a harness step that is still running. Parking the session would park a session whose step is live on the host lane. `pausedStepSource` also finds its item through the session's current step (`pausedStepSource.ts:84-98`), which a bridge child never is. Plan 328 P2 answers this by refusing the call, as the harness browser refuses an ask today (`apps/aflow-executor-host/src/browser/rules.ts:116-129`). Gap A needs the write to happen, so the bridge waits.

**The flow.**

1. The child `api.http.call` returns PAUSED with its `ApiWriteApprovalRequestPayload` (`packages/schemas/src/runtime/requestedInput.ts:99`).
2. `applyResult`'s PAUSED branch gains a first test. A step tagged `harness_bridge` goes to a new `applyBridgeCallPaused`, before any session pause. In one transaction it does three things:
   - It marks the child step PAUSED with its `requestedInputRef`. The session stays RUNNING and its current step is unchanged.
   - It writes the call record `awaiting_operator`, with `asked` built from the request's endpoint name, method and host. The tier stays out.
   - It adds the ask to a per-space index, `aflow:harness-bridge:asks:<tenantId>:<spaceId>`, a sorted set scored by the harness step's deadline. The Action Center lists from this index. The index is candidate-driven, so it needs no background scan (Plan 180).
3. A new Action Center source, `harnessBridgeApprovalSource`, lists the index. Its items carry the id prefix `harness-bridge:` and a `step` origin naming the child (`packages/schemas/src/models/actionCenter.ts:18-30`, `:337-345`). It builds each card with `buildWriteApprovalCard` (`pausedStepSource.ts:665`), so the operator sees the title, body preview and risk badge an agent's call shows. `requestedBy` names the harness and its run.
4. The operator approves or denies through `POST /v1/spaces/:spaceId/action-center/:itemId/resolve` (`packages/server-runtime/src/routes/action-center.ts:160-235`), the route every card uses. The source's `resolve` is the authenticated boundary:
   - It re-reads the child. It refuses `STALE_ACTION_CENTER_ITEM` unless the child is still PAUSED and its harness step still runs.
   - It mints the grant with `setWriteApprovalGrant(redis, tenantId, runId, …)` (`packages/redis/src/writeApproval.ts:50-63`). `runId` is the run the child's executor reads as `ctx.runId`. On the session path that is the session id, as `pausedStepSource.ts:133` writes it. On the workflow path it is the workflow run id.
   - It adds a `harness_bridge_call_decided` control message naming the child. The message carries no trusted decision.
5. The orchestrator handles the control message by reading the grant, never the message:
   - **Approved:** it schedules the child's step definition again with the same input. The fresh dispatch reaches the gate, finds the grant (`writeApprovalGate.ts:73-76`) and sends the order. The call record moves to `running`, then to `succeeded` or `failed`.
   - **Denied:** it fails the child with `writeApprovalDenial(request, reason)` (`requestedInput.ts:394`). The harness reads the words an agent reads, the operator's reason included.
6. The executor's next read of the record answers the harness's `aflow_call_wait`, or its next `tools/call` with the same arguments.

**What the run sees while it waits.** The harness reads `awaiting_operator` and the `callId` (§3.6). It may wait in `aflow_call_wait`, or go on and wait later. The harness step stays RUNNING, and its feed says what it waits on. The run view shows the child step PAUSED under the harness step. The session is not parked, so its other work goes on.

**MCP tools.** `mcp.tool.call` has no write tier today. A bridged MCP call gets exactly the gates an agent's MCP call gets. Its two pauses, OAuth consent (`apps/aflow-executor-mcp/src/handlers/mcpHandler.ts:131-151`) and elicitation, are not asks this design routes. The first ship refuses them as `BRIDGE_NEEDS_OPERATOR_SETUP`, naming the binding to connect. Routing them through this flow is an open question (§12).

**Dry runs.** A child step in a dry run is held by `scheduleStep`'s dry-run gate (`scheduleStep.ts:671-695`) and by the API executor (`ApiCallHandler.ts:244-252`), as any write in the run is. The harness reads the `DryRunHeldOutput` as the call's result. Plan 346 says "a `host.harness.run` runs, because its sandbox writes only its private checkout". That stays true only with this hold, and its wording gains the bridge when the bridge ships.

## 6. Audit trail

Each call leaves the record an agent's call leaves, plus its link to the harness.

| Where                             | What is recorded                                                                                                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The child `StepExecution`         | a first-class step in the run. `parentStepExecutionId` is the harness step. Tags are `harness_bridge`, `_bridgeCallId`, `_toolId`, `_apiId`, `_endpointId` and `_bindingId`. Its input and output are payloads. It flushes to Postgres with every other step |
| `session_events` and the run view | the child under the harness step, with its status, as the browser's calls and an agent's tool steps appear                                                                                                                                                   |
| The approval                      | the grant names `approvedBy`, the resolving user, and `decidedAt` (`writeApproval.ts:50-63`). The resolve route is audit-logged (`action-center.ts:175`). The child's durable row records the decision and the reason                                        |
| The harness run's output          | a new `bridgeLog` payload beside `browserLog`, one record per call: `callId`, tool, `target`, `childStepExecutionId`, outcome, and the refusal code where there is one                                                                                       |
| The harness's activity feed       | one `tool` line per call and one `status` line per wait                                                                                                                                                                                                      |

**Identity.** A bridge call is recorded under the identity an agent's call in the same run has:

- **Principal:** the run's grant, `grantedToUserId` (`runAccessGrant.ts:62`), and the job's `credentialOwnerId`, which `scheduleStep` stamps from the run's creator (`scheduleStep.ts:772`). The approval request carries it as `initiatedBy` (`writeApprovalGate.ts:92`).
- **Actor:** an agent, the harness, named by its profile id and its harness step. `callerKindFromStep` reads the child as `'agent'`.
- **Approver:** the operator's user id, minted only at the resolve boundary.
- **Toward the integration:** the binding's own credential. The broker sees the space's Alpaca key, exactly as for an agent turn's order.

## 7. Failure modes

| Failure                                                                                                                     | What happens                                                                                                                                                                                                                                                                                                                                                          | What the harness reads                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| The relay cannot open its pipes                                                                                             | the relay exits at start (`harnessRelay.mjs:56-59`). The harness reports that the server failed to connect. The executor adds a `status` line                                                                                                                                                                                                                         | no `aflow` tools                                                                                           |
| The turn's pipes close mid-call (the turn ends, a line runs over its cap)                                                   | the call is not withdrawn. It still runs on the platform, and its record still answers                                                                                                                                                                                                                                                                                | the relay's ended answer (`harnessRelay.mjs:37-39`). The next turn reads the result with `aflow_call_wait` |
| Redis or the orchestrator is unreachable as the call is sent                                                                | the executor cannot know whether the message landed, so it never reports a definite failure                                                                                                                                                                                                                                                                           | `{ "status": "unknown", "callId" }`, with the instruction to wait and not to resend                        |
| The orchestrator is slow or restarting                                                                                      | the message waits on the results stream. The `callId` idempotency key schedules it once                                                                                                                                                                                                                                                                               | `running` after the hold window                                                                            |
| A refused call                                                                                                              | §4.3. Nothing is scheduled. The refusal counts against the run's bridge budget                                                                                                                                                                                                                                                                                        | `isError: true`, the code, the call named                                                                  |
| The API call fails (4xx, 5xx, egress refused)                                                                               | the child fails with the API executor's error, retried or not by its own rules                                                                                                                                                                                                                                                                                        | `failed`, with the error an agent reads                                                                    |
| The operator denies                                                                                                         | §5 step 5. The child fails `write_approval_denied`                                                                                                                                                                                                                                                                                                                    | the denial, with the operator's reason                                                                     |
| The harness step ends while a call awaits an operator (its `timeoutMs`, a cancel, the idle deadline, the executor stopping) | in the transaction of the step's terminal transition, the token is revoked. Each pending child is marked CANCELLED `harness_run_ended`, and its ask leaves the index. The card then resolves as stale and says the run has ended. An approval that wins the race mints a grant that no dispatch spends, because the child is cancelled and nothing schedules it again | nothing: the harness has ended                                                                             |
| The approval arrives after the harness stopped waiting, and the run goes on                                                 | the approved call runs and its record says so. The run's `bridgeLog` lists it, so the run's output reports the order even when the harness never read the answer                                                                                                                                                                                                      | the result, on the next `aflow_call_wait`                                                                  |
| An approved grant is left unspent                                                                                           | it expires after `WRITE_APPROVAL_GRANT_TTL_SECONDS`, one hour (`packages/schemas/src/runtime/writeApprovalLifetime.ts:6`). A later identical call in the run then asks again, as an agent's call does                                                                                                                                                                 | `awaiting_operator` again                                                                                  |
| A harness that loops                                                                                                        | the run's bridge budget, `BRIDGE_MAX_CALLS_PER_RUN`, counts accepted and refused calls alike. A call past it is refused `BRIDGE_BUDGET_SPENT`, naming the count. A repeated identical pending call raises no second card (§3.6)                                                                                                                                       | the refusal                                                                                                |
| The host executor dies mid-run                                                                                              | the orchestrator's stall handling fails the harness step, which is a terminal state, with the cancellation above. A child already sent to the API lane finishes and is recorded under the ended step                                                                                                                                                                  | nothing: the harness has ended                                                                             |

## 8. Alternatives considered

### 8.1 A loopback MCP server per run (rejected)

The executor, or the platform's MCP server, listens on a loopback port for each run. The harness connects over Streamable HTTP with a per-run bearer token.

- **The sandbox cannot reach it.** `allowLocalBinding` and `allowUnixSockets` are in `FORBIDDEN_SANDBOX_OPTIONS` (`apps/aflow-executor-host/src/sandboxPolicy.ts:59-64`). The option is unscoped: it opens every local port, the stack's Redis, Postgres and MCP server included. On Linux the job's loopback is its own network namespace, so the executor's port is not the one it dials (Plan 328 D1).
- **Its token sits in the sandbox.** The bearer token must be in the harness's MCP configuration, which the harness can read. Any process in the sandbox could then call with it, and the token could leave in the patch or the output. The direct bridge keeps the token outside the sandbox.
- **The platform's own MCP server is the owner's road.** `aflow-mcp` on 3100 hands the owner's API key to a session, and API keys carry no scopes (`packages/server-runtime/src/routes/api-keys.ts:24-31`). A run-scoped key needs fail-closed scope evaluation everywhere, which is a different plan.
- **It gains nothing.** A loopback server would forward to the orchestrator as the bridge does, with a listener added.

### 8.2 A direct op bridge over the stdio relay (chosen)

The relay is the browser's, and it is proven to widen nothing. A run's compiled policy with the relay is byte-identical to one without it, apart from its scratch (Plan 320 P3, `harnessBrowserRun.test.ts`). The pipes sit in a directory the run already writes. The token stays with the executor. Each call becomes a step the orchestrator already gates, pauses, records and shows. It works under `open` and `confined` with no posture change.

### 8.3 Other alternatives (rejected)

- **The host executor calls the API itself.** It would need the credential on the machine, which breaks invariant 1. It is also a second execution path past the API lane's gates (Plan 328 D3, _Rejected_).
- **A credential-injecting HTTP proxy for the harness.** The proxy needs the credential on the machine. It also sees raw requests, not endpoints, so neither the body schema nor the tier can apply.
- **Holding `tools/call` open through the approval.** Each harness's MCP client has its own tool timeout. A call that times out on the client while the platform runs it invites a resend, which for an order is a second order. §3.6's pending answer is explicit, and it lets the harness keep working while it waits.
- **Refusing every approval, as Plan 328 P2 does.** It is safe. It cannot meet the wanted behaviour, because a gated order then never runs.
- **Parking the session, as an agent's write does.** The session's running step is the harness. Parking the session under a live host step gives one session two states at once, and `pausedStepSource` cannot find the child (§5).

## 9. Worked example: a test order from a harness

Trading Joe's order endpoint `post_orders` declares no `writeRiskTier` (`packages/platform-artifacts/src/skillBundleCatalog/alpacaApiDefinitions.ts:224-267`). `effectiveWriteRiskTier` therefore gives it `low` (`apiDefinition.ts:244-249`), which runs unattended by default. The bundle says so: "Orders have no human gate on this paper account" (`alpacaThesisTrading.ts:692`). The example shows both answers. Path A is the space as it is. Path B is the space with **Settings → Autonomy** asking for `low` writes, which is `spaces.write_policy` set to `{ "requireApprovalByTier": { "low": true } }`.

The order is a paper limit buy far below the market, so it cannot fill, and the harness cancels it.

**1. The Helmsman commissions the run** with one tool call in the Trading Joe session:

```json
{
  "operation": "host.harness.run",
  "input": {
    "bindingId": "<trading-joe-folder-binding>",
    "task": "Place one paper test order through the aflow tools: buy 1 share of AAPL, limit 1.00 USD, time in force day, client_order_id gap-a-proof-0001. Read it back by its broker id, then cancel it. Report the broker id and the final status of each call.",
    "timeoutMs": 1800000,
    "capabilities": {
      "integrations": [
        {
          "capabilityId": "alpaca-paper-orders-write-default",
          "binding": { "kind": "binding", "bindingId": "alpaca-paper-orders-write-default" },
          "sourceKind": "api",
          "integrationId": "alpaca-paper-orders-write",
          "toolNames": [{ "toolName": "post_orders" }, { "toolName": "delete_orders_order_id" }]
        },
        {
          "capabilityId": "alpaca-account-read-default",
          "binding": { "kind": "binding", "bindingId": "alpaca-account-read-default" },
          "sourceKind": "api",
          "integrationId": "alpaca-account-read",
          "toolNames": [{ "toolName": "get_orders_order_id" }]
        }
      ]
    }
  }
}
```

**2. Dispatch.** `decideHarnessBridgeGating` passes both grants. Both bindings are enabled in the space (`alpacaThesisTrading.ts:589-667`). The session's discovery scope covers them, and its grant covers `api.http:write`. The orchestrator records the surface under the harness step, mints the token, stores the manifest and dispatches the job with one new field:

```json
{ "bridge": { "surfaceRef": "inline:eyJ0b29scyI6…", "token": "hbt_…" } }
```

**3. Discovery.** The harness lists the `aflow` server's tools and reads four:

```json
{
  "tools": [
    {
      "name": "alpaca-paper-orders-write__post_orders",
      "description": "Submit one order. … An operator may be asked to approve this call before it runs.",
      "inputSchema": {
        "type": "object",
        "properties": {
          "body": {
            "type": "object",
            "additionalProperties": false,
            "required": ["symbol", "side", "type", "time_in_force"],
            "properties": {
              "symbol": { "type": "string" },
              "qty": { "type": "string" },
              "side": { "enum": ["buy", "sell"] },
              "type": { "enum": ["market", "limit", "stop", "stop_limit"] },
              "time_in_force": { "type": "string" },
              "limit_price": { "type": "string" },
              "client_order_id": { "type": "string" }
            }
          }
        },
        "required": ["body"]
      }
    },
    {
      "name": "alpaca-paper-orders-write__delete_orders_order_id",
      "description": "Cancel one open (unfilled) order by broker order id. … An operator may be asked to approve this call before it runs.",
      "inputSchema": {
        "type": "object",
        "properties": { "order_id": { "type": "string" } },
        "required": ["order_id"]
      }
    },
    {
      "name": "alpaca-account-read__get_orders_order_id",
      "description": "…",
      "inputSchema": {
        "type": "object",
        "properties": { "order_id": { "type": "string" } },
        "required": ["order_id"]
      }
    },
    {
      "name": "aflow_call_wait",
      "description": "Wait up to waitSeconds for a call that answered running or awaiting_operator, and return its result or its status again.",
      "inputSchema": {
        "type": "object",
        "properties": {
          "callId": { "type": "string" },
          "waitSeconds": { "type": "integer", "minimum": 1, "maximum": 45 }
        },
        "required": ["callId"]
      }
    }
  ]
}
```

The body schema is abbreviated from the endpoint's own (`alpacaApiDefinitions.ts:233-265`). The `maximum` of 45 stands for `BRIDGE_CALL_HOLD_MS`, which P0 sets.

**4. The harness places the order:**

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "tools/call",
  "params": {
    "name": "alpaca-paper-orders-write__post_orders",
    "arguments": {
      "body": {
        "symbol": "AAPL",
        "qty": "1",
        "side": "buy",
        "type": "limit",
        "time_in_force": "day",
        "limit_price": "1.00",
        "client_order_id": "gap-a-proof-0001"
      }
    }
  }
}
```

The relay writes one line to its request pipe:

```json
{
  "id": 1,
  "tool": "alpaca-paper-orders-write__post_orders",
  "arguments": {
    "body": {
      "symbol": "AAPL",
      "qty": "1",
      "side": "buy",
      "type": "limit",
      "time_in_force": "day",
      "limit_price": "1.00",
      "client_order_id": "gap-a-proof-0001"
    }
  }
}
```

The host executor adds one entry to its shard's results stream:

```json
{
  "kind": "harness_bridge_call",
  "messageVersion": 1,
  "tenantId": "<tenant>",
  "sessionId": "<helmsman-session>",
  "harnessStepExecutionId": "<harness-step-exec>",
  "callId": "hbc_7Q2…",
  "token": "hbt_…",
  "target": "api:alpaca-paper-orders-write-default/post_orders",
  "argumentsRef": "inline:eyJib2R5Ijp7…"
}
```

**5. The orchestrator lowers the call.** After the token, surface, budget and schema checks, it schedules this child through `scheduleStep`:

```json
{
  "stepId": "bridge_api_alpaca_paper_orders_write_post_orders_1a2b3c4d",
  "stepType": "api",
  "operation": "api.http.call",
  "tags": [
    "dynamic",
    "harness_bridge",
    "parent:<harness-step-id>",
    "_bridgeCallId:hbc_7Q2…",
    "_toolId:api:alpaca-paper-orders-write-default/post_orders",
    "_apiId:alpaca-paper-orders-write",
    "_endpointId:post_orders",
    "_bindingId:alpaca-paper-orders-write-default"
  ],
  "onSuccess": { "next": [] },
  "onFailure": { "next": [] }
}
```

Its input is the input an agent's lowered call has:

```json
{
  "apiId": "alpaca-paper-orders-write",
  "endpointId": "post_orders",
  "bindingId": "alpaca-paper-orders-write-default",
  "params": {
    "body": {
      "symbol": "AAPL",
      "qty": "1",
      "side": "buy",
      "type": "limit",
      "time_in_force": "day",
      "limit_price": "1.00",
      "client_order_id": "gap-a-proof-0001"
    }
  }
}
```

**6A. The space as it is.** The tier is `low`, and the policy leaves `low` unattended. The API executor reads the key id and the secret from the space's credential store and sends `POST https://paper-api.alpaca.markets/v2/orders` with basic auth. The child succeeds. The relay answers inside the hold window with the call's result, abbreviated here:

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\"status\":\"succeeded\",\"callId\":\"hbc_7Q2…\",\"output\":{\"status\":200,\"body\":{\"id\":\"<broker-order-id>\",\"client_order_id\":\"gap-a-proof-0001\",\"status\":\"accepted\",\"symbol\":\"AAPL\",\"qty\":\"1\",\"limit_price\":\"1\"}}}"
    }
  ]
}
```

**6B. The space asks for `low` writes.** The gate finds no grant, and the child returns PAUSED with this request:

```json
{
  "kind": "write_approval",
  "target": "api",
  "apiId": "alpaca-paper-orders-write",
  "endpointId": "post_orders",
  "endpointName": "Submit order",
  "method": "POST",
  "urlHost": "paper-api.alpaca.markets",
  "writeRiskTier": "low",
  "requestHash": "<sha256 of method, url and body>",
  "bodyPreview": "…",
  "initiatedBy": "<run creator>"
}
```

`applyBridgeCallPaused` records the ask. The card `harness-bridge:<child-step-exec>` appears in Trading Joe's Action Center, built by `buildWriteApprovalCard`. The harness reads at once:

```json
{
  "status": "awaiting_operator",
  "callId": "hbc_7Q2…",
  "asked": { "endpoint": "Submit order", "method": "POST", "host": "paper-api.alpaca.markets" },
  "next": "…"
}
```

The harness waits:

```json
{
  "jsonrpc": "2.0",
  "id": 8,
  "method": "tools/call",
  "params": { "name": "aflow_call_wait", "arguments": { "callId": "hbc_7Q2…", "waitSeconds": 45 } }
}
```

The operator approves:

```
POST /v1/spaces/<trading-joe-space>/action-center/harness-bridge:<child-step-exec>/resolve

{
  "origin": { "type": "step", "runId": "<helmsman-session>", "stepExecutionId": "<child-step-exec>", "sessionId": "<helmsman-session>", "pauseVersion": 1, "…": "…" },
  "resolution": { "kind": "approve" }
}
```

The source mints `aflow:write-approval:<tenant>:<helmsman-session>:<requestHash>` and adds the control message. The orchestrator reads the grant and schedules the child again. The gate finds the grant, and the order is sent. The harness's wait returns 6A's result.

**7. Read back and cancel.** The harness calls `alpaca-account-read__get_orders_order_id` with `{ "order_id": "<broker-order-id>" }`. It is a GET, which never asks. It then calls `alpaca-paper-orders-write__delete_orders_order_id` with the same argument. That is a DELETE with no declared tier, so it is `low`, and on Path B it asks once more.

**8. The record.** The Helmsman's run view shows the harness step with three children: `post_orders`, `get_orders_order_id` and `delete_orders_order_id`, with the approval on each one that asked. The harness's result carries a `bridgeLog` with the three `callId`s and their outcomes. Alpaca saw the space's key. The clone, the patch and the output hold no key and no token.

## 10. What changes where

### Host lane (`apps/aflow-executor-host`)

- **`browser/harnessRelay.mjs`** takes the server's name and its ended text as arguments, so one relay file serves `browser` and `aflow`. Both are fixed today (`harnessRelay.mjs:37-39`, `:91`).
- **A new `bridge/harnessBridge.ts`**, beside `browser/harnessBrowser.ts`. It writes `tools.json` from the manifest and opens the `aflow` server's pipe pair for each turn. It reads and bounds lines, sends `harness_bridge_call` messages and holds the token. It keeps pending calls, applies the hold window and serves `aflow_call_wait`. It reads call records on a wake and on its timer, writes feed lines and keeps the `bridgeLog`.
- **The pipe-making moves** from `harnessBrowser.ts:526-547` into one function both modules use. The one-spawn-path guard names its module (Plan 328 D1).
- **One MCP configuration per turn names both servers.** `HarnessMcpServer` (`harnessProfiles.ts:204-209`) becomes a list. `buildMcpArgs` (`harnessProfiles.ts:336-341`) and `buildHarnessArgv` (`:347`) take the list, and `harnessTurnArgv` (`handlers/harnessHandlers.ts:543-560`) passes it. `claude-json` writes both entries in one file. `codex-toml` writes one override per server (Plan 328 §6, "Codex").
- **`handlers/harnessHandlers.ts`**, in `runHarness` (`:576`): read `bridge` from the job. Open the bridge beside the browser (`:941-960`) and its turn beside the browser's turn (`:990`). Close both at the turn's end (`:1079`). Report progress while a call awaits an operator. Add `bridgeLogRef` to the output.
- **No posture change.** `sandboxPolicy.ts` is untouched. `--strict-mcp-config` stays in the discovered Claude Code profile (`harnessDiscovery.ts:138-142`), so a bridged run loads only its given servers, as a browser run does today. Whether the folder's own MCP servers can sit beside `aflow` is a P0 measurement (§11).

### Orchestrator (`apps/aflow-orchestrator`)

- **Dispatch**, on both paths (`scheduleStep.ts:758-783`, and `cybernetic/harness/operationTaskDispatch.ts:125`, `:248-268`): `decideHarnessBridgeGating`, the surface record, the token (Plan 328 D2) and the manifest payload.
- **`ResultConsumer`**: route `harness_bridge_call` to `handleHarnessBridgeCall` (`ResultConsumer.ts:229`).
- **`lowerIntegrationToolCall`**, extracted from `applyAgentDecision.ts:1444-1600` and used by agents and the bridge alike (`CLAUDE.md`, "DRY across apps").
- **`applyResult`**: the `harness_bridge` test first in the PAUSED branch (`applyResult.ts:222`), and `applyBridgeCallPaused`.
- **`applyStepSucceeded` and the failure handler**: the bridge branch that writes the call record and publishes the wake (Plan 328 D3).
- **The harness step's terminal transition**: revoke the token, cancel pending children, remove their asks and delete the call records, in one transaction.
- **A control handler** for `harness_bridge_call_decided`.

### API executor (`apps/aflow-executor-api`)

No change. The gate, the credential, the dry-run hold and the pause are exactly as an agent's call meets them. That is why the bridge lowers to `api.http.call`.

### MCP executor (`apps/aflow-executor-mcp`)

No change in the first ship. A bridged `mcp.tool.call` is gated as an agent's is. The bridge's PAUSED branch refuses its consent and elicitation pauses until §12 decides them.

### Server (`packages/server-runtime`)

- `harnessBridgeApprovalSource` in `services/actionCenter/sources/`, registered with the aggregator. Its `resolve` mints the grant and adds the control message.
- `bootstrap/redisAcl.ts`: `%R~aflow:harness-bridge:*` in `HOST_KEY_PATTERNS`. `redisAcl.test.ts` holds that the host identity cannot write it.

### Schemas (`packages/schemas`)

- `HostHarnessRunInputObjectSchema` (`operations/host.ts:934`): `capabilities`, parsed by `TaskCapabilityGrantSchema`.
- `HostHarnessRunOutputSchema`: `bridgeLogRef`, and a `HarnessBridgeLogRecordSchema` beside `HarnessBrowserLogRecord`.
- `StepJobMessageSchema` (`runtime/streamMessages.ts:522-623`): `bridge: { surfaceRef, token }`, set only on a `host.harness.run` job.
- The results stream: `HarnessBridgeCallMessageSchema`, a second message kind beside `StepResultMessageSchema` (`streamMessages.ts:634`).
- `HarnessBridgeSurfaceSchema` for the manifest and `HarnessBridgeCallRecordSchema` for the record.
- `ACTION_CENTER_ITEM_ID_PREFIX.harnessBridgeApproval` (`models/actionCenter.ts:337-345`).
- The control message `harness_bridge_call_decided`.
- `host.harness.run`'s registration (`operations/hostRegistrations.ts:301-330`): `capabilities` in its `usage`, and one pitfall saying a gated call answers `awaiting_operator`.
- No new capability group. A child is `api.http.call` or `mcp.tool.call`, which every system profile already covers, so no tenant migration is needed.

### Platform artifacts

Nothing in the first ship. A Trading Joe task that runs as a harness is a bundle revision. It follows the workflow path (§11, P3) and is rehearsed under Plan 346.

## 11. What ships first

**The smallest proof is one gated write from a harness, on the session path.** It is Plan 328 P1's transport, token and child steps, with the surface built from `integrations`, and §5's approval wait. It leaves out operations, MCP tools, the workflow path and Codex.

**P0 — Measure.** Each answer is written here before P1 starts.

- Plan 328 P0's token-path and round-trip measurements, on the API lane. The round trip of a read call, p50 and p95, beside the 6 to 28 seconds of a `glm-flash` turn.
- Each profile's MCP tool timeout, for Claude Code and for Codex. It sets `BRIDGE_CALL_HOLD_MS`.
- Whether Claude Code, given `--mcp-config` without `--strict-mcp-config`, loads the folder's own `.mcp.json` servers beside `aflow`, under the run's fresh configuration directory.
- That a PAUSED child under a RUNNING harness step leaves the session RUNNING and its current step unchanged.

**P1 — One gated write, session path, simulated binding.** A simulated binding raises the same card a real one does (`ApiCallHandler.ts:258-265`), and it needs no credential, no network and no broker. Exit, on the dev stack:

- A Helmsman `host.harness.run` names a simulated API binding's write endpoint and one read endpoint in `capabilities.integrations`. The harness lists exactly those tools and `aflow_call_wait`.
- The read call returns its result, as a child step of the harness step in the run view.
- With the space asking for `low` writes, the write answers `awaiting_operator`. The card shows the call as an agent's call shows it. An approval sends the call, and `aflow_call_wait` returns its result. A denial returns `write_approval_denied` with the reason.
- A call off the surface is refused `TOOL_NOT_ON_SURFACE` and schedules nothing. A grant naming a `direct_url` binding refuses the run before checkout.
- The harness step timing out while a call waits cancels the child, and the card resolves as stale.
- The token and the binding's credential appear nowhere in the checkout, the patch, the captured output, the feed or the `bridgeLog`.
- `redisAcl.test.ts` passes, and the host identity cannot write `aflow:harness-bridge:*`.

**P2 — The Alpaca order, live.** §9's example in Trading Joe, on the paper account, with a non-marketable limit order the harness cancels. It runs once on Path A and once on Path B. Exit: the broker shows the order and its cancel. The run view shows three children with their approvals. The clone holds no key.

**P3 — The workflow path.** A skill's harness task carries a bridge. Plan 328 §6 leaves open how a workflow task's harness parents a child step. The proposal to measure: the task's dispatch opens a bridge sub-session, as `spawnRunnerSession` opens a Runner's (`cybernetic/harness/runnerBridge.ts:60`), with the grant from `resolveWorkflowTaskAuthority` (`taskAuthority.ts:31`). Its children are scheduled there, and the approval grant is keyed by the workflow run id the child's executor reads. Until P3 lands, skill validation refuses a harness task that names `integrations`. After P3, a Trading Joe bundle revision can move a decision from a `glm-flash` turn into a harness task, rehearsed under Plan 346.

**P4 — MCP integrations and Codex.** MCP tools on the surface, a decision on consent and elicitation (§12), and Codex's two-server configuration.

## 12. Open questions

- **MCP consent and elicitation.** They could be routed through §5's wait as `awaiting_operator`, or stay refused. Routing consent reuses the `needs_oauth_consent` card. Elicitation asks for a value, not a decision, and the harness would need a third answer shape.
- **The folder's own MCP servers.** If P0 finds that Claude Code can load them beside `aflow` without `--strict-mcp-config`, the profile changes. If not, a bridged run loses them, as a browser run does today.
- **The tier of `post_orders`.** The design keeps whatever tier an endpoint has. Trading Joe's order endpoints declare none, so they run as `low`. Whether a broker order should declare `high` is the connector's decision under Plan 253, not this design's.
- **Operations beside integrations.** Plan 328 D4 and D7 decide `operations`. This design shares their mechanism and adds nothing to their surface rules.
- **Answer size.** A call record holds an `outputRef`, not the output. The executor reads the payload and hands it to the harness whole. A response larger than the harness's MCP result limit may need the paging that `memory.run_output.get` offers agents (Plan 342).

## 13. Build notes

### Slice 1: the read call

Slice 1 builds Plan 328 D1 to D5 for integration grants, on the session path, for endpoints that only read.

- **Transport.** `apps/aflow-executor-host/src/relay/relayPipes.ts` makes each server's pipe pair, bounds what the sandbox writes, and writes the one MCP configuration a turn hands its harness. The browser and the bridge both use it, and the one-spawn-path guard names it. `harnessRelay.mjs` takes the server's name and its ended text as arguments.
- **Host lane.** `bridge/harnessBridge.ts` serves the `aflow` server. `bridge/bridgeService.ts` sends each call on the shard's results stream and reads its record. The host identity reads `aflow:harness-bridge:*` and cannot write it.
- **Orchestrator.** `gates/harnessBridgeGating.ts` and `harnessBridge/surface.ts` judge the grant before any checkout, with the five rules of §3.2. `harnessBridge/dispatch.ts` mints the token, records the surface and stores the manifest. `harnessBridge/calls.ts` verifies a call, lowers it through `lowerIntegrationToolCall`, and writes the call record from the child's end. The harness step's end deletes the binding and every record.
- **Guard.** `harnessBridge/__tests__/surface.test.ts` holds the manifest equal to what `mapGrantedEndpointsToToolSpecs` and `deriveEndpointToolSchema` produce for the grant.
- **No secret leaves the platform.** `harnessBridgeRun.test.ts` has a stand-in harness copy all it can see into the checkout and its output. The test holds that neither the token nor the binding's credential reaches the checkout, the patch, the captured output, the feed or the bridge log.

Where slice 1 departs from the text:

- **The surface carries only endpoints that read.** An endpoint reads when `effectiveWriteRiskTier` gives `read`, which the write gate never holds. A grant naming any other endpoint refuses the run before checkout. `allTools` takes the endpoints that read. The sentence about an operator's approval (§3.3) is not written, because no tool on the surface can ask. Slice 2 lifts this.
- **`BRIDGE_CALL_HOLD_MS` is configurable.** The host executor reads `AFLOW_BRIDGE_CALL_HOLD_MS`, from 1 to 120 seconds. Unset or out of range, it holds 30 seconds. That stays well below a minute until P0 measures each profile's MCP tool timeout. `aflow_call_wait` takes at most the hold window in seconds.
- **A paused child fails its call.** The surface cannot raise a write approval, so a pause is an ask such as an OAuth consent. The child fails `BRIDGE_NEEDS_OPERATOR_SETUP`, and the session is never parked. The §5 wait replaces this branch for the asks it routes. Slice 2 refuses a write the gate holds with the gate's reason.
- **No pending-call rules yet.** The repeat rule and `BRIDGE_MAX_OPEN_ASKS_PER_RUN` (§3.6) guard the approval wait, and they come with it. A pending answer is `running` or `unknown`.
- **A retry keeps its bridge.** A retryable failure ends the attempt's token. The retry timer carries the step's tags, and `harnessBridge/retry.ts` judges the retry again against the same `capabilities` input and the run's grant. The retry is then dispatched with a fresh token, or failed `GRANT_DENIED` with the gate's reason. A delayed start is judged the same way when its delay ends. `bridgedHarnessRetry.test.ts` holds both.
- **Refused on the machine.** A workflow task's harness that names `capabilities` reaches the machine without a bridge, and the host refuses it before checkout. The host reads `operations`, `promotable.operations` and `integrations` alike. A session's run that names them and arrives without a bridge is refused as a platform fault, and the refusal does not blame the workflow path. A profile whose MCP format is `codex-toml` is refused the same way.

The call record keeps every status of §3.5, `awaiting_operator` and `asked` included, so the wait can be added without changing the record. Dispatch and the call handler are written for it too.

### Slice 2: the write through the write gate

Slice 2 carries endpoints that write, on the session path, and judges each write by the gates an agent's write passes. It is the code path §9 Path A needs, and the live paper order in Trading Joe runs after it merges.

- **The surface judges reach, never risk.** A grant naming an endpoint that writes puts it on the surface, as it puts a read there. `allTools` takes every endpoint of the API. The five rules of §3.2 are unchanged.
- **The gates an agent's write passes.** A bridged write lowers through `lowerIntegrationToolCall` to the `api.http.call` child an agent's call becomes. `scheduleStep` judges the run's grant on it with `decideStepGrant`, the judgement an agent's call meets. It runs the `on_tool_input` guardrails and the dry-run hold too. The API executor then resolves the binding's credential, validates the body and applies `enforceWriteApprovalGate`, the endpoint's tier composed with `spaces.write_policy`. No credential reaches the machine.
- **A write the gate lets through executes.** Its child succeeds, and the harness reads the result as it reads a read's. Trading Joe's `post_orders` declares no tier, so it is `low` and runs unattended in a space whose policy leaves `low` alone.
- **A write the gate holds is refused with the gate's reason.** The child's `write_approval` pause takes the bridge's pause branch. The child fails, the call's record turns `refused`, and its code is `BRIDGE_WRITE_NEEDS_APPROVAL`. The message names the call, the method, the endpoint and the host the gate asked about, never the tier. It tells the harness not to send the call again. The harness reads it as it reads every other refusal. The session is never parked. Any other pause still fails `BRIDGE_NEEDS_OPERATOR_SETUP`.
- **A guardrail block refuses the call.** A `GuardrailBlockedError` from `scheduleStep` refuses the call `GUARDRAIL_BLOCKED` with the rails' own words. In slice 1 it answered `BRIDGE_INTERNAL`.
- **Tests.** `harnessBridge/__tests__/writes.test.ts` holds that a write's child and an agent's child carry the same operation, input and call tags, and that `decideStepGrant` answers both alike. It holds the gate's refusal and the guardrail refusal. It derives the §9 surface from the Alpaca bundle's own definitions and lowers the §9 order. `harnessBridgeRun.test.ts` holds, on the host, that a write the gate lets through answers its result. It also holds that a write the gate holds answers the refusal, and that the bridge log and the feed record it.

Where slice 2 departs from the text:

- **No wait.** §5's asks index, Action Center source, decision control message and parking pause branch are not built. A gated write is refused instead, as Plan 328 P2 first proposed. §9 Path B therefore answers `BRIDGE_WRITE_NEEDS_APPROVAL`, not `awaiting_operator`.
- **No approval sentence.** The sentence of §3.3 says an operator may be asked. No call can wait for an operator yet, so the manifest's descriptions stay those of an agent's grant tools.
- **No pending-call rules.** The repeat rule and `BRIDGE_MAX_OPEN_ASKS_PER_RUN` (§3.6) guard the wait, and they come with it.

## Appendix: existing code this design touches

| Concern                      | Files and lines                                                                                                                                                                                                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Harness run lifecycle        | `apps/aflow-executor-host/src/handlers/harnessHandlers.ts:576` (`runHarness`), `:941-960` (browser opened), `:990` (the turn's relay), `:996` (spawn under the folder's posture), `:1079` (turn closed), `:1403` (handler)                                                                                          |
| Harness timeouts             | `apps/aflow-executor-host/src/handlers/hostTimeout.ts:27`, `packages/schemas/src/operations/host.ts:172-175`, `:1057-1063`                                                                                                                                                                                          |
| Harness run input and op     | `packages/schemas/src/operations/host.ts:934`, `:1083`, `packages/schemas/src/operations/hostRegistrations.ts:301-330`                                                                                                                                                                                              |
| MCP relay plumbing           | `apps/aflow-executor-host/src/browser/harnessRelay.mjs:37-39`, `:81-128`, `apps/aflow-executor-host/src/browser/harnessBrowser.ts:77-84`, `:116-160`, `:285-322`, `:490-663`                                                                                                                                        |
| MCP arguments to the harness | `apps/aflow-executor-host/src/harnessProfiles.ts:108`, `:204-209`, `:336-341`, `:347`, `apps/aflow-executor-host/src/harnessDiscovery.ts:138-142`                                                                                                                                                                   |
| A harness ask, refused today | `apps/aflow-executor-host/src/browser/rules.ts:116-129`, `apps/aflow-executor-host/src/browser/actionApproval.ts:59-67`                                                                                                                                                                                             |
| Sandbox options              | `apps/aflow-executor-host/src/sandboxPolicy.ts:59-64`                                                                                                                                                                                                                                                               |
| Host Redis grant             | `packages/server-runtime/src/bootstrap/redisAcl.ts:94-170`, `:181-185`                                                                                                                                                                                                                                              |
| Job message                  | `packages/schemas/src/runtime/streamMessages.ts:522-623`                                                                                                                                                                                                                                                            |
| Op grant model               | `packages/schemas/src/cybernetic/context.ts:41-114`, `packages/schemas/src/runtime/runAccessGrant.ts:54-111`, `:133`, `:149-259`, `packages/schemas/src/catalog/registry.ts:416-422`                                                                                                                                |
| Gating at scheduling         | `apps/aflow-orchestrator/src/services/gates/decideStepGating.ts:34-61`, `:63-86`, `:128-145`, `apps/aflow-orchestrator/src/services/SessionOrchestrator/scheduling/scheduleStep.ts:142-260`, `:671-695`, `:758-783`                                                                                                 |
| Workflow task dispatch       | `apps/aflow-orchestrator/src/services/cybernetic/harness/operationTaskDispatch.ts:125`, `:248-268`, `runnerBridge.ts:60`, `taskAuthority.ts:31`                                                                                                                                                                     |
| Integration tool lowering    | `apps/aflow-orchestrator/src/services/SessionOrchestrator/handlers/applyAgentDecision.ts:1439-1600`, `helpers/turnToolSurface.ts:277-415`, `helpers/apiToolMapper.ts:33-79`, `packages/schemas/src/runtime/integrationToolSpecs.ts:65`                                                                              |
| Result routing               | `apps/aflow-orchestrator/src/services/ResultConsumer.ts:229-326`, `SessionOrchestrator/scheduling/applyResult.ts:222`, `SessionOrchestrator/handlers/applyStepSucceeded.ts:125`                                                                                                                                     |
| Write-approval path          | `apps/aflow-executor-api/src/handlers/api/writeApprovalGate.ts:36-95`, `ApiCallHandler.ts:244-265`, `:322-326`, `packages/schemas/src/models/apiDefinition.ts:244-293`, `packages/schemas/src/runtime/requestedInput.ts:99`, `:276`, `:357`, `:394`                                                                 |
| Approval grant and cards     | `packages/redis/src/writeApproval.ts:26-63`, `packages/server-runtime/src/services/actionCenter/sources/pausedStepSource.ts:75-174`, `:665`, `workflowWriteApprovalSource.ts:33-72`, `packages/server-runtime/src/routes/action-center.ts:160-235`, `packages/schemas/src/models/actionCenter.ts:18-30`, `:337-345` |
| MCP executor pauses          | `apps/aflow-executor-mcp/src/handlers/mcpHandler.ts:131-151`                                                                                                                                                                                                                                                        |
| Alpaca bindings and grants   | `packages/platform-artifacts/src/skillBundleCatalog/alpacaApiDefinitions.ts:217-281`, `alpacaThesisTrading.ts:583-667`, `:692`, `packages/platform-artifacts/src/skillCatalog/dailyTradingCycle.ts:929-971`                                                                                                         |
