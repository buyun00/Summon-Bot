[English](README.md) | 简体中文

# Summon 能力服务

宿主网关向各端提供 Summon Bot 的核心能力。

- **群聊和 Bot**。 `capabilities/chatroom/` 和 `capabilities/bot-management/` 管理群聊、Bot、`bundled-bots/` 中的内置模板，以及每个 Bot 的独立目录 `bots/<bot-id>/{bot.json, instructions.md, skills/, scripts/, .local/}`。
- **本机执行**。 `capabilities/services/exec-runner.mjs` 可用 Summon 内置的 Node 运行时执行 Bot 目录下的脚本，也可运行宿主机 CLI 和单行 shell 命令。它通过 `summon-jsonl` 推送实时进度，执行时可从宿主机注入凭据环境变量。
- **模型和凭据。** `capabilities/models/` 管理 Codex、Grok 订阅，以及 OpenAI、Anthropic、DeepSeek 和自定义 API 连接。`capabilities/services/secrets.mjs` 将结构化凭据保存在 `config/vault.json`，绑定了 `env_name` 的字段还可通过 `config/runtime.env` 使用。托管的模型凭据保存在 `config/model-credentials.json`。
- **网关 API。** `capabilities/gateway/` 在主机回环接口提供业务 HTTP 和 SSE 服务。网页及 Tauri 桌面端经 Web 后端访问网关。通过中转 Hub 连接的客户端（包括 iOS 和 Android）经已配对的在线节点转发请求。
