# Grok Build 工作引擎维护指南

- 命令名：`grok`（官方 CLI，支持 `--prompt-file`、`--output-format streaming-json`、`--no-auto-update` 与 `--resume`）。
- 桥接脚本：`bridge.mjs` 将任务文本写入临时 prompt 文件后拉起 `grok`，流式解析 JSON 事件并在结束后清理临时文件。
- 运行中不支持 `steer` 改道。需要改向时先调用 `stop_session`。确认停止后查看会话的 `can_continue`，为 `true` 时用 `send_input` 的 `kind:"next"` 传入新要求，否则用 `open_session` 新开会话。
- 认证方式：优先复用本机 `grok` CLI 登录态，也支持宿主机安全存储中的 `XAI_API_KEY`。
- 自检与排障：
  1. 用 `open_session({ engine: "exec", access: "read", work_summary: "检查 Grok 版本与参数", input: { shell: "grok --version; grok --help" } })` 检查本机版本和参数。
  2. 用 `open_session({ engine: "grok-build", workspace: "ws-summon-home", access: "read", work_summary: "验证 Grok Build 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })` 验证端到端响应。
  3. 若未登录且需要 `XAI_API_KEY`，通过隐私窗录入。调用 `send({message:{text:"请在隐私窗填写 Grok API Key。",prompt:{kind:"secret",secret_target:{kind:"env"},questions:[{id:"key",label:"Grok API Key",mode:"secret",env_name:"XAI_API_KEY"}]}}})`。
  4. 若上游参数或 JSON 事件格式变化，可用 `read` 查看引擎 `grok-build` 的 `bridge.mjs`。群专员将引擎 ID、失败的命令或协议现象交给平台维护主控或用户，由其维护桥接与指南。
