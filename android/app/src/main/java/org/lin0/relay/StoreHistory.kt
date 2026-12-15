package org.lin0.relay

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.lin0.relay.SummonStore.Companion.roomPath
import org.lin0.relay.SummonStore.TaskSnapshot

fun SummonStore.pendingMessage(message: SummonMessage): SummonPendingMessage? =
    pendingMessages.firstOrNull { it.clientID == message.clientId && it.roomID == message.roomId }

fun SummonStore.canLoadOlder(id: String): Boolean = id in cursors

private fun SummonStore.applyTaskPatch(items: List<SummonJson>, patch: SummonJson): List<SummonJson> {
    val records = items.associateBy { it["id"].stringValue }.toMutableMap()
    for (id in patch["removed"].array.orEmpty()) records.remove(id.stringValue)
    for (item in patch["upserts"].array.orEmpty()) records[item["id"].stringValue] = item
    for (update in patch["updates"].array.orEmpty()) {
        val id = update["id"].stringValue
        val record = requireNotNull(records[id]?.obj).toMutableMap()
        record.putAll(update["values"].obj.orEmpty())
        for (key in update["removedKeys"].array.orEmpty()) record.remove(key.stringValue)
        for ((key, change) in update["lists"].obj.orEmpty()) {
            record[key] = SummonJson.Arr(applyTaskPatch(record[key]?.array.orEmpty(), change))
        }
        records[id] = SummonJson.Obj(record)
    }
    val order = patch["order"].array?.map { it.stringValue } ?: items.map { it["id"].stringValue }
    return order.map { requireNotNull(records[it]) }
}

internal fun SummonStore.resetRoomHistory(epoch: String?) {
    historyEpoch = epoch
    messageHistory = emptyMap(); deliveries = emptyMap(); messageSummaries = emptyMap(); cursors = emptyMap()
    roomActivities = emptyMap(); roomSuspendedRuns = emptyMap(); roomMessageStates = emptyMap(); roomExecutions = emptyMap(); roomTasks = emptyMap(); roomWorkStates = emptyMap()
    roomVersions.clear(); roomStopEpochs.clear(); taskSnapshots.clear()
}

suspend fun SummonStore.loadRoom(id: String, older: Boolean = false) {
    val api = client ?: return
    if (!protocolReady) return
    if (older) {
        if (!olderReads.add(id)) return
    } else if (!roomReads.add(id)) {
        latestReadsWaiting.add(id)
        return
    }
    val connection = connectionGeneration
    val node = nodeGeneration
    try {
        val requestedEpoch = historyEpoch
        val cursor = if (older) cursors[id] ?: return else null
        val previousTasks = taskSnapshots[id]
        val suffix = cursor?.let { "?taskSync=1&cursor=" + SummonApiClient.component(it) }
            ?: ("?active=1&taskSync=1" + (previousTasks?.let { "&sinceTask=" + SummonApiClient.component(it.cursor) } ?: ""))
        val snapshot = withContext(Dispatchers.IO) { api.requestJson(roomPath(id) + "/messages" + suffix) }
        if (connection != connectionGeneration || node != nodeGeneration) return
        val room = SummonRoom.parse(snapshot["room"])
        if (room.id != id || (this.room(id) == null && activeRoomID != id)) return
        if (older && (cursor != cursors[id] || requestedEpoch != historyEpoch)) return
        if (snapshot["historyEpoch"].string != historyEpoch) {
            if (older || requestedEpoch != historyEpoch) return
            resetRoomHistory(snapshot["historyEpoch"].string)
            scheduleRefresh()
        }
        val page = snapshot["messages"].array.orEmpty().map { SummonMessage.parse(it) }
        val cached = messageHistory[id].orEmpty()
        val pageIDs = page.map(SummonMessage::id).toSet()
        val retainCache = older || cached.any { it.id in pageIDs }
        val all = ((if (retainCache) cached else emptyList()) + page).associateBy(SummonMessage::id).values
            .sortedWith(compareBy({ it.createdAt.orEmpty() }, { it.sequence ?: 0 }, { it.id }))
        messageHistory = messageHistory + (id to all)
        if (older || all.firstOrNull()?.id == page.firstOrNull()?.id) {
            val next = snapshot["cursor"].string
            cursors = if (next != null) cursors + (id to next) else cursors - id
        }
        deliveries = deliveries + snapshot["deliveries"].obj.orEmpty().mapValues { SummonDelivery.list(it.value) }
        messageSummaries = messageSummaries + snapshot["summaries"].obj.orEmpty().mapValues { SummonMessageSummary.list(it.value) }
        val pageStates = snapshot["messageStates"].obj.orEmpty()
        val baseStates = if (retainCache) roomMessageStates[id].orEmpty() else emptyMap()
        roomMessageStates = roomMessageStates + (id to (baseStates + pageStates))
        if (!older) {
            applyLatestRoomWork(id, room, snapshot, previousTasks, all)
        }
        val confirmed = page.filter(SummonMessage::isOwn).mapNotNull(SummonMessage::clientId).toSet()
        val staged = pendingMessages.filter { it.roomID == id && it.clientID in confirmed }.flatMap { it.message.attachments }
        pendingMessages = pendingMessages.filterNot { it.roomID == id && it.clientID in confirmed }
        if (staged.isNotEmpty() && persistComposer()) staged.forEach(::discardStagedAttachment)
        schedulePersistence()
        lastSyncAt = System.currentTimeMillis()
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) { if (connection == connectionGeneration && node == nodeGeneration && id == activeRoomID) handle(error) }
    finally {
        if (connection == connectionGeneration && node == nodeGeneration) {
            if (older) olderReads.remove(id)
            else {
                roomReads.remove(id)
                if (latestReadsWaiting.remove(id) && activeRoomID == id) scheduleActiveRoomRefresh(id, 0L)
            }
        }
    }
}

private fun SummonStore.applyLatestRoomWork(
    id: String, room: SummonRoom, snapshot: SummonJson, previousTasks: TaskSnapshot?, all: List<SummonMessage>,
) {
    val incomingWorkState = SummonRoomWorkState.parse(snapshot["work_state"])
    val knownEpoch = roomStopEpochs[id] ?: 0
    val isStaleWorkState = incomingWorkState != null && incomingWorkState.stopEpoch < knownEpoch
    val nextActivities = if (isStaleWorkState) roomActivities[id].orEmpty() else SummonRoomActivity.list(snapshot["activities"])
    val nextSuspended = snapshot["suspendedRuns"].array.orEmpty()
    val nextTasks = if (isStaleWorkState) {
        roomTasks[id].orEmpty()
    } else {
        if (incomingWorkState != null) {
            roomStopEpochs[id] = maxOf(knownEpoch, incomingWorkState.stopEpoch)
            roomWorkStates = roomWorkStates + (id to incomingWorkState)
        }
        val full = snapshot["tasks"].array
        val taskCursor = snapshot["taskCursor"].string
        val patches = snapshot["taskPatches"].array
        try {
            val wsTasks = incomingWorkState?.tasks
            if (wsTasks != null) {
                if (full != null && taskCursor != null) {
                    taskSnapshots[id] = TaskSnapshot(taskCursor, full, wsTasks)
                }
                wsTasks
            } else {
                val records = full ?: patches.orEmpty().fold(previousTasks?.records.orEmpty(), ::applyTaskPatch)
                val tasks = if (previousTasks != null && full == null && patches.isNullOrEmpty()) previousTasks.tasks
                    else records.mapNotNull(SummonRoomTask::parse)
                if (taskCursor != null) taskSnapshots[id] = TaskSnapshot(taskCursor, records, tasks)
                else taskSnapshots.remove(id)
                tasks
            }
        } catch (_: IllegalArgumentException) {
            taskSnapshots.remove(id)
            if (previousTasks != null) latestReadsWaiting.add(id)
            roomTasks[id].orEmpty()
        }
    }
    if (!isStaleWorkState) {
        roomActivities = roomActivities + (id to nextActivities)
        roomTasks = if (nextTasks.isNotEmpty()) roomTasks + (id to nextTasks) else roomTasks - id
        roomExecutions = roomExecutions + (id to (incomingWorkState?.liveExecutions ?: snapshot["activeExecutions"].array.orEmpty()))
    }
    roomSuspendedRuns = roomSuspendedRuns + (id to nextSuspended)
    val resolvedWorkState = if (isStaleWorkState) roomWorkStates[id] else (incomingWorkState ?: room.workState)
    upsertRoom(room.copy(tasks = nextTasks, workState = resolvedWorkState, activities = nextActivities))
    roomVersions[id] = (roomVersions[id] ?: 0) + 1
    reconcileOptimisticWork(id, all, nextActivities, nextSuspended)
}
