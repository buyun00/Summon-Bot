---
name: wakeups
description: 定时、周期或按群事件唤醒指定 Bot
owner_bot: null
env_slots: []
---

# 定时与事件唤醒（wakeups）

本机在线时由 Summon 服务调度唤醒。`set_wakeup` 默认唤醒发起调用的 Bot，可用 `bot` 指定自己有权管理的成员。

- **新建**用 `subscription:"new"`，规则放在 `event_or_time`。例如 `set_wakeup({subscription:"new",event_or_time:{kind:"event",type:"message",room:roomId}})` 在指定群出现消息时触发。
- **定时**沿用相同的外层参数。一次性提醒用 `event_or_time:{kind:"time",at}`，`at` 为带时区的 ISO 时间。周期提醒用 `event_or_time:{kind:"recurring_time",at,interval_ms:3600000}`，从 `at` 起每小时唤醒，间隔至少为 1000 毫秒。
- **更新**传已有规则的 `subscription:{id,revision}` 及新规则，或只改启用状态，例如 `set_wakeup({subscription:{id,revision},enabled:false})`。**删除**用 `set_wakeup({subscription:id,remove:true})`。
