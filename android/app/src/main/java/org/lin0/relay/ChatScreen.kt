package org.lin0.relay

import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Reply
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AlternateEmail
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

private data class ActiveBotStatus(
    val key: String,
    val bot: SummonBot?,
    val name: String,
    val status: String,
    val ref: SummonReference?,
)

private val LIVE_EXECUTION_STATUSES = setOf("opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input", "cooling_down")

private fun formatLiveProgress(raw: String?): String {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty()) return "正在处理中"
    if (trimmed.startsWith("正在") || trimmed.startsWith("等待") || trimmed.startsWith("准备") || trimmed.startsWith("已")) {
        return trimmed
    }
    val sep = if (trimmed.first().code in 48..57 || trimmed.first().code in 65..90 || trimmed.first().code in 97..122) " " else ""
    return "正在$sep$trimmed"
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
    val isHub = room?.isHub == true
    var hubFilter by remember(roomID) { mutableStateOf("all") }
    var hubFilterMenu by remember(roomID) { mutableStateOf(false) }
    val roomBots = room?.members?.mapNotNull { store.bot(it) }.orEmpty()
    val directBot = room?.takeIf { !it.isGroup }?.members?.firstNotNullOfOrNull { store.bot(it) }
    val title = room?.name ?: "聊天"
    val messages = store.messagesForRoom(roomID)
    val roomTasks = if (room?.isCompanion == true) emptyList() else store.tasksForRoom(roomID)
    val handoffsByTask = remember(roomTasks, messages) {
        buildMap<String, List<SummonTaskHandoff>> {
            for (task in roomTasks) {
                if (task.handoffs.isNotEmpty()) put(task.id, task.handoffs)
            }
            for (m in messages) {
                val tid = m.taskId
                val det = m.trimmedDetails
                if (m.isInternalOnly && !tid.isNullOrBlank() && det != null) {
                    val existing = this[tid].orEmpty()
                    if (existing.none { it.id == m.id }) {
                        put(tid, existing + SummonTaskHandoff(id = m.id, senderId = m.senderId, details = det, createdAt = m.createdAt))
                    }
                }
            }
        }
    }
    val hubLiveQuestions = remember(isHub, store.rooms) {
        if (!isHub) emptyList()
        else store.rooms.filter { !it.isArchived && !it.isHub }.flatMap { r ->
            val list = r.pendingPrompts.ifEmpty { listOfNotNull(r.pendingPrompt) }
            list.map { p -> r to p }
        }
    }
    val hubLiveIdeas = remember(isHub, store.openIdeas) {
        if (!isHub) emptyList() else store.openIdeas
    }
    val showHubLiveQuestions = isHub && (hubFilter == "all" || hubFilter == "question") && hubLiveQuestions.isNotEmpty()
    val showHubLiveIdeas = isHub && (hubFilter == "all" || hubFilter == "idea") && hubLiveIdeas.isNotEmpty()
    val visibleMessages = remember(messages, isHub, hubFilter) {
        messages.filter { msg ->
            if (msg.isInternalOnly) false
            else if (isHub && isLegacySupersededHubCard(msg)) false
            else if (isHub && hubFilter != "all") {
                if (hubFilter == "question" || hubFilter == "idea") false
                else msg.card?.get("kind")?.string == hubFilter
            }
            else true
        }
    }
    val lastBotMsgIdByTask = remember(visibleMessages) {
        buildMap<String, String> {
            for (m in visibleMessages) {
                val tid = m.taskId
                if (!tid.isNullOrBlank() && !m.isOwn) put(tid, m.id)
            }
        }
    }
    val roomExecutions = store.executionsForRoom(roomID)
    val roomActivities = store.activitiesForRoom(roomID)
    val optimisticWork = store.optimisticWorkForRoom(roomID)
    val workingBotIDs = if (store.isRoomOpen(roomID)) store.workingBotIDsForRoom(roomID) else null
    fun workMotion(botId: String): String? = workingBotIDs?.let { if (botId in it) "work" else "idle" }
    var selectedTaskId by remember(roomID) { mutableStateOf<String?>(null) }
    val selectedTask = remember(roomTasks, selectedTaskId) {
        roomTasks.firstOrNull { it.id == selectedTaskId } ?: roomTasks.firstOrNull()
    }
    LaunchedEffect(roomTasks.map { it.id }) {
        if (roomTasks.isEmpty()) selectedTaskId = null
        else if (selectedTaskId == null || roomTasks.none { it.id == selectedTaskId }) selectedTaskId = roomTasks.first().id
    }
    val activeBotItems = remember(roomActivities, roomExecutions, store.bots, room?.members, room?.autoTitlePending, optimisticWork) {
        val seen = mutableSetOf<String>()
        val items = mutableListOf<ActiveBotStatus>()
        for (activity in roomActivities) {
            val bot = store.bot(activity.botId)
            if (bot?.isPaused == true) continue
            if (!seen.add(activity.botId)) continue
            val name = bot?.name ?: store.name(activity.botId)
            items += ActiveBotStatus(activity.botId, bot, name, activity.text.ifBlank { "正在处理中" }, activity.executionRef)
        }
        for (exec in store.activeExecutionsForRoom(roomID)) {
            val botId = exec["execution_actor"]["id"].string ?: exec["bot_id"].string.orEmpty()
            val bot = botId.takeIf { it.isNotEmpty() }?.let { store.bot(it) }
            if (bot?.isPaused == true) continue
            val ref = SummonReference.parse(exec["execution_ref"])
            val key = botId.ifEmpty { ref?.id ?: exec.pretty }
            if (!seen.add(key)) continue
            val name = bot?.name ?: if (botId.isEmpty()) "执行会话" else store.name(botId)
            val rawStatus = exec["status"].stringValue
            val status = when (rawStatus) {
                "needs_input", "awaiting_input" -> {
                    val waiting = exec["waiting_summary"].string?.trim().orEmpty()
                    if (waiting.isEmpty()) "等待你的输入" else "等待输入：$waiting"
                }
                "cooling_down" -> exec["live_progress"].string?.takeIf { it.isNotBlank() } ?: "引擎额度冷却中，自动恢复"
                else -> formatLiveProgress(exec["live_progress"].string ?: exec["work_summary"].string)
            }
            items += ActiveBotStatus(key, bot, name, status, ref)
        }
        if (items.isEmpty() && optimisticWork != null) {
            val bot = store.bot(optimisticWork.botId)
            val name = bot?.name ?: store.name(optimisticWork.botId)
            val status = if (room?.autoTitlePending == true) "等待 Bot 命名群聊" else "等待 Bot 响应"
            items += ActiveBotStatus(optimisticWork.botId, bot, name, status, null)
        }
        items
    }
    val pendingInputExecutions = roomExecutions.filter { it["status"].stringValue in setOf("needs_input", "awaiting_input") }
    val composerAccent = remember(directBot, roomBots) {
        val bot = directBot ?: roomBots.firstOrNull()
        summonColor(bot?.resolvedAvatar?.color ?: SummonAvatar().color)
    }
    val text = store.draft(roomID)
    val attachments = store.draftAttachments[roomID].orEmpty()
    val mentions = store.draftMentions[roomID].orEmpty()
    val references = store.draftReferences[roomID].orEmpty()
    val replyID = store.draftReplies[roomID]
    val draftTaskId = store.draftTaskIds[roomID]
    val draftTaskTitle = store.draftTaskTitles[roomID]
    var staging by remember(roomID) { mutableStateOf(false) }
    var localError by remember(roomID) { mutableStateOf<String?>(null) }
    var showDetails by remember(roomID) { mutableStateOf(false) }
    var activeExecutionRef by remember(roomID) { mutableStateOf<SummonReference?>(null) }
    var executionsExpanded by remember(roomID) { mutableStateOf(false) }
    var drawerShowsExecutions by remember(roomID) { mutableStateOf(false) }
    var recentExecutions by remember(roomID) { mutableStateOf<List<SummonJson>>(emptyList()) }
    var activityTickerIndex by remember(roomID) { mutableIntStateOf(0) }
    var lastWorkingTickerItem by remember(roomID) { mutableStateOf<ActiveBotStatus?>(null) }
    val safeActivityIndex = if (activeBotItems.isEmpty()) 0 else activityTickerIndex % activeBotItems.size
    val nextTickerItem = activeBotItems.getOrNull(safeActivityIndex).takeIf { roomTasks.isEmpty() && workingBotIDs != null }
    val nextWorkingTickerItem = nextTickerItem?.takeIf { workingBotIDs?.contains(it.key) == true }
    val latestWorkingTickerItem by rememberUpdatedState(nextWorkingTickerItem)
    val finishingCandidate = lastWorkingTickerItem?.takeIf {
        roomTasks.isEmpty() && workingBotIDs?.contains(it.key) == false && it.bot != null
    }
    val avatarContext = LocalContext.current
    val tickerMotionEnabled = workingBotIDs != null && paperAnimationEnabled()
    val tickerCompletionDuration = if (tickerMotionEnabled) {
        finishingCandidate?.bot?.let { PaperLibrary.completionDuration(avatarContext, it.resolvedAvatar.shape) }
    } else null
    val completingTickerItem = finishingCandidate?.takeIf { tickerCompletionDuration != null }
    val displayedTickerItem = completingTickerItem ?: nextTickerItem
    SideEffect {
        if (completingTickerItem == null) lastWorkingTickerItem = nextWorkingTickerItem
    }
    LaunchedEffect(completingTickerItem?.key, tickerCompletionDuration) {
        if (tickerCompletionDuration == null) return@LaunchedEffect
        delay((tickerCompletionDuration * 1000).toLong())
        lastWorkingTickerItem = latestWorkingTickerItem
    }
    var showReferences by remember(roomID) { mutableStateOf(false) }
    var attachMenu by remember { mutableStateOf(false) }
    var targetMenu by remember { mutableStateOf(false) }
    var nearBottom by remember { mutableStateOf(true) }
    val listState = rememberLazyListState()
    val dragging by listState.interactionSource.collectIsDraggedAsState()
    var sentRevision by remember(roomID) { mutableIntStateOf(0) }
    var confirmStopRoom by remember(roomID) { mutableStateOf(false) }
    var confirmStopTask by remember(roomID) { mutableStateOf<SummonRoomTask?>(null) }
    var collapsedPromptDockKeys by remember(roomID) { mutableStateOf(setOf<String>()) }

    val unansweredStructuredPrompts = remember(messages, visibleMessages, room?.isArchived) {
        if (room?.isArchived == true) emptyList()
        else {
            val answeredIds = buildSet {
                for (m in store.messagesForRoom(roomID, includePending = false)) {
                    if (m.promptAnswer != null) add(m.id)
                    m.promptResponse?.get("prompt_message_id")?.string?.takeIf { it.isNotBlank() }?.let(::add)
                }
            }
            visibleMessages.asReversed().filter { m ->
                !m.isOwn && m.senderId != "system" &&
                    m.prompt?.get("questions")?.array?.isNotEmpty() == true &&
                    m.id !in answeredIds
            }.sortedBy { m ->
                val kind = m.prompt?.get("kind")?.string ?: "question"
                if (kind in setOf("confirm", "permission", "secret")) 0 else 1
            }
        }
    }
    val unansweredOpenReply = room?.takeUnless { it.isArchived }?.pendingPrompt?.takeIf { it.kind == "reply" }
    val waitingUserTask = remember(roomTasks, room?.isArchived) {
        if (room?.isArchived == true) null
        else roomTasks.firstOrNull { t ->
            t.isWaiting && t.userRepliedAt.isNullOrBlank() && t.effectiveRuntimeStatus == null && (
                t.status == "awaiting_user" ||
                    t.hasPrompt ||
                    t.steps.any { it.status == "awaiting_user" } ||
                    Regex("(用户|拍板|确认|回复|回答|选择|授权|审批|点头|等你|待你|决定|意见)")
                        .containsMatchIn("${t.statusLabel.orEmpty()} ${t.waitingReason.orEmpty()}")
                )
        }
    }
    val isAwaitingReply = unansweredStructuredPrompts.isEmpty() && pendingInputExecutions.isEmpty() &&
        (unansweredOpenReply != null || waitingUserTask != null)
    val hasWaitingTaskDismiss = selectedTask != null && selectedTask.isWaiting &&
        selectedTask.userRepliedAt.isNullOrBlank() && selectedTask.effectiveRuntimeStatus == null && !selectedTask.hasPrompt

    fun stage(uris: List<Uri>) {
        if (staging || uris.isEmpty()) return
        staging = true
        localError = null
        val settings = store.settings
        scope.launch {
            try {
                for (uri in uris) {
                    val current = store.draftAttachments[roomID].orEmpty()
                    if (current.size >= 8) { localError = "每条消息最多添加 8 个附件。"; break }
                    val file = store.stageAttachment(uri)
                    if (settings.baseURL != store.settings.baseURL || settings.activeNodeID != store.activeNodeID) {
                        store.discardStagedAttachment(file)
                        break
                    }
                    store.setDraftAttachments(store.draftAttachments[roomID].orEmpty() + file, roomID)
                }
            } catch (error: kotlinx.coroutines.CancellationException) { throw error }
            catch (error: Exception) { localError = error.localizedMessage }
            finally { staging = false }
        }
    }

    val photos = rememberPhotoPicker { uri -> stage(listOf(uri)) }
    val files = androidx.activity.compose.rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments(), ::stage)

    LaunchedEffect(roomID) { store.selectRoom(roomID) }
    DisposableEffect(roomID) {
        onDispose { store.deactivateRoom(roomID) }
    }
    LaunchedEffect(visibleMessages.lastOrNull()?.stableListID, sentRevision) {
        val last = listState.layoutInfo.totalItemsCount - 1
        if (nearBottom && last >= 0) listState.animateScrollToItem(last)
    }
    LaunchedEffect(dragging, listState.canScrollForward) {
        if (dragging || !listState.canScrollForward) nearBottom = !listState.canScrollForward
    }
    LaunchedEffect(roomID) {
        snapshotFlow { listState.layoutInfo.let { Triple(it.viewportEndOffset, it.totalItemsCount, it.visibleItemsInfo.lastOrNull()?.size) } }
            .distinctUntilChanged().collect {
                if (nearBottom && !listState.isScrollInProgress && listState.layoutInfo.totalItemsCount > 0) {
                    listState.scrollToItem(listState.layoutInfo.totalItemsCount - 1)
                }
            }
    }

    val density = LocalDensity.current
    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    var composerHeightPx by remember { mutableIntStateOf(0) }
    val topBarClearance = statusBarTop + 62.dp
    val bottomClearance = with(density) { composerHeightPx.toDp() }.coerceAtLeast(86.dp) + 12.dp

    Box(Modifier.fillMaxSize().background(palette.background).imePadding()) {
        // Layer 1: Full-bleed chat stream with soft progressive fade at top & bottom edges
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
                .drawWithContent {
                    drawContent()
                    val topFadePx = (topBarClearance + 22.dp).toPx().coerceAtMost(size.height * 0.35f)
                    if (topFadePx > 1f) {
                        drawRect(
                            brush = Brush.verticalGradient(
                                0f to Color.Transparent,
                                0.55f to Color.Black.copy(alpha = 0.28f),
                                1f to Color.Black,
                                startY = 0f,
                                endY = topFadePx,
                            ),
                            size = androidx.compose.ui.geometry.Size(size.width, topFadePx),
                            blendMode = BlendMode.DstIn,
                        )
                    }
                    val bottomFadePx = (bottomClearance + 26.dp).toPx().coerceAtMost(size.height * 0.42f)
                    if (bottomFadePx > 1f) {
                        val startY = (size.height - bottomFadePx).coerceAtLeast(0f)
                        drawRect(
                            brush = Brush.verticalGradient(
                                0f to Color.Black,
                                0.38f to Color.Black.copy(alpha = 0.35f),
                                0.72f to Color.Black.copy(alpha = 0.08f),
                                1f to Color.Transparent,
                                startY = startY,
                                endY = size.height,
                            ),
                            topLeft = androidx.compose.ui.geometry.Offset(0f, startY),
                            size = androidx.compose.ui.geometry.Size(size.width, size.height - startY),
                            blendMode = BlendMode.DstIn,
                        )
                    }
                },
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topBarClearance + 8.dp, bottom = bottomClearance),
        ) {
            if (visibleMessages.isEmpty() && !showHubLiveQuestions && !showHubLiveIdeas && !store.isLoading) {
                item {
                    if (isHub && hubFilter != "all") {
                        Column(Modifier.padding(top = 70.dp, start = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("当前没有该类型记录", color = palette.textSecondary)
                            OutlinedButton(onClick = { hubFilter = "all" }) { Text("查看全部") }
                        }
                    } else {
                        Text(
                            if (isHub) "Summon\n随手问点什么、搜动态，或说“几天后提醒我…”" else "开始聊天\n发一条消息给 $title。",
                            color = palette.textSecondary,
                            modifier = Modifier.padding(top = 70.dp, start = 4.dp),
                        )
                    }
                }
            }
            if (store.canLoadOlder(roomID)) {
                item {
                    TextButton(onClick = { scope.launch { store.loadRoom(roomID, older = true) } }, enabled = store.protocolReady) {
                        Text("加载更早消息")
                    }
                }
            }
            itemsIndexed(visibleMessages, key = { _, it -> it.stableListID }) { index, message ->
                val previous = if (index > 0) visibleMessages[index - 1] else null
                val currentInstant = parseSummonDate(message.createdAt)
                val prevInstant = parseSummonDate(previous?.createdAt)
                val gapSeconds = if (currentInstant != null && prevInstant != null) currentInstant.epochSecond - prevInstant.epochSecond else null
                val showTimeDivider = index == 0 || (gapSeconds != null && gapSeconds >= 300L)
                val grouped = !showTimeDivider && message.card == null && previous?.card == null && previous?.senderId == message.senderId && (gapSeconds == null || gapSeconds in 0L..120L)
                if (showTimeDivider) {
                    val label = formatSummonDividerTime(message.createdAt)
                    if (label.isNotEmpty()) {
                        Box(
                            Modifier.fillMaxWidth().padding(top = if (index == 0) 4.dp else 18.dp, bottom = 12.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(label, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                        }
                    }
                } else {
                    Spacer(Modifier.height(if (grouped) 6.dp else 14.dp))
                }
                val msgTaskId = message.taskId
                val attachedHandoffs = if (!msgTaskId.isNullOrBlank() && lastBotMsgIdByTask[msgTaskId] == message.id) {
                    handoffsByTask[msgTaskId].orEmpty()
                } else emptyList()
                val card = message.card
                if (card != null) {
                    HubCardRow(
                        store = store,
                        roomID = roomID,
                        message = message,
                        card = card,
                        onReply = { store.setDraftReply(message.id, roomID) },
                        onJumpRoom = onJumpRoom,
                    )
                } else {
                    MessageRow(store, roomID, message, previous?.id, grouped, attachedHandoffs) { store.setDraftReply(message.id, roomID) }
                }
            }
            if (showHubLiveQuestions) {
                items(hubLiveQuestions, key = { (r, p) -> "hub-q:${r.id}:${p.messageId}" }) { (sourceRoom, pending) ->
                    Spacer(Modifier.height(14.dp))
                    HubQuestionBubbleRow(
                        store = store,
                        sourceRoom = sourceRoom,
                        pending = pending,
                        onJumpRoom = onJumpRoom,
                    )
                }
            }
            if (showHubLiveIdeas) {
                items(hubLiveIdeas, key = { idea -> "hub-idea:${idea["id"].string ?: idea.hashCode()}" }) { idea ->
                    Spacer(Modifier.height(14.dp))
                    HubIdeaBubbleRow(
                        store = store,
                        idea = idea,
                        onJumpRoom = onJumpRoom,
                    )
                }
            }
        }

        // Layer 2: Soft top backdrop gradient + compact floating header capsule (no big bar, no top-right button)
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
                    .clickable { showDetails = true },
            ) {
                Row(
                    Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    if (directBot != null) {
                        MemberAvatar(directBot, 24.dp, motion = workMotion(directBot.id))
                    } else if (room != null) {
                        RoomAvatar(room, store.bots, 24.dp, showOutline = false, workingBotIDs = workingBotIDs)
                    }
                    Text(
                        title,
                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 190.dp),
                    )
                }
            }
            if (isHub) {
                val filterLabel = when (hubFilter) {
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
                        modifier = Modifier.clip(CircleShape).clickable { hubFilterMenu = true },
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
                    DropdownMenu(hubFilterMenu, { hubFilterMenu = false }) {
                        listOf("all" to "全部", "question" to "待处理", "idea" to "建议", "relay" to "通知", "reminder" to "提醒").forEach { (key, label) ->
                            DropdownMenuItem(
                                text = { Text(label) },
                                trailingIcon = if (hubFilter == key) ({ Icon(Icons.Filled.Check, null, modifier = Modifier.size(16.dp)) }) else null,
                                onClick = { hubFilter = key; hubFilterMenu = false },
                            )
                        }
                    }
                }
            }
        }

        // Layer 3: Soft bottom backdrop fade + centered scroll-to-bottom button + rock-steady glass pill composer
        Column(
            Modifier
                .fillMaxWidth()
                .align(Alignment.BottomCenter),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            AnimatedVisibility(
                visible = !nearBottom && messages.isNotEmpty(),
                enter = fadeIn(),
                exit = fadeOut(),
            ) {
                Surface(
                    shape = CircleShape,
                    color = palette.glassPill,
                    border = BorderStroke(0.8.dp, palette.bubbleStroke),
                    shadowElevation = 2.dp,
                    modifier = Modifier.padding(bottom = 8.dp).size(38.dp).clip(CircleShape).clickable {
                        nearBottom = true
                        scope.launch { listState.animateScrollToItem((listState.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)) }
                    },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.Filled.ExpandMore, "回到最新消息", tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(22.dp))
                    }
                }
            }
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(
                        Brush.verticalGradient(
                            0f to Color.Transparent,
                            0.28f to palette.background.copy(alpha = 0.72f),
                            0.58f to palette.background.copy(alpha = 0.94f),
                            1f to palette.background,
                        )
                    )
                    .onSizeChanged { composerHeightPx = it.height }
                    .navigationBarsPadding()
                    .padding(top = 18.dp, bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
            localError?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp)) }
            store.protocolNotice?.let { notice ->
                Text(notice, color = palette.warn, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp))
            }
            AnimatedVisibility(
                visible = executionsExpanded,
                enter = fadeIn() + slideInVertically { it / 2 },
                exit = fadeOut(),
            ) {
                val sortedExecs = remember(roomExecutions) {
                    roomExecutions.sortedWith(
                        compareBy<SummonJson> { if (it["status"].stringValue in LIVE_EXECUTION_STATUSES) 0 else 1 }
                            .thenByDescending { it["updated_at"].string ?: it["created_at"].string.orEmpty() }
                    )
                }
                val liveExecs = sortedExecs.filter { it["status"].stringValue in LIVE_EXECUTION_STATUSES }
                val visibleExecs = liveExecs + recentExecutions.filter { it["status"].stringValue !in LIVE_EXECUTION_STATUSES }.take(3)
                val liveExecBots = liveExecs.mapNotNull { it["execution_actor"]["id"].string ?: it["bot_id"].string }.toSet()
                val syntheticLive = activeBotItems.filter { it.key !in liveExecBots }
                val activeCount = liveExecs.size + syntheticLive.size
                val totalCount = visibleExecs.size + syntheticLive.size
                if (selectedTask != null && !drawerShowsExecutions) {
                    val task = selectedTask
                    val rtStatus = task.effectiveRuntimeStatus
                    val badgeLabel = when {
                        !task.statusLabel.isNullOrBlank() -> task.statusLabel
                        task.status == "completed" -> "已完成"
                        task.status == "stopped" -> "已停止"
                        task.isWaiting -> "等待中"
                        rtStatus == "cooling_down" -> "冷却中"
                        else -> if (task.stalled) "已暂停" else "进行中"
                    }
                    val badgeColor = when {
                        task.status == "completed" -> palette.ok
                        task.status == "stopped" -> palette.textSecondary
                        task.isWaiting || rtStatus == "cooling_down" || task.stalled -> palette.warn
                        else -> palette.ok
                    }
                    val canStop = task.status == "active" || task.isWaiting
                    val canResume = task.stalled || task.status == "stopped" || task.isWaiting
                    val canClear = task.status == "completed" || task.status == "stopped" || task.isWaiting || task.stalled
                    val coolingExec = liveExecs.firstOrNull { it["status"].stringValue == "cooling_down" }
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = palette.glassPill,
                        border = BorderStroke(0.7.dp, palette.bubbleStroke),
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                    ) {
                        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (roomTasks.size > 1) {
                                Row(
                                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    roomTasks.forEachIndexed { idx, item ->
                                        val isCurrent = item.id == task.id
                                        Surface(
                                            shape = CircleShape,
                                            color = if (isCurrent) palette.ok.copy(alpha = 0.16f) else palette.surface,
                                            border = BorderStroke(0.6.dp, if (isCurrent) palette.ok else palette.bubbleStroke),
                                            modifier = Modifier.clip(CircleShape).clickable { selectedTaskId = item.id },
                                        ) {
                                            Row(
                                                Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            ) {
                                                if (item.observerAlert != null) {
                                                    Box(Modifier.size(6.dp).clip(CircleShape).background(palette.warn))
                                                }
                                                Text(
                                                    "${idx + 1}. ${item.title}",
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = if (isCurrent) palette.ok else palette.textSecondary,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    modifier = Modifier.widthIn(max = 120.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    badgeLabel,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = badgeColor,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(badgeColor.copy(alpha = 0.14f))
                                        .padding(horizontal = 7.dp, vertical = 2.dp),
                                )
                                Text(
                                    task.title,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    "${task.doneCount}/${task.totalCount} 步",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.textSecondary,
                                )
                                Text(
                                    "明细",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.textSecondary,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .clickable { drawerShowsExecutions = true }
                                        .padding(horizontal = 5.dp, vertical = 2.dp),
                                )
                                IconButton(
                                    onClick = { executionsExpanded = false },
                                    modifier = Modifier.size(24.dp),
                                ) {
                                    Icon(Icons.Filled.Close, "收起任务", tint = palette.textSecondary, modifier = Modifier.size(15.dp))
                                }
                            }
                            if (!task.liveSummary.isNullOrBlank()) {
                                Text(
                                    task.liveSummary,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(palette.ok.copy(alpha = 0.08f))
                                        .padding(horizontal = 8.dp, vertical = 5.dp),
                                )
                            }
                            if (task.milestones.isNotEmpty()) {
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    task.milestones.takeLast(3).forEach { m ->
                                        Text(
                                            "• ${m.text}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = palette.textSecondary,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                            task.observerAlert?.let { alert ->
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(palette.warn.copy(alpha = 0.14f))
                                        .padding(horizontal = 8.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.Top,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Icon(Icons.Filled.Warning, null, tint = palette.warn, modifier = Modifier.padding(top = 1.dp).size(14.dp))
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(alert.summary, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = palette.warn)
                                        if (!alert.suggestion.isNullOrBlank()) {
                                            Text(alert.suggestion, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                                        }
                                    }
                                    Text(
                                        "忽略",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = palette.warn,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .clickable {
                                                scope.launch {
                                                    runCatching { store.dismissTaskAlert(roomID, task.id) }
                                                        .onFailure { localError = it.localizedMessage }
                                                }
                                            }
                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                            }
                            if (coolingExec != null || rtStatus == "cooling_down") {
                                Text(
                                    coolingExec?.get("live_progress")?.string?.takeIf { it.isNotBlank() }
                                        ?: task.runtimeReason?.takeIf { it.isNotBlank() }
                                        ?: "引擎额度冷却中，冷却结束后将自动恢复执行。",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.warn,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(palette.warn.copy(alpha = 0.10f))
                                        .padding(horizontal = 8.dp, vertical = 5.dp),
                                )
                            } else if (task.isWaiting && (!task.waitingReason.isNullOrBlank() || !task.statusLabel.isNullOrBlank())) {
                                Text(
                                    task.waitingReason?.takeIf { it.isNotBlank() } ?: task.statusLabel.orEmpty(),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.warn,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(palette.warn.copy(alpha = 0.10f))
                                        .padding(horizontal = 8.dp, vertical = 5.dp),
                                )
                            }
                            if (!task.doneCriteria.isNullOrBlank()) {
                                Text(
                                    "验收：${task.doneCriteria}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.textSecondary,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (task.stalled && !task.stallReason.isNullOrBlank()) {
                                Text(
                                    task.stallReason,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.warn,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(palette.warn.copy(alpha = 0.12f))
                                        .padding(horizontal = 8.dp, vertical = 5.dp),
                                )
                            }
                            Column(
                                Modifier.fillMaxWidth().heightIn(max = 200.dp).verticalScroll(rememberScrollState()),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                task.steps.forEachIndexed { idx, step ->
                                    val ownerId = step.owner
                                    val ownerLabel = when {
                                        ownerId.isNullOrBlank() -> ""
                                        ownerId == "user" -> store.userDisplayName
                                        else -> store.name(ownerId)
                                    }
                                    val ownerBot = ownerId?.takeIf { it != "user" }?.let { store.bot(it) }
                                    val matchedLive = if (step.status == "in_progress") {
                                        activeBotItems.firstOrNull { it.key == ownerId }
                                            ?: if (task.currentStep?.id == step.id) activeBotItems.firstOrNull() else null
                                    } else null
                                    val matchedExec = if (step.status == "in_progress") {
                                        val refId = matchedLive?.ref?.takeIf { it.kind == "session" }?.id
                                        if (refId != null) liveExecs.firstOrNull { it["execution_ref"]["id"].string == refId }
                                        else ownerId?.let { oid -> liveExecs.firstOrNull { (it["execution_actor"]["id"].string ?: it["bot_id"].string) == oid } }
                                    } else null
                                    val liveRef = matchedExec?.let { SummonReference.parse(it["execution_ref"]) } ?: matchedLive?.ref
                                    val liveHint = when {
                                        matchedExec != null -> {
                                            val engine = if (matchedExec["kind"].string == "conversation") "内部对话" else matchedExec["engine"].string ?: "执行"
                                            val progress = matchedExec["live_progress"].string ?: matchedExec["work_summary"].string ?: "执行中"
                                            "$engine · $progress"
                                        }
                                        matchedLive != null -> matchedLive.status
                                        else -> ""
                                    }
                                    Row(
                                        Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.Top,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Box(
                                            Modifier.padding(top = 1.dp).size(18.dp),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            when (step.status) {
                                                "done" -> Box(
                                                    Modifier.size(16.dp).clip(CircleShape).background(palette.ok.copy(alpha = 0.16f)),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(11.dp))
                                                }
                                                "in_progress" -> Box(Modifier.size(9.dp).clip(CircleShape).background(palette.ok))
                                                "waiting", "awaiting_user", "blocked" -> Box(
                                                    Modifier.size(16.dp).clip(CircleShape).background(palette.warn.copy(alpha = 0.16f)),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    Text(if (step.status == "waiting" || step.status == "awaiting_user") "…" else "!", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = palette.warn)
                                                }
                                                "skipped" -> Text("—", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                                                else -> Box(
                                                    Modifier.size(16.dp).clip(CircleShape).background(palette.surface),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    Text("${idx + 1}", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                                                }
                                            }
                                        }
                                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Row(
                                                Modifier.fillMaxWidth(),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Text(
                                                    step.title,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    fontWeight = if (step.status == "in_progress") FontWeight.SemiBold else FontWeight.Normal,
                                                    color = if (step.status == "done" || step.status == "skipped") palette.textSecondary else MaterialTheme.colorScheme.onSurface,
                                                    modifier = Modifier.weight(1f),
                                                )
                                                if (ownerLabel.isNotEmpty()) {
                                                    Row(
                                                        verticalAlignment = Alignment.CenterVertically,
                                                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                                                    ) {
                                                        ownerBot?.let { MemberAvatar(it, 14.dp, motion = "idle") }
                                                        Text(ownerLabel, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1)
                                                    }
                                                }
                                            }
                                            if (!step.note.isNullOrBlank()) {
                                                Text(step.note, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                                            }
                                            if (liveHint.isNotBlank()) {
                                                Row(
                                                    modifier = if (liveRef != null) Modifier.clip(RoundedCornerShape(6.dp)).clickable { activeExecutionRef = liveRef }.padding(vertical = 2.dp) else Modifier.padding(vertical = 2.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                                ) {
                                                    Box(Modifier.size(5.dp).clip(CircleShape).background(palette.ok))
                                                    Text(
                                                        liveHint,
                                                        style = MaterialTheme.typography.labelSmall,
                                                        color = if (liveRef != null) palette.ok else palette.textSecondary,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            if (task.handoffs.isNotEmpty()) {
                                var showTaskHandoffs by remember(task.id) { mutableStateOf(false) }
                                Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    Text(
                                        (if (showTaskHandoffs) "▾ 收起" else "▸ 展开") + "团队交接记录（${task.handoffs.size} 条）",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = palette.textSecondary,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .clickable { showTaskHandoffs = !showTaskHandoffs }
                                            .padding(vertical = 2.dp),
                                    )
                                    if (showTaskHandoffs) {
                                        Column(
                                            Modifier.fillMaxWidth().heightIn(max = 180.dp).verticalScroll(rememberScrollState()),
                                            verticalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            task.handoffs.forEach { handoff ->
                                                Surface(
                                                    shape = RoundedCornerShape(10.dp),
                                                    color = palette.surface,
                                                    border = BorderStroke(0.6.dp, palette.bubbleStroke),
                                                    modifier = Modifier.fillMaxWidth(),
                                                ) {
                                                    Column(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                                        Text(
                                                            handoff.senderName?.takeIf { it.isNotBlank() } ?: store.name(handoff.senderId),
                                                            style = MaterialTheme.typography.labelSmall,
                                                            fontWeight = FontWeight.SemiBold,
                                                            color = palette.textSecondary,
                                                        )
                                                        Text(handoff.details, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurface)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            Row(
                                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Text(
                                    "针对此任务补充/纠偏",
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = palette.ok,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .clickable {
                                            store.setDraftTask(task.id, task.title, roomID)
                                            executionsExpanded = false
                                        }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                                if (canResume) {
                                    Text(
                                        "继续推进",
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = palette.ok,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .clickable {
                                                scope.launch {
                                                    runCatching { store.resumeRoomTask(roomID, task.id) }
                                                        .onFailure { localError = it.localizedMessage }
                                                }
                                            }
                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                                if (canStop) {
                                    Text(
                                        "停止任务…",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = palette.warn,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .clickable { confirmStopTask = task }
                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                                if (canClear) {
                                    Text(
                                        "清除",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = palette.textSecondary,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .clickable {
                                                scope.launch {
                                                    runCatching {
                                                        store.clearRoomTask(roomID, task.id)
                                                        if (roomTasks.size <= 1) executionsExpanded = false
                                                    }.onFailure { localError = it.localizedMessage }
                                                }
                                            }
                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                            }
                        }
                    }
                } else {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = palette.glassPill,
                    border = BorderStroke(0.7.dp, palette.bubbleStroke),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                ) {
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.Filled.Terminal, null, tint = palette.textSecondary, modifier = Modifier.size(15.dp))
                            Text(
                                if (activeCount > 0) "进行中（$activeCount）" else "最近执行",
                                style = MaterialTheme.typography.labelMedium,
                                color = palette.textSecondary,
                                modifier = Modifier.weight(1f),
                            )
                            if (roomTasks.isNotEmpty()) {
                                Text(
                                    "返回任务",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.ok,
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .clickable { drawerShowsExecutions = false }
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                )
                            }
                            IconButton(
                                onClick = { executionsExpanded = false },
                                modifier = Modifier.size(24.dp),
                            ) {
                                Icon(Icons.Filled.Close, "收起执行过程", tint = palette.textSecondary, modifier = Modifier.size(15.dp))
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        Column(
                            Modifier.fillMaxWidth().heightIn(max = 200.dp).verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            syntheticLive.forEach { item ->
                                Row(
                                    Modifier.fillMaxWidth().padding(vertical = 5.dp, horizontal = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    item.bot?.let { MemberAvatar(it, 22.dp, motion = workMotion(it.id)) }
                                    Column(Modifier.weight(1f)) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text(item.name, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            Text("进行中", style = MaterialTheme.typography.labelSmall, color = palette.ok)
                                        }
                                        Text(item.status, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                            visibleExecs.forEach { exec ->
                                val ref = SummonReference.parse(exec["execution_ref"]) ?: return@forEach
                                val status = exec["status"].stringValue
                                val isLive = status in LIVE_EXECUTION_STATUSES
                                val actorId = exec["execution_actor"]["id"].string ?: exec["bot_id"].string
                                val actorName = actorId?.let { store.name(it) } ?: "执行会话"
                                val engineName = if (exec["kind"].string == "conversation") "内部对话" else exec["engine"].string ?: "执行"
                                val progress = exec["live_progress"].string ?: exec["work_summary"].string ?: exec["waiting_summary"].string
                                Row(
                                    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                                        .clickable { activeExecutionRef = ref }
                                        .padding(vertical = 6.dp, horizontal = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    actorId?.let { store.bot(it) }?.let { bot ->
                                        val motion = workMotion(bot.id)
                                        MemberAvatar(bot, 22.dp, motion = if (isLive || motion == "idle") motion else null)
                                    }
                                    Column(Modifier.weight(1f)) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text("$actorName · $engineName", style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                            Text(
                                                if (isLive) "进行中" else summonStatus(status),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = when {
                                                    isLive || status == "completed" -> palette.ok
                                                    status == "needs_input" || status == "awaiting_input" -> palette.warn
                                                    else -> palette.textSecondary
                                                },
                                            )
                                        }
                                        if (!progress.isNullOrBlank()) {
                                            Text(progress, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                    }
                                    Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = palette.textTertiary, modifier = Modifier.size(16.dp))
                                }
                            }
                            if (totalCount == 0) {
                                Text("当前暂无执行记录", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                            } else {
                                HorizontalDivider(color = palette.hairline, modifier = Modifier.padding(top = 6.dp, bottom = 4.dp))
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                    Text(
                                        "停止本群全部在途工作…",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = palette.warn,
                                        modifier = Modifier
                                            .clip(CircleShape)
                                            .clickable { confirmStopRoom = true }
                                            .padding(horizontal = 8.dp, vertical = 4.dp),
                                    )
                                }
                            }
                        }
                    }
                }
                }
            }
            LaunchedEffect(roomID, executionsExpanded, drawerShowsExecutions, selectedTask?.id, store.protocolReady) {
                if (executionsExpanded && (selectedTask == null || drawerShowsExecutions) && store.protocolReady) {
                    try {
                        recentExecutions = store.executionPage("/api/executions?room=" + SummonApiClient.component(roomID))["items"].array.orEmpty()
                    } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
                    catch (error: Exception) { localError = error.localizedMessage }
                }
            }
            LaunchedEffect(activeBotItems.map { it.key }) {
                if (activeBotItems.isEmpty()) {
                    activityTickerIndex = 0
                    return@LaunchedEffect
                }
                if (activityTickerIndex >= activeBotItems.size) activityTickerIndex = 0
                if (activeBotItems.size > 1) {
                    while (true) {
                        delay(3200)
                        activityTickerIndex = (activityTickerIndex + 1) % activeBotItems.size
                    }
                }
            }
            AnimatedVisibility(
                visible = roomTasks.isNotEmpty() || displayedTickerItem != null,
                enter = fadeIn() + slideInVertically { it / 2 },
                exit = fadeOut(),
            ) {
                if (roomTasks.isNotEmpty()) {
                    val pagerState = rememberPagerState(pageCount = { roomTasks.size })
                    LaunchedEffect(pagerState.currentPage, roomTasks) {
                        val pageTask = roomTasks.getOrNull(pagerState.currentPage)
                        if (pageTask != null && pageTask.id != selectedTaskId) {
                            selectedTaskId = pageTask.id
                        }
                    }
                    LaunchedEffect(selectedTaskId, roomTasks) {
                        val idx = roomTasks.indexOfFirst { it.id == selectedTaskId }
                        if (idx >= 0 && idx != pagerState.currentPage && !pagerState.isScrollInProgress) {
                            pagerState.animateScrollToPage(idx)
                        }
                    }
                    Column(
                        Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        HorizontalPager(
                            state = pagerState,
                            modifier = Modifier.fillMaxWidth(),
                        ) { pageIndex ->
                            val task = roomTasks[pageIndex]
                            val active = task.currentStep
                            val primaryLive = activeBotItems.firstOrNull { it.key == active?.owner || it.key == task.ownerBotId }
                                ?: activeBotItems.firstOrNull()
                            val ownerBot = primaryLive?.bot
                                ?: active?.owner?.takeIf { it != "user" }?.let { store.bot(it) }
                                ?: task.ownerBotId?.let { store.bot(it) }
                            val rtStatus = task.effectiveRuntimeStatus
                            val labelText = when {
                                !task.statusLabel.isNullOrBlank() -> "${task.statusLabel} · ${task.currentStepIndex}/${task.totalCount}"
                                task.status == "completed" -> "已完成"
                                task.status == "stopped" -> "已停止"
                                task.isWaiting -> "等待中 · ${task.currentStepIndex}/${task.totalCount}"
                                rtStatus == "cooling_down" -> "冷却中 · ${task.currentStepIndex}/${task.totalCount}"
                                else -> if (task.stalled) "已暂停 · ${task.currentStepIndex}/${task.totalCount}" else "第 ${task.currentStepIndex}/${task.totalCount} 步"
                            }
                            val stepText = when {
                                task.observerAlert != null -> "⚠ ${task.observerAlert.summary}"
                                task.status == "completed" || task.status == "stopped" -> task.title
                                rtStatus == "cooling_down" -> "${task.title} · ${task.runtimeReason?.takeIf { it.isNotBlank() } ?: "配额冷却中，到点自动续跑"}"
                                task.isWaiting && !task.waitingReason.isNullOrBlank() -> "${task.title} · ${task.waitingReason}"
                                !task.liveSummary.isNullOrBlank() -> "${task.title} · ${task.liveSummary}"
                                task.stalled -> "${active?.title ?: task.title}（点击查看或继续）"
                                else -> {
                                    val base = active?.title ?: task.title
                                    val hint = primaryLive?.status?.takeIf { task.status == "active" && it !in setOf("正在处理中", "正在查看消息", "正在工作") }
                                    if (hint != null) "$base · $hint" else base
                                }
                            }
                            val isWarnState = task.observerAlert != null || task.isWaiting || rtStatus == "cooling_down" || task.stalled
                            val accentColor = if (isWarnState) palette.warn else palette.ok
                            val progress = when {
                                task.status == "completed" -> 1f
                                task.totalCount > 0 -> (task.doneCount.toFloat() / task.totalCount.toFloat()).coerceIn(0.08f, 1f)
                                else -> 0f
                            }
                            val canDismissWaiting = task.isWaiting && task.userRepliedAt.isNullOrBlank() && rtStatus == null && !task.hasPrompt
                            val showTaskGlow = isAwaitingReply && canDismissWaiting
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = palette.glassPill,
                                border = if (showTaskGlow) null else BorderStroke(0.7.dp, if (task.observerAlert != null) palette.warn.copy(alpha = 0.55f) else palette.bubbleStroke),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp)
                                    .awaitingReplyGlowBorder(active = showTaskGlow, cornerRadius = 14.dp, isDark = palette.isDark)
                                    .clip(RoundedCornerShape(14.dp))
                                    .clickable {
                                        selectedTaskId = task.id
                                        if (!executionsExpanded) drawerShowsExecutions = false
                                        executionsExpanded = !executionsExpanded
                                    },
                            ) {
                                Column(
                                    Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                    verticalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    Row(
                                        Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        ownerBot?.let {
                                            val motion = workMotion(it.id)
                                            val live = task.status == "active" && !task.stalled && rtStatus == null
                                            MemberAvatar(it, 20.dp, motion = if (live || motion == "idle") motion else null)
                                        }
                                        Text(
                                            labelText,
                                            style = MaterialTheme.typography.labelMedium,
                                            fontWeight = FontWeight.SemiBold,
                                            color = if (isWarnState) palette.warn else if (task.status == "completed") palette.ok else MaterialTheme.colorScheme.onSurface,
                                            maxLines = 1,
                                        )
                                        Text("·", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                                        Text(
                                            stepText,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = if (task.observerAlert != null) palette.warn else palette.textSecondary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                        if (roomTasks.size > 1) {
                                            Text(
                                                "${pageIndex + 1}/${roomTasks.size}",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = palette.textTertiary,
                                            )
                                        } else {
                                            Text(
                                                "${task.doneCount}/${task.totalCount} 步",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = palette.textSecondary,
                                            )
                                        }
                                        Icon(
                                            if (executionsExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                                            if (executionsExpanded) "收起任务" else "展开任务",
                                            tint = palette.textSecondary,
                                            modifier = Modifier.size(16.dp),
                                        )
                                        if (canDismissWaiting) {
                                            IconButton(
                                                enabled = roomID !in store.dismissingRoomIDs,
                                                onClick = {
                                                    scope.launch {
                                                        runCatching {
                                                            store.dismissAwaitingReply(roomID, taskId = task.id)
                                                        }.onFailure { localError = it.localizedMessage }
                                                    }
                                                },
                                                modifier = Modifier.size(22.dp),
                                            ) {
                                                Icon(Icons.Filled.Close, "关闭等待回复", tint = palette.textSecondary, modifier = Modifier.size(14.dp))
                                            }
                                        }
                                    }
                                    LinearProgressIndicator(
                                        progress = { progress },
                                        modifier = Modifier.fillMaxWidth().height(2.5.dp).clip(CircleShape),
                                        color = accentColor,
                                        trackColor = palette.quotaTrack,
                                    )
                                }
                            }
                        }
                        if (roomTasks.size > 1) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                roomTasks.forEachIndexed { idx, item ->
                                    val activeDot = idx == pagerState.currentPage
                                    Box(
                                        Modifier
                                            .height(5.dp)
                                            .width(if (activeDot) 16.dp else 5.dp)
                                            .clip(CircleShape)
                                            .background(
                                                when {
                                                    item.observerAlert != null -> palette.warn
                                                    activeDot -> palette.ok
                                                    else -> palette.textTertiary.copy(alpha = 0.45f)
                                                }
                                            )
                                            .clickable {
                                                selectedTaskId = item.id
                                                scope.launch { pagerState.animateScrollToPage(idx) }
                                            },
                                    )
                                }
                            }
                        }
                    }
                } else if (displayedTickerItem != null) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .clickable { executionsExpanded = !executionsExpanded }
                            .padding(horizontal = 4.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        AnimatedContent(
                            targetState = displayedTickerItem,
                            contentKey = { it.key },
                            transitionSpec = {
                                (slideInVertically { it } + fadeIn()) togetherWith (slideOutVertically { -it } + fadeOut())
                            },
                            label = "botActivityTicker",
                            modifier = Modifier.weight(1f),
                        ) { item ->
                            BotWorkingIndicator(
                                item.bot,
                                item.name,
                                if (item.key == completingTickerItem?.key) "" else item.status,
                                motion = workMotion(item.key),
                            )
                        }
                        if (completingTickerItem == null && activeBotItems.size > 1) {
                            Text(
                                "${safeActivityIndex + 1}/${activeBotItems.size}",
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textSecondary,
                            )
                        }
                        Icon(
                            if (executionsExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                            if (executionsExpanded) "收起执行过程" else "展开执行过程",
                            tint = palette.textSecondary,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
            }
            val roomSuspendedRuns = store.suspendedRunsForRoom(roomID)
            if (roomSuspendedRuns.isNotEmpty()) {
                val latestByBot = linkedMapOf<String, SummonJson>()
                roomSuspendedRuns.forEach { run -> latestByBot[run["bot_id"].stringValue] = run }
                Column(
                    Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    latestByBot.values.forEach { run ->
                        val botName = store.name(run["bot_id"].stringValue)
                        val errCode = run["error"]["code"].stringValue
                        val isAuth = errCode == "auth_expired"
                        val isQuota = errCode == "quota_exhausted"
                        val isModelConfig = errCode == "connection_unconfigured" || errCode == "connection_forbidden" || errCode == "model_binding_changed"
                        val summary = when (errCode) {
                            "auth_expired" -> "模型登录已失效"
                            "quota_exhausted" -> "模型额度已用尽"
                            "connection_unconfigured", "connection_forbidden", "model_binding_changed" -> "模型配置不可用"
                            "context_limit" -> "上下文超出上限"
                            "room_summary_incomplete", "session_summary_incomplete" -> "历史记忆整理失败"
                            "model_transport_interrupted" -> "模型连接中断"
                            "model_response_incomplete" -> "模型响应未完成"
                            else -> "暂时无法回复"
                        }
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = palette.warn.copy(alpha = 0.1f),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text("$botName · $summary", style = MaterialTheme.typography.labelSmall, color = palette.warn, modifier = Modifier.weight(1f))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    val convId = run["conversation_id"].string
                                    if (isAuth) {
                                        TextButton(onClick = onOpenModels) { Text("重新登录") }
                                    } else if (isQuota || isModelConfig) {
                                        TextButton(onClick = onOpenModels) { Text("更换模型") }
                                    } else if (convId != null) {
                                        TextButton(onClick = {
                                            scope.launch {
                                                runCatching { store.retrySuspendedRun(convId, run["run_id"].string) }
                                                    .onSuccess { localError = null }
                                                    .onFailure { localError = it.localizedMessage }
                                            }
                                        }) { Text("重试") }
                                    }
                                    TextButton(onClick = {
                                        scope.launch {
                                            runCatching { store.dismissSuspendedRun(roomID, run["bot_id"].string, run["run_id"].string) }
                                                .onSuccess { localError = null }
                                                .onFailure { localError = it.localizedMessage }
                                        }
                                    }) { Text("忽略", color = palette.textSecondary) }
                                }
                            }
                        }
                    }
                }
            }
            if (unansweredStructuredPrompts.isNotEmpty() || unansweredOpenReply != null) {
                val topStructured = unansweredStructuredPrompts.firstOrNull()
                if (topStructured != null && topStructured.prompt != null) {
                    val kind = topStructured.prompt["kind"].string ?: "question"
                    val dockKey = topStructured.id
                    val collapsed = dockKey in collapsedPromptDockKeys
                    val badgeText = when (kind) {
                        "secret" -> "隐私输入"
                        "permission" -> "权限确认"
                        "confirm" -> "待你确认"
                        else -> "待你选择"
                    }
                    val titleText = topStructured.prompt["title"].string
                        ?: topStructured.prompt["questions"].array?.firstOrNull()?.get("label")?.string
                        ?: badgeText
                    val extra = unansweredStructuredPrompts.size + (if (unansweredOpenReply != null) 1 else 0) - 1
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = Color(0x1FEA580C),
                        border = BorderStroke(1.2.dp, Color(0x73EA580C)),
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                    ) {
                        Column(
                            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFFEA580C)))
                                Surface(shape = CircleShape, color = Color(0xFFEA580C)) {
                                    Text(
                                        badgeText,
                                        color = Color.White,
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                    )
                                }
                                Text(
                                    titleText,
                                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (extra > 0) {
                                    Text("+$extra", style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold), color = Color(0xFFEA580C))
                                }
                                Text(
                                    if (collapsed) "展开" else "收起",
                                    color = Color(0xFFEA580C),
                                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .clickable {
                                            collapsedPromptDockKeys = if (collapsed) collapsedPromptDockKeys - dockKey else collapsedPromptDockKeys + dockKey
                                        }
                                        .padding(horizontal = 8.dp, vertical = 3.dp),
                                )
                            }
                            if (!collapsed) {
                                Column(
                                    Modifier.fillMaxWidth().heightIn(max = 260.dp).verticalScroll(rememberScrollState()),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    MessagePromptCard(store, roomID, topStructured, topStructured.prompt)
                                }
                            }
                        }
                    }
                }
            }
            if (pendingInputExecutions.isNotEmpty()) {
                Column(
                    Modifier.fillMaxWidth().heightIn(max = 260.dp).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    pendingInputExecutions.forEach { pendingInputExec ->
                        val pendingRef = SummonReference.parse(pendingInputExec["execution_ref"])
                        val pendingRequests = pendingInputExec["pending_requests"].array.orEmpty()
                        if (pendingRequests.isNotEmpty()) {
                            pendingRequests.forEach { request ->
                                androidx.compose.runtime.key(pendingRef, pendingInputExec["control_version"].int, request["request_id"].string ?: request["id"].string) {
                                    ExecutionPendingPromptCard(store, pendingInputExec, request) { localError = it }
                                }
                            }
                        } else if (pendingRef != null) {
                            Surface(
                                shape = RoundedCornerShape(16.dp),
                                color = palette.glassPill,
                                border = BorderStroke(0.8.dp, palette.warn.copy(alpha = 0.45f)),
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp).clip(RoundedCornerShape(16.dp))
                                    .clickable { activeExecutionRef = pendingRef },
                            ) {
                                Row(
                                    Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Icon(Icons.AutoMirrored.Filled.HelpOutline, null, tint = palette.warn, modifier = Modifier.size(18.dp))
                                    Text("有待处理的确认或输入请求", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                    Text("去回复", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.warn)
                                }
                            }
                        }
                    }
                }
            }
            if (attachments.isNotEmpty() || references.isNotEmpty() || mentions.isNotEmpty()) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp)) {
                    attachments.forEach { item ->
                        DraftToken(item.name) {
                            store.setDraftAttachments(attachments.filterNot { it.id == item.id }, roomID)
                            store.discardStagedAttachment(item)
                        }
                    }
                    references.forEach { ref ->
                        DraftToken(store.label(ref)) { store.setDraftReferences(references.filterNot { it == ref }, roomID) }
                    }
                    mentions.forEach { id ->
                        DraftToken("@" + store.name(id)) { store.setDraftMentions(mentions.filterNot { it == id }, roomID) }
                    }
                }
            }
            when {
                room != null && room.isArchived -> Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = palette.glassPill,
                    border = BorderStroke(0.7.dp, palette.bubbleStroke),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
                ) {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Filled.Archive, null, tint = palette.textSecondary, modifier = Modifier.size(18.dp))
                            Text("该群聊已归档", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                        }
                        TextButton(onClick = {
                            scope.launch {
                                runCatching { store.restoreRoom(room) }
                                    .onFailure { localError = it.localizedMessage }
                            }
                        }) { Text("移出归档") }
                    }
                }
                room != null && !room.members.contains("user") -> Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.Visibility, null, tint = palette.textSecondary)
                    Spacer(Modifier.width(8.dp))
                    Text("正在查看 Bot 之间的对话", color = palette.textSecondary)
                }
                else -> {
                    val quotedReply = replyID?.let { id -> messages.firstOrNull { it.id == id } }
                    val hasInlineContext = draftTaskId != null || replyID != null
                    val composerRadius = if (hasInlineContext) 22.dp else 25.dp
                    val composerPlaceholder = when {
                        quotedReply != null -> {
                            val label = quotedReply.card?.let { it["source_room_name"].string ?: it["title"].string ?: "该动态" }
                                ?: store.name(quotedReply)
                            "回复 $label…"
                        }
                        unansweredOpenReply != null -> "回复 ${unansweredOpenReply.senderName ?: store.name(unansweredOpenReply.senderId.orEmpty())}…"
                        waitingUserTask != null -> "输入回复以继续任务…"
                        isHub -> "随手问点什么、搜动态，或说“几天后提醒我…”"
                        else -> "给 $title 发消息"
                    }
                    Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box {
                        Surface(
                            shape = CircleShape,
                            color = palette.glassPill,
                            border = BorderStroke(0.8.dp, palette.bubbleStroke),
                            modifier = Modifier.size(46.dp).clip(CircleShape).clickable(enabled = !staging) { attachMenu = true },
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                if (staging) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                                else Icon(Icons.Filled.Add, "添加附件", tint = MaterialTheme.colorScheme.onSurface)
                            }
                        }
                        DropdownMenu(attachMenu, { attachMenu = false }) {
                            DropdownMenuItem(text = { Text("选择文件") }, enabled = attachments.size < 8, leadingIcon = { Icon(Icons.Filled.Folder, null) }, onClick = { attachMenu = false; files.launch(arrayOf("*/*")) })
                            DropdownMenuItem(text = { Text("照片图库") }, enabled = attachments.size < 8, leadingIcon = { Icon(Icons.Filled.Image, null) }, onClick = { attachMenu = false; photos.launch(photoRequest()) })
                            DropdownMenuItem(text = { Text("引用资料") }, enabled = store.protocolReady, leadingIcon = { Icon(Icons.Filled.Link, null) }, onClick = { attachMenu = false; showReferences = true })
                        }
                    }
                    Surface(
                        shape = RoundedCornerShape(composerRadius),
                        color = palette.glassPill,
                        border = if (isAwaitingReply) null else BorderStroke(0.8.dp, palette.bubbleStroke),
                        modifier = Modifier
                            .weight(1f)
                            .awaitingReplyGlowBorder(active = isAwaitingReply, cornerRadius = composerRadius, isDark = palette.isDark),
                    ) {
                        Column(Modifier.fillMaxWidth()) {
                            if (hasInlineContext) {
                                Column(
                                    Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, top = 8.dp),
                                    verticalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    if (draftTaskId != null) {
                                        Surface(
                                            shape = RoundedCornerShape(11.dp),
                                            color = palette.surface.copy(alpha = 0.65f),
                                            border = BorderStroke(0.7.dp, palette.bubbleStroke),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Row(
                                                Modifier.padding(start = 9.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
                                                    Text(
                                                        "任务",
                                                        color = palette.ok,
                                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                                    )
                                                }
                                                Text(
                                                    "针对「${draftTaskTitle?.takeIf { it.isNotBlank() } ?: draftTaskId}」补充/纠偏",
                                                    color = palette.textSecondary,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    modifier = Modifier.weight(1f),
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                IconButton(onClick = { store.setDraftTask(null, null, roomID) }, modifier = Modifier.size(24.dp)) {
                                                    Icon(Icons.Filled.Close, "取消任务关联", tint = palette.textSecondary, modifier = Modifier.size(14.dp))
                                                }
                                            }
                                        }
                                    }
                                    if (replyID != null) {
                                        Surface(
                                            shape = RoundedCornerShape(11.dp),
                                            color = palette.surface.copy(alpha = 0.65f),
                                            border = BorderStroke(0.7.dp, palette.bubbleStroke),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Row(
                                                Modifier.padding(start = 10.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Text(
                                                    if (quotedReply != null) "${store.name(quotedReply)}：${messageSummary(quotedReply)}" else "回复消息",
                                                    color = palette.textSecondary,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    modifier = Modifier.weight(1f).clickable(enabled = quotedReply != null) {
                                                        val index = visibleMessages.indexOfFirst { it.id == replyID }
                                                        if (index >= 0) {
                                                            nearBottom = false
                                                            scope.launch { listState.animateScrollToItem(index + if (store.canLoadOlder(roomID)) 1 else 0) }
                                                        }
                                                    },
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                IconButton(onClick = { store.setDraftReply(null, roomID) }, modifier = Modifier.size(24.dp)) {
                                                    Icon(Icons.Filled.Close, "取消回复", tint = palette.textSecondary, modifier = Modifier.size(14.dp))
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            Row(verticalAlignment = Alignment.Bottom) {
                                TextField(
                                    value = text,
                                    onValueChange = { store.setDraft(it, roomID) },
                                    modifier = Modifier.weight(1f),
                                    placeholder = { Text(composerPlaceholder, color = palette.textTertiary, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                    maxLines = 6,
                                    colors = TextFieldDefaults.colors(
                                        focusedContainerColor = Color.Transparent,
                                        unfocusedContainerColor = Color.Transparent,
                                        disabledContainerColor = Color.Transparent,
                                        focusedIndicatorColor = Color.Transparent,
                                        unfocusedIndicatorColor = Color.Transparent,
                                        disabledIndicatorColor = Color.Transparent,
                                    ),
                                )
                                if (isAwaitingReply && !hasWaitingTaskDismiss) {
                                    Surface(
                                        shape = CircleShape,
                                        color = palette.surface.copy(alpha = 0.78f),
                                        border = BorderStroke(0.7.dp, palette.bubbleStroke),
                                        modifier = Modifier
                                            .padding(bottom = 10.dp, end = 2.dp)
                                            .clip(CircleShape)
                                            .clickable(enabled = roomID !in store.dismissingRoomIDs) {
                                                scope.launch {
                                                    runCatching {
                                                        store.dismissAwaitingReply(roomID, messageId = unansweredOpenReply?.messageId)
                                                        localError = null
                                                    }.onFailure { localError = it.localizedMessage }
                                                }
                                            },
                                    ) {
                                        Row(
                                            Modifier.padding(start = 8.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                                        ) {
                                            Text("不回复", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                                            Icon(Icons.Filled.Close, "关闭等待回复", tint = palette.textSecondary, modifier = Modifier.size(12.dp))
                                        }
                                    }
                                }
                                if (room != null) {
                                    Box {
                                        IconButton(onClick = { targetMenu = true }) {
                                            Icon(
                                                Icons.Filled.AlternateEmail,
                                                "@ 成员",
                                                tint = if (mentions.isEmpty()) palette.textSecondary else MaterialTheme.colorScheme.onSurface,
                                            )
                                        }
                                        DropdownMenu(targetMenu, { targetMenu = false }) {
                                            room.members.mapNotNull(store::bot).forEach { bot ->
                                                DropdownMenuItem(text = { Text(if (bot.id in mentions) "✓  " + bot.name else bot.name) }, onClick = {
                                                    val next = if (bot.id in mentions) mentions.filterNot { it == bot.id } else mentions + bot.id
                                                    store.setDraftMentions(next, roomID)
                                                })
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    val canSend = store.protocolReady && room?.members?.contains("user") == true && roomID !in store.sendingRoomIDs &&
                        !staging && (text.isNotBlank() || attachments.isNotEmpty() || references.isNotEmpty())
                    Surface(
                        shape = CircleShape,
                        color = if (canSend) composerAccent else palette.surface,
                        border = if (canSend) null else BorderStroke(0.8.dp, palette.bubbleStroke),
                        modifier = Modifier.size(46.dp).clip(CircleShape).clickable(enabled = canSend) {
                            nearBottom = true; sentRevision += 1; localError = null
                            scope.launch { store.sendMessage(roomID) }
                        },
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                Icons.AutoMirrored.Filled.Send,
                                "发送消息",
                                tint = if (canSend) Color.White else palette.textTertiary,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                }
                }
            }
            }
        }
    }
    if (showDetails) {
        BackHandler { showDetails = false }
        Surface(Modifier.fillMaxSize(), color = palette.background) {
            RoomDetailsScreen(store, roomID) { showDetails = false }
        }
    }
    activeExecutionRef?.let { ref ->
        SummonReferenceDialog(store, ref) { activeExecutionRef = null }
    }
    if (showReferences) SummonReferencePicker(store, roomID, onSelect = { ref ->
        if (ref !in references) store.setDraftReferences(references + ref, roomID)
        showReferences = false
    }, onDismiss = { showReferences = false })

    if (confirmStopRoom) {
        AlertDialog(
            onDismissRequest = { confirmStopRoom = false },
            title = { Text("确认停止本群工作") },
            text = { Text("将立即打断本群所有在途 Bot 对话、运行中的工作会话，并将当前活跃任务标记为已停止。") },
            confirmButton = {
                TextButton(onClick = {
                    confirmStopRoom = false
                    scope.launch {
                        runCatching { store.stopRoom(roomID) }
                            .onFailure { localError = it.localizedMessage }
                    }
                }) { Text("确认停止", color = Color(0xFFE53935)) }
            },
            dismissButton = {
                TextButton(onClick = { confirmStopRoom = false }) { Text("取消") }
            },
        )
    }

    confirmStopTask?.let { taskToStop ->
        AlertDialog(
            onDismissRequest = { confirmStopTask = null },
            title = { Text("确认停止任务") },
            text = { Text("将停止「${taskToStop.title}」及其关联的运行中工作会话，停止后可随时点击「继续推进」恢复。") },
            confirmButton = {
                TextButton(onClick = {
                    val target = taskToStop
                    confirmStopTask = null
                    scope.launch {
                        runCatching { store.stopRoomTask(roomID, target.id) }
                            .onFailure { localError = it.localizedMessage }
                    }
                }) { Text("确认停止", color = Color(0xFFE53935)) }
            },
            dismissButton = {
                TextButton(onClick = { confirmStopTask = null }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun DraftToken(title: String, remove: () -> Unit) {
    val palette = LocalSummonPalette.current
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = palette.surface,
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.padding(end = 8.dp),
    ) {
        Row(Modifier.padding(start = 12.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall, modifier = Modifier.widthIn(max = 140.dp))
            IconButton(onClick = remove, modifier = Modifier.size(30.dp)) {
                Icon(Icons.Filled.Close, "移除 $title", tint = palette.textSecondary, modifier = Modifier.size(15.dp))
            }
        }
    }
}

private sealed interface AndroidMessageSegment {
    data class Plain(val text: String) : AndroidMessageSegment
    data class Code(val language: String, val code: String) : AndroidMessageSegment
}

private fun parseMessageSegments(source: String): List<AndroidMessageSegment> {
    val lines = source.split('\n')
    val segments = mutableListOf<AndroidMessageSegment>()
    val textBuf = mutableListOf<String>()
    val codeBuf = mutableListOf<String>()
    var inCode = false
    var language = ""
    fun flushText() {
        val joined = textBuf.joinToString("\n").trim()
        if (joined.isNotEmpty()) segments += AndroidMessageSegment.Plain(joined)
        textBuf.clear()
    }
    for (line in lines) {
        val trimmed = line.trim()
        if (trimmed.startsWith("```")) {
            if (inCode) {
                segments += AndroidMessageSegment.Code(language, codeBuf.joinToString("\n"))
                codeBuf.clear(); language = ""; inCode = false
            } else {
                flushText()
                language = trimmed.removePrefix("```").trim()
                inCode = true
            }
        } else if (inCode) {
            codeBuf += line
        } else {
            textBuf += line
        }
    }
    if (inCode) segments += AndroidMessageSegment.Code(language, codeBuf.joinToString("\n")) else flushText()
    return segments.ifEmpty { listOf(AndroidMessageSegment.Plain(source)) }
}

private val messageLinkRegex = Regex("""\[([^\]\n]{1,200})]\(([^)\s]{1,2048})\)|(https?://[^\s<>"'()]+|/api/(?:files|attachments|workspaces|games)/[^\s<>"'()]+)""")

@Composable
private fun LinkedPlainText(
    text: String,
    color: Color,
    linkColor: Color,
    onOpenLink: (String, String) -> Unit,
) {
    val annotated = remember(text, linkColor) {
        buildAnnotatedString {
            var last = 0
            for (match in messageLinkRegex.findAll(text)) {
                if (match.range.first > last) append(text.substring(last, match.range.first))
                val mdLabel = match.groupValues[1]
                val mdUrl = match.groupValues[2]
                val bareUrl = match.groupValues[3]
                var rawUrl = if (mdLabel.isNotEmpty()) mdUrl else bareUrl
                var trailing = ""
                if (mdLabel.isEmpty()) {
                    val trimmed = rawUrl.trimEnd('.', ',', ';', ':', '!', '?', '。', '，', '；', '：', '！', '？', ')', '）', '】', '》')
                    trailing = rawUrl.substring(trimmed.length)
                    rawUrl = trimmed
                }
                val safe = rawUrl.startsWith("https://") || rawUrl.startsWith("http://") ||
                    rawUrl.startsWith("/api/files/") || rawUrl.startsWith("/api/attachments/") ||
                    rawUrl.startsWith("/api/workspaces/") || rawUrl.startsWith("/api/games/")
                if (safe && rawUrl.isNotEmpty()) {
                    val label = mdLabel.ifEmpty { rawUrl }
                    val targetUrl = rawUrl
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "link",
                            styles = TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
                            linkInteractionListener = { onOpenLink(targetUrl, label) },
                        ),
                    ) { append(label) }
                    if (trailing.isNotEmpty()) append(trailing)
                } else {
                    append(match.value)
                }
                last = match.range.last + 1
            }
            if (last < text.length) append(text.substring(last))
        }
    }
    Text(annotated, color = color)
}

@Composable
private fun CodeBlockCard(language: String, code: String) {
    val palette = LocalSummonPalette.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    var copied by remember(code) { mutableStateOf(false) }

    Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.codeBg,
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    if (language.isBlank()) "代码" else language.uppercase(),
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.textSecondary,
                )
                Row(
                    Modifier.clip(RoundedCornerShape(8.dp)).clickable {
                        clipboard.setText(AnnotatedString(code))
                        copied = true
                        scope.launch { delay(1400); copied = false }
                    }.padding(horizontal = 6.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        if (copied) Icons.Filled.Check else Icons.Filled.ContentCopy,
                        "复制代码",
                        tint = if (copied) palette.ok else palette.textSecondary,
                        modifier = Modifier.size(13.dp),
                    )
                    Text(
                        if (copied) "已复制" else "复制",
                        fontSize = 11.sp,
                        color = if (copied) palette.ok else palette.textSecondary,
                    )
                }
            }
            HorizontalDivider(thickness = 0.6.dp, color = palette.hairline)
            Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(12.dp)) {
                Text(
                    code,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 13.sp,
                    lineHeight = 20.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

private fun isLegacySupersededHubCard(message: SummonMessage): Boolean {
    val card = message.card ?: return false
    val kind = card["kind"].string ?: ""
    if (kind == "idea") return true
    if (kind == "relay") {
        val badge = card["badge"].string ?: ""
        if (badge == "待确认" || badge == "等你回复") return true
    }
    return false
}

@Composable
private fun HubCardRow(
    store: SummonStore,
    roomID: String,
    message: SummonMessage,
    card: SummonJson,
    onReply: () -> Unit,
    onJumpRoom: ((String) -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    var busy by remember(message.id) { mutableStateOf(false) }
    var menuOpen by remember(message.id) { mutableStateOf(false) }
    var foldOpen by remember(message.id) { mutableStateOf(false) }

    val kind = card["kind"].string ?: "relay"
    val status = card["status"].string ?: "open"
    val isActed = status != "open"
    val isUrgent = card["urgent"].bool == true
    val hubRoom = store.room(roomID)
    val sourceRoom = card["source_room_id"].string?.takeIf { it.isNotBlank() && it != roomID }?.let { store.room(it) }
    val sourceLabel = if (kind == "reminder") {
        hubRoom?.leadBotId?.let { store.bot(it)?.name } ?: "Summon"
    } else {
        card["source_room_name"].string ?: card["title"].string ?: "动态"
    }
    val bodyText = (card["summary"].string ?: message.content).trim().ifEmpty { messageSummary(message) }
    val foldedItems = card["items"].array.orEmpty().takeIf { it.size > 1 }.orEmpty()
    val bubbleShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 6.dp, bottomEnd = 20.dp)

    fun runAction(action: String) {
        if (busy) return
        scope.launch {
            busy = true
            try {
                store.actOnMessageCard(message.id, action)
            } finally {
                busy = false
            }
        }
    }

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        val leadBot = hubRoom?.leadBotId?.let { store.bot(it) }
        val sourceBot = card["source_bot_id"].string?.let { store.bot(it) }
        when {
            kind == "reminder" && leadBot != null -> MemberAvatar(leadBot, 28.dp)
            sourceRoom != null -> RoomAvatar(sourceRoom, store.bots, 28.dp, showOutline = false)
            sourceBot != null -> MemberAvatar(sourceBot, 28.dp)
            hubRoom != null -> RoomAvatar(hubRoom, store.bots, 28.dp, showOutline = false)
            else -> Icon(Icons.Filled.Info, null, Modifier.size(28.dp), tint = palette.textSecondary)
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(sourceLabel, style = MaterialTheme.typography.labelMedium, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (kind == "reminder") {
                    Surface(shape = CircleShape, color = Color(0xFFB67D2E).copy(alpha = 0.14f)) {
                        Text("提醒", style = MaterialTheme.typography.labelSmall, color = Color(0xFFB67D2E), modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
                    }
                } else if (isUrgent) {
                    Surface(shape = CircleShape, color = Color(0xFFD96B38).copy(alpha = 0.15f)) {
                        Text(card["badge"].string ?: "告警", style = MaterialTheme.typography.labelSmall, color = Color(0xFFD96B38), modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
                    }
                }
                val timeText = formatSummonTime(message.createdAt)
                if (timeText.isNotEmpty()) {
                    Text(timeText, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                }
                Spacer(Modifier.weight(1f))
                Box {
                    Text(
                        "⋯",
                        style = MaterialTheme.typography.titleSmall,
                        color = palette.textTertiary,
                        modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { menuOpen = true }.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                    DropdownMenu(menuOpen, { menuOpen = false }) {
                        DropdownMenuItem(text = { Text("引用回复") }, onClick = { menuOpen = false; onReply() })
                        if (kind == "relay" && !isActed) {
                            DropdownMenuItem(text = { Text("少推这类") }, onClick = { menuOpen = false; runAction("less_like_this") })
                        }
                        if (sourceRoom != null && onJumpRoom != null) {
                            DropdownMenuItem(text = { Text("去原群") }, onClick = { menuOpen = false; onJumpRoom(sourceRoom.id) })
                        }
                    }
                }
            }
            Surface(
                shape = bubbleShape,
                color = palette.botBubble,
                border = BorderStroke(0.7.dp, if (isUrgent) Color(0xFFD96B38).copy(alpha = 0.42f) else palette.bubbleStroke),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (kind == "relay") {
                        card["title"].string?.takeIf { it.isNotBlank() && it != sourceLabel }?.let {
                            Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
                        }
                    }
                    Text(bodyText, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                    if (foldedItems.isNotEmpty()) {
                        Text(
                            (if (foldOpen) "▾ " else "▸ ") + "已合并近 20 分钟内 ${foldedItems.size} 条同类动态",
                            style = MaterialTheme.typography.labelSmall,
                            color = palette.textSecondary,
                            modifier = Modifier.clickable { foldOpen = !foldOpen }.padding(vertical = 2.dp),
                        )
                        if (foldOpen) {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                foldedItems.forEach { it ->
                                    Text(
                                        "${formatSummonTime(it["at"].string)}  ${it["summary"].string.orEmpty()}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = palette.textSecondary,
                                    )
                                }
                            }
                        }
                    }
                    if (kind == "relay" && sourceRoom != null && onJumpRoom != null) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            Text(
                                "去「${sourceRoom.name}」↗",
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textSecondary,
                                modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { onJumpRoom(sourceRoom.id) }.padding(horizontal = 4.dp, vertical = 2.dp),
                            )
                        }
                    } else if (kind == "reminder") {
                        if (!isActed) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                                OutlinedButton(enabled = !busy, onClick = { runAction("snooze_reminder") }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp)) { Text("1 小时后") }
                                Button(enabled = !busy, onClick = { runAction("ack") }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp)) { Text("知道了") }
                            }
                        } else {
                            card["status_label"].string?.takeIf { it.isNotBlank() }?.let { label ->
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                    Text(label, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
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
private fun HubQuestionBubbleRow(
    store: SummonStore,
    sourceRoom: SummonRoom,
    pending: SummonPendingPrompt,
    onJumpRoom: ((String) -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    var replying by remember(sourceRoom.id, pending.messageId) { mutableStateOf(false) }
    var replyText by remember(sourceRoom.id, pending.messageId) { mutableStateOf("") }
    var busy by remember(sourceRoom.id, pending.messageId) { mutableStateOf(false) }
    var feedback by remember(sourceRoom.id, pending.messageId) { mutableStateOf<String?>(null) }

    val senderBot = (pending.senderId ?: sourceRoom.leadBotId)?.let { store.bot(it) }
    val senderName = pending.senderName ?: senderBot?.name ?: sourceRoom.name
    val bubbleShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 6.dp, bottomEnd = 20.dp)

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        if (senderBot != null) MemberAvatar(senderBot, 28.dp)
        else RoomAvatar(sourceRoom, store.bots, 28.dp, showOutline = false)
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(senderName, style = MaterialTheme.typography.labelMedium, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    "来自「${sourceRoom.name}」↗",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textTertiary,
                    modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { onJumpRoom?.invoke(sourceRoom.id) }.padding(horizontal = 4.dp, vertical = 1.dp),
                )
                val timeText = formatSummonTime(pending.createdAt)
                if (timeText.isNotEmpty()) {
                    Text(timeText, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                }
            }
            Surface(
                shape = bubbleShape,
                color = if (feedback != null) palette.ok.copy(alpha = 0.08f) else palette.botBubble,
                border = BorderStroke(0.7.dp, if (feedback != null) palette.ok.copy(alpha = 0.30f) else palette.bubbleStroke),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val fb = feedback
                    val prompt = pending.prompt
                    if (fb != null) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(15.dp))
                            Text(fb, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium), color = palette.ok)
                        }
                    } else if (prompt != null && !prompt["questions"].array.isNullOrEmpty()) {
                        val virtualMsg = SummonMessage(
                            id = pending.messageId,
                            roomId = sourceRoom.id,
                            senderId = pending.senderId ?: sourceRoom.leadBotId ?: "system",
                            content = pending.content ?: pending.preview.orEmpty(),
                            createdAt = pending.createdAt,
                            prompt = prompt,
                            senderName = senderName,
                        )
                        val ctx = pending.content?.trim().orEmpty()
                        if (ctx.isNotEmpty() && ctx != prompt["title"].string) {
                            Text(ctx, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                        }
                        MessagePromptCard(store, sourceRoom.id, virtualMsg, prompt)
                    } else {
                        val bodyText = pending.content?.takeIf { it.isNotBlank() } ?: pending.preview ?: pending.title ?: "等待你的回复"
                        Text(bodyText, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                        if (replying) {
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(
                                    value = replyText,
                                    onValueChange = { replyText = it },
                                    singleLine = true,
                                    placeholder = { Text("回复到「${sourceRoom.name}」…") },
                                    modifier = Modifier.weight(1f),
                                )
                                Button(
                                    enabled = !busy && replyText.isNotBlank(),
                                    onClick = {
                                        scope.launch {
                                            busy = true
                                            try {
                                                store.sendCrossRoomReply(
                                                    roomId = sourceRoom.id,
                                                    text = replyText,
                                                    replyTo = if (pending.kind == "reply") pending.messageId else null,
                                                    taskId = pending.taskId,
                                                    senderId = pending.senderId,
                                                )
                                                replyText = ""
                                                replying = false
                                                feedback = "已回复至「${sourceRoom.name}」"
                                            } finally {
                                                busy = false
                                            }
                                        }
                                    },
                                ) { Text("发送") }
                            }
                        } else {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                                OutlinedButton(
                                    enabled = !busy,
                                    onClick = {
                                        scope.launch {
                                            busy = true
                                            try {
                                                store.dismissAwaitingReply(
                                                    sourceRoom.id,
                                                    taskId = pending.taskId,
                                                    messageId = if (pending.kind == "reply") pending.messageId else null,
                                                )
                                                feedback = "已关闭等待 · 「${sourceRoom.name}」"
                                            } finally {
                                                busy = false
                                            }
                                        }
                                    },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
                                ) { Text("不用等") }
                                Button(
                                    enabled = !busy,
                                    onClick = { replying = true },
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp),
                                ) { Text("回复到原群") }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HubIdeaBubbleRow(
    store: SummonStore,
    idea: SummonJson,
    onJumpRoom: ((String) -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val ideaId = idea["id"].string.orEmpty()
    var busy by remember(ideaId) { mutableStateOf(false) }
    var feedback by remember(ideaId) { mutableStateOf<String?>(null) }

    val senderBot = idea["source_bot_id"].string?.let { store.bot(it) } ?: store.bots.firstOrNull { it.roleId == "eggbot" }
    val senderName = idea["source_bot_name"].string ?: senderBot?.name ?: "EggBot"
    val sourceRoomId = idea["room_id"].string?.takeIf { it.isNotBlank() && store.room(it) != null }
    val sourceRoomName = idea["source_room_name"].string ?: sourceRoomId?.let { store.room(it)?.name }
    val bubbleShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 6.dp, bottomEnd = 20.dp)

    fun runAction(action: String) {
        if (busy || ideaId.isBlank()) return
        scope.launch {
            busy = true
            try {
                store.actOnFieldIdea(ideaId, action)
                feedback = when (action) {
                    "adopt" -> "已采纳建议"
                    "snooze" -> "已延后 24 小时"
                    else -> "已忽略"
                }
            } finally {
                busy = false
            }
        }
    }

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        if (senderBot != null) MemberAvatar(senderBot, 28.dp)
        else Icon(Icons.Filled.Info, null, Modifier.size(28.dp), tint = palette.ok)
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(senderName, style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
                    Text("建议", style = MaterialTheme.typography.labelSmall, color = palette.ok, modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
                }
                if (!sourceRoomName.isNullOrBlank()) {
                    Text(
                        "关联「$sourceRoomName」" + if (sourceRoomId != null) "↗" else "",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textTertiary,
                        modifier = if (sourceRoomId != null && onJumpRoom != null) {
                            Modifier.clip(RoundedCornerShape(6.dp)).clickable { onJumpRoom(sourceRoomId) }.padding(horizontal = 4.dp, vertical = 1.dp)
                        } else Modifier,
                    )
                }
            }
            Surface(
                shape = bubbleShape,
                color = palette.botBubble,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val fb = feedback
                    if (fb != null) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(15.dp))
                            Text(fb, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium), color = palette.ok)
                        }
                    } else {
                        idea["title"].string?.takeIf { it.isNotBlank() }?.let {
                            Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
                        }
                        idea["summary"].string?.takeIf { it.isNotBlank() }?.let {
                            Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                        }
                        idea["suggested_action"].string?.takeIf { it.isNotBlank() }?.let {
                            Text("建议：$it", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End)) {
                            TextButton(enabled = !busy, onClick = { runAction("dismiss") }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)) { Text("不用了") }
                            OutlinedButton(enabled = !busy, onClick = { runAction("snooze") }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp)) { Text("稍后") }
                            Button(enabled = !busy, onClick = { runAction("adopt") }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp)) { Text("采纳") }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
private fun MessageRow(
    store: SummonStore,
    roomID: String,
    message: SummonMessage,
    previousId: String? = null,
    grouped: Boolean = false,
    attachedHandoffs: List<SummonTaskHandoff> = emptyList(),
    onReply: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val bot = store.bot(message.senderId)
    val pending = store.pendingMessage(message)
    val room = store.room(roomID)
    val ref = SummonReference("event", message.id)
    val saved = pending == null || pending.status == "sent"
    var reference by remember { mutableStateOf<SummonReference?>(null) }
    var menu by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var showDetails by remember(message.id) { mutableStateOf(false) }
    var showHandoffs by remember(message.id) { mutableStateOf(false) }

    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (message.isOwn) Alignment.End else Alignment.Start) {
        Row(verticalAlignment = Alignment.Top) {
            if (!message.isOwn) {
                if (grouped) {
                    Spacer(Modifier.width(38.dp))
                } else {
                    if (bot != null) MemberAvatar(bot, 28.dp) else Icon(Icons.Filled.Info, null, Modifier.size(28.dp), tint = palette.textSecondary)
                    Spacer(Modifier.width(10.dp))
                }
            }
            Box(Modifier.weight(1f, fill = false)) {
            Column(
                horizontalAlignment = if (message.isOwn) Alignment.End else Alignment.Start,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (!message.isOwn && !grouped) {
                    Text(store.name(message), style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                }
                message.replyTo?.takeIf { it != previousId }?.let { id ->
                    val quoted = store.messagesForRoom(roomID).firstOrNull { it.id == id }
                    if (quoted != null) {
                        Row(
                            Modifier.clip(RoundedCornerShape(12.dp)).background(palette.quoteBg).height(IntrinsicSize.Min)
                                .padding(horizontal = 10.dp, vertical = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Box(Modifier.width(2.5.dp).fillMaxHeight().clip(CircleShape).background(palette.ok))
                            Text(
                                store.name(quoted) + "：" + messageSummary(quoted),
                                color = palette.textSecondary,
                                style = MaterialTheme.typography.bodySmall,
                                maxLines = 3,
                            )
                        }
                    } else {
                        TextButton(onClick = { reference = SummonReference("event", id) }) { Text("查看引用的消息") }
                    }
                }
                if (message.mentions.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        message.mentions.forEach { id ->
                            Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
                                Text(
                                    "@" + store.name(id),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.ok,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                )
                            }
                        }
                    }
                }
                val hasBubbleContent = message.content.isNotEmpty() || message.trimmedDetails != null
                if (hasBubbleContent) {
                    val bubbleShape = RoundedCornerShape(
                        topStart = 20.dp,
                        topEnd = 20.dp,
                        bottomStart = if (message.isOwn) 20.dp else 6.dp,
                        bottomEnd = if (message.isOwn) 6.dp else 20.dp,
                    )
                    val segments = remember(message.content) { if (message.content.isNotEmpty()) parseMessageSegments(message.content) else emptyList() }
                    val uriHandler = LocalUriHandler.current
                    Surface(
                        shape = bubbleShape,
                        color = if (message.isOwn) palette.userBubble else palette.botBubble,
                        border = if (message.isOwn) null else BorderStroke(0.7.dp, palette.bubbleStroke),
                        modifier = Modifier.clip(bubbleShape).combinedClickable(
                            onClick = {},
                            onLongClick = { if (saved) menu = true },
                        ),
                    ) {
                        Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                segments.forEach { segment ->
                                    when (segment) {
                                        is AndroidMessageSegment.Plain -> LinkedPlainText(
                                            text = segment.text,
                                            color = if (message.isOwn) palette.userBubbleText else MaterialTheme.colorScheme.onSurface,
                                            linkColor = if (message.isOwn) palette.userBubbleText else MaterialTheme.colorScheme.primary,
                                            onOpenLink = { targetUrl, label ->
                                                if (targetUrl.startsWith("http://") || targetUrl.startsWith("https://")) {
                                                    runCatching { uriHandler.openUri(targetUrl) }
                                                        .onFailure { error = it.localizedMessage }
                                                } else if (targetUrl.startsWith("/api/")) {
                                                    scope.launch {
                                                        try {
                                                            val fileName = label.substringAfterLast('/').ifBlank { "file" }
                                                            val downloaded = store.downloadRelativePath(targetUrl, fileName)
                                                            shareFile(context, downloaded, "application/octet-stream")
                                                        } catch (failure: Exception) {
                                                            error = failure.localizedMessage
                                                        }
                                                    }
                                                }
                                            },
                                        )
                                        is AndroidMessageSegment.Code -> CodeBlockCard(segment.language, segment.code)
                                    }
                                }
                                message.trimmedDetails?.let { detailText ->
                                    if (message.content.isNotEmpty()) {
                                        HorizontalDivider(thickness = 0.6.dp, color = palette.hairline)
                                    }
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(
                                            if (showDetails) "▾ 收起技术明细" else "▸ 展开技术明细",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = palette.textSecondary,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(6.dp))
                                                .clickable { showDetails = !showDetails }
                                                .padding(vertical = 2.dp),
                                        )
                                        if (showDetails) {
                                            Text(
                                                detailText,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = palette.textSecondary,
                                            )
                                        }
                                    }
                                }
                                if (message.acks.isNotEmpty()) {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        message.acks.forEach { ack ->
                                            Surface(
                                                shape = CircleShape,
                                                color = palette.surface.copy(alpha = 0.85f),
                                                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                                            ) {
                                                Row(
                                                    Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                                ) {
                                                    Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(11.dp))
                                                    Text(
                                                        ack.label,
                                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                                        color = palette.ok,
                                                    )
                                                    Text(
                                                        store.name(ack.botId),
                                                        style = MaterialTheme.typography.labelSmall,
                                                        color = palette.textSecondary,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                    }
                }
                if (attachedHandoffs.isNotEmpty()) {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = palette.surface,
                        border = BorderStroke(0.6.dp, palette.bubbleStroke),
                    ) {
                        Column(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                (if (showHandoffs) "▾ 收起" else "▸ 查看") + "协作过程（${attachedHandoffs.size} 条内部交接）",
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textSecondary,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .clickable { showHandoffs = !showHandoffs }
                                    .padding(vertical = 2.dp),
                            )
                            if (showHandoffs) {
                                attachedHandoffs.forEach { handoff ->
                                    Column(
                                        Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(palette.surfaceElevated)
                                            .padding(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            handoff.senderName?.takeIf { it.isNotBlank() } ?: store.name(handoff.senderId),
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = palette.textSecondary,
                                        )
                                        Text(
                                            handoff.details,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurface,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                if (!message.isOwn && message.prompt != null && !message.prompt["questions"].array.isNullOrEmpty()) {
                    MessagePromptCard(store, roomID, message, message.prompt)
                }
                message.attachments.forEach { AttachmentRow(store, it) }
                message.references.forEach { item ->
                    Surface(
                        shape = CircleShape,
                        color = palette.surface,
                        border = BorderStroke(0.7.dp, palette.bubbleStroke),
                        modifier = Modifier.clip(CircleShape).clickable { reference = item },
                    ) {
                        Row(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Filled.Link, null, tint = palette.textSecondary, modifier = Modifier.size(14.dp))
                            Text(store.label(item), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
                if (!hasBubbleContent && message.acks.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        message.acks.forEach { ack ->
                            Surface(
                                shape = CircleShape,
                                color = palette.surface.copy(alpha = 0.85f),
                                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                            ) {
                                Row(
                                    Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(11.dp))
                                    Text(
                                        ack.label,
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = palette.ok,
                                    )
                                    Text(
                                        store.name(ack.botId),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = palette.textSecondary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
                if (pending != null && pending.status != "sent") {
                    if (pending.status == "sending" || pending.status == "queued") {
                        LinearProgressIndicator(
                            modifier = Modifier
                                .padding(top = 2.dp)
                                .width(76.dp)
                                .height(3.dp)
                                .clip(CircleShape),
                            color = palette.textSecondary.copy(alpha = 0.72f),
                            trackColor = palette.textSecondary.copy(alpha = 0.18f),
                        )
                    } else {
                        Text(pending.error ?: "保存状态待确认", color = palette.warn, style = MaterialTheme.typography.labelSmall)
                        if (pending.status == "rejected") {
                            TextButton(onClick = {
                                try { store.restoreRejectedMessage(pending) }
                                catch (failure: Exception) { error = failure.localizedMessage }
                            }) { Text("转回草稿") }
                        } else {
                            TextButton(
                                enabled = store.protocolReady && roomID !in store.sendingRoomIDs,
                                onClick = { scope.launch { store.retryMessage(pending.clientID) } },
                            ) { Text("查询并重试") }
                        }
                    }
                }
                error?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
            }
            if (saved) {
                DropdownMenu(menu, { menu = false }) {
                    if (room != null && !room.isArchived) DropdownMenuItem(text = { Text("回复") }, onClick = { menu = false; onReply() })
                    if (room != null && !room.isArchived && store.protocolReady) {
                        val pinned = ref in room.pins
                        DropdownMenuItem(text = { Text(if (pinned) "取消置顶" else "置顶") }, onClick = {
                            menu = false
                            scope.launch {
                                try { store.setPin(ref, room, pinned); error = null }
                                catch (failure: Exception) { error = failure.localizedMessage }
                            }
                        })
                    }
                    if (message.content.isNotEmpty()) {
                        DropdownMenuItem(text = { Text("复制") }, onClick = { menu = false; clipboard.setText(AnnotatedString(message.content)) })
                        DropdownMenuItem(text = { Text("分享") }, onClick = { menu = false; shareText(context, message.content) })
                    }
                }
            }
            }
        }
    }
    reference?.let { SummonReferenceDialog(store, it) { reference = null } }
}

@Composable
private fun AttachmentRow(store: SummonStore, attachment: SummonAttachment) {
    val palette = LocalSummonPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var preview by remember(attachment.id) { mutableStateOf<android.graphics.Bitmap?>(null) }
    var downloading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var file by remember { mutableStateOf<java.io.File?>(null) }
    LaunchedEffect(attachment.id, store.protocolReady) {
        if (attachment.previewUrl == null || !store.protocolReady) return@LaunchedEffect
        runCatching {
            val bytes = store.attachmentPreview(attachment)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }.getOrNull()?.let { preview = it }
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        preview?.let {
            Image(it.asImageBitmap(), null, Modifier.fillMaxWidth().heightIn(max = 260.dp).clip(RoundedCornerShape(14.dp)))
        }
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = palette.surface,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                .clickable(enabled = !downloading && !attachment.staged && !attachment.unavailable && store.protocolReady) {
                    scope.launch {
                        downloading = true
                        try {
                            val saved = store.attachmentFile(attachment)
                            file = saved
                            shareFile(context, saved, attachment.mimeType)
                        } catch (exception: Exception) { error = exception.message }
                        finally { downloading = false }
                    }
                },
        ) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                if (downloading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                else Icon(
                    if (attachment.mimeType.startsWith("image/")) Icons.Filled.Image else Icons.Filled.Description,
                    null,
                    tint = palette.textSecondary,
                )
                Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                    Text(attachment.name, maxLines = 2)
                    Text(
                        if (attachment.unavailable) "附件不可用" else formatBytes(attachment.size),
                        color = palette.textSecondary,
                        style = MaterialTheme.typography.labelSmall,
                    )
                }
                Icon(Icons.Filled.Download, null, tint = palette.textSecondary)
            }
        }
        file?.let { saved ->
            TextButton(onClick = { shareFile(context, saved, attachment.mimeType) }) {
                Icon(Icons.Filled.Share, null); Spacer(Modifier.width(6.dp)); Text("分享文件")
            }
        }
        error?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
    }
}

@Composable
private fun MessagePromptCard(store: SummonStore, roomID: String, message: SummonMessage, prompt: SummonJson) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val kind = prompt["kind"].string ?: "question"
    val questions = prompt["questions"].array.orEmpty()
    val isClosed = remember(message.id, message.promptAnswer) {
        message.promptAnswer?.get("closed")?.bool == true
    }
    val closedReason = remember(message.id, message.promptAnswer) {
        message.promptAnswer?.get("reason")?.string?.takeIf { it.isNotBlank() } ?: "已随对话推进"
    }
    val isSkipped = remember(message.id, message.promptAnswer, store.messagesForRoom(roomID, includePending = false)) {
        message.promptAnswer?.get("skipped")?.bool == true ||
            store.messagesForRoom(roomID, includePending = false)
                .firstOrNull { it.promptResponse?.get("prompt_message_id")?.string == message.id }
                ?.promptResponse?.get("skipped")?.bool == true
    }
    val answeredItems = remember(message.id, message.promptAnswer, store.messagesForRoom(roomID, includePending = false), isSkipped, isClosed) {
        if (isClosed || isSkipped) emptyList()
        else message.promptAnswer?.get("answers")?.array?.takeIf { it.isNotEmpty() }
            ?: store.messagesForRoom(roomID, includePending = false)
                .firstOrNull { it.promptResponse?.get("prompt_message_id")?.string == message.id }
                ?.promptResponse?.get("answers")?.array?.takeIf { it.isNotEmpty() }
    }
    var deliveryError by remember(message.id) { mutableStateOf<String?>(null) }
    var saveToVault by remember(message.id) { mutableStateOf(true) }
    val target = prompt["secret_target"]
    var vaultName by remember(message.id) {
        mutableStateOf(target["vault_name"].string ?: target["label"].string ?: prompt["title"].string.orEmpty())
    }
    val targetKind = target["kind"].string ?: "vault"
    var selectedByQ by remember(message.id) { mutableStateOf<Map<String, List<String>>>(emptyMap()) }
    var customByQ by remember(message.id) {
        mutableStateOf<Map<String, String>>(if (kind == "secret") questions.mapNotNull { q ->
            if (q["mode"].string == "secret" || q["secret"].bool == true) return@mapNotNull null
            q["default_value"].string?.let { q["id"].stringValue to it }
        }.toMap() else emptyMap())
    }
    LaunchedEffect(message.id, answeredItems != null) {
        if (answeredItems != null && kind == "secret") customByQ = emptyMap()
    }
    var localSubmitting by remember(message.id) { mutableStateOf(false) }
    val submitting = localSubmitting || (store.activeNodeID to message.id) in store.submittingSecrets

    val isReady = questions.isNotEmpty() && questions.all { q ->
        if (q["required"].bool == false) true
        else {
            val qid = q["id"].stringValue
            val mode = q["mode"].string ?: "single"
            val hasSelected = !selectedByQ[qid].isNullOrEmpty()
            val hasCustom = !customByQ[qid].isNullOrBlank()
            if (mode == "text") hasCustom else (hasSelected || hasCustom)
        }
    }

    val doSubmit: () -> Unit = {
        if (!submitting && store.protocolReady && isReady) {
            localSubmitting = true
            scope.launch {
                try {
                    if (kind == "secret") {
                        val values = customByQ
                        customByQ = emptyMap()
                        store.submitSecretPrompt(message, values, selectedByQ, saveToVault && targetKind != "model_api_key", vaultName)
                        deliveryError = null
                        return@launch
                    }
                    val answers = mutableListOf<SummonJson>()
                    val lines = mutableListOf<String>()
                    for (q in questions) {
                        val qid = q["id"].stringValue
                        val label = q["label"].stringValue
                        val optMap = q["options"].array.orEmpty().associate { it["id"].stringValue to it["label"].stringValue }
                        val selIds = selectedByQ[qid].orEmpty().filter { it in optMap }
                        val selLabels = selIds.mapNotNull { optMap[it] }
                        val customText = customByQ[qid].orEmpty().trim()
                        if (selIds.isEmpty() && customText.isEmpty()) continue
                        answers += SummonJson.Obj(buildMap {
                            put("question_id", SummonJson.Str(qid))
                            put("label", SummonJson.Str(label))
                            put("selected_ids", selIds.toJsonStrings())
                            put("selected_labels", selLabels.toJsonStrings())
                            if (q["mode"].string == "secret" || q["secret"].bool == true) put("redacted", SummonJson.Bool(true))
                            else if (customText.isNotEmpty()) put("custom_text", SummonJson.Str(customText))
                        })
                        if (q["mode"].string == "secret" || q["secret"].bool == true) {
                            lines += label + "：已填写"
                            continue
                        }
                        val parts = selLabels + listOfNotNull(customText.takeIf { it.isNotEmpty() }?.let { if (selLabels.isEmpty()) it else "补充：$it" })
                        lines += if (questions.size == 1) "已选择：${parts.joinToString("、")}" else "$label：${parts.joinToString("、")}"
                    }
                    if (answers.isNotEmpty()) {
                        store.sendPromptResponse(roomID, message, answers, lines.joinToString("\n"))
                    }
                } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { deliveryError = e.localizedMessage }
                finally { localSubmitting = false }
            }
        }
    }

    val borderColor = when {
        isClosed || isSkipped -> palette.bubbleStroke
        answeredItems != null -> palette.ok.copy(alpha = 0.28f)
        kind == "permission" -> palette.warn.copy(alpha = 0.45f)
        else -> palette.bubbleStroke
    }
    val cardColor = when {
        isClosed || isSkipped -> palette.quoteBg
        answeredItems != null -> palette.ok.copy(alpha = 0.07f)
        else -> palette.surface
    }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = cardColor,
        border = BorderStroke(0.9.dp, borderColor),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val badgeBg = when {
                    isClosed || isSkipped -> palette.bubbleStroke
                    answeredItems != null -> palette.ok.copy(alpha = 0.14f)
                    kind == "permission" -> palette.warn.copy(alpha = 0.14f)
                    else -> palette.quoteBg
                }
                val badgeFg = when {
                    isClosed || isSkipped -> palette.textSecondary
                    answeredItems != null -> palette.ok
                    kind == "permission" -> palette.warn
                    else -> palette.textSecondary
                }
                val badgeText = when {
                    isClosed -> "已翻篇"
                    isSkipped -> "已跳过"
                    answeredItems != null -> when (kind) {
                        "secret" -> "已安全提交"
                        "permission" -> "已确认权限"
                        "confirm" -> "已确认"
                        else -> "已提交选择"
                    }
                    kind == "secret" -> "隐私输入"
                    kind == "permission" -> "权限确认"
                    kind == "confirm" -> "操作确认"
                    else -> "待你选择"
                }
                Surface(shape = CircleShape, color = badgeBg) {
                    Row(Modifier.padding(horizontal = 8.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (answeredItems != null && !isSkipped && !isClosed) Icon(Icons.Filled.Check, null, tint = badgeFg, modifier = Modifier.size(12.dp))
                        Text(badgeText, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = badgeFg)
                    }
                }
                if (isClosed) {
                    Text(closedReason, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                } else {
                    prompt["title"].string?.takeIf { it.isNotEmpty() }?.let { title ->
                        Text(title, style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold))
                    }
                }
            }

            if (answeredItems != null) {
                if (isClosed) {
                    // Compact single-line closed state
                } else if (isSkipped) {
                    Text("已跳过本次选择，由 Bot 自行处理", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        answeredItems.forEach { ans ->
                            val labels = ans["selected_labels"].array.orEmpty().mapNotNull { it.string }
                            val custom = ans["custom_text"].string.orEmpty()
                            val summary = (labels + listOfNotNull(custom.takeIf { it.isNotEmpty() })).joinToString(" · ")
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(ans["label"].string ?: ans["question_id"].stringValue, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                                Text(if (ans["redacted"].bool == true) "已提交" else summary.ifEmpty { "—" }, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium))
                            }
                        }
                    }
                }
            } else {
                questions.forEachIndexed { idx, q ->
                    val qid = q["id"].stringValue
                    val mode = q["mode"].string ?: "single"
                    val allowCustom = q["allow_custom"].bool ?: (mode != "text" && kind != "permission")
                    val options = q["options"].array.orEmpty()
                    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                (if (questions.size > 1) "${idx + 1}. " else "") + q["label"].stringValue,
                                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                                modifier = Modifier.weight(1f),
                            )
                            Text(
                                (if (mode == "secret") "隐私输入" else if (mode == "multi") "多选" else if (mode == "text") "填写" else "单选") +
                                    (if (q["required"].bool == false) " · 选填" else ""),
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textTertiary,
                            )
                        }
                        if (mode != "text") {
                            options.forEach { opt ->
                                val oid = opt["id"].stringValue
                                val selected = oid in selectedByQ[qid].orEmpty()
                                val tone = opt["tone"].string ?: "default"
                                val accent = when (tone) {
                                    "primary" -> palette.ok
                                    "danger" -> Color(0xFFC44954)
                                    else -> MaterialTheme.colorScheme.onSurface
                                }
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = if (selected) accent.copy(alpha = 0.10f) else Color.Transparent,
                                    border = BorderStroke(if (selected) 1.2.dp else 0.7.dp, if (selected) accent.copy(alpha = 0.65f) else palette.bubbleStroke),
                                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(enabled = !submitting) {
                                        val current = selectedByQ[qid].orEmpty()
                                        val next = if (mode == "multi") {
                                            if (oid in current) current - oid else current + oid
                                        } else {
                                            if (current == listOf(oid)) emptyList() else listOf(oid)
                                        }
                                        selectedByQ = selectedByQ + (qid to next)
                                        if (mode != "multi" && next.isNotEmpty()) customByQ = customByQ + (qid to "")
                                    },
                                ) {
                                    Row(Modifier.padding(horizontal = 10.dp, vertical = 9.dp), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                                        Surface(
                                            shape = if (mode == "multi") RoundedCornerShape(4.dp) else CircleShape,
                                            color = if (selected) accent else Color.Transparent,
                                            border = BorderStroke(1.5.dp, if (selected) accent else palette.textTertiary),
                                            modifier = Modifier.padding(top = 2.dp).size(16.dp),
                                        ) {
                                            if (selected) Box(contentAlignment = Alignment.Center) {
                                                Icon(Icons.Filled.Check, null, tint = palette.surface, modifier = Modifier.size(11.dp))
                                            }
                                        }
                                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                Text(
                                                    opt["label"].stringValue,
                                                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                                                )
                                                if (opt["recommended"].bool == true) {
                                                    Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
                                                        Text("推荐", style = MaterialTheme.typography.labelSmall, color = palette.ok, modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                                                    }
                                                }
                                            }
                                            opt["description"].string?.takeIf { it.isNotEmpty() }?.let { desc ->
                                                Text(desc, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        val masked = mode == "secret" || q["secret"].bool == true
                        if (masked || mode == "text" || allowCustom) {
                            val placeholder = q["custom_placeholder"].string
                                ?: if (mode == "text") "请输入回答…" else if (mode == "multi") "补充说明或自填其他选项（选填）" else "或自定义填写其他想法…"
                            OutlinedTextField(
                                value = customByQ[qid].orEmpty(),
                                onValueChange = { value ->
                                    customByQ = customByQ + (qid to value)
                                    if (mode == "single" && value.isNotBlank()) selectedByQ = selectedByQ + (qid to emptyList())
                                },
                                placeholder = { Text(placeholder, style = MaterialTheme.typography.bodySmall) },
                                enabled = !submitting,
                                singleLine = true,
                                visualTransformation = if (masked) androidx.compose.ui.text.input.PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
                                keyboardOptions = KeyboardOptions(keyboardType = if (masked) androidx.compose.ui.text.input.KeyboardType.Password else androidx.compose.ui.text.input.KeyboardType.Text, imeAction = ImeAction.Send),
                                keyboardActions = KeyboardActions(onSend = { doSubmit() }),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }
                if (kind == "secret" && targetKind !in setOf("hub_login", "hub_register", "hub_password", "model_api_key")) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        androidx.compose.material3.Checkbox(checked = saveToVault, onCheckedChange = { saveToVault = it }, enabled = !submitting && targetKind != "vault")
                        Text("保存到凭据保险箱")
                    }
                    if (saveToVault) OutlinedTextField(value = vaultName, onValueChange = { vaultName = it },
                        label = { Text("保险箱条目名称") }, singleLine = true)
                }
                deliveryError?.let { Text(it, color = palette.warn) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    TextButton(
                        enabled = !submitting && store.protocolReady,
                        onClick = {
                            localSubmitting = true
                            scope.launch {
                                try {
                                    customByQ = emptyMap()
                                    val text = if (kind == "permission") "已跳过权限确认" else "已跳过选择，由你自行处理"
                                    store.sendPromptResponse(roomID, message, emptyList(), text, skipped = true)
                                } finally { localSubmitting = false }
                            }
                        },
                    ) { Text("跳过") }
                    Button(
                        enabled = !submitting && store.protocolReady && isReady,
                        onClick = doSubmit,
                    ) {
                        Text(if (submitting) "提交中…" else prompt["submit_label"].string ?: if (kind == "permission") "确认授权" else if (kind == "confirm") "确认" else "提交选择")
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ExecutionPendingPromptCard(store: SummonStore, exec: SummonJson, request: SummonJson, onError: (String) -> Unit) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val isApproval = request["kind"].string == "approval"
    val choices = request["choices"].array.orEmpty()
    val requestId = request["request_id"].string ?: request["id"].string
    var selectedChoice by remember(requestId) { mutableStateOf("") }
    var freeText by remember(requestId) { mutableStateOf("") }
    var busy by remember(requestId) { mutableStateOf(false) }
    val currentVal = if (choices.isEmpty()) freeText.trim() else selectedChoice

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.surface,
        border = BorderStroke(0.9.dp, palette.warn.copy(alpha = 0.45f)),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Surface(shape = CircleShape, color = palette.warn.copy(alpha = 0.14f)) {
                    Text(
                        if (isApproval) "执行权限审批" else "执行会话提问",
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = palette.warn,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
                val actorId = exec["execution_actor"]["id"].string ?: exec["bot_id"].string.orEmpty()
                val engine = exec["engine"].string
                Text(
                    store.name(actorId) + (if (!engine.isNullOrEmpty()) " · $engine" else ""),
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            request["question"].string?.takeIf { it.isNotEmpty() }?.let { q ->
                Text(q, style = MaterialTheme.typography.bodySmall)
            }
            if (choices.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    choices.forEach { choice ->
                        val cid = choice["id"].stringValue
                        val label = choice["label"].string ?: cid
                        val selected = selectedChoice == cid
                        val accent = when {
                            cid == "accept" -> palette.ok
                            cid in listOf("deny", "decline", "cancel") -> Color(0xFFC44954)
                            else -> MaterialTheme.colorScheme.onSurface
                        }
                        Surface(
                            shape = CircleShape,
                            color = if (selected) accent.copy(alpha = 0.14f) else Color.Transparent,
                            border = BorderStroke(if (selected) 1.2.dp else 0.7.dp, if (selected) accent else palette.bubbleStroke),
                            modifier = Modifier.clip(CircleShape).clickable(enabled = !busy) { selectedChoice = cid },
                        ) {
                            Text(
                                label,
                                style = MaterialTheme.typography.bodySmall.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                            )
                        }
                    }
                }
            } else {
                OutlinedTextField(
                    value = freeText,
                    onValueChange = { freeText = it },
                    placeholder = { Text("输入回答…", style = MaterialTheme.typography.bodySmall) },
                    enabled = !busy,
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = {
                        if (!busy && store.protocolReady && currentVal.isNotEmpty()) {
                            busy = true
                            scope.launch {
                                try {
                                    store.submitPendingExecutionInput(
                                        target = exec["execution_ref"],
                                        controlVersion = exec["control_version"].int ?: 1,
                                        requestId = requestId,
                                        input = currentVal,
                                    )
                                    selectedChoice = ""; freeText = ""
                                } catch (failure: Exception) {
                                    onError(failure.localizedMessage ?: "提交失败")
                                } finally { busy = false }
                            }
                        }
                    }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            val skipChoiceId = choices.firstOrNull { it["id"].stringValue in listOf("cancel", "decline", "deny") }?.get("id")?.string
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                if (skipChoiceId != null) {
                    TextButton(
                        enabled = !busy && store.protocolReady,
                        onClick = {
                            busy = true
                            scope.launch {
                                try {
                                    store.submitPendingExecutionInput(
                                        target = exec["execution_ref"],
                                        controlVersion = exec["control_version"].int ?: 1,
                                        requestId = requestId,
                                        input = skipChoiceId,
                                    )
                                    selectedChoice = ""; freeText = ""
                                } catch (failure: Exception) {
                                    onError(failure.localizedMessage ?: "提交失败")
                                } finally { busy = false }
                            }
                        },
                    ) { Text("跳过") }
                }
                Button(
                    enabled = !busy && store.protocolReady && currentVal.isNotEmpty(),
                    onClick = {
                        busy = true
                        scope.launch {
                            try {
                                store.submitPendingExecutionInput(
                                    target = exec["execution_ref"],
                                    controlVersion = exec["control_version"].int ?: 1,
                                    requestId = requestId,
                                    input = currentVal,
                                )
                                selectedChoice = ""; freeText = ""
                            } catch (failure: Exception) {
                                onError(failure.localizedMessage ?: "提交失败")
                            } finally { busy = false }
                        }
                    },
                ) {
                    Text(if (busy) "提交中…" else if (isApproval) "确认审批" else "提交回答")
                }
            }
        }
    }
}

@Composable
private fun Modifier.awaitingReplyGlowBorder(active: Boolean, cornerRadius: Dp, isDark: Boolean): Modifier {
    if (!active) return this
    val transition = rememberInfiniteTransition(label = "awaitingReplyGlow")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 7500, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "awaitingReplyAngle",
    )
    val colorInts = remember(isDark) {
        if (isDark) {
            intArrayOf(
                0xFFCFA065.toInt(),
                0xFFC97B68.toInt(),
                0xFFA288BF.toInt(),
                0xFF6E9FC0.toInt(),
                0xFF6FA17D.toInt(),
                0xFFCFA065.toInt(),
            )
        } else {
            intArrayOf(
                0xFFC48B52.toInt(),
                0xFFBD7160.toInt(),
                0xFFA87D91.toInt(),
                0xFF658AA0.toInt(),
                0xFF6E9170.toInt(),
                0xFFC48B52.toInt(),
            )
        }
    }
    return this.drawWithContent {
        drawContent()
        val radiusPx = cornerRadius.toPx()
        val strokePx = 2.dp.toPx()
        val auraPx = 5.dp.toPx()
        val brush = object : androidx.compose.ui.graphics.ShaderBrush() {
            override fun createShader(size: androidx.compose.ui.geometry.Size): android.graphics.Shader {
                return android.graphics.SweepGradient(size.width / 2f, size.height / 2f, colorInts, null).apply {
                    val matrix = android.graphics.Matrix()
                    matrix.setRotate(angle, size.width / 2f, size.height / 2f)
                    setLocalMatrix(matrix)
                }
            }
        }
        drawRoundRect(
            brush = brush,
            cornerRadius = CornerRadius(radiusPx, radiusPx),
            style = Stroke(width = auraPx),
            alpha = if (isDark) 0.24f else 0.18f,
        )
        drawRoundRect(
            brush = brush,
            cornerRadius = CornerRadius(radiusPx, radiusPx),
            style = Stroke(width = strokePx),
        )
    }
}
