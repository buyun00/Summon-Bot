package org.lin0.relay

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal data class ActiveBotStatus(
    val key: String,
    val bot: SummonBot?,
    val name: String,
    val status: String,
    val ref: SummonReference?,
)

private fun formatLiveProgress(raw: String?): String {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty()) return "正在处理中"
    if (trimmed.startsWith("正在") || trimmed.startsWith("等待") || trimmed.startsWith("准备") || trimmed.startsWith("已")) {
        return trimmed
    }
    val sep = if (trimmed.first().code in 48..57 || trimmed.first().code in 65..90 || trimmed.first().code in 97..122) " " else ""
    return "正在$sep$trimmed"
}

internal data class ChatActivity(
    val roomExecutions: List<SummonJson>,
    val workingBotIDs: Set<String>,
    val activeBotItems: List<ActiveBotStatus>,
    val pendingInputExecutions: List<SummonJson>,
)

@Composable
internal fun ChatRoomContext.rememberActivity(): ChatActivity {
    val roomExecutions = store.executionsForRoom(roomID)
    val roomActivities = store.activitiesForRoom(roomID)
    val optimisticWork = store.optimisticWorkForRoom(roomID)
    val workingBotIDs = if (room?.isArchived == true) emptySet() else store.workingBotIDsForRoom(roomID)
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
    return ChatActivity(roomExecutions, workingBotIDs, activeBotItems, pendingInputExecutions)
}

internal data class ActivityTicker(
    val displayedTickerItem: ActiveBotStatus?,
    val completingTickerItem: ActiveBotStatus?,
    val safeActivityIndex: Int,
)

@Composable
internal fun ChatRoomContext.rememberTicker(activity: ChatActivity): ActivityTicker {
    val activeBotItems = activity.activeBotItems
    val workingBotIDs = activity.workingBotIDs
    val safeActivityIndex = if (activeBotItems.isEmpty()) 0 else ui.activityTickerIndex % activeBotItems.size
    val nextTickerItem = activeBotItems.getOrNull(safeActivityIndex).takeIf { roomTasks.isEmpty() && roomWorkState == null }
    val nextWorkingTickerItem = nextTickerItem?.takeIf { workingBotIDs.contains(it.key) }
    val latestWorkingTickerItem by rememberUpdatedState(nextWorkingTickerItem)
    val finishingCandidate = ui.lastWorkingTickerItem?.takeIf {
        roomTasks.isEmpty() && roomWorkState == null && !workingBotIDs.contains(it.key) && it.bot != null
    }
    val avatarContext = LocalContext.current
    val tickerMotionEnabled = paperAnimationEnabled()
    val tickerCompletionDuration = if (tickerMotionEnabled) {
        finishingCandidate?.bot?.let { PaperLibrary.completionDuration(avatarContext, it.resolvedAvatar.shape) }
    } else null
    val completingTickerItem = finishingCandidate?.takeIf { tickerCompletionDuration != null }
    val displayedTickerItem = completingTickerItem ?: nextTickerItem
    SideEffect {
        if (completingTickerItem == null) ui.lastWorkingTickerItem = nextWorkingTickerItem
    }
    LaunchedEffect(completingTickerItem?.key, tickerCompletionDuration) {
        if (tickerCompletionDuration == null) return@LaunchedEffect
        delay((tickerCompletionDuration * 1000).toLong())
        ui.lastWorkingTickerItem = latestWorkingTickerItem
    }
    return ActivityTicker(displayedTickerItem, completingTickerItem, safeActivityIndex)
}

@Composable
internal fun ChatRoomContext.ExecutionDrawer(activity: ChatActivity, visibleMessages: List<SummonMessage>, listState: LazyListState) {
    val roomExecutions = activity.roomExecutions
    val activeBotItems = activity.activeBotItems
    AnimatedVisibility(
        visible = ui.executionsExpanded,
        enter = fadeIn() + slideInVertically { it / 2 },
        exit = fadeOut(),
    ) {
        WorkPanelDrawer(
            store = store,
            roomTasks = roomTasks,
            workState = roomWorkState,
            roomExecutions = roomExecutions,
            activeBotItems = activeBotItems,
            onOpenExecution = { ref -> ui.activeExecutionRef = ref },
            onJumpPrompt = { msgId ->
                ui.executionsExpanded = false
                val index = visibleMessages.indexOfFirst { it.id == msgId }
                if (index >= 0) {
                    viewport.nearBottom = false
                    scope.launch { listState.animateScrollToItem(index + if (store.canLoadOlder(roomID)) 1 else 0) }
                }
            },
            onCancelTask = { task -> ui.confirmStopTask = task },
            onStopRoom = {
                ui.stopRoomPauseWakeups = true
                ui.confirmStopRoom = true
            },
            onApproveGate = { task ->
                scope.launch {
                    runCatching {
                        store.approveRoomGate(
                            roomID,
                            task.id,
                            gateId = task.gate?.gateId,
                            goalRevision = task.goalRevision,
                            revision = task.revision,
                            stageId = task.gate?.stageId,
                        )
                    }.onFailure { ui.localError = it.localizedMessage }
                }
            },
            onResumeTask = { task ->
                scope.launch {
                    runCatching {
                        store.resumeRoomTask(
                            roomID,
                            task.id,
                            goalRevision = task.goalRevision,
                            revision = task.revision,
                        )
                    }.onFailure { ui.localError = it.localizedMessage }
                }
            },
            onPauseWakeup = { wakeup ->
                scope.launch {
                    runCatching { store.pauseRoomWakeup(roomID, wakeup) }
                        .onFailure { ui.localError = it.localizedMessage }
                }
            },
        )
    }
}

@Composable
internal fun ChatRoomContext.ActivityBand(activeBotItems: List<ActiveBotStatus>, ticker: ActivityTicker) {
    val (displayedTickerItem, completingTickerItem, safeActivityIndex) = ticker
    LaunchedEffect(activeBotItems.map { it.key }) {
        if (activeBotItems.isEmpty()) {
            ui.activityTickerIndex = 0
            return@LaunchedEffect
        }
        if (ui.activityTickerIndex >= activeBotItems.size) ui.activityTickerIndex = 0
        if (activeBotItems.size > 1) {
            while (true) {
                delay(3200)
                ui.activityTickerIndex = (ui.activityTickerIndex + 1) % activeBotItems.size
            }
        }
    }
    val workSummary = roomWorkState?.summary
    AnimatedVisibility(
        visible = workSummary?.visible == true || (roomWorkState == null && displayedTickerItem != null),
        enter = fadeIn() + slideInVertically { it / 2 },
        exit = fadeOut(),
    ) {
        if (workSummary?.visible == true) {
            WorkStatusBand(
                summary = workSummary,
                expanded = ui.executionsExpanded,
                onToggle = { ui.executionsExpanded = !ui.executionsExpanded },
            )
        } else if (displayedTickerItem != null) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { ui.executionsExpanded = !ui.executionsExpanded }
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
                    if (ui.executionsExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                    if (ui.executionsExpanded) "收起执行过程" else "展开执行过程",
                    tint = palette.textSecondary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

@Composable
internal fun ChatRoomContext.SuspendedRuns(onOpenModels: () -> Unit) {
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
                    "provider_request_rejected" -> "模型服务拒绝了请求"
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
                                            .onSuccess { ui.localError = null }
                                            .onFailure { ui.localError = it.localizedMessage }
                                    }
                                }) { Text("重试") }
                            }
                            TextButton(onClick = {
                                scope.launch {
                                    runCatching { store.dismissSuspendedRun(roomID, run["bot_id"].string, run["run_id"].string) }
                                        .onSuccess { ui.localError = null }
                                        .onFailure { ui.localError = it.localizedMessage }
                                }
                            }) { Text("忽略", color = palette.textSecondary) }
                        }
                    }
                }
            }
        }
    }
}
