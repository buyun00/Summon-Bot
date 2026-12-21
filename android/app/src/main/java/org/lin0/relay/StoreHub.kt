package org.lin0.relay

import org.lin0.relay.SummonStore.Companion.newID
import org.lin0.relay.SummonStore.Companion.roomPath

suspend fun SummonStore.loadFieldOverview(): SummonJson {
    val data = request("/api/field/overview")
    fieldOverview = data
    if (data["proactive_settings"].obj != null) proactiveSettings = data["proactive_settings"]
    fieldActiveTensions = data["tensions"].array?.size ?: 0
    fieldOpenIdeas = data["ideas"].array?.size ?: 0
    return data
}

suspend fun SummonStore.dismissFieldTension(id: String, revision: Int?) {
    val body = SummonJson.Obj(buildMap {
        put("reason", SummonJson.Str("用户已取消关注"))
        if (revision != null) put("revision", revision.numOrNull())
    })
    request("/api/field/tensions/${SummonApiClient.component(id)}/dismiss", "POST", body)
    runCatching { loadFieldOverview() }
}

suspend fun SummonStore.cancelFieldAction(id: String) {
    request(
        "/api/field/actions/${SummonApiClient.component(id)}/cancel",
        "POST",
        SummonJson.obj("reason" to SummonJson.Str("cancelled_by_user")),
    )
    runCatching { loadFieldOverview() }
}

suspend fun SummonStore.actOnFieldIdea(id: String, action: String): String? {
    val res = request(
        "/api/field/ideas/${SummonApiClient.component(id)}/action",
        "POST",
        SummonJson.obj("action" to SummonJson.Str(action)),
    )
    openIdeas = openIdeas.filterNot { it["id"].string == id }
    fieldOpenIdeas = openIdeas.size
    runCatching { loadFieldOverview() }
    scheduleRefresh()
    return res["dispatched_room_id"].string
}

suspend fun SummonStore.sendCrossRoomReply(
    roomId: String,
    text: String,
    replyTo: String? = null,
    taskId: String? = null,
    senderId: String? = null,
) {
    val clean = text.trim()
    if (clean.isEmpty()) return
    val targetRoom = room(roomId)
    val body = SummonJson.Obj(buildMap {
        put("text", SummonJson.Str(clean))
        put("clientId", SummonJson.Str(newID()))
        if (!replyTo.isNullOrBlank()) {
            put("reply_to", SummonJson.obj("kind" to SummonJson.Str("event"), "id" to SummonJson.Str(replyTo)))
        }
        if (!taskId.isNullOrBlank()) {
            put("task_id", SummonJson.Str(taskId))
        }
        if (!senderId.isNullOrBlank() && senderId != "user" && senderId != "system" && targetRoom?.members?.contains(senderId) == true) {
            put("mentions", listOf(senderId).toJsonStrings())
        }
    })
    request(roomPath(roomId) + "/messages", "POST", body)
    rooms = rooms.map { r ->
        if (r.id != roomId) r else {
            val base = r.pendingPrompts.ifEmpty { listOfNotNull(r.pendingPrompt) }
            val remaining = base.filter { p ->
                when {
                    !replyTo.isNullOrBlank() && p.messageId == replyTo -> false
                    !taskId.isNullOrBlank() && p.taskId == taskId -> false
                    else -> p.kind != "reply"
                }
            }
            r.copy(pendingPrompt = remaining.firstOrNull(), pendingPrompts = remaining)
        }
    }
    scheduleRefresh()
}

suspend fun SummonStore.updateProactiveSettings(patch: Map<String, SummonJson>) {
    val saved = request("/api/proactive-settings", "PUT", SummonJson.Obj(patch))
    proactiveSettings = saved
    runCatching { loadFieldOverview() }
}

suspend fun SummonStore.loadSummonDetail(): SummonJson {
    val data = request("/api/summon/detail")
    summonDetail = data
    if (data["proactive_settings"].obj != null) proactiveSettings = data["proactive_settings"]
    return data
}

suspend fun SummonStore.actOnMessageCard(messageId: String, action: String): String? {
    val res = request(
        "/api/messages/${SummonApiClient.component(messageId)}/card-action",
        "POST",
        SummonJson.obj("action" to SummonJson.Str(action)),
    )
    activeRoomID?.let { loadRoom(it) }
    runCatching { loadSummonDetail() }
    return res["dispatched_room_id"].string
}

suspend fun SummonStore.removeSurfacePreference(rule: String) {
    request(
        "/api/summon/preferences/remove",
        "POST",
        SummonJson.obj("rule" to SummonJson.Str(rule)),
    )
    runCatching { loadSummonDetail() }
}
