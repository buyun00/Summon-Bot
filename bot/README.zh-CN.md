[English](README.md) | 简体中文

# Summon Bot 运行时

平台网关从 `bot/src/runtime/bot.mjs` 加载 `BotRuntime`，沿用平台的工具定义、授权、持久化机制和宿主资源用量记录。运行时随项目的托管安装启动。

每个 Bot 的独立 SQLite 状态保存在 `bots/<id>/.local/state.sqlite`，记录收件与投递、独立等待、对话与运行状态、调用回执和原始对话。新群消息先经快读（`bot/src/runtime/fast-read.mjs`）作 `quiet` 或 `main` 分流；主对话跑在 `@earendil-works/pi-agent-core` 上，通过 `send` 发布群消息（支持前台 `text`、静默 `details` 内部交接与交互式 `prompt` 卡片），并通过 `open_session` / `send_input` 派发或纠偏后台工作。

长期资料与记忆以文件夹方式组织（`bot.json`、`instructions.md`、`skills/`、`scripts/`、`.local/memory/`），配合用户级 `host-profile.md`、共享 `knowledge/` 与后台 `RoomDreamer` 活体群摘要（`bot/src/runtime/room-dreamer.mjs`）。主对话当轮即可调 `save_file` 实时写入长期偏好和知识文档，`RoomDreamer` 则在群空闲或达到高水位时异步整理历史对话。
