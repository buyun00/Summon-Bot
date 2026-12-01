[English](README.md) | 简体中文

# Summon 能力服务

宿主网关向各端提供 Summon Bot 的核心能力。

- **群聊和 Bot**。 `capabilities/chatroom/` 和 `capabilities/bot-management/` 管理群聊、Bot、`bundled-bots/` 中的内置模板，以及每个 Bot 的独立目录 `bots/<bot-id>/{bot.json, instructions.md, skills/, scripts/, .local/}`。
- **本机执行**。 `capabilities/services/exec-runner.mjs` 可用 Summon 内置的 Node 运行时执行 Bot 目录下的脚本，也可运行宿主机 CLI 和单行 shell 命令。它通过 `summon-jsonl` 推送实时进度，执行时可从宿主机注入凭据环境变量。
- **模型和凭据**。 `capabilities/models/` 维护模型提供方目录，包含 Codex、Grok 订阅，以及 OpenAI、Anthropic、DeepSeek 和自定义 API。`capabilities/services/secrets.mjs` 负责经独立渠道保存凭据（`runtime.env`）。
- **网关 API**。 `capabilities/gateway/` 提供本机回环 HTTP 和 SSE 接口，供 Web、桌面、iOS 和 Android 客户端使用。
