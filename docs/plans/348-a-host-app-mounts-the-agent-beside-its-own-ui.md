# Plan 348 — A host app mounts the agent beside its own UI

**Status:** M1 slices 1 to 3 are built: `@aflow/agent-client` with the sidecar transport, unpublished. Slice 2 carries a host context on each message after the first, rendered to the model as marked untrusted data. Slice 3 lets a host tell its chats apart under one binding with a chat tag on each session. The built client loads in a browser host on its own, and no host app embeds the chat yet. M0's declared contract is not built. Section 10 records what each milestone holds and where each slice departed from this design. The first consumer's requirements have not arrived yet, and section 9 holds their place.

**Builds on:** Plan 146 (the snapshot and tail mount path), Plan 161 (client server-state and the brokers), Plan 170 (the realtime gateway), Plan 253 (write approvals), Plan 333 D2 (the writing rules), Plan 337 (the decision card), Plan 347 (the engine in the host's process).

**Leaves alone:** the engine and its milestones (Plan 347), the web product's own chat data layer, the AG-UI route, the Action Center, the full stack's coordination and the hosted edition.

## Decision card

**What changes**

- Today: an app that wants an Aflow agent beside its own UI calls the sidecar's HTTP routes and realtime socket by hand. The only chat surface lives in `packages/web-product` and imports `next/*`.
- After: the app installs `@aflow/agent-client` and `@aflow/agent-ui`, mounts `<AgentChat>` and sends what the user is looking at with each message. The same code runs against the sidecar and the embedded engine.

**Why**

- The qualia3d planner's scene assistant needs a chat beside the 3D view. Without a client and a component library, every host rebuilds the session protocol and the transcript.
- The agent must see the planner's view, camera and selection with each message. No field carries per-turn host data to the agent today.
- Plan 347 gives the engine two modes. A host should choose the mode in one line, not write its UI twice.

**What it affects**

- `@aflow/schemas`: new `HostContextSchema`, `HostProposalSchema` and `ProposalOutcomeSchema`, a `hostContext` declaration on `AgentDefinitionSchema` and a `host_context` payload kind.
- `packages/agent-client`, new and public: the client, its sidecar transport and its embedded transport.
- `packages/agent-ui`, new and public: the chat surface, compiled with no Next and no React Query.
- `packages/web-product`: the session-events broker and the realtime client move to `@aflow/agent-client`. The Next-free chat components move to `@aflow/agent-ui`, and the rest split into a view and a container.
- `packages/server-runtime`: `POST /v1/sessions` and `POST /v1/sessions/:sessionId/resume` accept a `hostContext`.
- `apps/aflow-orchestrator` and `@aflow/agent-loop` (Plan 347 M0): the turn carries a `HostContext` block for one reply cycle.
- `@aflow/engine` (Plan 347): its session must wait for the next user message. Section 5.3 names this as a requirement on that plan.
- `scripts/publishable-contracts.mjs`: both new packages join `CONTRACTS`.
- The qualia3d planner team: the first consumer.

**Risks**

- The two transports drift, so a host sees different events in each mode. Mitigation: both deliver `SessionEvent` values, one fold derives the client's events, and one conformance suite runs against both.
- Moving chat components out of `packages/web-product` breaks the web product's chat. Mitigation: the move changes imports only, and the existing render tests pass with no change except imports.
- Host context grows every prompt and every stored history. Mitigation: its data reaches only the turns of one reply cycle, and history keeps the host's short summary only.
- A host puts instructions in its host context. Mitigation: the kernel renders it as data under one fixed block key, and it grants no capability.
- The realtime gateway may refuse a host's origin or an API-key principal. Mitigation: M1 runs the sidecar transport from a second origin and names each refusal it meets.
- The requirements from qualia3d change the host context shape or the proposal flow. Mitigation: section 9 lists what each may change, and M0 lands only the general contract.

**Open questions**

- Does the embedded engine carry the wait for the next user message before Plan 347 M4? Recommended: yes, as an amendment to Plan 347 M1. A chat is the first consumer, and this wait holds nothing a restart would lose.
- Must the embedded agent carry memory and web search to count as a full Aflow agent? Recommended: yes, as Plan 347 milestones after M3. Until then the planner runs the full agent on the sidecar.
- Does the planner run the engine in the same process as its UI? Recommended: wait for the requirements. Section 9 names the bridge transport a split would need.
- Must a proposal's outcome reach the agent before the user's next message? Recommended: no. The outcome rides on the next message's host context, and a change that must block is an approval.
- Under which licence does qualia3d link the two new packages? Recommended: the operator decides with Plan 347's licence question, before M4 ships.

**Not done on purpose**

- The web product's space chat keeps its own data layer. It shares components and the broker with the library, not the client.
- No session list, space switcher, routing or memory browser in the library.
- No applet, artifact or surface cards in the library's first form.
- No change to host context in the middle of a reply cycle.
- No change to the AG-UI route.

**Done when**

- A host app with no Next dependency mounts `<AgentChat>` against the sidecar. It streams a reply, shows tool activity and resolves an approval.
- The same host switches to the embedded transport in one line and runs the same conversation.
- One conformance suite runs every client scenario against both transports in CI.
- An agent turn started with a host context carries a `HostContext` block, and the next reply cycle without one carries none.
- The qualia3d planner renders a scene proposal in its own slot, and the agent reads the accept or discard on the next message.

## 1. The problem

An app that wants an Aflow agent beside its own UI has nothing to build on. Plan 347 lets it run the engine in its own process. It still needs three more things.

- A client: start a session, send a message, stream the reply, stop it and reattach to it later. Today a host writes this against `POST /v1/sessions`, `POST /v1/sessions/:sessionId/resume`, the snapshot route and the realtime socket.
- A chat surface it mounts beside its own UI. The only one compiles under Next.
- A way to tell the agent what the user is looking at. The planner's user asks "move this one left", and the agent cannot see what "this one" is.

The first consumer is the qualia3d planner's in-app scene assistant. Its Helmsman is writing the planner's requirements into `design/scene-assistant.md` (qualia3d PR #18). This plan designs against the planner's use case and keeps a section for those requirements.

### What the code says

- The sidecar's session API is `packages/server-runtime/src/routes/runs.ts` under `/v1/sessions`. `POST /` starts a session, `POST /:sessionId/resume` delivers the next message, and `POST /:sessionId/interrupt` and `POST /:sessionId/cancel` stop it. `GET /:sessionId/snapshot` returns the folded state Plan 146 mounts from.
- The resume request already carries one per-turn field. `voiceMode` travels from `runs.ts` through `services/sessions.ts`, the control message in `streamMessages.ts`, `ControlConsumer.ts`, `resumeRun.ts` and the session hot state. `scheduleStep.ts` passes it on, and `helpers/agentTurn.ts` turns it into a `VoiceMode` context block.
- `helpers/agentTurn.ts` (2,108 lines) assembles the turn from keyed context blocks. Each block carries a `cacheHint` of `stable`, `run_stable` or `volatile`. `ToolAvailability`, `LoopWarning` and `InterruptNotice` are volatile blocks today.
- Session events reach the browser over the realtime WebSocket, not over SSE. `session-events-broker.ts` (519 lines) subscribes to the `session.events` topic through `lib/realtimeClient.ts` (637 lines).
- The broker's import closure is three files: itself, `lib/types.ts` and `realtimeClient.ts`. None imports `next`. Two couplings remain. It reads `process.env['NODE_ENV']` and `NEXT_PUBLIC_TENANT_ID`, and the realtime client mints its token at the web app's own `/api/realtime/token` route.
- `@aflow/run-view` depends on `@aflow/schemas` only. `runViewReducer` folds `SessionEvent` values into `RunViewState`, and the server folds the same reducer for the snapshot.
- `@aflow/design-system` imports no `next`. Its dependencies are `@aflow/schemas`, `@phosphor-icons/react` and `framer-motion`. `ChatMessage` and `ChatMessageList` are exported from `@aflow/design-system/aflow`.
- `components/chat` holds about 9,400 lines, tests included. 15 of its modules import nothing outside themselves and React: `ChatInputArea`, `ThinkingBody`, `AwaitingApprovalNotice`, `McpElicitationForm`, `SubflowClusterHeader`, `TranscriptEntranceContext`, `findFirstUnread`, `waitOutcomeLine`, `RunCompletionBanner`, `RunSeparatorLine`, `WaitOutcomeNotice`, `conversation-items`, `runWakeup`, `chat-message-grouping` and `use-chat-run-gating`.
- The rest reach `next/*` or `components/providers.tsx`. `next/link` enters through `ChatHeader`, `InlineFocusedItem` and `markdown-renderer.tsx`. `providers.tsx` imports `next/navigation` and `next/dynamic`, and every component that calls `useApi` or `useSpace` reaches it. `AgentDecisionCard` reaches Next only through `markdown-renderer.tsx`.
- `hooks/use-run-reducer.ts` folds the stream for the chat. It reads `useApi` from `providers.tsx`.
- An AG-UI route exists, `POST /v1/agui/run`, with its projection in `packages/schemas/src/interop/agui/projection.ts`. It starts a session and streams AG-UI events. It cannot deliver a second message, answer an approval or carry host context.
- The full agent's tools include `search.web.search`, `search.web.fetch`, `memory.store.get` and `memory.store.put`, plus the space's API and MCP integrations and skills.
- Plan 347's first engine form runs one `Engine.run` to a result. A step that pauses fails with `embedded_pause_unsupported`. Its first form carries agent turns, MCP tools and, from M2, API tools. It carries no memory, no Store, no platform agents and no pauses, and its table does not list web search.

## 2. The decision: one event source, one fold, two transports

### Option A — a projected protocol, such as AG-UI

The client speaks a published agent-UI protocol. Each transport projects Aflow's events into it, as `projection.ts` does for AG-UI.

What A buys: a host already speaking that protocol plugs in.

What A costs:

- The projection drops what the chat needs. It carries no step tree, no approval to answer and no cursor to reattach from.
- The library could not fold with `runViewReducer`, which reads `SessionEvent`. It would need a second transcript reducer.
- Each transport would project on its own, so the two could disagree silently.

### Option B — the client delivers `SessionEvent` and folds it once

Both transports deliver the same `SessionEvent` values and live delta frames. Plan 347 already moves `SessionEventSchema` into `@aflow/schemas`, and the engine emits it. The client folds the stream with `runViewReducer` and derives its own typed events from the fold.

What B buys:

- The interface is the same in both modes by construction. Transports differ only in how they move events and commands.
- The library reuses the reducer the web product and the snapshot route already use.
- One derivation function maps the fold to client events, and one test suite covers it.

What B costs:

- The host sees a protocol of Aflow's own, not a published one.
- `@aflow/run-view` enters the client's bundled closure.

### Recommendation: Option B

Option B wins because the same fold serves the web product, the snapshot and the library. A host that needs AG-UI keeps the existing route. Section 8 rejects a second AG-UI client.

## 3. The client: `@aflow/agent-client`

### 3.1 The surface

```text
@aflow/agent-client
  createAgentClient({ transport }) -> AgentClient
  AgentClient.start({ agent, text?, hostContext?, chatId?, signal? }) -> Session
  AgentClient.resume(sessionId, { chatId? }) -> Session   reattach: snapshot, then tail
  AgentClient.capabilities                        what this transport carries
  Session.id
  Session.chatId                                  the host's chat, or null (slice 3)
  Session.hostContextKind                         the kind the agent declares, or null
  Session.send({ text, hostContext?, chatId? })   the next user message
  Session.respond(approvalId, response)           answer an approval
  Session.settleProposal(proposalId, outcome)     queue an outcome for the next message
  Session.interrupt()                             stop the reply in flight, keep the session
  Session.stop()                                  end the session
  Session.events                                  async iterator of AgentClientEvent
  Session.subscribe(listener) -> unsubscribe
  Session.getState() -> RunViewState              for useSyncExternalStore
  Session.readPayload(ref) -> unknown
  Session.detach()                                release the stream, leave the session running
  types: AgentClient, Session, AgentClientEvent, AgentTransport, ClientCapabilities

@aflow/agent-client/sidecar
  sidecarTransport({ baseUrl, spaceId, tenantId, credential, mintRealtimeToken? })

@aflow/agent-client/embedded
  embeddedTransport(engine)                       @aflow/engine is a peer dependency

@aflow/agent-client/testing
  conformanceSuite(makeTransport)                 the section 7 scenarios
```

`agent` names an agent the transport knows. On the sidecar it is a `custom-agent` id or a slug pair, as `StartSessionRequestSchema` takes. In the engine it is an id from the definitions passed to `createEngine`.

`resume` and `send` mean different things, and the names follow the host's view. `AgentClient.resume` reattaches to a session that exists. `Session.send` delivers the next message, which the sidecar's API calls `resume`.

### 3.2 The event model

The client emits `AgentClientEvent`, a discriminated union in `@aflow/schemas` under `client/`. Each event carries `sessionId`, `at` and `cursor`.

| Event                | Carries                                                                                                      | Derived from                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `status`             | `running`, `waiting_for_user`, `waiting_for_approval`, `completed`, `failed`, `cancelled`, and a typed error | session lifecycle events                                    |
| `message.user`       | message id, text, host context summary                                                                       | the user message in the fold                                |
| `message.delta`      | message id, the text so far                                                                                  | live delta frames, which carry no cursor                    |
| `message.assistant`  | message id, the final text                                                                                   | the agent turn's reply in the fold                          |
| `tool.started`       | step execution id, operation, label, parent step                                                             | `StepStarted` of a tool step                                |
| `tool.finished`      | step execution id, `succeeded` or `failed`, output ref, error                                                | `StepSucceeded` or `StepFailed` of a tool step              |
| `approval.requested` | approval id, kind, title, body, review data, response schema                                                 | `StepPaused`, `SessionPaused` and `McpElicitationRequested` |
| `approval.settled`   | approval id, outcome                                                                                         | the resume or the elicitation's resolution                  |
| `proposal`           | proposal id, kind, title, summary, data, step execution id                                                   | a tool output that parses as `HostProposalSchema`           |
| `notice`             | code, text                                                                                                   | loop warnings, guardrail violations, stalls                 |

An approval's `kind` is one of `human_input`, `human_approval`, `write_approval` and `mcp_elicitation`. Labels come from `op-labels.ts` in `@aflow/run-view`, as the web product reads them.

A cursor is opaque to the host. On the sidecar it is the session stream's event id. In the engine it is a sequence number per session.

`deriveClientEvents(previous, next)` compares two `RunViewState` values and returns the events between them. A live delta frame never enters the fold, as in `use-run-reducer.ts` today, so `deriveDeltaEvent(frame)` turns it into `message.delta`. Both are pure, and they are the only places a client event is made.

### 3.3 The transport contract

A transport moves events in and commands out. It interprets nothing.

```text
AgentTransport
  capabilities: ClientCapabilities
  start(request) -> { sessionId, hostContextKind }
  send(sessionId, request) -> void
  respond(sessionId, approval, response) -> void
  interrupt(sessionId) -> void
  stop(sessionId) -> void
  snapshot(sessionId) -> { state: RunViewState, cursor, hostContextKind }
  subscribe(sessionId, cursor, sink) -> unsubscribe     sink takes SessionEvent and LiveDeltaFrame
  readPayload(ref) -> unknown
```

`hostContextKind` is the `kind` of the agent's `hostContext` declaration, or null when it declares none. The sidecar reads it from the agent's definition and returns it in the start response and the snapshot. The engine reads it from the definition passed to `createEngine`. Section 6 says what the client does with it.

`ClientCapabilities` states what the agent behind the transport carries: `approvals`, `memory`, `webSearch`, `integrations`, `skills` and `reattachAfterRestart`. The library reads it to hide what cannot happen.

### 3.4 How each call maps

| Client call                  | Sidecar                                                                       | Embedded (Plan 347)                                             |
| ---------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `start`                      | `POST /v1/sessions` with `target`, `input`, `hostContext` and `chatId`        | `engine.run({ agent, input, hostContext, signal })`             |
| `send`                       | `POST /v1/sessions/:sessionId/resume` with the paused step's id and `chatId`  | `session.send(input, hostContext)`, the section 5.3 requirement |
| `respond`, input or approval | `POST /v1/sessions/:sessionId/resume` with the paused step's id and `chatId`  | Refused until Plan 347 M4, then `engine.resume(token, input)`   |
| `respond`, write             | `POST /v1/spaces/:spaceId/action-center/:itemId/resolve`                      | Refused until Plan 347 M4                                       |
| `respond`, elicitation       | `POST /v1/sessions/:sessionId/elicitations/:elicitationId/respond`            | Refused until Plan 347 M4                                       |
| `interrupt`                  | `POST /v1/sessions/:sessionId/interrupt`                                      | Abort the reply cycle's signal and keep the session             |
| `stop`                       | `POST /v1/sessions/:sessionId/cancel`                                         | Abort the session and drop its payloads                         |
| `snapshot`                   | `GET /v1/sessions/:sessionId/snapshot`                                        | Fold the engine's retained events                               |
| `subscribe`                  | The realtime topic `session.events` from the cursor, through the moved broker | The engine session's event iterator from the cursor             |
| `readPayload`                | `GET /v1/payloads?ref=`                                                       | The engine's payload store                                      |

A refused call rejects with a typed error that names the capability, such as `approvals_unsupported`. It never fails silently.

On the sidecar, `credential` is a callback that returns a bearer credential. The transport mints realtime tokens with it at `POST /v1/realtime/token`. The web product passes `mintRealtimeToken` to keep its own BFF route.

In the engine, sessions live in memory. `AgentClient.resume` works for the life of the host's process. After a restart it rejects with `session_not_found` until Plan 347 M5.

## 4. The component library: `@aflow/agent-ui`

### 4.1 The surface

```text
@aflow/agent-ui
  <AgentChat client session? agent hostContext? slots? labels? />
  useAgentSession(client, { sessionId? | agent }) -> { state, events, session }
  <AgentChatProvider client>                      for a host composing its own layout
  slots:
    proposal: { kind -> (proposal, { accept, discard }) }   the host renders its own card
    toolResult: { operation -> (step) }                     optional, overrides one tool's row
    link(href, children)                           replaces next/link
    emptyState, composerAccessory, header
@aflow/agent-ui/styles.css                        design-system tokens, scoped to the root
```

`hostContext` is a callback the library calls when the user sends. The planner returns the view, camera and selection at that moment.

`useAgentSession` reads the session through `useSyncExternalStore` over `Session.subscribe` and `Session.getState`. It needs no React Query.

### 4.2 What it renders

- Streaming replies: `message.delta` updates the reply in flight, and `message.assistant` replaces it.
- Session resume: `AgentChat` takes a `session` id and calls `AgentClient.resume`. The transcript renders from the snapshot before the tail arrives.
- Tool activity: one row per tool step with its label and outcome, grouped as `InterimGroup` groups them today.
- Approvals: a built-in card for each approval kind, showing the call it holds and the person's answer.
- Host cards: a `proposal` event renders through `slots.proposal[kind]`. A proposal with no slot renders its title and summary.
- Notices: loop warnings, guardrail refusals and refused capabilities, each in plain words.

### 4.3 What is reused

- **The run-view reducer**, unchanged. The client folds with `runViewReducer`, and the library renders `RunViewState`. Both bundle `@aflow/run-view`.
- **The design system**, unchanged. The library uses its primitives and `ChatMessage`, and it bundles `@aflow/design-system` with its CSS. The tokens are scoped under the chat's root class, so the host's styles stay its own.
- **The session-events broker**, moved. `session-events-broker.ts` and `realtimeClient.ts` move into `@aflow/agent-client/sidecar`. The web product imports them from there, and no copy stays behind.
- **The 15 Next-free chat modules**, moved as they are into `packages/agent-ui`. The web product imports them from there.

### 4.4 What is separated, and how

- **The broker's environment reads.** `NEXT_PUBLIC_TENANT_ID` becomes the transport's `tenantId`. `process.env['NODE_ENV']` becomes a `dev` flag the caller passes. A host bundled by Vite has no `process`, and the read would throw there.
- **The realtime token mint.** `realtimeClient.ts` takes a `mintRealtimeToken` function. The web product passes one that calls `/api/realtime/token`. The sidecar transport's default calls `POST /v1/realtime/token` with the host's credential.
- **`next/link` in `markdown-renderer.tsx`.** The renderer reads a `Link` component from a `LinkProvider`. The web product provides `next/link`, and the library provides the host's `link` slot or a plain anchor. `markdown-renderer.tsx` and `AgentDecisionCard` then move to the library.
- **Components that call `useApi`, `useSpace` or React Query.** Each splits into a view that takes data and callbacks as props and a container that binds them. `MessageWithCopy`, `ContentRenderer`, `HitlInline`, `ChatMessages` and `InlineFocusedProposal` split this way. The views move to the library. The web product keeps its containers, bound to `useApi` and the Action Center broker. The library binds the same views to `Session`.
- **Payload reads.** `fetchPayload` becomes a `PayloadReader` context. The web product binds it to its API, and the library binds it to `Session.readPayload`.
- **What stays in the web product.** `ChatHeader`, `use-chat-session`, `AgentChatHistory`, `ChatConversationTitle`, `InlineFocusedItem`, `InlineUiCards` and `WorkbenchDock` route, list sessions or render applets. The library carries none of them.

`packages/agent-ui` compiles under `moduleResolution: "Bundler"` with the repository's strictness. A guard test walks its import closure and fails on `next`, `@tanstack/react-query` or `packages/web-product`.

## 5. The host-context contract

### 5.1 Shape

```text
HostContextSchema
  kind          string, dotted, host-owned          e.g. qualia3d.planner.view
  summary       string up to 8,000 characters       kept in history with the message
  data          JSON value                          reaches the reply cycle's turns only
  capturedAt    epoch ms, host clock
  proposalOutcomes?  ProposalOutcome[] up to 200     outcomes settled since the last message

ProposalOutcomeSchema
  proposalId, outcome (accepted | discarded | edited), note? up to 8,000 characters

AgentDefinition.hostContext?
  kind          the kind this agent accepts
  schema        JSON Schema for data
  description   what the agent reads it for
```

The agent's definition declares the host context it accepts. The schema's field descriptions teach the agent what `camera.target` or `selection` means, so no prompt prose carries it. A definition with no declaration accepts no host context, and a message carrying one is refused with the kind it named. A message without a host context is accepted for any agent. Section 6 says what then happens to queued proposal outcomes.

A planner message could carry this host context.

```json
{
  "kind": "qualia3d.planner.view",
  "summary": "Plan view, level 2. Two walls selected.",
  "data": {
    "view": { "mode": "plan", "level": 2 },
    "camera": { "position": [4.2, 9.0, 3.1], "target": [4.2, 0, 3.1], "fov": 50 },
    "selection": [
      { "id": "wall-17", "type": "wall" },
      { "id": "wall-18", "type": "wall" }
    ]
  },
  "capturedAt": 1796515200000
}
```

The serialized host context has a ceiling of 256 KB. It is a storage ceiling, set wide. A larger one is refused with its size and the ceiling.

### 5.2 Transport on the sidecar

1. `POST /v1/sessions` and `POST /v1/sessions/:sessionId/resume` accept `hostContext`. The route parses it with `HostContextSchema` and validates `data` against the agent's declared schema. A failure is a 400 naming the JSON path.
2. The route stores it with `PayloadStore.store()` as kind `host_context`. A small one is an inline ref, by the existing rule.
3. The start and resume control messages in `streamMessages.ts` carry `hostContextRef`, beside `voiceMode`.
4. `startRun` and `resumeRun` write `hostContextRef` to the session hot state, as they write `voiceMode`.
5. `scheduleStep` passes the ref to the agent turn. Turn assembly reads it and adds one `HostContext` block.

### 5.3 Transport in the engine

`Session.send({ text, hostContext })` validates as the route does and stores the host context in the engine's payload store. The kernel's turn assembly reads it and adds the same block.

This needs one thing Plan 347 does not yet give. An engine session must wait for the next user message instead of ending. In the full stack that wait is a pause, and Plan 347's first form fails every pause. This plan asks Plan 347 to carry this one wait from M1. It holds a promise in memory and nothing more.

### 5.4 Lifetime and placement

- A host context lives for one reply cycle. The cycle starts with the user's message and ends when the session waits for the user again.
- Every agent turn in the cycle sees the same `HostContext` block. Tool results arrive between those turns, and the view the user asked about stays the agent's frame.
- The block is `volatile` and sits after the run-stable blocks, so it never invalidates the cached prefix.
- At the cycle's end the ref leaves the hot state. The next cycle has no block unless its message carries one.
- History keeps `summary` beside the user's message. The agent can then read "two walls selected" ten messages later without the camera data.
- Each agent turn's step input keeps `hostContextRef`. `inspect_session` and the parity suite can then show what the agent saw.
- The host context cannot change during a cycle. A camera moved while the agent works reaches the next message.

### 5.5 How it reaches the agent

Turn assembly lives in `@aflow/agent-loop` after Plan 347 M0, and the block is written there once. Both modes then render the same block from the same ref. The kernel renders `data` as JSON under the key `HostContext`, with `kind` and `capturedAt`. It grants no capability and changes no tool surface. The agent reads it as it reads the user's message: as what the user supplied.

If M0 of this plan lands before Plan 347 M0, the block is written in `helpers/agentTurn.ts` and moves with the rest of turn assembly.

## 6. A full Aflow agent behind the chat

The add-on agent is a full Aflow agent. On the sidecar it is a space agent with the space's integrations, memory, skills, `search.web.search` and `search.web.fetch`. It is not a loop over the host's tools. That has five consequences.

- **The host's tools are one integration among many.** The planner exposes its scene operations as an MCP server bound in the space. The agent may also search the web, read memory or run a skill in the same reply cycle. Tool activity must therefore render any operation, not a fixed list.
- **Approvals are real and come from Aflow.** A write to a gated API endpoint pauses for a `write_approval` (Plan 253). An MCP tool may ask for input by elicitation. A skill may ask for `human_approval`. The library renders each with a built-in card, and `Session.respond` answers it. The host does not choose which calls need approval. The space's write policy does.
- **Proposals are the host's, approvals are Aflow's.** A proposal is a tool result the host applies to its own state, such as a scene change. It does not pause the agent. An approval pauses the agent until the person answers. The planner's accept and discard are proposals. If the planner needs the agent to wait for one, that tool asks for an approval instead.
- **Memory shows as activity, not as a browser.** A `memory.store.put` renders as a row saying what was saved and where. The library offers no memory editor. A host that sets `aflowAppUrl` gets a link that opens the path in Aflow's own memory view.
- **What the embedded agent carries is smaller.** Plan 347's first form carries no memory, Store, pauses or platform agents, and it does not list web search. The interface stays the same, and `ClientCapabilities` says what is missing. The library hides the approval cards and the memory link when the capability is absent. A tool that would pause fails the cycle with `embedded_pause_unsupported`, and the library shows that error in plain words.

### Proposals in detail

A host tool returns a proposal in its output.

```text
HostProposalSchema
  hostProposal
    id         stable per proposal
    kind       dotted, host-owned          e.g. qualia3d.scene.change
    title      string
    summary    string up to 8,000 characters
    data       JSON value the host's card reads
```

The client emits `proposal` when a tool step's output parses as this schema. The library renders `slots.proposal[kind]` with `accept` and `discard` callbacks. The host applies the change to its own state, then calls `Session.settleProposal`. The client queues the outcome and attaches it to the next message's `proposalOutcomes`. The agent reads it in that cycle's `HostContext` block.

The tool's output description says the proposal waits on the user. The agent reads that on its next turn, so no prompt prose explains it.

### Outcomes without a host context

Outcomes travel only inside a host context. Two cases leave them with no context to travel in. The client handles both before anything leaves it, so both transports behave the same.

**The agent declares no host context.** `Session.hostContextKind` is null. `Session.settleProposal` rejects with `host_context_undeclared` and queues nothing.

- The outcome is refused, not dropped. A dropped outcome would fail silently, and section 3.4 rules that out.
- A queued outcome would wait forever. No message to this agent may carry a host context, so the outcome has no channel.
- The refusal reaches the host when it acts. A host that wants the agent to read accept and discard declares a host context in the agent's definition.
- The host's change is already applied, because the host applies it before it calls `settleProposal`. The refusal says only that the agent will not learn the outcome.
- The library still renders the proposal slot, and `accept` and `discard` still apply the host's change. It does not call `settleProposal`. It shows one `notice` with code `host_context_undeclared` the first time a proposal is settled.

**The agent declares a host context, and the message carries none.**

- With no outcome queued, the message is accepted. The agent sees no `HostContext` block in that cycle, as section 5.4 says. History keeps no summary beside the message, and `message.user` carries none.
- With outcomes queued, `Session.send` rejects with `host_context_required` and names the number of queued outcomes. The message is not sent, and the queue stays intact. The host sends again with a host context, and the outcomes ride on it.
- The client refuses here because the message would start a cycle on a stale scene. The agent would act without knowing the user accepted a change to the state it works on.
- The client does not build a host context itself. It cannot produce `data` that the host's declared schema accepts. Reusing the last context would show the agent a view the user may have left, which section 8 rejects.
- `<AgentChat>` calls its `hostContext` callback on every send, so the library meets this refusal only when the callback returns nothing. It then shows the error as a `notice` and keeps the composer's text.

## 7. One conformance suite, two transports

`conformanceSuite(makeTransport)` in `@aflow/agent-client/testing` runs each scenario against a transport. CI runs it twice: against the sidecar on CI's Redis and Postgres, and against the engine. Both use Plan 347's scripted model and the parity fixture's in-process MCP server.

The scenarios:

- start, stream deltas, finish: the `message.delta` texts grow, and one `message.assistant` follows
- one tool call: `tool.started` and `tool.finished` name the same step and operation
- host context: the agent turn's `HostContext` block equals the one sent, and the next cycle has none
- a proposal: `proposal` arrives, `settleProposal` queues it, and the next block carries the outcome
- a proposal to an agent with no host context: `settleProposal` rejects with `host_context_undeclared`, and the next message is sent
- a message without a host context: it is sent when no outcome is queued, and it rejects with `host_context_required` when one is
- interrupt: the reply stops, the session stays, and a later `send` succeeds
- stop: `status` turns `cancelled`, and a later `send` rejects
- reattach: `detach`, then `resume`, yields the same `RunViewState` as an unbroken stream
- an approval: the sidecar resolves it, and the engine rejects with `approvals_unsupported` until Plan 347 M4

The case that fails if the design is wrong: a transport delivers an event the other omits, or maps a command differently. The suite then names the first scenario whose derived events differ.

## 8. Rejected alternatives

- **Build the client on AG-UI (Option A).** Rejected in section 2. The projection drops the step tree, approvals and cursors, and it needs a second reducer.
- **Export the web product's chat with Next as a peer dependency.** Rejected because a host on Vite or Electron would install Next to render a transcript. `providers.tsx` would also bring routing and the space model with it.
- **Copy the chat components into the library.** Rejected because the two copies would drift. The repository's rule is one copy in `packages/`.
- **Rebuild the web product's chat on `@aflow/agent-client` now.** Rejected for this plan because it rewrites the product's busiest screen for no user-visible change. It may follow once the library has a consumer.
- **Put host context in the message text.** Rejected because the history would grow with every camera matrix, and nothing could validate it.
- **Store host context on the session for its whole life.** Rejected because the agent would act on a view the user left long ago.
- **Let the host push host context during a reply cycle.** Rejected for the first form because the agent's frame would shift under its own tool loop. The requirements may reopen it.
- **Make proposals pause the agent.** Rejected because the planner's user may decide minutes later, and the embedded engine cannot pause yet. A change that must block uses an approval.

## 9. Requirements from the first consumer — pending

> **Not yet received.** qualia3d's Helmsman is writing the planner's requirements for the client and the component library into `design/scene-assistant.md` (qualia3d PR #18). When they land, this section records them as facts, and the sections they change are edited to match. Until then, every planner detail above is a design assumption.

What each requirement may change:

- **Where the planner runs.** A browser tab cannot host Plan 347's engine with stdio MCP servers. If the planner's UI and engine sit in two processes, M3 adds a bridge transport that carries the same events over a message channel.
- **The host context's fields.** The planner may need more than view, camera and selection, such as units or the active tool. Only the planner's declared schema changes. `HostContextSchema` does not.
- **Mid-cycle updates.** If the planner needs the agent to see the camera move during a reply, section 5.4's rule changes, and a `Session.updateHostContext` joins the surface.
- **The proposal flow.** If accept must reach the agent at once, outcomes gain their own transport call. If one proposal must block, it becomes an approval.
- **Slots and styling.** The planner may need slots this plan does not name, or a theme its tokens cannot express.
- **Session list.** If the planner keeps several conversations, the library gains a list, and the client gains a list call.
- **MCP gaps.** The gaps Plan 347 waits for may add tool or approval kinds the library must render.

## 10. Milestones

Each milestone lands on its own and leaves the web product's behaviour unchanged.

### M0 — the host-context contract on the sidecar

Add `HostContextSchema`, `ProposalOutcomeSchema`, `HostProposalSchema`, the `host_context` payload kind and `AgentDefinition.hostContext` to `@aflow/schemas`. Carry `hostContext` from the two routes to the `HostContext` block, as section 5.2 says.

_Exit:_ a session started with a host context has a `HostContext` block in each agent turn of its first cycle, and none in the second. A message whose `data` breaks the declared schema gets a 400 naming the path.

_State:_ partly built, by M1 slice 2. The resume route carries `hostContext` to every agent turn of its reply cycle, and the next cycle without one carries none. Still owed: `kind`, `summary` and `capturedAt`, `AgentDefinition.hostContext` and the check of `data` against it, the start route, the summary in history, and proposals.

### M1 — the client and the sidecar transport

Build `packages/agent-client` with the surface of section 3, the event derivation and the sidecar transport. Move the broker and the realtime client into it, and point the web product at them.

_Exit:_ the conformance suite passes against the sidecar in CI. The web product's broker tests pass with imports changed only. A host page on a second origin streams a session, or the refusal it meets is named and fixed.

_State:_ M1 runs in slices.

- Slice 1 is built. It holds the client without host context, the event derivation, the sidecar transport, the moved broker and realtime client, and the conformance suite.
- Slice 2 is built. It adds `hostContext` to `send` and the resume route, renders it to the model as marked untrusted data, and adds the host-context conformance scenario.
- Slice 3 is built. It adds `chatId` to `start`, `resume`, `send` and `respond`, carries it on every job of the session and sends it in each MCP call's `_meta`. The resume route and the room route refuse a message, an answer or a post that does not name the session's chat. It adds the two-chats and the approval-in-a-chat conformance scenarios.
- Still owed after M0: `hostContext` on `start`, `Session.hostContextKind`, `Session.settleProposal` and the `proposal` event, with their conformance scenarios.
- The first exit condition is met against `ScriptedSidecar`, an in-process sidecar that folds with `runViewReducer` and speaks the gateway's protocol. A run against a live sidecar on CI's Redis and Postgres is still owed.
- The second exit condition is met. The web product's broker and realtime client tests pass with no line changed, imports included.
- The third exit condition is not met. No host page on a second origin has streamed a session yet.
- The built client loads in a browser host on its own. Until this was fixed, no browser host could load it, so no host app embedded the chat. Two failures in the planner's Vite host showed it. A bare `zod` import from the client resolved to the host's zod 4, which lacks `datetimeRegex`. The `@aflow/schemas` root barrel brought `crypto` and `buffer` into the browser. `src/browserBundle.test.ts` installs the built package beside a zod of another major. It bundles the package with Vite for a browser with every Node built-in refused, and it runs the conformance suite from that bundle with browser globals only. Each decision below names what it rejected and why that lost.
  - **The build bundles every runtime import, zod included.** The published `dist` imports no module a host resolves. The rejected alternative made zod a peer dependency at `^3.25`. It lost because a host's bundler resolves one `zod` for the whole app, so a host on zod 4 cannot install both and still hands the client its own.
  - **Runtime values come from `@aflow/schemas/agent-client`.** The subpath re-exports the values the client and its bundled reducer read, from modules that reach no Node built-in. The client imports values from it and types from the root. The client's build resolves the reducer's root imports to it, and a value the subpath lacks fails that build. The brief's alternative copied `renderUntrustedData` into the client. It lost because the sidecar transport, the scripted sidecar and the reducer read sixteen more values at runtime. A second rejected alternative pointed run-view's own imports at the subpath. It lost because the web product reads run-view's `dist`, and the subpath's bundle would then sit beside its copy of the root. A third marked every schemas module free of side effects, so the bundler would drop the unused ones. It lost because it asserts that of some 350 modules unread, and a module that registers something on load would vanish without an error.
  - **Two schemas modules changed so the subpath reaches no built-in.** `RealtimeTokenResponseSchema` moved to `runtime/realtimeToken.ts`, and `realtimeProtocol.ts` re-exports it. The rejected alternative kept it in place and wrote a matching check in the client. It lost because a hand-written copy of a schema drifts from it, and `realtimeProtocol.ts` reaches 88 modules, `crypto` among them. `ParentInputsRecordSchema` counts UTF-8 bytes with `TextEncoder` instead of `Buffer.byteLength`. The rejected alternative shipped a `buffer` polyfill in the client. It lost because a browser and Node both have `TextEncoder`, which counts the same bytes, and a polyfill adds code for one call.
  - **The entries share chunks.** `.`, `./sidecar` and `./testing` load one `AgentClientError` class and one zod. Before, each entry carried its own, so `instanceof` failed across entries. The rejected alternative kept one file per entry and made `isAgentClientError` compare a brand instead of the class. It lost because each entry would still ship its own zod and reducer, and a host's own `instanceof` would still fail.
  - **The web product imports `./sidecar/external-schemas`.** That entry is the sidecar entry with `@aflow/schemas` left an import of the root, so the web product keeps one copy of the schemas root and of zod. The rejected alternative put the bundled build under the `browser` export condition and the external one under `import`. It lost because Next's Turbopack client build sets `browser` too, and Next 16 has no setting for a custom condition under Turbopack.

#### Slice 1, as built

Slice 1 builds the client, the event model and the sidecar transport before M0, because none of them reads host context. Host context joins as an added parameter in slice 2, so no call a host writes against slice 1 changes. The alternative, M0 first, held the client behind a schema it does not use.

Each place slice 1 departs from this design names the plan's choice, what slice 1 does instead, and why the planned choice lost.

- **`deriveClientEvents` reads the folded event.** Section 3.2 derives every event from two `RunViewState` values. The fold keeps no step's operation, parent or outcome, so tool events read the `SessionEvent` beside the two states. The rejected alternative added those fields to `RunViewState`. It lost because that reducer is the web product's and the snapshot route's too, and every snapshot would carry fields only the client reads.
- **`tool.started` derives from `StepScheduled`.** Section 3.2 names `StepStarted`, and the orchestrator emits none. `tool.started` derives from whichever of the two arrives first for a step. The rejected alternative made the orchestrator emit `StepStarted`. It lost because it changes the event stream every consumer reads, and `StepScheduled` already carries the operation, the step's name and its parent.
- **A live frame enters the fold.** Section 3.2 keeps live frames out of the fold. Slice 1 folds them as `use-run-reducer.ts` does, and `deriveDeltaEvent` reads the reply from the folded state. The rejected alternative kept a reply-so-far beside the fold. It lost because `getState` would then lag the web product's view, and a second accumulator would repeat the reducer's offset handling.
- **Reattach compares the conversation, not message ids.** Section 7 asks for the same `RunViewState` as an unbroken stream. A streamed reply keeps its `streaming-` id, and the same reply folded from a snapshot carries its event's id. The conformance scenario compares role, content, status and the paused step, and the unit reattach test, with no live frame, compares the whole state. The rejected alternative gave the streamed reply its event's id. It lost because the id is set in the shared reducer, which keeps it to hold the web product's React keys stable.
- **A tool's `label` is the step's own name.** Section 3.2 reads labels from `op-labels.ts` in `@aflow/run-view`, which holds no operation names. The rejected alternative moved the web product's `op-labels.ts` into `@aflow/run-view`. It lost because those labels carry design-system icon names, and the move belongs to M2's split of the chat components.
- **No `proposal` event.** Section 3.2 lists one. The rejected alternative defined a provisional proposal shape now. It lost because `HostProposalSchema` is M0's, and a second shape would need a migration when M0 lands.
- **`respond` answers person approvals only.** Section 3.4 maps a write approval to the Action Center's resolve and an elicitation to its own route. Slice 1 answers `human_input` and `human_approval` through the resume route, and rejects the other two with `approval_kind_unsupported`. The rejected alternative called the resolve route from the transport. It lost because a resolve needs the item's compare-and-set origin, which only the Action Center's list carries, and the slice's scope was the session routes.
- **A cursor is the gateway's reader position.** Section 3.2 says a sidecar cursor is the stream's event id. The rejected alternative used the event id. It lost because the gateway refuses to resume from an event id.
- **The broker is a factory.** Section 4.3 moves the broker as it is, a module singleton. The sidecar transport makes one broker per subscription over one shared socket, and the web product holds one instance. The rejected alternative configured the singleton once. It lost because two handles on one session would then share one resume position, and two transports one tenant.
- **The web product keeps two binding files.** Section 4.3 says no copy stays behind. `lib/realtimeClient.ts` and `hooks/session-events-broker.ts` remain, each holding only the web product's instance, its token mint and its environment reads. The rejected alternative pointed every importer at the package. It lost because the token mint and the environment reads need one home in the web product, and keeping the paths kept every test's mock path, so the M1 exit holds with no line changed.
- **The transport carries no `hostContextKind`.** Section 3.3 returns it from `start` and `snapshot`. The rejected alternative returned a null placeholder now. It lost because the agent definition declares no host context before M0, so the field would carry nothing.

These follow the design and are recorded for the reader.

- `@aflow/run-view` is bundled into the package, code and declarations both, as section 2 expects. The package stays `private: true` and out of `CONTRACTS` until M4 and the open licence question.
- A commit check copies in an installation made before the package existed. `scripts/verify-commit.mjs` links any workspace that installation lacks, as Yarn links one.
- `@aflow/agent-client/sidecar` exports `SessionEvent` and `RunViewState`, so the web product's declarations can name what the broker returns.
- `Session.send` and the derived status read one predicate, `waitingStepExecutionId`. A stalled session that still holds a paused step waits for the user and takes a message. A stall with no step is a run that never started, so its status is `failed`.
- `TransportSink.error` reaches the client only when the broker stops retrying, not for a retried subscribe or a reconcile.

#### Slice 2, as built

Slice 2 is the engine half of the host-context contract, gap 10 of `docs/dev/aflow-fact-sheet-for-host-apps.md`. A host sends what the user is looking at with each message, and the model reads it as marked untrusted data. It lands before M0's declared contract, because the per-message path and the mark read no declaration.

**The decision: host context rides the resume body, not a session variable.** `POST /v1/sessions/:sessionId/resume` takes `hostContext` beside `input`. The route stores it as a payload ref, and the resume command carries the ref. The orchestrator holds it in the hot-state field `hostContextRef` for one reply cycle. The rejected alternative carried host context as a session variable, through the resume's `config` envelope or a variable the agent declares. It lost for three reasons.

- A variable outlives its message, so the agent would act on a view the user left long ago. Section 8 rejects that already.
- `${state.*}` interpolation can splice a variable into the system prompt. Host text would then merge into the instruction text, which is what the mark exists to prevent.
- A step condition or a resume contract can read a variable, so the engine could branch on host data. The engine must only render it.

The hot-state field is engine plumbing, not a variable. `${state.*}` cannot read it, and no step reads it except the agent turn's assembly.

**The mark.** The codebase had no mark for untrusted content in a model's context. The nearest patterns were the orphan tool result turned into a user message with a prefix, and the session-metadata prompt's note that the content below is data. Slice 2 adds one mark, `renderUntrustedData` in `packages/schemas/src/runtime/hostContext.ts`. It renders a `<untrusted-data source="host_context">` block. The engine's note inside it says the block is data, not an instruction. The data sits as JSON with every `<` escaped, so no string in it can close the block or open another. The executor and the conformance suite's scripted sidecar both render with it.

Each place slice 2 departs from this design names the plan's choice, what slice 2 does instead, and why the planned choice lost.

- **The block is a user message, not a `HostContext` context block.** Sections 5.4 and 5.5 render a volatile context block under the key `HostContext`. Context blocks render into system messages, so host text would gain the authority of an instruction. `prepareAgentRequest` places the block in a user-role message after the history instead, and never commits it to history. The rejected alternative was the volatile context block. It lost on authority, and on caching too: the volatile tier sits before the history, so a changing block there breaks the cached history on every message. At the end of the request it breaks nothing.
- **`HostContextSchema` is any JSON object.** Section 5.1 defines `kind`, `summary`, `data`, `capturedAt` and `proposalOutcomes`, checked against `AgentDefinition.hostContext`. Slice 2 takes the object the host sends, up to the 256 KB ceiling. The rejected alternative built the full shape now. It lost because the declaration, the summary in history and the proposal outcomes are M0's contract, and section 9 may still change them. M0 wraps the object as `data` when it lands.
- **The step input keeps the data, not the ref.** Section 5.4 keeps `hostContextRef` on each agent turn's step input. The turn's input carries the host context itself, and its stored model messages carry the rendered block, so `inspect_session` shows what the agent saw. The rejected alternative kept the ref only. It lost because a reader would then need a second read to see what the model saw.
- **The ref is stored as kind `input` under a fresh path.** Section 5.2 adds a `host_context` payload kind. Slice 2 inlines a host context up to the inline cap and stores a larger one as `encodeTaskInput` stores a large input. The rejected alternative added the kind. It lost because a fresh path per message already keeps two messages apart, and no reader asks for the kind.
- **The start route takes no host context.** Section 5.2 carries it on both routes. Slice 2's scope was the resume route and `Session.send`, so the first message reaches the agent without one. The start route joins with M0.

These follow the design and are recorded for the reader.

- A message starts a reply cycle. It answers a step a person answers with a message: the agent turn, the agent's question (`user.interaction.ask`, where `human.chat.ask` pauses, or `user.input.request`), or a `signal_blocked` pause. `resumeStartsReplyCycle` in the orchestrator's `helpers/hostContext.ts` names these. It writes its ref, or clears the field when it carried none. A resume of the agent turn that carries no message, such as a scheduled continuation, clears it too.
- A resume of another step, such as an approval's decision, continues the cycle and keeps its ref. The host context cannot change during a cycle, so a host context that resume carries is ignored and logged.
- Both rules are `hostContextAfterResume` in `packages/schemas/src/runtime/hostContext.ts`. The orchestrator applies it to the ref, and the conformance suite's sidecar to the host context.
- A message routed to a paused child session carries its host context to the child.
- A message queued while the conversation waits on a workflow run starts the reply cycle that run's ending wakes. It writes its ref, or clears the previous cycle's ref when it carried none. Where several messages queue, the last one's host context stands.
- A ref the orchestrator cannot read leaves the turn without a block. The message still reaches the agent.
- A log line names a host-context ref by its shape only: inline or stored, and for an inline one its size and top-level key names. An inline ref is the host's data in base64, so the ref itself never reaches the log.
- `ConformanceHarness` gains `turnContexts`, what the model received for each agent turn. The host-context scenario sends a host context holding an injection attempt with a `[tool]` prompt. It checks that each agent turn of the cycle carries the block once, in a user message, with the injection only inside it. A second message with an `[approval]` prompt checks that the turn after the answer keeps that message's block. A last message without one checks that its cycle carries none.
- `ScriptedSidecar` places the block with the executor's own `appendHostContextMessage` and keeps it with the orchestrator's own `hostContextAfterResume`. A regression in either rule therefore fails the scenario. A regression in how the executor or the orchestrator calls them is caught by their own tests, and a run against a live sidecar is still owed.

#### Slice 3, as built

Slice 3 closes gap 2 of `docs/dev/aflow-fact-sheet-for-host-apps.md`. The planner mints one token per chat to scope its budget and mode. Before slice 3, a binding had one space credential, and nothing told the host's MCP server which chat a call came from. Two chats under one binding now reach the host's server as two scopes.

**The decision: a chat tag on the session, not a credential per session.** `POST /v1/sessions` takes an optional `chatId` (`ChatIdSchema` in `packages/schemas/src/runtime/chatId.ts`). The session holds it in the hot-state field `chatId` for its whole life, and a delegated session inherits its parent's. Every job the session schedules carries it, read from the session's state and never from the step's input. The MCP executor sends it in each `tools/call` as `_meta["aflow/chatId"]`, beside the arguments. The host's server reads it there and scopes per chat what it scopes, such as a budget or a mode.

The rejected alternative took a credential per session. `POST /v1/sessions` would accept a credential or a credential reference, and the connection pool would key on binding and session where a session credential existed. It lost for three reasons.

- The credential rides the connect, not the call. The transport sets `Authorization` when `acquireManaged` in `mcpHandler.ts` opens the pooled MCP session. A credential per chat therefore needs a pooled connection per chat, each with its own `initialize`. The pool holds ten entries, so ten live chats would evict one another, and a host's other bindings with them.
- The credential store's trust model breaks. A space credential lives AES-256-GCM encrypted in `api_credentials`, an operator stores it, and no route returns it. A credential on the start body would live in plain Redis: in the session's hot state, in the start command on the control stream and in every job. Encrypting it there needs a second store with its own key handling.
- The pool key would gain a session component. The key is `m:<tenant>|<server>|<binding>|<space>`, and a binding or definition change closes connections by matching it. A session segment changes every match and every eviction, and the design names no place where the key gains one. That was the recorded risk, and the tag avoids it.

A tag grants nothing in Aflow, so it needs no store. The model cannot read it, write it or name another chat, because it never enters a step's input or a context block. The connection stays one per binding, and the chat travels per call. A host that keeps a budget per chat enforces it at its own server. The session's `HostContext` is untouched, because the chat is identity, not context.

Each place slice 3 departs from this design names the plan's choice, what slice 3 does instead, and why the planned choice lost.

- **`send` names a chat too.** Section 3.1 gave `send` no identity field. `Session.send` and the resume route take an optional `chatId`, and a message naming a chat reaches only that chat's session. The session service refuses another with a 409 `chat_mismatch` before it dispatches anything (`refuseChatMismatch` in `packages/server-runtime/src/services/chatScope.ts`). The rejected alternative left `send` without the field. It lost because a host that routes chat A's message into chat B's session would then spend chat B's scope with no refusal anywhere.
- **A session of a chat refuses a message that names none.** The resume route hands the session service the body's `chatId`, or null when the body names none. A session that carries a chat refuses null as it refuses another chat, and a session with no chat takes it. The platform's own resumes, such as an answered OAuth consent, an Action Center decision or an applet's effect, call the session service with no chat at all and are not checked. They answer a step and speak for no chat. The rejected alternative let a message that names no chat reach any session. It lost because a handle reattached without its chat, or a host calling the route by hand, could then speak in another chat's session with no refusal. The other rejected alternative made the handle adopt the session's chat on `resume`. It lost because the handle would then speak for whatever chat the session id it was given belongs to, so a host that routed to the wrong session would still be let through. The web product's chat sends no chat, so an operator who opens a host's chat session in the web product cannot message it. That holds the rule: only the host speaks for its chats.
- **An answer to an approval names the chat too.** The resume route reads an answer as it reads a message, because both arrive in one body. `Session.respond` therefore hands the transport the handle's chat, and the sidecar transport sends it in the resume body. A refusal maps to `chat_mismatch` as it does for `send`. A handle for chat A cannot answer chat B's approval, and chat B's approval stays open. The rejected alternative exempted answers from the check. It lost because the route cannot tell a person's answer from a message by its body, and an answer advances the session as a message does.
- **A room post names the chat too.** `POST /v1/sessions/:sessionId/messages` takes an optional `chatId` and holds every post to the resume route's rule, with or without `wake`. The agent reads the room at its next turn, so a post that does not wake it still speaks in its chat. The check runs before the post, so a refused message never enters the room and nothing wakes. A session whose hot state has aged out is read from its resting snapshot, as a resume reads it. The wake's own resume then carries no chat, because its post has passed the same check against the same state. The rejected alternative checked the wake path only. It lost because an unwoken post still reaches the agent at the next turn, which a later message from the host would start. A web product user cannot post into a host's chat session either, by the same rule as the resume route.
- **The client refuses before the transport does.** A handle that knows its chat sends for it by default, and `send` with another chat rejects with `chat_mismatch` and makes no request. The rejected alternative left the check to the transport alone. It lost because the message's text would then leave the handle for a session of another chat.
- **The snapshot carries no chat.** `Session.chatId` is the chat `start` named, or the one `resume(sessionId, { chatId })` names. A reattached handle that names none sends no chat, and a session of a chat refuses its messages with `chat_mismatch`. The sidecar transport maps the route's 409 `chat_mismatch` body to that client code. The rejected alternative returned the session's chat in the snapshot. It lost because the snapshot is the web product's too, and the host already holds its own chat ids.

These follow the design and are recorded for the reader.

- The start step's job, every step `scheduleStep` dispatches, a timer's retry and a step waiting for its executor carry the chat. A session that pauses at start for missing variables keeps it. A failed session's state keeps it, so a retry carries it.
- A workflow run a chat's session starts runs no session of that chat, so its tasks carry no chat. Their jobs name the conversation in `startingConversationId`.
- The API executor receives the chat on the job and sends it nowhere. An API binding is usually another party's service, and the tag names a host's chat. The host lane's local MCP client sends none either.
- `ChatIdSchema` is printable ASCII with no spaces, up to 256 characters, that does not read as JSON. A Redis stream reader JSON-parses every field, so a chat named `17` would reach the orchestrator as a number. The start command and every job of its session would then fail their schema and be dropped, and the session would never run. The schema refuses a bare number, `true`, `false` and `null`, and an id that starts with `"`, `{` or `[`. A host prefixes a numbered chat, such as `chat-17`. The rejected alternative required a letter or an underscore first. It lost because about six UUIDs in ten start with a digit, and it still let `true`, `false` and `null` through. The rule is a regex on a string schema, so the session hash still reads an id such as `017` back as the string it was.
- `ScriptedSidecar` holds a session's chat and refuses a resume with the session service's own `chatMismatch`, reading a body without `chatId` as the route does. The conformance suite gains "two chats under one binding". It starts two chats from one client and checks that a handle refuses a message for the other chat with `chat_mismatch`. A handle reattached with no chat sends to chat B's session twice, once for chat A and once for no chat. The scenario checks that the transport refuses both with `chat_mismatch`, and that each session holds only its own chat's messages. A second scenario, "an approval in a chat's session", answers an approval through chat B's own handle. It first checks that a handle for chat A answering it is refused with `chat_mismatch` and leaves the approval open.
- Tests cover the resume route, the room route (`sessionRoomChatId.test.ts`), the session service's refusal, the hash round trip, the job stamp, the delegation and the client. `mcpChatScope.test.ts` runs a real MCP server that keeps a budget per chat under one binding. It checks that chat A spends and reads only chat A's budget, and that both chats share one `initialize`. It also checks that arguments the agent writes cannot name another chat.

### M2 — the component library

Build `packages/agent-ui`. Move the Next-free modules, split the views from their containers and add the `LinkProvider` and `PayloadReader` contexts. Land the closure guard.

_Exit:_ a fixture app built by Vite, with no `next` installed, mounts `<AgentChat>` against the sidecar. It streams a reply, shows a tool row, answers an approval and renders a proposal through a slot. The web product's chat render tests pass with imports changed only.

_State:_ not started. It moves the web product's `op-labels.ts`, which M1 slice 1 left in place.

### After M2

- **M3 — the embedded transport.** Build `embeddedTransport` once Plan 347 M1 carries the wait for the next message. _Exit:_ the conformance suite passes against the engine, with the approval scenario rejecting as section 7 says.
- **M4 — the first consumer and publication.** Add both packages to `CONTRACTS` and publish them, once the operator has answered the licence question. The qualia3d planner mounts `<AgentChat>` with its scene proposal slot. _Exit:_ a project outside this repository installs both packages from the registry and runs the conformance suite. Section 9 holds the planner's requirements as facts. _State:_ not started. `@aflow/agent-client` exists, `private: true`, and `scripts/publishable-contracts.mjs` names what it waits on.
- **M5 — approvals in the engine.** Follows Plan 347 M4. _Exit:_ the approval scenario passes against both transports.

## 11. How it is proven

- The conformance suite (section 7) fails when the two transports disagree on any scenario.
- The M0 test fails when a host context outlives its cycle or misses a turn inside it.
- The conformance suite fails when a queued outcome is lost or a message leaves without the host context its outcomes need.
- The closure guard fails when `@aflow/agent-ui` imports `next`, React Query or the web product.
- The Vite fixture build fails when a module in the library needs `process` or a Next subpath.
- `node scripts/publishable-contracts.mjs --check` fails when either package is publishable but undeclared.
