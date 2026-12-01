---
name: webhooks
description: 创建、修改、测试与排障群入站钩子（支持云端中枢短链 /h/<short_id> 穿透与离线自动补推）
owner_bot: null
env_slots: []
---

# 入站钩子（webhooks）

外部服务（TeslaMate、CI、监控告警、快捷指令、定时脚本等）通过入站 Webhook 把事件或通知推送到指定群聊。节点连上云端中枢后，自动获得公网短链 `https://<中枢>/h/<short_id>`：在线时直达本机，离线时由中枢验权暂存并在本机恢复在线后自动补推。

## 怎么用

主对话 Bot 直接调用 `manage_webhooks`（在当前群省略 `room`）：

- **查看本群钩子**：`manage_webhooks({ action: "list" })`
- **创建钩子**：`manage_webhooks({ action: "create", name, mode: "notify" | "event", bot_id?, push_apns?, instructions? })`
  - `notify`：静默入群并可选触发手机推送（不唤醒 Bot、零 Token 消耗），适合纯通知/告警。
  - `event`：把外部 JSON / 文本作为私有 `external.event` 投递给指定 Bot（默认群主控），由 Bot 按 `instructions` 提炼人话再发群或执行动作。
  - 创建和轮换返回的一次性 `token`、公网短链 `hub_url` 和 `curl_example` 直接交给用户保存。
- **修改配置**：`manage_webhooks({ action: "update", webhook_id, name?, mode?, bot_id?, push_apns?, enabled?, instructions? })`
- **轮换 Token**：`manage_webhooks({ action: "rotate", webhook_id })`
- **测试连通**：`manage_webhooks({ action: "test", webhook_id, payload? })`
- **查看最近触发记录**：`manage_webhooks({ action: "logs", webhook_id, limit?: 20 })`
- **删除钩子**：`manage_webhooks({ action: "delete", webhook_id })`

## 外部调用格式

- **地址**：优先使用 `hub_url`（`POST https://<中枢>/h/<short_id>`）；纯本机调用也支持 `POST http://127.0.0.1:8787/api/webhooks/<id>/ingest`（ID 与短 ID 均兼容）。
- **鉴权**：`X-Webhook-Token: <token>`、`Authorization: Bearer <token>` 或 query 参数 `?token=<token>` 三选一。
- **幂等去重**：可选头 `X-Idempotency-Key: <key>`（或 JSON 字段 `idempotency_key`），14 天内重复推送自动去重返回 200。
- **内容格式**：支持 `application/json` 和 `text/plain`。
