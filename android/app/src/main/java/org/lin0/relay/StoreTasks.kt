package org.lin0.relay

import kotlinx.coroutines.cancel
import org.lin0.relay.SummonStore.Companion.roomPath

suspend fun SummonStore.resumeRoomTask(roomId: String, taskId: String, goalRevision: Int? = null, revision: Int? = null) {
    val body = SummonJson.Obj(buildMap {
        put("action", SummonJson.Str("resume"))
        if (goalRevision != null) put("goal_revision", SummonJson.Num(goalRevision.toDouble()))
        if (revision != null) put("revision", SummonJson.Num(revision.toDouble()))
    })
    val res = request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", body)
    SummonRoomWorkState.parse(res["work_state"])?.let { applyWorkState(roomId, it) }
    scheduleActiveRoomRefresh(roomId, 80L)
    scheduleRefresh()
}
suspend fun SummonStore.stopRoomTask(roomId: String, taskId: String, pauseWakeups: Boolean = true) {
    val res = request(
        roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId),
        "POST",
        SummonJson.obj("action" to SummonJson.Str("cancel"), "pause_wakeups" to SummonJson.Bool(pauseWakeups)),
    )
    SummonRoomWorkState.parse(res["work_state"])?.let { applyWorkState(roomId, it) }
    scheduleActiveRoomRefresh(roomId, 80L)
    scheduleRefresh()
}
suspend fun SummonStore.approveRoomGate(roomId: String, taskId: String, gateId: String? = null, goalRevision: Int? = null, revision: Int? = null, stageId: String? = null) {
    val body = SummonJson.Obj(buildMap {
        put("action", SummonJson.Str("approve_gate"))
        if (!gateId.isNullOrBlank()) put("gate_id", SummonJson.Str(gateId))
        if (goalRevision != null) put("goal_revision", SummonJson.Num(goalRevision.toDouble()))
        if (revision != null) put("revision", SummonJson.Num(revision.toDouble()))
        if (!stageId.isNullOrBlank()) put("stage_id", SummonJson.Str(stageId))
    })
    val res = request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", body)
    SummonRoomWorkState.parse(res["work_state"])?.let { applyWorkState(roomId, it) }
    scheduleActiveRoomRefresh(roomId, 80L)
    scheduleRefresh()
}
suspend fun SummonStore.actOnMandate(mandateId: String, action: String, version: Int? = null) {
    val body = SummonJson.Obj(buildMap {
        if (version != null) put("version", SummonJson.Num(version.toDouble()))
    })
    request("/api/mandates/${SummonApiClient.component(mandateId)}/${SummonApiClient.component(action)}", "POST", body)
    scheduleRefresh()
}
suspend fun SummonStore.pauseRoomWakeup(roomId: String, wakeup: SummonRoomWorkWakeup) {
    request(
        "/api/wakeups",
        "POST",
        SummonJson.obj(
            "bot" to SummonJson.Str(wakeup.botId),
            "id" to SummonJson.Str(wakeup.id),
            "revision" to SummonJson.Num((wakeup.revision ?: 1).toDouble()),
            "enabled" to SummonJson.Bool(false),
        ),
    )
    roomWorkStates[roomId]?.let { ws ->
        val updated = ws.copy(activeWakeups = ws.activeWakeups.filterNot { it.id == wakeup.id })
        roomWorkStates = roomWorkStates + (roomId to updated)
        rooms = rooms.map { if (it.id == roomId) it.copy(workState = updated) else it }
    }
    scheduleActiveRoomRefresh(roomId, 80L)
    scheduleRefresh()
}
suspend fun SummonStore.dismissAwaitingReply(roomId: String, taskId: String? = null, messageId: String? = null) {
    if (roomId in dismissingRoomIDs) return
    dismissingRoomIDs = dismissingRoomIDs + roomId
    val connection = connectionGeneration
    val node = nodeGeneration
    val pairs = mutableListOf<Pair<String, SummonJson>>()
    if (!taskId.isNullOrBlank()) pairs += "task_id" to SummonJson.Str(taskId)
    if (!messageId.isNullOrBlank()) pairs += "message_id" to SummonJson.Str(messageId)
    try {
        request(roomPath(roomId) + "/dismiss-awaiting-reply", "POST", SummonJson.obj(*pairs.toTypedArray()))
    } finally {
        if (connection == connectionGeneration && node == nodeGeneration) {
            dismissingRoomIDs = dismissingRoomIDs - roomId
            scheduleActiveRoomRefresh(roomId, 80L)
            scheduleRefresh(includeRemote = false)
        }
    }
}
suspend fun SummonStore.clearRoomTask(roomId: String, taskId: String) {
    val wasWaiting = tasksForRoom(roomId).firstOrNull { it.id == taskId }?.isWaiting == true
    request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", SummonJson.obj("action" to SummonJson.Str("clear")))
    val remaining = tasksForRoom(roomId).filterNot { it.id == taskId }
    roomTasks = if (remaining.isEmpty()) roomTasks - roomId else roomTasks + (roomId to remaining)
    if (wasWaiting) {
        messageHistory[roomId]?.let { history ->
            val updated = history.map { msg ->
                if (!msg.isOwn && msg.prompt == null && msg.awaitingReply) msg.copy(awaitingReply = false) else msg
            }
            messageHistory = messageHistory + (roomId to updated)
        }
    }
    rooms = rooms.map { room ->
        if (room.id != roomId) room
        else room.copy(
            tasks = remaining,
            pendingPrompt = if (wasWaiting && room.pendingPrompt?.kind in setOf("reply", "task_waiting")) null else room.pendingPrompt,
        )
    }
    if (draftTaskIds[roomId] == taskId) setDraftTask(null, null, roomId)
    scheduleActiveRoomRefresh(roomId, 80L)
    scheduleRefresh()
}
suspend fun SummonStore.dismissTaskAlert(roomId: String, taskId: String) {
    request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", SummonJson.obj("action" to SummonJson.Str("dismiss_alert")))
    val updated = tasksForRoom(roomId).map { if (it.id == taskId) it.copy(observerAlert = null) else it }
    roomTasks = roomTasks + (roomId to updated)
    rooms = rooms.map { if (it.id == roomId) it.copy(tasks = updated) else it }
    scheduleActiveRoomRefresh(roomId, 80L)
}

suspend fun SummonStore.retrySuspendedRun(conversationId: String, runId: String?) {
    val fields = mutableListOf(
        "target" to SummonJson.obj("kind" to SummonJson.Str("conversation"), "id" to SummonJson.Str(conversationId))
    )
    if (!runId.isNullOrBlank()) fields += "run_id" to SummonJson.Str(runId)
    request("/api/executions/retry", "POST", SummonJson.Obj(fields.toMap()))
    scheduleRefresh()
}
suspend fun SummonStore.dismissSuspendedRun(roomId: String, botId: String?, runId: String?) {
    val fields = mutableListOf<Pair<String, SummonJson>>()
    if (!runId.isNullOrBlank()) fields += "run_id" to SummonJson.Str(runId)
    if (!botId.isNullOrBlank()) fields += "bot_id" to SummonJson.Str(botId)
    request(roomPath(roomId) + "/suspended/dismiss", "POST", SummonJson.Obj(fields.toMap()))
    scheduleActiveRoomRefresh(roomId, 80L)
    scheduleRefresh()
}
suspend fun SummonStore.stopRoom(roomId: String, pauseWakeups: Boolean = true) {
    optimisticRoomWork = optimisticRoomWork - roomId
    val res = request(
        roomPath(roomId) + "/stop",
        "POST",
        SummonJson.obj("pause_wakeups" to SummonJson.Bool(pauseWakeups)),
    )
    res["stop_epoch"].int?.let { epoch ->
        roomStopEpochs[roomId] = maxOf(roomStopEpochs[roomId] ?: 0, epoch)
    }
    roomActivities = roomActivities + (roomId to emptyList())
    val ws = SummonRoomWorkState.parse(res["work_state"])
    if (ws != null) {
        applyWorkState(roomId, ws)
    } else {
        roomTasks = roomTasks - roomId
        roomExecutions = roomExecutions + (roomId to emptyList())
    }
    scheduleActiveRoomRefresh(roomId, 120L)
    scheduleRefresh()
}
