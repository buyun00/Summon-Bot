---
name: webhooks
description: Create, update, test and diagnose room webhooks, including hub short URLs and deferred delivery
owner_bot: null
env_slots: []
---

English | [简体中文](SKILL.md)

# Inbound room webhooks

TeslaMate, CI, monitoring, shortcuts and scripts can deliver notifications or events to a room through a webhook. A node connected to the hub can use the public short URL `https://<hub>/h/<short_id>`. Requests reach an online node directly. The hub authenticates and queues requests for an offline node and delivers them if it reconnects within the retention period.

## Manage a room hook

The main-conversation Bot calls `manage_webhooks`. Omit `room` to use the current room.

| Action | Call |
| --- | --- |
| List the room's hooks | `manage_webhooks({action:"list"})` |
| Create | `manage_webhooks({action:"create",name,mode:"notify"})` |
| Update, for example to disable | `manage_webhooks({action:"update",webhook_id,enabled:false})` |
| Rotate the token | `manage_webhooks({action:"rotate",webhook_id})` |
| Deliver a real test payload to this room | `manage_webhooks({action:"test",webhook_id,payload})` |
| Read recent triggers | `manage_webhooks({action:"logs",webhook_id,limit:20})` |
| Delete | `manage_webhooks({action:"delete",webhook_id})` |

- `notify` posts quietly to the room, with optional mobile push via `push_apns`. It wakes no Bot and uses no model tokens. `event` delivers external JSON or text as a private `external.event` to the Bot in `bot_id` (the room lead by default), which follows `instructions` to post or act. The name, mode and these settings can also be updated after creation.
- After creation or rotation, give the user the vault entry `webhook_<short_id>` from the receipt. Summon's `exec` resolves `{{vault:webhook_<short_id>.url}}` and `{{vault:webhook_<short_id>.token}}`. For an external service, the user copies the values from the vault into that service's configuration. Share only references in the room. Keep the raw `token` and token-bearing `curl_example` out of chat.
- `test` delivers locally, using a default sample if `payload` is omitted. It can post, send a push or wake a Bot according to the hook's mode. A successful receipt confirms local processing only. Check the corresponding external request's response or trigger record for delivery through the public short URL.

## Send a request

- Send a `POST` to `hub_url`. Without a hub binding, `hub_url` is empty. Use the returned `ingest_path` for local calls at `http://127.0.0.1:8787/api/webhooks/<id>/ingest`. It accepts either the full ID or the short ID.
- Send `application/json` or `text/plain`. Authenticate with `X-Webhook-Token: <token>`, `Authorization: Bearer <token>` or the query parameter `?token=<token>`.
- Reuse the same `X-Idempotency-Key` header or JSON field `idempotency_key` for retries of one event. Give different events different keys. The local node deduplicates within 14 days and returns HTTP 200 for a duplicate. For an offline node, the hub queues requests for 7 days by default and returns HTTP 202 with `queued:true` and a `deduplicated` flag. The node still needs to reconnect to process the event.
