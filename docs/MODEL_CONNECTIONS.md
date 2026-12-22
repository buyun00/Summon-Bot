English | [简体中文](MODEL_CONNECTIONS.zh-CN.md)

# Model Routing and Execution Connections

A chat model lets a Bot read a room and decide what to do. Editing a project in a workspace is a separate operation. The main conversation discovers a work engine on the host and dispatches the job to it. The same member can discuss a task with one model, have a different engine perform the work, and take responsibility for the result. [Model selection](../bot/src/agent/connections.mjs) · [Work engine discovery](../capabilities/engines/service.mjs)

## Which model handles a turn

| Purpose | When it runs |
| --- | --- |
| `fast_read` | Each member decides which conversations need a message and whether additional reasoning would help. |
| `conversation` | Main chat interprets requests, decides, calls tools and replies within the reasoning levels supported by the model. |
| `deep_discuss` | For original sources or deep comparisons, choose enhanced chat or read-only engine research based on workspace, model capability and quota. |
| `pi_session` | Handle independent multistep work such as synthesizing logs. |
| `task_observer` | Assess material changes in work. Routine heartbeats are recorded in code. |
| `room_dream` | Consolidate room history using the dedicated route, fast read, conversation or the default connection in that order. |
| `pulse_glance` | Decide whether to wake a member, defer a matter or let it rest. Prefer the fast-read model, then the task observer. |
| `reflection` | Review a specific question, discover a topic while idle or resume an investigation in light of evidence, counterexamples and budget. |

Purpose describes what a request does. One model may serve several purposes while the usage ledger distinguishes them. [Background glance](../bot/src/runtime/pulse-glance.mjs) · [Reflection routing](../bot/src/runtime/reflection-runtime.mjs)

The instance's `roleRouting` assigns connections and models by purpose while honoring explicit user preferences, capability limits, and budget. Members can escalate reasoning depth (`requestedEffort`) on the fly while preserving the same core conversation context rather than opening a separate engineering line. `deepDiscuss` defaults to `auto` and returns explicit `selection_reason` / `downgrade_reason` alongside capability ranking, workspace presence, inspection need, `workStyle`, and live tank headroom (with optional manual override/off in advanced settings). A running Pi session keeps its starting model binding and reports incompatible provider, protocol, or endpoint changes. [Purpose resolution](../bot/src/agent/connections.mjs) · [Deep resolver](../capabilities/models/deep-resolver.mjs) · [Session bindings](../bot/src/agent/model.mjs) · [Task observer](../bot/src/runtime/task-observer.mjs)

## Choosing an executor

- `exec` runs a deterministic local command or script, such as looking up a version.
- `pi` starts a lightweight, independent session for several steps, such as reading logs and reporting a finding.
- External work engines operate as equals with no global primary engine and are selected by ID (such as `codex`, `agy`, `claude-code`, `grok-build`, or `opencode`). A member dispatches work or continues a warm `can_continue` session with `open_session`, and sends later instructions through `send_input`. When a session hits rate-limit cooldown, the owning Bot receives a private cooldown alert and can either wait for automatic resumption or call `stop_session` before handing off to another available tool. The `standard`, `deep` and `fast` tiers configure model and reasoning choices for each engine. [Dispatch and input contract](../capabilities/platform/contract.mjs) · [Engine tier settings](../capabilities/models/routing.mjs)

The repository bundles declarative adapter manifests for `agy`, `claude-code`, `codex`, `grok-build` and `opencode` (declaring skill paths, MCP configs, watch paths, and model discovery). Startup probes refresh the objective capability memory (`capabilities-memory.json`) alongside lightweight high-signal local CLI discovery. User tool preferences, billing rules, and operational lessons live in `host-experience.md`, read directly by both Bots and work engines; work engines can also call Summon's native `web_search` / `x_search` bridge directly (with optional exact `connection` pinning). [Bundled adapters](../bundled-engines/) · [Host discovery and state](../capabilities/engines/service.mjs) · [Capability memory](../capabilities/engines/capability-profile.mjs)

Chat sign-in, engine availability and task completion each have their own evidence. See [choosing a chat connection and a work engine](AGENT_CONNECTION_SUPPORT.md) for the OpenCode example.

## Configuration, usage and quota

Under the instance data root, `config/model-connections.json` (schema 3) stores model and routing settings, `config/model-credentials.json` holds managed model credentials, and environment-bound or custom secrets are encrypted in `config/vault.enc` (OS-key protected; see [Security & Credentials Architecture](SECURITY_ARCHITECTURE.md)). Room conversations use the configured connection references. [Model configuration and credentials](../bot/src/agent/connections.mjs) · [Settings service](../capabilities/models/service.mjs)

`usage.sqlite` records per-request purpose, available token usage, and end-to-end reasoning effort audit fields (`requested_effort`, `policy_effort`, `sent_effort`, `reasoning_status` distinguishing explicit off, unsupported downgrade, unreported, and reported-zero, `turn_kind` separating tool-use turns from final answers, and `prune_stage`). Provider quota snapshots are stored in `config/model-usage.json`, refreshed across quota-capable connections and enabled engines, and deduplicated by real account/credential identity into unified quota tanks (`tanks`) for web, desktop, and mobile clients. [Usage ledger](../bot/src/agent/usage.mjs) · [Quota and settings service](../capabilities/models/service.mjs) · [Engine quota script example](../bundled-engines/agy/quota.mjs)

For a fast-read cache comparison, hold the time range, connection and purpose constant. Read the number of calls with usage reports alongside cache hits and input tokens with known cache counts; per-room temporary focus and specialist watches use independent versions sent via `state_diff` so routine adjustments do not rewrite the static prompt prefix. [Aggregation logic](../bot/src/agent/usage.mjs)

[Speed and receipts](INFERENCE_SPEED.md) · [Search evidence](WEB_SEARCH.md) · [Architecture](ARCHITECTURE.md) · [Team roles](SUPERBOT.md)
