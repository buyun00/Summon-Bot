package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private val VAULT_CATEGORIES = listOf(
    "account" to "账号密码",
    "ssh" to "SSH / 服务器",
    "api" to "API / Token",
    "url" to "链接地址",
    "env" to "环境变量",
    "custom" to "其他凭据",
)

private data class VaultFieldDraft(
    val key: String = "",
    val originalKey: String = "",
    val label: String = "",
    val value: String = "",
    val hasExisting: Boolean = false,
    val secret: Boolean = true,
    val envName: String = "",
)

@Composable
fun VaultScreen(
    store: SummonStore,
    embedded: Boolean = false,
    onBack: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current

    var items by remember { mutableStateOf<List<SummonVaultItem>>(emptyList()) }
    var protectionLabel by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var revealedKeys by remember { mutableStateOf<Set<String>>(emptySet()) }
    var revealedValues by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var notice by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var editingItem by remember { mutableStateOf<SummonVaultItem?>(null) }
    var showCreateDialog by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<SummonVaultItem?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            revealedKeys = emptySet()
            revealedValues = emptyMap()
        }
    }

    suspend fun reload() {
        if (!store.protocolReady) return
        loading = true
        error = null
        try {
            val (label, loaded) = store.fetchVault()
            protectionLabel = label
            items = loaded
            revealedKeys = emptySet()
            revealedValues = emptyMap()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            error = e.localizedMessage?.takeIf { it.isNotBlank() } ?: "加载凭据保险箱失败。"
        } finally {
            loading = false
        }
    }

    LaunchedEffect(store.activeNodeID, store.protocolReady) {
        if (store.protocolReady) reload()
    }

    val filtered = remember(items, query) {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) items
        else items.filter { item ->
            item.name.lowercase().contains(needle)
                || item.id.lowercase().contains(needle)
                || item.displayCategory.lowercase().contains(needle)
                || item.note.orEmpty().lowercase().contains(needle)
                || item.allowedHosts.any { it.lowercase().contains(needle) }
                || item.fields.any { f ->
                    f.key.lowercase().contains(needle)
                        || f.displayLabel.lowercase().contains(needle)
                        || f.envName.orEmpty().lowercase().contains(needle)
                }
        }
    }

    val bodyContent: @Composable (Modifier) -> Unit = { contentModifier ->
        Column(
            contentModifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = palette.surface,
                border = BorderStroke(0.6.dp, palette.hairline),
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(12.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    Icon(Icons.Filled.Lock, null, tint = palette.ok, modifier = Modifier.padding(top = 2.dp).size(18.dp))
                    Text(
                        "${protectionLabel ?: "本机加密存储"} · 点击小眼睛按需解密查看。AI 只能看到目录与 {{vault:id.key}} 占位符，执行命令或代理请求时由宿主机在安全边界内注入，明文绝不进入模型上下文。",
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.textSecondary,
                    )
                }
            }

            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("搜索凭据名称、ID、字段或环境变量…") },
                leadingIcon = { Icon(Icons.Filled.Search, null, modifier = Modifier.size(18.dp)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )

            notice?.let { Text(it, color = palette.ok, style = MaterialTheme.typography.bodySmall) }
            error?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }

            if (loading && items.isEmpty()) {
                Box(Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                }
            } else if (filtered.isEmpty()) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = palette.surface,
                    border = BorderStroke(0.6.dp, palette.hairline),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        Modifier.fillMaxWidth().padding(20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            if (items.isEmpty()) "保险箱暂无凭据" else "没有匹配的凭据",
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Text(
                            if (items.isEmpty()) "点击右上角「新增」保存账号、密码、SSH 密钥路径、链接地址或 API Token。" else "请尝试其他搜索关键词。",
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.textSecondary,
                        )
                    }
                }
            } else {
                filtered.forEach { item ->
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = palette.surface,
                        border = BorderStroke(0.6.dp, palette.hairline),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(item.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                                    Text(
                                        "${item.displayCategory} · ${item.id}",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = palette.textSecondary,
                                    )
                                }
                                IconButton(onClick = { editingItem = item }, modifier = Modifier.size(32.dp)) {
                                    Icon(Icons.Filled.Edit, "编辑", tint = palette.textSecondary, modifier = Modifier.size(17.dp))
                                }
                                IconButton(onClick = { pendingDelete = item }, modifier = Modifier.size(32.dp)) {
                                    Icon(Icons.Filled.Delete, "删除", tint = palette.warn, modifier = Modifier.size(17.dp))
                                }
                            }
                            if (!item.note.isNullOrBlank()) {
                                Text(item.note, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                            }
                            if (item.allowedHosts.isNotEmpty()) {
                                Text(
                                    "代理白名单：${item.allowedHosts.joinToString(", ")}",
                                    style = MaterialTheme.typography.labelSmall,
                                    fontFamily = FontFamily.Monospace,
                                    color = palette.textSecondary,
                                )
                            }
                            item.fields.forEach { field ->
                                HorizontalDivider(color = palette.hairline)
                                val revealKey = "${item.id}.${field.key}"
                                val isRevealed = !field.secret || (revealKey in revealedKeys && revealKey in revealedValues)
                                val isMasked = field.secret && !isRevealed
                                val displayValue = if (field.secret) revealedValues[revealKey].orEmpty() else field.value.orEmpty()
                                val placeholder = field.placeholder?.takeIf { it.isNotBlank() } ?: "{{vault:${item.id}.${field.key}}}"
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Row(
                                        Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            field.displayLabel,
                                            style = MaterialTheme.typography.labelMedium,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.weight(1f),
                                        )
                                        if (!field.envName.isNullOrBlank()) {
                                            Text(
                                                "env: ${field.envName}",
                                                style = MaterialTheme.typography.labelSmall,
                                                fontFamily = FontFamily.Monospace,
                                                color = palette.textSecondary,
                                            )
                                        }
                                        if (field.secret) {
                                            IconButton(
                                                onClick = {
                                                    if (revealKey in revealedKeys) {
                                                        revealedKeys = revealedKeys - revealKey
                                                        revealedValues = revealedValues - revealKey
                                                    } else {
                                                        scope.launch {
                                                            error = null
                                                            try {
                                                                val value = store.revealVaultField(item.id, field.key)
                                                                revealedValues = revealedValues + (revealKey to value)
                                                                revealedKeys = revealedKeys + revealKey
                                                            } catch (e: Exception) {
                                                                if (e is CancellationException) throw e
                                                                error = e.localizedMessage?.takeIf { it.isNotBlank() } ?: "读取明文失败。"
                                                            }
                                                        }
                                                    }
                                                },
                                                modifier = Modifier.size(28.dp),
                                            ) {
                                                Icon(
                                                    if (isMasked) Icons.Filled.Visibility else Icons.Filled.VisibilityOff,
                                                    if (isMasked) "按需显示明文" else "隐藏明文",
                                                    tint = palette.textSecondary,
                                                    modifier = Modifier.size(16.dp),
                                                )
                                            }
                                        }
                                        IconButton(
                                            onClick = {
                                                scope.launch {
                                                    error = null
                                                    try {
                                                        val value = when {
                                                            !field.secret -> field.value.orEmpty()
                                                            revealKey in revealedValues -> revealedValues[revealKey].orEmpty()
                                                            else -> store.revealVaultField(item.id, field.key)
                                                        }
                                                        clipboard.setText(AnnotatedString(value))
                                                        notice = "已复制「${field.displayLabel}」"
                                                    } catch (e: Exception) {
                                                        if (e is CancellationException) throw e
                                                        error = e.localizedMessage?.takeIf { it.isNotBlank() } ?: "读取明文失败。"
                                                    }
                                                }
                                            },
                                            modifier = Modifier.size(28.dp),
                                        ) {
                                            Icon(Icons.Filled.ContentCopy, "复制值", tint = palette.textSecondary, modifier = Modifier.size(15.dp))
                                        }
                                    }
                                    Text(
                                        text = if (isMasked) "••••••••••••" else displayValue.ifEmpty { "(空)" },
                                        style = MaterialTheme.typography.bodySmall,
                                        fontFamily = FontFamily.Monospace,
                                        color = MaterialTheme.colorScheme.onSurface,
                                    )
                                    Text(
                                        text = "占位符：$placeholder（点击复制）",
                                        style = MaterialTheme.typography.labelSmall,
                                        fontFamily = FontFamily.Monospace,
                                        color = palette.ok,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .clickable {
                                                clipboard.setText(AnnotatedString(placeholder))
                                                notice = "已复制占位符 $placeholder"
                                            }
                                            .padding(vertical = 2.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }

    if (embedded) {
        Column(Modifier.fillMaxWidth().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onBack) { Text("返回") }
                Text("凭据保险箱", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(enabled = store.protocolReady, onClick = { showCreateDialog = true }) { Text("新增") }
            }
            bodyContent(Modifier.fillMaxWidth())
        }
    } else {
        Scaffold(
            containerColor = palette.background,
            topBar = {
                Row(
                    Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = onBack) { Text("返回") }
                    Text("凭据保险箱", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    TextButton(enabled = store.protocolReady, onClick = { showCreateDialog = true }) { Text("新增") }
                }
            },
        ) { padding ->
            bodyContent(Modifier.fillMaxSize().padding(padding))
        }
    }

    if (showCreateDialog || editingItem != null) {
        VaultEditorDialog(
            initial = editingItem,
            onDismiss = {
                showCreateDialog = false
                editingItem = null
            },
            onSave = { id, name, category, note, allowedHosts, fields ->
                val prevBaseUrl = editingItem?.baseUrl
                scope.launch {
                    try {
                        store.saveVaultItem(id, name, category, note, fields, allowedHosts, prevBaseUrl)
                        showCreateDialog = false
                        editingItem = null
                        notice = "已保存凭据「$name」"
                        reload()
                    } catch (e: Exception) {
                        error = e.localizedMessage?.takeIf { it.isNotBlank() } ?: "保存凭据失败。"
                    }
                }
            },
        )
    }

    pendingDelete?.let { target ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text("删除凭据") },
            text = { Text("确定要删除「${target.name}」吗？引用该条目的占位符将无法继续替换。") },
            confirmButton = {
                TextButton(onClick = {
                    val item = target
                    pendingDelete = null
                    scope.launch {
                        try {
                            store.deleteVaultItem(item.id)
                            notice = "已删除「${item.name}」"
                            reload()
                        } catch (e: Exception) {
                            error = e.localizedMessage?.takeIf { it.isNotBlank() } ?: "删除凭据失败。"
                        }
                    }
                }) { Text("删除", color = palette.warn) }
            },
            dismissButton = { TextButton(onClick = { pendingDelete = null }) { Text("取消") } },
        )
    }
}

@Composable
private fun VaultEditorDialog(
    initial: SummonVaultItem?,
    onDismiss: () -> Unit,
    onSave: (id: String?, name: String, category: String, note: String, allowedHosts: List<String>, fields: List<SummonVaultField>) -> Unit,
) {
    val palette = LocalSummonPalette.current
    var name by remember(initial) { mutableStateOf(initial?.name.orEmpty()) }
    var category by remember(initial) { mutableStateOf(initial?.category ?: "account") }
    var note by remember(initial) { mutableStateOf(initial?.note.orEmpty()) }
    var allowedHostsText by remember(initial) { mutableStateOf(initial?.allowedHosts.orEmpty().joinToString(", ")) }
    var fields by remember(initial) {
        mutableStateOf(
            if (initial != null && initial.fields.isNotEmpty()) {
                initial.fields.map {
                    VaultFieldDraft(
                        key = it.key,
                        originalKey = it.key,
                        label = it.displayLabel,
                        value = if (it.secret) "" else it.value.orEmpty(),
                        hasExisting = it.hasValue,
                        secret = it.secret,
                        envName = it.envName.orEmpty(),
                    )
                }
            } else {
                listOf(
                    VaultFieldDraft(key = "host", label = "地址 / 链接", value = "", secret = false),
                    VaultFieldDraft(key = "secret", label = "密码 / Token", value = "", secret = true),
                )
            }
        )
    }
    var validationError by remember { mutableStateOf<String?>(null) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "新增凭据" else "编辑凭据") },
        text = {
            Column(
                Modifier.fillMaxWidth().heightIn(max = 440.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("名称") },
                    placeholder = { Text("例如：阿里云生产服务器") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    VAULT_CATEGORIES.forEach { (key, label) ->
                        FilterChip(
                            selected = category == key,
                            onClick = { category = key },
                            label = { Text(label, fontSize = 12.sp) },
                        )
                    }
                }
                OutlinedTextField(
                    value = note,
                    onValueChange = { note = it },
                    label = { Text("备注（AI 可见，勿填明文密码）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = allowedHostsText,
                    onValueChange = { allowedHostsText = it },
                    label = { Text("允许 HTTP 代理域名（逗号分隔，选填）") },
                    placeholder = { Text("如：api.openai.com, *.aliyuncs.com") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                HorizontalDivider(color = palette.hairline)
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text("字段列表", style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
                    TextButton(onClick = {
                        fields = fields + VaultFieldDraft(key = "field_${fields.size + 1}", label = "", value = "", secret = true)
                    }) {
                        Icon(Icons.Filled.Add, null, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("加字段")
                    }
                }
                fields.forEachIndexed { idx, draft ->
                    val keepBlank = draft.hasExisting && draft.secret
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = palette.surfaceElevated,
                        border = BorderStroke(0.6.dp, palette.hairline),
                    ) {
                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                OutlinedTextField(
                                    value = draft.key,
                                    onValueChange = { next -> fields = fields.toMutableList().also { it[idx] = draft.copy(key = next) } },
                                    label = { Text("字段 Key") },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f),
                                )
                                OutlinedTextField(
                                    value = draft.label,
                                    onValueChange = { next -> fields = fields.toMutableList().also { it[idx] = draft.copy(label = next) } },
                                    label = { Text("显示名") },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            OutlinedTextField(
                                value = draft.value,
                                onValueChange = { next -> fields = fields.toMutableList().also { it[idx] = draft.copy(value = next) } },
                                label = { Text(if (keepBlank) "已加密保存（留空保持不变）" else "值") },
                                singleLine = true,
                                visualTransformation = if (draft.secret) PasswordVisualTransformation() else VisualTransformation.None,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            OutlinedTextField(
                                value = draft.envName,
                                onValueChange = { next -> fields = fields.toMutableList().also { it[idx] = draft.copy(envName = next) } },
                                label = { Text("可选：同步环境变量名") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                Checkbox(
                                    checked = draft.secret,
                                    onCheckedChange = { checked -> fields = fields.toMutableList().also { it[idx] = draft.copy(secret = checked) } },
                                )
                                Text("保密遮罩", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                if (fields.size > 1) {
                                    TextButton(onClick = { fields = fields.filterIndexed { i, _ -> i != idx } }) {
                                        Text("删除字段", color = palette.warn, fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
                validationError?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = {
            Button(onClick = {
                val trimmedName = name.trim()
                if (trimmedName.isEmpty()) {
                    validationError = "请输入凭据名称"
                    return@Button
                }
                val parsed = fields.mapNotNull { f ->
                    val k = f.key.trim()
                    val keepExisting = f.hasExisting && f.value.isEmpty()
                    if (k.isEmpty() && f.value.isEmpty() && !keepExisting) null
                    else if (f.value.isEmpty() && !keepExisting) null
                    else SummonVaultField(
                        key = k.ifEmpty { "value" },
                        label = f.label.trim().ifEmpty { k.ifEmpty { "value" } },
                        value = if (keepExisting) null else f.value,
                        secret = f.secret,
                        envName = f.envName.trim().ifEmpty { null },
                        keepExisting = keepExisting,
                        originalKey = f.originalKey.ifBlank { null },
                    )
                }
                if (parsed.isEmpty()) {
                    validationError = "至少需要填写一个字段"
                    return@Button
                }
                val allowedHosts = allowedHostsText
                    .split(Regex("""[,，;\s]+"""))
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                onSave(initial?.id, trimmedName, category, note, allowedHosts, parsed)
            }) { Text("保存") }
        },
        dismissButton = { OutlinedButton(onClick = onDismiss) { Text("取消") } },
    )
}
