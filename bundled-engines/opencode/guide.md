# OpenCode (ACP) 工作引擎维护指南

- 接入协议：标准 **ACP（Agent Client Protocol，JSON-RPC 2.0 over stdio）**，由平台内置的通用 `capabilities/engines/acp-bridge.mjs` 驱动，启动命令为 `opencode acp`。
- 命令名：`opencode`（Windows 下常见路径包含 `%APPDATA%\npm\opencode.cmd`、`%USERPROFILE%\.opencode\bin\opencode.exe`、`%USERPROFILE%\bin\opencode.exe`、`%USERPROFILE%\.bun\bin\opencode.exe`；macOS/Linux 常见 `~/.opencode/bin/opencode`、`~/.local/bin/opencode` 或 `/opt/homebrew/bin/opencode`）。
- 授权方式：
  1. 在本机终端运行 `opencode` 后输入 `/connect` 登录 OpenCode Go / Zen（配置保存在 `~/.config/opencode/`）；
  2. 或在 Summon Bot 的「凭据与环境变量」中配置 `OPENCODE_API_KEY`。
- 模型格式：OpenCode 模型 ID 采用 `<provider>/<model>` 格式（例如 `opencode-go/deepseek-v4.1-flash`、`opencode-go/deepseek-v4-pro`、`opencode/deepseek-v4.1-flash`）。
- ACP 桥接自动选择 `allow_always` 或 `allow_once` 响应 `session/request_permission`。已有原生会话 ID 且服务端支持 `session/load` 时尝试续接，无法加载则用 `session/new` 新建会话。启动时通过 `session/set_config_option` 或 `session/set_model` 尝试应用所选模型，失败时可能沿用当前模型。运行中 `steer` 用于改任务方向，硬中断通过 `session/cancel` 发送。
- 自检与排障：
  1. 用 `open_session({ engine: "exec", access: "read", work_summary: "检查 OpenCode 版本和模型目录", input: { shell: "opencode --version; opencode models" } })` 查看本机版本和可列出的模型。
  2. 用 `open_session({ engine: "opencode", workspace: "ws-summon-home", access: "read", work_summary: "验证 OpenCode ACP 连通性", input: { text: "只回复 OK，不修改任何文件。" } })` 验证端到端响应。
  3. 若尚未安装，引导用户安装 OpenCode CLI（`npm i -g opencode-ai` 或官方安装脚本）并执行 `/connect` 或配置 `OPENCODE_API_KEY`。
- 上游文档：`https://opencode.ai/docs/acp` / `https://agentclientprotocol.com`
