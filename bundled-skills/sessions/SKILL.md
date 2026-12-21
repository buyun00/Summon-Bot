---
name: sessions
description: 异步后台会话、exec 命令、Pi 多步核查、外部工作引擎与会话控制
owner_bot: null
env_slots: []
---

# 后台执行与工作引擎（sessions）

用 `open_session` 分派后台工作。

- `engine:"exec"` 用于 1–3 步确定性的本机速查或运行 Bot 自身的 `scripts/*.mjs`（非派发工作引擎的前置步骤）。Windows 下使用 PowerShell 5.1，顶层命令用 `;` 分隔。
- `engine:"pi"` 用于隔离上下文并处理多步任务，例如核查日志或 CI、写一次性脚本、整理多份文档（非派发工作引擎的前置步骤；遇到能力缺口或缺少联网能力时带证据交回主对话由主对话派工）。
- 深度联网调研、当前聊天模型无法联网/搜索证据不足、跨文件工程、复杂根因排障与架构分析直接整包派给 `workbench_static.tools` 中可用且对口的外部工作引擎（各工作引擎平等协作且默认可承接联网任务，无需预查搜索记录；无全局主引擎；用户指定引擎时依其要求）。按该引擎的 `tiers` 选择 `standard`、`deep` 或 `fast`，例如 `input:{text:"分析模块依赖",tier:"deep"}`。Claude Code 与 Grok Build 的桥接不会把派单的 `model`、`effort` 传给 CLI。遇到额度冷却时可等待原会话自动恢复，或先 `stop_session` 停掉冷却会话再交棒其他可用工具。

## 回答、改向与续接

- 用 `send_input` 的 `kind:"reply"` 回答待答请求。有多条时用 `request_id` 标明要回答哪条。
- 运行中仅对支持且当前 `can_steer:true` 的会话用 `kind:"steer"` 改向。Claude Code 与 Grok Build 运行中不支持 `steer`。要改向先用 `stop_session`，停止确认后查看会话的 `can_continue`。
- 已结束的轮次若 `can_continue:true`，用 `kind:"next"` 在原会话提交新要求，否则需要继续工作时另开会话。收到 `interrupted_by_restart` 时，发起 Bot 结合 `can_continue` 与重做是否会重复产生影响，决定续接、重跑或向用户说明。

会话默认同时挂载本群的**群默认工作区**与全部**附属项目工作区**（未传 `workspace` 时，有附属工作区默认 `cwd` 为主附属工作区，否则为群默认工作区；可传 `workspace:"room"` 切到群默认工作区）。进程可用 `SUMMON_ROOM_WORKSPACE`（本群默认工作区，放非代码文档与临时产物）、`SUMMON_CODE_WORKSPACE`（主附属项目工作区）、`SUMMON_ATTACHED_WORKSPACES`、`SUMMON_MOUNTED_WORKSPACES`、`SUMMON_PROJECT_MEMORY_FILE`（当前群项目活规矩板，外部引擎开工前优先直读）、`SUMMON_KNOWLEDGE_INDEX_FILE`、`SUMMON_HOST_PROFILE_FILE`、`SUMMON_HOST_EXPERIENCE_FILE`、`SUMMON_CAPABILITIES_DIR` 和 `SUMMON_KNOWLEDGE_DIR`，由 Bot 发起时还有 `SUMMON_BOT_DIR`。传递凭据时，HTTP API 优先在 `open_session` 顶层传 `api_grants`（经本机代理注入一次性令牌，子进程零明文接触），CLI/SDK 在顶层 `env` 或 `exec` 的 `input.env` 传变量名数组（如 `["VAR_NAME"]`）或 `{{vault:<id>.<key>}}` 对象映射；外部引擎亦通过其声明的 `env_slots` 接收宿主已配置的值。
