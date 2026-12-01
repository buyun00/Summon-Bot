# OpenCode (ACP) 工作引擎维护指南

- 接入协议：标准 **ACP（Agent Client Protocol，JSON-RPC 2.0 over stdio）**，由平台内置的通用 `capabilities/engines/acp-bridge.mjs` 驱动，启动命令为 `opencode acp`。
- 命令名：`opencode`（Windows 下常见路径包含 `%APPDATA%\npm\opencode.cmd`、`%USERPROFILE%\.opencode\bin\opencode.exe`、`%USERPROFILE%\bin\opencode.exe`、`%USERPROFILE%\.bun\bin\opencode.exe`；macOS/Linux 常见 `~/.opencode/bin/opencode`、`~/.local/bin/opencode` 或 `/opt/homebrew/bin/opencode`）。
- 授权方式：
  1. 在本机终端运行 `opencode` 后输入 `/connect` 登录 OpenCode Go / Zen（配置保存在 `~/.config/opencode/`）；
  2. 或在 Summon Bot 的「凭据与环境变量」中配置 `OPENCODE_API_KEY`。
- 模型格式：OpenCode 模型 ID 采用 `<provider>/<model>` 格式（例如 `opencode-go/deepseek-v4.1-flash`、`opencode-go/deepseek-v4-pro`、`opencode/deepseek-v4.1-flash`）。
- 执行策略：ACP 桥接默认以自动放行模式运行（自动选择 `allow_always` / `allow_once` 响应 `session/request_permission`），支持 `session/load` 续接同一会话、`session/cancel` 中断与硬改道 `steer`，以及通过 `session/set_config_option` / `session/set_model` 动态切模型。
- 自检与排障：
  1. 用 `open_session({ engine: "exec", input: { shell: "opencode --version" } })` 与 `opencode models` 核实本机安装与已登录模型列表；
  2. 再用 `open_session({ engine: "opencode", workspace: "ws-summon-home", work_summary: "验证 OpenCode ACP 连通性", input: { text: "只回复 OK，不修改任何文件。" } })` 做端到端自检；
  3. 若尚未安装，引导用户安装 OpenCode CLI（`npm i -g opencode-ai` 或官方安装脚本）并执行 `/connect` 或配置 `OPENCODE_API_KEY`。
- 上游文档：`https://opencode.ai/docs/acp` / `https://agentclientprotocol.com`
