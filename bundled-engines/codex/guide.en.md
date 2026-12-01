English | [简体中文](guide.md)

# Codex work engine

The executable is `codex`. On Windows, common locations include `%APPDATA%\npm\codex.cmd`, the npm vendor copy of `codex.exe` and `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`. On macOS and Linux, check `~/.local/bin/codex` and `/opt/homebrew/bin/codex`.

`bridge.mjs` launches `codex app-server` and uses JSON-RPC for native threads and turns, live progress, approvals and `turn/steer`. By default the bridge uses the host-authorized settings `sandbox: "danger-full-access"` and `approvalPolicy: "never"`. State ordinary task boundaries in `text`, for example, inspect read-only or leave production untouched. Override `sandbox` or `approvalPolicy` at the engine level only for maintenance or when the user explicitly requests different isolation. The `read-only` sandbox applies OS-level filesystem and network restrictions that can limit access to local credentials and external services.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", input: { shell: "codex --version" } })` and `codex app-server --help` to check the local installation and its options.
2. Check the bridge end to end with `open_session({ engine: "codex", workspace: "ws-summon-home", work_summary: "Check the Codex bridge", input: { text: "Reply only OK. Do not modify any files." } })`.
3. If the CLI is missing, recommend `npm i -g @openai/codex`. If it is signed out, use `codex login`.
4. If upstream app-server options or events change, use `read` and `save_file` with `{ kind: "engine", id: "codex" }` to update `bridge.mjs` and its guide.

[Codex app-server](https://developers.openai.com/codex/app-server)
