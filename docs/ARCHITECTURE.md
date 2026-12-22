English | [简体中文](ARCHITECTURE.zh-CN.md)

# System Architecture

Summon Bot organizes ongoing work around a group chat. A member can pick up “Export this battle report as HTML”, delegate it to a local work engine, and keep listening for changes while the export runs. A room owns the shared discussion, a Bot owns a continuing role and its materials, and a work session records one execution and its result. The Windows and macOS desktop apps embed the local runtime. The web, SwiftUI iOS and Compose Android clients connect to the selected instance. [Desktop host](../desktop-tauri/) · [Web entry point](../web/backend/server.mjs) · [Gateway and runtime assembly](../capabilities/gateway/index.mjs)

## Where the platform supports model judgment

Models need original sources, tools and real workspaces to decide how to proceed. Code can reliably check identity, authority, message and task revisions, stops and resource limits. Interpreting language in context avoids assigning the same action to every occurrence of “take a look.”

- Rooms isolate private material. Credential handles and host directory protections bound access.
- Public room messages use `send`. Main chat dispatches heavy work. Pi sessions respect `pi_nesting_forbidden`.
- Repeated calls prompt a model to reconsider its approach. The runtime handles context limits, network and upload limits, process cleanup, autonomous budgets and wake-up loops.

See [design decisions](DESIGN_DECISIONS.md) for the reasoning behind these boundaries.

## Following a message through the system

| Stage | What happens to the export request | Implementation |
| --- | --- | --- |
| Receive | The client sends the message with a `clientId`. On retry, the room service looks up the room, sender and client ID and can return the receipt for the message already written. | [ChatroomService.send](../capabilities/chatroom/service.mjs) |
| Pick up | Each receiving member runs independent fast-read (no lead-first waiting), asking whether thinking once more could change a decision, and emits a multi-target plan (`main` / `team_management` / `progress` / `research` × `record` / `wake` / `hint` / `interrupt`) plus optional `elevated_effort`. | [Fast-read routing](../bot/src/runtime/fast-read.mjs) · [Multi-target decisions](../bot/src/runtime/fast-read-decision.mjs) |
| Execute | Before starting background work via `open_session`, the platform runs a unified work-entry boundary check (`goal_revision`, `stop_epoch`, user authorization scope, and pending/contested broad proposals), separates the trigger message from the goal-defining user origin, and hands off three-layer context plus `first_feedback_point`. | [Dispatch contract](../capabilities/platform/contract-work.mjs) · [Session & boundary check](../capabilities/platform/session-preparation.mjs) · [Proposals & objections](../capabilities/platform/cognition-decisions.mjs) |
| Deliver | Routine commands and heartbeats are absorbed deterministically without waking models; repeated failures, milestones, and first observable artifacts attach versioned receipts and wake watchers. On goal revision changes or native session resumes, `send_input` and engine launch deliver explicit requirement deltas, user refs, active constraints, and revoked choices in-band. | [Execution receipts](../capabilities/platform/execution-receipts.mjs) · [Input delta sync](../capabilities/platform/execution-input.mjs) · [Resumed engine launch](../capabilities/services/exec-launch.mjs) |

If the user adds “Include one more column” while the export is running, fast-read routes the update to the relevant main or work conversation, and `send_input` delivers the explicit `goal_revision` delta and user references directly into the running session; pure nudges like “?” never overwrite the original goal. [Fast-read decisions](../bot/src/runtime/fast-read-decision.mjs) · [Origin resolution](../capabilities/platform/cognition-origin.mjs) · [Input to active work](../capabilities/platform/contract-work.mjs)

### Why a reply can precede the work

After a short, complete answer, asking the model whether it is finished costs another inference. Ending any turn that only called `send` seemed attractive until conversations showed the opposite sequence. A Bot would first say “I'll check” and only open the work session on the next model step. A message receipt establishes delivery. The Bot still needs a way to express whether it has more to do this turn.

A send or dispatch can now explicitly request `end_turn`. The runtime checks for new input, tool errors, persisted message records (`result.message.id`) for sends, and acceptance of work dispatched in that turn. Background work keeps its own completion receipt after the conversation turn ends. [Tool parameter](../capabilities/platform/contract-rooms.mjs) · [End-of-turn conditions](../bot/src/agent/turn-results.mjs)

### When two members investigate at once

An earlier room activity check could block a second member's read-only investigation as soon as the first member started work. Fast-read now uses responsibilities and live sessions to decide whether another member should get involved. Creating Bots or rooms and changing membership still check for concurrent structural changes. Ordinary `open_session` calls proceed in parallel without a repo-wide workspace write lock; shared-file or cross-end boundaries are coordinated at the orchestration layer and monitored by Task Observer. [Room activity checks](../capabilities/platform/room-activity.mjs) · [Task Observer](../bot/src/runtime/task-observer.mjs)

### Main chat and parallel work conversations

Each member has one main conversation per room for interpreting intent, communicating and setting direction. Difficult decisions can use more reasoning within that context. Staffing, progress checks and research run in parallel in `team_management`, `progress` and `research`, keyed by `matter_key`.

- **Recoverable Room State Summary**: Built deterministically from authoritative records (members, workspaces, goals, live sessions, proposals/objections, open questions, delivery versions, temporary focus, and update-blocked dispatches), eliminating redundant peer status recaps. [Room state summary](../capabilities/platform/room-state-summary.mjs) · [Unified dispatch](../bot/src/runtime/dispatch.mjs)
- **Need-driven read-only research helper**: When code inspection or deep comparison is needed, the platform weighs original files to inspect, workspace availability, research value, and quota/cost (recording explicit `selection_reason` / `downgrade_reason`). Research returns evidence and trade-offs to the core main conversation rather than making independent commitments or spawning a competing engineering thread. [Deep resolver](../capabilities/models/deep-resolver.mjs) · [Per-member deep state](../bot/src/runtime/deep-track-state.mjs) · [Read-only engine helper](../bot/src/runtime/deep-engine-runner.mjs)

### Task progress and authority

A room can hold several goals. Stage updates merge by `id`. `TaskObserver` records heartbeats and counters and surfaces changed progress, repeated errors, failures and new artifacts for judgment. The owner evaluates completion against the original goal and tracks delivery separately from adoption. [Tasks](../capabilities/platform/tasks.mjs) · [Task observer](../bot/src/runtime/task-observer.mjs)

`open_session`, `send_input`, and direct writes into attached code workspaces share one **execution entry boundary check**: explicit user boundaries (`discuss_only`, unexpanded `partial_sample`, user `rejected` vetoes, unresolved user objections, and locked stage gates) remain hard-enforced and can never be overwritten by peer feedback or sample receipts. Once the user has authorized `full_execute`, AI-internal `pending_review`, same-turn proposals, or bot-only objections surface as **soft notices (`proposal_notices`)** so the AI decides whether to seek more peer/sample validation or proceed. Read-only research (`access:"read"`) and bounded samples (`sample_scope:true`) proceed freely; delivery completion is tracked separately from explicit user adoption, and rejecting a delivered version reopens affected decisions. [Proposals & boundary check](../capabilities/platform/cognition-decisions.mjs) · [Task updates & reopening](../capabilities/platform/task-update.mjs)

### Room and project workspaces

Each room has a `ws-room-<roomId>` workspace at `<SUMMON_DATA_ROOT>/workspace/rooms/<roomId>/`. `docs/` holds collaboration documents, `refs/` holds references and `artifacts/` holds outputs. Documents are indexed by title and path. Regular rooms can attach multiple projects through `attached_workspaces`. `save_file` supports copying across workspaces.

Work sessions receive workspace information via `SUMMON_ROOM_WORKSPACE`, `SUMMON_CODE_WORKSPACE`, `SUMMON_ATTACHED_WORKSPACES` and `SUMMON_MOUNTED_WORKSPACES`. A [review canvas](ROOM_CANVAS.md) stays in the room workspace so the project directory can focus on project files.

### Memory scopes

`record_memory` maintains topic-based records and checks for concurrent changes and plaintext secrets. The user profile and recent room summary support continuity. Project materials, experience, knowledge and private notes have indexes, summaries and references to originals.

- **Host Global (writable only by Summon, Room Leads, `RoomDreamer`, or the user)**: `host-profile.md` (cross-project user identity and red lines) stays inline with explicit pointers to full archives, while surfacing mute preferences live structurally in `config/surface-mute-rules.json`; `host-experience.md` and evergreen `knowledge/` manuals are delivered strictly as **directory + concise summary + full file handles**; `capabilities-memory.json` stores objective engines and verified host CLIs; native search routing is controlled structurally via `searchRouting` in `model-connections.json`.
- **Room / Project Scope (shared by room members and mounted to work engines)**: Each room owns a Project Playbook at `memory/rooms/<shortKey>.md` (8-char short key or semantic built-in room name), surfaced in prompt context as a directory index + file handle and mounted to work engines via `SUMMON_PROJECT_MEMORY_FILE`. `room-public-history` (living memory) stays inline with its covered `sequence` and raw room-history handles, without programmatic entry eviction or chopping. Single-project manuals live under `knowledge/projects/<slug>/`; if any archive write fails during consolidation or promotion, memory-board edits defer until the archive persists cleanly.
- **Bot Private & Scoped Temporary Focus**: `bots/<id>/skills/` stores stable role manuals; `.local/memory/` injects a full catalog index (explicit summary/title + file path); per-room temporary focus (`set_temporary_focus`) and specialist self-registered watches (`register_watch`) carry independent versions delivered via `state_diff` and clear when the matter ends. [Memory store kernel](../capabilities/memory/store.mjs) · [RoomDreamer](../bot/src/runtime/room-dreamer.mjs) · [Prompt context assembly](../bot/src/context/prompt-context.mjs)

## State ownership

| Scope | What it holds | Implementation |
| --- | --- | --- |
| Room and platform | `capabilities/chatroom/state.sqlite` (with `auto_vacuum=INCREMENTAL`) holds rooms, membership, messages, call/session/task records, and reference-by-ID pending queues (deliveries and waits dequeue on settlement). Binary and large text files are deduplicated on disk by SHA-256 under `capabilities/chatroom/file-blobs/`. Oversized tool, receipt, and research outputs spill losslessly to a dedicated `capabilities/tool-spills/` directory (pruned per-file by age and size with a 10-minute active grace window). `capabilities/exec-logs/` is bounded per operation, and temporary `capabilities/session-resources/` mounts clean up once a session finishes. | [Shared store assembly](../capabilities/gateway/index.mjs) · [Task state](../capabilities/platform/tasks.mjs) · [Content-addressed files](../capabilities/filesystem/files.mjs) |
| Individual Bot | `bots/<id>/.local/state.sqlite` (with `auto_vacuum=INCREMENTAL`) holds active inbox routes, unified core main & resumable work conversation metadata, append-only `transcript_entries`, and minimal continuation state after aggressive pruning (wire-accurate token estimation, atomic tool-group preservation, separated read-time image facts vs live reload status, periodic reflection checkpoints, and `lines`-aware settled-version read caching). | [Bot store](../bot/src/storage/store.mjs) · [Action-preserving pruning](../bot/src/context/transcript-pruning.mjs) · [Read-time image facts](../bot/src/agent/model-images.mjs) |
| Longer-lived memory & knowledge | Members keep durable craft and personal experience; each room maintains `memory/rooms/<shortKey>.md` mounted via `SUMMON_PROJECT_MEMORY_FILE`; reference documents deliver directory catalogs + full file handles; local AI history import reads complete session files (no head/tail byte slicing or keyword sampling) and explicitly reports any failed imports. | [Memory store kernel](../capabilities/memory/store.mjs) · [Bot folders](../capabilities/bot-management/folders.mjs) · [Shared knowledge](../capabilities/knowledge/service.mjs) · [Local history scanner](../capabilities/platform/local-history-scanner.mjs) |
| Usage & reasoning audit | `usage.sqlite` (columnar `model_usage` schema with `auto_vacuum=INCREMENTAL`) records purpose, model, room attribution, token counts, and end-to-end reasoning effort audit metadata (`requested_effort`, `policy_effort`, `sent_effort`, `reasoning_status`, `turn_kind`, `prune_stage`) aggregated via native SQL `GROUP BY`. | [Usage ledger](../bot/src/agent/usage.mjs) · [Model connections](MODEL_CONNECTIONS.md) |

## Where to read next

- For how Summon SuperBot unifies team staffing, multi-target fast-read, execution entry boundaries, and cross-project specialist reuse, see [SuperBot Architecture, Built-in Roles & Peer Collaboration](SUPERBOT.md).
- For model selection and work dispatch, see [Model routing and execution connections](MODEL_CONNECTIONS.md). The [platform contract](../capabilities/platform/contract.mjs) defines the tools and their validation, and the [conversation engine](../bot/src/agent/engine.mjs) selects the tools available in a given session.
- For client requests, the web backend serves pages, authenticates clients and forwards requests. The local gateway hosts the business APIs and event stream for protocol 3. The relay routes remote clients to a paired node, where work executes. [Web and app authentication](WEB_AUTH.md) · [Gateway](../capabilities/gateway/index.mjs) · [Node relay](../relay/src/server.mjs)
- For installation and distribution, see [Operations](OPERATIONS.md) and [Client releases](CLIENT_RELEASES.md).
- See [chat client architecture](CLIENT_ARCHITECTURE.md) for room changes, drafts and attachment imports.
