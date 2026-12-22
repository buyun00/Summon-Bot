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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal class RoomDetailsForm {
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

internal class RoomDetailsContext(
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
