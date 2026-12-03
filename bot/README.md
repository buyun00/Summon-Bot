English | [简体中文](README.zh-CN.md)

# Summon Bot runtime

The platform gateway embeds `BotRuntime` from `bot/src/runtime/bot.mjs`. The runtime uses the platform's tool definitions, authorization, persistence and host resource usage accounting. Startup uses the project's managed installation.

Each Bot stores its SQLite runtime state at `bots/<id>/.local/state.sqlite` (inbox events and deliveries, independent waits, conversation and run state, call receipts, and raw transcripts). Incoming room messages first pass through fast-read (`bot/src/runtime/fast-read.mjs`) for `quiet` or `main` routing; main conversations run on `@earendil-works/pi-agent-core`, publish room replies via `send` (supporting foreground `text`, silent `details` handoffs, and interactive `prompt` cards), and dispatch or redirect background work via `open_session` and `send_input`.

Durable Bot context lives in the Bot folder (`bot.json`, `instructions.md`, `skills/`, `scripts/`, `.local/memory/`) together with `host-profile.md`, shared `knowledge/`, and background `RoomDreamer` room summaries (`bot/src/runtime/room-dreamer.mjs`). Bots can persist long-term preferences and shared docs immediately via `save_file`, while `RoomDreamer` consolidates older room turns asynchronously when idle or near the token watermark.
