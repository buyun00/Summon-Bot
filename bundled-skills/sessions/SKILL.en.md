---
name: sessions
description: Asynchronous tasks using enabled work engines, local commands or scripts, and lightweight Pi investigation
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Background sessions and work engines

A Summon Bot opens an asynchronous session with `open_session`. Use `send_input` with `reply`, `steer` or `next` to follow up or redirect it. Use `stop_session` to interrupt.

- Inspect `work_engines` for enabled external engines such as `agy`, `codex`, `claude-code` and `grok-build`, and their `standard`, `deep` and `fast` tiers. Delegate a complete investigation, diagnosis, coding task or architecture review when an external engine is appropriate.
- `engine: "exec"` runs a deterministic local command or one of the Bot's own `scripts/*.mjs` files. On Windows it uses PowerShell 5.1. Separate top-level commands with `;`, not `&&`.
- `engine: "pi"` handles lightweight reading and provides a fallback when no external engine is available.

A work engine starts in its authorized workspace. Its process receives `SUMMON_CAPABILITIES_DIR`, `SUMMON_KNOWLEDGE_DIR`, `SUMMON_HOST_PROFILE_FILE`, `SUMMON_BOT_DIR` and any environment variables the caller explicitly requests through `env`.

If a background update or restart yields `interrupted_by_restart`, the initiating Bot uses `can_continue` and the task's idempotence to decide whether to resume, rerun or report to the user.
