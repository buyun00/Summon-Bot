---
name: wakeups
description: Wake a specified Bot once, on a recurring schedule or in response to room events
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Time- and event-based wakeups

The local Summon service schedules wakeups while the host is online. `set_wakeup` defaults to the calling Bot. Use `bot` to select another member you may manage.

- **Create** with `subscription:"new"` and put the rule in `event_or_time`. For example, `set_wakeup({subscription:"new",event_or_time:{kind:"event",type:"message",room:roomId}})` triggers on a message in the specified room.
- **Schedule** with the same outer arguments. For a one-time reminder use `event_or_time:{kind:"time",at}`, where `at` is an ISO timestamp with a time zone. For an hourly reminder starting at `at`, use `event_or_time:{kind:"recurring_time",at,interval_ms:3600000}`. The minimum interval is 1000 milliseconds.
- **Update** with the existing rule's `subscription:{id,revision}` and the new rule, or just change its enabled state, as in `set_wakeup({subscription:{id,revision},enabled:false})`. **Delete** with `set_wakeup({subscription:id,remove:true})`.
