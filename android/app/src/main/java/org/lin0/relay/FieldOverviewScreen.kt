package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

private class FieldActions {
    var loading by mutableStateOf(false)
    var busyId by mutableStateOf<String?>(null)
    var error by mutableStateOf<String?>(null)
}

private class FieldOverview(
    val store: SummonStore,
    val scope: CoroutineScope,
    val palette: SummonPalette,
    val form: FieldActions,
    val onOpenRoom: (String) -> Unit,
    val onBack: () -> Unit,
) {
    fun reload() {
        with(form) {
            scope.launch {
                loading = true
                try {
                    store.loadFieldOverview()
                    error = null
                } catch (failure: Exception) {
                    error = failure.localizedMessage ?: "读取后台动态失败"
                } finally {
                    loading = false
                }
            }
        }
    }

    fun tensionTypeLabel(type: String): String = when (type) {
        "cognitive" -> "认知"
        "action" -> "动作"
        "interaction" -> "交互"
        else -> ""
    }

    fun mandateStatusLabel(status: String): String = when (status) {
        "draft" -> "待确认"
        "active" -> "生效中"
        "paused" -> "已暂停"
        "revoked" -> "已撤销"
        "expired" -> "已过期"
        "superseded" -> "已替代"
        else -> status.ifBlank { "未知" }
    }

    fun domainLabel(domain: String): String = when (domain) {
        "external.watch" -> "外部追踪"
        "capability" -> "能力与引擎"
        "team.reflect" -> "团队复盘"
        "personal.rhythm" -> "个人节奏"
        "host.onboarding" -> "初始配置"
        "room.work" -> "群内协作"
        else -> domain.ifBlank { "事项" }
    }
}

@Composable
internal fun FieldOverviewScreen(
    store: SummonStore,
    onOpenRoom: (String) -> Unit,
    onBack: () -> Unit,
    embedded: Boolean = true,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val form = remember { FieldActions() }
    with(FieldOverview(store, scope, palette, form, onOpenRoom, onBack)) {
        LaunchedEffect(store.activeNodeID, store.protocolReady) {
            if (store.protocolReady) reload()
        }

        val overview = store.fieldOverview
        val tensions = overview["tensions"].array.orEmpty()
        val mandates = overview["mandates"].array.orEmpty()
        val ideas = overview["ideas"].array.orEmpty()
        val followUpActions = overview["follow_up_actions"].array.orEmpty()
        val activeExperiments = overview["active_experiments"].array.orEmpty()
        val subscriptions = overview["subscriptions"].array.orEmpty()
        val recentDecisions = overview["recent_decisions"].array.orEmpty()
        val cogSummary = overview["cognition_summary"]
        val budgetLedger = overview["budget_ledger"]
        val pulse = overview["recent_pulse"].array.orEmpty()
        val wakeStats = overview["wake_stats"]
        val proactive = if (overview["proactive_settings"].obj != null) overview["proactive_settings"] else store.proactiveSettings
        SummonDetailsPage("后台运行诊断", onBack, embedded = embedded) {
            form.error?.let { SummonError(it) }
            Preferences(wakeStats, cogSummary, budgetLedger, proactive)
            Experiments(activeExperiments)
            FollowUpActions(followUpActions)
            Mandates(mandates)
            Tensions(tensions)
            Ideas(ideas)
            Subscriptions(subscriptions)
            RecentDecisions(recentDecisions)
            if (pulse.isNotEmpty()) {
                Text("脱敏跨群状态信号", style = MaterialTheme.typography.titleMedium)
                pulse.forEach { item ->
                    Text(
                        item["summary"].string ?: item["tag"].string.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.textSecondary,
                    )
                }
            }
        }
    }
}

@Composable
private fun FieldOverview.Preferences(
    wakeStats: SummonJson,
    cogSummary: SummonJson,
    budgetLedger: SummonJson,
    proactive: SummonJson,
) {
    with(form) {
        val implicitEnabled = proactive["implicit_proactive_enabled"].bool != false
        val l4ShadowEnabled = proactive["l4_shadow_enabled"].bool == true
        val quietEnabled = proactive["quiet_hours"]["enabled"].bool != false
        val quietStart = proactive["quiet_hours"]["start"].string ?: "23:00"
        val quietEnd = proactive["quiet_hours"]["end"].string ?: "08:00"
        val todayCalls = budgetLedger["today"]["calls"].int ?: 0
        val todayTokens = (budgetLedger["today"]["measured_tokens"].int ?: 0) + (budgetLedger["today"]["estimated_tokens"].int ?: 0)
        val activeRes = budgetLedger["active_autonomous_reservations"].int ?: 0
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("自主运行与勿扰控制", style = MaterialTheme.typography.titleSmall)
                Text(
                    "近 1 小时轻瞄 ${wakeStats["glances_last_hour"].int ?: 0} 次 · 后台处理 ${wakeStats["private_mains_last_hour"].int ?: 0} 次 · 熔断：${if (wakeStats["tripped"].bool == true) "冷却中" else "正常"}",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textSecondary,
                )
                Text(
                    "外部事件 ${cogSummary["external_event_tensions"].int ?: 0} · 任务跟进 ${cogSummary["followup_tensions"].int ?: 0} · 自主发现 ${cogSummary["autonomous_discoveries"].int ?: 0} · 影子 ${cogSummary["shadow_decisions"].int ?: 0}",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                )
                Text(
                    "今日自主调用 $todayCalls 次 · 消耗 $todayTokens tok · 在途预留 $activeRes 项",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                )
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("允许后台隐式发现与主动提醒", style = MaterialTheme.typography.bodyMedium)
                    Switch(checked = implicitEnabled, onCheckedChange = { checked ->
                        scope.launch {
                            runCatching {
                                store.updateProactiveSettings(mapOf("implicit_proactive_enabled" to SummonJson.Bool(checked)))
                            }.onFailure { error = it.localizedMessage }
                        }
                    })
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("L4 影子评估（严格只读，仅记录不执行）", style = MaterialTheme.typography.bodyMedium)
                    Switch(checked = l4ShadowEnabled, onCheckedChange = { checked ->
                        scope.launch {
                            runCatching {
                                store.updateProactiveSettings(mapOf("l4_shadow_enabled" to SummonJson.Bool(checked)))
                            }.onFailure { error = it.localizedMessage }
                        }
                    })
                }
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("全局勿扰（$quietStart–$quietEnd）", style = MaterialTheme.typography.bodyMedium)
                    Switch(checked = quietEnabled, onCheckedChange = { checked ->
                        scope.launch {
                            runCatching {
                                store.updateProactiveSettings(mapOf(
                                    "quiet_hours" to SummonJson.obj(
                                        "enabled" to SummonJson.Bool(checked),
                                        "start" to SummonJson.Str(quietStart),
                                        "end" to SummonJson.Str(quietEnd),
                                    ),
                                ))
                            }.onFailure { error = it.localizedMessage }
                        }
                    })
                }
            }
        }
    }
}

@Composable
private fun FieldOverview.Tensions(tensions: List<SummonJson>) {
    with(form) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("正在留心的事项（${tensions.size}）", style = MaterialTheme.typography.titleMedium)
            TextButton(enabled = !loading, onClick = { reload() }) { Text(if (loading) "刷新中…" else "刷新") }
        }
        if (tensions.isEmpty()) {
            Text(
                if (loading) "正在读取…" else "当前没有在盯的后台事项，系统保持零定时静默待命。",
                style = MaterialTheme.typography.bodySmall,
                color = palette.textSecondary,
            )
        } else {
            tensions.forEach { item ->
                val id = item["id"].string.orEmpty()
                val rev = item["revision"].int
                val domain = item["domain"].string.orEmpty()
                val typeTag = tensionTypeLabel(item["tension_type"].string.orEmpty())
                val subject = item["subject"].string.orEmpty()
                val summary = item["summary"].string.orEmpty()
                val roomId = item["room_id"].string
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = palette.surfaceElevated,
                    border = BorderStroke(0.8.dp, palette.bubbleStroke),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("${domainLabel(domain)}${if (typeTag.isNotBlank()) " · $typeTag" else ""}${if (subject.isNotBlank()) " · $subject" else ""}", style = MaterialTheme.typography.labelMedium, color = palette.textSecondary, modifier = Modifier.weight(1f))
                            TextButton(enabled = busyId != id, onClick = {
                                busyId = id
                                scope.launch {
                                    runCatching { store.dismissFieldTension(id, rev) }
                                        .onFailure { error = it.localizedMessage }
                                    busyId = null
                                }
                            }) { Text("不再盯") }
                        }
                        Text(summary, style = MaterialTheme.typography.bodyMedium)
                        item["wait_reason"].string?.takeIf { it.isNotBlank() }?.let { waitReason ->
                            Text("等待条件：$waitReason", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                        }
                        roomId?.let { rid -> store.room(rid) }?.let { targetRoom ->
                            TextButton(onClick = { onBack(); onOpenRoom(targetRoom.id) }) {
                                Text("群：${targetRoom.name}")
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FieldOverview.Mandates(mandates: List<SummonJson>) {
    Text("常驻自主授权 · Mandates（${mandates.size}）", style = MaterialTheme.typography.titleMedium)
    if (mandates.isEmpty()) {
        Text("暂无常驻自主授权。", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
    } else {
        mandates.forEach { item ->
            val id = item["id"].string.orEmpty()
            val version = item["version"].int
            val status = item["status"].string.orEmpty()
            val title = item["title"].string ?: id
            val summary = item["summary"].string ?: item["goal_summary"].string ?: item["scope_summary"].string.orEmpty()
            val runs = item["usage_ledger"]["total_runs"].int ?: 0
            val minutes = item["usage_ledger"]["total_minutes"].double?.toInt() ?: 0
            val freqMax = item["frequency_limit"]["max_per_period"].int
            val freqHrs = item["frequency_limit"]["period_hours"].int
            val freqLabel = if (freqMax != null && freqHrs != null) "每 ${freqHrs}h 最多 ${freqMax} 次" else "不限频"
            val durLimit = item["duration_limit_minutes"].int
            val durLabel = durLimit?.let { "单次≤${it}m" } ?: "不限时"
            val validUntil = item["valid_until"].string ?: item["expires_at"].string.orEmpty()
            val expiryLabel = if (validUntil.isNotBlank()) "到期 ${validUntil.take(10)}" else "长期有效"
            val maxCost = item["resources"]["max_cost_usd"].double ?: 0.0
            val allowedList = item["allowed_actions"].array.orEmpty().mapNotNull { it.string }
            val forbiddenList = item["forbidden_actions"].array.orEmpty().mapNotNull { it.string }
            val deliveryTarget = item["delivery_target"].string.orEmpty()
            val termsSummary = listOf(
                if (allowedList.isNotEmpty()) "允许：${allowedList.joinToString("、")}" else "",
                if (forbiddenList.isNotEmpty()) "禁止：${forbiddenList.joinToString("、")}" else "",
                if (deliveryTarget.isNotBlank()) "交付至：$deliveryTarget" else "",
            ).filter { it.isNotBlank() }.joinToString(" · ")
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.8.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                        Text("${mandateStatusLabel(status)} · v${version ?: 1}", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                    }
                    if (summary.isNotBlank()) Text(summary, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                    if (termsSummary.isNotBlank()) Text(termsSummary, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                    Text(
                        "已执行 $runs 次 · $minutes 分钟 · $freqLabel · $durLabel · $expiryLabel · ${if (maxCost > 0.0) String.format("预算上限 $%.2f", maxCost) else "禁止额外付费"}",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                    )
                    MandateActions(id, version, status)
                }
            }
        }
    }
}

@Composable
private fun FieldOverview.MandateActions(id: String, version: Int?, status: String) {
    with(form) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (status == "draft") {
                Button(enabled = busyId != id, onClick = {
                    busyId = id
                    scope.launch {
                        runCatching {
                            store.actOnMandate(id, "confirm", version)
                            store.loadFieldOverview()
                        }.onFailure { error = it.localizedMessage }
                        busyId = null
                    }
                }) { Text("确认授权") }
            }
            if (status == "active") {
                TextButton(enabled = busyId != id, onClick = {
                    busyId = id
                    scope.launch {
                        runCatching {
                            store.actOnMandate(id, "pause", version)
                            store.loadFieldOverview()
                        }.onFailure { error = it.localizedMessage }
                        busyId = null
                    }
                }) { Text("暂停") }
            }
            if (status == "paused") {
                Button(enabled = busyId != id, onClick = {
                    busyId = id
                    scope.launch {
                        runCatching {
                            store.actOnMandate(id, "resume", version)
                            store.loadFieldOverview()
                        }.onFailure { error = it.localizedMessage }
                        busyId = null
                    }
                }) { Text("恢复") }
            }
            if (status == "draft" || status == "active" || status == "paused") {
                TextButton(enabled = busyId != id, onClick = {
                    busyId = id
                    scope.launch {
                        runCatching {
                            store.actOnMandate(id, "revoke", version)
                            store.loadFieldOverview()
                        }.onFailure { error = it.localizedMessage }
                        busyId = null
                    }
                }) { Text("撤销") }
            }
        }
    }
}

@Composable
private fun FieldOverview.Ideas(ideas: List<SummonJson>) {
    with(form) {
        Text("后台建议 · Ideas（${ideas.size}）", style = MaterialTheme.typography.titleMedium)
        if (ideas.isEmpty()) {
            Text("暂无新的后台改进建议。", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
        } else {
            ideas.forEach { item ->
                val id = item["id"].string.orEmpty()
                val title = item["title"].string ?: "协作建议"
                val summary = item["summary"].string.orEmpty()
                val suggested = item["suggested_action"].string.orEmpty()
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = palette.surfaceElevated,
                    border = BorderStroke(0.8.dp, palette.bubbleStroke),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(title, style = MaterialTheme.typography.titleSmall)
                        if (summary.isNotBlank()) Text(summary, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                        if (suggested.isNotBlank()) Text("建议动作：$suggested", style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(enabled = busyId != id, onClick = {
                                busyId = id
                                scope.launch {
                                    runCatching {
                                        val dispatchedRoom = store.actOnFieldIdea(id, "adopt")
                                        if (!dispatchedRoom.isNullOrBlank()) {
                                            onBack()
                                            onOpenRoom(dispatchedRoom)
                                        }
                                    }.onFailure { error = it.localizedMessage }
                                    busyId = null
                                }
                            }) { Text("采纳并执行") }
                            TextButton(enabled = busyId != id, onClick = {
                                busyId = id
                                scope.launch {
                                    runCatching { store.actOnFieldIdea(id, "snooze") }
                                        .onFailure { error = it.localizedMessage }
                                    busyId = null
                                }
                            }) { Text("稍后") }
                            TextButton(enabled = busyId != id, onClick = {
                                busyId = id
                                scope.launch {
                                    runCatching { store.actOnFieldIdea(id, "dismiss") }
                                        .onFailure { error = it.localizedMessage }
                                    busyId = null
                                }
                            }) { Text("忽略") }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FieldOverview.Experiments(experiments: List<SummonJson>) {
    if (experiments.isEmpty()) return
    Text("L5 受托实验 · Experiments（${experiments.size}）", style = MaterialTheme.typography.titleMedium)
    experiments.forEach { item ->
        val title = item["title"].string ?: item["experiment_id"].string.orEmpty()
        val status = item["status"].string.orEmpty()
        val verdict = item["evaluation_verdict"].string.orEmpty()
        val objective = item["objective"].string.orEmpty()
        val observed = item["observed_result"].string.orEmpty()
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                    Text(if (verdict.isNotBlank()) "$status · $verdict" else status, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                }
                if (objective.isNotBlank()) Text(objective, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                if (observed.isNotBlank()) Text("实测：$observed", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
            }
        }
    }
}

@Composable
private fun FieldOverview.FollowUpActions(actions: List<SummonJson>) {
    if (actions.isEmpty()) return
    with(form) {
        Text("可恢复后续动作（${actions.size}）", style = MaterialTheme.typography.titleMedium)
        actions.forEach { item ->
            val id = item["id"].string.orEmpty()
            val kind = item["action_kind"].string ?: "action"
            val status = item["status"].string.orEmpty()
            val summary = item["summary"].string ?: item["target_id"].string.orEmpty()
            val retryReason = item["retry_reason"].string.orEmpty()
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.8.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("$kind · $status", style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(1f))
                        if (id.isNotBlank()) {
                            TextButton(enabled = busyId != id, onClick = {
                                busyId = id
                                scope.launch {
                                    runCatching { store.cancelFieldAction(id) }
                                        .onFailure { error = it.localizedMessage }
                                    busyId = null
                                }
                            }) { Text("取消") }
                        }
                    }
                    if (summary.isNotBlank()) Text(summary, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                    if (retryReason.isNotBlank()) Text("说明：$retryReason", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                }
            }
        }
    }
}

@Composable
private fun FieldOverview.Subscriptions(subscriptions: List<SummonJson>) {
    if (subscriptions.isEmpty()) return
    Text("外部来源订阅（${subscriptions.size}）", style = MaterialTheme.typography.titleMedium)
    subscriptions.forEach { item ->
        val sourceId = item["source_id"].string.orEmpty()
        val sourceType = item["source_type"].string.orEmpty()
        val desc = item["description"].string.orEmpty()
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(sourceId, style = MaterialTheme.typography.titleSmall)
                    Text(if (item["enabled"].bool == false) "已停用" else sourceType, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                }
                if (desc.isNotBlank()) Text(desc, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
            }
        }
    }
}

@Composable
private fun FieldOverview.RecentDecisions(decisions: List<SummonJson>) {
    if (decisions.isEmpty()) return
    Text("近期认知决策与校正（${minOf(decisions.size, 10)}）", style = MaterialTheme.typography.titleMedium)
    decisions.take(10).forEach { item ->
        val isShadow = item["shadow"].bool == true
        val dType = item["decision_type"].string ?: "reflection"
        val rationale = item["rationale"].string ?: item["abandon_reason"].string ?: item["ai_introduced_choice"].string.orEmpty()
        val outcomes = item["outcomes"].array?.size ?: 0
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text("${if (isShadow) "影子" else "正式"} · $dType", style = MaterialTheme.typography.labelMedium)
                    if (outcomes > 0) Text("已校正 $outcomes", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                }
                if (rationale.isNotBlank()) Text(rationale, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
            }
        }
    }
}
