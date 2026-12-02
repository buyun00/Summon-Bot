English | [简体中文](guide.md)

# OpenCode (ACP) work engine

Summon's shared `capabilities/engines/acp-bridge.mjs` starts `opencode acp`, which speaks the Agent Client Protocol over stdio using JSON-RPC 2.0. Common Windows paths include `%APPDATA%\npm\opencode.cmd`, `%USERPROFILE%\.opencode\bin\opencode.exe`, `%USERPROFILE%\bin\opencode.exe` and `%USERPROFILE%\.bun\bin\opencode.exe`. On macOS and Linux, check `~/.opencode/bin/opencode`, `~/.local/bin/opencode` or `/opt/homebrew/bin/opencode`.

Start `opencode` in a terminal and enter `/connect` to sign in to OpenCode Go or Zen. Settings live in `~/.config/opencode/`. Alternatively, configure `OPENCODE_API_KEY` in Summon's **Credentials and environment variables**. Model IDs have the form `<provider>/<model>`, e.g. `opencode-go/deepseek-v4.1-flash`, `opencode-go/deepseek-v4-pro` or `opencode/deepseek-v4.1-flash`.

The ACP bridge automatically chooses `allow_always` or `allow_once` for `session/request_permission`. It tries to resume when there is a native session ID and the server supports `session/load`. If it cannot load the session, it opens one with `session/new`. At startup it attempts to apply the selected model through `session/set_config_option` or `session/set_model`. If that fails, the current model may stay in use. During a run, `steer` redirects the task. A hard interrupt uses `session/cancel`.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", access: "read", work_summary: "检查 OpenCode 版本和模型目录", input: { shell: "opencode --version; opencode models" } })` to check the local CLI version and the models it can list.
2. Check the bridge's end-to-end response with `open_session({ engine: "opencode", workspace: "ws-summon-home", access: "read", work_summary: "验证 OpenCode ACP 连通性", input: { text: "只回复 OK，不修改任何文件。" } })`.
3. If the CLI is missing, install it with `npm i -g opencode-ai` or the official installation script. Then run `/connect` or configure `OPENCODE_API_KEY`.

[OpenCode ACP](https://opencode.ai/docs/acp) · [Agent Client Protocol](https://agentclientprotocol.com)
