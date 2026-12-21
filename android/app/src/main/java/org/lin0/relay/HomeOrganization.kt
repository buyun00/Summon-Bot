package org.lin0.relay

import android.content.Context
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

internal const val DEFAULT_FOLDER_ID = "__default__"

internal data class HomeFolder(val id: String, val name: String, val keys: List<String>)

internal data class HomeOrg(
    val pinnedKeys: List<String> = emptyList(),
    val hiddenKeys: List<String> = emptyList(),
    val folders: List<HomeFolder> = emptyList(),
    val collapsedIds: Set<String> = emptySet(),
) {
    fun isPinned(key: String) = key in pinnedKeys
    fun togglePin(key: String): HomeOrg = copy(
        pinnedKeys = if (key in pinnedKeys) pinnedKeys - key else pinnedKeys + key,
        hiddenKeys = if (key in pinnedKeys) hiddenKeys else hiddenKeys - key,
    )
    fun setHidden(key: String, hidden: Boolean): HomeOrg = if (hidden) {
        copy(
            pinnedKeys = pinnedKeys - key,
            hiddenKeys = if (key in hiddenKeys) hiddenKeys else hiddenKeys + key,
        )
    } else {
        copy(hiddenKeys = hiddenKeys - key)
    }
    fun folderIdFor(key: String): String? = folders.firstOrNull { key in it.keys }?.id
    fun move(key: String, folderId: String?): HomeOrg = copy(
        folders = folders.map { folder ->
            val stripped = folder.keys.filterNot { it == key }
            if (folder.id == folderId) folder.copy(keys = stripped + key) else folder.copy(keys = stripped)
        },
    )
    fun toggleCollapsed(id: String): HomeOrg = copy(
        collapsedIds = if (id in collapsedIds) collapsedIds - id else collapsedIds + id,
    )
    fun createFolder(rawName: String): Pair<HomeOrg, HomeFolder?> {
        val name = rawName.trim()
        if (name.isEmpty()) return this to null
        val folder = HomeFolder(UUID.randomUUID().toString().lowercase(), name, emptyList())
        return copy(folders = folders + folder) to folder
    }
    fun renameFolder(id: String, rawName: String): HomeOrg {
        val name = rawName.trim()
        if (name.isEmpty()) return this
        return copy(folders = folders.map { if (it.id == id) it.copy(name = name) else it })
    }
    fun deleteFolder(id: String): HomeOrg = copy(
        folders = folders.filterNot { it.id == id },
        collapsedIds = collapsedIds - id,
    )

    fun save(context: Context, endpoint: String) {
        val prefs = context.getSharedPreferences("SummonNative.homeOrg", Context.MODE_PRIVATE)
        val obj = JSONObject()
        obj.put("pinnedKeys", JSONArray(pinnedKeys))
        obj.put("hiddenKeys", JSONArray(hiddenKeys))
        obj.put("collapsedIds", JSONArray(collapsedIds.filterNot { it == DEFAULT_FOLDER_ID }))
        val arr = JSONArray()
        folders.forEach { f ->
            arr.put(JSONObject().put("id", f.id).put("name", f.name).put("keys", JSONArray(f.keys)))
        }
        obj.put("folders", arr)
        prefs.edit().putString("v1:" + endpoint.ifEmpty { "default" }, obj.toString()).apply()
    }

    companion object {
        fun load(context: Context, endpoint: String): HomeOrg {
            val prefs = context.getSharedPreferences("SummonNative.homeOrg", Context.MODE_PRIVATE)
            val raw = prefs.getString("v1:" + endpoint.ifEmpty { "default" }, null) ?: return HomeOrg()
            return runCatching {
                val obj = JSONObject(raw)
                val pinned = obj.optJSONArray("pinnedKeys")?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
                val hidden = obj.optJSONArray("hiddenKeys")?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty()
                val collapsed = obj.optJSONArray("collapsedIds")?.let { a -> (0 until a.length()).map { a.getString(it) }.filterNot { it == DEFAULT_FOLDER_ID }.toSet() }.orEmpty()
                val folders = obj.optJSONArray("folders")?.let { a ->
                    (0 until a.length()).map { idx ->
                        val f = a.getJSONObject(idx)
                        val keys = f.optJSONArray("keys")?.let { k -> (0 until k.length()).map { k.getString(it) } }.orEmpty()
                        HomeFolder(f.getString("id"), f.getString("name"), keys)
                    }
                }.orEmpty()
                HomeOrg(pinned, hidden, folders, collapsed)
            }.getOrDefault(HomeOrg())
        }
    }
}

private const val BOT_MAINTENANCE_ROOM_ID = SummonRoom.BOT_MAINTENANCE_ROOM_ID
private const val SUMMON_HUB_ROOM_ID = SummonRoom.SUMMON_HUB_ROOM_ID

internal data class HomeEntry(
    val key: String,
    val nodeId: String = "",
    val nodeName: String = "",
    val room: SummonRoom,
    val title: String,
    val preview: String,
    val fullPreview: String,
    val timestamp: String,
    val sortDate: String,
    val isHub: Boolean,
    val isSystem: Boolean,
    val isFocus: Boolean,
    val isShelved: Boolean,
    val isArchived: Boolean,
    val isWorking: Boolean,
) {
    val roomId: String get() = room.id
}

@Composable
internal fun HomeContext.rememberEntries(): List<HomeEntry> {
    val allEntries = remember(store.rooms, store.bots, store.hubNodes, store.filterNodeID, store.remoteNodeRooms, store.remoteNodeBots, store.isConnected, store.settings.userName, store.roomActivities, store.activeNodeID) {
        val groupRooms = store.rooms.filter { it.isGroup }
        val multiOnline = store.onlineNodes.size > 1

        val sourceItems = if (store.hubNodes.isEmpty()) {
            groupRooms.map { Triple("", "", it) }
        } else {
            store.mixedGroupRooms
        }
        sourceItems
            .map { (nodeId, nodeName, room) ->
                val last = room.lastMessage
                val sameNode = nodeId.isEmpty() || nodeId == store.activeNodeID
                val workingIDs = if (store.isConnected && sameNode) store.workingBotIDsForRoom(room.id) else emptySet()
                val activeBot = store.bots.firstOrNull { it.id in workingIDs }
                val summary = when {
                    activeBot != null -> "${activeBot.name} · 正在处理…"
                    last != null && last.card != null -> {
                        val c = last.card
                        val src = c["source_room_name"].string ?: c["title"].string ?: when (c["kind"].string) {
                            "reminder" -> "提醒"
                            "idea" -> "建议"
                            else -> "动态"
                        }
                        "$src：${messageSummary(last)}"
                    }
                    last != null -> "${store.name(last)}：${messageSummary(last)}"
                    room.isHub -> "随手问 · 通知与提醒"
                    else -> "开始聊天"
                }
                val full = if (last != null) {
                    SummonMarkdown.stripMarkdown(last.content, singleLine = false).ifEmpty { summary }
                } else if (room.isHub) "随手问点什么、搜动态，或说“几天后提醒我…”" else "还没有消息，点按开始对话。"
                val entryKey = if (multiOnline && nodeId.isNotEmpty()) "room:$nodeId:${room.id}" else "room:${room.id}"
                HomeEntry(
                    key = entryKey,
                    nodeId = nodeId,
                    nodeName = if (multiOnline) nodeName else "",
                    room = room,
                    title = if (multiOnline && nodeName.isNotEmpty()) "${room.name} · $nodeName" else room.name,
                    preview = summary,
                    fullPreview = full,
                    timestamp = formatSummonTime(last?.createdAt),
                    sortDate = last?.createdAt ?: room.updatedAt ?: room.createdAt.orEmpty(),
                    isHub = room.id == SUMMON_HUB_ROOM_ID,
                    isSystem = room.id == BOT_MAINTENANCE_ROOM_ID,
                    isFocus = room.isFocus,
                    isShelved = room.isShelved,
                    isArchived = room.isArchived,
                    isWorking = activeBot != null,
                )
            }
            .sortedWith(compareByDescending<HomeEntry> { it.sortDate }.thenBy { it.title })
    }
    return allEntries
}

internal class HomeSections(
    val allEntries: List<HomeEntry>,
    val hiddenEntries: List<HomeEntry>,
    val filteredEntries: List<HomeEntry>,
    val trimmedQuery: String,
    val hubEntry: HomeEntry?,
    val focusEntries: List<HomeEntry>,
    val assistantRooms: List<SummonRoom>,
    val pinnedEntries: List<HomeEntry>,
    val unpinnedEntries: List<HomeEntry>,
    val defaultEntries: List<HomeEntry>,
    val systemEntries: List<HomeEntry>,
)

@Composable
internal fun HomeContext.rememberSections(allEntries: List<HomeEntry>): HomeSections {
    val hiddenSet = remember(org.hiddenKeys) { org.hiddenKeys.toSet() }
    val visibleEntries = remember(allEntries, hiddenSet) { allEntries.filterNot { it.key in hiddenSet } }
    val hiddenEntries = remember(allEntries, hiddenSet) { allEntries.filter { it.key in hiddenSet } }
    val assistantRooms = remember(store.shelvedRooms, store.archivedRooms) {
        (store.shelvedRooms + store.archivedRooms)
            .filter { it.isGroup }
            .sortedByDescending { it.lastMessage?.createdAt ?: it.updatedAt ?: it.shelvedAt ?: it.archivedAt ?: it.createdAt.orEmpty() }
    }

    val trimmedQuery = ui.query.trim()
    val filteredEntries = remember(visibleEntries, assistantRooms, trimmedQuery, store.bots) {
        if (trimmedQuery.isEmpty()) visibleEntries
        else {
            val extraAssistantEntries = assistantRooms.map { room ->
                val last = room.lastMessage
                val summary = if (last != null) "${store.name(last)}：${messageSummary(last)}" else if (room.isArchived) "已停用" else "已收纳"
                HomeEntry(
                    key = "room:${room.id}",
                    room = room,
                    title = room.name,
                    preview = summary,
                    fullPreview = SummonMarkdown.stripMarkdown(last?.content.orEmpty(), singleLine = false).ifEmpty { summary },
                    timestamp = formatSummonTime(last?.createdAt),
                    sortDate = last?.createdAt ?: room.updatedAt ?: room.shelvedAt ?: room.archivedAt ?: room.createdAt.orEmpty(),
                    isHub = false,
                    isSystem = room.isMaintenance,
                    isFocus = room.isFocus,
                    isShelved = room.isShelved,
                    isArchived = room.isArchived,
                    isWorking = false,
                )
            }
            (visibleEntries + extraAssistantEntries)
                .distinctBy { it.roomId }
                .filter { it.title.contains(trimmedQuery, ignoreCase = true) || it.preview.contains(trimmedQuery, ignoreCase = true) }
        }
    }
    val entryByKey = remember(visibleEntries) { visibleEntries.associateBy { it.key } }
    val hubEntry = if (trimmedQuery.isEmpty()) {
        visibleEntries.firstOrNull { it.isHub && (store.activeNodeID == null || it.nodeId.isEmpty() || it.nodeId == store.activeNodeID) }
            ?: visibleEntries.firstOrNull { it.isHub }
    } else null
    val focusEntries = if (trimmedQuery.isEmpty()) {
        visibleEntries
            .filter { it.isFocus && (hubEntry?.nodeId.isNullOrEmpty() || it.nodeId.isEmpty() || it.nodeId == hubEntry?.nodeId) }
            .sortedWith(
                compareByDescending<HomeEntry> { it.isWorking }
                    .thenByDescending { it.room.pendingPrompt != null }
                    .thenByDescending { it.room.attention?.energy ?: 0.0 }
                    .thenByDescending { it.sortDate },
            )
    } else emptyList()
    val nonHubProjectVisible = visibleEntries.filterNot { it.isHub || it.isFocus }
    val serverPinnedKeys = nonHubProjectVisible.filter { !it.isSystem && it.room.isPinnedByPolicy }.map { it.key }.toSet()
    val pinnedByLocalOrder = if (trimmedQuery.isEmpty()) {
        org.pinnedKeys.mapNotNull { entryByKey[it] }.filter { !it.isHub && !it.isFocus && (it.isSystem || it.key in serverPinnedKeys) }
    } else emptyList()
    val pinnedByLocalSet = pinnedByLocalOrder.map { it.key }.toSet()
    val serverPinnedExtra = if (trimmedQuery.isEmpty()) {
        nonHubProjectVisible.filter { !it.isSystem && it.room.isPinnedByPolicy && it.key !in pinnedByLocalSet }
    } else emptyList()
    val pinnedEntries = pinnedByLocalOrder + serverPinnedExtra
    val pinnedSet = pinnedEntries.map { it.key }.toSet()
    val unpinnedEntries = if (trimmedQuery.isEmpty()) nonHubProjectVisible.filterNot { it.key in pinnedSet } else filteredEntries
    val assignedKeys = org.folders.flatMap { it.keys }.toSet()
    val defaultEntries = unpinnedEntries.filter { it.key !in assignedKeys && !it.isSystem }
    val systemEntries = unpinnedEntries.filter { it.key !in assignedKeys && it.isSystem }
    return HomeSections(
        allEntries, hiddenEntries, filteredEntries, trimmedQuery, hubEntry, focusEntries, assistantRooms, pinnedEntries,
        unpinnedEntries, defaultEntries, systemEntries,
    )
}

internal fun messageSummary(message: SummonMessage): String {
    message.card?.let { c ->
        val s = SummonMarkdown.stripMarkdown(c["summary"].string ?: c["title"].string ?: message.content, singleLine = true)
        if (s.isNotEmpty()) return s
    }
    val cleaned = SummonMarkdown.stripMarkdown(message.content, singleLine = true)
    if (cleaned.isNotEmpty()) return cleaned
    message.prompt?.get("title")?.string?.let { title ->
        val cleanTitle = SummonMarkdown.stripMarkdown(title, singleLine = true)
        if (cleanTitle.isNotEmpty()) return cleanTitle
    }
    message.prompt?.get("questions")?.array?.firstOrNull()?.get("label")?.string?.let { label ->
        val cleanLabel = SummonMarkdown.stripMarkdown(label, singleLine = true)
        if (cleanLabel.isNotEmpty()) return cleanLabel
    }
    if (message.attachments.isNotEmpty()) return "[附件] " + message.attachments.joinToString("、") { it.name }
    return if (message.references.isEmpty()) "消息" else "共享了引用"
}
