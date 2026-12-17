---
name: host-files
description: Team knowledge, cross-room read access, authorized workspaces, Bot files, the host profile and capability documentation
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# File spaces, team knowledge and the capability directory

## As a Summon Bot

- **Three-tier living memory (`record_memory`).** Record single-project baselines, active rules, and pitfalls via `record_memory({ topic, section, text })` (defaults to `scope:"room"`, shared by the room and mounted to work engines; read via `read({ ref: { kind: "room" }, path: "playbook.md" })`). Cross-project host experience (`host-experience.md`) and host profile (`host-profile.md`) are maintained by Room Leads or EggBot via `record_memory({ scope:"host_experience"|"host_profile", topic, section, text })` (`save_file` bypass on `host-experience.md` is blocked).
- **Shared knowledge (cold evergreen & project manuals).** Use `find({ kind: "knowledge", query? })`, `read({ ref: { kind: "knowledge", id: "<path>" } })` and `save_file({ space: { kind: "knowledge", id: "shared" }, path: "<topic>.md", content_or_source: "..." })`. Keep root files strictly for cross-project evergreen guides, and merge large single-project specs into `projects/<slug>/<doc>.md` (never create per-round log files; keep credentials out).
- **Cross-room lookup.** Use `find({ kind: "room" })` for rooms, `find({ kind: "event", query })` with `scope` omitted and `find({ kind: "session", query })` for records, then `read` a match for its full contents. Nonmembers can look up readable messages and sessions in unarchived ordinary rooms. Direct chats and private work sessions have their own read permissions. Speaking and wakeups still follow room membership.
- **Capabilities.** Discover entries with `find({ kind: "capability" })` and read one with `read({ ref: { kind: "capability", id } })`. Create or update a custom capability you may maintain with `save_file({ space: { kind: "capability", id }, path: "SKILL.md", content_or_source: "..." })`.
- **Bot and user files.** Use `read` and `save_file` for your own `instructions.md`, `skills/`, `scripts/` and `.local/memory/` (keep `.local/memory/` lean for concise personal checkpoints, not per-round logs). Read the cross-room host profile or living experience at `{ kind: "user", id: "user" }, path: "host-profile.md" | "host-experience.md"`.
- **Dual workspaces.** Every room has an automatic **Room Default Workspace** (`ws-room-<roomId>`, with `docs/`, `refs/`, and `artifacts/` for Summon collaboration docs, references, and temp outputs; files under `docs/` are automatically indexed into `room_workspace_docs` context) plus 0 or more optional **Attached Project Workspaces** strictly for clean source code and engineering assets. Use `find({ kind: "workspace", scope: { kind: "room", id } })` for a room's dual workspaces or `find({ kind: "workspace" })` for registered host directories. Read the selected workspace and use `save_file` when `write: true`, including direct workspace-to-workspace copies (`content_or_source: { source: { kind: "workspace", id }, path }`). `open_session` mounts both workspaces to Pi and all work engines, and accepts `"room"`, a workspace ID, or a valid absolute local directory as `cwd`.

## As a work engine

Both workspaces are mounted and open at launch: the Room Default Workspace is exposed at `SUMMON_ROOM_WORKSPACE` (put all Summon docs, screenshots, recordings, and temp artifacts here—never pollute code repos), and the primary attached code workspace is at `SUMMON_CODE_WORKSPACE` (full JSON lists in `SUMMON_ATTACHED_WORKSPACES` and `SUMMON_MOUNTED_WORKSPACES`). The current room's Project Playbook is mounted at `SUMMON_PROJECT_MEMORY_FILE`, the slim global index is at `SUMMON_KNOWLEDGE_INDEX_FILE`, capability guides are at `<id>/SKILL.md` under `SUMMON_CAPABILITIES_DIR`, and shared documents at `<path>` under `SUMMON_KNOWLEDGE_DIR`. In PowerShell use `$env:SUMMON_ROOM_WORKSPACE`, `$env:SUMMON_CODE_WORKSPACE`, `$env:SUMMON_PROJECT_MEMORY_FILE`, `$env:SUMMON_KNOWLEDGE_INDEX_FILE`, `$env:SUMMON_CAPABILITIES_DIR`, and `$env:SUMMON_KNOWLEDGE_DIR`. In a POSIX shell use the matching `$SUMMON_*` variables.

Protected platform directories such as `config/` and `memory/` contain internal state and credentials. They cannot be used as workspaces or script directories. Do not write secrets or alter runtime internals there.
