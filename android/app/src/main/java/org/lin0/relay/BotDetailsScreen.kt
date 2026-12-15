package org.lin0.relay

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private class BotForm(store: SummonStore, botID: String) {
    var current by mutableStateOf(store.bot(botID))
    var name by mutableStateOf(current?.name.orEmpty())
    var instructions by mutableStateOf(current?.instructions.orEmpty())
    var connection by mutableStateOf(current?.model?.get("connection_id")?.string.orEmpty())
    var model by mutableStateOf(current?.model?.get("id")?.string.orEmpty())
    var thinking by mutableStateOf(current?.model?.get("thinking_level")?.string.orEmpty())
    var avatar by mutableStateOf(current?.resolvedAvatar ?: SummonAvatar())
    var access by mutableStateOf<SummonJson>(SummonJson.Null)
    var models by mutableStateOf<List<SummonJson>>(emptyList())
    var directories by mutableStateOf<List<SummonJson>>(emptyList())
    var selectedModels by mutableStateOf<Set<String>>(emptySet())
    var selectedDirs by mutableStateOf<Set<String>>(emptySet())
    var detail by mutableStateOf<ResourceSection?>(null)
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
}

private class BotEditor(
    val store: SummonStore,
    val botID: String,
    val scope: CoroutineScope,
    val form: BotForm,
) {
    val ref = SummonReference("bot", botID)
    val accessPath = ref.path + "/access"

    fun update(action: suspend () -> Unit) {
        with(form) {
            if (busy) return
            busy = true; error = null
            scope.launch {
                try { action() }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (failure: Exception) { error = failure.localizedMessage }
                finally { busy = false }
            }
        }
    }
}

@Composable
fun BotDetailsScreen(store: SummonStore, botID: String, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val form = remember(botID) { BotForm(store, botID) }
    val editor = BotEditor(store, botID, scope, form)
    with(editor) {
        with(form) {
            val photo = rememberPhotoPicker { uri -> update { avatar = avatarFromUri(context, uri, avatar) } }

            LaunchedEffect(botID, store.protocolReady) {
                if (!store.protocolReady) return@LaunchedEffect
                try {
                    access = store.request(accessPath)
                    selectedModels = access["model_ids"].array.orEmpty().mapNotNull { it.string }.toSet()
                    selectedDirs = access["workspace_ids"].array.orEmpty().mapNotNull { it.string }.toSet()
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (failure: Exception) { error = failure.localizedMessage }
            }
            LaunchedEffect(botID, store.protocolReady) {
                if (!store.protocolReady) return@LaunchedEffect
                try {
                    val latest = SummonBot.parse(store.read(ref))
                    if (current?.revision == null) {
                        name = latest.name; instructions = latest.instructions.orEmpty(); avatar = latest.resolvedAvatar
                        connection = latest.model["connection_id"].string.orEmpty()
                        model = latest.model["id"].string.orEmpty()
                        thinking = latest.model["thinking_level"].string.orEmpty()
                    }
                    current = latest
                    models = store.request("/api/model-settings")["connections"].array.orEmpty()
                    directories = store.list("/api/workspaces")
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (failure: Exception) { error = failure.localizedMessage }
            }
            val page = detail
            if (page != null) {
                ResourcesScreen(store, page, onBack = { detail = null }, space = ref)
                return
            }

            SummonDetailsPage(current?.name ?: "Bot", onBack) {
                MemberAvatar(
                    current?.copy(avatar = avatar),
                    92.dp,
                    motion = store.botMotion(botID),
                    animated = true,
                )
                AvatarPicker(avatar) { avatar = it }
                TextButton(enabled = !busy, onClick = { photo.launch(photoRequest()) }) { Text("使用自己的图片") }
                ProfileSettings()
                AccessSettings()
            TextButton(onClick = { detail = ResourceSection.Files }) { Text("私有资料") }
            TextButton(onClick = { detail = ResourceSection.Executions }) { Text("内部对话和执行会话") }
            TextButton(onClick = { detail = ResourceSection.Wakeups }) { Text("订阅与提醒") }
            if (busy) CircularProgressIndicator()
            error?.let { SummonError(it) }
        }
        }
    }
}

@Composable
private fun BotEditor.ProfileSettings() {
    with(form) {
        val enabled = !busy && store.protocolReady && current?.revision != null
        Button(enabled = !busy && store.protocolReady, onClick = {
            update { current = store.setAvatar(avatar, botID) }
        }) { Text("保存头像") }
        Text("Bot 设置", style = MaterialTheme.typography.titleMedium)
        SummonTextField("名称", name, { name = it })
        SummonTextField("行为指令", instructions, { instructions = it }, multiline = true)
        val connections = listOf("" to "未绑定模型") + models.mapNotNull { item ->
            val id = item["id"].string ?: return@mapNotNull null
            if (id == current?.model?.get("connection_id")?.string || access["model_ids"].array.orEmpty().any { it.string == id }) {
                val baseName = item["name"].string ?: id
                val suffix = if (item["vision"]["status"].stringValue == "unsupported") "（不支持看图）" else ""
                id to "$baseName$suffix"
            } else null
        }
        val retainedConnection = current?.model?.get("connection_id")?.string
        val connectionOptions = if (retainedConnection != null && connections.none { it.first == retainedConnection }) {
            connections + (retainedConnection to "$retainedConnection · 当前绑定")
        } else connections
        SummonChoice("模型连接", connection, connectionOptions) { connection = it }
        if (connection.isNotEmpty()) {
            SummonTextField("模型名称", model, { model = it })
            val entry = models.firstOrNull { it["id"].string == connection }
            val known = model.isBlank() || model == entry?.get("model")?.string
            ModelThinkingField("推理强度", "继承连接", thinking, entry?.get("thinkingLevels")?.array.takeIf { known }) { thinking = it }
        }
        Button(enabled = enabled && name.isNotBlank(), onClick = {
            val before = current ?: return@Button
            val changes = mutableMapOf<String, SummonJson>("name" to SummonJson.Str(name.trim()), "instructions" to SummonJson.Str(instructions))
            if (connection != before.model["connection_id"].string.orEmpty() || model.trim() != before.model["id"].string.orEmpty() ||
                thinking.trim() != before.model["thinking_level"].string.orEmpty()) {
                changes["model"] = if (connection.isEmpty()) SummonJson.Null else SummonJson.Obj(buildMap {
                    put("connection_id", SummonJson.Str(connection))
                    if (model.isNotBlank()) put("id", SummonJson.Str(model.trim()))
                    if (thinking.isNotBlank()) put("thinking_level", SummonJson.Str(thinking.trim()))
                })
            }
            update { current = store.updateBot(before, *changes.toList().toTypedArray()) }
        }) { Text("保存 Bot 设置") }

    }
}

@Composable
private fun BotEditor.AccessSettings() {
    with(form) {
        val enabled = !busy && store.protocolReady && current?.revision != null
        current?.let { bot ->
            if (bot.memoryItems.isNotEmpty()) {
                Text("长期记忆与约定（${bot.memoryItems.size}）", style = MaterialTheme.typography.titleMedium)
                bot.memoryItems.forEach { item ->
                    val scopes = item["applies_to"].array.orEmpty().joinToString(" · ") { s ->
                        if (s["kind"].string == "bot") "全群通用" else "仅限群 " + s["id"].stringValue.take(8)
                    }
                    Text("${item["item_id"].stringValue} · v${item["revision"].int ?: 1}（${scopes.ifEmpty { "默认范围" }}）",
                        fontWeight = FontWeight.SemiBold)
                    item["note"].string?.takeIf { it.isNotEmpty() }?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall)
                    }
                    val deprecated = listOfNotNull(item["supersedes"].string, item["deprecated_note"].string)
                        .filter { it.isNotEmpty() }.joinToString(" · ")
                    if (deprecated.isNotEmpty()) {
                        Text("失效/退役：$deprecated", style = MaterialTheme.typography.bodySmall, color = Color.Gray)
                    }
                }
            }
            Text("控制 · " + if (bot.isPaused) "已暂停" else "启用")
            if (bot.isPaused) bot.control["stop_status"].string?.let { Text("停止结果 · " + summonStatus(it)) }
            Button(enabled = enabled, onClick = {
                update {
                    current = store.updateBot(bot, "enabled" to SummonJson.Bool(bot.isPaused))
                }
            }) { Text(if (bot.isPaused) "恢复 Bot" else "暂停 Bot") }
        }
        access["revision"].int?.let { revision ->
            Text("资源权限", style = MaterialTheme.typography.titleMedium)
            SummonResourceSelection("模型连接", models, selectedModels, access["model_ids"].array.orEmpty().mapNotNull { it.string }.toSet()) { selectedModels = it }
            SummonResourceSelection("执行目录", directories, selectedDirs, access["workspace_ids"].array.orEmpty().mapNotNull { it.string }.toSet()) { selectedDirs = it }
            Button(enabled = !busy && store.protocolReady, onClick = {
                update {
                    access = store.request(accessPath, "PATCH", SummonJson.obj("revision" to revision.numOrNull(),
                        "model_ids" to selectedModels.sorted().toJsonStrings(), "workspace_ids" to selectedDirs.sorted().toJsonStrings()))
                }
            }) { Text("保存资源权限") }
        }
    }
}

@Composable
internal fun SummonResourceSelection(title: String, items: List<SummonJson>, selected: Set<String>, retained: Set<String> = selected, update: (Set<String>) -> Unit) {
    Text(title, style = MaterialTheme.typography.labelLarge)
    val visible = items.mapNotNull { item -> item["id"].string?.let { it to (item["name"].string ?: it) } }
    val hidden = (retained - visible.map { it.first }.toSet()).sorted().map { it to "$it · 现有授权" }
    (visible + hidden).forEach { (id, name) ->
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = id in selected, onCheckedChange = { update(if (it) selected + id else selected - id) })
            Text(name)
        }
    }
}

private suspend fun avatarFromUri(context: android.content.Context, uri: Uri, avatar: SummonAvatar): SummonAvatar = withContext(Dispatchers.IO) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw SummonApiException("无法读取图片。")
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 512) sample *= 2
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    val bitmap = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        ?: throw SummonApiException("无法读取图片。")
    val ratio = minOf(1.0, 256.0 / maxOf(bitmap.width, bitmap.height))
    val resized = Bitmap.createScaledBitmap(bitmap, maxOf(1, (bitmap.width * ratio).toInt()), maxOf(1, (bitmap.height * ratio).toInt()), true)
    val output = ByteArrayOutputStream()
    resized.compress(Bitmap.CompressFormat.PNG, 100, output)
    val encoded = android.util.Base64.encodeToString(output.toByteArray(), android.util.Base64.NO_WRAP)
    if (encoded.length > 390_000) throw SummonApiException("请使用较小的头像图片。")
    avatar.copy(image = "data:image/png;base64,$encoded")
}
