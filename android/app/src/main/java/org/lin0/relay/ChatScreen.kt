package org.lin0.relay

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

// A room switch clears its dialogs and transient actions. The viewport and picker
// menu keep their original screen lifetime, independent of the selected room.
internal class ChatRoomUi {
    var hubFilter by mutableStateOf("all")
    var hubFilterMenu by mutableStateOf(false)
    var staging by mutableStateOf(false)
    var localError by mutableStateOf<String?>(null)
    var showDetails by mutableStateOf(false)
    var activeExecutionRef by mutableStateOf<SummonReference?>(null)
    var executionsExpanded by mutableStateOf(false)
    var activityTickerIndex by mutableIntStateOf(0)
    var lastWorkingTickerItem by mutableStateOf<ActiveBotStatus?>(null)
    var showReferences by mutableStateOf(false)
    var sentRevision by mutableIntStateOf(0)
    var confirmStopRoom by mutableStateOf(false)
    var stopRoomPauseWakeups by mutableStateOf(true)
    var confirmStopTask by mutableStateOf<SummonRoomTask?>(null)
    var collapsedPromptDockKeys by mutableStateOf(setOf<String>())
}

internal class ChatViewport {
    var attachMenu by mutableStateOf(false)
    var nearBottom by mutableStateOf(true)
    var composerHeightPx by mutableIntStateOf(0)
}

internal class ChatRoomContext(
    val store: SummonStore,
    val roomID: String,
    val room: SummonRoom?,
    val scope: CoroutineScope,
    val palette: SummonPalette,
    val ui: ChatRoomUi,
    val viewport: ChatViewport,
) {
    val isHub = room?.isHub == true
    val roomBots = room?.members?.mapNotNull { store.bot(it) }.orEmpty()
    val directBot = room?.takeIf { !it.isGroup }?.members?.firstNotNullOfOrNull { store.bot(it) }
    val title = room?.name ?: "聊天"
    val messages = store.messagesForRoom(roomID)
    val roomWorkState = if (room?.isCompanion == true) null else store.workStateForRoom(roomID)
    val roomTasks = if (room?.isCompanion == true) emptyList() else store.tasksForRoom(roomID)
    fun workMotion(botId: String): String = store.botMotion(botId, roomID)
}

@Composable
fun ChatScreen(
    store: SummonStore,
    roomID: String,
    onBack: () -> Unit,
    onOpenModels: () -> Unit = {},
    onJumpRoom: ((String) -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val room = store.room(roomID)
    val lastDetached = store.lastFocusDetached
    LaunchedEffect(lastDetached, roomID) {
        if (room?.isHub != true || lastDetached == null || onJumpRoom == null) return@LaunchedEffect
        val targetId = lastDetached["target_room_id"].string?.takeIf { it.isNotBlank() } ?: return@LaunchedEffect
        if (!store.handledFocusDetachIds.add(targetId)) return@LaunchedEffect
        val triggerId = lastDetached["trigger_message_id"].string?.takeIf { it.isNotBlank() }
        val foldedIds = lastDetached["folded_message_ids"].array?.mapNotNull { it.string?.takeIf(String::isNotBlank) }?.toSet().orEmpty()
        if (triggerId == null && foldedIds.isEmpty()) return@LaunchedEffect
        fun hubComposerClean(): Boolean {
            val sendingOrPending = store.sendingRoomIDs.contains(roomID) || store.pendingMessages.any { it.roomID == roomID }
            return !sendingOrPending
                && store.draft(roomID).isBlank()
                && store.draftAttachments[roomID].isNullOrEmpty()
                && store.draftReplies[roomID].isNullOrBlank()
                && store.draftReferences[roomID].isNullOrEmpty()
        }
        if (!hubComposerClean()) return@LaunchedEffect
        val currentMsgs = store.messagesForRoom(roomID)
        val triggerMsg = triggerId?.let { tid -> currentMsgs.firstOrNull { it.id == tid } }
        val signpostMsg = currentMsgs.firstOrNull { it.card?.get("kind")?.string == "focus_handoff" && it.card["target_room_id"].string == targetId }
        val triggerCreatedAt = lastDetached["trigger_created_at"].string?.takeIf { it.isNotBlank() }
            ?: signpostMsg?.card?.get("trigger_created_at")?.string?.takeIf { it.isNotBlank() }
            ?: triggerMsg?.createdAt?.takeIf { it.isNotBlank() }
            ?: currentMsgs.lastOrNull { it.id in foldedIds }?.createdAt?.takeIf { it.isNotBlank() }
        fun isRemainingOwn(m: SummonMessage): Boolean =
            m.isOwn && m.foldedIntoRoomId.isNullOrBlank() && m.id !in foldedIds && m.id != triggerId
        val hasNewerOwn = when {
            triggerId != null && currentMsgs.any { it.id == triggerId } -> {
                val idx = currentMsgs.indexOfFirst { it.id == triggerId }
                currentMsgs.drop(idx + 1).any(::isRemainingOwn)
            }
            triggerCreatedAt != null -> currentMsgs.any { isRemainingOwn(it) && (it.createdAt ?: "") > triggerCreatedAt }
            signpostMsg != null -> {
                val spIdx = currentMsgs.indexOf(signpostMsg)
                if (spIdx >= 0) currentMsgs.drop(spIdx + 1).any(::isRemainingOwn) else true
            }
            else -> true
        }
        if (hasNewerOwn) return@LaunchedEffect
        if (store.room(targetId) == null) {
            store.refresh(includeRemote = false)
        }
        if (store.room(targetId) != null && hubComposerClean()) {
            store.lastFocusDetached = null
            onJumpRoom(targetId)
        }
    }
    val ui = remember(roomID) { ChatRoomUi() }
    val viewport = remember { ChatViewport() }
    val chat = ChatRoomContext(store, roomID, room, scope, palette, ui, viewport)
    val timeline = chat.rememberTimeline(ui.hubFilter)
    val activity = chat.rememberActivity()
    val draft = chat.readDraft()
    val ticker = chat.rememberTicker(activity)
    val editor = chat.rememberMentionEditor(draft.text)
    val listState = rememberLazyListState()
    val dragging by listState.interactionSource.collectIsDraggedAsState()
    val roomWorkState = chat.roomWorkState
    LaunchedEffect(roomWorkState?.summary?.visible) {
        if (roomWorkState?.summary?.visible == false) ui.executionsExpanded = false
    }
    val prompts = chat.rememberPrompts(timeline.visibleMessages, activity.pendingInputExecutions)
    val pickers = chat.rememberPickers()
    chat.ObserveTimeline(listState, dragging, timeline.visibleMessages)

    val density = LocalDensity.current
    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val topBarClearance = statusBarTop + 62.dp
    val bottomClearance = with(density) { viewport.composerHeightPx.toDp() }.coerceAtLeast(86.dp) + 12.dp

    Box(Modifier.fillMaxSize().background(palette.background).imePadding()) {
        chat.Stream(timeline, listState, topBarClearance, bottomClearance, onJumpRoom)
        ChatHeader(chat, topBarClearance, activity.workingBotIDs, onBack)
        Column(
            Modifier.fillMaxWidth().align(Alignment.BottomCenter),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            chat.ScrollToBottom(listState)
            chat.ChatDock(
                timeline.visibleMessages, listState, activity, ticker, prompts, draft, editor, pickers, onOpenModels,
            )
        }
    }
    chat.ChatDialogs(draft.references)
}

@Composable
private fun ChatRoomContext.ScrollToBottom(listState: LazyListState) {
    AnimatedVisibility(
        visible = !viewport.nearBottom && messages.isNotEmpty(),
        enter = fadeIn(),
        exit = fadeOut(),
    ) {
        Surface(
            shape = CircleShape,
            color = palette.glassPill,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            shadowElevation = 2.dp,
            modifier = Modifier.padding(bottom = 8.dp).size(38.dp).clip(CircleShape).clickable {
                viewport.nearBottom = true
                scope.launch { listState.animateScrollToItem((listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)) }
            },
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(Icons.Filled.ExpandMore, "回到最新消息", tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(22.dp))
            }
        }
    }
}

@Composable
private fun BoxScope.ChatHeader(chat: ChatRoomContext, topBarClearance: Dp, workingBotIDs: Set<String>, onBack: () -> Unit) {
    with(chat) {
        Box(
            Modifier
                .fillMaxWidth()
                .height(topBarClearance + 18.dp)
                .align(Alignment.TopCenter)
                .background(
                    Brush.verticalGradient(
                        0f to palette.background.copy(alpha = 0.92f),
                        0.55f to palette.background.copy(alpha = 0.58f),
                        1f to Color.Transparent,
                    )
                ),
        )
        Box(
            Modifier
                .fillMaxWidth()
                .align(Alignment.TopCenter)
                .statusBarsPadding()
                .padding(horizontal = 14.dp, vertical = 8.dp),
        ) {
            Surface(
                shape = CircleShape,
                color = palette.glassPill,
                border = BorderStroke(0.8.dp, palette.bubbleStroke),
                shadowElevation = 2.dp,
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .size(40.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onBack),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        Icons.AutoMirrored.Filled.ArrowBack,
                        "返回",
                        tint = MaterialTheme.colorScheme.onBackground,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
            Surface(
                shape = CircleShape,
                color = palette.glassPill,
                border = BorderStroke(0.8.dp, palette.bubbleStroke),
                shadowElevation = 2.dp,
                modifier = Modifier
                    .align(Alignment.Center)
                    .clip(CircleShape)
                    .clickable { ui.showDetails = true },
            ) {
                Row(
                    Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    if (directBot != null) {
                        MemberAvatar(directBot, 24.dp, motion = workMotion(directBot.id), animated = true)
                    } else if (room != null) {
                        RoomAvatar(room, store.bots, 24.dp, showOutline = false, workingBotIDs = workingBotIDs, animated = !room.isArchived)
                    }
                    Column(horizontalAlignment = Alignment.Start) {
                        Text(
                            title,
                            style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 190.dp),
                        )
                        if (room?.isFocus == true && !room.isArchived) {
                            Text(
                                "轻量关注",
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textTertiary,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
            if (isHub) HubFilter(ui, palette)
        }
    }
}

@Composable
private fun BoxScope.HubFilter(ui: ChatRoomUi, palette: SummonPalette) {
    val filterLabel = when (ui.hubFilter) {
        "question" -> "待处理"
        "idea" -> "建议"
        "relay" -> "通知"
        "reminder" -> "提醒"
        else -> "全部"
    }
    Box(Modifier.align(Alignment.CenterEnd)) {
        Surface(
            shape = CircleShape,
            color = palette.glassPill,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            shadowElevation = 2.dp,
            modifier = Modifier.clip(CircleShape).clickable { ui.hubFilterMenu = true },
        ) {
            Row(
                Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Text(filterLabel, style = MaterialTheme.typography.labelMedium)
                Icon(Icons.Filled.ExpandMore, "筛选", modifier = Modifier.size(15.dp))
            }
        }
        DropdownMenu(ui.hubFilterMenu, { ui.hubFilterMenu = false }) {
            listOf("all" to "全部", "question" to "待处理", "idea" to "建议", "relay" to "通知", "reminder" to "提醒").forEach { (key, label) ->
                DropdownMenuItem(
                    text = { Text(label) },
                    trailingIcon = if (ui.hubFilter == key) ({ Icon(Icons.Filled.Check, null, modifier = Modifier.size(16.dp)) }) else null,
                    onClick = { ui.hubFilter = key; ui.hubFilterMenu = false },
                )
            }
        }
    }
}

@Composable
private fun ChatRoomContext.ChatDialogs(references: List<SummonReference>) {
    if (ui.showDetails) {
        BackHandler { ui.showDetails = false }
        Surface(Modifier.fillMaxSize(), color = palette.background) {
            RoomDetailsScreen(store, roomID) { ui.showDetails = false }
        }
    }
    ui.activeExecutionRef?.let { ref ->
        SummonReferenceDialog(store, ref) { ui.activeExecutionRef = null }
    }
    if (ui.showReferences) SummonReferencePicker(store, roomID, onSelect = { ref ->
        if (ref !in references) store.setDraftReferences(references + ref, roomID)
        ui.showReferences = false
    }, onDismiss = { ui.showReferences = false })
    if (ui.confirmStopRoom) StopRoomDialog()
    ui.confirmStopTask?.let { taskToStop ->
        val isIdleWaiting = isAndroidIdleWaitingTask(taskToStop)
        AlertDialog(
            onDismissRequest = { ui.confirmStopTask = null },
            title = { Text(if (isIdleWaiting) "关闭此项任务？" else "取消此项任务？") },
            text = {
                Text(
                    if (isIdleWaiting) "将从任务面板移除搁置任务「${taskToStop.title}」，不影响群内其他对话。"
                    else "将取消「${taskToStop.title}」并立即结束关联的工作进程。"
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val target = taskToStop
                    ui.confirmStopTask = null
                    scope.launch {
                        runCatching { store.stopRoomTask(roomID, target.id) }
                            .onFailure { ui.localError = it.localizedMessage }
                    }
                }) { Text(if (isIdleWaiting) "关闭" else "取消此项", color = Color(0xFFE53935)) }
            },
            dismissButton = {
                TextButton(onClick = { ui.confirmStopTask = null }) { Text("返回") }
            },
        )
    }
}

@Composable
private fun ChatRoomContext.StopRoomDialog() {
    val hasWakeups = roomWorkState?.activeWakeups?.isNotEmpty() == true
    AlertDialog(
        onDismissRequest = { ui.confirmStopRoom = false },
        title = { Text("停止本群全部工作？") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("在途任务和工作进程会立即结束。")
                if (hasWakeups) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { ui.stopRoomPauseWakeups = !ui.stopRoomPauseWakeups }
                            .padding(vertical = 2.dp),
                    ) {
                        Checkbox(
                            checked = ui.stopRoomPauseWakeups,
                            onCheckedChange = { ui.stopRoomPauseWakeups = it },
                        )
                        Text("同时暂停本群定时提醒", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val pause = if (hasWakeups) ui.stopRoomPauseWakeups else true
                ui.confirmStopRoom = false
                ui.executionsExpanded = false
                scope.launch {
                    runCatching { store.stopRoom(roomID, pauseWakeups = pause) }
                        .onFailure { ui.localError = it.localizedMessage }
                }
            }) { Text("停止全部", color = Color(0xFFE53935)) }
        },
        dismissButton = {
            TextButton(onClick = { ui.confirmStopRoom = false }) { Text("取消") }
        },
    )
}
