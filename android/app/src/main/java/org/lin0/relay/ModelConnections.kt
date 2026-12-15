package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun ModelEditor.Connections() {
    with(form) {
        Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
            Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("聊天模型来源", style = MaterialTheme.typography.titleMedium)
                Text("仅用于群聊对话、快读与独立 Pi，不影响下方工作引擎。", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)

                val allConns = data["connections"].array.orEmpty()
                val localSources = data["localSubscriptions"]["sources"].array.orEmpty()
                ConnectionTabs(allConns, localSources)
                if (chatTab == "api") {
                    ApiConnections(allConns)
                } else {
                    SubscriptionConnections(allConns, localSources)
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
    }
}

@Composable
private fun ModelEditor.ConnectionTabs(allConns: List<SummonJson>, localSources: List<SummonJson>) {
    with(form) {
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
    }
}

@Composable
private fun ModelEditor.ApiConnections(allConns: List<SummonJson>) {
    with(form) {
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
    }
}

@Composable
private fun ModelEditor.SubscriptionConnections(allConns: List<SummonJson>, localSources: List<SummonJson>) {
    with(form) {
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
            SubscriptionActions(activeConn, kind, label, isLocal, isDefault, localAvailable, hasLocalConn)
            SubscriptionDetails(activeConn)
        }
    }
}

@Composable
private fun ModelEditor.SubscriptionActions(
    activeConn: SummonJson, kind: String, label: String, isLocal: Boolean,
    isDefault: Boolean, localAvailable: Boolean, hasLocalConn: Boolean,
) {
    with(form) {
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
    }
}

@Composable
private fun ModelEditor.SubscriptionDetails(activeConn: SummonJson) {
    with(form) {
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
