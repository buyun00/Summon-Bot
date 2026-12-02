# Codex 工作引擎维护指南

- 命令名：`codex`（Windows 下常见路径包含 `%APPDATA%\npm\codex.cmd`、npm vendor 内置 `codex.exe` 或 `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`；macOS/Linux 常见 `~/.local/bin/codex` 或 `/opt/homebrew/bin/codex`）。
- 桥接脚本：`bridge.mjs` 启动 `codex app-server` 并通过 JSON-RPC 维护原生 `thread`、`turn`、实时进度、审批与 `turn/steer`。
- 执行策略归属：`bridge.mjs` 默认以用户授权策略运行（`sandbox: "danger-full-access"`、`approvalPolicy: "never"`），日常业务任务只需在 `input.text` 中表达业务边界（如只读排查、不改线上），无需手动覆写底层沙盒或审批参数。仅在维护排查或用户明确要求改变引擎隔离策略时，才通过 `open_session` 的 `input.sandbox` 或 `input.approvalPolicy` 传入覆盖值，例如 `input:{text:"检查项目说明",sandbox:"read-only"}`（注意 `sandbox: "read-only"` 会启用 OS 级文件与网络隔离，限制本机凭据读取与外网访问）。
- 自检与排障：
  1. 用 `open_session({ engine: "exec", access: "read", work_summary: "检查 Codex 版本与协议参数", input: { shell: "codex --version; codex app-server --help" } })` 检查本机版本和 app-server 参数。
  2. 用 `open_session({ engine: "codex", workspace: "ws-summon-home", access: "read", work_summary: "验证 Codex 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })` 验证端到端响应。
  3. 未安装时提示 `npm i -g @openai/codex`；未登录时提示执行 `codex login`；
  4. 若 `codex app-server` 参数或事件格式变化，可用 `read` 查看引擎 `codex` 的 `bridge.mjs`。群专员将引擎 ID、失败的命令或协议现象交给平台维护主控或用户，由其维护桥接与指南。
- 上游文档：`https://developers.openai.com/codex/app-server`
