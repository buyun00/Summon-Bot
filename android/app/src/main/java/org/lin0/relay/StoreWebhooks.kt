package org.lin0.relay

import org.lin0.relay.SummonStore.Companion.roomPath

suspend fun SummonStore.listRoomWebhooks(roomId: String): List<SummonRoomWebhook> {
    val data = request(roomPath(roomId) + "/webhooks")
    val list = data["items"].array ?: data["webhooks"].array
    return list.orEmpty().mapNotNull(SummonRoomWebhook::parse)
}
suspend fun SummonStore.createRoomWebhook(
    roomId: String,
    name: String,
    mode: String,
    targetBotId: String?,
    instructions: String?,
    pushApns: Boolean,
): SummonWebhookSecret {
    val body = SummonJson.Obj(buildMap {
        put("name", SummonJson.Str(name.trim()))
        put("mode", SummonJson.Str(mode))
        if (!targetBotId.isNullOrBlank()) put("bot_id", SummonJson.Str(targetBotId))
        if (!instructions.isNullOrBlank()) put("instructions", SummonJson.Str(instructions.trim()))
        put("push_apns", SummonJson.Bool(pushApns))
    })
    val data = request(roomPath(roomId) + "/webhooks", "POST", body)
    val webhook = SummonRoomWebhook.parse(data["webhook"]) ?: throw SummonApiException.invalidResponse
    return SummonWebhookSecret(
        webhook = webhook,
        token = data["token"].string,
        hubUrl = data["hub_url"].string ?: webhook.hubUrl,
        curlExample = data["curl_example"].string,
        title = "Webhook 已创建",
    )
}
suspend fun SummonStore.updateRoomWebhook(roomId: String, webhookId: String, enabled: Boolean) {
    request(
        roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId),
        "PATCH",
        SummonJson.obj("enabled" to SummonJson.Bool(enabled)),
    )
}
suspend fun SummonStore.editRoomWebhook(
    roomId: String,
    webhookId: String,
    name: String? = null,
    mode: String? = null,
    targetBotId: String? = null,
    includeBotId: Boolean = false,
    instructions: String? = null,
    pushApns: Boolean? = null,
    rotate: Boolean = false,
): SummonWebhookSecret {
    val body = SummonJson.Obj(buildMap {
        if (name != null) put("name", SummonJson.Str(name.trim()))
        if (mode != null) put("mode", SummonJson.Str(mode))
        if (includeBotId) {
            put("bot_id", if (!targetBotId.isNullOrBlank()) SummonJson.Str(targetBotId) else SummonJson.Null)
        }
        if (instructions != null) put("instructions", SummonJson.Str(instructions.trim()))
        if (pushApns != null) put("push_apns", SummonJson.Bool(pushApns))
        if (rotate) put("rotate", SummonJson.Bool(true))
    })
    val data = request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId), "PATCH", body)
    val webhook = SummonRoomWebhook.parse(data["webhook"]) ?: throw SummonApiException.invalidResponse
    return SummonWebhookSecret(
        webhook = webhook,
        token = data["token"].string,
        hubUrl = data["hub_url"].string ?: webhook.hubUrl,
        curlExample = data["curl_example"].string,
        title = if (rotate) "Token 已轮换" else "Webhook 已更新",
    )
}
suspend fun SummonStore.testRoomWebhook(roomId: String, webhookId: String): SummonJson =
    request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId) + "/test", "POST", SummonJson.Obj(emptyMap()))
suspend fun SummonStore.listRoomWebhookLogs(roomId: String, webhookId: String, limit: Int = 20): List<SummonWebhookLog> {
    val data = request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId) + "/logs?limit=$limit")
    return data["items"].array.orEmpty().mapNotNull(SummonWebhookLog::parse)
}
suspend fun SummonStore.deleteRoomWebhook(roomId: String, webhookId: String) {
    request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId), "DELETE", null)
}
