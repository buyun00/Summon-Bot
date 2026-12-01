---
name: chatroom
description: Room messages, mentions, choices and private input prompts
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Room messages

A Summon Bot uses `send` to speak in a room it belongs to. The tool supports `reply_to`, `mentions`, `attachments` and `prompt` with the kinds `question`, `permission`, `confirm` or `secret`.

Work engines (AGY, Codex, Claude Code, Grok and exec) put their conclusions and deliverables in the session output. The Summon Bot that opened the session reviews the output and shares it with the room.
