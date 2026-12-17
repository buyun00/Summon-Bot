[English](README.md) | 简体中文

# Summon 能力服务

宿主网关向各端提供 Summon Bot 的核心能力：

- **群聊、SuperBot 与专员管理**：`capabilities/chatroom/` 与 `capabilities/bot-management/` 管理群聊生命周期、常驻主控 **Summon（SuperBot，`group-lead`）**、专职成员的四层信息隔离与跨项目复用，以及每个 Bot 的独立目录 `bots/<bot-id>/{bot.json, instructions.md, skills/, scripts/, .local/}`（`bundled-bots/` 仅作存量 EggBot 兼容保留）。
- **双工作区、三层记忆与认知内核**：`capabilities/platform/`、`capabilities/memory/` 与 `capabilities/knowledge/` 提供每群自带的群默认工作区 × 附属项目工作区、`record_memory` 三层作用域写入内核、提议/异议与统一工作入口边界检查（`cognition-decisions.mjs`）、用户原话溯源（`cognition-origin.mjs`）以及可恢复的群状态摘要（`room-state-summary.mjs`）。
- **本机执行与平权工作引擎**：`capabilities/services/exec-runner.mjs` 与 `capabilities/engines/` 统一调度 `exec`、`pi` 及所有平权外部工作引擎（`codex`、`agy`、`claude-code`、`grok-build`、`opencode` / 通用 ACP 桥），提供 `summon-jsonl` 实时进度流、三层交接上下文与目标版本增量同步。
- **模型路由与加密凭据安全**：`capabilities/models/` 管理 Codex、Grok 订阅与 OpenAI、Anthropic、DeepSeek、OpenRouter 等 API 连接及深思后端解析（`deep-resolver.mjs`）；`capabilities/services/secrets.mjs` 与 `vault-crypto.mjs` 将凭据加密保存在 OS 密钥保护的 `config/vault.enc`（零 `process.env` 污染），配合会话级本机出站代理 `secret-broker.mjs`（`api_grants`）、结构化 `env` 绑定与全平台唯一脱敏核 `capabilities/shared/redaction.mjs` 防止明文泄漏；托管模型凭据保存在 `config/model-credentials.json`。
- **网关 API**：`capabilities/gateway/` 在主机回环接口提供 Protocol 3 业务 HTTP、SSE 与本机 `/api/internal/*` 服务。网页及 Tauri 桌面端经 Web 后端访问网关；通过中转 Hub 连接的客户端（包括 iOS 和 Android）经已配对的在线节点转发请求。
