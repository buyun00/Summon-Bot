---
name: chatroom
description: 群聊发言、@点名、选择框与隐私输入窗
owner_bot: null
env_slots: []
---

# 群聊与消息能力（chatroom）

Bot 在所属群发言时调用 `send({message:{text,mentions,attachments,reply_to,prompt}})`，按需填写点名、附件、回复目标和交互卡。`prompt.kind` 可取 `question`、`permission`、`confirm` 或 `secret`。

后台会话将结论和产出写入会话输出，由发起 Bot 审阅后发群。
