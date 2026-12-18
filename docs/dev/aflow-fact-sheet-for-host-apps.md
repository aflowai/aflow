# Aflow fact sheet for host apps

This sheet answers ten questions a host application asks before it drives an Aflow agent beside
its own process. The first consumer was the qualia3d planner, which needs one real edit through an
Aflow agent that calls the planner's own MCP server. Every answer names the file and line it is read
from. Paths are relative to the root of this repository, and line numbers are those of the commit
this sheet was written against, `eee15811`. Where a later change moved an answer, the answer names
the function instead of the line.

Each answer carries one of three marks:

- **WORKS**: the source does this today.
- **PARTIAL**: part of it works, and the answer says which part.
- **GAP**: the source does not do it today. One sentence says what is missing.

An answer the source does not show is marked GAP too.

## Summary

| #   | Question                                        | Mark    | Short answer                                                                                                          |
| --- | ----------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | Start, base URL, authentication, session routes | WORKS   | `http://127.0.0.1:3000/v1`, `Authorization: Bearer phx_…`, the space in `X-Space-ID`. No dedicated sidecar mode.      |
| 2   | Register and bind an MCP server, loopback URL   | PARTIAL | Local edition: a listed `http://127.0.0.1:<port>/mcp` with a bearer token connects. The hosted edition refuses both.  |
| 3   | Credential storage, one credential per session  | PARTIAL | One credential per binding per space. A session's `chatId` reaches each MCP call's `_meta`, so a server scopes chats. |
| 4   | Agent definition from a host app                | PARTIAL | Inline or published `ai.agent.turn` steps carry instructions, tools and model. No per-chat mode switch.               |
| 5   | Resolved tool list of a session                 | PARTIAL | `GET /v1/sessions/:id/chat-history` returns the last turn's `toolSurface`. Nothing reads it before a turn runs.       |
| 6   | Built-in capabilities                           | PARTIAL | Memory, skills, web and shell are operations the agent lists. Fetched content carries no untrusted mark.              |
| 7   | Session lifecycle over REST and SSE             | PARTIAL | REST start, send, cancel and JSON event pages work. SSE exists only for a session it starts itself.                   |
| 8   | How an MCP tool result reaches the model        | WORKS   | `{content, structuredContent}` as JSON text. `isError: true` fails the step.                                          |
| 9   | MCP sessions per agent session, client name     | WORKS   | One pooled MCP session per binding per executor process, shared by every agent session. `phoenix-mcp-executor`.       |
| 10  | Per-message host context, marked untrusted      | PARTIAL | The resume body takes `hostContext`, rendered as a marked untrusted data block. The start body takes none.            |

## 1. Starting the stack, base URL, authentication, session routes

**Mark: WORKS.** There is no single sidecar entry point. A host app runs the stack beside it in
one of two ways.

- **Appliance.** `docker compose -f docker-compose.local.yml up -d --build`
  (`docs/dev/local-appliance.md:11-16`). The API publishes on `127.0.0.1:${AFLOW_API_PORT:-3000}`
  (`docker-compose.local.yml:227-236`), and the web app on `127.0.0.1:3001`
  (`docker-compose.local.yml:366`).
- **From source.** `yarn start`, which runs `yarn dev:local` once its checks pass
  (`CLAUDE.md:166-167`, `package.json:32-35`). The API port defaults to `3000`
  (`packages/lib/src/applianceBundle.ts:38`, `packages/lib/src/stackPorts.ts:38`).

**Base URL.** Every REST surface sits under `/v1` (`packages/server-runtime/src/app.ts:391`). The
API names its own origin from `API_BASE_URL` and falls back to `http://localhost:<PORT>`
(`packages/server-runtime/src/lib/apiBaseUrl.ts:28-53`). A host app calls
`http://127.0.0.1:3000/v1`.

**Authentication.** A host app sends an API key as `Authorization: Bearer phx_…`.

- The local edition accepts the instance secret or an API key, and never a JWT
  (`packages/server-runtime/src/plugins/localInstanceAuth.ts:1-9`, `:226-237`). A script uses an
  API key so the two credentials stay separately revocable (same file, `:7-9`).
- An API key starts with `phx_` (`packages/server-runtime/src/lib/apiKeys.ts:3`) and is looked up in
  `api_keys` (`packages/server-runtime/src/plugins/auth.ts:920-926`).
- `POST /v1/api-keys` mints one. The body is `{ name, expiresInDays }`. `expiresInDays` defaults to
  90 and is at most 365. The route takes no scopes, so a key carries its owner's full access
  (`packages/server-runtime/src/routes/api-keys.ts:16-37`). The response is
  `{ keyId, key, prefix, name, expiresAt }` (same file, `:38-46`).
- The first key is minted with the instance secret, as `yarn mcp:setup` does
  (`scripts/mcp-local-setup.mjs:365-383`). The source stack keeps the secret in
  `~/.aflow/dev-local/instance.env` (`scripts/mcp-local-setup.mjs:65-72`,
  `docs/dev/local-appliance.md:677-682`).
- An API key may start a session in mode `api` or `mcp`, and not in `chat` or `voice`
  (`packages/server-runtime/src/utils/interactiveUser.ts:57-71`). The default mode is `api`
  (`packages/server-runtime/src/routes/runs.ts:352-354`).

**Space.** Every session and integration route resolves a space from the `X-Space-ID` header or
the `spaceId` query parameter (`packages/server-runtime/src/plugins/space.ts:96-104`, `:311-314`).
`GET /v1/spaces` lists them as `{ spaces: [...] }`
(`packages/server-runtime/src/routes/spaceCrudRoutes.ts:163-176`).

**Session routes.** They are registered at `packages/server-runtime/src/compose/coreSurfaces.ts:89-112`
and `:226-228`.

| Route                                 | Source (`packages/server-runtime/src/routes/…`) |
| ------------------------------------- | ----------------------------------------------- |
| `POST /v1/sessions`                   | `runs.ts:301-560`                               |
| `GET /v1/sessions`                    | `runs.ts:566-612`                               |
| `GET /v1/sessions/:id`                | `runs.ts:805-855`                               |
| `GET /v1/sessions/:id/snapshot`       | `runs.ts:729-803`                               |
| `GET /v1/sessions/:id/chat-history`   | `runs.ts:857-978`                               |
| `POST /v1/sessions/:id/resume`        | `runs.ts:980-1057`                              |
| `POST /v1/sessions/:id/retry`         | `runs.ts:1059-1138`                             |
| `POST /v1/sessions/:id/cancel`        | `runs.ts:1198-1262`                             |
| `POST /v1/sessions/:id/interrupt`     | `runs.ts:1264-1337`                             |
| `GET /v1/sessions/:id/events`         | `events.ts:27-111`                              |
| `POST /v1/agui/run` (SSE, starts one) | `agui.ts:33-236`                                |
| `POST /v1/realtime/token`             | `realtimeToken.ts:172-243`                      |
| `GET /v1/realtime` (WebSocket)        | `realtime.ts:345-372`                           |

Rate limits are per user: 600 reads and 120 mutations a minute
(`packages/server-runtime/src/lib/rateLimitPolicy.ts:20-21`).

## 2. Registering and binding an MCP server

**Mark: WORKS for the loopback URL in the local edition, GAP in the hosted edition.** Registering
works in both. Only the local edition calls a server at `127.0.0.1`.

**Register.** `POST /v1/integrations/mcp/servers` upserts a definition into the request's space
(`packages/server-runtime/src/routes/integrations/mcp-servers.ts:127-168`). The body is
`McpServerDefinitionSchema` without its timestamps (same file, `:134`):

- `serverUrl` is any URL up to 2048 characters (`packages/schemas/src/models/mcpServerDefinition.ts:46`).
- `transport` is `streamable_http`, the only value (same file, `:13`, `:48`).
- `toolFilter.include` is the allowlist. An absent or empty `include` exposes no tool (same file,
  `:20-31`, `:281-299`).

The row is keyed on `(server_id, space_id)` (`packages/cybernetic-runtime/src/mcpIntegrationAdmin.ts:309`).
The write is refused only when the tenant's integration policy is in allowlist mode and does not
list the host (`packages/cybernetic-runtime/src/integrationPolicy/enforce.ts:22-61`,
`packages/database/src/repositories/integrationPolicy.ts:40`).

**Bind.** `POST /v1/integrations/mcp/bindings` upserts a binding into the request's space
(`packages/server-runtime/src/routes/integrations/mcp-bindings.ts:145-213`). The body is
`McpServerBindingSchema` without the fields the test writes: `cachedTools`, `cachedToolsAt`,
`pinnedOrigin` and `sessionMetadata` (same file, `:152-165`). The row is keyed on
`(binding_id, space_id)` (`packages/cybernetic-runtime/src/mcpIntegrationAdmin.ts:472`).

A binding with any auth other than `none` cannot be enabled until it has a pinned origin
(`packages/cybernetic-runtime/src/mcpIntegrationAdmin.ts:157-169`, `:433-435`). Only
`mcp.binding.test` writes the pin and the tool cache
(`packages/schemas/src/models/mcpServerDefinition.ts:230-254`). No REST route runs the test. It
runs as an operation through `POST /v1/sessions` with the `mcp-runner` platform role
(`packages/platform-artifacts/src/capabilityAgents.ts:87-127`,
`packages/platform-artifacts/src/rehearsal/httpRehearsalClient.ts:241-247`).

**Loopback depends on the edition.** Three checks run on a call to `http://127.0.0.1:<port>/mcp`:

1. A managed connect that carries credential headers requires https before anything else
   (`McpHandler.acquireManaged` in `apps/aflow-executor-mcp/src/handlers/mcpHandler.ts`,
   `validateCredentialedUrl` in `packages/network-safety/src/index.ts`). A bearer binding carries
   credential headers.
2. A connect without credentials still runs the address check (`validateUrl`, then
   `resolveAndValidateHost`, same file). `127.0.0.0/8` is labelled `loopback`.
3. The transport sends every later request through the same check (`safeFetchFor`, same file).

Each check reads the definition's private network policy, which `privateNetworkPolicyFor` builds
from the process's edition (`packages/oauth/src/mcpBinding.ts`, `mcpPrivateNetworkPolicy`).

- **Local edition.** The policy carries the URLs the operator lists in `MCP_LOOPBACK_SERVER_URLS`
  (`mcpLoopbackServerUrls` in `packages/schemas/src/models/mcpPrivateNetwork.ts`). The list admits
  nothing on its own. The managed connect passes the policy through `pinOperatorLoopbackUrl` with
  the definition's `serverUrl`. When the list names that exact URL, the result pins it. The pinned
  URL passes the address check, and a credential may travel to it over http. Over http the
  transport dials the validated address, so the token reaches only that address. The `serverUrl`
  grants nothing on its own, because an agent can write it with `mcp.server.upsert`, a bundle
  install or a connector update. The list lives in the process environment, which no operation
  writes. A loopback URL the list does not name is refused before it is dialled, and the refusal
  names the list as its remedy. Any other loopback URL stays refused too: another path or port, a
  redirect, an OAuth discovery document and a token endpoint. OAuth calls read the unpinned policy.
  A name that resolves to loopback, `localhost` included, stays refused, and a credential to any
  other host still requires https. A guard test in `packages/oauth` fails when any other source
  fills the list.
- **Hosted edition.** The policy drops the list, so nothing is pinned. Every loopback address is
  refused, and a credential requires https for every host.

`yarn start` and the appliance run every service as `community-local`
(`scripts/dev-local.ts:52`, `docker-compose.local.yml:50`).

The operator's private network acknowledgment cannot list a loopback host. It refuses one as "a
loopback, link-local, metadata or IPv6 address, which no setting reaches"
(`packages/schemas/src/models/mcpPrivateNetwork.ts:39-49`,
`packages/schemas/src/models/repoBinding.ts:155-167`). The local edition reaches loopback through
`MCP_LOOPBACK_SERVER_URLS` instead. The raw `serverUrl` path of `mcp.tool.call` is disabled in production, and it runs through the
same transport check under the default policy, which refuses loopback in both editions
(`apps/aflow-executor-mcp/src/handlers/mcpHandler.ts:256-265`, `:280-286`, `:1177`).

The host lane reaches MCP servers on the operator's machine, but only by spawning them over stdio
for one operation (`apps/aflow-executor-host/src/localMcpClient.ts:1-13`, `:179`,
`packages/schemas/src/operations/hostRegistrations.ts:240-300`). It does not dial an HTTP URL.

> **GAP in the hosted edition only.** The hosted edition has no path that sends an MCP request to
> a loopback address, and no path that sends an MCP credential over plain http. The local edition
> sends both to a `127.0.0.0/8` dotted quad URL its operator lists in `MCP_LOOPBACK_SERVER_URLS`.

**How long a binding lives.** Until it is deleted. Neither schema has an expiry field
(`packages/schemas/src/models/mcpServerDefinition.ts:38-77`, `:217-274`).
`DELETE /v1/integrations/mcp/bindings/:bindingId` and `DELETE /v1/integrations/mcp/servers/:serverId`
remove them (`packages/server-runtime/src/routes/integrations/mcp-bindings.ts:215-252`,
`packages/server-runtime/src/routes/integrations/mcp-servers.ts:170-208`). A tool cache older than
one hour logs a warning and is still used
(`packages/schemas/src/models/mcpServerDefinition.ts:319`,
`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/turnToolSurface.ts:588-600`).

## 3. Where a binding's credential lives, and one credential per session

**Mark: PARTIAL.** A session takes a chat tag, not a credential.

**Storage.** A bearer binding names a `credentialKey`
(`packages/schemas/src/models/mcpServerDefinition.ts:97-101`).
`PUT /v1/integrations/credentials/:credentialKey` stores the value AES-256-GCM encrypted in the
space's `api_credentials` table, keyed on `(credential_key, space_id)`
(`packages/server-runtime/src/routes/integrations/credentials.ts:61-123`). The body is
`{ value, label, description? }`, and the value is never returned (same file, `:66-76`). The MCP
executor decrypts it per connect and sends `Authorization: Bearer <value>`
(`apps/aflow-executor-mcp/src/handlers/mcpHandler.ts:931-945`, `:1101-1124`).

**Per session.** The credential belongs to the binding, and the binding to the space. A tool call's
input carries `serverId`, `toolName`, `arguments`, an optional `bindingId` and `timeoutMs`, and no
credential (`packages/schemas/src/operations/mcp.ts:23-47`). The pooled connection is keyed by
tenant, server, binding and space, with no session in the key (`poolKeyManaged` in
`apps/aflow-executor-mcp/src/handlers/connectionPool.ts`).

**One chat per session (Plan 348 slice 3).** A host tells its chats apart with a tag, not a
credential.

- `POST /v1/sessions` takes an optional `chatId`: printable ASCII with no spaces, up to 256
  characters (`ChatIdSchema` in `packages/schemas/src/runtime/chatId.ts`). It must not read as JSON,
  because a Redis stream reader parses every field: `17`, `true` and `null` are refused with a 400.
  Name a numbered chat `chat-17`. A UUID is accepted. The session keeps the chat for its whole life,
  and a session it delegates to inherits it.
- Every job the session schedules carries it, read from the session's state and never from the
  step's input. The model cannot read it, write it or name another chat.
- The MCP executor sends it in each `tools/call` as `_meta["aflow/chatId"]`, beside the arguments
  (`chatIdToolCallMeta`, called in `McpHandler.handleManagedCall`). Every chat of a binding shares
  its one pooled MCP session.
- The resume body takes `chatId` too. A session that carries a chat refuses a message naming
  another chat, or naming none, with a 409 `{ "error": "chat_mismatch" }` before anything is
  dispatched (`refuseChatMismatch` in `packages/server-runtime/src/services/chatScope.ts`). So every
  message to a chat's session names its chat, and so does every answer to its approvals. A session
  with no chat takes a message naming none.
- `POST /v1/sessions/:sessionId/messages` takes `chatId` and holds every room post to the same
  rule, waking or not, before the message enters the room.
- `@aflow/agent-client` takes it as `AgentClient.start({ agent, text, chatId })`. `Session.send`
  and `Session.respond` send for the handle's chat, and `send` refuses another with
  `chat_mismatch`.

So a host stores one credential on the binding, starts each chat's session with that chat's id, and
reads the chat from `_meta` in its own MCP server. It scopes a budget or a mode per chat there. A
workflow run a session starts carries no chat on its tasks. The API executor and the host lane's
local MCP client send none.

> **GAP.** A host still cannot hand Aflow one token per chat. A credential per session would need a
> pooled connection per chat and a secret in plain Redis, so Plan 348 slice 3 records the tag
> instead.

## 4. How an agent definition reaches Aflow

**Mark: PARTIAL.** Instructions, tools and model work. A switch per chat does not.

An agent is a list of steps. A conversational agent is one step with operation `ai.agent.turn` and
step type `ai` (`packages/platform-artifacts/src/capabilityAgents.ts:263-300`). A host sends it in
one of two ways:

- **Inline, per session.** `POST /v1/sessions` with `agentConfig: { name?, startStepId?, steps }`
  (`packages/server-runtime/src/routes/runs.ts:74-81`, `:102`). The server builds an ephemeral
  definition and stores no agent row (`packages/server-runtime/src/services/sessions.ts:367-407`).
  The caller needs the editor or admin role in the space
  (`packages/server-runtime/src/routes/runs.ts:362-369`). The inline schema has no field for state
  variables (`packages/server-runtime/src/routes/runs.ts:74-81`).
- **Published, reused.** `POST /v1/agents` takes `{ slug, name, steps, … }` or `{ slug?, definition }`, and
  answers `{ agentId, slug, version, message }`
  (`packages/server-runtime/src/routes/flows.ts:68-133`, `:511-537`). A body with an unknown field
  or a field of the wrong type answers 400, and the message names the field. A step of the `steps`
  form takes `inputPassthrough: false` to make its input its config alone. A session then names it with
  `target: { kind: 'custom-agent', agentId }` or `targetRef: { agentSlug }`
  (`packages/server-runtime/src/routes/runs.ts:83-101`).

The step's `config` is `AgentStepConfigSchema` (`packages/schemas/src/runtime/agentTurn.ts:948-1025`).

| Need          | Field                                                                   | Source                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instructions  | `systemPrompt`                                                          | `agentTurn.ts:958`. Without it a one-line default applies (`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/agentTurn.ts:1440-1451`).   |
| First message | `prompt`                                                                | `agentTurn.ts:960`. It is seeded as the opening turn's input (`apps/aflow-orchestrator/src/services/SessionOrchestrator/lifecycle/startRun.ts:250-273`). |
| Model         | `model`                                                                 | `agentTurn.ts:950`                                                                                                                                       |
| Tools         | `catalog.coreOperations`, `catalog.coreMcpServers`, `catalog.discovery` | `agentTurn.ts:196-252`                                                                                                                                   |

`catalog.coreMcpServers` names MCP server ids. Each turn reads the space's definition and binding,
and promotes the binding's cached tools that pass `toolFilter.include`
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/turnToolSurface.ts:432-645`). A
missing definition, binding or tool cache, or a disabled binding, throws, and the turn gets no tools
(same file, `:515-586`). A core MCP server's tools do not count against the 50-tool pinned cap
(`MAX_PINNED_TOOLS`). Their schemas are bounded instead. For an agent other than the Helmsman, the
core MCP tier may spend at most `MAX_CORE_MCP_SCHEMA_TOKENS` (32,000 estimated schema tokens,
`packages/schemas/src/cybernetic/skillDiscovery.ts`). A turn over that budget fails with
`TOOL_BUDGET_EXCEEDED`. The message names the measured size and the budget. It also names the
largest tools with their sizes, and the largest server where more than one contributes.

**Held and on demand.** An agent that lists `coreMcpServers` holds those servers' tools on every
turn. The space's other enabled MCP bindings stay off the surface, and the agent reaches them on
demand. While one is enabled, the turn carries `catalog.tool.search` and `catalog.tool.promote`, and
its `DiscoverableTools` block names each binding with its tools and toolId form
(`mcp:<bindingId>/<tool>`). A promoted tool is callable on the next turn
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/onDemandMcp.ts`). When the agent's
author did not list those two tools, they reach MCP tools alone: no agent, API tool or platform
operation. The cap and the core MCP budget measure only the held set, and the two added tools sit
outside the cap beside it. An authored `discovery.integrations` or
`discovery.allowedMcpServerIds` replaces this default.

So split a large server into bindings at one URL, each with its own `toolFilter.include`. List the
everyday binding in `coreMcpServers`, and leave the bindings for situational groups enabled. A live
run in space apt115 has proven the held half. Six bindings sat at one URL, and `coreMcpServers` named
`qualia3d` alone. The turn carried 28 tools and 60.8 KB of definitions, met no refusal, and finished
in 21 s. A unit proof holds the on-demand half: the agent promotes `actDoor` from
`qualia3d-interaction`, and its call resolves to that binding (Plan 324 Phase 8). No live run has
proven that half yet. A held set over the budget still does not
start a turn. The planner's full tool server is one: 63 tools and about 34,000 tokens, measured on
2026-12-07.

The Helmsman's core MCP tools are pinned and sit under `MAX_PINNED_SCHEMA_TOKENS`.
The cap still bounds core operations, delegated agents, API endpoints, applet tools and authored
tool steps. It also bounds MCP tools that do not come from `coreMcpServers`: a Runner's
capability-grant MCP tools and the local MCP servers of a machine whose folder the space connects.
Their schemas do not count against the core MCP budget. A turn over the cap fails with `TOOL_BUDGET_EXCEEDED`, and the message names the count
offered and the cap. A pinned connection that does not fit under the cap is dropped: it stays on
demand and the turn runs without it.

**Mode switch.** String values in the step config are resolved against the session's input
variables on every turn
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/agentTurn.ts:756-771`). The
`mcp-runner` agent relies on this. Its start input carries `config`, and its step reads
`${input.operationId}` (`packages/platform-artifacts/src/capabilityAgents.ts:97-125`,
`packages/platform-artifacts/src/rehearsal/httpRehearsalClient.ts:241-247`). A published agent that
declares a variable can therefore take a value at session start. A resume maps its `config` only
onto session variables (`packages/schemas/src/artifact/resumeInputContract.ts:185-207`). The source
shows no step that switches `systemPrompt` or the tool set from such a variable mid-chat.

> **GAP.** No field selects an agent mode per chat or per message, and an inline agent cannot
> declare the variable a start-time switch would read.

## 5. Reading the resolved tool list of a session

**Mark: PARTIAL.**

`GET /v1/sessions/:id/chat-history?stepId=<stepId>` returns the latest turn's `toolSurface`
(`packages/server-runtime/src/routes/runs.ts:857-978`). It is the surface the executor serialised
for the model: `deliveryMode`, `provider`, `model`, `surfaceHash`, and `active[]` entries with
`toolId`, `callName`, `source` (`mcp` for an MCP tool), `operationId`, `description` and the emitted
`parameters` (`packages/schemas/src/runtime/toolSurface.ts:56-102`). The orchestrator admits a tool
call only when its id is on that turn's surface
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/agentTurn.ts:1019-1026`).

> **GAP.** Nothing returns the tool list before the first turn runs, so a host cannot confirm the
> MCP tools resolved until a turn has spent a model call.

## 6. Built-in capabilities

**Mark: PARTIAL.** Each capability is a platform operation. An agent holds one when its catalog
lists it in `coreOperations` or its discovery scope reaches it
(`packages/schemas/src/runtime/agentTurn.ts:196-252`).

| Capability     | Operations                                                                    | Source                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Memory         | `memory.store.query`, `.get`, `.put`, `.patch`, `.delete`, `.mkdir`           | `packages/schemas/src/operations/memory.ts:1050-1348`                                                                        |
| Skills         | `catalog.skill.search`, `workflow.run.start`                                  | `packages/schemas/src/operations/skillDiscovery.ts:4-7`, `packages/schemas/src/operations/workflow/registrations.ts:379-383` |
| Web            | `search.web.search`, `search.web.fetch`                                       | `packages/schemas/src/operations/search.ts:199-201`, `:241-243`                                                              |
| Sandboxed code | `compute.sandbox.exec`, which needs the compute service                       | `packages/schemas/src/operations/compute.ts:543-546`, `docs/dev/local-appliance.md:167-231`                                  |
| Host lane      | `host.file.list`, `.get`, `.put`, `.patch`, `host.process.exec`, `host.mcp.*` | `packages/schemas/src/operations/hostRegistrations.ts:43-156`, `:240-300`, `:373-374`                                        |

**Where a memory entry came from.** `memory.store.get` returns `stat.provenance` with the writing
`actor`, `sessionId` and `stepExecutionId` (`packages/schemas/src/operations/memory.ts:168-174`,
`apps/aflow-executor-memory/src/handlers/memory/stat.ts:19-25`, `:83-84`). The REST read
`GET /v1/memory/docs/:docId` returns a stat without provenance
(`packages/server-runtime/src/routes/memory.ts:27-43`).

> **GAP.** A host reading memory over REST cannot see which session wrote an entry.

**Deleting a memory entry.** `DELETE /v1/memory/docs/:docId` soft-deletes, and
`DELETE /v1/memory/trash/:docId` deletes permanently
(`packages/server-runtime/src/routes/memory.ts:745-760`, `:996`). An agent calls
`memory.store.delete` (`packages/schemas/src/operations/memory.ts:918-945`, `:1288-1291`). The
active-memory register keeps standing notes with `sourceClass` and `sourceSessionId`, and only the
Helmsman's turns receive it (`packages/schemas/src/cybernetic/activeMemory.ts:34-49`,
`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/agentTurn.ts:1453-1470`, `:1584-1586`).

**Fetched content.** `search.web.fetch` returns `content`, `title`, `url` and metadata, with no trust
field (`packages/schemas/src/operations/search.ts:99-124`). A tool result reaches the model as its
JSON text (`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/outputSummary.ts:1027-1029`).
The only untrusted-content statement near a fetch is guidance text in the browser operations'
descriptions (`packages/schemas/src/operations/browser.ts:328-329`).

> **GAP.** Fetched web content and MCP tool output reach the model with no marker that they are
> untrusted.

**Leaving the host lane unbound for one agent.** Host bindings belong to the space, and the gate
checks a host step against the space's bindings
(`packages/server-runtime/src/routes/hostBindings.ts:229`,
`apps/aflow-orchestrator/src/services/SessionOrchestrator/scheduling/scheduleStep.ts:196-235`). No
binding field names an agent. An agent stays off the lane only when its catalog leaves `host.*` out
of `coreOperations` and of its discovery scope (`packages/schemas/src/runtime/agentTurn.ts:196-217`).
`run_step` refuses an operation outside that scope
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/handlers/inlineOps/runStep.ts:131-147`).

> **GAP.** No setting unbinds the host lane for one agent. The agent's own catalog is the only
> exclusion.

## 7. Session lifecycle over REST and SSE

**Mark: PARTIAL.** REST covers start, send, cancel and paging. SSE covers only a session it starts.

| Step      | Call                                                                             | Mark    | Source                                                                                                             |
| --------- | -------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| Start     | `POST /v1/sessions` → `201 { sessionId, status, eventsUrl, traceId, next }`      | WORKS   | `packages/server-runtime/src/routes/runs.ts:160-173`, `:301-560`                                                   |
| Send      | `GET /v1/sessions/:id` for `requiredInput.stepExecutionId`, then `POST …/resume` | WORKS   | `runs.ts:175-201`, `:980-1057`, `apps/aflow-mcp/src/client/FlowRunner.ts:218-241`                                  |
| Resume    | The same `resume` call on a session at rest in `PAUSED`                          | WORKS   | `runs.ts:980-1057`                                                                                                 |
| Interrupt | `POST …/interrupt`. The current step finishes, then the session pauses           | WORKS   | `runs.ts:1264-1337`                                                                                                |
| Cancel    | `POST …/cancel` → `{ status, message }`, or `409` with `currentStatus`           | WORKS   | `runs.ts:1198-1262`                                                                                                |
| End       | No route. Cancel is the only way to close a chat                                 | GAP     | `runs.ts:301-1337` registers no other route that ends a session                                                    |
| Page      | `GET …/events?limit=&after=` → `{ events, nextCursor, hasMore }`                 | WORKS   | `packages/server-runtime/src/routes/events.ts:12-19`, `:27-146`                                                    |
| Live tail | WebSocket `session.events` topic with a cursor                                   | WORKS   | `packages/server-runtime/src/routes/realtime.ts:345-372`, `packages/schemas/src/runtime/realtimeProtocol.ts:22-39` |
| SSE       | `POST /v1/agui/run` with `{ agentId, input?, version? }`                         | PARTIAL | `packages/server-runtime/src/routes/agui.ts:33-236`                                                                |
| Reconnect | `after=<nextCursor>` or `Last-Event-ID`. A `410` means read the snapshot again   | WORKS   | `events.ts:85`, `:114-133`                                                                                         |

**Sending a message.** A paused agent turn's resume contract is in `primary` mode and targets the
turn's chat input variable
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/inputPause.ts:67-76`). `input`
may be the bare text or `{ "input": "<text>" }`
(`packages/schemas/src/artifact/resumeInputContract.ts:92-150`). Input that maps to nothing is
refused with `resume_input_unmapped`, and the session stays paused
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/lifecycle/resumeRun.ts:543-560`).

**Events.** Each event is `{ eventId, eventType, sessionId, stepExecutionId?, timestamp,
sequenceNumber, eventVersion, data, metadata? }` (`packages/schemas/src/runtime/apiEvents.ts:73-89`).
With no cursor, `/events` returns the newest page and walks backward
(`packages/server-runtime/src/routes/events.ts:42-51`). A forward reader starts from the snapshot's
`tailCursor` (`packages/server-runtime/src/routes/runs.ts:729-803`).

**WebSocket.** `POST /v1/realtime/token` with `{ allowedSessionIds? }` returns
`{ token, expiresAt, realtimeUrl }`. The token is single use and lasts 60 seconds
(`packages/server-runtime/src/routes/realtimeToken.ts:14`, `:172-243`). The client opens the socket
with the subprotocols `phoenix.v1` and `phoenix.token.<token>`. It must send an `Origin` header that
`REALTIME_ALLOWED_ORIGINS` or `CORS_ORIGIN` lists
(`packages/server-runtime/src/routes/realtime.ts:264-337`,
`packages/server-runtime/src/routes/realtimeToken.ts:35-47`). It then sends `hello` and `subscribe`
(`packages/schemas/src/runtime/realtimeProtocol.ts:15`, `:131-156`). One user holds at most 16
connections (`packages/server-runtime/src/routes/realtime.ts:45`).

**SSE.** The one SSE route starts a new session from an `agentId` and streams AG-UI events
(`packages/server-runtime/src/routes/agui.ts:41-45`, `:65-86`). It cannot run an inline agent, and
it cannot attach to an existing session. Each event's `id` is a fresh UUID, so a reconnect cannot
name a position (same file, `:157`, `:243-252`).

> **GAP.** There is no SSE stream for an existing session, and no SSE reconnect from a position. A
> host tails by paging `/events` or over the WebSocket.

## 8. How an MCP tool result reaches the model

**Mark: WORKS.**

1. The executor keeps `content[]` with `type`, `text`, `data` and `mimeType` on each block. It keeps
   `structuredContent` when it is an object, and `isError` when it is true
   (`apps/aflow-executor-mcp/src/handlers/mcpHandler.ts:1553-1581`). Other block fields, such as a
   resource link's `uri`, are dropped (same lines).
2. Without `isError`, that object is the step's output (`mcpHandler.ts:1613-1615`). The model reads
   the output's JSON text when it holds at most 12,288 characters
   (`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/outputSummary.ts:21`, `:1027-1029`,
   `packages/schemas/src/runtime/agentTurn.ts:494`). A larger output becomes a capped summary with a
   `/run/outputs/<toolCallId>` path the agent can read (`outputSummary.ts:1047-1075`). Both
   `structuredContent` and `content` appear in that text.
3. With `isError: true`, the step fails with a non-retryable `provider` error. Its message is the
   first text block, and its details carry the content and the arguments sent
   (`mcpHandler.ts:1616-1639`). The model reads a `FAILED` tool result with that error and an
   instruction not to retry
   (`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/toolResultEnvelope.ts:9-61`).

The tool cache keeps each tool's `name`, `description` and `inputSchema`, and no `outputSchema`
(`packages/schemas/src/models/mcpServerDefinition.ts:157-161`).

## 9. MCP sessions per agent session, re-initialisation, client name

**Mark: WORKS.**

- **Count.** Each MCP executor process holds one pool. A managed connection's key is
  `m:<tenant>|<server>|<binding>|<space>`
  (`apps/aflow-executor-mcp/src/handlers/connectionPool.ts:265-272`,
  `apps/aflow-executor-mcp/src/handlers/mcpHandler.ts:171`). Every agent session in the space that
  calls one binding shares that MCP session. An agent session opens none of its own. A session's
  `chatId` travels on each call's `_meta`, not on the connection (§3).
- **Re-initialisation.** A call reuses the pooled client (`mcpHandler.ts:1164-1165`). A new
  `initialize` happens after 5 minutes idle, past 10 pooled entries, after a failed call, after
  `mcp.binding.test`, and after a binding or definition change
  (`connectionPool.ts:52-53`, `mcpHandler.ts:180-206`, `:529`, `:703-706`).
- **Tool listing.** A turn reads the binding's cached tool list from Postgres and keeps it in the
  session for 60 seconds. It sends no `tools/list`
  (`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/turnToolSurface.ts:432-500`).
- **Client name.** `clientInfo` is `{ name: 'phoenix-mcp-executor', version: '1.0.0' }`
  (`mcpHandler.ts:1179-1182`). It declares the `elicitation` capability when the executor has
  Redis (`mcpHandler.ts:1167-1170`). The host lane's stdio client is named `aflow-host`
  (`apps/aflow-executor-host/src/localMcpClient.ts:179`).

## 10. Per-message context and its untrusted mark

**Mark: PARTIAL.**

The resume body is `{ stepExecutionId, input?, inputRef?, voiceMode?, hostContext?, clientMessageId? }`
(`ResumeSessionRequestSchema` in `packages/server-runtime/src/routes/runs.ts`). `hostContext` is
any JSON object up to 256 KB, parsed by `HostContextSchema`
(`packages/schemas/src/runtime/hostContext.ts`). `encodeHostContext` in
`packages/server-runtime/src/services/hostContext.ts` stores it as a payload ref, and the resume
command carries the ref. A message starts a reply cycle, whether it answers an agent turn, the agent's question or a
`signal_blocked` pause, or is queued while the session waits on a workflow run. It writes its ref to the session's hot state, or
clears the field when it carried none (`hostContextRefAfterResume` in
`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/hostContext.ts`). A resume of
another step, such as an approval's decision, keeps the cycle's ref and ignores one it carries.
Every agent turn of that reply cycle reads it. `@aflow/agent-client` sends it with
`Session.send({ text, hostContext })`.

The mark is `renderUntrustedData` in `packages/schemas/src/runtime/hostContext.ts`. It renders the
data as one `<untrusted-data source="host_context">` block. The engine's note inside it says the
block is data and not an instruction. The data sits as JSON with every `<` escaped, so no string in
it can close the block. `prepareAgentRequest` in
`apps/aflow-executor-ai/src/handlers/ai/handlers/agentTurnRequest.ts` places the block in a
user-role message after the history. It never enters the system prompt or a system message, and it
is never committed to history. The engine never branches on the host context.

The start body's `context` holds only `spaceId`, `userId` and `traceId`, and it takes no host
context.

> **PARTIAL.** Every message after the first carries host context, marked as untrusted data. The
> first message, sent with the start call, carries none.

## Worked example: one edit through an Aflow agent

The calls run against the local stack. Replace each `<…>` placeholder.

```bash
export AFLOW=http://127.0.0.1:3000
export KEY='<AFLOW_API_KEY>'          # phx_…
export SPACE='<SPACE_ID>'             # a uuid from GET /v1/spaces
```

### Step 0. Mint a key and find the space (WORKS)

```bash
curl -s -X POST "$AFLOW/v1/api-keys" \
  -H 'Authorization: Bearer <PHOENIX_INSTANCE_SECRET>' \
  -H 'Content-Type: application/json' \
  -d '{"name":"qualia3d-planner","expiresInDays":90}'
# 201 {"keyId":"…","key":"phx_…","prefix":"…","name":"qualia3d-planner","expiresAt":"…"}

curl -s "$AFLOW/v1/spaces" -H "Authorization: Bearer $KEY"
# 200 {"spaces":[{"id":"…", …}]}
```

Sources: `packages/server-runtime/src/routes/api-keys.ts:16-107`,
`packages/server-runtime/src/routes/spaceCrudRoutes.ts:163-176`.

### Step 1. Register and bind the MCP server with a bearer token (WORKS in the local edition)

The operator lists the server's exact URL first, then restarts the stack. Without the line, the
binding test below fails on the loopback address (§2).

```bash
# In the checkout's .env, read at service start:
MCP_LOOPBACK_SERVER_URLS=http://127.0.0.1:<PORT>/mcp
```

Store the token as a space credential. This works.

```bash
curl -s -X PUT "$AFLOW/v1/integrations/credentials/qualia3d-mcp-token" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d '{"value":"<PLANNER_TOKEN>","label":"qualia3d planner MCP token"}'
# 200 {"credentialKey":"qualia3d-mcp-token","status":"ok"}
```

Register the definition. This writes the row. `include` must name the tools the agent may call.

```bash
curl -s -X POST "$AFLOW/v1/integrations/mcp/servers" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d '{
    "serverId": "qualia3d",
    "name": "qualia3d planner",
    "serverUrl": "http://127.0.0.1:<PORT>/mcp",
    "transport": "streamable_http",
    "toolFilter": { "include": ["<TOOL_NAME>"] }
  }'
# 200 {"serverId":"qualia3d","status":"ok"}
```

Create the binding disabled. This writes the row.

```bash
curl -s -X POST "$AFLOW/v1/integrations/mcp/bindings" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d '{
    "bindingId": "qualia3d",
    "serverId": "qualia3d",
    "name": "qualia3d planner",
    "auth": { "type": "bearer", "credentialKey": "qualia3d-mcp-token" },
    "enabled": false
  }'
# 200 {"bindingId":"qualia3d","status":"ok"}
```

Test the binding. This pins its origin, `http://127.0.0.1:<PORT>`, and fills its tool cache
(`McpHandler.refreshBindingCache` in `apps/aflow-executor-mcp/src/handlers/mcpHandler.ts`). The
local edition sends the bearer token over http to the loopback address (§2). The hosted edition
fails the step with `Blocked: credentialed request requires https (got http:)`, and with
`auth.type: 'none'` it fails on the loopback address instead (`validateCredentialedUrl` and
`resolveAndValidateHost` in `packages/network-safety/src/index.ts`).

```bash
curl -s -X POST "$AFLOW/v1/sessions?wait=30s" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d '{
    "mode": "api",
    "target": { "kind": "platform-role", "systemRole": "mcp-runner" },
    "input": { "input": {}, "config": { "operationId": "mcp.binding.test",
                                        "inputs": { "bindingId": "qualia3d" } } }
  }'
# Local edition:  201 {"sessionId":"…","status":"SUCCEEDED", …}
#   The step output lists the server's tools and "pinnedOrigin":"http://127.0.0.1:<PORT>".
# Hosted edition: 201 {"sessionId":"…","status":"FAILED","error":{…},"traceId":"…", …}
```

Enable the binding. Once the test has pinned the origin, the route accepts it. Without a pinned
origin the route answers `400` (`packages/cybernetic-runtime/src/mcpIntegrationAdmin.ts:157-169`,
`:433-435`, `packages/server-runtime/src/routes/integrations/mcp-bindings.ts:204-207`), which is
what the hosted edition answers here.

```bash
curl -s -X POST "$AFLOW/v1/integrations/mcp/bindings" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d '{
    "bindingId": "qualia3d",
    "serverId": "qualia3d",
    "name": "qualia3d planner",
    "auth": { "type": "bearer", "credentialKey": "qualia3d-mcp-token" },
    "enabled": true
  }'
# Local edition:  200 {"bindingId":"qualia3d","status":"ok"}
# Hosted edition: 400 {"error":"Binding \"qualia3d\" has auth.type=\"bearer\" and cannot be enabled without a pinned origin. …"}
```

### Step 2. Start a session of an agent that holds the tools, and send the message (WORKS in the local edition)

The request is valid, and the session starts. The first message rides in the step's `prompt`
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/lifecycle/startRun.ts:250-273`).

```bash
curl -s -X POST "$AFLOW/v1/sessions" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d '{
    "mode": "api",
    "agentConfig": {
      "name": "qualia3d-planner",
      "steps": [{
        "stepId": "agent",
        "type": "ai",
        "operation": "ai.agent.turn",
        "config": {
          "agentRole": "assistant",
          "model": "<MODEL_ID>",
          "systemPrompt": "<PLANNER_INSTRUCTIONS>",
          "prompt": "move the sofa 20 cm left",
          "catalog": { "coreMcpServers": ["qualia3d"] }
        }
      }]
    }
  }'
# 201 {"sessionId":"<SESSION_ID>","status":"…","eventsUrl":"http://…/v1/sessions/<SESSION_ID>/events",
#      "traceId":"…","next":{"kind":"watch_events","eventsUrl":"…"}}
```

The first turn builds its tool surface from the binding Step 1 enabled and the tool cache its test
filled. The tools `include` names reach the model. Each call goes through the same connect as the
test, so it carries the bearer token to the loopback address. In the hosted edition Step 1 leaves
the binding disabled and its cache empty. The turn then throws `core_mcp_binding_disabled`, or
`core_mcp_cache_unpopulated` with an empty tool cache
(`apps/aflow-orchestrator/src/services/SessionOrchestrator/helpers/turnToolSurface.ts:569-586`).

A later message goes through `resume`. This call works once a turn has paused for input.

```bash
SID='<SESSION_ID>'
STEP=$(curl -s "$AFLOW/v1/sessions/$SID" -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  | jq -r '.requiredInput.stepExecutionId')
curl -s -X POST "$AFLOW/v1/sessions/$SID/resume" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d "{\"stepExecutionId\":\"$STEP\",\"input\":{\"input\":\"<NEXT_MESSAGE>\"}}"
# 200 {"status":"RUNNING","traceId":"…","next":{"kind":"watch_events","eventsUrl":"…"}}
```

### Step 3. Stream the events (PARTIAL: pages and WebSocket work, SSE is a GAP)

Page forward from the snapshot's tail. This works. A reconnect is the same call with the last
`nextCursor`.

```bash
CURSOR=$(curl -s "$AFLOW/v1/sessions/$SID/snapshot" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" | jq -r '.tailCursor')
curl -s "$AFLOW/v1/sessions/$SID/events?limit=100&after=$CURSOR" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE"
# 200 {"events":[{"eventId":"…","eventType":"…","sessionId":"…","sequenceNumber":…,"data":{…}}],
#      "nextCursor":"…","hasMore":false}
# 410 {"error":"ReconcileRequired", …} → read the snapshot again
```

Tail over the WebSocket. This works for a client that sends an allowed `Origin`.

```bash
curl -s -X POST "$AFLOW/v1/realtime/token" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d "{\"allowedSessionIds\":[\"$SID\"]}"
# 200 {"token":"<RT_TOKEN>","expiresAt":"…","realtimeUrl":"ws://127.0.0.1:3000/v1/realtime"}
#
# Open ws://127.0.0.1:3000/v1/realtime within 60 s with
#   Sec-WebSocket-Protocol: phoenix.v1, phoenix.token.<RT_TOKEN>
#   Origin: <an origin listed in REALTIME_ALLOWED_ORIGINS or CORS_ORIGIN>
# then send:
#   {"type":"hello","protocolVersion":1,"clientId":"qualia3d","tabId":"planner"}
#   {"type":"subscribe","requestId":"1","topic":{"kind":"session.events",
#     "tenantId":"<TENANT_ID>","sessionId":"<SESSION_ID>","cursor":"<CURSOR>"}}
```

**GAP.** Stream the session over SSE. No route serves SSE for an existing session. The one SSE
route starts its own session from a published agent's `agentId` and cannot resume from a position
(`packages/server-runtime/src/routes/agui.ts:33-86`, `:157`).

```bash
curl -N -X POST "$AFLOW/v1/agui/run" \
  -H "Authorization: Bearer $KEY" -H "X-Space-ID: $SPACE" \
  -H 'Content-Type: application/json' \
  -d '{"agentId":"<PUBLISHED_AGENT_ID>","input":{}}'
# text/event-stream: event: agui_event … event: stream_end
```

## What works today, and what does not

Works today:

- Starting the stack, minting an API key and calling `/v1` with it.
- Registering an MCP definition and binding in a space, and storing its credential.
- In the local edition, calling an MCP server at a listed `http://127.0.0.1:<port>/mcp` with a
  bearer token.
- Defining an agent inline or published, with instructions, model and an MCP tool set.
- Starting, sending to, interrupting and cancelling a session over REST.
- Reading events as JSON pages and over the WebSocket, with a cursor to reconnect from.
- Mapping MCP `content`, `structuredContent` and `isError` into what the model reads.
- Reusing one pooled MCP session per binding, sent as `phoenix-mcp-executor`.
- Telling chats apart under one binding: a session's `chatId` reaches each MCP call's `_meta`.
- Loading the built `@aflow/agent-client` in a browser host on its own. Its `dist` imports no
  module a host resolves, and it bundles its own zod, so a host's zod of another major does not
  reach it. `packages/agent-client/src/browserBundle.test.ts` bundles it with Vite beside such a
  zod, with every Node built-in refused, and runs the conformance suite from that bundle. No host
  app embeds the chat yet: the package is unpublished and `@aflow/agent-ui` is not built (Plan 348
  M2 and M4).

Gaps:

1. **Loopback MCP server in the hosted edition.** The hosted edition sends no MCP request to
   `127.0.0.0/8`, and no MCP credential over http. The local edition sends both only to a server URL
   its operator lists in `MCP_LOOPBACK_SERVER_URLS`, so OAuth against a loopback server is refused in both editions (§2).
2. **Credential per session.** A binding still has one space credential, and nothing takes one per
   chat. A host now starts each chat's session with `chatId`. Its MCP server reads the chat from
   each call's `_meta["aflow/chatId"]` and scopes budgets and modes per chat itself (§3).
3. **Mode switch per chat.** No field switches instructions or tools per chat or per message (§4).
4. **Tool list before a turn.** The resolved tool list is readable only after a turn has run (§5).
5. **Memory provenance over REST.** The REST stat omits who wrote an entry (§6).
6. **Untrusted marker.** Fetched web content and MCP output carry no untrusted marker (§6).
7. **Host lane per agent.** No setting unbinds the host lane for one agent (§6).
8. **Ending a session.** No route ends a chat other than cancel (§7).
9. **SSE for an existing session.** No SSE stream attaches to a session or resumes from a position (§7).
10. **Context on the first message.** The start body carries no host context, so the first message reaches the agent without one (§10).
11. **A core MCP server over its schema budget.** A full set over 32,000 estimated tokens does not start a turn. The planner's 63-tool server measures about 34,000 (§4).
