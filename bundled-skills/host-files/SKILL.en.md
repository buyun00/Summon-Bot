---
name: host-files
description: Team knowledge, cross-room read access, authorized workspaces, Bot files, the host profile and capability documentation
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# File spaces, team knowledge and the capability directory

## As a Summon Bot

- **Shared knowledge.** Use `find({ kind: "knowledge", query? })`, `read({ ref: { kind: "knowledge", id: "<path>" } })` and `save_file({ space: { kind: "knowledge", id: "shared" }, path: "<topic>.md", content_or_source: "..." })`. Server baselines, network topology, runbooks and lasting findings belong here. Every room and Bot shares one copy. Keep credentials out of it.
- **Cross-room lookup.** Use `find({ kind: "room" })` for rooms, `find({ kind: "event", query })` with `scope` omitted and `find({ kind: "session", query })` for records, then `read` a match for its full contents. Nonmembers can look up readable messages and sessions in unarchived ordinary rooms. Direct chats and private work sessions have their own read permissions. Speaking and wakeups still follow room membership.
- **Capabilities.** Discover entries with `find({ kind: "capability" })` and read one with `read({ ref: { kind: "capability", id } })`. Create or update a custom capability you may maintain with `save_file({ space: { kind: "capability", id }, path: "SKILL.md", content_or_source: "..." })`.
- **Bot and user files.** Use `read` and `save_file` for your own `instructions.md`, `skills/`, `scripts/` and `.local/memory/`. The cross-room user profile is at `{ kind: "user", id: "user" }, path: "host-profile.md"`.
- **Workspaces.** Use `find({ kind: "workspace" })` to list authorized directories. Read the selected workspace and use `save_file` to write to it when the entry has `write: true`. `open_session` also accepts a valid absolute local directory.

## As a work engine

Read and write project files in the current workspace. Capability guides are at `<id>/SKILL.md` under `SUMMON_CAPABILITIES_DIR`, and shared documents at `<path>` under `SUMMON_KNOWLEDGE_DIR`. In PowerShell use `$env:SUMMON_CAPABILITIES_DIR` and `$env:SUMMON_KNOWLEDGE_DIR`, for example `Join-Path $env:SUMMON_CAPABILITIES_DIR "sessions/SKILL.md"`. In a POSIX shell use `$SUMMON_CAPABILITIES_DIR` and `$SUMMON_KNOWLEDGE_DIR`.

Protected platform directories such as `config/` contain internal state and credentials. They cannot be used as workspaces or script directories. Do not write secrets or alter runtime internals there.
