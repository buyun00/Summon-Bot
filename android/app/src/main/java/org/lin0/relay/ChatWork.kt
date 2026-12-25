package org.lin0.relay

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.MoreHoriz
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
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
import kotlinx.coroutines.delay

internal fun isAndroidIdleWaitingTask(task: SummonRoomTask): Boolean =
    task.status == "waiting" && !task.isGateLocked && (task.liveness?.liveSessionCount ?: 0) == 0

internal data class AndroidWorkLiveExecItem(
    val id: String,
    val actorName: String,
    val summaryText: String,
    val isWarn: Boolean,
    val isLive: Boolean,
    val isHeavy: Boolean,
    val startedAtMs: Long? = null,
    val execRef: SummonReference? = null,
)

internal data class AndroidWorkGoalModel(
    val task: SummonRoomTask,
    val matchedCount: Int,
    val displayExecs: List<AndroidWorkLiveExecItem>,
)

internal fun formatAndroidGoalProgress(task: SummonRoomTask): String {
    val gateTotal = task.gate?.total
    if (gateTotal != null && gateTotal > 0) {
        return "${minOf(gateTotal, task.gate.current ?: 0)}/$gateTotal"
    }
    if (task.steps.size > 1) {
        if (task.status == "completed") {
            val doneOnly = task.steps.count { it.status == "done" }
            val skippedOnly = task.steps.count { it.status == "skipped" }
            if (doneOnly == task.steps.size) return "${task.steps.size}/${task.steps.size} 阶段"
            return if (skippedOnly > 0) {
                "已结案 · 完成 $doneOnly/${task.steps.size}（跳过 $skippedOnly）"
            } else {
                "已结案 · 完成 $doneOnly/${task.steps.size}"
            }
        }
        val activeIdx = task.progress?.currentStepIndex ?: minOf(task.steps.size, task.doneCount + 1)
        return "阶段 $activeIdx/${task.steps.size}"
    }
    val progTotal = task.progress?.total
    if (progTotal != null && progTotal > 1) {
        if (task.status == "completed") {
            val done = task.progress.done ?: progTotal
            return if (done >= progTotal) "$progTotal/$progTotal 阶段" else "已结案 · 完成 $done/$progTotal"
        }
        val activeIdx = task.progress.currentStepIndex ?: minOf(progTotal, (task.progress.done ?: 0) + 1)
        return "阶段 $activeIdx/$progTotal"
    }
    return ""
}

internal fun parseWorkIsoMillis(raw: String?): Long? {
    if (raw.isNullOrBlank()) return null
    return runCatching { java.time.Instant.parse(raw).toEpochMilli() }.getOrNull()
}

internal fun formatWorkEngineLabel(exec: SummonJson): String {
    if (exec["kind"].string == "conversation") return "内部对话"
    return exec["engine"].string?.trim()?.takeIf { it.isNotEmpty() } ?: "执行"
}

internal fun formatWorkNextDue(ms: Long?): String {
    if (ms == null || ms <= 0L) return ""
    val diffSec = maxOf(0L, (ms - System.currentTimeMillis()) / 1000L)
    if (diffSec < 60L) return "即将执行"
    val min = ((diffSec + 30L) / 60L).toInt()
    if (min < 60) return "${min}m 后"
    val h = min / 60
    val rem = min % 60
    return if (rem > 0) "${h}h ${rem}m 后" else "${h}h 后"
}

@Composable
internal fun WorkStatusDot(isWarn: Boolean, isLive: Boolean) {
    val palette = LocalSummonPalette.current
    val color = if (isWarn) palette.warn else palette.ok
    Box(Modifier.size(10.dp), contentAlignment = Alignment.Center) {
        if (isLive) {
            val transition = rememberInfiniteTransition(label = "workDotPulse")
            val progress by transition.animateFloat(
                initialValue = 0f,
                targetValue = 1f,
                animationSpec = infiniteRepeatable(
                    animation = tween(durationMillis = 1400, easing = LinearEasing),
                    repeatMode = RepeatMode.Restart,
                ),
                label = "workDotHalo",
            )
            Box(
                Modifier
                    .size((7f + 6f * progress).dp)
                    .clip(CircleShape)
                    .background(color.copy(alpha = 0.35f * (1f - progress))),
            )
        }
        Box(Modifier.size(7.dp).clip(CircleShape).background(color))
    }
}

@Composable
private fun WorkElapsedClockText(startedAtMs: Long) {
    val palette = LocalSummonPalette.current
    var nowMs by remember(startedAtMs) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(startedAtMs) {
        while (true) {
            nowMs = System.currentTimeMillis()
            delay(1000L)
        }
    }
    val sec = maxOf(0L, (nowMs - startedAtMs) / 1000L)
    val label = if (sec >= 3600L) {
        String.format(java.util.Locale.US, "%d:%02d:%02d", sec / 3600L, (sec % 3600L) / 60L, sec % 60L)
    } else {
        String.format(java.util.Locale.US, "%d:%02d", sec / 60L, sec % 60L)
    }
    Text(label, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
}

@Composable
internal fun WorkStatusBand(
    summary: SummonRoomWorkSummary,
    expanded: Boolean,
    onToggle: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    val isWarn = summary.isWarn
    val railProgress = summary.railPct?.let { (it.toFloat().coerceIn(4f, 100f)) / 100f }
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = palette.glassPill,
        border = BorderStroke(0.7.dp, if (isWarn) palette.warn.copy(alpha = 0.4f) else palette.bubbleStroke),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp)
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onToggle),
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
                WorkStatusDot(isWarn = isWarn, isLive = summary.live)
                Text(
                    summary.title,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!summary.progress.isNullOrBlank()) {
                    Text(
                        summary.progress,
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                        maxLines = 1,
                    )
                }
                if (!summary.detail.isNullOrBlank()) {
                    Text("·", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                    Text(
                        summary.detail,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (isWarn) palette.warn else palette.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                if (summary.live && summary.startedAt != null && summary.startedAt > 0L) {
                    WorkElapsedClockText(summary.startedAt)
                }
                Icon(
                    if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                    if (expanded) "收起任务" else "展开任务",
                    tint = palette.textSecondary,
                    modifier = Modifier.size(16.dp),
                )
            }
            if (railProgress != null) {
                LinearProgressIndicator(
                    progress = { railProgress },
                    modifier = Modifier.fillMaxWidth().height(2.dp).clip(CircleShape),
                    color = if (isWarn) palette.warn else palette.ok,
                    trackColor = palette.quotaTrack,
                )
            }
        }
    }
}

@Composable
internal fun WorkOverflowMenuButton(
    singleGoal: SummonRoomTask?,
    singleGoalIdle: Boolean,
    hasMoreThanOne: Boolean,
    isGateLocked: Boolean,
    onCancelTask: (SummonRoomTask) -> Unit,
    onStopRoom: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    var menuOpen by remember { mutableStateOf(false) }
    Box {
        IconButton(
            onClick = { menuOpen = true },
            modifier = Modifier.size(26.dp),
        ) {
            Icon(Icons.Filled.MoreHoriz, "更多操作", tint = palette.textSecondary, modifier = Modifier.size(16.dp))
        }
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            if (singleGoal != null && (singleGoalIdle || hasMoreThanOne)) {
                DropdownMenuItem(
                    text = {
                        Text(
                            if (singleGoalIdle) (if (hasMoreThanOne) "关闭此项" else "关闭任务") else "取消当前项",
                            color = Color(0xFFE53935),
                        )
                    },
                    onClick = {
                        menuOpen = false
                        onCancelTask(singleGoal)
                    },
                )
            }
            DropdownMenuItem(
                text = {
                    Text(
                        when {
                            isGateLocked -> "结束任务"
                            singleGoalIdle -> if (hasMoreThanOne) "停止全部" else "停止本群"
                            hasMoreThanOne -> "停止全部"
                            else -> "停止任务"
                        },
                        color = Color(0xFFE53935),
                    )
                },
                onClick = {
                    menuOpen = false
                    onStopRoom()
                },
            )
        }
    }
}

@Composable
internal fun WorkLiveExecRow(
    exec: AndroidWorkLiveExecItem,
    indented: Boolean,
) {
    val palette = LocalSummonPalette.current
    val rowMod = Modifier
        .fillMaxWidth()
        .padding(start = if (indented) 12.dp else 2.dp, top = 4.dp, bottom = 4.dp)
    Row(
        modifier = rowMod,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        WorkStatusDot(isWarn = exec.isWarn, isLive = exec.isLive)
        Text(
            "${exec.actorName} · ${exec.summaryText}",
            style = MaterialTheme.typography.labelSmall,
            color = if (exec.isWarn) palette.warn else palette.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (exec.isLive && exec.startedAtMs != null && exec.startedAtMs > 0L) {
            WorkElapsedClockText(exec.startedAtMs)
        }
    }
}

@Composable
internal fun WorkActiveStageInner(
    task: SummonRoomTask,
    displayExecs: List<AndroidWorkLiveExecItem>,
    livenessState: String,
) {
    val palette = LocalSummonPalette.current
    when {
        displayExecs.isNotEmpty() -> {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                displayExecs.forEach { ex ->
                    WorkLiveExecRow(exec = ex, indented = true)
                }
            }
        }
        task.isGateLocked -> {
            Text(
                "● ${task.gate?.reason?.takeIf(String::isNotBlank) ?: "已完成当前阶段，等你确认"}",
                style = MaterialTheme.typography.labelSmall,
                color = palette.warn,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 12.dp),
            )
        }
        task.stalled || livenessState == "stalled" || livenessState == "quiet" -> {
            val mins = maxOf(1, ((task.liveness?.silentMs ?: 120_000L) / 60_000L).toInt())
            Text(
                "无运行进程 · $mins 分钟没动静",
                style = MaterialTheme.typography.labelSmall,
                color = palette.warn,
                modifier = Modifier.padding(start = 12.dp),
            )
        }
        task.status == "waiting" -> {
            Text(
                task.waitingReason?.takeIf(String::isNotBlank) ?: "等待中",
                style = MaterialTheme.typography.labelSmall,
                color = palette.warn,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 12.dp),
            )
        }
        !task.liveSummary.isNullOrBlank() -> {
            Text(
                task.liveSummary,
                style = MaterialTheme.typography.labelSmall,
                color = palette.textSecondary,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 12.dp),
            )
        }
    }
}
