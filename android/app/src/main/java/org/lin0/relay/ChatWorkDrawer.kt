package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

private val LIVE_EXECUTION_STATUSES = setOf("opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input")

private fun SummonStore.toLiveExecItem(ex: SummonJson): AndroidWorkLiveExecItem {
    val exId = ex["execution_ref"]["id"].string ?: ex["id"].string ?: ex.hashCode().toString()
    val botId = ex["execution_actor"]["id"].string ?: ex["bot_id"].string
    val eng = formatWorkEngineLabel(ex)
    val actorName = botId?.let { name(it) } ?: eng
    val status = ex["status"].stringValue
    val isWait = status in setOf("needs_input", "awaiting_input")
    val summaryText = if (isWait) {
        ex["waiting_reason"].string?.takeIf(String::isNotBlank)
            ?: ex["pending_requests"].array?.firstOrNull()?.get("question")?.string?.takeIf(String::isNotBlank)
            ?: "等待输入"
    } else {
        ex["work_summary"].string?.trim()?.takeIf(String::isNotBlank)
            ?: ex["live_progress"].string?.trim()?.takeIf(String::isNotBlank)
            ?: "$eng 运行中"
    }
    val isHeavy = ex["is_heavy"].bool != false
    val startedMs = parseWorkIsoMillis(ex["created_at"].string)
    return AndroidWorkLiveExecItem(
        id = exId,
        actorName = actorName,
        summaryText = summaryText,
        isWarn = isWait,
        isLive = !isWait,
        isHeavy = isHeavy,
        startedAtMs = if (!isWait) startedMs else null,
        execRef = SummonReference.parse(ex["execution_ref"]),
    )
}

private fun groupWorkSessions(
    store: SummonStore,
    roomTasks: List<SummonRoomTask>,
    liveExecs: List<SummonJson>,
): Pair<List<AndroidWorkGoalModel>, List<AndroidWorkLiveExecItem>> {
    val boundSessionIds = mutableSetOf<String>()
    val goals = roomTasks.map { task ->
        val sessionSet = task.sessionIds.toSet()
        val matched = liveExecs.filter { ex ->
            ex["task_id"].string == task.id || ex["execution_ref"]["id"].string?.let { it in sessionSet } == true
        }
        matched.forEach { ex -> ex["execution_ref"]["id"].string?.let(boundSessionIds::add) }
        val items = matched.map(store::toLiveExecItem)
        val heavy = items.filter { it.isHeavy }
        AndroidWorkGoalModel(
            task = task,
            matchedCount = matched.size,
            displayExecs = heavy.ifEmpty { items.take(1) },
        )
    }

    val unboundItems = liveExecs.mapNotNull { ex ->
        val exId = ex["execution_ref"]["id"].string ?: return@mapNotNull null
        if (exId in boundSessionIds) return@mapNotNull null
        store.toLiveExecItem(ex)
    }
    val heavyLoose = unboundItems.filter { it.isHeavy }
    val looseExecs = heavyLoose.ifEmpty { unboundItems }
    return goals to looseExecs
}

private class GoalControls(
    val palette: SummonPalette,
    val store: SummonStore,
    val multiGoal: Boolean,
    val singleGoal: SummonRoomTask?,
    val singleGoalIdle: Boolean,
    val hasMoreThanOne: Boolean,
    val isGateLocked: Boolean,
    val onCancelTask: (SummonRoomTask) -> Unit,
    val onStopRoom: () -> Unit,
    expanded: MutableState<Set<String>>,
) {
    var expandedDoneGoalIds by expanded
}

@Composable
internal fun WorkPanelDrawer(
    store: SummonStore,
    roomTasks: List<SummonRoomTask>,
    workState: SummonRoomWorkState?,
    roomExecutions: List<SummonJson>,
    activeBotItems: List<ActiveBotStatus>,
    onJumpPrompt: (String) -> Unit,
    onCancelTask: (SummonRoomTask) -> Unit,
    onStopRoom: () -> Unit,
    onApproveGate: (SummonRoomTask) -> Unit,
    onResumeTask: (SummonRoomTask) -> Unit,
    onPauseWakeup: (SummonRoomWorkWakeup) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val expanded = remember { mutableStateOf(setOf<String>()) }

    val openPrompts = workState?.openPrompts.orEmpty()
    val liveExecs = (workState?.liveExecutions ?: roomExecutions)
        .filter { it["status"].stringValue in LIVE_EXECUTION_STATUSES && it["execution_ref"]["kind"].string == "session" }
        .sortedByDescending { it["updated_at"].string ?: it["created_at"].string.orEmpty() }
    val wakeups = workState?.activeWakeups.orEmpty()
    val lockedTask = roomTasks.firstOrNull { it.isGateLocked }
    val stalledTask = if (lockedTask == null) roomTasks.firstOrNull { it.stalled } else null
    val (goals, looseExecs) = groupWorkSessions(store, roomTasks, liveExecs)
    val fallbackLive = if (goals.isEmpty() && looseExecs.isEmpty()) activeBotItems else emptyList()

    if (goals.isEmpty() && looseExecs.isEmpty() && fallbackLive.isEmpty() && openPrompts.isEmpty() && wakeups.isEmpty()) return

    val multiGoal = goals.size > 1
    val hasMoreThanOne = multiGoal || (goals.size + looseExecs.size) > 1 || wakeups.isNotEmpty()
    val singleGoal = if (goals.size == 1) goals[0].task else null
    val singleGoalIdle = singleGoal != null && singleGoal.status == "waiting" && !singleGoal.isGateLocked && goals[0].matchedCount == 0
    val controls = GoalControls(
        palette, store, multiGoal, singleGoal, singleGoalIdle, hasMoreThanOne, lockedTask != null,
        onCancelTask, onStopRoom, expanded,
    )
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.glassPill,
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
    ) {
        Column(
            Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            WorkPrompt(openPrompts, onJumpPrompt)
            Column(
                Modifier.fillMaxWidth().heightIn(max = 280.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                goals.forEachIndexed { idx, model ->
                    if (idx > 0) HorizontalDivider(color = palette.hairline.copy(alpha = 0.55f))
                    controls.GoalRow(model, idx)
                }
                controls.OtherSessions(goals, looseExecs, fallbackLive)
            }
            Wakeups(wakeups, onPauseWakeup)
            ContinueGoal(lockedTask, stalledTask, onApproveGate, onResumeTask)
        }
    }
}

@Composable
private fun WorkPrompt(openPrompts: List<SummonOpenPrompt>, onJumpPrompt: (String) -> Unit) {
    val palette = LocalSummonPalette.current
    if (openPrompts.isNotEmpty()) {
        val prompt = openPrompts.first()
        val promptLabel = prompt.title?.takeIf(String::isNotBlank)
            ?: prompt.preview?.takeIf(String::isNotBlank)
            ?: "点击查看"
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = palette.warn.copy(alpha = 0.10f),
            border = BorderStroke(0.7.dp, palette.warn.copy(alpha = 0.28f)),
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .clickable { onJumpPrompt(prompt.messageId) },
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                WorkStatusDot(isWarn = true, isLive = false)
                Text(
                    "待你确认 · $promptLabel",
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = palette.warn,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text("查看 ›", style = MaterialTheme.typography.labelSmall, color = palette.warn.copy(alpha = 0.85f))
            }
        }
    }
}

@Composable
private fun GoalControls.GoalRow(model: AndroidWorkGoalModel, idx: Int) {
    val task = model.task
    val steps = task.steps
    val livenessState = task.liveness?.state
        ?: if (model.displayExecs.isNotEmpty()) "working" else if (task.isWaiting) "waiting" else "idle"
    val isGoalLive = livenessState == "working" && !task.isGateLocked && task.status != "completed"
    val isGoalWarn = task.status != "completed" && !isGoalLive
    Column(Modifier.fillMaxWidth().padding(vertical = 2.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        GoalHeader(idx, model, isGoalLive, isGoalWarn)
        when {
            task.status == "completed" -> {
                val hasIncomplete = steps.any { it.status != "done" }
                Text(
                    if (hasIncomplete && steps.isNotEmpty()) "✓ 已结案（保留未完成/跳过阶段真实状态）" else "✓ 已完成交付",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.ok,
                    modifier = Modifier.padding(start = 14.dp),
                )
                if (hasIncomplete && steps.isNotEmpty()) {
                    GoalStages(model, livenessState, isGoalWarn = false)
                }
            }
            steps.size > 1 -> GoalStages(model, livenessState, isGoalWarn)
            else -> {
                Box(Modifier.padding(start = 12.dp)) {
                    WorkActiveStageInner(
                        task = task,
                        displayExecs = model.displayExecs,
                        livenessState = livenessState,
                    )
                }
            }
        }
    }
}

@Composable
private fun GoalControls.GoalHeader(idx: Int, model: AndroidWorkGoalModel, isGoalLive: Boolean, isGoalWarn: Boolean) {
    val task = model.task
    val progText = formatAndroidGoalProgress(task)
    val isIdleWaiting = task.status == "waiting" && !task.isGateLocked && model.matchedCount == 0
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            WorkStatusDot(isWarn = isGoalWarn, isLive = isGoalLive)
            Text(
                task.title,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (progText.isNotEmpty()) {
                Text(progText, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1)
            }
        }
        if (multiGoal) {
            Text(
                if (isIdleWaiting) "关闭" else "取消",
                style = MaterialTheme.typography.labelSmall,
                color = palette.textSecondary,
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable { onCancelTask(task) }
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
        if (idx == 0) {
            WorkOverflowMenuButton(
                singleGoal = singleGoal,
                singleGoalIdle = singleGoalIdle,
                hasMoreThanOne = hasMoreThanOne,
                isGateLocked = isGateLocked,
                onCancelTask = onCancelTask,
                onStopRoom = onStopRoom,
            )
        }
    }
}

@Composable
private fun GoalControls.GoalStages(model: AndroidWorkGoalModel, livenessState: String, isGoalWarn: Boolean) {
    val task = model.task
    val steps = task.steps
    val doneStages = steps.filter { it.status == "done" }
    val skippedStages = steps.filter { it.status == "skipped" }
    val inProgressStages = steps.filter { it.status == "in_progress" }
    val blockedOrWaitingStages = steps.filter { it.status == "waiting" || it.status == "blocked" }
    val activeStages = inProgressStages + blockedOrWaitingStages
    val pendingStages = steps.filter { it.status == "pending" }
    val doneExpanded = task.id in expandedDoneGoalIds

    Column(
        Modifier.fillMaxWidth().padding(start = 12.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (activeStages.isNotEmpty()) {
            ActiveStagesCard(activeStages, isGoalWarn) {
                WorkActiveStageInner(task, model.displayExecs, livenessState)
            }
        } else {
            WorkActiveStageInner(
                task = task,
                displayExecs = model.displayExecs,
                livenessState = livenessState,
            )
        }
        if (pendingStages.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                pendingStages.forEach { st ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text("○", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                        Text(
                            st.title,
                            style = MaterialTheme.typography.labelSmall,
                            color = palette.textSecondary.copy(alpha = 0.85f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        val pendingHint = st.gateHint
                        if (!pendingHint.isNullOrBlank()) {
                            Surface(
                                shape = CircleShape,
                                color = palette.warn.copy(alpha = 0.12f),
                            ) {
                                Text(
                                    pendingHint,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = palette.warn,
                                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
        if (skippedStages.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                skippedStages.forEach { st ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text("⊘", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                        Text(
                            "${st.title}（已跳过）",
                            style = MaterialTheme.typography.labelSmall,
                            color = palette.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
        CompletedStages(doneStages, task, doneExpanded)
    }
}

@Composable
private fun GoalControls.CompletedStages(doneStages: List<SummonTaskStep>, task: SummonRoomTask, doneExpanded: Boolean) {
    if (doneStages.isNotEmpty()) {
        if (doneStages.size == 1 && !doneExpanded) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Text("✓", style = MaterialTheme.typography.labelSmall, color = palette.ok)
                Text(
                    doneStages[0].title,
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(6.dp))
                        .clickable {
                            expandedDoneGoalIds = if (doneExpanded) {
                                expandedDoneGoalIds - task.id
                            } else {
                                expandedDoneGoalIds + task.id
                            }
                        }
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Text("✓", style = MaterialTheme.typography.labelSmall, color = palette.ok)
                    Text(
                        "已完成 ${doneStages.size} 个阶段",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                    )
                    Text(
                        if (doneExpanded) "▾" else "▸",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textTertiary,
                    )
                }
                if (doneExpanded) {
                    Column(
                        Modifier.padding(start = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        doneStages.forEach { st ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                Text("✓", style = MaterialTheme.typography.labelSmall, color = palette.ok.copy(alpha = 0.85f))
                                Text(
                                    st.title,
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

@Composable
private fun GoalControls.ActiveStagesCard(activeStages: List<SummonTaskStep>, isGoalWarn: Boolean, content: @Composable () -> Unit) {
    val hasAnyWarn = isGoalWarn || activeStages.any { it.status == "waiting" || it.status == "blocked" }
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = palette.surface.copy(alpha = 0.55f),
        border = BorderStroke(
            0.7.dp,
            if (hasAnyWarn) palette.warn.copy(alpha = 0.32f) else palette.bubbleStroke,
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            Modifier.padding(horizontal = 9.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            activeStages.forEach { stage ->
                val ownerName = stage.owner
                    ?.takeIf { it.isNotBlank() && it != "user" }
                    ?.let { store.name(it) }
                    .orEmpty()
                val stageWarn = stage.status != "in_progress" || isGoalWarn
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        Modifier.weight(1f),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            "●",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (stageWarn) palette.warn else palette.ok,
                        )
                        Text(
                            stage.title,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (ownerName.isNotEmpty()) {
                            Text(
                                ownerName,
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textSecondary,
                                maxLines = 1,
                            )
                        }
                    }
                    val activeHint = stage.gateHint
                    if (!activeHint.isNullOrBlank()) {
                        Surface(
                            shape = CircleShape,
                            color = palette.warn.copy(alpha = 0.12f),
                        ) {
                            Text(
                                activeHint,
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.warn,
                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                            )
                        }
                    }
                }
            }
            content()
        }
    }
}

@Composable
private fun GoalControls.OtherSessions(
    goals: List<AndroidWorkGoalModel>,
    looseExecs: List<AndroidWorkLiveExecItem>,
    fallbackLive: List<ActiveBotStatus>,
) {
    if (looseExecs.isNotEmpty()) {
        if (goals.isNotEmpty()) HorizontalDivider(color = palette.hairline.copy(alpha = 0.55f))
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    if (goals.isEmpty()) "正在执行" else "其他活进程",
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.textSecondary,
                )
                Spacer(Modifier.weight(1f))
                if (goals.isEmpty()) {
                    WorkOverflowMenuButton(
                        singleGoal = null,
                        singleGoalIdle = false,
                        hasMoreThanOne = hasMoreThanOne,
                        isGateLocked = isGateLocked,
                        onCancelTask = onCancelTask,
                        onStopRoom = onStopRoom,
                    )
                }
            }
            looseExecs.forEach { ex ->
                WorkLiveExecRow(exec = ex, indented = false)
            }
        }
    }

    if (fallbackLive.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            fallbackLive.forEachIndexed { idx, item ->
                Row(
                    Modifier.fillMaxWidth().padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    WorkStatusDot(isWarn = false, isLive = true)
                    Text(
                        "${item.name} · ${item.status}",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (idx == 0 && goals.isEmpty() && looseExecs.isEmpty()) {
                        WorkOverflowMenuButton(
                            singleGoal = null,
                            singleGoalIdle = false,
                            hasMoreThanOne = hasMoreThanOne,
                            isGateLocked = false,
                            onCancelTask = onCancelTask,
                            onStopRoom = onStopRoom,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Wakeups(wakeups: List<SummonRoomWorkWakeup>, onPauseWakeup: (SummonRoomWorkWakeup) -> Unit) {
    val palette = LocalSummonPalette.current
    if (wakeups.isNotEmpty()) {
        HorizontalDivider(color = palette.hairline)
        Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
            wakeups.forEach { w ->
                val label = w.note?.takeIf(String::isNotBlank) ?: "${w.botName.orEmpty()} 定时提醒"
                val due = formatWorkNextDue(w.nextDue)
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        if (due.isNotEmpty()) "⏰ $label · $due" else "⏰ $label",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        "关闭",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                        modifier = Modifier
                            .clip(CircleShape)
                            .clickable { onPauseWakeup(w) }
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun ContinueGoal(
    lockedTask: SummonRoomTask?,
    stalledTask: SummonRoomTask?,
    onApproveGate: (SummonRoomTask) -> Unit,
    onResumeTask: (SummonRoomTask) -> Unit,
) {
    val palette = LocalSummonPalette.current
    if (lockedTask != null) {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = palette.ok,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .clickable { onApproveGate(lockedTask) },
        ) {
            Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                Text("继续下一阶段", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = Color.White)
            }
        }
    } else if (stalledTask != null) {
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = palette.ok,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .clickable { onResumeTask(stalledTask) },
        ) {
            Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                Text("继续", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = Color.White)
            }
        }
    }
}
