English | [简体中文](MODEL_CONNECTIONS.zh-CN.md)

# Model Routing and Execution Connections

A chat model lets a Bot read a room and decide what to do. Editing a project in a workspace is a separate operation. The main conversation discovers a work engine on the host and dispatches the job to it. The same member can discuss a task with one model, have a different engine perform the work, and take responsibility for the result. [Model selection](../bot/src/agent/connections.mjs) · [Work engine discovery](../capabilities/engines/service.mjs)

## Which model handles a turn

| Purpose | When it runs |
| --- | --- |
| `fast_read` | A member reads incoming room messages and decides whether to stay quiet, enter the normal main conversation, or enter the automatic deep-discussion track. |
| `conversation` | A Bot understands everyday requests, makes decisions, invokes tools, dispatches work and replies in a room or direct chat. |
| `deep_discuss` | Automatic deep-discussion track: when a room enters open-ended design, architecture trade-offs, or sustained follow-up analysis, the runtime stickily switches behind the scenes onto an isolated cache track (unlocking `max` reasoning) without invalidating the normal chat KV cache; when local work engines outrank chat or a code workspace is attached, it automatically runs a hard read-only work-engine warm session with direct folded output. |
| `pi_session` | An independent Pi session handles lightweight, multi-step background work such as synthesizing several documents. |
| `task_observer` | Room-level task fast-read: watches live work and staged specialist proposals, applies minor panel updates directly, escalates major goal changes to the Room Lead, and privately alerts owners on anomalies. |
| `room_dream` | RoomDreamer summarizes older room messages in the background. It uses the task observer's model selection and records its usage separately as `room_dream`. |

The instance's `roleRouting` assigns connections and models by purpose. For fast-read, main conversation and standalone Pi, a Bot can follow instance defaults, follow a specific connection or supply its own overrides. The deep-discussion track is governed by `deepDiscuss`, defaulting to `auto`: the platform combines capability ranking, room workspace presence, `workStyle`, and live tank headroom/burn rate to pick between a dedicated chat deep track and a hard read-only work-engine warm session (with optional manual override/off in advanced settings). The task observer resolves its own explicit route first, then the instance fast-read route, then the active connection's default. A running Pi session keeps its starting model binding and reports incompatible changes to the provider, protocol or endpoint. [Purpose resolution](../bot/src/agent/connections.mjs#L347) · [Deep track resolver](../capabilities/models/deep-resolver.mjs) · [Session bindings](../bot/src/agent/model.mjs#L30) · [Task observer](../bot/src/runtime/task-observer.mjs)

## Choosing an executor

- `exec` runs a deterministic local command or script, such as looking up a version.
- `pi` starts a lightweight, independent session for several steps, such as reading logs and reporting a finding.
- External work engines operate as equals with no global primary engine and are selected by ID (such as `codex`, `agy`, `claude-code`, `grok-build`, or `opencode`). A member dispatches work or continues a warm `can_continue` session with `open_session`, and sends later instructions through `send_input`. When a session hits rate-limit cooldown, the owning Bot receives a private cooldown alert and can either wait for automatic resumption or call `stop_session` before handing off to another available tool. The `standard`, `deep` and `fast` tiers configure model and reasoning choices for each engine. [Dispatch and input contract](../capabilities/platform/contract.mjs) · [Engine tier settings](../capabilities/models/routing.mjs#L15)

The repository bundles declarative adapter manifests for `agy`, `claude-code`, `codex`, `grok-build` and `opencode` (declaring skill paths, MCP configs, watch paths, and model discovery). Startup probes refresh the objective capability memory (`capabilities-memory.json`) alongside lightweight high-signal local CLI discovery. User tool preferences, billing rules, and operational lessons live in `host-experience.md`, read directly by both Bots and work engines; work engines can also call Summon's native `web_search` / `x_search` bridge directly (with optional exact `connection` pinning). [Bundled adapters](../bundled-engines/) · [Host discovery and state](../capabilities/engines/service.mjs) · [Capability memory](../capabilities/engines/capability-profile.mjs)

### OpenCode as a concrete example

One provider can appear in both model settings and engine settings. With OpenCode Go as the chat connection, Pi sends the conversation and tool declarations to a model API. With `opencode` selected for `open_session`, the host starts `opencode acp` as specified in the manifest and exchanges work and progress over the Agent Client Protocol (ACP). Chat connectivity, CLI availability and job completion can each be checked independently. A member can use the engine without adding a new Bot to the room. [Chat connection resolution](../bot/src/agent/connections.mjs#L49) · [OpenCode manifest](../bundled-engines/opencode/engine.json) · [ACP bridge](../capabilities/engines/acp-bridge.mjs)

## Configuration, usage and quota

Under the instance data root, `config/model-connections.json` (schema 3) stores model and routing settings. `config/model-credentials.json` holds separately managed credentials, and `config/runtime.env` can supply credentials through explicitly named variables. Room conversations use the configured connection references. [Model configuration and credentials](../bot/src/agent/connections.mjs) · [Settings service](../capabilities/models/service.mjs)

`usage.sqlite` records the purpose and available usage of model requests made by Summon. Provider quota snapshots are stored in `config/model-usage.json`, refreshed across all configured quota-capable chat connections and enabled work engines, and deduplicated by real account/credential identity into unified quota tanks (`tanks`) for web, desktop, and mobile clients. The request ledger answers how much a room used. The most recent quota refresh answers how much each real account has left. [Usage ledger](../bot/src/agent/usage.mjs#L43) · [Quota and settings service](../capabilities/models/service.mjs) · [Engine quota script example](../bundled-engines/agy/quota.mjs)

For a fast-read cache comparison, hold the time range, connection and purpose constant. Read the number of calls with usage reports alongside the cache hits and input tokens for which cache information is known. Only requests with the corresponding provider counts contribute to the cache-hit denominator. [Aggregation logic](../bot/src/agent/usage.mjs#L95)

[System architecture](ARCHITECTURE.md) · [EggBot and room membership](EGGBOT.md) · [Agent connection support](AGENT_CONNECTION_SUPPORT.md)
