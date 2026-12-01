---
name: webhooks
description: Create, update, test and diagnose room webhooks, including hub short URLs and deferred delivery
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Inbound room webhooks

TeslaMate, CI, monitoring alerts, shortcuts and scheduled scripts can post events or notifications to a room. A node connected to the cloud hub receives a public short URL at `https://<hub>/h/<short_id>`. Requests reach an online node directly. The hub authenticates and temporarily queues requests for an offline node, then delivers them when it reconnects.

## Manage a hook

The main-conversation Bot calls `manage_webhooks`. Omit `room` to use the current room.

| Action | Call |
| --- | --- |
| List the room's hooks | `manage_webhooks({ action: "list" })` |
| Create | `manage_webhooks({ action: "create", name, mode: "notify" | "event", bot_id?, push_apns?, instructions? })` |
| Update | `manage_webhooks({ action: "update", webhook_id, name?, mode?, bot_id?, push_apns?, enabled?, instructions? })` |
| Rotate the token | `manage_webhooks({ action: "rotate", webhook_id })` |
| Test connectivity | `manage_webhooks({ action: "test", webhook_id, payload? })` |
| Read recent triggers | `manage_webhooks({ action: "logs", webhook_id, limit?: 20 })` |
| Delete | `manage_webhooks({ action: "delete", webhook_id })` |

In `notify` mode the event appears quietly in the room, with optional mobile push. No Bot wakes and no model tokens are consumed. In `event` mode the designated Bot (the room lead by default) receives external JSON or text as a private `external.event`. It uses `instructions` to summarize the event for people or take action. After creation or token rotation, give the user the one-time `token`, public `hub_url` and `curl_example` to save.

## Send a request

Prefer `POST https://<hub>/h/<short_id>` from `hub_url`. For local callers, `POST http://127.0.0.1:8787/api/webhooks/<id>/ingest` accepts a full or short ID. Authenticate with `X-Webhook-Token: <token>`, `Authorization: Bearer <token>` or the query parameter `?token=<token>`. The optional `X-Idempotency-Key: <key>` header or JSON field `idempotency_key` deduplicates a repeat within 14 days and returns HTTP 200. Supported content types are `application/json` and `text/plain`.
