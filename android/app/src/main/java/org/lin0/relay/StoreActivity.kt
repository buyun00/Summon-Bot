package org.lin0.relay

import java.time.Instant

suspend fun SummonStore.selectRoom(id: String) {
    ensureRoomActive(id)
    loadRoom(id)
}

fun SummonStore.ensureRoomActive(id: String) {
    activeRoomID = id
    recordRoomOpenedPresence(id)
}
fun SummonStore.deactivateRoom(id: String) {
    if (activeRoomID == id) {
        activeRoomID = null
        reportPresenceTransition("heartbeat", null)
    }
}

fun SummonStore.isRoomOpen(id: String): Boolean = protocolReady && activeRoomID == id

private val workingExecutionStatuses = setOf(
    "opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"
)

fun SummonStore.workingBotIDsForRoom(id: String): Set<String> {
    if (room(id)?.isArchived != false) return emptySet()
    val ids = mutableSetOf<String>()
    for (activity in activitiesForRoom(id)) {
        if (activity.isWorking && bot(activity.botId)?.isPaused != true) {
            ids.add(activity.botId)
        }
    }
    val execs = workStateForRoom(id)?.liveExecutions ?: activeExecutionsForRoom(id)
    for (exec in execs) {
        if (exec["status"].stringValue in workingExecutionStatuses) {
            val botId = exec["execution_actor"]["id"].string ?: exec["bot_id"].string
            if (!botId.isNullOrBlank() && bot(botId)?.isPaused != true) {
                ids.add(botId)
            }
        }
    }
    optimisticWorkForRoom(id)?.let { opt ->
        if (bot(opt.botId)?.isPaused != true) ids.add(opt.botId)
    }
    return ids
}

fun SummonStore.isBotWorkingInRoom(botId: String, roomId: String): Boolean {
    if (room(roomId)?.isArchived != false) return false
    if (bot(botId)?.isPaused == true) return false
    if (optimisticWorkForRoom(roomId)?.botId == botId) return true
    if (activitiesForRoom(roomId).any { it.botId == botId && it.isWorking }) return true
    val execs = workStateForRoom(roomId)?.liveExecutions ?: activeExecutionsForRoom(roomId)
    for (exec in execs) {
        if (exec["status"].stringValue in workingExecutionStatuses) {
            val id = exec["execution_actor"]["id"].string ?: exec["bot_id"].string
            if (id == botId) return true
        }
    }
    return false
}

fun SummonStore.isBotWorking(botId: String): Boolean {
    val target = bot(botId) ?: return false
    if (target.isPaused) return false
    if (target.activity == "working") return true
    return rooms.any { !it.isArchived && isBotWorkingInRoom(botId, it.id) }
}

fun SummonStore.botMotion(botId: String, roomId: String? = null): String {
    val target = bot(botId) ?: return "idle"
    if (target.isPaused) return "asleep"
    if (roomId != null) {
        if (isBotWorkingInRoom(botId, roomId)) return "work"
    } else if (isBotWorking(botId)) {
        return "work"
    }
    if (target.activity == "error") return "failed"
    return "idle"
}

private data class IndexedRoomMessage(val message: SummonMessage, val ts: Long, val isLocal: Int, val idx: Int)

private fun parseMessageTimestamp(raw: String?): Long =
    raw?.takeIf { it.isNotBlank() }?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrDefault(0L) } ?: 0L

fun SummonStore.messagesForRoom(id: String, includePending: Boolean = true): List<SummonMessage> {
    val remote = messageHistory[id].orEmpty()
    val confirmed = remote.filter(SummonMessage::isOwn).mapNotNull(SummonMessage::clientId).toSet()
    val pending = pendingMessages.filter { it.roomID == id && (includePending || it.status == "sent") && it.clientID !in confirmed }
    if (pending.isEmpty()) return remote
    val inFlight = pending.filter { it.status == "sending" || it.status == "queued" }.map(SummonPendingMessage::message)
    val chronological = pending.filterNot { it.status == "sending" || it.status == "queued" }.map(SummonPendingMessage::message)
    if (chronological.isEmpty()) return remote + inFlight
    val merged = buildList(remote.size + chronological.size) {
        remote.forEachIndexed { idx, msg -> add(IndexedRoomMessage(msg, parseMessageTimestamp(msg.createdAt), 0, idx)) }
        chronological.forEachIndexed { idx, msg -> add(IndexedRoomMessage(msg, parseMessageTimestamp(msg.createdAt), 1, idx)) }
    }.sortedWith(compareBy<IndexedRoomMessage> { it.ts }.thenBy { it.isLocal }.thenBy { it.idx })
    return merged.map(IndexedRoomMessage::message) + inFlight
}

fun SummonStore.room(id: String): SummonRoom? =
    rooms.firstOrNull { it.id == id }
        ?: shelvedRooms.firstOrNull { it.id == id }
        ?: archivedRooms.firstOrNull { it.id == id }
fun SummonStore.bot(id: String): SummonBot? = bots.firstOrNull { it.id == id }
fun SummonStore.name(message: SummonMessage): String {
    if (message.isOwn) return userDisplayName
    return message.senderName?.takeIf { it.isNotBlank() } ?: anyBot(message.senderId)?.name ?: name(message.senderId)
}
fun SummonStore.name(id: String): String = when (id) {
    "user" -> userDisplayName
    "system", "platform" -> "Summon 平台"
    else -> bot(id)?.name ?: id
}

fun SummonStore.label(ref: SummonReference): String = when (ref.kind) {
    "bot", "user" -> name(ref.id)
    "room" -> room(ref.id)?.name ?: ref.id
    "event" -> "消息 · " + ref.id
    "file" -> "资料 · " + ref.id
    "workspace_file" -> "工作区 · " + (ref.filePath?.substringAfterLast('/') ?: ref.filePath ?: ref.id)
    "session" -> "执行会话 · " + ref.id
    "conversation" -> "内部对话 · " + ref.id
    else -> ref.id
}

fun SummonStore.activitiesForRoom(id: String): List<SummonRoomActivity> = room(id)?.activities ?: roomActivities[id].orEmpty()
fun SummonStore.workStateForRoom(id: String): SummonRoomWorkState? = roomWorkStates[id] ?: room(id)?.workState
fun SummonStore.tasksForRoom(id: String): List<SummonRoomTask> {
    val list = workStateForRoom(id)?.tasks ?: roomTasks[id] ?: room(id)?.tasks.orEmpty()
    return list.filterNot { it.status == "cancelled" }
}

internal fun SummonStore.applyWorkState(roomId: String, workState: SummonRoomWorkState) {
    val known = roomStopEpochs[roomId] ?: 0
    if (workState.stopEpoch < known) return
    if (workState.stopEpoch > known) taskSnapshots.remove(roomId)
    roomStopEpochs[roomId] = workState.stopEpoch
    roomWorkStates = roomWorkStates + (roomId to workState)
    val wsTasks = workState.tasks
    if (wsTasks != null) {
        roomTasks = if (wsTasks.isNotEmpty()) roomTasks + (roomId to wsTasks) else roomTasks - roomId
    }
    roomExecutions = roomExecutions + (roomId to workState.liveExecutions)
    rooms = rooms.map { if (it.id == roomId) it.copy(workState = workState, tasks = wsTasks ?: it.tasks) else it }
    shelvedRooms = shelvedRooms.map { if (it.id == roomId) it.copy(workState = workState, tasks = wsTasks ?: it.tasks) else it }
    archivedRooms = archivedRooms.map { if (it.id == roomId) it.copy(workState = workState, tasks = wsTasks ?: it.tasks) else it }
}

fun SummonStore.optimisticWorkForRoom(id: String): SummonOptimisticWork? {
    val work = optimisticRoomWork[id] ?: return null
    if (System.currentTimeMillis() - work.startedAtMs > 12_000L) return null
    return work
}
fun SummonStore.executionsForRoom(id: String): List<SummonJson> = roomExecutions[id].orEmpty()
fun SummonStore.activeExecutionsForRoom(id: String): List<SummonJson> {
    val live = setOf("opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input")
    return roomExecutions[id].orEmpty().filter { it["status"].stringValue in live }
}
fun SummonStore.suspendedRunsForRoom(roomId: String): List<SummonJson> =
    roomSuspendedRuns[roomId].orEmpty()

internal fun SummonStore.preferredWorkingBotId(roomId: String, deliveries: List<SummonDelivery>, mentions: List<String>): String? {
    for (delivery in deliveries) {
        val bot = bot(delivery.botId)
        if (bot != null && !bot.isPaused) return bot.id
    }
    val room = room(roomId) ?: return null
    for (mention in mentions) {
        if (mention in room.members) {
            val bot = bot(mention)
            if (bot != null && !bot.isPaused) return bot.id
        }
    }
    room.leadBotId?.let { leadId ->
        val lead = bot(leadId)
        if (lead != null && !lead.isPaused) return lead.id
    }
    val memberBots = room.members.mapNotNull { bot(it) }.filterNot { it.isPaused }
    memberBots.firstOrNull { it.roleId !in listOf("eggbot", "tool-onboarding") }?.let { return it.id }
    return memberBots.firstOrNull()?.id
}

internal fun SummonStore.reconcileOptimisticWork(
    roomId: String,
    messages: List<SummonMessage>,
    activities: List<SummonRoomActivity>,
    suspendedRuns: List<SummonJson>,
) {
    val work = optimisticRoomWork[roomId] ?: return
    if (activities.isNotEmpty() || activeExecutionsForRoom(roomId).isNotEmpty() || suspendedRuns.isNotEmpty()) {
        optimisticRoomWork = optimisticRoomWork - roomId
        return
    }
    val sentIdx = messages.indexOfFirst { it.id == work.sentMessageId }
    if (sentIdx >= 0) {
        val hasReplyAfter = messages.drop(sentIdx + 1).any { !it.isOwn && it.senderId != "system" && it.senderId != "platform" }
        if (hasReplyAfter) {
            optimisticRoomWork = optimisticRoomWork - roomId
            return
        }
    }
    if (System.currentTimeMillis() - work.startedAtMs >= 3000L) {
        optimisticRoomWork = optimisticRoomWork - roomId
    }
}
