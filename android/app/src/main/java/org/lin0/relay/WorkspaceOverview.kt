package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

@Composable
fun WorkspacePanelScreen(
    store: SummonStore,
    onBack: () -> Unit,
    onOpenRoom: (String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    var selectedTab by remember { mutableStateOf(0) } // 0 = 工作总览, 1 = Token 用量
    var showCreateBot by remember { mutableStateOf(false) }

    Scaffold(
        containerColor = palette.background,
        topBar = {
            Column(Modifier.fillMaxWidth().statusBarsPadding()) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回") }
                    Text("面板", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    if (selectedTab == 0) {
                        IconButton(enabled = store.protocolReady, onClick = { showCreateBot = true }) {
                            Icon(Icons.Filled.Add, "创建 Bot")
                        }
                    }
                }
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(palette.surface)
                        .padding(3.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    listOf("工作总览", "Token 用量").forEachIndexed { idx, label ->
                        val active = selectedTab == idx
                        Surface(
                            shape = RoundedCornerShape(9.dp),
                            color = if (active) palette.surfaceElevated else Color.Transparent,
                            shadowElevation = if (active) 1.dp else 0.dp,
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(9.dp))
                                .clickable { selectedTab = idx },
                        ) {
                            Box(Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                Text(
                                    label,
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (active) MaterialTheme.colorScheme.onSurface else palette.textSecondary,
                                )
                            }
                        }
                    }
                }
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            if (selectedTab == 0) {
                WorkspaceOverviewBody(store = store, onOpenRoom = onOpenRoom)
            } else {
                TokenUsageScreen(store = store, onBack = onBack, embedded = true)
            }
        }
    }

    if (showCreateBot) {
        CreateBotSheet(store = store, onCreated = { showCreateBot = false }, onDismiss = { showCreateBot = false })
    }
}

private class WorkspaceState {
    var executions by mutableStateOf<List<SummonJson>>(emptyList())
    var nextCursor by mutableStateOf<String?>(null)
    var files by mutableStateOf<List<SummonJson>>(emptyList())
    var expandedRooms by mutableStateOf<Set<String>>(emptySet())
    var expandedBots by mutableStateOf<Set<String>>(emptySet())
    var botDetails by mutableStateOf<Map<String, SummonBot>>(emptyMap())
    var loadingBots by mutableStateOf<Set<String>>(emptySet())
    var loading by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var detail by mutableStateOf<SummonReference?>(null)
    var detailRoom by mutableStateOf<SummonReference?>(null)
}

private class WorkspaceOverview(
    val store: SummonStore,
    val palette: SummonPalette,
    val scope: CoroutineScope,
    val onOpenRoom: (String) -> Unit,
    val form: WorkspaceState,
) {
    suspend fun ensureBotDetails(botId: String) {
        with(form) {
            if (!store.protocolReady || botId.isBlank() || botId in botDetails || botId in loadingBots) return
            loadingBots = loadingBots + botId
            try {
                val latest = SummonBot.parse(store.read(SummonReference("bot", botId)))
                botDetails = botDetails + (botId to latest)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
            } finally {
                loadingBots = loadingBots - botId
            }
        }
    }

    suspend fun reload(more: Boolean = false) {
        with(form) {
            if (loading || !store.protocolReady) return
            loading = true; error = null
            try {
                val page = store.executionPage("/api/executions", if (more) nextCursor else null)
                executions = (if (more) executions else emptyList()) + page["items"].array.orEmpty()
                nextCursor = page["next_cursor"].string
                if (!more) {
                    files = store.list("/api/files")
                    botDetails = emptyMap()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                error = failure.localizedMessage
            } finally {
                loading = false
            }
        }
    }
}

private class WorkspaceIndex(
    private val executionsByRoom: Map<String, List<SummonJson>>,
    private val filesByRoom: Map<String, List<SummonJson>>,
    private val filesByBot: Map<String, List<SummonJson>>,
    private val form: WorkspaceState,
) {
    fun execsForRoom(roomId: String) = executionsByRoom[roomId].orEmpty()

    fun execsForBot(roomId: String, botId: String) = execsForRoom(roomId).filter {
        (it["execution_actor"]["id"].string ?: it["bot_id"].string) == botId
    }

    fun filesForRoom(roomId: String) = filesByRoom[roomId].orEmpty()

    fun filesForBot(botId: String) = filesByBot[botId].orEmpty()

    fun memoriesForBot(bot: SummonBot, roomId: String) = (form.botDetails[bot.id] ?: bot).memoryItems.filter { item ->
        val scopes = item["applies_to"].array.orEmpty()
        scopes.isEmpty() || scopes.any { it["kind"].string == "bot" || (it["kind"].string == "room" && it["id"].string == roomId) }
    }

    fun roleOrder(bot: SummonBot, room: SummonRoom): Int = when {
        room.leadBotId == bot.id || bot.roleId == "group-lead" -> 0
        bot.roleId == "eggbot" -> 2
        bot.roleId == "tool-onboarding" -> 3
        else -> 1
    }

    fun roleBadge(bot: SummonBot, room: SummonRoom): String? = when {
        room.leadBotId == bot.id || bot.roleId == "group-lead" -> "主控"
        bot.roleId == "eggbot" -> "孵化"
        bot.roleId == "tool-onboarding" -> "接口"
        else -> null
    }
}

@Composable
private fun WorkspaceOverviewBody(
    store: SummonStore,
    onOpenRoom: (String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val form = remember { WorkspaceState() }
    with(WorkspaceOverview(store, palette, scope, onOpenRoom, form)) {
        with(form) {
            LaunchedEffect(store.protocolReady) { reload() }

            detail?.let { selected ->
                when (selected.kind) {
                    "bot" -> BotDetailsScreen(store, selected.id) { detail = null }
                    "session", "conversation" -> ExecutionDetail(store, selected) { detail = null }
                    "file" -> FileDetail(store, selected, detailRoom) { detail = null; detailRoom = null }
                    else -> ReferenceDetail(store, selected) { detail = null }
                }
                return
            }

            val executionsByRoom = remember(executions) {
                executions.filter { it["space"]["kind"].string == "room" }.groupBy { it["space"]["id"].string.orEmpty() }
            }
            val filesByRoom = remember(files) {
                files.filter { it["deleted_room"].bool != true && it["space"]["kind"].string == "room" }
                    .groupBy { it["space"]["id"].string.orEmpty() }
            }
            val filesByBot = remember(files) {
                files.filter { it["deleted_room"].bool != true && it["space"]["kind"].string == "bot" }
                    .groupBy { it["space"]["id"].string.orEmpty() }
            }
            val activeGroups = remember(store.rooms, executionsByRoom) {
                store.rooms
                    .filter { it.isGroup && !it.isArchived }
                    .sortedWith(
                        compareByDescending<SummonRoom> { r -> executionsByRoom[r.id].orEmpty().any { it["status"].stringValue in overviewLiveStatuses } }
                            .thenByDescending { it.lastMessage?.createdAt ?: it.updatedAt.orEmpty() },
                    )
            }
            val assignedBotIds = remember(activeGroups) { activeGroups.flatMap { it.members }.toSet() }
            val unassignedBots = remember(store.bots, assignedBotIds) { store.bots.filter { it.id !in assignedBotIds } }
            val index = WorkspaceIndex(executionsByRoom, filesByRoom, filesByBot, form)
            WorkspaceRows(activeGroups, unassignedBots, index)
        }
    }
}

@Composable
private fun WorkspaceOverview.WorkspaceRows(
    activeGroups: List<SummonRoom>,
    unassignedBots: List<SummonBot>,
    index: WorkspaceIndex,
) {
    with(form) {
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 34.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item(key = "header") {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("群聊（点击逐层展开）", style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                    TextButton(enabled = !loading && store.protocolReady, onClick = { scope.launch { reload() } }) { Text("刷新") }
                }
            }
            if (loading && executions.isEmpty() && files.isEmpty()) {
                item(key = "loading") { CircularProgressIndicator(Modifier.size(22.dp)) }
            }
            if (nextCursor != null) {
                item(key = "more-executions") {
                    TextButton(enabled = !loading, onClick = { scope.launch { reload(more = true) } }) { Text("加载更多执行记录") }
                }
            }
            error?.let { message ->
                item(key = "error") { SummonError(message) }
            }
            if (activeGroups.isEmpty() && !loading) {
                item(key = "empty") { Text("暂无活跃群聊", color = palette.textSecondary, style = MaterialTheme.typography.bodyMedium) }
            }

            items(activeGroups, key = { "active:${it.id}" }) { room ->
                RoomEntry(room, index)
            }

            if (store.archivedRooms.isNotEmpty() || unassignedBots.isNotEmpty()) {
                item(key = "archived-header") {
                    Column {
                        Spacer(Modifier.height(6.dp))
                        Text("归档与未分组", style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                    }
                }
                items(store.archivedRooms, key = { "archived:${it.id}" }) { room ->
                    RoomEntry(room, index)
                }
                items(unassignedBots, key = { "bot:${it.id}" }) { bot ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = palette.surface,
                        border = BorderStroke(0.6.dp, palette.hairline),
                        modifier = Modifier.fillMaxWidth().clickable { detail = SummonReference("bot", bot.id) },
                    ) {
                        Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            MemberAvatar(bot, 32.dp)
                            Column {
                                Text(bot.name, style = MaterialTheme.typography.bodyMedium)
                                Text("未加入活跃群聊", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkspaceOverview.RoomEntry(room: SummonRoom, index: WorkspaceIndex) {
    with(form) {
        OverviewRoomCard(
            store = store,
            room = room,
            isOpen = room.id in expandedRooms,
            expandedBots = expandedBots,
            index = index,
            onToggleRoom = {
                expandedRooms = if (room.id in expandedRooms) expandedRooms - room.id else expandedRooms + room.id
            },
            onToggleBot = { key ->
                val opening = key !in expandedBots
                expandedBots = if (opening) expandedBots + key else expandedBots - key
                if (opening) {
                    val botId = key.substringAfter(':', "")
                    if (botId.isNotEmpty()) scope.launch { ensureBotDetails(botId) }
                }
            },
            onOpenRoom = { onOpenRoom(room.id) },
            onOpenDetail = { ref, rRef ->
                detailRoom = rRef
                detail = ref
            },
        )
    }
}

@Composable
private fun OverviewRoomCard(
    store: SummonStore,
    room: SummonRoom,
    isOpen: Boolean,
    expandedBots: Set<String>,
    index: WorkspaceIndex,
    onToggleRoom: () -> Unit,
    onToggleBot: (String) -> Unit,
    onOpenRoom: () -> Unit,
    onOpenDetail: (SummonReference, SummonReference?) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val members = room.members
        .filter { it != "user" }
        .mapNotNull { id -> store.bots.firstOrNull { it.id == id } }
        .sortedBy { index.roleOrder(it, room) }
    val execsForRoom = index.execsForRoom(room.id)
    val filesForRoom = index.filesForRoom(room.id)
    val liveCount = execsForRoom.count { it["status"].stringValue in overviewLiveStatuses }
    val meta = listOfNotNull(
        "${members.size} 位伙伴",
        when {
            liveCount > 0 -> "$liveCount 进行中"
            execsForRoom.isNotEmpty() -> "${execsForRoom.size} 条执行"
            else -> null
        },
        filesForRoom.takeIf { it.isNotEmpty() }?.let { "${it.size} 份资料" },
    ).joinToString(" · ")

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.surface,
        border = BorderStroke(0.7.dp, if (liveCount > 0) palette.ok.copy(alpha = 0.45f) else palette.hairline),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            OverviewRoomTitle(store, room, onToggleRoom, liveCount, meta, isOpen)

            if (isOpen) {
                HorizontalDivider(color = palette.hairline)
                Column(Modifier.padding(start = 16.dp, end = 14.dp, top = 8.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = onOpenRoom) { Text("进入群聊 →") }

                    members.forEach { bot ->
                        OverviewBot(store, room, bot, expandedBots, index, onToggleBot, onOpenDetail)
                    }

                    if (filesForRoom.isNotEmpty()) {
                        Text("群共享资料（${filesForRoom.size}）", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, modifier = Modifier.padding(top = 4.dp))
                        filesForRoom.forEach { file ->
                            val ref = SummonReference.parse(file["ref"]) ?: return@forEach
                            SummonRecordRow(file["name"].string ?: file["path"].string ?: store.label(ref), "v${file["revision"].int ?: 1}") {
                                onOpenDetail(ref, SummonReference("room", room.id))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OverviewRoomTitle(
    store: SummonStore,
    room: SummonRoom,
    onToggleRoom: () -> Unit,
    liveCount: Int,
    meta: String,
    isOpen: Boolean,
) {
    val palette = LocalSummonPalette.current
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onToggleRoom)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        RoomAvatar(room, store.bots, 40.dp, showOutline = false)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(room.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (room.isArchived) Text("归档", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                if (liveCount > 0) Box(Modifier.size(7.dp).clip(CircleShape).background(palette.ok))
            }
            Text(meta, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
        }
        Icon(if (isOpen) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore, null, tint = palette.textSecondary)
    }
}

@Composable
private fun OverviewBot(
    store: SummonStore,
    room: SummonRoom,
    bot: SummonBot,
    expandedBots: Set<String>,
    index: WorkspaceIndex,
    onToggleBot: (String) -> Unit,
    onOpenDetail: (SummonReference, SummonReference?) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val botKey = "${room.id}:${bot.id}"
    val botOpen = botKey in expandedBots
    val execs = index.execsForBot(room.id, bot.id)
    val mems = index.memoriesForBot(bot, room.id)
    val bFiles = index.filesForBot(bot.id)
    val botLive = execs.count { it["status"].stringValue in overviewLiveStatuses }
    val badge = index.roleBadge(bot, room)
    val bits = listOfNotNull(
        execs.takeIf { it.isNotEmpty() }?.let { "${it.size} 执行" },
        mems.takeIf { it.isNotEmpty() }?.let { "${it.size} 记忆" },
        bFiles.takeIf { it.isNotEmpty() }?.let { "${it.size} 资料" },
    ).joinToString(" · ").ifEmpty { "空闲" }

    Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.background,
        border = BorderStroke(0.6.dp, palette.hairline),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable { onToggleBot(botKey) }
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                MemberAvatar(bot, 32.dp)
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(bot.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        badge?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary) }
                        if (botLive > 0) Box(Modifier.size(6.dp).clip(CircleShape).background(palette.ok))
                    }
                    Text(bits, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                }
                Icon(if (botOpen) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore, null, tint = palette.textSecondary, modifier = Modifier.size(18.dp))
            }

            if (botOpen) {
                HorizontalDivider(color = palette.hairline)
                Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { onOpenDetail(SummonReference("bot", bot.id), null) }) { Text("查看 / 编辑 Bot") }
                    BotExecutions(execs, onOpenDetail)
                    BotResources(store, mems, bFiles, onOpenDetail)
                    if (execs.isEmpty() && mems.isEmpty() && bFiles.isEmpty()) {
                        Text("暂无执行对话或沉淀记忆", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                    }
                }
            }
        }
    }
}

@Composable
private fun BotExecutions(
    execs: List<SummonJson>,
    onOpenDetail: (SummonReference, SummonReference?) -> Unit,
) {
    val palette = LocalSummonPalette.current
    if (execs.isNotEmpty()) {
        Text("执行对话（${execs.size}）", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
        execs.take(8).forEach { ex ->
            val ref = SummonReference.parse(ex["execution_ref"]) ?: return@forEach
            val status = ex["status"].stringValue
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.surface)
                    .clickable { onOpenDetail(ref, null) }
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        summonStatus(status),
                        style = MaterialTheme.typography.labelSmall,
                        color = when {
                            status in overviewLiveStatuses -> palette.ok
                            status == "failed" -> palette.warn
                            else -> palette.textSecondary
                        },
                    )
                    Text(
                        if (ex["kind"].string == "conversation") "内部对话" else ex["engine"].string ?: "执行",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                    )
                }
                Text(
                    executionReadableSummary(ex),
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun BotResources(
    store: SummonStore,
    mems: List<SummonJson>,
    bFiles: List<SummonJson>,
    onOpenDetail: (SummonReference, SummonReference?) -> Unit,
) {
    val palette = LocalSummonPalette.current
    if (mems.isNotEmpty()) {
        Text("沉淀记忆（${mems.size}）", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
        mems.take(8).forEach { mem ->
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.surface)
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(memoryScopeLabel(mem, store.rooms), style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                Text(memorySummaryText(mem), style = MaterialTheme.typography.bodySmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
        }
    }

    if (bFiles.isNotEmpty()) {
        Text("私有资料（${bFiles.size}）", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
        bFiles.forEach { file ->
            val ref = SummonReference.parse(file["ref"]) ?: return@forEach
            SummonRecordRow(file["name"].string ?: file["path"].string ?: store.label(ref), "v${file["revision"].int ?: 1}") {
                onOpenDetail(ref, null)
            }
        }
    }
}
