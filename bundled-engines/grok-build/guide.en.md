English | [简体中文](guide.md)

# Grok Build work engine

The official `grok` CLI supports `--prompt-file`, `--output-format streaming-json`, `--no-auto-update` and `--resume`. The bridge writes the task to a temporary prompt file, starts the CLI, reads its JSON event stream and removes the temporary file on completion. It prefers the local CLI login and also supports `XAI_API_KEY` in the host's secure store.

An active run does not support `steer`. To change direction, call `stop_session` first. Once stopped, check the session's `can_continue`. If `true`, pass the new instructions to `send_input` with `kind:"next"`. Otherwise, start a new session with `open_session`.

## Installation and diagnosis

1. Use `open_session({ engine: "exec", access: "read", work_summary: "检查 Grok 版本与参数", input: { shell: "grok --version; grok --help" } })` to check the local CLI version and options.
2. Check the bridge's end-to-end response with `open_session({ engine: "grok-build", workspace: "ws-summon-home", access: "read", work_summary: "验证 Grok Build 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })`.
3. If the CLI is signed out and requires `XAI_API_KEY`, collect it through a private prompt with `send({message:{text:"请在隐私窗填写 Grok API Key。",prompt:{kind:"secret",secret_target:{kind:"env"},questions:[{id:"key",label:"Grok API Key",mode:"secret",env_name:"XAI_API_KEY"}]}}})`.
4. If upstream flags or JSON events change, use `read` to inspect `bridge.mjs` for engine `grok-build`. A room specialist reports the engine ID and the failing command or protocol symptom to the platform maintenance lead or the user for bridge and guide maintenance.
