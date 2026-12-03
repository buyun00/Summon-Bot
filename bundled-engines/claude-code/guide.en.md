English | [简体中文](guide.md)

# Claude Code work engine

Use the official, unmodified local `claude` CLI. Do not extract OAuth tokens or impersonate client headers to access private endpoints. `bridge.mjs` runs `claude --print --output-format stream-json --verbose`. It resumes multi-turn work with `--resume <session_id>`. Authentication uses the official CLI subscription login or `ANTHROPIC_API_KEY` in the host's secure store.

An active run does not support `steer`. To change direction, call `stop_session` first. Once stopped, check the session's `can_continue`. If `true`, pass the new instructions to `send_input` with `kind:"next"`. Otherwise, start a new session with `open_session`.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", access: "read", work_summary: "检查 Claude Code 版本与参数", input: { shell: "claude --version; claude --help" } })` to check the local CLI version and options.
2. Check the bridge's end-to-end response with `open_session({ engine: "claude-code", workspace: "ws-summon-home", access: "read", work_summary: "验证 Claude Code 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })`.
3. If the CLI is signed out, ask the user to sign in with `claude` in a terminal or supply `ANTHROPIC_API_KEY` through a private input prompt.
4. If upstream flags or the `stream-json` structure change, use `read` to inspect `bridge.mjs` for engine `claude-code`. A room specialist reports the engine ID and the failing command or protocol symptom to the platform maintenance lead or the user for bridge and guide maintenance.
