package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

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
@Composable internal fun ModelBrand(item: SummonJson, modifier: Modifier = Modifier.size(24.dp), tint: Color = LocalSummonPalette.current.ok) {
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

private data class ModelCardMetrics(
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
            QuotaTitle(item, title, roleLabel, showsRolePill)
            QuotaBreakdown(m)
        }
    }
}

@Composable
private fun QuotaTitle(item: SummonJson, title: String, roleLabel: String, showsRolePill: Boolean) {
    val palette = LocalSummonPalette.current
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
}

@Composable
private fun QuotaBreakdown(m: ModelCardMetrics) {
    val palette = LocalSummonPalette.current
    when {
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
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        ModelBrand(item, Modifier.size(28.dp))
        Column {
            Text(titleText, style = MaterialTheme.typography.titleMedium)
            if (subtitle.isNotBlank()) Text(subtitle, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
        }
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
    else if (usage["windows"].array.orEmpty().isEmpty() && usage["balances"].array.orEmpty().isEmpty() && usage["balance"] !is SummonJson.Obj) Text("供应商未返回额度数值", color = palette.textSecondary)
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
    QuotaLayout(embedded, title, onBack, renderBody)
}

@Composable
private fun QuotaLayout(
    embedded: Boolean, title: String, onBack: () -> Unit,
    renderBody: @Composable ColumnScope.() -> Unit,
) {
    val palette = LocalSummonPalette.current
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
