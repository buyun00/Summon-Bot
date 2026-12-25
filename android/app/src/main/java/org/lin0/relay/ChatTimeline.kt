package org.lin0.relay

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

internal data class ChatTimeline(
    val visibleMessages: List<SummonMessage>,
    val handoffsByTask: Map<String, List<SummonTaskHandoff>>,
    val lastBotMsgIdByTask: Map<String, String>,
    val lastAvatarBySender: Map<String, String>,
    val hubLiveQuestions: List<Pair<SummonRoom, SummonPendingPrompt>>,
    val hubLiveIdeas: List<SummonJson>,
    val showHubLiveQuestions: Boolean,
    val showHubLiveIdeas: Boolean,
)

@Composable
internal fun ChatRoomContext.rememberTimeline(hubFilter: String): ChatTimeline {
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
    val hubLiveQuestions = remember(isHub, store.rooms, store.shelvedRooms) {
        if (!isHub) emptyList()
        else (store.rooms + store.shelvedRooms).filter { !it.isArchived && !it.isHub }.flatMap { r ->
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
        val foldedBySignpost = if (isHub) {
            messages.flatMap { it.card?.takeIf { c -> c["kind"].string == "focus_handoff" }?.get("folded_message_ids")?.array.orEmpty().mapNotNull { id -> id.string } }.toSet()
        } else emptySet()
        messages.filter { msg ->
            if (msg.isInternalOnly) false
            else if (!msg.foldedIntoRoomId.isNullOrBlank() || msg.id in foldedBySignpost) false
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
    val lastAvatarBySender = remember(visibleMessages) { lastVisibleAvatars(visibleMessages) }
    return ChatTimeline(
        visibleMessages, handoffsByTask, lastBotMsgIdByTask, lastAvatarBySender,
        hubLiveQuestions, hubLiveIdeas, showHubLiveQuestions, showHubLiveIdeas,
    )
}

private fun lastVisibleAvatars(visibleMessages: List<SummonMessage>): Map<String, String> =
    buildMap<String, String> {
        visibleMessages.forEachIndexed { idx, msg ->
            if (msg.isOwn || msg.card != null) return@forEachIndexed
            val prev = if (idx > 0) visibleMessages[idx - 1] else null
            val curInst = parseSummonDate(msg.createdAt)
            val prevInst = parseSummonDate(prev?.createdAt)
            val gap = if (curInst != null && prevInst != null) curInst.epochSecond - prevInst.epochSecond else null
            val showDivider = idx == 0 || (gap != null && gap >= 300L)
            val isGrouped = !showDivider && prev?.card == null && prev?.senderId == msg.senderId && (gap == null || gap in 0L..120L)
            if (!isGrouped) put(msg.senderId, msg.id)
        }
    }

@Composable
internal fun ChatRoomContext.ObserveTimeline(listState: LazyListState, dragging: Boolean, visibleMessages: List<SummonMessage>) {
    LaunchedEffect(roomID) { store.selectRoom(roomID) }
    DisposableEffect(roomID) {
        onDispose { store.deactivateRoom(roomID) }
    }
    LaunchedEffect(visibleMessages.lastOrNull()?.stableListID, ui.sentRevision) {
        val last = listState.layoutInfo.totalItemsCount - 1
        if (viewport.nearBottom && last >= 0) listState.animateScrollToItem(last)
    }
    LaunchedEffect(dragging, listState.canScrollForward) {
        if (dragging || !listState.canScrollForward) viewport.nearBottom = !listState.canScrollForward
    }
    LaunchedEffect(roomID) {
        snapshotFlow { listState.layoutInfo.let { Triple(it.viewportEndOffset, it.totalItemsCount, it.visibleItemsInfo.lastOrNull()?.size) } }
            .distinctUntilChanged().collect {
                if (viewport.nearBottom && !listState.isScrollInProgress && listState.layoutInfo.totalItemsCount > 0) {
                    listState.scrollToItem(listState.layoutInfo.totalItemsCount - 1)
                }
            }
    }
    LaunchedEffect(roomID, visibleMessages) {
        val byKey = visibleMessages.associateBy { it.stableListID }
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String } }
            .distinctUntilChanged()
            .collect {
                delay(600L)
                if (listState.isScrollInProgress) return@collect
                val settledKeys = listState.layoutInfo.visibleItemsInfo.mapNotNull { it.key as? String }
                val visibleMsgs = settledKeys.mapNotNull { byKey[it] }
                val metas = visibleMsgs
                    .flatMap { it.effectiveDeliveryMetas }
                    .distinctBy { "${it.resultId}:v${it.resultRevision}" }
                val maxSeq = visibleMsgs.mapNotNull { it.sequence }.maxOrNull()
                if (metas.isNotEmpty() || (maxSeq != null && maxSeq > 0)) {
                    store.reportVisibilitySnapshot(roomID, lastReadSeq = maxSeq, visibleResults = metas)
                }
            }
    }
}

private fun Modifier.chatEdgeFade(topBarClearance: Dp, bottomClearance: Dp): Modifier =
    this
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
        }

@Composable
internal fun ChatRoomContext.Stream(
    timeline: ChatTimeline,
    listState: LazyListState,
    topBarClearance: Dp,
    bottomClearance: Dp,
    onJumpRoom: ((String) -> Unit)?,
) {
    val visibleMessages = timeline.visibleMessages
    val hubLiveQuestions = timeline.hubLiveQuestions
    val hubLiveIdeas = timeline.hubLiveIdeas
    val showHubLiveQuestions = timeline.showHubLiveQuestions
    val showHubLiveIdeas = timeline.showHubLiveIdeas
    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize().chatEdgeFade(topBarClearance, bottomClearance),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topBarClearance + 8.dp, bottom = bottomClearance),
    ) {
        if (visibleMessages.isEmpty() && !showHubLiveQuestions && !showHubLiveIdeas && !store.isLoading) {
            item {
                if (isHub && ui.hubFilter != "all") {
                    Column(Modifier.padding(top = 70.dp, start = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("当前没有该类型记录", color = palette.textSecondary)
                        OutlinedButton(onClick = { ui.hubFilter = "all" }) { Text("查看全部") }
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
            StreamRow(timeline, index, message, onJumpRoom)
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
}

@Composable
private fun ChatRoomContext.StreamRow(
    timeline: ChatTimeline,
    index: Int,
    message: SummonMessage,
    onJumpRoom: ((String) -> Unit)?,
) {
    val visibleMessages = timeline.visibleMessages
    val handoffsByTask = timeline.handoffsByTask
    val lastBotMsgIdByTask = timeline.lastBotMsgIdByTask
    val lastAvatarBySender = timeline.lastAvatarBySender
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
        MessageRow(
            store = store,
            roomID = roomID,
            message = message,
            previousId = previous?.id,
            grouped = grouped,
            attachedHandoffs = attachedHandoffs,
            isLatestAvatarForSender = lastAvatarBySender[message.senderId] == message.id,
            onReply = { store.setDraftReply(message.id, roomID) },
        )
    }
}
