package org.lin0.relay

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

private data class EditorRoute(val kind: String, val record: SummonJson = SummonJson.Null)

private class ResourceList {
    var items by mutableStateOf<List<SummonJson>>(emptyList())
    var nextCursor by mutableStateOf<String?>(null)
    var directories by mutableStateOf<List<SummonJson>>(emptyList())
    var detail by mutableStateOf<SummonReference?>(null)
    var editor by mutableStateOf<EditorRoute?>(null)
    var createBot by mutableStateOf(false)
    var loading by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
}

private class ResourceBrowser(
    val store: SummonStore,
    val section: ResourceSection,
    val scope: CoroutineScope,
    val path: String,
    val space: SummonReference?,
    val form: ResourceList,
) {
    suspend fun reload(more: Boolean = false) {
        with(form) {
            if (loading || !store.protocolReady) return
            loading = true; error = null
            try {
                if (section == ResourceSection.Bots) store.refresh()
                else if (section == ResourceSection.Connections) {
                    items = store.request("/api/engines")["items"].array.orEmpty()
                    directories = store.list("/api/workspaces")
                } else if (section == ResourceSection.Executions) {
                    val page = store.executionPage(path, if (more) nextCursor else null)
                    items = (if (more) items else emptyList()) + page["items"].array.orEmpty()
                    nextCursor = page["next_cursor"].string
                } else items = store.list(path)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) { error = failure.localizedMessage }
            finally { loading = false }
        }
    }
}

internal fun executionTitle(store: SummonStore, value: SummonJson): String {
    val title = if (value["kind"].string == "conversation") "内部对话" else value["engine"].string ?: "执行会话"
    return title + (value["bot_id"].string?.let { " · " + store.name(it) } ?: "")
}

@Composable
fun ResourcesScreen(
    store: SummonStore,
    section: ResourceSection,
    onBack: () -> Unit,
    space: SummonReference? = null,
    embedded: Boolean = false,
) {
    val scope = rememberCoroutineScope()
    val path = section.path + (space?.let { "?" + it.kind + "=" + SummonApiClient.component(it.id) }).orEmpty()
    val form = remember(path) { ResourceList() }
    with(ResourceBrowser(store, section, scope, path, space, form)) {
        with(form) {
            LaunchedEffect(path, store.protocolReady) { reload() }
            detail?.let { selected ->
                when (selected.kind) {
                    "bot" -> BotDetailsScreen(store, selected.id) { detail = null }
                    "file" -> FileDetail(store, selected, space?.takeIf { it.kind == "room" }) { detail = null }
                    else -> ReferenceDetail(store, selected) { detail = null }
                }
                return
            }

            SummonDetailsPage(section.title, onBack, embedded = embedded) {
                Row {
                    TextButton(enabled = !loading && store.protocolReady, onClick = { scope.launch { reload() } }) { Text("刷新") }
                    if (store.protocolReady) when (section) {
                        ResourceSection.Bots -> TextButton(onClick = { createBot = true }) { Text("创建 Bot") }
                        ResourceSection.Executions -> if (space == null) TextButton(onClick = { editor = EditorRoute("execution") }) { Text("打开执行会话") }
                        ResourceSection.Files -> TextButton(onClick = { editor = EditorRoute("file") }) { Text("新增资料") }
                        ResourceSection.Wakeups -> TextButton(onClick = { editor = EditorRoute("wakeup") }) { Text("新增订阅或提醒") }
                        ResourceSection.Connections -> {
                            TextButton(onClick = { editor = EditorRoute("directory") }) { Text("登记执行目录") }
                        }
                    }
                }
                if (loading) CircularProgressIndicator()
                error?.let { SummonError(it) }
                if (!store.protocolReady) store.protocolNotice?.let { SummonError(it) }
                Rows()
                if (!loading && items.isEmpty() && section in listOf(ResourceSection.Files, ResourceSection.Executions)) Text("暂无记录", color = Color.Gray)
                if (section == ResourceSection.Executions && nextCursor != null) {
                    TextButton(enabled = !loading, onClick = { scope.launch { reload(more = true) } }) { Text("加载更多执行记录") }
                }
            }

            if (createBot) CreateBotSheet(store, onCreated = { scope.launch { reload() } }, onDismiss = { createBot = false })
            editor?.let { route ->
                val close = { editor = null; scope.launch { reload() }; Unit }
                when (route.kind) {
                    "execution" -> ExecutionEditor(store, close)
                    "file" -> FileEditor(store, space = space, close = close)
                    "wakeup" -> WakeupEditor(store, route.record, space, close)
                    "directory" -> DirectoryEditor(store, route.record, close)
                }
            }
        }
    }
}

@Composable
private fun ResourceBrowser.Rows() {
    with(form) {
        when (section) {
            ResourceSection.Bots -> store.bots.forEach { bot ->
                TextButton(onClick = { detail = SummonReference("bot", bot.id) }) {
                    MemberAvatar(bot, 32.dp)
                    Text(bot.name + if (bot.isPaused) " · 已暂停" else "", Modifier.padding(start = 10.dp))
                }
            }
            ResourceSection.Executions -> items.forEach { item ->
                val summary = executionReadableSummary(item)
                val meta = summonStatus(item["status"].stringValue) + " · " + summonStatus(item["control"]["state"].stringValue)
                Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                    Text(executionTitle(store, item), style = MaterialTheme.typography.titleSmall)
                    Text(meta, style = MaterialTheme.typography.bodySmall, color = Color.Gray)
                    if (summary.isNotBlank()) {
                        Text(summary, style = MaterialTheme.typography.bodySmall, color = Color.Gray, maxLines = 2)
                    }
                }
            }
            ResourceSection.Files -> items.forEach { item ->
                val ref = SummonReference.parse(item["ref"]) ?: return@forEach
                SummonRecordRow(item["path"].string ?: store.label(ref), "v" + item["revision"].stringValue) { detail = ref }
            }
            ResourceSection.Wakeups -> {
                val extra = items.filter { it["rule"]["kind"].string != "room_base" }
                WakeupRows(store, "定时提醒与自定义订阅", extra) { editor = EditorRoute("wakeup", it) }
                Text("各群聊的基础消息关注规则请在对应群聊详情中调整。", color = Color.Gray, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp))
            }
            ResourceSection.Connections -> Connections()
        }
    }
}

@Composable
private fun ResourceBrowser.Connections() {
    with(form) {
        Text("工作引擎", style = MaterialTheme.typography.titleMedium)
        items.forEach { item ->
            val id = item["id"].string ?: return@forEach
            val enabled = item["enabled"].bool == true
            val available = item["available"].bool == true
            val statusText = if (available) "已就绪" else if (!enabled) "已停用" else "未检测到 CLI"
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
                    Text("${item["name"].string ?: id} · $statusText", style = MaterialTheme.typography.titleSmall)
                    item["summary"].string?.takeIf { it.isNotEmpty() }?.let {
                        Text(it, color = Color.Gray, style = MaterialTheme.typography.bodySmall)
                    }
                }
                TextButton(enabled = store.protocolReady && !loading, onClick = {
                    scope.launch {
                        try {
                            store.request("/api/engines/${SummonApiClient.component(id)}/check", "POST", SummonJson.obj("wake" to SummonJson.Bool(true)))
                            store.refresh()
                        } catch (failure: Exception) { error = failure.localizedMessage }
                    }
                }) { Text("自检") }
                TextButton(enabled = store.protocolReady && !loading, onClick = {
                    scope.launch {
                        try {
                            store.request("/api/engines/${SummonApiClient.component(id)}", "PATCH", SummonJson.obj("enabled" to SummonJson.Bool(!enabled)))
                            store.refresh()
                            reload()
                        } catch (failure: Exception) { error = failure.localizedMessage }
                    }
                }) { Text(if (enabled) "停用" else "启用") }
            }
        }
        Text("执行目录", style = MaterialTheme.typography.titleMedium)
        directories.forEach { item ->
            SummonRecordRow(item["name"].stringValue, item["path"].stringValue) {
                if (store.protocolReady && item["revision"].int != null) editor = EditorRoute("directory", item)
            }
        }
    }
}

@Composable
private fun WakeupRows(store: SummonStore, title: String, items: List<SummonJson>, onEdit: (SummonJson) -> Unit) {
    Text(title, style = MaterialTheme.typography.titleMedium)
    if (items.isEmpty()) Text("暂无规则", color = Color.Gray)
    items.forEach { item ->
        val rule = item["rule"]
        val name = when (rule["kind"].string) {
            "room_base" -> if (rule["mode"].string == "all") "所有消息" else "仅 @ 或回复"
            "time" -> formatSummonDate(rule["at"].string, full = true) +
                (rule["interval_ms"].int?.let { " · 每 " + (it / 60_000.0) + " 分钟" } ?: "")
            else -> listOfNotNull(rule["type"].string, rule["author"]["id"].string?.let(store::name), rule["room"].string).joinToString(" · ")
        }
        SummonRecordRow(store.name(item["bot_id"].stringValue) + " · " + name,
            if (item["enabled"].bool == true) "启用" else "已停用") { if (store.protocolReady) onEdit(item) }
    }
}

@Composable
internal fun SummonRecordRow(title: String, subtitle: String, open: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = open).padding(9.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        if (subtitle.isNotEmpty()) Text(subtitle, color = Color.Gray, style = MaterialTheme.typography.bodySmall)
    }
}
