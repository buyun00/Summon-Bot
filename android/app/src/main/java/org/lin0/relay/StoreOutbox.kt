package org.lin0.relay

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import org.lin0.relay.SummonStore.Companion.newID
import org.lin0.relay.SummonStore.Companion.roomPath

fun SummonStore.draft(id: String): String = drafts[id].orEmpty()
fun SummonStore.setDraft(value: String, id: String) {
    drafts = drafts + (id to value)
    reportComposing(id, value.isNotBlank())
    schedulePersistence()
}
fun SummonStore.setDraftAttachments(value: List<SummonAttachment>, id: String) {
    draftAttachments = draftAttachments + (id to value)
    persistNow()
}
fun SummonStore.setDraftMentions(value: List<String>, id: String) { draftMentions = draftMentions + (id to value); schedulePersistence() }
fun SummonStore.setDraftReply(value: String?, id: String) {
    draftReplies = if (value == null) draftReplies - id else draftReplies + (id to value)
    schedulePersistence()
}
fun SummonStore.setDraftReferences(value: List<SummonReference>, id: String) { draftReferences = draftReferences + (id to value); schedulePersistence() }
fun SummonStore.setDraftTask(taskId: String?, title: String?, roomID: String) {
    if (taskId.isNullOrBlank()) {
        draftTaskIds = draftTaskIds - roomID
        draftTaskTitles = draftTaskTitles - roomID
    } else {
        draftTaskIds = draftTaskIds + (roomID to taskId)
        draftTaskTitles = if (title.isNullOrBlank()) draftTaskTitles - roomID else draftTaskTitles + (roomID to title)
    }
}

suspend fun SummonStore.sendMessage(roomID: String) {
    if (!protocolReady || roomID in sendingRoomIDs) return
    val text = draft(roomID)
    val files = draftAttachments[roomID].orEmpty()
    val refs = draftReferences[roomID].orEmpty()
    if (text.isBlank() && files.isEmpty() && refs.isEmpty()) return
    if (files.size > 8) { errorMessage = SummonApiException.tooManyAttachments.message; return }
    val id = newID()
    val roomTargets = room(roomID)?.members?.mapNotNull(::bot)
        ?.map { SummonMentionParser.Target(it.id, it.name, it.resolvedAvatar.color) }
        .orEmpty()
    val resolvedMentions = buildList {
        for (mid in SummonMentionParser.extractMentionIDs(text, roomTargets)) add(mid)
        for (legacy in draftMentions[roomID].orEmpty()) if (legacy !in this) add(legacy)
    }
    val message = SummonMessage(
        id = "local-$id",
        roomId = roomID,
        senderId = "user",
        content = text,
        attachments = files,
        references = refs,
        mentions = resolvedMentions,
        replyTo = draftReplies[roomID],
        clientId = id,
        createdAt = Instant.now().toString(),
        taskId = draftTaskIds[roomID],
    )
    pendingMessages = pendingMessages + SummonPendingMessage(id, message, "queued", null)
    drafts = drafts - roomID; draftAttachments = draftAttachments - roomID; draftMentions = draftMentions - roomID
    draftReplies = draftReplies - roomID; draftReferences = draftReferences - roomID
    draftTaskIds = draftTaskIds - roomID; draftTaskTitles = draftTaskTitles - roomID
    deliver(id, queryFirst = false)
}

suspend fun SummonStore.sendPromptResponse(roomID: String, message: SummonMessage, answers: List<SummonJson>, summaryText: String,
                               skipped: Boolean = false, secretDelivery: SummonJson? = null, originNodeID: String? = null) {
    if (secretDelivery == null && (!protocolReady || roomID in sendingRoomIDs) || (!skipped && answers.isEmpty())) return
    val owner = originNodeID ?: activeNodeID
    val room = if (owner == activeNodeID) room(roomID) else remoteNodeRooms[owner].orEmpty().firstOrNull { it.id == roomID }
    val mentions = if (message.senderId != "user" && message.senderId != "system" && room?.members?.contains(message.senderId) == true) {
        listOf(message.senderId)
    } else emptyList()
    val promptResponse = SummonJson.Obj(buildMap {
        put("prompt_message_id", SummonJson.Str(message.id))
        put("answers", SummonJson.Arr(answers))
        if (skipped) put("skipped", SummonJson.Bool(true))
        secretDelivery?.let { put("secret_delivery", it) }
    })
    val id = newID()
    val outgoing = SummonMessage(
        id = "local-$id", roomId = roomID, senderId = "user", content = summaryText,
        mentions = mentions, replyTo = message.id, clientId = id,
        createdAt = Instant.now().toString(), promptResponse = promptResponse,
    )
    val canSend = owner == activeNodeID && protocolReady && roomID !in sendingRoomIDs
    val item = if (canSend) SummonPendingMessage(id, outgoing, "queued", null)
        else SummonPendingMessage(id, outgoing, "failed", "回执待发送，可重试。")
    if (owner != null && owner != activeNodeID) {
        val saved = otherComposers[owner] ?: SummonJson.obj("endpoint" to SummonJson.Str(settings.storageKey),
            "nodeId" to SummonJson.Str(owner))
        val queue = saved["pendingMessages"].array.orEmpty() + item.toJson()
        otherComposers[owner] = SummonJson.Obj(saved.obj.orEmpty() + ("pendingMessages" to SummonJson.Arr(queue)))
        persistComposer()
        return
    }
    pendingMessages = pendingMessages + item
    persistComposer()
    deliver(id, queryFirst = false)
    rooms = rooms.map { r ->
        if (r.id != roomID) r else {
            val base = r.pendingPrompts.ifEmpty { listOfNotNull(r.pendingPrompt) }
            val remaining = base.filter { it.messageId != message.id }
            r.copy(pendingPrompt = remaining.firstOrNull(), pendingPrompts = remaining)
        }
    }
    scheduleRefresh()
}

suspend fun SummonStore.submitPendingExecutionInput(target: SummonJson, controlVersion: Int, requestId: String?, input: String) {
    if (!protocolReady) throw SummonApiException.invalidResponse
    request(
        "/api/executions/input",
        "POST",
        SummonJson.Obj(buildMap {
            put("target", target)
            put("kind", SummonJson.Str("reply"))
            put("control_version", controlVersion.numOrNull())
            if (!requestId.isNullOrEmpty()) put("request_id", SummonJson.Str(requestId))
            put("input", SummonJson.Str(input))
        }),
        newID(),
    )
    refresh()
}

suspend fun SummonStore.retryMessage(clientID: String) = deliver(clientID, queryFirst = true)

fun SummonStore.restoreRejectedMessage(item: SummonPendingMessage) {
    val id = item.roomID
    if (pendingMessages.none { it.clientID == item.clientID && it.status == "rejected" }) return
    if (draft(id).isNotEmpty() || !draftAttachments[id].isNullOrEmpty() || !draftMentions[id].isNullOrEmpty() ||
        !draftReferences[id].isNullOrEmpty() || draftReplies[id] != null) {
        throw SummonApiException("请先保存或清空输入框里的草稿，再恢复这条消息。")
    }
    val message = item.message
    drafts = drafts + (id to message.content); draftAttachments = draftAttachments + (id to message.attachments)
    draftMentions = draftMentions + (id to message.mentions); draftReferences = draftReferences + (id to message.references)
    message.replyTo?.let { draftReplies = draftReplies + (id to it) }
    pendingMessages = pendingMessages.filterNot { it.clientID == item.clientID }
    persistComposer()
}

fun SummonStore.discardPendingMessage(item: SummonPendingMessage) {
    pendingMessages = pendingMessages.filterNot { it.clientID == item.clientID }
    persistComposer()
}

internal suspend fun SummonStore.deliver(id: String, queryFirst: Boolean) {
    val api = client ?: return
    val item = pendingMessages.firstOrNull { it.clientID == id } ?: return
    if (!protocolReady || item.status in listOf("sent", "rejected") || item.roomID in sendingRoomIDs) return
    val connection = connectionGeneration
    val node = nodeGeneration
    sendingRoomIDs = sendingRoomIDs + item.roomID
    updatePending(id) { it.copy(status = "sending", error = null) }
    var submittingMessage = false
    try {
        if (!persistComposer()) throw SummonApiException("本机发送记录无法保存。")
        val path = roomPath(item.roomID) + "/messages"
        var receipt: SummonReceipt? = null
        if (queryFirst) {
            try {
                val result = withContext(Dispatchers.IO) { api.requestJson(path + "/receipt?clientId=" + SummonApiClient.component(id)) }
                receipt = SummonReceipt.parse(result)
            } catch (error: SummonApiException) { if (error.status != 404) throw error }
        }
        if (receipt == null) {
            val message = item.message
            val uploaded = mutableListOf<SummonJson>()
            for (file in message.attachments) {
                if (connection != connectionGeneration || node != nodeGeneration || !protocolReady) return
                val prepared = withContext(Dispatchers.IO) { preparedAttachment(file, api) }
                uploaded += SummonReference("file", prepared.id).toJson()
            }
            if (connection != connectionGeneration || node != nodeGeneration || !protocolReady) return
            val body = SummonJson.Obj(buildMap {
                put("text", SummonJson.Str(message.content)); put("clientId", SummonJson.Str(id))
                put("attachments", SummonJson.Arr(uploaded)); put("references", SummonJson.Arr(message.references.map(SummonReference::toJson)))
                put("mentions", message.mentions.toJsonStrings())
                message.replyTo?.let { put("reply_to", SummonReference("event", it).toJson()) }
                message.promptResponse?.let { put("prompt_response", it) }
                message.taskId?.takeIf { it.isNotBlank() }?.let { put("task_id", SummonJson.Str(it)) }
            })
            submittingMessage = true
            receipt = SummonReceipt.parse(withContext(Dispatchers.IO) { api.requestJson(path, "POST", body, id) })
        }
        if (connection != connectionGeneration || node != nodeGeneration) return
        val confirmed = receipt ?: throw SummonApiException.invalidReceipt
        confirmDelivery(id, item, confirmed, connection, node)
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) {
        if (connection == connectionGeneration && node == nodeGeneration) {
            val apiErr = error as? SummonApiException
            if (submittingMessage && apiErr?.code == "plaintext_secret_blocked") {
                pendingMessages = pendingMessages.filterNot { it.clientID == id }
                errorMessage = error.localizedMessage
                persistComposer()
            } else {
                val rejected = submittingMessage && apiErr?.status in listOf(400, 413, 415, 422)
                updatePending(id) { it.copy(status = if (rejected) "rejected" else "failed", error = error.localizedMessage) }
                persistComposer()
                if (apiErr?.interruptsProtocol == true) handle(error)
            }
        }
    } finally {
        if (connection == connectionGeneration && node == nodeGeneration) {
            sendingRoomIDs = sendingRoomIDs - item.roomID
            if (pendingMessages.any { it.clientID == id && it.status == "sending" }) {
                updatePending(id) { it.copy(status = "failed", error = protocolNotice ?: "保存状态待确认。") }
                persistComposer()
            }
        }
    }
}

private fun SummonStore.confirmDelivery(
    id: String, item: SummonPendingMessage, confirmed: SummonReceipt, connection: Int, node: Int,
) {
    val message = confirmed.message
    if (message.clientId != id || message.roomId != item.roomID || !message.isOwn || message.id.isEmpty()) throw SummonApiException.invalidReceipt
    deliveries = deliveries + (message.id to confirmed.deliveries)
    updatePending(id) { it.copy(message = message, status = "sent", error = null) }
    rooms = rooms.map {
        if (it.id == item.roomID) it.copy(lastMessage = message)
        else it
    }
    preferredWorkingBotId(item.roomID, confirmed.deliveries, message.mentions)?.let { targetBotId ->
        optimisticRoomWork = optimisticRoomWork + (item.roomID to SummonOptimisticWork(targetBotId, message.id, System.currentTimeMillis()))
    }
    if (persistComposer()) item.message.attachments.forEach(::discardStagedAttachment)
    schedulePersistence()
    scheduleActiveRoomRefresh(item.roomID, 120L)
    scope.launch {
        delay(1600)
        if (foreground && connection == connectionGeneration && node == nodeGeneration && optimisticRoomWork[item.roomID]?.sentMessageId == message.id) {
            loadRoom(item.roomID)
        }
        delay(1800)
        if (foreground && connection == connectionGeneration && node == nodeGeneration && optimisticRoomWork[item.roomID]?.sentMessageId == message.id) {
            loadRoom(item.roomID)
        }
    }
    scheduleRefresh()
}
