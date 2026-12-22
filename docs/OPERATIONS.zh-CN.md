[English](OPERATIONS.md) | [简体中文](OPERATIONS.zh-CN.md)

# 运行维护

Windows 主机由独立安装的 Tauri 桌面端运行 `%LOCALAPPDATA%/Summon Bot/summon-runtime`，业务数据默认保存在系统用户目录（可通过 `.env` 或环境变量 `SUMMON_DATA_ROOT` 覆写），本机回环地址为 `http://127.0.0.1:8787`（供桌面客户端直接加载）。远程配对的中转 Hub 地址由 `SUMMON_HUB_URL` 注入或在客户端登录页填写。

> **数据目录与中转配置**：新机器直接安装 GitHub Releases 发布的 Tauri 桌面端时无需任何手动路径配置，默认保存在 Windows `%APPDATA%\Relay\data` 或 macOS `~/Library/Application Support/Relay/data`；如需指向自定义目录或预设中转 Hub，可配置 `SUMMON_DATA_ROOT` / `SUMMON_HUB_URL`（参考 [`.env.example`](../.env.example)）。[数据目录选择](../scripts/installation/desktop.mjs) · [默认中枢地址](../web/backend/relay-connector.mjs)

## 1. 启停、状态与日志

以下是 Windows 上外部维护者按需选择的三个操作。Summon 自研群通过[开发与发行流程](DEVELOPMENT.zh-CN.md)交付。

| 操作 | PowerShell |
| --- | --- |
| 启动 | `& "$env:LOCALAPPDATA\Summon Bot\summon-runtime\Start.ps1" -DataRoot $env:SUMMON_DATA_ROOT` |
| 正常停止 | `& "$env:LOCALAPPDATA\Summon Bot\summon-runtime\Stop.ps1" -DataRoot $env:SUMMON_DATA_ROOT` |
| 查看状态 | `npm run summon:status` |

- 在 Windows 上，双击 `Start-Hidden.vbs` 或 `Run.cmd` 可用当前发行版自带的 Node 在后台启动服务。关闭桌面窗口后服务仍在运行，主机和远程连接可用时，网页和手机可继续访问。
- StartupHub 的 `Summon Bot` 计划任务通过 `Start-Hidden.vbs` 启动看门狗，恢复意外退出的 Web 或网关进程。点击「安装更新」会正常停止运行时和看门狗，安装 Windows NSIS 或 macOS 公证 DMG 更新后重启。正常停止会记录运行意图，用户主动暂停的 Bot、对话和执行会话在重启后继续暂停。
- 网关与 Web 就绪后本机入口立即可用，Web 在后台恢复已登记的自管远程连接器（Tailscale / Cloudflare Tunnel），恢复结果体现在 `summon:status` 中；远程连接不可用时不影响本机正常使用。
- 配置文件说明：
  - `config/deployment.json`（Schema 4，数据格式 3）保存当前发行目录、监听地址、`web.accessToken` 与日志轮转设置。
  - `config/model-connections.json`、`config/model-credentials.json` 与加密凭据库 `config/vault.enc`（OS 密钥保护，详见[安全与凭据架构](SECURITY_ARCHITECTURE.zh-CN.md)）：管理模型连接、用途模型表、API Key 与环境变量凭据。日常模型、执行连接与工作区配置均可在网页设置中完成。
- 主要日志位于 `web/logs/`、`web/watchdog/` 与 `capabilities/gateway/logs/`。可在 `config/deployment.json` 中设置 `logs.maxFileBytes`、`logs.maxFiles`、`logs.retentionDays` 与 `logs.sweepIntervalMs`（或按 Web / 网关分别覆写）。托管日志写入失败时服务继续运行，并在 `summon:status` 中报告日志错误。

## 2. 发行与升级

外部开发者可用 `npm run release:web` 同步网页，或按需构建 Windows 本机发行物。自研群交付到 Git，GitHub Actions 构建后，由独立客户端安装更新。[客户端发行与更新](CLIENT_RELEASES.zh-CN.md)

### Windows Node 运行时要求

Windows 构建必须使用已修复 TCP keepalive 栈越界问题（`nodejs/node#62561`）的 Node 24 LTS 版本（`build.mjs` 会主动拒绝 `24.15.0` 与 `25.8.0`）。建议使用 24.21.0 / 24.22.1 或更新的 LTS 版本；若系统默认 Node 不符合要求，可将环境变量 `SUMMON_RELEASE_NODE` 指向可用的独立 Node 可执行文件，或直接用该可执行文件运行 `scripts/release/cli.mjs`。

### 有序排空与安装状态机

- 安装进度持久化在 `config/installation_state.json`，严格按 6 阶段独占推进：`prepared` → `draining` → `converting` → `data_ready` → `runtime_ready` → `done`。
- 安装器确认现行实例支持排空后，关闭自主收件，等待在途调用及其写入完成。默认排空超时为 10 分钟，可用 `--drain-timeout-ms` 调整。
- 协议变更时，发布者须确认同一提交的客户端已在 GitHub Releases 和 TestFlight 可取得，再切换正式运行时。普通安装流程在客户端可用性检查失败时会告警，并可能继续安装。
- 排空超时或手动中断后，可从进度输出或 `summon:status` 查看仍在运行的调用与服务。重跑发行命令会重新准备构建并重试更新。
- 新版本启动后，安装器会清理构建中转目录。清理遇到错误时，结果中的 `cleanupPending` 会给出原因。`<SUMMON_DATA_ROOT>/client-releases` 由客户端发布入口独立维护，不会被后端清理。

## 3. 数据存储与清理历史

- **共享记录。** `capabilities/chatroom/state.sqlite` 保存房间、成员、消息、附件引用、执行会话和平台对象。上传的原件和元数据位于 `capabilities/chatroom/attachments/<id>/`。
- **Bot 独立状态**：`bots/<bot-id>/.local/state.sqlite` 保存各 Bot 的收件箱、内部对话、调用回执与处理游标。
- **模型账本。** `usage.sqlite` 按用途记录 Summon 自身发起的模型请求，以及供应商返回的 Token 计数。
- **重置风险。** 请勿用 `summon:history` 重置正式数据。[清理脚本](../scripts/maintenance/history.mjs)依赖[排空模块](../scripts/installation/drain.mjs)没有导出的 `observeStoppedNativeWriters`，并按 Bot 根目录查找数据库，漏掉了实际的 `.local` 路径。
