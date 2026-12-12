package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.roundToInt

private fun SummonJson.modelNumber(): Double? = (this as? SummonJson.Num)?.value?.takeIf { it.isFinite() }
private fun modelMoney(value: SummonJson): String {
    val amount = value["amount"].modelNumber() ?: return "—"
    return runCatching { NumberFormat.getCurrencyInstance(Locale.CHINA).apply { currency = Currency.getInstance(value["currency"].stringValue.ifBlank { "USD" }); maximumFractionDigits = 2 }.format(amount) }.getOrElse { "$amount ${value["currency"].stringValue}" }
}
private class ModelBrandCatalog(context: android.content.Context) {
    private val data = SummonJson.parse(context.assets.open("ai-brands.json").bufferedReader().use { it.readText() })
    fun brand(item: SummonJson): String {
        val engineIds = item["engineIds"].array.orEmpty().map { it.stringValue.lowercase() }
        val brandLower = item["brand"].stringValue.lowercase()
        val shortLower = item["shortLabel"].stringValue.lowercase()
        val hint = "$brandLower $shortLower ${item["kind"].stringValue} ${item["id"].stringValue} ${engineIds.joinToString(" ")}".lowercase()
        if ("opencode" in hint || brandLower == "go" || shortLower == "go") return "opencode"
        if ("agy" in hint || "antigravity" in hint) return "gemini"
        if (item["role"].stringValue == "executor" || (engineIds.isNotEmpty() && item["connectionIds"].array.orEmpty().isEmpty())) {
            if ("codex" in hint) return "codex"
            if ("claude" in hint) return "claudecode"
            if ("grok" in hint) return "grok"
            if ("opencode" in hint) return "opencode"
        }
        val model = item["model"].stringValue.lowercase()
        for (rule in data["models"].array.orEmpty()) {
            val pair = rule.array.orEmpty()
            if (pair.size == 2 && Regex(pair[0].stringValue).containsMatchIn(model)) return pair[1].stringValue
        }
        for (key in listOf("brand", "shortLabel", "provider", "kind")) data["aliases"][item[key].stringValue.lowercase()].string?.let { return it }
        val host = runCatching { java.net.URI(item["baseUrl"].stringValue).host?.lowercase() }.getOrNull()
        for (entry in data["hosts"].array.orEmpty()) { val pair = entry.array.orEmpty(); if (pair.size == 2 && (host == pair[0].stringValue || host?.endsWith(".${pair[0].stringValue}") == true)) return pair[1].stringValue }
        return "ai"
    }
}
private object ModelBrandCache {
    @Volatile private var catalog: ModelBrandCatalog? = null
    private val resourceIds = java.util.concurrent.ConcurrentHashMap<String, Int>()

    fun catalog(context: android.content.Context): ModelBrandCatalog =
        catalog ?: synchronized(this) {
            catalog ?: ModelBrandCatalog(context.applicationContext).also { catalog = it }
        }

    fun drawableId(context: android.content.Context, brand: String): Int =
        resourceIds.getOrPut(brand) {
            val app = context.applicationContext
            app.resources.getIdentifier("ai_$brand", "drawable", app.packageName)
        }
}
@Composable private fun ModelBrand(item: SummonJson, modifier: Modifier = Modifier.size(24.dp), tint: Color = LocalSummonPalette.current.ok) {
    val context = LocalContext.current
    val brand = remember(item) { ModelBrandCache.catalog(context).brand(item) }
    val resource = remember(brand) { ModelBrandCache.drawableId(context, brand) }
    Image(painterResource(if (resource != 0) resource else R.drawable.ai_ai), null, modifier, colorFilter = ColorFilter.tint(tint))
}
fun modelTankDisplayLabel(tank: SummonJson): String {
    for (key in listOf("shortLabel", "brand", "label", "name")) {
        val value = tank[key].stringValue.trim()
        if (value.isNotEmpty()) return value
    }
    return "额度"
}
fun modelQuotaTanks(summary: SummonJson): List<SummonJson> {
    val tanks = summary["tanks"].array.orEmpty()
    if (tanks.isNotEmpty()) return tanks
    val chat = summary["chat"]
    return if (chat is SummonJson.Obj) listOf(chat) else emptyList()
}
data class ModelSidebarSlot(val tank: SummonJson, val roleLabel: String)
fun modelQuotaSidebarSlots(summary: SummonJson): List<ModelSidebarSlot> {
    val tanks = modelQuotaTanks(summary)
    if (tanks.isEmpty()) return emptyList()
    val rawSlots = summary["sidebarSlots"].array.orEmpty()
    if (rawSlots.isNotEmpty()) {
        val resolved = rawSlots.mapNotNull { entry ->
            val tid = entry["tankId"].stringValue
            val match = tanks.firstOrNull { it["id"].stringValue == tid }
            match?.let { ModelSidebarSlot(it, entry["roleLabel"].stringValue) }
        }.take(2)
        if (resolved.isNotEmpty()) return resolved
    }
    return tanks.take(2).mapIndexed { idx, tank ->
        val role = tank["sidebarRole"].stringValue.ifBlank {
            if (idx == 0 && tank["connectionIds"].array.orEmpty().isNotEmpty()) "聊天"
            else if (tank["engineIds"].array.orEmpty().isNotEmpty()) "主引擎"
            else ""
        }
        ModelSidebarSlot(tank, role)
    }
}

private fun parseIsoEpochMillis(raw: String?): Long? {
    if (raw.isNullOrBlank()) return null
    return runCatching { java.time.Instant.parse(raw).toEpochMilli() }.getOrNull()
}

private fun modelCooldownShort(cooldown: SummonJson): String {
    val untilMs = parseIsoEpochMillis(cooldown["until"].string)
    val diffMs = if (untilMs != null) {
        untilMs - System.currentTimeMillis()
    } else {
        cooldown["remaining_ms"].modelNumber()?.toLong() ?: 0L
    }
    if (diffMs <= 0L) return ""
    val mins = ceil(diffMs / 60_000.0).toInt().coerceAtLeast(1)
    if (mins < 60) return "${mins}m"
    val h = mins / 60
    val m = mins % 60
    return if (m > 0) "${h}h${m}m" else "${h}h"
}

private data class ModelCardMetrics(
    val isCooldown: Boolean = false,
    val cooldownText: String = "",
    val isBalance: Boolean = false,
    val balanceText: String = "",
    val isLoading: Boolean = false,
    val isError: Boolean = false,
    val fiveHourPercent: Double? = null,
    val weeklyPercent: Double? = null,
    val singlePercent: Double? = null,
    val singleTag: String = "余",
    val isLow: Boolean = false,
    val isStale: Boolean = false,
)
private fun modelWindowDuration(window: SummonJson): Int? {
    window["durationMinutes"].int?.let { return it }
    val name = window["name"].stringValue
    if (Regex("每周|周额|week", RegexOption.IGNORE_CASE).containsMatchIn(name)) return 10080
    if (Regex("5\\s*小时|5\\s*hour", RegexOption.IGNORE_CASE).containsMatchIn(name)) return 300
    if (Regex("每日|day|daily", RegexOption.IGNORE_CASE).containsMatchIn(name)) return 1440
    if (Regex("每月|month", RegexOption.IGNORE_CASE).containsMatchIn(name)) return 43200
    return null
}
private fun modelWindowShortTag(window: SummonJson): String = when (modelWindowDuration(window)) {
    300 -> "5h"
    10080 -> "周"
    1440 -> "日"
    43200 -> "月"
    else -> "余"
}
private fun modelCardMetrics(item: SummonJson): ModelCardMetrics {
    val usage = item["usage"]
    val status = item["status"].stringValue.ifBlank { usage["status"].stringValue }
    val stale = item["stale"].bool == true || usage["stale"].bool == true
    val coolShort = modelCooldownShort(item["cooldown"])
    if (status == "cooling_down" || item["kind"].stringValue == "cooldown" || coolShort.isNotEmpty()) {
        return ModelCardMetrics(
            isCooldown = true,
            cooldownText = coolShort.ifBlank { "冷却中" },
            isLow = true,
            isStale = stale,
        )
    }
    val windows = usage["windows"].array.orEmpty().filter { it["remainingPercent"].modelNumber() != null }
    val primaryPool = windows.filter { it["limitId"].stringValue in setOf("primary", "codex") }
    val primary = primaryPool.ifEmpty { windows }
    val weekly = primary.firstOrNull { modelWindowDuration(it) == 10080 }
    val fiveHour = primary.firstOrNull { modelWindowDuration(it) == 300 }
    val money = usage["balances"].array.orEmpty() + listOfNotNull(usage["balance"].takeIf { it is SummonJson.Obj })
    val balanceStr = item["balanceLabel"].stringValue.ifBlank {
        money.firstOrNull { (it["amount"].modelNumber() ?: 0.0) > 0.0 }?.let(::modelMoney)
            ?: money.firstOrNull()?.let(::modelMoney)
            ?: ""
    }
    if (status == "loading" && windows.isEmpty() && balanceStr.isEmpty()) {
        return ModelCardMetrics(isLoading = true, isStale = stale)
    }
    if (item["kind"].stringValue == "balance" || (windows.isEmpty() && balanceStr.isNotEmpty())) {
        return ModelCardMetrics(isBalance = true, balanceText = balanceStr.ifBlank { "余额" }, isStale = stale)
    }
    if (status == "error" && windows.isEmpty() && balanceStr.isEmpty()) {
        return ModelCardMetrics(isError = true, isLow = true, isStale = stale)
    }
    val h5 = fiveHour?.get("remainingPercent")?.modelNumber()?.coerceIn(0.0, 100.0)
    val wk = weekly?.get("remainingPercent")?.modelNumber()?.coerceIn(0.0, 100.0)
    if (h5 != null || wk != null) {
        val low = (h5 != null && h5 <= 15.0) || (wk != null && wk <= 15.0) || item["alert"].bool == true
        return ModelCardMetrics(fiveHourPercent = h5, weeklyPercent = wk, isLow = low, isStale = stale)
    }
    val only = primary.firstOrNull()
    val onlyPct = only?.get("remainingPercent")?.modelNumber()?.coerceIn(0.0, 100.0)
        ?: item["primaryPercent"].modelNumber()?.coerceIn(0.0, 100.0)
    if (onlyPct != null) {
        val tag = if (only != null) modelWindowShortTag(only) else "余"
        return ModelCardMetrics(singlePercent = onlyPct, singleTag = tag, isLow = onlyPct <= 15.0 || item["alert"].bool == true, isStale = stale)
    }
    if (status == "loading" || usage !is SummonJson.Obj) return ModelCardMetrics(isLoading = true, isStale = stale)
    return ModelCardMetrics(isError = true, isLow = item["alert"].bool == true, isStale = stale)
}

@Composable private fun ModelMiniBar(label: String, percent: Double, isWeekly: Boolean = false) {
    val palette = LocalSummonPalette.current
    val clamped = percent.coerceIn(0.0, 100.0)
    val isLow = clamped <= 15.0
    val fillColor = when {
        isLow -> palette.warn
        isWeekly -> palette.ok.copy(alpha = 0.76f)
        else -> palette.ok
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, fontSize = 9.5.sp, lineHeight = 12.sp, color = palette.textSecondary, modifier = Modifier.width(14.dp), maxLines = 1)
        Box(Modifier.weight(1f).height(3.5.dp).clip(CircleShape).background(palette.quotaTrack)) {
            Box(Modifier.fillMaxWidth((clamped / 100.0).toFloat()).fillMaxHeight().clip(CircleShape).background(fillColor))
        }
        Text(
            "${clamped.roundToInt()}%",
            fontSize = 10.sp,
            lineHeight = 12.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (isLow) palette.warn else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.8f),
            textAlign = TextAlign.End,
            modifier = Modifier.width(26.dp),
            maxLines = 1,
        )
    }
}

@Composable fun ModelQuotaCard(
    item: SummonJson,
    roleLabel: String = "",
    modifier: Modifier = Modifier,
    isSelected: Boolean = false,
    showsRolePill: Boolean = false,
    onClick: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    val m = modelCardMetrics(item)
    val title = modelTankDisplayLabel(item)
    val cardBg = when {
        isSelected -> palette.selectionBg
        palette.isDark -> Color.White.copy(alpha = 0.055f)
        else -> palette.glassPill
    }
    val borderColor = if (isSelected) palette.ok else palette.hairline
    Surface(
        shape = RoundedCornerShape(11.dp),
        color = cardBg,
        border = BorderStroke(if (isSelected) 1.2.dp else 0.8.dp, borderColor),
        modifier = modifier
            .alpha(if (m.isStale) 0.72f else 1f)
            .clip(RoundedCornerShape(11.dp))
            .clickable(onClick = onClick)
            .semantics { contentDescription = "$title $roleLabel 查看额度" },
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 7.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                ModelBrand(item, Modifier.size(13.dp), tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.78f))
                Text(
                    title,
                    fontSize = 11.sp,
                    lineHeight = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (roleLabel.isNotBlank()) {
                    if (showsRolePill) {
                        Text(
                            roleLabel,
                            fontSize = 9.sp,
                            lineHeight = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = palette.ok,
                            maxLines = 1,
                            modifier = Modifier
                                .background(palette.ok.copy(alpha = 0.14f), CircleShape)
                                .padding(horizontal = 5.dp, vertical = 1.dp),
                        )
                    } else {
                        Text(roleLabel, fontSize = 9.sp, lineHeight = 12.sp, color = palette.textSecondary, maxLines = 1)
                    }
                }
            }
            when {
                m.isCooldown -> {
                    Text(
                        "冷却 ${m.cooldownText}",
                        fontSize = 12.sp,
                        lineHeight = 15.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.error,
                        maxLines = 1,
                    )
                    Box(Modifier.fillMaxWidth().height(3.5.dp).clip(CircleShape).background(MaterialTheme.colorScheme.error.copy(alpha = 0.8f)))
                }
                m.isLoading -> {
                    Row(Modifier.heightIn(min = 24.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        CircularProgressIndicator(Modifier.size(11.dp), color = palette.ok, strokeWidth = 1.6.dp)
                        Text("读取中…", fontSize = 10.sp, color = palette.textSecondary, maxLines = 1)
                    }
                }
                m.isBalance -> {
                    Text(
                        m.balanceText,
                        fontSize = 13.5.sp,
                        lineHeight = 16.sp,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text("API 余额", fontSize = 9.5.sp, lineHeight = 12.sp, color = palette.textSecondary, maxLines = 1)
                }
                m.isError -> {
                    Box(Modifier.heightIn(min = 24.dp), contentAlignment = Alignment.CenterStart) {
                        Text("暂不可用", fontSize = 10.5.sp, color = palette.textSecondary, maxLines = 1)
                    }
                }
                m.fiveHourPercent != null && m.weeklyPercent != null -> {
                    Column(verticalArrangement = Arrangement.spacedBy(3.5.dp)) {
                        ModelMiniBar("5h", m.fiveHourPercent, isWeekly = false)
                        ModelMiniBar("周", m.weeklyPercent, isWeekly = true)
                    }
                }
                else -> {
                    val pct = m.fiveHourPercent ?: m.weeklyPercent ?: m.singlePercent
                    if (pct != null) {
                        val tag = when {
                            m.fiveHourPercent != null -> "5h"
                            m.weeklyPercent != null -> "周"
                            else -> m.singleTag
                        }
                        val low = pct <= 15.0
                        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                "${pct.roundToInt()}%",
                                fontSize = 13.5.sp,
                                lineHeight = 16.sp,
                                fontWeight = FontWeight.Bold,
                                color = if (low) palette.warn else MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                            )
                            Text(tag, fontSize = 9.5.sp, color = palette.textSecondary, maxLines = 1)
                        }
                        Box(Modifier.fillMaxWidth().height(3.5.dp).clip(CircleShape).background(palette.quotaTrack)) {
                            Box(Modifier.fillMaxWidth((pct / 100.0).toFloat()).fillMaxHeight().clip(CircleShape).background(if (low) palette.warn else palette.ok))
                        }
                    } else {
                        Box(Modifier.heightIn(min = 24.dp), contentAlignment = Alignment.CenterStart) {
                            Text("已连接", fontSize = 10.5.sp, color = palette.textSecondary, maxLines = 1)
                        }
                    }
                }
            }
        }
    }
}

@Composable fun ModelUsageDetails(item: SummonJson) {
    val palette = LocalSummonPalette.current
    val usage = item["usage"]
    val usesLabels = item["uses"].array.orEmpty().mapNotNull { it["label"].string?.takeIf { s -> s.isNotBlank() } }
    val titleText = item["name"].stringValue.ifBlank { modelTankDisplayLabel(item) }
    val identity = item["identity"].stringValue
    val subtitle = listOfNotNull(
        usesLabels.takeIf { it.isNotEmpty() }?.joinToString(" · "),
        identity.takeIf { it.isNotBlank() },
    ).joinToString(" · ").ifBlank { item["model"].stringValue }
    val coolShort = modelCooldownShort(item["cooldown"])
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        ModelBrand(item, Modifier.size(28.dp))
        Column {
            Text(titleText, style = MaterialTheme.typography.titleMedium)
            if (subtitle.isNotBlank()) Text(subtitle, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
        }
    }
    if (coolShort.isNotEmpty()) {
        Text("配额冷却中（剩余约 $coolShort）", color = palette.warn, style = MaterialTheme.typography.bodySmall)
    }
    (usage["balances"].array.orEmpty() + listOfNotNull(usage["balance"].takeIf { it is SummonJson.Obj })).forEach { Text(modelMoney(it), style = MaterialTheme.typography.headlineSmall, color = palette.ok) }
    usage["windows"].array.orEmpty().forEach { window ->
        val remaining = window["remainingPercent"].modelNumber()
        val barColor = if (remaining != null && remaining <= 15.0) palette.warn else palette.ok
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(window["name"].stringValue); Text(remaining?.let { "${it.roundToInt()}% 剩余" } ?: "—", color = barColor) }
        if (remaining != null) LinearProgressIndicator(progress = { (remaining / 100).coerceIn(0.0, 1.0).toFloat() }, modifier = Modifier.fillMaxWidth(), color = barColor)
        if (window["resetsAt"].stringValue.isNotBlank()) Text("重置：${window["resetsAt"].stringValue}", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    }
    if (usage["credits"].modelNumber() != null) Text("附加点数 ${usage["credits"].stringValue} credits", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    if (usage["unlimited"].bool == true) Text("额外额度不设限", color = palette.ok)
    if (usage["status"].stringValue == "not_connected") Text(usage["note"].stringValue.ifBlank { "未登录" }, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "unconfigured") Text("配置后自动读取额度", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "loading") Text("正在读取额度…", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["unsupported"].bool == true || usage["status"].stringValue == "unsupported") Text(usage["note"].stringValue.ifBlank { "已连接 · 未提供额度接口" }, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "shared") Text(usage["note"].stringValue, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "error") Text(if (usage["stale"].bool == true) "上次读取 · 当前暂未更新" else usage["error"].stringValue.ifBlank { "暂时无法读取" }, color = palette.warn)
    else if (usage["windows"].array.orEmpty().isEmpty() && usage["balances"].array.orEmpty().isEmpty() && usage["balance"] !is SummonJson.Obj && usage["status"].stringValue != "cooling_down") Text("供应商未返回额度数值", color = palette.textSecondary)
    if (usage["checkedAt"].stringValue.isNotBlank()) Text("更新于 ${usage["checkedAt"].stringValue}", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
}

@Composable fun ModelQuotaDetailsScreen(
    store: SummonStore,
    role: String,
    onBack: () -> Unit,
    onOpenModels: () -> Unit,
    embedded: Boolean = false,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val allTanks = modelQuotaTanks(store.modelSummary)
    var selectedId by remember(role) { mutableStateOf(role) }
    var refreshing by remember { mutableStateOf(false) }
    val item = allTanks.firstOrNull { it["id"].stringValue == selectedId }
        ?: allTanks.firstOrNull()
        ?: store.modelSummary[role]
    val title = "全部额度"
    val renderBody: @Composable ColumnScope.() -> Unit = {
        if (allTanks.isNotEmpty()) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("全部额度（${allTanks.size}）", color = palette.textSecondary, style = MaterialTheme.typography.labelMedium)
                TextButton(enabled = !refreshing, onClick = {
                    scope.launch {
                        refreshing = true
                        try { store.refreshModelUsage(true) } finally { refreshing = false }
                    }
                }) { Text(if (refreshing) "刷新中…" else "刷新") }
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                allTanks.chunked(2).forEach { rowTanks ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        rowTanks.forEach { tank ->
                            val tid = tank["id"].stringValue
                            ModelQuotaCard(
                                item = tank,
                                roleLabel = tank["sidebarRole"].stringValue,
                                modifier = Modifier.weight(1f),
                                isSelected = tid == item["id"].stringValue,
                                showsRolePill = true,
                            ) {
                                selectedId = tid
                            }
                        }
                        if (rowTanks.size == 1 && allTanks.size > 1) {
                            Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
            HorizontalDivider(color = palette.hairline)
        }
        ModelUsageDetails(item)
        HorizontalDivider(color = palette.hairline)
        TextButton(onClick = onOpenModels, modifier = Modifier.fillMaxWidth()) { Text("模型与本机工具") }
    }
    if (embedded) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            renderBody()
            Spacer(Modifier.height(16.dp))
        }
    } else {
        Scaffold(
            containerColor = palette.background,
            topBar = {
                Row(
                    Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回") }
                    Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                }
            },
        ) { padding ->
            Column(
                Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                renderBody()
            }
        }
    }
}

private fun sortAndroidEngines(items: List<SummonJson>): List<SummonJson> {
    val order = listOf("agy", "codex", "opencode", "claude-code", "grok-build")
    fun rank(id: String) = order.indexOf(id).let { if (it >= 0) it else order.size }
    return items.sortedWith(
        compareByDescending<SummonJson> { it["available"].bool == true }
            .thenByDescending { it["installed"].bool == true }
            .thenBy { rank(it["id"].stringValue) }
            .thenBy { it["id"].stringValue }
    )
}

private fun isVisionUnsupported(conn: SummonJson): Boolean =
    conn["vision"]["status"].stringValue == "unsupported"

private fun formatModelTestNotice(res: SummonJson): Pair<String, Boolean> {
    val ms = res["latencyMs"].int ?: 0
    val model = res["model"].stringValue
    val suffix = if (model.isNotBlank()) " ($model)" else ""
    return when (res["vision"]["status"].stringValue) {
        "unsupported" -> "连通 ${ms}ms · 实测不支持看图，仅可用于快读/观察$suffix" to true
        "supported" -> "连通 ${ms}ms · 支持看图$suffix" to false
        else -> "连通正常（${ms}ms）$suffix" to false
    }
}

private fun defaultApiDraft(): SummonJson = SummonJson.obj(
    "kind" to SummonJson.Str("api"),
    "name" to SummonJson.Str(""),
    "provider" to SummonJson.Str("openai-compatible"),
    "api" to SummonJson.Str("openai-completions"),
    "baseUrl" to SummonJson.Str(""),
    "model" to SummonJson.Str(""),
)

@Composable fun ModelSettingsScreen(store: SummonStore, embedded: Boolean = false, onBack: () -> Unit) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    var data by remember { mutableStateOf<SummonJson>(SummonJson.Null) }
    var engines by remember { mutableStateOf<List<SummonJson>>(emptyList()) }
    var discoveredTools by remember { mutableStateOf<List<SummonJson>>(emptyList()) }
    var hostExperienceText by remember { mutableStateOf("") }
    var hostExperienceSavedText by remember { mutableStateOf("") }
    var hostExperienceMtimeMs by remember { mutableStateOf<Double?>(null) }
    var hostExperienceLoaded by remember { mutableStateOf(false) }
    var chatTab by remember { mutableStateOf("codex") }
    var draft by remember { mutableStateOf<SummonJson>(SummonJson.Null) }
    var login by remember { mutableStateOf<SummonJson>(SummonJson.Null) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var noticeIsWarning by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }

    fun selectDraftForTab(kind: String, currentData: SummonJson = data) {
        val list = currentData["connections"].array.orEmpty().filter { it["kind"].stringValue == kind }
        draft = list.firstOrNull { it["active"].bool == true }
            ?: list.firstOrNull()
            ?: if (kind == "api") defaultApiDraft() else SummonJson.Null
    }

    suspend fun reloadHostExperience(preserveDirty: Boolean) {
        val exp = runCatching { store.request("/api/host-experience") }.getOrNull() ?: return
        val content = exp["content"].stringValue
        val dirty = hostExperienceLoaded && hostExperienceText != hostExperienceSavedText
        if (preserveDirty && dirty) return
        hostExperienceMtimeMs = exp["mtime_ms"].double ?: 0.0
        hostExperienceSavedText = content
        hostExperienceText = content
        hostExperienceLoaded = true
    }

    suspend fun reloadEnginesOnly() {
        runCatching { store.request("/api/engines") }.getOrNull()?.let { res ->
            res["items"].array?.let { engines = it }
            res["discovered"].array?.let { discoveredTools = it }
        }
        reloadHostExperience(preserveDirty = false)
    }

    suspend fun reload() {
        data = store.request("/api/model-settings")
        reloadEnginesOnly()
        val conns = data["connections"].array.orEmpty()
        if (draft !is SummonJson.Obj) {
            val active = conns.firstOrNull { it["active"].bool == true } ?: conns.firstOrNull()
            if (active != null) {
                chatTab = active["kind"].stringValue.ifBlank { "api" }
                draft = active
            } else {
                val local = data["localSubscriptions"]["sources"].array.orEmpty()
                chatTab = when {
                    local.any { it["kind"].stringValue == "codex" && it["available"].bool == true } -> "codex"
                    local.any { it["kind"].stringValue == "grok" && it["available"].bool == true } -> "grok"
                    else -> "api"
                }
                selectDraftForTab(chatTab, data)
            }
        } else {
            val currentId = draft["id"].string
            if (currentId != null) {
                draft = conns.firstOrNull { it["id"].string == currentId } ?: run {
                    selectDraftForTab(chatTab, data)
                    draft
                }
            }
        }
        store.refreshModelUsage()
    }

    fun perform(block: suspend () -> Unit) {
        if (!busy) scope.launch {
            busy = true; error = null; noticeIsWarning = false
            try { block() } catch (e: Exception) {
                if (e is CancellationException) throw e
                error = e.localizedMessage
                if (e is SummonApiException && e.status == 422 &&
                    (e.code == "vision_unsupported_for_chat" || e.code == "vision_probe_inconclusive")
                ) {
                    runCatching { store.request("/api/model-settings") }.getOrNull()?.let { refreshed ->
                        data = refreshed
                        val currentId = draft["id"].string
                        if (currentId != null) {
                            refreshed["connections"].array.orEmpty().firstOrNull { it["id"].string == currentId }?.let { draft = it }
                        }
                    }
                } else if (e is SummonApiException && e.status == 409) {
                    reloadHostExperience(preserveDirty = false)
                }
            } finally { busy = false }
        }
    }

    suspend fun saveConnection(payload: SummonJson) {
        val oldIds = data["connections"].array.orEmpty().map { it["id"].stringValue }.toSet()
        data = store.request("/api/model-settings/connections", "POST", payload)
        val entry = data["connections"].array.orEmpty().firstOrNull {
            if (payload["id"].stringValue.isNotEmpty()) it["id"].stringValue == payload["id"].stringValue
            else it["id"].stringValue !in oldIds
        } ?: return
        chatTab = entry["kind"].stringValue.ifBlank { chatTab }
        draft = entry
        val id = entry["id"].stringValue
        if (entry["kind"].stringValue != "api" && entry["configured"].bool != true) {
            login = store.request("/api/model-settings/connections/${SummonApiClient.component(id)}/login", "POST", SummonJson.obj())
        } else {
            notice = "已保存"
        }
        store.refreshModelUsage(true)
    }

    suspend fun quickStartOAuth(kind: String) {
        val existingCount = data["connections"].array.orEmpty().count { it["kind"].stringValue == kind }
        val baseName = if (kind == "codex") "Codex 订阅" else "Grok 订阅"
        val name = if (existingCount > 0) "$baseName ${existingCount + 1}" else baseName
        val defaultModel = if (kind == "codex") "gpt-6.1-terra" else "grok-4.7"
        saveConnection(SummonJson.obj(
            "kind" to SummonJson.Str(kind),
            "name" to SummonJson.Str(name),
            "model" to SummonJson.Str(defaultModel),
        ))
    }

    LaunchedEffect(store.settings, store.protocolReady) {
        if (!store.protocolReady) return@LaunchedEffect
        try { reload() } catch (e: Exception) { if (e is CancellationException) throw e; error = e.localizedMessage }
    }
    LaunchedEffect(store.hostExperienceRevision) {
        if (store.hostExperienceRevision == 0 || !store.protocolReady) return@LaunchedEffect
        reloadHostExperience(preserveDirty = true)
    }
    LaunchedEffect(login["id"].stringValue, login["status"].stringValue) {
        if (login["status"].stringValue in listOf("starting", "waiting")) {
            try {
                while (isActive) {
                    delay(2000)
                    val result = store.request("/api/model-settings/connections/${SummonApiClient.component(login["id"].stringValue)}/login")
                    login = result
                    if (result["status"].stringValue !in listOf("starting", "waiting")) {
                        if (result["status"].stringValue == "completed") {
                            reload()
                            notice = "订阅已连接"
                        }
                        break
                    }
                }
            } catch (e: Exception) { if (e is CancellationException) throw e; error = e.localizedMessage }
        }
    }

    val bodyContent: @Composable (Modifier) -> Unit = { contentModifier ->
        Column(contentModifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            error?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
            val visionWarn = data["chatVisionWarning"]["message"].stringValue.ifBlank {
                store.modelSummary["chatVisionWarning"]["message"].stringValue
            }
            if (visionWarn.isNotBlank()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = palette.warn.copy(alpha = 0.12f),
                    border = BorderStroke(1.dp, palette.warn.copy(alpha = 0.35f)),
                ) {
                    Text(
                        visionWarn,
                        color = palette.warn,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                    )
                }
            }
            notice?.let { Text(it, color = if (noticeIsWarning) palette.warn else palette.ok, style = MaterialTheme.typography.bodySmall) }

            // 1. Quota Overview (Real deduplicated fuel tanks)
            val quotaTanks = modelQuotaTanks(store.modelSummary)
            quotaTanks.forEach { tank ->
                val label = modelTankDisplayLabel(tank)
                Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                    Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(label, style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                        ModelUsageDetails(tank)
                    }
                }
            }

            // 2. Model Routing (Chat Roles + Work Engine Tiers + AI Auto Recommend)
            val configuredConnections = data["connections"].array.orEmpty().filter { it["configured"].bool == true }
            val enabledEngines = data["enabledEngines"].array.orEmpty()
            if (configuredConnections.isNotEmpty() || enabledEngines.isNotEmpty()) {
                val routing = data["roleRouting"]
                Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                    Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                            Text("模型分配", style = MaterialTheme.typography.titleMedium)
                            TextButton(enabled = !busy, onClick = {
                                perform {
                                    val res = store.request("/api/model-settings/auto-recommend", "POST", SummonJson.obj("apply" to SummonJson.Bool(true)))
                                    data = res
                                    notice = res["autoRecommendation"]["rationale"].string ?: "AI 已自动填写"
                                    store.refreshModelUsage(false)
                                }
                            }) { Text("✨ AI 自动填写") }
                        }
                        if (configuredConnections.isNotEmpty()) {
                            val workStyles = listOf(
                                Triple("balanced", "标准均衡（推荐）", "主对话平衡档，独立 Pi 标准工作档"),
                                Triple("economy", "省流", "主对话轻度思考，独立 Pi 平衡档"),
                                Triple("deep", "深度攻坚", "主对话深度推理，独立 Pi 维持标准上限"),
                            )
                            val currentWorkStyle = data["workStyle"].string.orEmpty().ifBlank { "balanced" }
                            val currentStyleTitle = workStyles.firstOrNull { it.first == currentWorkStyle }?.second ?: "标准均衡（推荐）"
                            var workStyleMenuOpen by remember { mutableStateOf(false) }
                            Text("工作风格（自动映射主对话与独立 Pi 思考深度）", color = palette.textSecondary, style = MaterialTheme.typography.labelMedium)
                            Box {
                                Row(
                                    Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(palette.surfaceElevated)
                                        .clickable(enabled = !busy) { workStyleMenuOpen = true }.padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text("工作风格", style = MaterialTheme.typography.bodyMedium)
                                    Text(currentStyleTitle, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                DropdownMenu(expanded = workStyleMenuOpen, onDismissRequest = { workStyleMenuOpen = false }, modifier = Modifier.heightIn(max = 300.dp)) {
                                    workStyles.forEach { (styleKey, styleTitle, styleDesc) ->
                                        DropdownMenuItem(text = { Text("$styleTitle · $styleDesc") }, onClick = {
                                            workStyleMenuOpen = false
                                            perform {
                                                data = store.request(
                                                    "/api/model-settings/routing",
                                                    "POST",
                                                    SummonJson.obj("workStyle" to SummonJson.Str(styleKey), "merge" to SummonJson.Bool(true)),
                                                )
                                            }
                                        })
                                    }
                                }
                            }
                            Text("聊天角色（群聊 · 快读 · 独立 Pi）", color = palette.textSecondary, style = MaterialTheme.typography.labelMedium)
                            val resolvedThinkingMap = data["resolvedRoleThinking"]
                            listOf(
                                Triple("fast_read", "快读", false),
                                Triple("task_observer", "任务监督", true),
                                Triple("conversation", "主对话", false),
                                Triple("pi_session", "独立 Pi", false),
                            ).forEach { (roleKey, roleTitle, optionalFollowFast) ->
                                val slot = routing[roleKey]
                                val currentConnId = slot["connection_id"].string.orEmpty()
                                val currentModel = slot["model"].string.orEmpty()
                                val resolvedThinking = resolvedThinkingMap[roleKey].string.orEmpty()
                                val isManagedRole = roleKey == "fast_read" || roleKey == "task_observer"
                                val thinkingSuffix = if (resolvedThinking.isBlank()) "" else if (isManagedRole) " · 系统托管($resolvedThinking)" else " · $resolvedThinking"
                                val choices = buildList {
                                    if (optionalFollowFast) add("__follow_fast__" to "跟随快读（默认）")
                                    configuredConnections.forEach { conn ->
                                        val cid = conn["id"].stringValue
                                        val cname = conn["name"].stringValue
                                        val cmodel = conn["model"].stringValue
                                        val visionTag = if ((roleKey == "conversation" || roleKey == "pi_session") && isVisionUnsupported(conn)) "（不支持看图）" else ""
                                        add("$cid||$cmodel" to (if (cmodel.isNotBlank()) "$cname · $cmodel" else cname) + visionTag)
                                    }
                                }
                                val currentKey = if (currentConnId.isEmpty() && optionalFollowFast) "__follow_fast__" else "$currentConnId||$currentModel"
                                val baseLabel = choices.firstOrNull { it.first == currentKey }?.second
                                    ?: if (currentConnId.isEmpty() && optionalFollowFast) "跟随快读（默认）"
                                    else {
                                        val cname = configuredConnections.firstOrNull { it["id"].string == currentConnId }?.get("name")?.string ?: currentConnId
                                        if (currentModel.isNotBlank()) "$cname · $currentModel" else cname.ifBlank { "默认" }
                                    }
                                val currentLabel = baseLabel + thinkingSuffix
                                var menuOpen by remember(roleKey) { mutableStateOf(false) }
                                Box {
                                    Row(
                                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(palette.surfaceElevated)
                                            .clickable(enabled = !busy) { menuOpen = true }.padding(horizontal = 12.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(roleTitle, style = MaterialTheme.typography.bodyMedium)
                                        Text(currentLabel, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, modifier = Modifier.heightIn(max = 300.dp)) {
                                        choices.forEach { (choiceKey, label) ->
                                            DropdownMenuItem(text = { Text(label) }, onClick = {
                                                menuOpen = false
                                                perform {
                                                    val next = routing.obj.orEmpty().toMutableMap()
                                                    if (choiceKey == "__follow_fast__") {
                                                        next[roleKey] = SummonJson.Null
                                                    } else {
                                                        val parts = choiceKey.split("||", limit = 2)
                                                        next[roleKey] = SummonJson.obj(
                                                            "connection_id" to SummonJson.Str(parts.getOrElse(0) { "" }),
                                                            "model" to SummonJson.Str(parts.getOrElse(1) { "" }),
                                                            "thinking_level" to SummonJson.Null,
                                                        )
                                                    }
                                                    data = store.request("/api/model-settings/routing", "POST", SummonJson.obj("roleRouting" to SummonJson.Obj(next), "merge" to SummonJson.Bool(true)))
                                                }
                                            })
                                        }
                                    }
                                }
                            }
                        }
                        if (enabledEngines.isNotEmpty()) {
                            Text("工作引擎分档（后台写代码与排障）", color = palette.textSecondary, style = MaterialTheme.typography.labelMedium)
                            enabledEngines.forEach { eng ->
                                val engId = eng["id"].stringValue
                                val engName = eng["name"].stringValue
                                val engModels = eng["models"].array.orEmpty()
                                val tiers = eng["tiers"]
                                listOf(Triple("standard", "常规", true), Triple("deep", "深度", false), Triple("fast", "轻量", false)).forEach { (tierKey, tierTitle, required) ->
                                    val curModel = tiers[tierKey]["model"].stringValue
                                    val curEffort = tiers[tierKey]["effort"].stringValue
                                    val label = if (curModel.isBlank()) "不启用" else if (curEffort.isBlank()) curModel else "$curModel ($curEffort)"
                                    var open by remember(engId, tierKey) { mutableStateOf(false) }
                                    Box {
                                        Row(
                                            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(palette.surfaceElevated)
                                                .clickable(enabled = !busy && engModels.isNotEmpty()) { open = true }.padding(horizontal = 12.dp, vertical = 10.dp),
                                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text("$engName · $tierTitle", style = MaterialTheme.typography.bodyMedium)
                                            Text(label, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                        DropdownMenu(expanded = open, onDismissRequest = { open = false }, modifier = Modifier.heightIn(max = 300.dp)) {
                                            if (!required) {
                                                DropdownMenuItem(text = { Text("不启用") }, onClick = {
                                                    open = false
                                                    perform {
                                                        data = store.request("/api/model-settings/routing", "POST", SummonJson.obj(
                                                            "engineRouting" to SummonJson.obj(engId to SummonJson.obj(tierKey to SummonJson.Null)),
                                                            "merge" to SummonJson.Bool(true),
                                                        ))
                                                    }
                                                })
                                            }
                                            engModels.forEach { m ->
                                                val mid = m["id"].stringValue
                                                val mname = m["name"].stringValue.ifBlank { mid }
                                                DropdownMenuItem(text = { Text(mname) }, onClick = {
                                                    open = false
                                                    perform {
                                                        val effort = curEffort.ifBlank { when (tierKey) { "deep" -> "xhigh"; "fast" -> "low"; else -> "high" } }
                                                        data = store.request("/api/model-settings/routing", "POST", SummonJson.obj(
                                                            "engineRouting" to SummonJson.obj(
                                                                engId to SummonJson.obj(
                                                                    tierKey to SummonJson.obj("model" to SummonJson.Str(mid), "effort" to SummonJson.Str(effort))
                                                                )
                                                            ),
                                                            "merge" to SummonJson.Bool(true),
                                                        ))
                                                    }
                                                })
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // 3. Chat Model Sources: 3 side-by-side pillars + single compact panel
            Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("聊天模型来源", style = MaterialTheme.typography.titleMedium)
                    Text("仅用于群聊对话、快读与独立 Pi，不影响下方工作引擎。", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)

                    val allConns = data["connections"].array.orEmpty()
                    val localSources = data["localSubscriptions"]["sources"].array.orEmpty()
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("codex" to "Codex 订阅", "grok" to "Grok 订阅", "api" to "通用 API").forEach { (kind, title) ->
                            val list = allConns.filter { it["kind"].stringValue == kind }
                            val isSelected = chatTab == kind
                            val hasDefault = list.any { it["active"].bool == true }
                            val hasConfigured = list.any { it["configured"].bool == true }
                            val localReady = kind != "api" && localSources.any { it["kind"].stringValue == kind && it["available"].bool == true }
                            val badgeText = when {
                                hasDefault -> "默认"
                                hasConfigured -> if (kind == "api" && list.size > 1) "${list.size} 个" else "已接入"
                                localReady -> "可导入"
                                else -> "未接入"
                            }
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = if (isSelected) palette.selectionBg else palette.surfaceElevated,
                                border = BorderStroke(if (isSelected) 1.2.dp else 0.6.dp, if (isSelected) palette.ok else palette.hairline),
                                modifier = Modifier.weight(1f).clickable {
                                    chatTab = kind
                                    selectDraftForTab(kind)
                                    login = SummonJson.Null
                                    notice = null
                                    noticeIsWarning = false
                                },
                            ) {
                                Column(Modifier.padding(horizontal = 10.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(title, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(badgeText, fontSize = 11.sp, color = if (hasDefault || hasConfigured || localReady) palette.ok else palette.textSecondary)
                                }
                            }
                        }
                    }

                    if (chatTab == "api") {
                        val apiList = allConns.filter { it["kind"].stringValue == "api" }
                        if (apiList.isNotEmpty()) {
                            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                apiList.forEach { item ->
                                    val activeItem = draft["id"].stringValue == item["id"].stringValue
                                    val chipName = item["name"].stringValue + if (isVisionUnsupported(item)) " · 纯文本" else ""
                                    FilterChip(
                                        selected = activeItem,
                                        onClick = { draft = item; login = SummonJson.Null },
                                        label = { Text(chipName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                    )
                                }
                                TextButton(enabled = !busy, onClick = { draft = defaultApiDraft(); login = SummonJson.Null }) {
                                    Text("+ 新增")
                                }
                            }
                        }
                        val apiDraft = if (draft["kind"].stringValue == "api") draft else defaultApiDraft()
                        val apiSelected = apiList.firstOrNull { it["id"].stringValue == apiDraft["id"].stringValue } ?: SummonJson.Null
                        if (isVisionUnsupported(apiSelected)) {
                            Text("纯文本 · 不支持看图（仅可用于快读与任务监督）", color = palette.warn, style = MaterialTheme.typography.bodySmall)
                        }
                        key(apiDraft["id"].stringValue, apiSelected["configured"].bool) {
                            ModelApiCompactForm(
                                entry = apiDraft,
                                selected = apiSelected,
                                presets = data["presets"].array.orEmpty(),
                                busy = busy,
                                onSave = { payload -> perform { saveConnection(payload) } },
                                onTest = {
                                    perform {
                                        val res = store.request("/api/model-settings/connections/${SummonApiClient.component(apiSelected["id"].stringValue)}/test", "POST", SummonJson.obj())
                                        val (text, isWarn) = formatModelTestNotice(res)
                                        notice = text
                                        noticeIsWarning = isWarn
                                        runCatching { store.request("/api/model-settings") }.getOrNull()?.let { refreshed ->
                                            data = refreshed
                                            refreshed["connections"].array.orEmpty().firstOrNull { it["id"].stringValue == apiSelected["id"].stringValue }?.let { draft = it }
                                        }
                                    }
                                },
                                onSetDefault = { id ->
                                    perform {
                                        data = store.request("/api/model-settings/active", "POST", SummonJson.obj("id" to id))
                                        store.refreshModelUsage(true)
                                    }
                                },
                                onRemove = {
                                    perform {
                                        data = store.request("/api/model-settings/connections/${SummonApiClient.component(apiSelected["id"].stringValue)}", "DELETE")
                                        selectDraftForTab("api")
                                        store.refreshModelUsage(true)
                                    }
                                },
                                onDiscover = { store.request("/api/model-settings/connections/${SummonApiClient.component(apiSelected["id"].stringValue)}/models?discover=1")["models"].array.orEmpty() },
                            )
                        }
                    } else {
                        val kind = chatTab
                        val label = if (kind == "codex") "Codex" else "Grok"
                        val subList = allConns.filter { it["kind"].stringValue == kind }
                        val localAvailable = localSources.any { it["kind"].stringValue == kind && it["available"].bool == true }
                        val hasLocalConn = subList.any { it["authMode"].stringValue == "$kind-local" }

                        if (subList.isEmpty()) {
                            Text(if (localAvailable) "检测到服务器本机已登录 $label 订阅，可直接复用。" else "尚未接入 $label 订阅，可通过网页设备码授权。", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (localAvailable) {
                                    Button(enabled = !busy, onClick = {
                                        perform {
                                            data = store.request("/api/model-settings/local/import", "POST", SummonJson.obj("kind" to SummonJson.Str(kind)))
                                            draft = data["connections"].array.orEmpty().firstOrNull { it["id"].stringValue == data["importedId"].stringValue } ?: SummonJson.Null
                                            notice = "已导入本机 $label 订阅"
                                            store.refreshModelUsage(true)
                                        }
                                    }) { Text("一键导入本机 $label") }
                                }
                                OutlinedButton(enabled = !busy, onClick = { perform { quickStartOAuth(kind) } }) {
                                    Text(if (localAvailable) "网页授权其他" else "网页授权 $label")
                                }
                            }
                        } else {
                            val activeConn = subList.firstOrNull { it["id"].stringValue == draft["id"].stringValue } ?: subList.first()
                            val isLocal = activeConn["authMode"].stringValue == "$kind-local"
                            val isDefault = activeConn["active"].bool == true
                            if (subList.size > 1) {
                                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    subList.forEach { item ->
                                        val chipName = item["name"].stringValue + if (isVisionUnsupported(item)) " · 纯文本" else ""
                                        FilterChip(
                                            selected = item["id"].stringValue == activeConn["id"].stringValue,
                                            onClick = { draft = item; login = SummonJson.Null },
                                            label = { Text(chipName) },
                                        )
                                    }
                                }
                            }
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                ModelBrand(activeConn, Modifier.size(22.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(activeConn["name"].stringValue, style = MaterialTheme.typography.bodyMedium)
                                    Text(activeConn["identity"].stringValue.ifBlank { if (isLocal) "本机登录复用" else "网页订阅授权" }, color = palette.textSecondary, fontSize = 12.sp)
                                }
                                Text(if (isDefault) "默认" else if (activeConn["configured"].bool == true) "已连接" else "待授权", color = if (activeConn["configured"].bool == true) palette.ok else palette.warn, fontSize = 12.sp)
                            }
                            if (isVisionUnsupported(activeConn)) {
                                Text("纯文本 · 不支持看图（仅可用于快读与任务监督）", color = palette.warn, style = MaterialTheme.typography.bodySmall)
                            }
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (isLocal) {
                                    OutlinedButton(enabled = !busy, onClick = {
                                        perform {
                                            data = store.request("/api/model-settings/local/import", "POST", SummonJson.obj("kind" to SummonJson.Str(kind)))
                                            draft = data["connections"].array.orEmpty().firstOrNull { it["id"].stringValue == data["importedId"].stringValue } ?: activeConn
                                            notice = "已同步本机 $label 登录"
                                            store.refreshModelUsage(true)
                                        }
                                    }) { Text("重新同步") }
                                } else {
                                    OutlinedButton(enabled = !busy, onClick = {
                                        perform { login = store.request("/api/model-settings/connections/${SummonApiClient.component(activeConn["id"].stringValue)}/login", "POST", SummonJson.obj()) }
                                    }) { Text(if (activeConn["configured"].bool == true) "重新授权" else "开始授权") }
                                }
                                if (activeConn["configured"].bool == true) {
                                    OutlinedButton(enabled = !busy, onClick = {
                                        perform {
                                            val res = store.request("/api/model-settings/connections/${SummonApiClient.component(activeConn["id"].stringValue)}/test", "POST", SummonJson.obj())
                                            val (text, isWarn) = formatModelTestNotice(res)
                                            notice = text
                                            noticeIsWarning = isWarn
                                            runCatching { store.request("/api/model-settings") }.getOrNull()?.let { refreshed ->
                                                data = refreshed
                                                refreshed["connections"].array.orEmpty().firstOrNull { it["id"].stringValue == activeConn["id"].stringValue }?.let { draft = it }
                                            }
                                        }
                                    }) { Text("测试连通") }
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                TextButton(enabled = !busy, onClick = {
                                    perform {
                                        data = store.request("/api/model-settings/active", "POST", SummonJson.obj("id" to if (isDefault) SummonJson.Null else activeConn["id"]))
                                        store.refreshModelUsage(true)
                                    }
                                }) { Text(if (isDefault) "取消默认" else "设为默认") }
                                if (localAvailable && !hasLocalConn) {
                                    TextButton(enabled = !busy, onClick = {
                                        perform {
                                            data = store.request("/api/model-settings/local/import", "POST", SummonJson.obj("kind" to SummonJson.Str(kind)))
                                            store.refreshModelUsage(true)
                                        }
                                    }) { Text("导入本机") }
                                }
                                TextButton(enabled = !busy, onClick = { perform { quickStartOAuth(kind) } }) { Text("+ 授权其他账号") }
                                if (!isDefault) {
                                    TextButton(enabled = !busy, onClick = {
                                        perform {
                                            data = store.request("/api/model-settings/connections/${SummonApiClient.component(activeConn["id"].stringValue)}", "DELETE")
                                            selectDraftForTab(kind)
                                            store.refreshModelUsage(true)
                                        }
                                    }) { Text("移除", color = palette.warn) }
                                }
                            }
                            var subAdvancedOpen by remember(activeConn["id"].stringValue) { mutableStateOf(false) }
                            TextButton(onClick = { subAdvancedOpen = !subAdvancedOpen }) {
                                Text(if (subAdvancedOpen) "收起更多设置" else "更多设置（名称、兜底模型与上下文）")
                            }
                            if (subAdvancedOpen) {
                                key("sub-${activeConn["id"].stringValue}") {
                                    ModelSubscriptionAdvancedForm(
                                        entry = activeConn,
                                        busy = busy,
                                        onSave = { payload -> perform { saveConnection(payload) } },
                                    )
                                }
                            }
                        }
                    }

                    if (login["status"].stringValue in listOf("starting", "waiting")) {
                        HorizontalDivider(color = palette.hairline)
                        Text("订阅授权码", style = MaterialTheme.typography.titleSmall)
                        Text(login["userCode"].stringValue, style = MaterialTheme.typography.headlineMedium)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (login["verificationUri"].stringValue.isNotBlank()) {
                                Button(onClick = { uriHandler.openUri(login["verificationUri"].stringValue) }) { Text("打开授权页") }
                            }
                            TextButton(onClick = { perform { login = store.request("/api/model-settings/connections/${SummonApiClient.component(login["id"].stringValue)}/login", "DELETE") } }) { Text("取消") }
                        }
                    }
                    if (login["error"].stringValue.isNotBlank()) Text(login["error"].stringValue, color = palette.warn)
                }
            }

            // 4. Local Tools & Living Experience (Equal-rights workbench)
            Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("本机工具与全局经验", style = MaterialTheme.typography.titleMedium)
                        TextButton(enabled = !busy, onClick = { perform { reload(); notice = "已重新检测本机工具" } }) { Text("重新检测") }
                    }
                    Text("所有已启用的本机工具平等协作（不设固定主引擎），Summon 根据实时余量、能力与下方全局经验自然选工具与续接会话。", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
                    val sortedEngines = sortAndroidEngines(engines)
                    if (sortedEngines.isEmpty()) {
                        Text("暂未检测到本机工具", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
                    }
                    sortedEngines.forEach { eng ->
                        val engId = eng["id"].stringValue
                        val engName = eng["name"].stringValue
                        val isEnabled = eng["enabled"].bool == true
                        val isAvailable = eng["available"].bool == true
                        val runtimeError = eng["runtime_error"].stringValue
                        val coolShort = modelCooldownShort(eng["cooldown"])
                        val staminaText = eng["stamina"]["text"].stringValue
                        val statusText = when {
                            coolShort.isNotEmpty() -> "冷却剩 $coolShort"
                            isAvailable -> if (staminaText.isNotBlank() && staminaText != "ready") staminaText.removePrefix("ready · ") else "已就绪"
                            !isEnabled -> "已停用"
                            runtimeError.isNotBlank() -> "需重新认证"
                            else -> "未检测到 CLI"
                        }
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = palette.surfaceElevated,
                        ) {
                            Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    ModelBrand(SummonJson.obj("role" to SummonJson.Str("executor"), "id" to SummonJson.Str(engId), "kind" to SummonJson.Str(engId)), Modifier.size(22.dp))
                                    Column(Modifier.weight(1f)) {
                                        Text(engName, style = MaterialTheme.typography.bodyMedium)
                                        Text(statusText, color = if (coolShort.isNotEmpty()) palette.warn else if (isAvailable) palette.ok else palette.textSecondary, fontSize = 12.sp)
                                    }
                                    TextButton(enabled = !busy, onClick = {
                                        perform {
                                            store.request("/api/engines/${SummonApiClient.component(engId)}", "PATCH", SummonJson.obj("enabled" to SummonJson.Bool(!isEnabled)))
                                            reload()
                                            notice = if (isEnabled) "已停用 $engName" else "已启用 $engName"
                                        }
                                    }) { Text(if (isEnabled) "停用" else "启用") }
                                }
                                if (runtimeError.isNotBlank()) {
                                    Text(runtimeError, color = palette.warn, style = MaterialTheme.typography.bodySmall)
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton(enabled = !busy, onClick = {
                                        perform {
                                            store.request("/api/engines/${SummonApiClient.component(engId)}/check", "POST", SummonJson.obj("wake" to SummonJson.Bool(true)))
                                            notice = "已通知 Summon 主控自检 $engName"
                                        }
                                    }) { Text("自检", fontSize = 12.sp) }
                                }
                            }
                        }
                    }
                    if (discoveredTools.isNotEmpty()) {
                        val names = discoveredTools.take(12).mapNotNull { it["name"].string?.takeIf { s -> s.isNotBlank() } ?: it["id"].string }.joinToString(" · ")
                        if (names.isNotBlank()) {
                            Text("本机轻感知入口：$names", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    HorizontalDivider(color = palette.hairline)
                    Text("全局活经验（host-experience.md）", style = MaterialTheme.typography.titleSmall)
                    Text("跨项目生效的全局规则（工具取向、套餐原则、本机环境避坑）；单个项目的细节请记在对应群聊详情的「项目活规矩」里。", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
                    OutlinedTextField(
                        value = hostExperienceText,
                        onValueChange = { hostExperienceText = it },
                        enabled = !busy && hostExperienceLoaded,
                        minLines = 4,
                        maxLines = 10,
                        placeholder = { Text("例如：\n## 用户取向与资源原则\n- [work-engine-policy] Codex 优先写代码与排障\n\n## 工具实操与避坑经验\n- [powershell-syntax] PowerShell 5.1 用分号不认 &&") },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(
                            "${hostExperienceText.length} / 6000 字",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (hostExperienceText.length > 6000) palette.warn else palette.textTertiary,
                        )
                        Button(
                            enabled = !busy && hostExperienceLoaded,
                            onClick = {
                                perform {
                                    val fields = mutableListOf<Pair<String, SummonJson>>(
                                        "content" to SummonJson.Str(hostExperienceText),
                                    )
                                    hostExperienceMtimeMs?.let { fields.add("expected_mtime_ms" to SummonJson.Num(it)) }
                                    val saved = store.request("/api/host-experience", "PUT", SummonJson.obj(*fields.toTypedArray()))
                                    val content = saved["content"].stringValue
                                    hostExperienceText = content
                                    hostExperienceSavedText = content
                                    hostExperienceMtimeMs = saved["mtime_ms"].double ?: 0.0
                                    hostExperienceLoaded = true
                                    notice = if (content.isBlank()) "全局活经验已清空" else "全局活经验已保存（Bot 与工作工具同步生效）"
                                }
                            },
                        ) { Text("保存全局经验") }
                    }
                }
            }
        }
    }
    if (embedded) {
        Column(Modifier.fillMaxWidth().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onBack) { Text("返回") }
                Text("模型与本机工具", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(enabled = !busy && store.protocolReady, onClick = { perform { store.refreshModelUsage(true); reload() } }) { Text("刷新") }
            }
            bodyContent(Modifier.fillMaxWidth())
        }
    } else {
        Scaffold(containerColor = palette.background, topBar = { Row(Modifier.fillMaxWidth().statusBarsPadding(), verticalAlignment = Alignment.CenterVertically) { TextButton(onClick = onBack) { Text("返回") }; Text("模型与本机工具", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium); TextButton(enabled = !busy && store.protocolReady, onClick = { perform { store.refreshModelUsage(true); reload() } }) { Text("刷新") } } }) { padding ->
            bodyContent(Modifier.fillMaxSize().padding(padding))
        }
    }
}

@Composable
internal fun ModelThinkingField(
    label: String,
    defaultLabel: String,
    value: String,
    suggestions: List<SummonJson>?,
    enabled: Boolean = true,
    onChange: (String) -> Unit,
) {
    val levels = suggestions?.mapNotNull { it.string } ?: listOf("minimal", "low", "medium", "high", "xhigh", "max")
    val choices = listOf("" to defaultLabel) + (listOf("off") + levels).filter { it.isNotEmpty() }.distinct()
        .map { it to if (it == "off") "关闭思考" else it }
    OutlinedTextField(value = value, onValueChange = onChange, label = { Text(label) }, placeholder = { Text(defaultLabel) },
        singleLine = true, enabled = enabled, modifier = Modifier.fillMaxWidth())
    ModelChoice("选择档位", value, choices, enabled = enabled, onSelect = onChange)
}

@Composable private fun ModelSubscriptionAdvancedForm(
    entry: SummonJson,
    busy: Boolean,
    onSave: (SummonJson) -> Unit,
) {
    var fields by remember { mutableStateOf(entry.obj.orEmpty()) }
    fun set(key: String, value: SummonJson) { fields = fields + (key to value) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(value = fields["name"]?.stringValue.orEmpty(), onValueChange = { set("name", SummonJson.Str(it)) }, label = { Text("连接名称") }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(value = fields["model"]?.stringValue.orEmpty(), onValueChange = { set("model", SummonJson.Str(it)) }, label = { Text("默认兜底模型 ID") }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth())
        ModelThinkingField("默认思考深度", "默认", fields["thinkingLevel"]?.stringValue.orEmpty(), entry["thinkingLevels"].array, !busy) {
            set("thinkingLevel", SummonJson.Str(it))
        }
        Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
            val payload = (fields - listOf("usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels", "vision")).toMutableMap()
            payload["thinkingLevel"] = fields["thinkingLevel"]?.stringValue?.trim()?.takeIf { it.isNotEmpty() }?.let { SummonJson.Str(it) } ?: SummonJson.Null
            onSave(SummonJson.Obj(payload))
        }) { Text("保存修改") }
    }
}

@Composable private fun ModelApiCompactForm(
    entry: SummonJson,
    selected: SummonJson,
    presets: List<SummonJson>,
    busy: Boolean,
    onSave: (SummonJson) -> Unit,
    onTest: () -> Unit,
    onSetDefault: (SummonJson) -> Unit,
    onRemove: () -> Unit,
    onDiscover: suspend () -> List<SummonJson>,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    var fields by remember {
        mutableStateOf(entry.obj.orEmpty().toMutableMap().apply {
            if (!containsKey("provider")) put("provider", SummonJson.Str("openai-compatible"))
            if (!containsKey("api")) put("api", SummonJson.Str("openai-completions"))
            put("apiKey", SummonJson.Str(""))
        }.toMap())
    }
    var advancedOpen by remember { mutableStateOf(false) }
    var choices by remember { mutableStateOf<List<SummonJson>>(emptyList()) }
    var localError by remember { mutableStateOf<String?>(null) }

    fun set(key: String, value: SummonJson) { fields = fields + (key to value) }
    @Composable fun field(title: String, key: String, secret: Boolean = false) {
        OutlinedTextField(
            value = fields[key]?.stringValue.orEmpty(),
            onValueChange = { set(key, SummonJson.Str(it)) },
            label = { Text(title) },
            singleLine = true,
            enabled = !busy,
            modifier = Modifier.fillMaxWidth(),
            visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (presets.isNotEmpty()) {
            ModelChoice("快速填入预设", fields["provider"]?.stringValue.orEmpty(), presets.map { it["id"].stringValue to if (it["id"].stringValue == "openai-compatible") "自定义" else it["name"].stringValue }, enabled = !busy) { id ->
                val preset = presets.first { it["id"].stringValue == id }
                val next = fields.toMutableMap()
                next["provider"] = preset["id"]
                next["api"] = preset["api"]
                next["baseUrl"] = preset["baseUrl"]
                if (id != "openai-compatible") next["name"] = preset["name"]
                preset["models"].array.orEmpty().firstOrNull()?.get("id")?.let { next["model"] = it }
                fields = next
                choices = emptyList()
            }
        }
        field("名称", "name")
        ModelChoice("API 格式", fields["api"]?.stringValue.orEmpty(), listOf(
            "openai-completions" to "OpenAI Chat Completions",
            "openai-responses" to "OpenAI Responses",
            "anthropic-messages" to "Anthropic Messages",
        ), enabled = !busy) { set("api", SummonJson.Str(it)) }
        field("API 地址", "baseUrl")
        field(if (selected["configured"].bool == true) "API Key（留空保留）" else "API Key", "apiKey", true)

        TextButton(onClick = { advancedOpen = !advancedOpen }) {
            Text(if (advancedOpen) "收起更多设置" else "更多设置（默认模型、思考深度、免 Key 与余额）")
        }
        if (advancedOpen) {
            field("默认模型 ID（留空自动探测）", "model")
            if (selected is SummonJson.Obj) {
                TextButton(enabled = !busy, onClick = { scope.launch { try { choices = onDiscover() } catch (e: Exception) { localError = e.localizedMessage } } }) {
                    Text("拉取模型目录")
                }
            }
            val preset = presets.firstOrNull { it["id"].string == fields["provider"]?.string }
            val modelChoices = (choices + preset?.get("models")?.array.orEmpty()).distinctBy { it["id"].stringValue }
            val model = fields["model"]?.stringValue.orEmpty()
            if (modelChoices.isNotEmpty()) {
                ModelChoice("选择模型", model, modelChoices.map { it["id"].stringValue to it["name"].stringValue.ifBlank { it["id"].stringValue } }, enabled = !busy) { set("model", SummonJson.Str(it)) }
            }
            val levels = modelChoices.firstOrNull { it["id"].stringValue == model }?.get("thinkingLevels")?.array
                ?: selected["thinkingLevels"].array.takeIf { selected["model"].stringValue == model }
            ModelThinkingField("默认思考深度", "默认", fields["thinkingLevel"]?.stringValue.orEmpty(), levels, !busy) {
                set("thinkingLevel", SummonJson.Str(it))
            }
            field("服务商 ID", "provider")
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = fields["allowNoKey"]?.bool == true, onCheckedChange = { set("allowNoKey", SummonJson.Bool(it)) })
                Text("无需 API Key（本机 Ollama 等）")
            }
            field("上下文上限（留空默认）", "contextWindow")
            field("输出上限（留空默认）", "maxTokens")
            field("余额查询路径（可选）", "balancePath")
            field("余额 JSON 字段（可选）", "balanceField")
            field("余额币种（默认 USD）", "balanceCurrency")
        }

        localError?.let { Text(it, color = palette.warn) }
        Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
            val payload = (fields - listOf("usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels", "vision")).toMutableMap()
            payload["kind"] = SummonJson.Str("api")
            for (key in listOf("contextWindow", "maxTokens")) payload[key] = fields[key] ?: SummonJson.Null
            payload["thinkingLevel"] = fields["thinkingLevel"]?.stringValue?.trim()?.takeIf { it.isNotEmpty() }
                ?.let { SummonJson.Str(it) } ?: SummonJson.Null
            onSave(SummonJson.Obj(payload))
        }) { Text(if (busy) "正在保存…" else if (selected is SummonJson.Obj) "保存" else "保存 API") }

        val id = selected["id"].string
        if (id != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (selected["configured"].bool == true) {
                    OutlinedButton(enabled = !busy, onClick = onTest) { Text("测试连通") }
                }
                val isDefault = selected["active"].bool == true
                OutlinedButton(enabled = !busy, onClick = { onSetDefault(if (isDefault) SummonJson.Null else SummonJson.Str(id)) }) {
                    Text(if (isDefault) "取消默认" else "设为默认")
                }
                if (!isDefault) {
                    TextButton(enabled = !busy, onClick = onRemove) { Text("移除", color = palette.warn) }
                }
            }
        }
    }
}

@Composable private fun ModelChoice(title: String, current: String, choices: List<Pair<String, String>>, enabled: Boolean = true, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box { OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) { Text("$title：${choices.firstOrNull { it.first == current }?.second ?: current}") }; DropdownMenu(expanded = open, onDismissRequest = { open = false }, modifier = Modifier.heightIn(max = 300.dp)) { choices.forEach { (id, name) -> DropdownMenuItem(text = { Text(name) }, onClick = { open = false; onSelect(id) }) } } }
}
