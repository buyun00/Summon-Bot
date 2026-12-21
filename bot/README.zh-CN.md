[English](README.md) | 简体中文

# Summon Bot 运行时

平台网关从 `bot/src/runtime/bot.mjs` 加载 `BotRuntime`，沿用平台的工具定义、授权、持久化机制和宿主资源用量记录。运行时随项目的托管安装启动。

每个 Bot 的独立 SQLite 状态保存在 `bots/<id>/.local/state.sqlite`，记录活跃收件路由、统一核心主对话与可恢复的并行工作对话（`team_management`、`progress`、`research`）、在途 Run 的按步追加轨迹、调用回执与裁剪续做状态。到来的群消息在多 Bot 群聊、新群自动命名以及主对话运行中插话时先经各成员独立快读（`bot/src/runtime/fast-read.mjs`，支持多目标路由 `record` / `wake` / `hint` / `interrupt` 与按需升档 `elevated_effort`），而在单 Bot 房间（如 Summon 主群、轻量关注主题、单 Bot 私聊）且主对话空闲时，用户消息与开场交接直接跳过快读进入统一核心主对话；统一核心主对话跑在 `@earendil-works/pi-agent-core` 上，支持动作保留上下文裁剪（`bot/src/context/room-history.mjs`）、读图事实保护（`bot/src/agent/model-images.mjs`）与工具去重守卫（`bot/src/agent/tool-invocation.mjs`），通过 `send` 发布群消息（前台 `text`、静默 `details` 内部交接与交互式 `prompt` 卡片），并通过 `open_session` / `send_input` 派发或纠偏后台工作；确需翻查工程原件时可按需调用只读研究助手（`bot/src/runtime/deep-engine-runner.mjs`）。

程序优先的房级 `TaskObserver`（`bot/src/runtime/task-observer.mjs`）直接记账消化常规命令与心跳，仅在关键失败、首个可见成果或暂存变更时唤醒观察模型；统一张力调度（`AttentionScheduler`）按静默与配额边界拉起独立选模的 `RoomDreamer`（`bot/src/runtime/room-dreamer.mjs`）执行三类聚焦梦境（增量浅梦 `digest`、无损整板整理与详略下沉 `consolidate`、跨群全局晋升 `promote`）。长期记忆采用三层作用域：项目活规矩板（`memory/rooms/<shortKey>.md`）、跨项目 `host-profile.md` / `host-experience.md` 均通过 `record_memory` 按 `[topic]` 槽位原地维护，Bot 私有目录保存 `bot.json`、`instructions.md`、`skills/`、`scripts/` 与 `.local/memory/`，冷知识手册通过 `save_file` 存入共享 `knowledge/`。
