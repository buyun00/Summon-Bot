# Claude Code 工作引擎维护指南

- 合规要求：只调用官方未修改的本机 `claude` CLI，不抓取 OAuth token 或冒充客户端头直连私有接口。
- 桥接脚本：`bridge.mjs` 使用 `claude --print --output-format stream-json --verbose` 并通过 `--resume <session_id>` 支持多轮续接。
- 运行中不支持 `steer` 改道。需要改向时先调用 `stop_session`。确认停止后查看会话的 `can_continue`，为 `true` 时用 `send_input` 的 `kind:"next"` 传入新要求，否则用 `open_session` 新开会话。
- 认证方式：支持本机 `claude` 官方 CLI 订阅登录，也支持宿主机安全存储中的 `ANTHROPIC_API_KEY`。
- 自检与排障：
  1. 用 `open_session({ engine: "exec", access: "read", work_summary: "检查 Claude Code 版本与参数", input: { shell: "claude --version; claude --help" } })` 检查本机版本和参数。
  2. 用 `open_session({ engine: "claude-code", workspace: "ws-summon-home", access: "read", work_summary: "验证 Claude Code 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })` 验证端到端响应。
  3. 未登录时提示用户在终端完成 `claude` 登录或通过隐私输入窗配置 `ANTHROPIC_API_KEY`；
  4. 若上游参数或 `stream-json` 结构变化，可用 `read` 查看引擎 `claude-code` 的 `bridge.mjs`。群专员将引擎 ID、失败的命令或协议现象交给平台维护主控或用户，由其维护桥接与指南。
