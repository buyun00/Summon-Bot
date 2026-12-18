English | [简体中文](guide.md)

# Codex work engine

The executable is `codex`. On Windows, common locations include `%APPDATA%\npm\codex.cmd`, the npm vendor copy of `codex.exe` and `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`. On macOS and Linux, check `~/.local/bin/codex` and `/opt/homebrew/bin/codex`.

`bridge.mjs` connects to a lazily-started, loopback-only persistent `codex app-server` daemon managed by the Summon host (WebSocket + per-launch capability token) and closes only its client socket on turn completion—preserving loaded threads, MCP servers, and upstream KV cache across turns. Sessions with custom `env`, `api_grants`, or autonomous isolation fall back seamlessly to an isolated `stdio` child process. The bridge also emits a 4-minute silent progress hint and aborts on 12 minutes of zero upstream events. By default the bridge uses host-authorized settings (`sandbox: "danger-full-access"`, `approvalPolicy: "never"`); read-only research (`access: "read"`) runs in an isolated scratch `cwd` with attached project repos mounted read-only rather than forcing OS-level `sandbox: "read-only"`, so Codex can still write and run temporary investigation scripts freely. OS-level `sandbox: "read-only"` is only applied when explicitly requested.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", access: "read", work_summary: "检查 Codex 版本与协议参数", input: { shell: "codex --version; codex app-server --help" } })` to check the local CLI version and app-server options.
2. Check the bridge's end-to-end response with `open_session({ engine: "codex", workspace: "ws-summon-home", access: "read", work_summary: "验证 Codex 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })`.
3. If the CLI is missing, recommend `npm i -g @openai/codex`. If it is signed out, use `codex login`.
4. If app-server options or events change, use `read` to inspect `bridge.mjs` for engine `codex`. A room specialist reports the engine ID and the failing command or protocol symptom to the platform maintenance lead or the user for bridge and guide maintenance.

[Codex app-server](https://developers.openai.com/codex/app-server)
