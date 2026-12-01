---
name: wakeups
description: Wake a specified Bot once, on a recurring schedule or in response to room events
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Time- and event-based wakeups

Use `set_wakeup` to create or update a rule for a specific Bot. The local Summon service schedules the rule while the host is online.

- `kind: "time"` schedules one reminder at `at`, an ISO timestamp with a time zone.
- `kind: "recurring_time"` repeats from `at` every `interval_ms` milliseconds. The minimum interval is `1000`.
- `kind: "event"` wakes the Bot on a matching room event or message type.
