package org.lin0.relay

import java.time.Instant
import org.lin0.relay.SummonStore.Companion.newID
import org.lin0.relay.SummonStore.Companion.roomPath

suspend fun SummonStore.createBot(name: String, avatar: SummonAvatar, instructions: String): SummonBot {
    val body = SummonJson.obj("name" to SummonJson.Str(name), "instructions" to SummonJson.Str(instructions), "avatar" to avatar.toJson())
    return SummonBot.parse(request("/api/bots", "POST", body, newID())).also(::upsertBot)
}

suspend fun SummonStore.updateBot(bot: SummonBot, vararg changes: Pair<String, SummonJson>): SummonBot {
    val revision = bot.revision ?: throw SummonApiException.invalidResponse
    val body = SummonJson.Obj(mapOf(*changes) + ("revision" to revision.numOrNull()))
    val result = request("/api/bots/" + SummonApiClient.component(bot.id), "PATCH", body, newID())
    return SummonBot.parse(result).also(::upsertBot)
}

suspend fun SummonStore.setAvatar(avatar: SummonAvatar, botID: String): SummonBot {
    val result = request("/api/bots/" + SummonApiClient.component(botID), "PATCH", SummonJson.obj("avatar" to avatar.toJson()), newID())
    return SummonBot.parse(result).also(::upsertBot)
}

suspend fun SummonStore.createConversationalGroup(rawText: String, attachedWorkspaceIDs: List<String> = emptyList()): SummonRoom {
    val text = rawText.trim()
    if (text.isEmpty() || !protocolReady) throw SummonApiException.invalidResponse
    val room = createRoom("", emptyList(), mode = "group", attachedWorkspaceIDs = attachedWorkspaceIDs, skipWelcome = true, autoTitle = true)
    refresh()
    val leadId = room.leadBotId?.takeIf { id -> id in room.members && bots.firstOrNull { it.id == id }?.isPaused != true }
        ?: bots.firstOrNull { it.roleId == "group-lead" && !it.isPaused && it.id in room.members }?.id
    val mentions = listOfNotNull(leadId)
    val id = newID()
    val message = SummonMessage(
        id = "local-$id",
        roomId = room.id,
        senderId = "user",
        content = text,
        mentions = mentions,
        clientId = id,
        createdAt = Instant.now().toString(),
    )
    pendingMessages = pendingMessages + SummonPendingMessage(id, message, "queued", null)
    deliver(id, queryFirst = false)
    return room
}

private suspend fun SummonStore.createRoom(name: String, members: List<String>, mode: String, attachedWorkspaceIDs: List<String> = emptyList(), skipWelcome: Boolean = false, autoTitle: Boolean = false): SummonRoom {
    val cleanedAttached = attachedWorkspaceIDs.filter { it.isNotEmpty() }
    val body = SummonJson.Obj(buildMap {
        put("members", members.toJsonStrings())
        put("mode", SummonJson.Str(mode))
        if (name.isNotEmpty()) put("title", SummonJson.Str(name))
        if (cleanedAttached.isNotEmpty()) put("attached_workspaces", cleanedAttached.toJsonStrings())
        if (skipWelcome) put("skip_welcome", SummonJson.Bool(true))
        if (autoTitle) put("auto_title", SummonJson.Bool(true))
    })
    return SummonRoom.parse(request("/api/rooms", "POST", body, newID())).also(::upsertRoom)
}

suspend fun SummonStore.updateRoom(
    room: SummonRoom,
    name: String,
    members: List<String>,
    initiativePolicy: String? = null,
    roomPresentation: String? = null,
    attachedWorkspaceIDs: List<String>? = null,
) {
    val title = name.trim()
    changeRoom(room, buildMap {
        if (title.isNotEmpty() && title != room.name) put("title", SummonJson.Str(title))
        if (!initiativePolicy.isNullOrBlank() && initiativePolicy != room.resolvedInitiativePolicy) {
            put("initiative_policy", SummonJson.Str(initiativePolicy))
        }
        if (!roomPresentation.isNullOrBlank() && roomPresentation != room.resolvedRoomPresentation) {
            put("room_presentation", SummonJson.Str(roomPresentation))
        }
        if (attachedWorkspaceIDs != null && attachedWorkspaceIDs != room.attachedWorkspaces.map { it.id }) {
            put("attached_workspaces", attachedWorkspaceIDs.toJsonStrings())
        }
        put("add_members", members.filterNot { it in room.members }.toJsonStrings())
        put("remove_members", room.members.filter { it != "user" && it !in members }.toJsonStrings())
    })
}

suspend fun SummonStore.leaveRoom(room: SummonRoom) {
    changeRoom(room, mapOf("remove_members" to listOf("user").toJsonStrings()))
    removeLocalRoom(room.id)
}

suspend fun SummonStore.archiveRoom(room: SummonRoom) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    request(roomPath(room.id) + "/archive", "POST", SummonJson.obj("revision" to revision.numOrNull()))
    refresh()
}

suspend fun SummonStore.restoreRoom(room: SummonRoom) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    request(roomPath(room.id) + "/restore", "POST", SummonJson.obj("revision" to revision.numOrNull()))
    refresh()
}

suspend fun SummonStore.promoteRoom(room: SummonRoom) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    val updated = SummonRoom.parse(request(roomPath(room.id) + "/promote", "POST", SummonJson.obj("revision" to revision.numOrNull())))
    upsertRoom(updated)
    refresh(includeRemote = false)
}

suspend fun SummonStore.shelveRoom(room: SummonRoom) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    val updated = SummonRoom.parse(request(roomPath(room.id) + "/shelve", "POST", SummonJson.obj("revision" to revision.numOrNull())))
    upsertRoom(updated)
    refresh(includeRemote = false)
}

suspend fun SummonStore.unshelveRoom(room: SummonRoom) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    val updated = SummonRoom.parse(request(roomPath(room.id) + "/unshelve", "POST", SummonJson.obj("revision" to revision.numOrNull())))
    upsertRoom(updated)
    refresh(includeRemote = false)
}

suspend fun SummonStore.setRoomShelfPolicy(room: SummonRoom, policy: String) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    val updated = SummonRoom.parse(
        request(
            roomPath(room.id) + "/shelf-policy",
            "PATCH",
            SummonJson.obj("shelf_policy" to SummonJson.Str(policy), "revision" to revision.numOrNull()),
        ),
    )
    upsertRoom(updated)
    refresh(includeRemote = false)
}

suspend fun SummonStore.dismissPromoteSuggestion(room: SummonRoom) {
    val updated = SummonRoom.parse(request(roomPath(room.id) + "/dismiss-promote", "POST", SummonJson.obj()))
    upsertRoom(updated)
}

suspend fun SummonStore.deleteGroup(room: SummonRoom) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    request(roomPath(room.id), "DELETE", SummonJson.obj("revision" to revision.numOrNull()))
    removeLocalRoom(room.id)
}

private fun SummonStore.removeLocalRoom(id: String) {
    rooms = rooms.filterNot { it.id == id }
    shelvedRooms = shelvedRooms.filterNot { it.id == id }
    archivedRooms = archivedRooms.filterNot { it.id == id }
    if (activeRoomID == id) activeRoomID = null
    schedulePersistence()
}

suspend fun SummonStore.setPin(ref: SummonReference, room: SummonRoom, remove: Boolean) {
    val field = if (remove) "pin_remove" else "pin_add"
    changeRoom(room, mapOf(field to SummonJson.Arr(listOf(ref.toJson()))))
}

private suspend fun SummonStore.changeRoom(room: SummonRoom, changes: Map<String, SummonJson>) {
    val revision = room.revision ?: throw SummonApiException.invalidResponse
    val body = SummonJson.Obj(changes + ("revision" to revision.numOrNull()))
    upsertRoom(SummonRoom.parse(request(roomPath(room.id), "PATCH", body, newID())))
}
