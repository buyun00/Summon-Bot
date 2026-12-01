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
- **Cross-room lookup.** Use `find({ kind: "room" })`, `find({ kind: "event", query })` with `scope` omitted, or `find({ kind: "session", query })` to read historical conclusions and execution receipts across ordinary rooms. Speaking and wakeups follow room membership. Direct chats remain private.
- **Capabilities.** Discover and read entries with `find({ kind: "capability" })` and `read({ ref: { kind: "capability", id } })`. Create or update a custom capability with `save_file({ space: { kind: "capability", id }, path: "SKILL.md", content_or_source: "..." })`.
- **Bot and user files.** Use `read` and `save_file` for your own `instructions.md`, `skills/`, `scripts/` and `.local/memory/`. The cross-room user profile is at `{ kind: "user", id: "user" }, path: "host-profile.md"`.
- **Workspaces.** Discover authorized directories with `find({ kind: "workspace" })`, then read or write the selected workspace. A valid absolute local directory can also be passed directly to `open_session`.

## As a work engine

Read and write project files in the current workspace. Capability documentation is at `$SUMMON_CAPABILITIES_DIR/<id>/SKILL.md` and team knowledge at `$SUMMON_KNOWLEDGE_DIR/<path>`.

Protected platform directories such as `config/` contain internal state and credentials. They cannot be used as workspaces or script directories. Do not write secrets or alter runtime internals there.
