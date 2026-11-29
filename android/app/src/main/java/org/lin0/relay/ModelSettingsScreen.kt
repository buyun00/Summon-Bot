package org.lin0.relay

import androidx.compose.foundation.Canvas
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.CancellationException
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
        if (item["role"].stringValue == "executor") {
            val hint = "${item["kind"].stringValue} ${item["id"].stringValue}".lowercase()
            if ("agy" in hint || "antigravity" in hint) return "gemini"
            if ("codex" in hint) return "codex"
            if ("claude" in hint) return "claudecode"
            if ("grok" in hint) return "grok"
        }
        val model = item["model"].stringValue.lowercase()
        for (rule in data["models"].array.orEmpty()) {
            val pair = rule.array.orEmpty()
            if (pair.size == 2 && Regex(pair[0].stringValue).containsMatchIn(model)) return pair[1].stringValue
        }
        for (key in listOf("provider", "kind")) data["aliases"][item[key].stringValue.lowercase()].string?.let { return it }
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
@Composable private fun ModelBrand(item: SummonJson, modifier: Modifier = Modifier.size(24.dp)) {
    val palette = LocalSummonPalette.current
    val context = LocalContext.current
    val brand = remember(item) { ModelBrandCache.catalog(context).brand(item) }
    val resource = remember(brand) { ModelBrandCache.drawableId(context, brand) }
    Image(painterResource(if (resource != 0) resource else R.drawable.ai_ai), null, modifier, colorFilter = ColorFilter.tint(palette.ok))
}
private data class ModelGaugeData(val ring: Double?, val dots: Int?, val value: String, val loading: Boolean = false, val showsBrand: Boolean = true)
private fun modelWindowDuration(window: SummonJson): Int? {
    window["durationMinutes"].int?.let { return it }
    val name = window["name"].stringValue
    if (Regex("每周|周额|week", RegexOption.IGNORE_CASE).containsMatchIn(name)) return 10080
    if (Regex("5\\s*小时|5\\s*hour", RegexOption.IGNORE_CASE).containsMatchIn(name)) return 300
    return null
}
private fun modelGauge(item: SummonJson): ModelGaugeData {
    val executor = item["role"].stringValue == "executor"
    val usage = item["usage"]
    val awaiting = if (executor) {
        item["enabled"].bool == false || item["configured"].bool == false
    } else {
        item["configured"].bool == false || item["id"].string == null || usage["status"].string == "unconfigured"
    }
    if (awaiting) {
        val label = item["label"].stringValue.ifBlank { if (executor) "未启用" else "待配置" }
        return ModelGaugeData(null, null, label, showsBrand = false)
    }
    if (usage["unsupported"].bool == true || usage["status"].string == "unsupported") {
        return ModelGaugeData(100.0, null, "已连接")
    }
    if (usage !is SummonJson.Obj || usage["status"].string == "loading") return ModelGaugeData(null, null, "读取中", loading = true)
    val windows = usage["windows"].array.orEmpty().filter { it["remainingPercent"].modelNumber() != null }
    val primaryPool = windows.filter { it["limitId"].stringValue in setOf("primary", "codex") }
    val primary = primaryPool.ifEmpty { windows }
    val main = primary.firstOrNull { modelWindowDuration(it) == 10080 } ?: primary.firstOrNull()
    val short = primary.firstOrNull { modelWindowDuration(it) == 300 && it != main }
    val money = usage["balances"].array.orEmpty() + listOfNotNull(usage["balance"].takeIf { it is SummonJson.Obj })
    if (item["kind"].stringValue == "api") return ModelGaugeData(100.0, null, money.firstOrNull { it["currency"].stringValue == "CNY" }?.let(::modelMoney) ?: money.firstOrNull()?.let(::modelMoney) ?: "暂无余额")
    val percent = main?.get("remainingPercent")?.modelNumber()?.coerceIn(0.0, 100.0)
    return ModelGaugeData(percent, short?.let { ceil((it["remainingPercent"].modelNumber() ?: 0.0).coerceIn(0.0, 100.0) / 25).toInt() }, if (short != null) "" else percent?.let { "${it.roundToInt()}%" } ?: "暂无额度")
}
@Composable fun ModelQuotaSignal(item: SummonJson, label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val palette = LocalSummonPalette.current
    val gauge = modelGauge(item)
    Column(modifier.clip(RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(vertical = 3.dp).semantics { contentDescription = "$label ${item["name"].stringValue} ${gauge.value}，查看额度" }, horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(64.dp, 59.dp)) {
            Canvas(Modifier.fillMaxSize()) {
                val scale = size.width / 64f
                val stroke = Stroke(3.2f * scale, cap = StrokeCap.Round)
                val top = androidx.compose.ui.geometry.Offset(9f * scale, 6f * scale)
                val circle = androidx.compose.ui.geometry.Size(46f * scale, 46f * scale)
                drawArc(palette.quotaTrack, 135f, 270f, false, top, circle, style = stroke)
                gauge.ring?.let { drawArc(if (it < 10) palette.warn else palette.ok, 135f, (270 * it / 100).toFloat(), false, top, circle, style = stroke) }
                gauge.dots?.let { dots -> listOf(21f to 49f, 28.5f to 51.5f, 35.5f to 51.5f, 43f to 49f).forEachIndexed { index, (x, y) -> drawCircle(if (index < dots) palette.ok else palette.quotaTrack, 1.9f * scale, androidx.compose.ui.geometry.Offset(x * scale, y * scale)) } }
            }
            if (gauge.loading) CircularProgressIndicator(Modifier.align(Alignment.TopCenter).padding(top = 18.dp).size(20.dp), color = palette.ok, strokeWidth = 2.dp)
            else if (gauge.showsBrand) ModelBrand(item, Modifier.align(Alignment.TopCenter).padding(top = 16.dp).size(24.dp))
            if (gauge.value.isNotEmpty()) Text(gauge.value, modifier = Modifier.align(Alignment.TopCenter).padding(top = 43.dp), color = palette.ok, fontSize = 11.sp)
        }
        Text(label, color = palette.ok, fontSize = 10.sp, letterSpacing = 1.sp)
    }
}
@Composable fun ModelUsageDetails(item: SummonJson) {
    val palette = LocalSummonPalette.current
    val usage = item["usage"]
    val isExecutor = item["role"].stringValue == "executor"
    val enabledEngines = item["enabledEngines"].array.orEmpty().mapNotNull { eng ->
        eng["shortLabel"].string?.takeIf { it.isNotBlank() } ?: eng["name"].string?.takeIf { it.isNotBlank() }
    }
    val subtitle = item["model"].stringValue.ifBlank { if (isExecutor) item["roleLabel"].stringValue else "" }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        ModelBrand(item, Modifier.size(32.dp))
        Column {
            Text(item["name"].stringValue.ifBlank { if (isExecutor) "工作引擎" else "模型与用量" }, style = MaterialTheme.typography.titleMedium)
            if (subtitle.isNotBlank()) Text(subtitle, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
        }
    }
    (usage["balances"].array.orEmpty() + listOfNotNull(usage["balance"].takeIf { it is SummonJson.Obj })).forEach { Text(modelMoney(it), style = MaterialTheme.typography.headlineSmall, color = palette.ok) }
    usage["windows"].array.orEmpty().forEach { window ->
        val remaining = window["remainingPercent"].modelNumber()
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(window["name"].stringValue); Text(remaining?.let { "${it.roundToInt()}% 剩余" } ?: "—", color = palette.ok) }
        if (remaining != null) LinearProgressIndicator(progress = { (remaining / 100).coerceIn(0.0, 1.0).toFloat() }, modifier = Modifier.fillMaxWidth(), color = palette.ok)
        if (window["resetsAt"].stringValue.isNotBlank()) Text("重置：${window["resetsAt"].stringValue}", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    }
    if (usage["credits"].modelNumber() != null) Text("附加点数 ${usage["credits"].stringValue} credits", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    if (usage["unlimited"].bool == true) Text("额外额度不设限", color = palette.ok)
    if (usage["status"].stringValue == "not_connected") Text(usage["note"].stringValue.ifBlank { "未启用" }, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "unconfigured") Text("选择默认模型后读取额度", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "loading") Text("正在读取额度…", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["unsupported"].bool == true || usage["status"].stringValue == "unsupported") Text(usage["note"].stringValue.ifBlank { "已连接 · 未提供额度接口" }, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "shared") Text(usage["note"].stringValue, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
    else if (usage["status"].stringValue == "error") Text(if (usage["stale"].bool == true) "上次读取 · 当前暂未更新" else usage["error"].stringValue.ifBlank { "暂时无法读取" }, color = palette.warn)
    else if (usage["windows"].array.orEmpty().isEmpty() && usage["balances"].array.orEmpty().isEmpty() && usage["balance"] !is SummonJson.Obj) Text("供应商未返回额度数值", color = palette.textSecondary)
    if (isExecutor && enabledEngines.size > 1) Text("已启用：${enabledEngines.joinToString(" · ")}", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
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
    val item = store.modelSummary[role]
    val title = if (role == "work" || item["role"].stringValue == "executor") "工作引擎额度" else "聊天模型额度"
    if (embedded) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            ModelUsageDetails(item)
            HorizontalDivider(color = palette.hairline)
            TextButton(onClick = onOpenModels, modifier = Modifier.fillMaxWidth()) { Text("管理模型") }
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
                ModelUsageDetails(item)
                HorizontalDivider(color = palette.hairline)
                TextButton(onClick = onOpenModels, modifier = Modifier.fillMaxWidth()) { Text("管理模型") }
            }
        }
    }
}

@Composable fun ModelSettingsScreen(store: SummonStore, embedded: Boolean = false, onBack: () -> Unit) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    var data by remember { mutableStateOf<SummonJson>(SummonJson.Null) }
    var draft by remember { mutableStateOf<SummonJson>(SummonJson.Null) }
    var login by remember { mutableStateOf<SummonJson>(SummonJson.Null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    suspend fun reload() { data = store.request("/api/model-settings"); if (draft !is SummonJson.Obj) draft = data["connections"].array.orEmpty().firstOrNull { it["active"].bool == true } ?: SummonJson.Null; store.refreshModelUsage() }
    fun perform(block: suspend () -> Unit) { if (!busy) scope.launch { busy = true; error = null; try { block() } catch (e: Exception) { if (e is CancellationException) throw e; error = e.localizedMessage } finally { busy = false } } }
    LaunchedEffect(store.settings, store.protocolReady) { if (!store.protocolReady) return@LaunchedEffect; try { reload() } catch (e: Exception) { if (e is CancellationException) throw e; error = e.localizedMessage } }
    LaunchedEffect(login["id"].stringValue, login["status"].stringValue) {
        if (login["status"].stringValue in listOf("starting", "waiting")) {
            try { while (isActive) { delay(2000); val result = store.request("/api/model-settings/connections/${SummonApiClient.component(login["id"].stringValue)}/login"); login = result; if (result["status"].stringValue !in listOf("starting", "waiting")) { if (result["status"].stringValue == "completed") reload(); break } } } catch (e: Exception) { if (e is CancellationException) throw e; error = e.localizedMessage }
        }
    }
    val bodyContent: @Composable (Modifier) -> Unit = { contentModifier ->
        Column(contentModifier.verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            error?.let { Text(it, color = palette.warn) }
            if (store.modelSummary["chat"].obj != null) {
                Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                    Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("聊天模型", style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                        ModelUsageDetails(store.modelSummary["chat"])
                    }
                }
            }
            if (store.modelSummary["work"].obj != null) {
                Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                    Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("工作引擎", style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                        ModelUsageDetails(store.modelSummary["work"])
                    }
                }
            }
            val configuredConnections = data["connections"].array.orEmpty().filter { it["configured"].bool == true }
            if (configuredConnections.isNotEmpty()) {
                val routing = data["roleRouting"]
                Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                    Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("角色模型分配", style = MaterialTheme.typography.titleMedium)
                        Text("任务监督默认跟随快读设置，也可单独指定模型。", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
                        listOf(
                            Triple("fast_read", "快读", false),
                            Triple("task_observer", "任务监督", true),
                            Triple("conversation", "主对话", false),
                            Triple("pi_session", "独立 Pi", false),
                        ).forEach { (roleKey, roleTitle, optionalFollowFast) ->
                            val slot = routing[roleKey]
                            val currentConnId = slot["connection_id"].string.orEmpty()
                            val currentModel = slot["model"].string.orEmpty()
                            val choices = buildList {
                                if (optionalFollowFast) add("__follow_fast__" to "跟随快读（默认）")
                                configuredConnections.forEach { conn ->
                                    val cid = conn["id"].stringValue
                                    val cname = conn["name"].stringValue
                                    val cmodel = conn["model"].stringValue
                                    add("$cid||$cmodel" to if (cmodel.isNotBlank()) "$cname · $cmodel" else cname)
                                }
                            }
                            val currentKey = if (currentConnId.isEmpty() && optionalFollowFast) "__follow_fast__" else "$currentConnId||$currentModel"
                            val currentLabel = choices.firstOrNull { it.first == currentKey }?.second
                                ?: if (currentConnId.isEmpty() && optionalFollowFast) "跟随快读（默认）"
                                else {
                                    val cname = configuredConnections.firstOrNull { it["id"].string == currentConnId }?.get("name")?.string ?: currentConnId
                                    if (currentModel.isNotBlank()) "$cname · $currentModel" else cname.ifBlank { "默认" }
                                }
                            var menuOpen by remember(roleKey) { mutableStateOf(false) }
                            Box {
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(palette.surfaceElevated)
                                        .clickable(enabled = !busy) { menuOpen = true }
                                        .padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(roleTitle, style = MaterialTheme.typography.bodyMedium)
                                    Text(currentLabel, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                                }
                                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, modifier = Modifier.heightIn(max = 300.dp)) {
                                    choices.forEach { (choiceKey, label) ->
                                        DropdownMenuItem(
                                            text = { Text(label) },
                                            onClick = {
                                                menuOpen = false
                                                perform {
                                                    val next = routing.obj.orEmpty().toMutableMap()
                                                    if (choiceKey == "__follow_fast__") {
                                                        next[roleKey] = SummonJson.Null
                                                    } else {
                                                        val parts = choiceKey.split("||", limit = 2)
                                                        val cid = parts.getOrElse(0) { "" }
                                                        val cmodel = parts.getOrElse(1) { "" }
                                                        next[roleKey] = SummonJson.obj(
                                                            "connection_id" to SummonJson.Str(cid),
                                                            "model" to SummonJson.Str(cmodel),
                                                            "thinking_level" to SummonJson.Str(if (roleKey == "fast_read" || roleKey == "task_observer") "off" else "high"),
                                                        )
                                                    }
                                                    data = store.request("/api/model-settings/routing", "POST", SummonJson.obj("roleRouting" to SummonJson.Obj(next)))
                                                }
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Text("默认模型连接", style = MaterialTheme.typography.titleMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                listOf("codex" to "Codex 订阅", "grok" to "Grok 订阅", "api" to "通用 API").forEach { (kind, title) -> TextButton(enabled = !busy, onClick = { draft = SummonJson.obj("kind" to SummonJson.Str(kind), "name" to SummonJson.Str(title), "model" to SummonJson.Str(when(kind) { "codex" -> "gpt-6-luna"; "grok" -> "grok-4.7"; else -> "" })); login = SummonJson.Null }) { Text("+ $title", fontSize = 12.sp) } }
            }
            data["connections"].array.orEmpty().forEach { item ->
                val isSelected = draft["id"].stringValue == item["id"].stringValue
                Surface(shape = RoundedCornerShape(14.dp), color = if (isSelected) palette.selectionBg else palette.surface, modifier = Modifier.fillMaxWidth().clickable { draft = item; login = SummonJson.Null }) {
                    Row(Modifier.padding(14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        ModelBrand(item)
                        Column(Modifier.weight(1f)) {
                            Text(item["name"].stringValue)
                            Text(item["model"].stringValue, color = palette.textSecondary, fontSize = 12.sp)
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            if (item["active"].bool == true) Text("默认", color = palette.ok, fontSize = 12.sp)
                            if (item["configured"].bool == false) Text("待连接", color = palette.textSecondary, fontSize = 12.sp)
                        }
                    }
                }
            }
            if (draft is SummonJson.Obj) {
                val selected = data["connections"].array.orEmpty().firstOrNull { it["id"].stringValue == draft["id"].stringValue } ?: SummonJson.Null
                key(draft["id"].stringValue, draft["kind"].stringValue, selected["configured"].bool) {
                    ModelConnectionForm(draft, selected, data["presets"].array.orEmpty(), busy,
                        onSave = { payload -> perform {
                            val oldIds = data["connections"].array.orEmpty().map { it["id"].stringValue }.toSet()
                            data = store.request("/api/model-settings/connections", "POST", payload)
                            val entry = data["connections"].array.orEmpty().first { if (payload["id"].stringValue.isNotEmpty()) it["id"].stringValue == payload["id"].stringValue else it["id"].stringValue !in oldIds }
                            draft = entry
                            val id = entry["id"].stringValue
                            if (entry["kind"].stringValue != "api" && entry["configured"].bool != true) {
                                login = store.request("/api/model-settings/connections/${SummonApiClient.component(id)}/login", "POST", SummonJson.obj())
                            }
                            store.refreshModelUsage(true)
                        } },
                        onImport = { perform { data = store.request("/api/model-settings/local/import", "POST", SummonJson.obj("kind" to draft["kind"])); draft = data["connections"].array.orEmpty().first { it["id"].stringValue == data["importedId"].stringValue }; store.refreshModelUsage(true) } },
                        onAuthorize = { perform { login = store.request("/api/model-settings/connections/${SummonApiClient.component(selected["id"].stringValue)}/login", "POST", SummonJson.obj()) } },
                        onSetDefault = { id -> perform {
                            data = store.request("/api/model-settings/active", "POST", SummonJson.obj("id" to id))
                            store.refreshModelUsage(true)
                        } },
                        onRemove = { perform { data = store.request("/api/model-settings/connections/${SummonApiClient.component(selected["id"].stringValue)}", "DELETE"); draft = data["connections"].array.orEmpty().firstOrNull { it["active"].bool == true } ?: SummonJson.Null; store.refreshModelUsage(true) } },
                        onDiscover = { store.request("/api/model-settings/connections/${SummonApiClient.component(selected["id"].stringValue)}/models?discover=1")["models"].array.orEmpty() })
                }
            }
            if (login["status"].stringValue in listOf("starting", "waiting")) {
                Text("订阅授权", style = MaterialTheme.typography.titleMedium)
                Text(login["userCode"].stringValue, style = MaterialTheme.typography.headlineMedium)
                if (login["verificationUri"].stringValue.isNotBlank()) Button(onClick = { uriHandler.openUri(login["verificationUri"].stringValue) }) { Text("打开授权页面") }
                TextButton(onClick = { perform { login = store.request("/api/model-settings/connections/${SummonApiClient.component(login["id"].stringValue)}/login", "DELETE") } }) { Text("取消授权") }
            }
            if (login["error"].stringValue.isNotBlank()) Text(login["error"].stringValue, color = palette.warn)
            Text("新建 Bot 使用这里选择的默认模型。", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
        }
    }
    if (embedded) {
        Column(Modifier.fillMaxWidth().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onBack) { Text("返回") }
                Text("模型与用量", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(enabled = !busy && store.protocolReady, onClick = { perform { store.refreshModelUsage(true); reload() } }) { Text("刷新") }
            }
            bodyContent(Modifier.fillMaxWidth())
        }
    } else {
        Scaffold(containerColor = palette.background, topBar = { Row(Modifier.fillMaxWidth().statusBarsPadding(), verticalAlignment = Alignment.CenterVertically) { TextButton(onClick = onBack) { Text("返回") }; Text("模型与用量", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium); TextButton(enabled = !busy && store.protocolReady, onClick = { perform { store.refreshModelUsage(true); reload() } }) { Text("刷新") } } }) { padding ->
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

@Composable private fun ModelConnectionForm(entry: SummonJson, selected: SummonJson, presets: List<SummonJson>, busy: Boolean, onSave: (SummonJson) -> Unit, onImport: () -> Unit, onAuthorize: () -> Unit, onSetDefault: (SummonJson) -> Unit, onRemove: () -> Unit, onDiscover: suspend () -> List<SummonJson>) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val kind = entry["kind"].stringValue
    var fields by remember { mutableStateOf(entry.obj.orEmpty().toMutableMap().apply {
        putIfAbsent("provider", SummonJson.Str("openai-compatible"))
        putIfAbsent("api", SummonJson.Str("openai-completions"))
        put("apiKey", SummonJson.Str(""))
    }.toMap()) }
    var choices by remember { mutableStateOf<List<SummonJson>>(emptyList()) }
    var localError by remember { mutableStateOf<String?>(null) }
    fun set(key: String, value: SummonJson) { fields = fields + (key to value) }
    @Composable fun field(title: String, key: String, secret: Boolean = false) {
        OutlinedTextField(value = fields[key]?.stringValue.orEmpty(), onValueChange = { set(key, SummonJson.Str(it)) }, label = { Text(title) }, singleLine = true, enabled = !busy, modifier = Modifier.fillMaxWidth(), visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None)
    }
    field("连接名称", "name")
    if (kind == "api") {
        field("服务商 ID", "provider")
        ModelChoice("应用服务商预设", fields["provider"]?.stringValue.orEmpty(), presets.map { it["id"].stringValue to it["name"].stringValue }, enabled = !busy) { id ->
            val preset = presets.first { it["id"].stringValue == id }
            fields = fields + mapOf("provider" to preset["id"], "api" to preset["api"], "baseUrl" to preset["baseUrl"])
            choices = emptyList()
        }
        ModelChoice("接口协议", fields["api"]?.stringValue.orEmpty(), listOf("openai-completions" to "OpenAI Chat Completions", "openai-responses" to "OpenAI Responses", "anthropic-messages" to "Anthropic Messages")) { set("api", SummonJson.Str(it)) }
        field("API 地址", "baseUrl"); field(if (selected["configured"].bool == true) "API Key（留空保留）" else "API Key", "apiKey", true)
        Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(checked = fields["allowNoKey"]?.bool == true, onCheckedChange = { set("allowNoKey", SummonJson.Bool(it)) }); Text("这个服务无需 API Key") }
    } else {
        Text(if (selected["configured"].bool == true) "订阅已连接" else "保存后通过设备码授权", color = palette.ok)
        if (selected !is SummonJson.Obj) TextButton(enabled = !busy, onClick = onImport) { Text("导入服务器上的 ${if (kind == "codex") "Codex" else "Grok"} 登录") }
        if (selected is SummonJson.Obj && selected["authMode"].stringValue !in setOf("codex-local", "grok-local")) TextButton(enabled = !busy, onClick = onAuthorize) { Text("授权订阅") }
    }
    field("默认模型 ID", "model")
    if (selected is SummonJson.Obj) TextButton(enabled = !busy, onClick = { scope.launch { try { choices = onDiscover() } catch (e: Exception) { localError = e.localizedMessage } } }) { Text("获取模型目录") }
    val preset = presets.firstOrNull { it["id"].string == fields["provider"]?.string }
    val modelChoices = (choices + preset?.get("models")?.array.orEmpty()).distinctBy { it["id"].stringValue }
    val model = fields["model"]?.stringValue.orEmpty()
    if (modelChoices.isNotEmpty()) ModelChoice("选择模型", model, modelChoices.map {
        it["id"].stringValue to it["name"].stringValue.ifBlank { it["id"].stringValue }
    }, enabled = !busy) { set("model", SummonJson.Str(it)) }
    val levels = modelChoices.firstOrNull { it["id"].stringValue == model }?.get("thinkingLevels")?.array
        ?: selected["thinkingLevels"].array.takeIf { selected["model"].stringValue == model }
    ModelThinkingField("思考强度", "供应商默认", fields["thinkingLevel"]?.stringValue.orEmpty(), levels, !busy) {
        set("thinkingLevel", SummonJson.Str(it))
    }
    field("上下文上限（留空使用模型默认）", "contextWindow")
    field("输出上限（留空使用模型默认）", "maxTokens")
    if (kind == "api") { field("余额查询路径（可选）", "balancePath"); field("余额 JSON 字段（可选）", "balanceField"); field("余额币种（默认 USD）", "balanceCurrency") }
    localError?.let { Text(it, color = palette.warn) }
    Button(enabled = !busy, modifier = Modifier.fillMaxWidth(), onClick = {
        val payload = (fields - listOf("usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels")).toMutableMap()
        for (key in listOf("contextWindow", "maxTokens")) payload[key] = fields[key] ?: SummonJson.Null
        payload["thinkingLevel"] = fields["thinkingLevel"]?.stringValue?.trim()?.takeIf { it.isNotEmpty() }
            ?.let { SummonJson.Str(it) } ?: SummonJson.Null
        onSave(SummonJson.Obj(payload))
    }) { Text(if (busy) "正在保存…" else if (kind == "api" || selected["configured"].bool == true) "保存配置" else "保存并授权") }
    val id = selected["id"].string
    if (id != null) {
        val isDefault = selected["active"].bool == true
        Button(enabled = !busy, onClick = { onSetDefault(if (isDefault) SummonJson.Null else SummonJson.Str(id)) }) {
            Text(if (isDefault) "取消默认" else "设为默认")
        }
        if (!isDefault) TextButton(enabled = !busy, onClick = onRemove) { Text("移除此连接") }
    }
}
@Composable private fun ModelChoice(title: String, current: String, choices: List<Pair<String, String>>, enabled: Boolean = true, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box { OutlinedButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.fillMaxWidth()) { Text("$title：${choices.firstOrNull { it.first == current }?.second ?: current}") }; DropdownMenu(expanded = open, onDismissRequest = { open = false }, modifier = Modifier.heightIn(max = 300.dp)) { choices.forEach { (id, name) -> DropdownMenuItem(text = { Text(name) }, onClick = { open = false; onSelect(id) }) } } }
}
