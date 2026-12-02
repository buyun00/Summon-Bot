---
name: webhooks
description: 创建、修改、测试与排障群入站钩子（支持云端中枢短链 /h/<short_id> 穿透与离线自动补推）
owner_bot: null
env_slots: []
---

# 入站钩子（webhooks）

TeslaMate、CI、监控、快捷指令或脚本可通过 Webhook 向群聊投递通知或事件。节点连接中枢后可用公网短链 `https://<hub>/h/<short_id>`。在线时请求直达本机，离线时中枢验权入队，节点在保留期内重连后补投。

## 管理群钩子

主对话 Bot 调用 `manage_webhooks`，省略 `room` 使用当前群。

| 操作 | 调用 |
| --- | --- |
| 列出本群钩子 | `manage_webhooks({action:"list"})` |
| 创建 | `manage_webhooks({action:"create",name,mode:"notify"})` |
| 修改配置，例如停用 | `manage_webhooks({action:"update",webhook_id,enabled:false})` |
| 轮换令牌 | `manage_webhooks({action:"rotate",webhook_id})` |
| 向本群实际投递测试载荷 | `manage_webhooks({action:"test",webhook_id,payload})` |
| 查最近触发记录 | `manage_webhooks({action:"logs",webhook_id,limit:20})` |
| 删除 | `manage_webhooks({action:"delete",webhook_id})` |

- `notify` 将通知静默发群，可通过 `push_apns` 配置手机推送，不唤醒 Bot 或消耗模型 token。`event` 将外部 JSON 或文本作为私有 `external.event` 交给 `bot_id` 指定的 Bot（默认群主控），由它按 `instructions` 发群或执行动作。创建后仍可修改名称、模式及这些配置。
- 创建或轮换后，告知用户回执中的保险箱条目 `webhook_<short_id>`。Summon 的 `exec` 会解析 `{{vault:webhook_<short_id>.url}}` 和 `{{vault:webhook_<short_id>.token}}`。外部服务由用户从保险箱取值填入其配置。群里只发引用，勿转发原始 `token` 或含令牌的 `curl_example`。
- `test` 直接走本机投递，省略 `payload` 时使用默认样例，按当前模式发群、推送或唤醒 Bot。成功回执只确认本机处理。公网短链是否送达，看对应外部请求的响应或触发记录。

## 外部请求

- 向 `hub_url` 发送 `POST`。未绑定中枢时 `hub_url` 为空，回执中的 `ingest_path` 可用于本机调用，格式为 `http://127.0.0.1:8787/api/webhooks/<id>/ingest`，接受完整 ID 或短 ID。
- 载荷支持 `application/json` 和 `text/plain`。鉴权任选 `X-Webhook-Token: <token>`、`Authorization: Bearer <token>` 或查询参数 `?token=<token>`。
- 同一事件重试时沿用同一个 `X-Idempotency-Key` 请求头或 JSON 字段 `idempotency_key`，不同事件使用不同键。本机在 14 天内去重，重复请求返回 HTTP 200。节点离线时中枢暂存默认 7 天，入队返回 HTTP 202、`queued:true`，`deduplicated` 标示是否重复。入队后仍需节点上线处理。
