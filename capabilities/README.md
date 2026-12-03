English | [简体中文](README.zh-CN.md)

# Summon Capabilities

The host gateway exposes Summon Bot's core microkernel capabilities:

- **Chatrooms & Bots** (`capabilities/chatroom/`, `capabilities/bot-management/`): group chatrooms, direct Bot management, bundled Bot templates (`bundled-bots/`), and standalone per-Bot folders (`bots/<bot-id>/{bot.json, instructions.md, skills/, scripts/, .local/}`).
- **Local Execution Primitive** (`capabilities/services/exec-runner.mjs`): executes Bot folder scripts via Summon's built-in Node runtime, host CLI commands, or shell one-liners with `summon-jsonl` live progress streaming and host secret env injection.
- **Models and secrets.** `capabilities/models/` manages Codex and Grok subscriptions and OpenAI, Anthropic, DeepSeek and custom API connections. `capabilities/services/secrets.mjs` stores structured secrets in `config/vault.json`. Fields with an `env_name` are also available through `config/runtime.env`. Managed model credentials use `config/model-credentials.json`.
- **Gateway API.** `capabilities/gateway/` serves business HTTP and SSE on the host's loopback interface. Web and Tauri reach it through the Web backend. Clients connected through Relay Hub, including iOS and Android, send requests through their paired online node.
