package org.lin0.relay

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

private class RoomDetailsForm {
    var editing by mutableStateOf<SummonRoom?>(null)
    var leave by mutableStateOf<SummonRoom?>(null)
    var deletingGroup by mutableStateOf(false)
    var leaving by mutableStateOf(false)
    var botID by mutableStateOf<String?>(null)
    var section by mutableStateOf<ResourceSection?>(null)
    var showWebhooks by mutableStateOf(false)
    var ref by mutableStateOf<SummonReference?>(null)
    var error by mutableStateOf<String?>(null)
    var playbookExpanded by mutableStateOf(false)
    var playbookLoaded by mutableStateOf(false)
    var playbookSaving by mutableStateOf(false)
    var playbookText by mutableStateOf("")
    var playbookSavedText by mutableStateOf("")
    var playbookMtimeMs by mutableStateOf<Double?>(null)
    var playbookUpdatedAt by mutableStateOf<String?>(null)
    var playbookEntryCount by mutableStateOf(0)
    var playbookNotice by mutableStateOf<String?>(null)
    var playbookError by mutableStateOf<String?>(null)
}

private class RoomDetailsContext(
    val store: SummonStore,
    val roomID: String,
    val palette: SummonPalette,
    val scope: CoroutineScope,
    val form: RoomDetailsForm,
    val onBack: () -> Unit,
) {
    val space = SummonReference("room", roomID)
    val playbookPath = "/api/rooms/${SummonApiClient.component(roomID)}/memory"

    fun applyPlaybookResponse(res: SummonJson, preserveDirty: Boolean) {
        with(form) {
            val serverContent = res["content"].stringValue
            val dirty = playbookLoaded && playbookText != playbookSavedText
            if (preserveDirty && dirty) return
            playbookMtimeMs = res["mtime_ms"].double ?: 0.0
            playbookUpdatedAt = res["updated_at"].string
            playbookEntryCount = res["entry_count"].int ?: 0
            playbookSavedText = serverContent
            playbookText = serverContent
            playbookLoaded = true
        }
    }

    suspend fun loadPlaybook(silent: Boolean, preserveDirty: Boolean) {
        with(form) {
            try {
                val res = store.request(playbookPath)
                applyPlaybookResponse(res, preserveDirty)
                if (!silent) playbookError = null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (!silent) playbookError = failure.localizedMessage
            }
        }
    }
}

@Composable
fun RoomDetailsScreen(store: SummonStore, roomID: String, onBack: () -> Unit) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val room = store.room(roomID)
    val directBot = room?.takeIf { !it.isGroup }?.members?.firstNotNullOfOrNull { store.bot(it) }
    val canEdit = room != null && store.protocolReady && room.revision != null
    val form = remember(roomID) { RoomDetailsForm() }
    val details = RoomDetailsContext(store, roomID, palette, scope, form, onBack)
    val playbookRevision = (store.roomMemoryRevisions[roomID] ?: 0) + (store.roomMemoryRevisions[""] ?: 0)
    with(details) {
        ObservePlaybook(room, playbookRevision)
        with(form) {
            val bot = botID
            val page = section
            val editingRoom = editing
            if (bot != null) {
                BotDetailsScreen(store, bot) { botID = null }
                return
            }
            if (page != null) {
                ResourcesScreen(store, page, onBack = { section = null }, space = space)
                return
            }
            if (showWebhooks) {
                RoomWebhooksScreen(store, roomID) { showWebhooks = false }
                return
            }
            if (editingRoom != null) {
                RoomEditor(store, editingRoom) { editing = null }
                return
            }
        }
        BackHandler(onBack = onBack)
        Column(Modifier.fillMaxSize().background(palette.background).statusBarsPadding().navigationBarsPadding()) {
            DetailsHeader(room, canEdit)
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                if (room != null) {
                    RoomSummary(room, directBot)
                    if (room.isFocus && !room.isArchived) FocusLifecycleCard(room, canEdit)
                    if (room.isGroup && !room.isHub && !room.isMaintenance && !room.isFocus && !room.isArchived) ShelfPolicyCard(room, canEdit)
                    if (room.isHub) HubSettings()
                    RoomShortcuts(room, directBot)
                    if (room.isGroup || directBot == null) Members(room, canEdit)
                    if (room.roomWorkspace != null || room.isGroup) RoomWorkspaces(room, canEdit)
                    if (room.isProjectPlaybookRoom) ProjectPlaybook(room)
                    if (room.pins.isNotEmpty()) Pins(room)
                    RoomActions(room, canEdit)
                }
            }
        }
        ConfirmationDialogs()
    }
}

@Composable
private fun RoomDetailsContext.ObservePlaybook(room: SummonRoom?, playbookRevision: Int) {
    LaunchedEffect(roomID, store.protocolReady, room?.isProjectPlaybookRoom) {
        if (!store.protocolReady || room?.isProjectPlaybookRoom != true) return@LaunchedEffect
        loadPlaybook(silent = true, preserveDirty = false)
    }
    LaunchedEffect(playbookRevision) {
        if (playbookRevision == 0 || !store.protocolReady || room?.isProjectPlaybookRoom != true) return@LaunchedEffect
        loadPlaybook(silent = true, preserveDirty = true)
    }
}

@Composable
private fun RoomDetailsContext.DetailsHeader(room: SummonRoom?, canEdit: Boolean) {
    with(form) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Surface(
                shape = CircleShape,
                color = palette.glassPill,
                border = BorderStroke(0.8.dp, palette.bubbleStroke),
                modifier = Modifier.size(40.dp).clip(CircleShape).clickable(onClick = onBack),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回", tint = MaterialTheme.colorScheme.onBackground, modifier = Modifier.size(20.dp))
                }
            }
            if (canEdit) {
                val editableRoom = room!!
                Surface(
                    shape = CircleShape,
                    color = palette.glassPill,
                    border = BorderStroke(0.8.dp, palette.bubbleStroke),
                    modifier = Modifier.clip(CircleShape).clickable { editing = editableRoom },
                ) {
                    Text(
                        "编辑",
                        style = MaterialTheme.typography.labelLarge,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.RoomSummary(room: SummonRoom, directBot: SummonBot?) {
    Column(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (directBot != null) {
            MemberAvatar(directBot, 86.dp, motion = store.botMotion(directBot.id, roomID), animated = true)
        } else {
            RoomAvatar(room, store.bots, 90.dp, workingBotIDs = store.workingBotIDsForRoom(roomID), animated = !room.isArchived)
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                room.name,
                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                textAlign = TextAlign.Center,
            )
            Text(
                if (room.isHub) "日常问答 · 动态卡片 · 定时提醒" else if (room.isGroup) "${room.members.size} 位成员" else if (directBot?.isPaused == true) "已暂停" else "私聊 · 启用",
                style = MaterialTheme.typography.bodySmall,
                color = palette.textSecondary,
            )
        }
    }
}

@Composable
private fun RoomDetailsContext.FocusLifecycleCard(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        val suggested = room.attention?.promoteSuggested == true
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.7.dp, if (suggested) palette.ok.copy(alpha = 0.55f) else palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    if (suggested) "这个轻量主题已持续推进，可随时升级为正式群聊" else "当前为 Summon 主群下的轻量关注主题",
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                )
                Text(
                    "升级为正式群聊会原地保留全部历史记录与工作区；不再关注时会自动温收纳进群助手。",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = canEdit && !leaving,
                        onClick = {
                            leaving = true
                            scope.launch {
                                try {
                                    store.promoteRoom(room)
                                    error = null
                                } catch (failure: Exception) {
                                    error = failure.localizedMessage
                                } finally {
                                    leaving = false
                                }
                            }
                        },
                        modifier = Modifier.weight(1f),
                    ) { Text("升级为正式群聊", maxLines = 1) }
                    if (!room.isShelved) {
                        TextButton(
                            enabled = canEdit && !leaving,
                            onClick = {
                                leaving = true
                                scope.launch {
                                    try {
                                        store.shelveRoom(room)
                                        onBack()
                                    } catch (failure: Exception) {
                                        error = failure.localizedMessage
                                    } finally {
                                        leaving = false
                                    }
                                }
                            },
                        ) { Text("收下收纳") }
                    }
                }
                if (suggested) {
                    TextButton(
                        enabled = store.protocolReady && !leaving,
                        onClick = { scope.launch { runCatching { store.dismissPromoteSuggestion(room) } } },
                    ) { Text("暂保持轻量，不再提醒", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary) }
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.ShelfPolicyCard(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        val current = room.resolvedShelfPolicy
        val options = listOf(
            "auto" to "自动收纳",
            "pinned" to "置顶常驻",
            "quiet_background" to "后台静默",
        )
        val hint = when (current) {
            "pinned" -> "置顶在主列表顶部，永不自动收纳进群助手。"
            "quiet_background" -> "留在群助手静默运行，新消息与 Webhook 不顶回主列表。"
            else -> "有新动态时留在主列表，长期冷却后自动温收纳进群助手。"
        }
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("侧栏收纳策略", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    options.forEach { (value, label) ->
                        val active = current == value
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = if (active) MaterialTheme.colorScheme.onSurface else palette.surface,
                            border = BorderStroke(0.6.dp, palette.hairline),
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(12.dp))
                                .clickable(enabled = canEdit && !leaving && !active) {
                                    leaving = true
                                    scope.launch {
                                        try {
                                            store.setRoomShelfPolicy(room, value)
                                            error = null
                                        } catch (failure: Exception) {
                                            error = failure.localizedMessage
                                        } finally {
                                            leaving = false
                                        }
                                    }
                                },
                        ) {
                            Text(
                                label,
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal),
                                color = if (active) palette.background else MaterialTheme.colorScheme.onSurface,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.padding(vertical = 8.dp, horizontal = 4.dp),
                            )
                        }
                    }
                }
                Text(hint, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.HubSettings() {
    with(form) {
        LaunchedEffect(roomID) {
            runCatching { store.loadSummonDetail() }
        }
        val reminders = store.summonDetail["upcoming_reminders"].array.orEmpty()
        val prefs = store.summonDetail["surface_preferences"].array.orEmpty().mapNotNull { it.string }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("待触发提醒（${reminders.size}）", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.textSecondary)
                TextButton(onClick = { section = ResourceSection.Wakeups }) { Text("管理") }
            }
            if (reminders.isEmpty()) {
                Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                    Text("暂无待触发提醒。平时直接说“几天后提醒我…”即可。", style = MaterialTheme.typography.bodySmall, color = palette.textTertiary, modifier = Modifier.padding(12.dp))
                }
            } else {
                reminders.forEach { item ->
                    Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(item["note"].string?.takeIf { it.isNotBlank() } ?: "定时提醒", style = MaterialTheme.typography.bodyMedium)
                            Text(formatSummonTime(item["at"].string), style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                        }
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("已记住的上浮偏好", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.textSecondary, modifier = Modifier.padding(horizontal = 6.dp))
            if (prefs.isEmpty()) {
                Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                    Text("暂无记录。对任意通知卡点「少推这类」或在对话里交代，系统会自动记住。", style = MaterialTheme.typography.bodySmall, color = palette.textTertiary, modifier = Modifier.padding(12.dp))
                }
            } else {
                prefs.forEach { rule ->
                    Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(rule, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                            IconButton(onClick = { scope.launch { runCatching { store.removeSurfacePreference(rule) } } }, modifier = Modifier.size(28.dp)) {
                                Icon(Icons.Filled.Close, "移除", tint = palette.textSecondary, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.RoomShortcuts(room: SummonRoom, directBot: SummonBot?) {
    with(form) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (directBot != null) {
                QuickActionTile("Bot 设置", Icons.Filled.Tune, Modifier.weight(1f)) { botID = directBot.id }
            }
            QuickActionTile(if (room.isGroup) "群资料" else "资料", Icons.Filled.Folder, Modifier.weight(1f)) { section = ResourceSection.Files }
            QuickActionTile("提醒", Icons.Filled.Schedule, Modifier.weight(1f)) { section = ResourceSection.Wakeups }
            QuickActionTile("执行", Icons.Filled.Terminal, Modifier.weight(1f)) { section = ResourceSection.Executions }
            QuickActionTile("Webhook", Icons.Filled.Bolt, Modifier.weight(1f)) { showWebhooks = true }
        }
    }
}

@Composable
private fun RoomDetailsContext.Members(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("成员", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.textSecondary)
                Text("${room.members.size}", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
            }
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth(),
            ) {
                val entries = buildList<String?> {
                    addAll(room.members)
                    if (canEdit) add(null) // null = manage/add tile
                }
                Column(Modifier.padding(horizontal = 14.dp, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    entries.chunked(4).forEach { rowItems ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            rowItems.forEach { memberId ->
                                MemberCell(this@Members, room, memberId)
                            }
                            repeat(4 - rowItems.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RowScope.MemberCell(details: RoomDetailsContext, room: SummonRoom, memberId: String?) {
    with(details) {
        with(form) {
            if (memberId == null) {
                Column(
                    Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable { editing = room }.padding(vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(
                        Modifier.size(48.dp).clip(CircleShape).background(palette.surface).border(1.dp, palette.hairline, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Filled.Add, "管理成员", tint = palette.textSecondary, modifier = Modifier.size(20.dp))
                    }
                    Text("管理", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1)
                }
            } else if (memberId == "user") {
                Column(
                    Modifier.weight(1f).padding(vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OwnerAvatar(
                        name = store.userAvatarFallbackName,
                        signedIn = store.hasOwnerIdentity,
                        size = 48.dp,
                        modifier = Modifier.border(0.8.dp, palette.bubbleStroke, CircleShape),
                        avatarPath = store.userProfile?.normalizedAvatarPath,
                    )
                    Text(store.name(memberId), style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            } else {
                val memberBot = store.bot(memberId)
                Column(
                    Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable(enabled = memberBot != null) { botID = memberId }.padding(vertical = 2.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (memberBot != null) {
                        MemberAvatar(
                            memberBot,
                            48.dp,
                            modifier = Modifier.alpha(if (memberBot.isPaused) 0.45f else 1f),
                            motion = store.botMotion(memberBot.id, roomID),
                            animated = !memberBot.isPaused,
                        )
                    } else {
                        Box(Modifier.size(48.dp).clip(CircleShape).background(palette.surface), contentAlignment = Alignment.Center) {
                            Text(store.name(memberId).take(1), color = palette.textSecondary)
                        }
                    }
                    Text(store.name(memberId), style = MaterialTheme.typography.labelSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.RoomWorkspaces(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("双工作区", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.textSecondary)
                if (room.isGroup && canEdit) {
                    TextButton(onClick = { editing = room }) { Text("配置") }
                }
            }
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    room.roomWorkspace?.let { rw ->
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("群默认工作区（文档/参考/产出）", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                            Text(rw.path, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    if (room.isGroup) {
                        if (room.roomWorkspace != null) HorizontalDivider(thickness = 0.6.dp, color = palette.hairline)
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("附属项目工作区（代码/工程）", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                            if (room.attachedWorkspaces.isEmpty()) {
                                Text("未挂载（当前仅使用群默认工作区）", style = MaterialTheme.typography.bodySmall, color = palette.textTertiary)
                            } else {
                                room.attachedWorkspaces.forEach { ws ->
                                    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                        Text(ws.name, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold))
                                        Text(ws.path, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.ProjectPlaybook(room: SummonRoom) {
    with(form) {
        Surface(
            shape = RoundedCornerShape(22.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column {
                Row(
                    Modifier.fillMaxWidth().clickable {
                        playbookExpanded = !playbookExpanded
                        if (playbookExpanded && !playbookLoaded && store.protocolReady) {
                            scope.launch { loadPlaybook(silent = true, preserveDirty = true) }
                        }
                    }.padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("项目活规矩", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold), modifier = Modifier.weight(1f))
                    Text(
                        if (playbookLoaded) (if (playbookEntryCount > 0) "${playbookEntryCount} 条" else "未记录") else "读取中…",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                    )
                    Icon(
                        if (playbookExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                        contentDescription = if (playbookExpanded) "收起" else "展开",
                        tint = palette.textTertiary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                if (playbookExpanded) {
                    HorizontalDivider(Modifier.padding(horizontal = 14.dp), thickness = 0.6.dp, color = palette.hairline)
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            if (room.isArchived) "该群聊已停用封存，当前仅支持只读查看；移出停用后可继续编辑。"
                            else "仅本群与工作引擎共读（线上基线、生效口径、探针避坑），随时可手改，后台做梦不会覆盖你的最新手改。",
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.textSecondary,
                        )
                        OutlinedTextField(
                            value = playbookText,
                            onValueChange = { playbookText = it },
                            enabled = !room.isArchived && playbookLoaded && !playbookSaving,
                            minLines = 6,
                            maxLines = 14,
                            placeholder = {
                                Text("## 项目基线与现状\n- [topic] 线上版本、部署路径或架构锚点\n\n## 实操避坑与探针口径\n- [topic] 节点真名、固定探针号或避坑要点")
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        if (!room.isArchived) PlaybookSaveBar()
                        playbookNotice?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = palette.ok)
                        }
                        playbookError?.let { SummonError(it) }
                    }
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.PlaybookSaveBar() {
    with(form) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    if (!playbookLoaded) "正在读取…"
                    else if (!playbookUpdatedAt.isNullOrBlank()) "最近更新：${formatSummonTime(playbookUpdatedAt)}"
                    else "尚未记录（群内成员调用 record_memory 或后台沉淀会自动写入）",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                )
                Text(
                    "${playbookText.length} / 8000 字",
                    style = MaterialTheme.typography.labelSmall,
                    color = if (playbookText.length > 8000) palette.warn else palette.textTertiary,
                )
            }
            Button(
                enabled = store.protocolReady && playbookLoaded && !playbookSaving,
                onClick = {
                    if (playbookSaving || !playbookLoaded) return@Button
                    playbookSaving = true
                    playbookError = null
                    playbookNotice = null
                    val payloadText = playbookText
                    val expected = playbookMtimeMs
                    scope.launch {
                        try {
                            val fields = mutableListOf<Pair<String, SummonJson>>(
                                "content" to SummonJson.Str(payloadText),
                            )
                            expected?.let { fields.add("expected_mtime_ms" to SummonJson.Num(it)) }
                            val saved = store.request(playbookPath, "PUT", SummonJson.obj(*fields.toTypedArray()))
                            applyPlaybookResponse(saved, preserveDirty = false)
                            playbookNotice = if (playbookText.isBlank()) "项目活规矩已清空" else "项目活规矩已保存（本群与工作引擎同步生效）"
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            playbookError = failure.localizedMessage
                            if (failure is SummonApiException && failure.status == 409) {
                                loadPlaybook(silent = true, preserveDirty = false)
                            }
                        } finally {
                            playbookSaving = false
                        }
                    }
                },
            ) { Text(if (playbookSaving) "保存中…" else "保存活规矩") }
        }
    }
}

@Composable
private fun RoomDetailsContext.Pins(room: SummonRoom) {
    with(form) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("置顶", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.textSecondary)
                Text("${room.pins.size}", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
            }
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column {
                    room.pins.forEachIndexed { idx, pin ->
                        Row(
                            Modifier.fillMaxWidth().clickable { ref = pin }.padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(Icons.Filled.PushPin, null, tint = palette.ok, modifier = Modifier.size(15.dp))
                            Text(store.label(pin), style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            IconButton(
                                enabled = store.protocolReady,
                                onClick = {
                                    scope.launch {
                                        try { store.setPin(pin, room, remove = true); error = null }
                                        catch (failure: Exception) { error = failure.localizedMessage }
                                    }
                                },
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(Icons.Filled.Close, "取消置顶", tint = palette.textTertiary, modifier = Modifier.size(16.dp))
                            }
                        }
                        if (idx < room.pins.lastIndex) {
                            HorizontalDivider(Modifier.padding(start = 38.dp), thickness = 0.6.dp, color = palette.hairline)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.RoomActions(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        error?.let { SummonError(it) }

        if (room.isShelved) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp).clip(RoundedCornerShape(16.dp))
                    .clickable(enabled = canEdit && !leaving) {
                        leaving = true
                        scope.launch {
                            try {
                                store.unshelveRoom(room)
                                error = null
                            } catch (failure: Exception) {
                                error = failure.localizedMessage
                            } finally {
                                leaving = false
                            }
                        }
                    },
            ) {
                Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                    Text(if (room.isFocus) "拉回主群下拉" else "拉回主列表", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                }
            }
        }

        if (room.archivable && room.isArchived) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp).clip(RoundedCornerShape(16.dp))
                    .clickable(enabled = canEdit && !leaving) {
                        leaving = true
                        scope.launch {
                            try {
                                store.restoreRoom(room)
                                onBack()
                            } catch (failure: Exception) {
                                error = failure.localizedMessage
                            } finally {
                                leaving = false
                            }
                        }
                    },
            ) {
                Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                    Text("移出停用", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                }
            }
        }

        if (room.isGroup && "user" in room.members) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = Color(0x18E53935),
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp).clip(RoundedCornerShape(16.dp))
                    .clickable(enabled = canEdit && !leaving) { deletingGroup = false; leave = room },
            ) {
                Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                    Text("退出群聊", color = Color(0xFFE53935), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                }
            }
        }
        if (room.deletable) {
            TextButton(enabled = canEdit && !leaving, onClick = { deletingGroup = true; leave = room }) {
                Text("删除群聊", color = Color(0xFFE53935))
            }
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
private fun RoomDetailsContext.ConfirmationDialogs() {
    with(form) {
        ref?.let { SummonReferenceDialog(store, it) { ref = null } }
        leave?.let { target ->
            val action = if (deletingGroup) "删除群聊" else "退出群聊"
            androidx.compose.material3.AlertDialog(onDismissRequest = { if (!leaving) leave = null }, title = { Text(action + "？") },
                text = { Text(if (deletingGroup) "删除「${target.name}」后，所有成员都无法再打开这个群聊。" else target.name) },
                confirmButton = { TextButton(enabled = !leaving, onClick = {
                    leaving = true
                    scope.launch {
                        try {
                            if (deletingGroup) store.deleteGroup(target) else store.leaveRoom(target)
                            leave = null
                            onBack()
                        }
                        catch (failure: Exception) { leave = null; error = failure.localizedMessage }
                        finally { leaving = false }
                    }
                }) { Text(action) } },
                dismissButton = { TextButton(enabled = !leaving, onClick = { leave = null }) { Text("取消") } })
        }
    }
}

@Composable
private fun QuickActionTile(title: String, icon: ImageVector, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val palette = LocalSummonPalette.current
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = palette.surfaceElevated,
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = modifier.clip(RoundedCornerShape(18.dp)).clickable(onClick = onClick),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(vertical = 14.dp, horizontal = 6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(icon, title, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(20.dp))
            Text(title, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1)
        }
    }
}

@Composable
private fun RoomEditor(store: SummonStore, room: SummonRoom, onBack: () -> Unit) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    var name by remember(room) { mutableStateOf(room.name) }
    var members by remember(room) { mutableStateOf(room.members.toSet()) }
    var initiativePolicy by remember(room) { mutableStateOf(room.resolvedInitiativePolicy) }
    var roomPresentation by remember(room) { mutableStateOf(room.resolvedRoomPresentation) }
    var availableWorkspaces by remember(room) { mutableStateOf<List<SummonJson>>(emptyList()) }
    var attachedWorkspaceIds by remember(room) { mutableStateOf(room.attachedWorkspaces.map { it.id }.toSet()) }
    var workspacesLoaded by remember(room) { mutableStateOf(!room.isGroup) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(room.id, room.isGroup, store.protocolReady) {
        if (room.isGroup && store.protocolReady) {
            runCatching { store.list("/api/workspaces") }.onSuccess { availableWorkspaces = it }
            workspacesLoaded = true
        }
    }
    val selectableWorkspaces = remember(availableWorkspaces, attachedWorkspaceIds) {
        availableWorkspaces.filter { item ->
            val id = item["id"].string.orEmpty()
            id.isNotEmpty() && (item["write"].bool != false || id in attachedWorkspaceIds)
        }
    }
    SummonDetailsPage("编辑会话", onBack) {
        SummonTextField("名称", name, { name = it })
        room.roomWorkspace?.let { rw ->
            Text("群默认工作区（自动分配）", style = MaterialTheme.typography.titleMedium)
            Text(rw.path, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
            Text("存放本群 Summon 协作文档（docs/）、参考资料（refs/）与临时产出（artifacts/），自动向 Pi 与工作引擎挂载开放。", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
        }
        if (room.isGroup) {
            Text("附属项目工作区（代码/工程目录，可多选）", style = MaterialTheme.typography.titleMedium)
            if (!workspacesLoaded) {
                Text("正在加载工作区列表…", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
            } else if (selectableWorkspaces.isEmpty()) {
                Text("暂无可选宿主机目录，可先在工作区设置中添加项目目录。", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
            } else {
                selectableWorkspaces.forEach { ws ->
                    val wsId = ws["id"].string.orEmpty()
                    val wsName = ws["name"].string?.takeIf { it.isNotBlank() } ?: wsId
                    val wsPath = ws["path"].string.orEmpty()
                    val checked = wsId in attachedWorkspaceIds
                    Row(
                        Modifier.fillMaxWidth().clickable {
                            attachedWorkspaceIds = if (checked) attachedWorkspaceIds - wsId else attachedWorkspaceIds + wsId
                        },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(checked = checked, onCheckedChange = {
                            attachedWorkspaceIds = if (it) attachedWorkspaceIds + wsId else attachedWorkspaceIds - wsId
                        })
                        Column(Modifier.weight(1f)) {
                            Text(wsName, style = MaterialTheme.typography.bodyMedium)
                            if (wsPath.isNotEmpty()) {
                                Text(wsPath, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                            }
                        }
                    }
                }
            }
        }
        Text("主动探索与提醒策略", style = MaterialTheme.typography.titleMedium)
        val policyOptions = listOf(
            "important_only" to "重要变化（默认）",
            "ambient" to "自然间隙提醒",
            "off" to "关闭探索与提醒",
        )
        policyOptions.forEach { (value, label) ->
            Row(
                Modifier.fillMaxWidth().clickable { initiativePolicy = value },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = initiativePolicy == value, onClick = { initiativePolicy = value })
                Text(label)
            }
        }
        Text("界面展示方式", style = MaterialTheme.typography.titleMedium)
        val presentationOptions = listOf(
            "work" to "工作模式（保留任务栏）",
            "companion" to "随身陪伴（折叠任务栏）",
        )
        presentationOptions.forEach { (value, label) ->
            Row(
                Modifier.fillMaxWidth().clickable { roomPresentation = value },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = roomPresentation == value, onClick = { roomPresentation = value })
                Text(label)
            }
        }
        Text("成员", style = MaterialTheme.typography.titleMedium)
        store.bots.forEach { bot ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = bot.id in members, onCheckedChange = { members = if (it) members + bot.id else members - bot.id })
                MemberAvatar(bot, 30.dp)
                Spacer(Modifier.width(10.dp))
                Text(bot.name)
            }
        }
        Button(enabled = !busy && store.protocolReady, onClick = {
            busy = true; error = null
            scope.launch {
                val orderedAttached = if (room.isGroup && workspacesLoaded) {
                    selectableWorkspaces.mapNotNull { it["id"].string }.filter { it in attachedWorkspaceIds }
                } else null
                try {
                    store.updateRoom(room, name, members.sorted(), initiativePolicy, roomPresentation, orderedAttached)
                    onBack()
                }
                catch (failure: Exception) { error = failure.localizedMessage }
                finally { busy = false }
            }
        }) { Text("保存") }
        error?.let { SummonError(it) }
    }
}

@Composable
internal fun SummonDetailsPage(title: String, onBack: () -> Unit, embedded: Boolean = false, contents: @Composable () -> Unit) {
    BackHandler(onBack = onBack)
    Column(
        if (embedded) Modifier.fillMaxWidth().navigationBarsPadding()
        else Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding(),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Text("返回") }
            Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(horizontal = 10.dp))
        }
        Column(
            (if (embedded) Modifier.fillMaxWidth() else Modifier.fillMaxSize())
                .verticalScroll(rememberScrollState()).padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            contents()
        }
    }
}

@Composable
internal fun SummonTextField(label: String, text: String, update: (String) -> Unit, multiline: Boolean = false, enabled: Boolean = true) {
    OutlinedTextField(text, update, label = { Text(label) }, modifier = Modifier.fillMaxWidth(),
        singleLine = !multiline, minLines = if (multiline) 3 else 1, enabled = enabled)
}

@Composable
internal fun SummonError(error: String) {
    Text(error, color = LocalSummonPalette.current.warn, style = MaterialTheme.typography.bodySmall)
}
