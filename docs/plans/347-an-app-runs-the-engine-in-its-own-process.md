# Plan 347 — An app runs the engine in its own process

**Status:** proposed. Nothing is built.

**Builds on:** Plan 106 (platform-owned definitions), Plan 180 (declared background work), Plan 269 (one eval substrate), Plan 333 D2 (the writing rules), Plan 337 (the decision card).

**Leaves alone:** the full stack's coordination (streams, shards, leases, timers, heartbeats, recovery), the local appliance, the hosted edition and the eval plane.

## Decision card

**What changes**

- Today: an app that wants Aflow's agents runs the whole stack beside it, with Postgres, Redis, the orchestrator and an executor per lane. The local appliance is the only self-contained form.
- After: an app calls `createEngine` from `@aflow/engine` and runs agent turns and their tool steps in its own process. The same agent, skill and tool definitions also run on the full stack unchanged.

**Why**

- The qualia3d planner's scene assistant runs on the local sidecar today. Every person who runs the planner would need a stack to get one assistant.
- A definition written for one app must still scale. One parity test in CI keeps the two modes from drifting.

**What it affects**

- `packages/agent-loop`, new and private: the turn kernel, moved out of `apps/aflow-executor-ai` and the orchestrator's helpers.
- `packages/engine`, new and public: `createEngine` and the single-process runtime.
- `@aflow/executor-runtime`: its Redis consumer class moves to a new private `@aflow/executor-transport`. The handler contract keeps no Redis import.
- `@aflow/payload-store`: the GCS and Redis backends move to subpath entries. The root entry imports no cloud SDK.
- `@aflow/schemas`: `SessionEventSchema` moves here from `@aflow/redis`.
- `apps/aflow-orchestrator`, `apps/aflow-executor-ai`, `apps/aflow-executor-mcp` and `apps/aflow-executor-api` import the moved code. Their behaviour does not change.
- `scripts/publishable-contracts.mjs` and the publish workflow: `@aflow/engine` joins the declared contracts.
- The CI test job: it runs the parity suite.
- The qualia3d planner team: the first consumer.

**Risks**

- The embedded loop drifts from the orchestrator's loop. Mitigation: both call one kernel in `@aflow/agent-loop`, and the parity suite runs one definition through both.
- Moving code out of `applyAgentDecision.ts` (2,006 lines) breaks the full stack. Mitigation: only pure functions move, and a characterization test pins each one before it moves.
- The memory payload store grows without bound in a long-lived app. Mitigation: the engine drops a session's payloads when the host closes the session. The file backend is the other option.
- A host expects durability the first form does not give. Mitigation: a step that would pause fails with a named error, and the engine's README lists what it does not carry.
- The engine links AGPL code into the host's process. Mitigation: the licence question below is decided before qualia3d ships an embedded build.

**Open questions**

- Under which licence does qualia3d link the engine? Recommended: the operator decides before M3 ships to the planner's users. M1 and M2 run in development only.
- Which Aflow-side MCP gaps block the scene assistant? Recommended: wait for the report from qualia3d's Helmsman. Each gap it names joins M2 or a later milestone as a fact.
- How does the host give the engine model keys? Recommended: a `credentials` callback the engine calls per provider. The engine reads no environment variable.

**Not done on purpose**

- No in-memory Redis stand-in and no embedded Postgres.
- No change to how the full stack coordinates its processes.
- The first form carries no durable persistence, no pauses, no multi-tenancy, no evals and no workflow runs.
- CLAUDE.md and the architecture diagrams still name `FlowExecutionService`. A separate change corrects them.

**Done when**

- An app outside this repository installs `@aflow/engine` from the registry and runs one agent turn with one MCP tool call. No Redis, Postgres or second process runs.
- The parity suite runs one agent and skill definition through the engine and through the full stack in CI. It asserts the same tool call, the same step tree and the same final output.
- The qualia3d scene assistant runs embedded with the definitions it runs on the sidecar today.

## 1. The problem

An app cannot use Aflow's agent loop without running Aflow. The loop spans two processes. The orchestrator schedules an `ai.agent.turn` step, `aflow-executor-ai` runs the model, and the orchestrator turns the decision into tool steps. Redis streams carry jobs and results between them. Hot state lives in Redis, and durable state lives in Postgres. The local appliance (`docker-compose.local.yml`) runs Postgres, Redis, the API, a worker, a compute service, the web app and the MCP server. It is the only form that needs nothing else, and it is still a stack of containers.

The first consumer is the qualia3d planner's in-app scene assistant. Its Helmsman builds that assistant on the local sidecar now. It keeps the agent and tool definitions independent of how Aflow runs, so the same definitions can move to an embedded engine. It will report Aflow-side MCP gaps, and those arrive as facts later.

### What the code says

The facts this plan started from hold, with these corrections.

- `FlowExecutionService` no longer exists. The orchestrator is the `SessionOrchestrator` factory in `apps/aflow-orchestrator/src/services/SessionOrchestrator/`. It is still the single writer of session and step state.
- There are no stream, state or timer interfaces to implement. `@aflow/redis` exports functions that take an `ioredis` client. 212 non-test files in the orchestrator, `aflow-executor-ai`, `@aflow/executor-runtime`, `@aflow/cybernetic-runtime` and `@aflow/redis` import `ioredis`. 29 files embed Lua scripts. The rest use pipelines, `MULTI`, consumer groups, `XAUTOCLAIM` and sorted-set leases.
- Postgres sits on the hot path too, not only behind it. 139 of the orchestrator's 319 source files import `@aflow/database`, and so do 164 of `@aflow/cybernetic-runtime`'s 289. Agent definitions, credentials, grants and guardrails are read there.
- `@aflow/redis`, `@aflow/executor-runtime`, `@aflow/ai-client` and `@aflow/payload-store` are private. `executor-runtime` depends on `ioredis` directly. `@aflow/schemas` is public, and so is `@aflow/lib`, which `@aflow/schemas` depends on. Both are published under AGPL-3.0-or-later, and the project also offers a commercial licence.
- The payload store has a memory backend (`createMemoryPayloadStore`), and it also has a file backend. `store.ts` imports `@google-cloud/storage` at its top level, so loading either backend loads the GCS SDK.
- The executor side already has a transport-free seam. `StepHandler.execute(ctx)` takes an `ExecutorContext` built of closures (`readPayload`, `writePayload`, `emitRunEvent`, `signal`). Redis appears only in the consumer runtime's config.
- The agent-turn handler lives in an app, `apps/aflow-executor-ai/src/handlers/ai/handlers/agentTurn.ts`, so nothing outside the app can import it. Its import chain reaches `@aflow/credential-resolver` and `@aflow/redis` only through `aiClient.ts`.
- The portable definition forms exist in `@aflow/schemas` already. `AgentDefinitionSchema` describes an agent. `SkillBundleSchema` carries skills, starter agents, API definitions and MCP server definitions. An `inline-agent` target carries an agent definition as a payload ref with no database row.
- `scripts/publishable-contracts.mjs` declares the published set as "the contract surface rather than the runtime closure". It names the cost of a wider set: a lockstep version bump on every release.

## 2. The decision: where the seam goes

### Option A — in-memory stand-ins behind the existing code

The orchestrator and executors run unchanged on in-memory stores. Because no interfaces exist, this takes one of two forms.

- A1: an in-process Redis emulator behind the `ioredis` type, with an embedded Postgres such as PGlite. `ioredis-mock` is a dev dependency already, in 130 test files.
- A2: first extract stream, state and timer interfaces across the 212 files, then implement each in memory.

What A buys: one code path, so parity holds by construction wherever the stand-in is faithful.

What A costs:

- A1 must run 29 files of Lua, consumer groups and lease semantics exactly as Redis does. Each new script is a new place for the emulator to differ, and the difference is silent.
- A1 also needs a Postgres that runs the tenant migrations, `pgvector` and the schema-per-tenant layout inside the host's process.
- A2 rewrites every call site on the hot path before the first embedded turn runs. It is the largest change this plan could make, and it buys no feature on the full stack.
- Both boot the coordination a single process does not need: 128 logical shards, leases, heartbeats, recovery scans and the registered background tasks of Plan 180.
- Neither exposes a smaller surface. `createEngine` would wrap the whole platform.

### Option B — a single-process runtime that drops the coordination

The engine runs the agent loop directly. It keeps a session's steps in a `Map`, calls each step's handler in order, and feeds each result to the next turn. Nothing is a stream, a lease or a shard.

What B buys:

- The engine's dependency closure is the turn kernel, the AI client, the payload store and the tool handlers. It carries no Redis, Postgres, OpenTelemetry exporter or background task.
- Step timeouts and retry backoff are plain timers the engine owns and clears on `close()`.
- `createEngine` exposes a small surface the full stack does not have to share.

What B costs:

- A second driver of the loop exists, and it can drift from the orchestrator. That is the main cost.
- The orchestrator's interpretation of a decision must leave `applyAgentDecision.ts` and the turn helpers for a shared package. That extraction touches the full stack's hot path once.

### Recommendation: Option B, with one shared kernel

Option B wins, on one condition: the two drivers share every function that reads a definition. The engine and the orchestrator differ only in how they move a step, never in what a step means.

The shared kernel, `@aflow/agent-loop`, holds:

- turn input assembly: the prompt, the history and the tool surface, from `helpers/agentTurn.ts` and `helpers/turnToolSurface.ts`
- the tool mappers that turn an API or MCP definition into a tool spec (`apiToolMapper.ts`, `mcpToolMapper.ts`)
- the agent-turn step handler and its model call, retention and compaction, from `apps/aflow-executor-ai`
- decision normalization, the call signature and the loop guards (`decisionRoleNormalization.ts`, `callSignature.ts`, `toolFailureAccounting.ts`)
- the tool result envelope (`toolResultEnvelope.ts`)

The kernel takes its effects as arguments: an AI client factory, a payload store and a definition source. It imports no `ioredis` and no `@aflow/database`. The orchestrator keeps its Redis atomics and Postgres writes around the kernel's calls. The engine keeps a `Map` around the same calls.

Option A loses on fidelity and size. An emulator is a second implementation of Redis, so it drifts as a second loop would. Its drift hides in a storage layer nobody reads as agent behaviour. The parity suite of section 5 measures drift in Option B directly.

## 3. Scope: what embedded mode carries

| Capability                      | First form                                                                     | Later                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Agent turns (`ai.agent.turn`)   | Carried, with the loop guards and compaction of the full stack                 | —                                                                                     |
| Tool steps                      | Carried, each a `StepExecution` with parent and child linkage                  | —                                                                                     |
| MCP tools                       | Carried over stdio, Streamable HTTP or the SDK's in-memory transport           | OAuth consent and elicitation, with pauses                                            |
| API tools                       | Carried from M2, with credentials from the host's callback                     | The write-approval gate, with pauses                                                  |
| HITL pauses                     | Not carried. A step that pauses fails with `embedded_pause_unsupported`        | M4: `engine.resume(token, input)`, held in memory                                     |
| Persistence                     | Not carried. Sessions live in memory and end with the process                  | M5: a host-supplied store for sessions and payloads                                   |
| Multi-tenancy                   | Not carried. One fixed tenant and one space, so every message keeps `tenantId` | Not planned. Many tenants is what the full stack is for                               |
| Evals                           | Not carried. Evals run on the full stack against the same definitions          | Not planned. Plan 269 keeps one eval substrate                                        |
| Workflow runs (multi-task)      | Not carried                                                                    | A later plan, once the workflow harness leaves `@aflow/cybernetic-runtime`'s Postgres |
| Platform agents and Store items | Not carried. The host passes its own definitions                               | —                                                                                     |
| Compute, browser, host lanes    | Not carried                                                                    | Not planned in process. Each needs a sandbox or a paired machine                      |

What the first form does not carry, stated once: pauses of any kind, durable state, a second tenant, evals, multi-task workflow runs, the Store, platform agents, the compute sandbox, the browser and the host lane. The engine refuses a definition that names one of them when `createEngine` loads it, not when a turn reaches it.

A skill in the first form is a skill whose one task is an agent task. The engine runs that agent with the tools the skill's bundle defines.

## 4. The public package surface

### The decision: one new published package, closure bundled

`@aflow/engine` joins `CONTRACTS` in `scripts/publishable-contracts.mjs`. Its build bundles its private closure into its own `dist`. `@aflow/lib` and `@aflow/schemas` stay external dependencies at an exact version. The host then shares one copy of the schemas with the engine.

`@aflow/redis`, `@aflow/executor-runtime`, `@aflow/ai-client` and `@aflow/payload-store` stay private. None of them needs to reach npm, because the engine re-exports the part of each a host uses. This follows the rule the publish script states: publish the contract, not the closure.

### Entry points

```text
@aflow/engine
  createEngine({ definitions, credentials, payloads?, models?, logger? }) -> Engine
  Engine.run({ agent, input, signal? }) -> Session
  Session.events                 async iterator of SessionEvent
  Session.result                 promise of the final output or a typed error
  Engine.close()                 aborts every session and clears its timers
  types: EngineOptions, EngineDefinitions, CredentialsCallback, SessionEvent

@aflow/engine/testing
  scriptedModel(turns)           an AIProviderAdapter that replays fixed decisions
```

`definitions` takes `AgentDefinition` values and `SkillBundle` values, parsed with the schemas from `@aflow/schemas`. `payloads` takes `memory` (the default) or a directory for the file backend.

### What stays internal

- `@aflow/agent-loop`: bundled, never published. The host reaches it only through `createEngine`.
- `@aflow/executor-runtime`: the handler contract is bundled. The Redis consumer class moves to `@aflow/executor-transport`, which the engine never imports.
- `@aflow/ai-client`: bundled. The host sees `AIProviderAdapter` only through `@aflow/engine/testing`.
- `@aflow/payload-store`: the memory and file backends are bundled. The GCS and Redis backends move to `@aflow/payload-store/gcs` and `@aflow/payload-store/redis`.
- `@aflow/redis`, `@aflow/database`, `@aflow/cybernetic-runtime` and `@aflow/credential-resolver`: outside the engine's closure. A build guard fails if the engine's bundle imports one of them, `ioredis` or `postgres`.

## 5. One definition, two modes

A definition runs unchanged in both modes because both read it through the same kernel. The host passes the same `AgentDefinition` and `SkillBundle` values to `createEngine` that the full stack installs into a space. The full stack reads them from its database. The engine reads them from a `Map`. The kernel sees the same parsed objects.

Three rules keep them the same.

- A definition carries no mode. No field says embedded or stack, and the schemas gain none.
- An MCP server definition leaves its transport to its binding. The embedded host binds the in-memory transport, and the full stack binds Streamable HTTP.
- Credentials never sit in a definition. The stack resolves them from its credential store, and the engine asks the host's callback.

### The parity suite

A stack-parity test under the engine package's tests runs in the CI test job, which already starts Postgres and Redis. It uses one fixture: a skill bundle with one starter agent, one agent task and one MCP server with one tool, `scene.object.count`. The MCP server runs in the test process. A scripted model returns a decision that calls the tool, then a final answer that quotes the tool's result.

The suite runs the fixture twice.

1. Embedded: `createEngine` with the fixture and the scripted model.
2. Stack: the fixture installed into a test space, run through the orchestrator and the AI and MCP executors on CI's Redis and Postgres, with the same scripted model.

It asserts the two runs agree on:

- the tool call the turn decided, its operation and its arguments
- the step tree, by operation and parent, with ids left out
- the tool result envelope the second turn read
- the final output

The case that fails if the change is wrong: the kernel changes how a decision maps to a tool step on one side only. The step trees then differ, and the suite names the first step that differs.

## 6. Rejected alternatives

- **An in-memory Redis behind the existing code (Option A1).** Rejected in section 2. It re-implements Redis, Lua included, and its drift is silent.
- **Extract interfaces across the hot path (Option A2).** Rejected in section 2. It rewrites 212 files before the first embedded turn, and it keeps the coordination a single process does not need.
- **Ship the local appliance as the embedded answer.** Rejected because it is a stack of containers. The host would still run Postgres, Redis and the services, which is the problem this plan solves.
- **Spawn Redis and Postgres as child processes of the host app.** Rejected because they are separate services in all but name. They need binaries for the host's platform, free ports and cleanup after a crash.
- **A client SDK that calls a running stack over HTTP.** Rejected because it runs nothing in the host's process. It may still be worth building for another consumer, and that is a separate plan.
- **Publish each package of the closure to npm.** Rejected because `scripts/publishable-contracts.mjs` sets the opposite rule. It would make internals a contract and bump six packages in lockstep on every release.
- **Write a fresh agent loop for the engine.** Rejected because the definitions would mean one thing embedded and another on the stack. The shared kernel prevents exactly that.

## 7. Milestones

Each milestone lands on its own and leaves the full stack's behaviour unchanged.

### M0 — the kernel leaves the apps

Move the functions of section 2's list into `@aflow/agent-loop`. Move `SessionEventSchema` into `@aflow/schemas`. Split the Redis consumer class into `@aflow/executor-transport`, and the GCS and Redis payload backends into subpaths. A characterization test pins each function before it moves.

_Exit:_ the orchestrator and the executors import the kernel. `yarn test` passes with no test changed except imports. A guard test fails if `@aflow/agent-loop` imports `ioredis` or `@aflow/database`.

### M1 — one agent turn with one tool call, in process

Build `packages/engine` with `createEngine`, `Engine.run`, `Session.events`, `Session.result` and `Engine.close`. Carry agent turns and MCP tool steps only. Add `scriptedModel` to `@aflow/engine/testing`. Land the embedded half of the parity suite.

_Exit:_ a test in `packages/engine` runs one agent turn that calls one MCP tool over the in-memory transport and returns a final answer. The test runs with no `REDIS_URL` and no `DATABASE_URL` set. The bundle guard finds no `ioredis`, `postgres` or `@google-cloud/storage` import in the engine's `dist`.

### After M1

- **M2 — parity and API tools.** Land the stack half of the parity suite in CI. Carry API tools with the host's credentials. Fold in the MCP gaps qualia3d's Helmsman has reported by then. _Exit:_ the parity suite passes in CI on both modes and fails when one side's mapping changes.
- **M3 — publish and the first consumer.** Add `@aflow/engine` to `CONTRACTS` and publish it. The qualia3d scene assistant moves from the sidecar to the engine with its definitions unchanged. _Exit:_ a project outside this repository installs the engine from the registry and runs the parity fixture. The licence question is decided.
- **M4 — pauses.** A paused step returns a resume token, and `engine.resume(token, input)` continues the session. State stays in memory. _Exit:_ a tool that asks for approval pauses, resumes and completes in both modes of the parity suite.
- **M5 — host-supplied persistence.** The host passes a store for sessions and payloads, so a session survives a restart of the host's process. _Exit:_ a session paused before a restart resumes after it.

## 8. How it is proven

- The parity suite (section 5) fails when the two modes map one definition to different steps.
- The M0 guard fails when the kernel imports Redis or Postgres code.
- The M1 bundle guard fails when the engine's `dist` imports `ioredis`, `postgres`, `@google-cloud/storage` or a private package outside its bundle.
- `node scripts/publishable-contracts.mjs --check` fails when `@aflow/engine` is publishable but undeclared.
- The load-time refusal fails a `createEngine` call whose definitions name a capability section 3 does not carry.
