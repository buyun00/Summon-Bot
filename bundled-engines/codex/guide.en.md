English | [简体中文](guide.md)

# Codex work engine

The executable is `codex`. On Windows, common locations include `%APPDATA%\npm\codex.cmd`, the npm vendor copy of `codex.exe` and `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`. On macOS and Linux, check `~/.local/bin/codex` and `/opt/homebrew/bin/codex`.

`bridge.mjs` launches `codex app-server` and uses JSON-RPC for native threads and turns, live progress, approvals and `turn/steer`. By default the bridge uses the host-authorized settings `sandbox: "danger-full-access"` and `approvalPolicy: "never"`. State ordinary task boundaries in `input.text`, for example, inspect read-only or leave production untouched. For maintenance, read-only research (`access: "read"`), or when the user explicitly requests different isolation, `sandbox: "read-only"` applies OS-level filesystem and network restrictions that can limit access to local credentials and external services (on Windows, if NTFS ACLs deny `CodexSandboxUsers` access to a non-system workspace drive, read-only research fails fast and falls back to platform-native chat research).

## Installation and diagnosis

1. Use `open_session({ engine: "exec", access: "read", work_summary: "检查 Codex 版本与协议参数", input: { shell: "codex --version; codex app-server --help" } })` to check the local CLI version and app-server options.
2. Check the bridge's end-to-end response with `open_session({ engine: "codex", workspace: "ws-summon-home", access: "read", work_summary: "验证 Codex 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })`.
3. If the CLI is missing, recommend `npm i -g @openai/codex`. If it is signed out, use `codex login`.
4. If app-server options or events change, use `read` to inspect `bridge.mjs` for engine `codex`. A room specialist reports the engine ID and the failing command or protocol symptom to the platform maintenance lead or the user for bridge and guide maintenance.

[Codex app-server](https://developers.openai.com/codex/app-server)
