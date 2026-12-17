---
name: sessions
description: Asynchronous sessions, exec commands, multi-step Pi checks, external work engines and session control
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Background sessions and work engines

Use `open_session` to dispatch background work.

- Use `engine:"exec"` for one to three deterministic local checks or to run the Bot's own `scripts/*.mjs`. On Windows it uses PowerShell 5.1. Separate top-level commands with `;`.
- Use `engine:"pi"` for lightweight multi-step tasks such as checking logs or CI, writing a one-off script or organizing several documents.
- Delegate multi-file engineering, complex root-cause investigations and architecture analysis as a complete task to the `work_engines` entry marked `primary: true` unless the user specifies an engine. Choose `standard`, `deep` or `fast` from its `tiers`, for example `input:{text:"分析模块依赖",tier:"deep"}`. The Claude Code and Grok Build bridges do not pass the dispatched `model` or `effort` to their CLIs. During a quota cooldown, wait for the original session to resume.

## Answer, redirect or continue

- Answer a pending request with `send_input` and `kind:"reply"`. If several are pending, select one with `request_id`.
- Use `kind:"steer"` on an active session only when the engine supports it and the session reports `can_steer:true`. Claude Code and Grok Build do not support `steer` during a run. To redirect them, call `stop_session` first. Once stopped, check the session's `can_continue`.
- After a turn ends, use `kind:"next"` to submit new instructions to the same session if `can_continue:true`. Otherwise, open a new session if work remains. On `interrupted_by_restart`, the initiating Bot uses `can_continue` and the risk of repeating effects to decide whether to resume, rerun or report back to the user.

Sessions automatically mount both the room's **Room Default Workspace** and all **Attached Project Workspaces** (when `workspace` is omitted, `cwd` defaults to the primary attached workspace if present, otherwise the room default workspace; pass `workspace:"room"` to run in the room workspace). Processes receive `SUMMON_ROOM_WORKSPACE` (room default folder for Summon docs and temp outputs), `SUMMON_CODE_WORKSPACE` (primary attached project repo), `SUMMON_ATTACHED_WORKSPACES`, `SUMMON_MOUNTED_WORKSPACES`, `SUMMON_PROJECT_MEMORY_FILE` (the current room's Project Playbook, prioritized on startup), `SUMMON_KNOWLEDGE_INDEX_FILE`, `SUMMON_HOST_PROFILE_FILE`, `SUMMON_HOST_EXPERIENCE_FILE`, `SUMMON_CAPABILITIES_DIR`, and `SUMMON_KNOWLEDGE_DIR`, plus `SUMMON_BOT_DIR` when a Bot starts it. For `engine:"exec"`, pass an array of variable names in `input.env`, for example `["VAR_NAME"]`. External engines receive configured host values through their declared `env_slots`.
