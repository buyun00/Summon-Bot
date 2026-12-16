English | [简体中文](ARCHITECTURE.zh-CN.md)

# System Architecture

Summon Bot organizes ongoing work around a group chat. A member can pick up “Export this battle report as HTML”, delegate it to a local work engine, and keep listening for changes while the export runs. A room owns the shared discussion, a Bot owns a continuing role and its materials, and a work session records one execution and its result. The Windows and macOS desktop apps embed the local runtime. The web, SwiftUI iOS and Compose Android clients connect to the selected instance. [Desktop host](../desktop-tauri/) · [Web entry point](../web/backend/server.mjs) · [Gateway and runtime assembly](../capabilities/gateway/index.mjs)

## Following a message through the system

| Stage | What happens to the export request | Implementation |
| --- | --- | --- |
| Receive | The client sends the message with a `clientId`. On retry, the room service looks up the room, sender and client ID and can return the receipt for the message already written. | [ChatroomService.send](../capabilities/chatroom/service.mjs#L306-L341) |
| Pick up | Each receiving member's fast-read checks its duty, mentions and work already in progress. It chooses `quiet` or `main`. A member that takes the message into its main conversation can acknowledge it on the original message. | [Fast-read routing](../bot/src/runtime/fast-read.mjs) · [Main conversation intake](../bot/src/runtime/run-job.mjs#L137-L146) |
| Execute | The responsible member can start background work with `open_session`. The platform records the originating room, message, dispatching conversation and associated task. The user can keep discussing the output in the room. | [Dispatch contract](../capabilities/platform/contract-work.mjs#L136) · [Session ownership and origin](../capabilities/platform/session-preparation.mjs#L127-L155) |
| Deliver | The execution result returns to the dispatcher through a wait record. The responsible member checks the result and publishes it with `send`. Session progress, internal model text and delivery to the user each have their own records. | [Calls and receipts](../capabilities/platform/calls.mjs) · [Conversation engine](../bot/src/agent/engine.mjs) |

If the user adds “Include one more column” while the export is running, fast-read still chooses `quiet` or `main` for the incoming message. The main conversation that takes it can use `send_input` to pass the change to an input target supported by the running engine. [Fast-read result](../bot/src/runtime/fast-read-decision.mjs#L161-L173) · [Input to active work](../capabilities/platform/contract-work.mjs#L177)

### Why a reply can precede the work

After a short, complete answer, asking the model whether it is finished costs another inference. Ending any turn that only called `send` seemed attractive until conversations showed the opposite sequence. A Bot would first say “I'll check” and only open the work session on the next model step. A message receipt establishes delivery. The Bot still needs a way to express whether it has more to do this turn.

A send or dispatch can now explicitly request `end_turn`. The runtime checks for new input, tool errors, persisted message records (`result.message.id`) for sends, and acceptance of work dispatched in that turn. Background work keeps its own completion receipt after the conversation turn ends. [Tool parameter](../capabilities/platform/contract-rooms.mjs#L131) · [End-of-turn conditions](../bot/src/agent/turn-results.mjs#L117-L142)

### When two members investigate at once

An earlier room activity check could block a second member's read-only investigation as soon as the first member started work. Fast-read now uses responsibilities and live sessions to decide whether another member should get involved. Creating Bots or rooms and changing membership still check for concurrent structural changes. Ordinary `open_session` calls proceed in parallel without a repo-wide workspace write lock; shared-file or cross-end boundaries are coordinated at the orchestration layer and monitored by Task Observer. [Room activity checks](../capabilities/platform/room-activity.mjs#L143-L176) · [Task Observer](../bot/src/runtime/task-observer.mjs)

### Automatic behind-the-scenes dual-track deep discussion (zero switches, KV-cache safe)

Everyday room turns stay on a stable mid-tier `conversation` model and reasoning level so prompt prefix KV caches are never thrashing. When `fast_read` detects open-ended design, architectural trade-offs, or sustained follow-up debate, the runtime automatically activates a **sticky room deep-discussion window** (falling back automatically on execution kickoff, topic shift to routine tasks, or 20 minutes of idle time) onto an isolated deep track:

- **Top-tier chat connection on non-workspace discussions**: runs on an independent `track:"deep"` conversation sharing the same `publicRoom` history, unlocking `max` reasoning with a 20s thinking heartbeat so long reasoning turns never trip false stalled warnings.
- **Stronger work engine or code-workspace rooms**: launches and reuses a hard read-only (`sandbox:"read-only"` / `plan` mode) warm work-engine session. Turn 1 seeds room memory and recent public history; follow-ups feed only incremental room message deltas via `send_input(kind:"next")` to maximize engine KV cache hits. Tool/reading progress streams live to the top status bar, and long structured proposals are published directly as the Bot with concise conclusions + open decisions in `text` and the full structured design folded by default in `details` (zero middleman paraphrasing, with automatic fallback to chat on error). [Deep track resolver](../capabilities/models/deep-resolver.mjs) · [Sticky room state](../bot/src/runtime/deep-track-state.mjs) · [Engine deep runner](../bot/src/runtime/deep-engine-runner.mjs)

### Task panel and room-level TaskObserver fast-read

Group tasks use **parallel top-level goals with macro stage roadmaps** instead of nested `parent_id` child-task trees, and `steps` updates upsert incrementally by `id` so prior or future stages are never silently wiped. When a non-steward specialist calls `update_task`, the proposal lands in the room's **Task Staging Pool** and is triaged by a single room-level `TaskObserver` (the Room Lead's task fast-read): minor updates (`live_summary`, milestones, monotonic step progress) update the panel directly without waking the Lead, while major goal creation, scope changes, milestone approvals, or wrap-ups escalate to the Lead via `task.escalation`. Unanswered user prompts (`open_prompts`) are decoupled from task status and lifecycle. Web, Tauri desktop, SwiftUI iOS and Compose Android render the same `work_state` vertical roadmap with indented live execution rows (`work_summary`, elapsed timer, and log drawer). [Task state machine](../capabilities/platform/tasks.mjs) · [Room observer](../bot/src/runtime/task-observer.mjs)

### Three-scope memory and unified mutation kernel

Memory is organized into **three scopes (Host Global / Room Project Playbook / Bot Private)** backed by a single mutation kernel and the dedicated `record_memory` tool (`[topic]` slot atomic overwrites, hard length validation with 400 rejection instead of silent truncation, atomic temp-file rename, and `mtime` concurrency guards):

- **Host Global (writable only by Room Leads, EggBot, `RoomDreamer`, or the user)**: `host-profile.md` stores cross-project user identity, red lines, and surfacing preferences; `host-experience.md` stores cross-project tool/resource preferences and host-wide operational lessons; `capabilities-memory.json` stores objective engines and verified executable host CLIs only; root `knowledge/` stores cross-project evergreen manuals; native search routing is controlled structurally via `searchRouting` in `model-connections.json`.
- **Room / Project Scope (shared by room members and mounted to work engines)**: Each room owns a Project Playbook at `memory/rooms/<shortKey>.md` (8-char short key or semantic built-in room name; 36-char UUIDs are never injected into model prompts or tool receipts), updated via `record_memory` (default `scope:"room"`) or `RoomDreamer`'s `project_memory_ops`, and auto-mounted to work engines via `SUMMON_PROJECT_MEMORY_FILE`. `room-public-history` enforces per-section quotas and floors so no section starves others, while large single-project manuals live under `knowledge/projects/<slug>/`.
- **Bot Private**: `bots/<id>/skills/` stores stable role manuals; `.local/memory/` injects a lean, stably ordered directory index once per Run to prevent per-round log bloat and preserve prompt prefix KV caching. [Memory store kernel](../capabilities/memory/store.mjs) · [RoomDreamer](../bot/src/runtime/room-dreamer.mjs) · [Prompt context assembly](../bot/src/context/prompt-context.mjs)

## State ownership

| Scope | What it holds | Implementation |
| --- | --- | --- |
| Room and platform | `capabilities/chatroom/state.sqlite` (with `auto_vacuum=INCREMENTAL`) holds rooms, membership, messages, slimmed call/session/task records, and reference-by-ID pending queues (deliveries and waits dequeue on settlement). Binary and large text files are deduplicated on disk by SHA-256 under `capabilities/chatroom/file-blobs/`. Incremental sync buffers (`IncrementalSync`) and concurrency leases (`HostResources`) live purely in process memory. `capabilities/exec-logs/` is bounded by size and age, and temporary `capabilities/session-resources/` mounts are removed once a session finishes. | [Shared store assembly](../capabilities/gateway/index.mjs#L232) · [Task state](../capabilities/platform/tasks.mjs) · [Content-addressed files](../capabilities/filesystem/files.mjs) |
| Individual Bot | `bots/<id>/.local/state.sqlite` (with `auto_vacuum=INCREMENTAL`) holds active inbox routes, conversation/run metadata, and append-only `transcript_entries` for in-flight runs; platform events and tool outputs are resolved in-process from the single authoritative store, and completed drafts/settled routes are released automatically. | [Bot store](../bot/src/storage/store.mjs) · [Bot inbox](../bot/src/storage/inbox.mjs) · [Room history](../bot/src/context/room-history.mjs) |
| Longer-lived memory & knowledge | Members own personal materials and skills; each room maintains a Project Playbook at `memory/rooms/<shortKey>.md` mounted to work engines via `SUMMON_PROJECT_MEMORY_FILE`; global layers live in `host-profile.md`, `host-experience.md`, and evergreen `knowledge/`; room-history consolidation retains recent messages with per-section floors. | [Memory store kernel](../capabilities/memory/store.mjs) · [Bot folders](../capabilities/bot-management/folders.mjs) · [Shared knowledge](../capabilities/knowledge/service.mjs) · [RoomDreamer](../bot/src/runtime/room-dreamer.mjs) |
| Usage | `usage.sqlite` (columnar `model_usage` schema with `auto_vacuum=INCREMENTAL`) records the purpose, model, room attribution, and available token counts for Summon’s own model requests using native SQL `GROUP BY` aggregations. Remaining provider quota comes from separate queries. | [Usage ledger](../bot/src/agent/usage.mjs#L56) · [Model connections](MODEL_CONNECTIONS.md) |

## Where to read next

- For a room with a missing specialist, see [EggBot and built-in roles](EGGBOT.md), which documents expected behavior across three staffing setups alongside an observed live counterexample.
- For model selection and work dispatch, see [Model routing and execution connections](MODEL_CONNECTIONS.md). The [platform contract](../capabilities/platform/contract.mjs#L9) defines the tools and their validation, and the [conversation engine](../bot/src/agent/engine.mjs) selects the tools available in a given session.
- For client requests, the web backend serves pages, authenticates clients and forwards requests. The local gateway hosts the business APIs and event stream for protocol 3. The relay routes remote clients to a paired node, where work executes. [Web and app authentication](WEB_AUTH.md) · [Gateway](../capabilities/gateway/index.mjs) · [Node relay](../relay/src/server.mjs)
- For installation and distribution, see [Operations](OPERATIONS.md) and [Client releases](CLIENT_RELEASES.md).
- For module split boundaries, see [Monolith split blueprint](MONOLITH_SPLIT_BLUEPRINT.md).
