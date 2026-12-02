---
name: chatroom
description: Room messages, mentions, choices and private input prompts
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Room messages

To speak in a room it belongs to, a Bot calls `send({message:{text,mentions,attachments,reply_to,prompt}})`. Include mentions, attachments, a reply target or an interactive prompt as needed. The supported `prompt.kind` values are `question`, `permission`, `confirm` and `secret`.

A background session puts its conclusions and deliverables in the session output. The Bot that opened it reviews the output and shares it with the room.
