# Codex 工作引擎维护指南

- 命令名：`codex`（Windows 下常见路径包含 `%APPDATA%\npm\codex.cmd`、npm vendor 内置 `codex.exe` 或 `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`；macOS/Linux 常见 `~/.local/bin/codex` 或 `/opt/homebrew/bin/codex`）。
- 桥接脚本：`bridge.mjs` 默认复用 Summon 宿主按需懒启动的单份回环常驻 `codex app-server`（WebSocket + 随机 capability token 鉴权），单轮结束后仅断开客户端连接而不杀守护进程，从而跨轮保留内存线程态、MCP 服务与上游 KV 缓存；携带自定义 `env` / `api_grants` 或隔离实验时自动回退至独立 `stdio` 子进程。内置 4 分钟静默心跳提示与 12 分钟零事件自动中断超时。
- 执行策略归属：`bridge.mjs` 默认以用户授权策略运行（`sandbox: "danger-full-access"`、`approvalPolicy: "never"`）；只读研究（`access: "read"`）不再强制绑定 OS 级 `read-only` 沙箱，而是由平台分配隔离的会话 scratch 工作目录（`cwd`），允许 Codex 自由编写并运行临时排查脚本而不污染正式项目仓。仅当调用方显式指定 `sandbox: "read-only"` 时才启用 OS 级文件与网络只读隔离。
- 自检与排障：
  1. 用 `open_session({ engine: "exec", access: "read", work_summary: "检查 Codex 版本与协议参数", input: { shell: "codex --version; codex app-server --help" } })` 检查本机版本和 app-server 参数。
  2. 用 `open_session({ engine: "codex", workspace: "ws-summon-home", access: "read", work_summary: "验证 Codex 桥接连通性", input: { text: "只回复 OK，不修改任何文件。" } })` 验证端到端响应。
  3. 未安装时提示 `npm i -g @openai/codex`；未登录时提示执行 `codex login`；
  4. 若 `codex app-server` 参数或事件格式变化，可用 `read` 查看引擎 `codex` 的 `bridge.mjs`。群专员将引擎 ID、失败的命令或协议现象交给平台维护主控或用户，由其维护桥接与指南。
- 上游文档：`https://developers.openai.com/codex/app-server`
