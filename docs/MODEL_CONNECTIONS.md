English | [简体中文](MODEL_CONNECTIONS.zh-CN.md)

# Model Routing and Execution Connections

A chat model lets a Bot read a room and decide what to do. Editing a project in a workspace is a separate operation. The main conversation discovers a work engine on the host and dispatches the job to it. The same member can discuss a task with one model, have a different engine perform the work, and take responsibility for the result. [Model selection](../bot/src/agent/connections.mjs) · [Work engine discovery](../capabilities/engines/service.mjs)

## Which model handles a turn

| Purpose | When it runs |
| --- | --- |
| `fast_read` | Each member independently evaluates incoming room messages on whether thinking once more could change a decision, emitting multi-target routes (`main` / `team_management` / `progress` / `research`) and optional effort escalation; no longer locked to lowest thinking. |
| `conversation` | A Bot understands requests, makes decisions, invokes tools, dispatches work, and replies inside its unified core main conversation, dynamically escalating reasoning depth within the same conversation context when warranted (clamped to model-supported levels). |
| `deep_discuss` | Need-driven read-only research helper: when code inspection or deep comparison is genuinely needed, selects between elevated chat reasoning and a hard read-only work-engine helper by weighing files/originals to inspect, attached workspaces, research value, and quota/cost (recording explicit `selection_reason` / `downgrade_reason`), returning findings to the core main conversation with no per-room single-bot lock. |
| `pi_session` | An independent Pi session handles lightweight, multi-step background work such as synthesizing several documents. |
| `task_observer` | Code-first room task observer: routine commands and heartbeats update counters deterministically with zero LLM calls, waking the observer model only on repeated errors, terminal failures, heavy completions, first observable artifacts, or staged proposals, with unilateral goal completion removed. |
| `room_dream` | RoomDreamer consolidates older room messages and project playbooks in the background using its own independent `roleRouting.room_dream` slot (fallback chain: `room_dream` → `fast_read` → `conversation` → active default), decoupled from `task_observer`. |

The instance's `roleRouting` assigns connections and models by purpose while honoring explicit user preferences, capability limits, and budget. Members can escalate reasoning depth (`requestedEffort`) on the fly while preserving the same core conversation context rather than opening a separate engineering line. `deepDiscuss` defaults to `auto` and returns explicit `selection_reason` / `downgrade_reason` alongside capability ranking, workspace presence, inspection need, `workStyle`, and live tank headroom (with optional manual override/off in advanced settings). A running Pi session keeps its starting model binding and reports incompatible provider, protocol, or endpoint changes. [Purpose resolution](../bot/src/agent/connections.mjs) · [Deep resolver](../capabilities/models/deep-resolver.mjs) · [Session bindings](../bot/src/agent/model.mjs) · [Task observer](../bot/src/runtime/task-observer.mjs)

## Choosing an executor

- `exec` runs a deterministic local command or script, such as looking up a version.
- `pi` starts a lightweight, independent session for several steps, such as reading logs and reporting a finding.
- External work engines operate as equals with no global primary engine and are selected by ID (such as `codex`, `agy`, `claude-code`, `grok-build`, or `opencode`). A member dispatches work or continues a warm `can_continue` session with `open_session`, and sends later instructions through `send_input`. When a session hits rate-limit cooldown, the owning Bot receives a private cooldown alert and can either wait for automatic resumption or call `stop_session` before handing off to another available tool. The `standard`, `deep` and `fast` tiers configure model and reasoning choices for each engine. [Dispatch and input contract](../capabilities/platform/contract.mjs) · [Engine tier settings](../capabilities/models/routing.mjs#L15)

The repository bundles declarative adapter manifests for `agy`, `claude-code`, `codex`, `grok-build` and `opencode` (declaring skill paths, MCP configs, watch paths, and model discovery). Startup probes refresh the objective capability memory (`capabilities-memory.json`) alongside lightweight high-signal local CLI discovery. User tool preferences, billing rules, and operational lessons live in `host-experience.md`, read directly by both Bots and work engines; work engines can also call Summon's native `web_search` / `x_search` bridge directly (with optional exact `connection` pinning). [Bundled adapters](../bundled-engines/) · [Host discovery and state](../capabilities/engines/service.mjs) · [Capability memory](../capabilities/engines/capability-profile.mjs)

### OpenCode as a concrete example

One provider can appear in both model settings and engine settings. With OpenCode Go as the chat connection, Pi sends the conversation and tool declarations to a model API. With `opencode` selected for `open_session`, the host starts `opencode acp` as specified in the manifest and exchanges work and progress over the Agent Client Protocol (ACP). Chat connectivity, CLI availability and job completion can each be checked independently. A member can use the engine without adding a new Bot to the room. [Chat connection resolution](../bot/src/agent/connections.mjs#L306) · [OpenCode manifest](../bundled-engines/opencode/engine.json) · [ACP bridge](../capabilities/engines/acp-bridge.mjs)

## Configuration, usage and quota

Under the instance data root, `config/model-connections.json` (schema 3) stores model and routing settings, `config/model-credentials.json` holds managed model credentials, and environment-bound or custom secrets are encrypted in `config/vault.enc` (OS-key protected; see [Security & Credentials Architecture](SECURITY_ARCHITECTURE.md)). Room conversations use the configured connection references. [Model configuration and credentials](../bot/src/agent/connections.mjs) · [Settings service](../capabilities/models/service.mjs)

`usage.sqlite` records per-request purpose, available token usage, and end-to-end reasoning effort audit fields (`requested_effort`, `policy_effort`, `sent_effort`, `reasoning_status` distinguishing explicit off, unsupported downgrade, unreported, and reported-zero, `turn_kind` separating tool-use turns from final answers, and `prune_stage`). Provider quota snapshots are stored in `config/model-usage.json`, refreshed across quota-capable connections and enabled engines, and deduplicated by real account/credential identity into unified quota tanks (`tanks`) for web, desktop, and mobile clients. [Usage ledger](../bot/src/agent/usage.mjs) · [Quota and settings service](../capabilities/models/service.mjs) · [Engine quota script example](../bundled-engines/agy/quota.mjs)

For a fast-read cache comparison, hold the time range, connection and purpose constant. Read the number of calls with usage reports alongside cache hits and input tokens with known cache counts; per-room temporary focus and specialist watches use independent versions sent via `state_diff` so routine adjustments do not rewrite the static prompt prefix. [Aggregation logic](../bot/src/agent/usage.mjs)

[Room speed controls proposal](INFERENCE_SPEED.md) · [System architecture](ARCHITECTURE.md) · [SuperBot architecture and built-in roles](SUPERBOT.md) · [Agent connection support](AGENT_CONNECTION_SUPPORT.md)
