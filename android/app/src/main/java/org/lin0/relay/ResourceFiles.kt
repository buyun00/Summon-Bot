package org.lin0.relay

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

@Composable
fun SummonReferencePicker(store: SummonStore, roomID: String, onSelect: (SummonReference) -> Unit, onDismiss: () -> Unit) {
    var files by remember(roomID) { mutableStateOf<List<SummonJson>>(emptyList()) }
    var fileID by remember(roomID) { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    LaunchedEffect(roomID, store.protocolReady) {
        try { files = store.list("/api/files?room=" + SummonApiClient.component(roomID)) }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (failure: Exception) { error = failure.localizedMessage }
        finally { loading = false }
    }
    AlertDialog(onDismissRequest = onDismiss, title = { Text("引用资料") }, confirmButton = {
        TextButton(enabled = fileID.isNotBlank(), onClick = { onSelect(SummonReference("file", fileID.trim())) }) { Text("加入消息") }
    }, dismissButton = {
        TextButton(onClick = onDismiss) { Text("取消") }
    }, text = {
        Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
            if (loading) CircularProgressIndicator()
            error?.let { SummonError(it) }
            if (!loading && error == null && files.isEmpty()) Text("暂无可引用的群资料")
            SummonTextField("文件 ID", fileID, { fileID = it })
            files.forEach { file ->
                val ref = SummonReference.parse(file["ref"]) ?: return@forEach
                TextButton(onClick = { onSelect(ref) }) { Text(file["path"].string ?: store.label(ref)) }
            }
        }
    })
}

@Composable
fun SummonReferenceDialog(store: SummonStore, ref: SummonReference, close: () -> Unit) {
    androidx.compose.ui.window.Dialog(onDismissRequest = close, properties = androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            when (ref.kind) {
                "file" -> FileDetail(store, ref, null, close)
                "bot" -> BotDetailsScreen(store, ref.id, close)
                "room" -> RoomDetailsScreen(store, ref.id, close)
                else -> ReferenceDetail(store, ref, close)
            }
        }
    }
}

@Composable
internal fun ReferenceDetail(store: SummonStore, ref: SummonReference, close: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var detail by remember(ref) { mutableStateOf<SummonJson>(SummonJson.Null) }
    var busy by remember(ref) { mutableStateOf(false) }
    var error by remember(ref) { mutableStateOf<String?>(null) }
    if (ref.kind == "workspace_file" && !ref.workspaceId.isNullOrBlank() && !ref.filePath.isNullOrBlank()) {
        SummonDetailsPage(store.label(ref), close) {
            Text(ref.filePath, style = MaterialTheme.typography.titleMedium)
            error?.let { SummonError(it) }
            if (busy) CircularProgressIndicator()
            TextButton(enabled = !busy && store.protocolReady, onClick = {
                busy = true; error = null
                scope.launch {
                    try {
                        val file = store.downloadWorkspaceFile(ref.workspaceId, ref.filePath)
                        shareFile(context, file, "application/octet-stream")
                    } catch (cancelled: CancellationException) { throw cancelled }
                    catch (failure: Exception) { error = failure.localizedMessage }
                    finally { busy = false }
                }
            }) { Text("下载最新工作区文件") }
        }
        return
    }
    LaunchedEffect(ref, store.protocolReady) {
        if (!store.protocolReady) return@LaunchedEffect
        try { detail = store.read(ref); error = null }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (failure: Exception) { error = failure.localizedMessage }
    }
    SummonDetailsPage(store.label(ref), close) {
        error?.let { SummonError(it) }
        if (detail != SummonJson.Null) {
            if (ref.kind == "session" || ref.kind == "conversation") {
                val readableSummary = executionReadableSummary(detail)
                Text(executionTitle(store, detail), style = MaterialTheme.typography.titleSmall)
                detail["status"].string?.let { Text("状态：${summonStatus(it)}") }
                if (readableSummary.isNotBlank()) {
                    SelectionContainer { Text(readableSummary, style = MaterialTheme.typography.bodyMedium) }
                }
            } else if (ref.kind == "event") {
                Text(store.name(detail["senderId"].string ?: "platform"))
                SelectionContainer { Text(detail["content"].stringValue) }
                detail["mentions"].array.orEmpty().forEach { Text("@" + store.name(it.stringValue)) }
                detail["attachments"].array.orEmpty().map(SummonAttachment::parse).forEach { Text(it.name) }
            } else if (ref.kind == "call") {
                val execStatus = detail["result"]["status"].string ?: detail["status"].string ?: "unknown"
                val httpStatus = detail["result"]["status"].int
                val exitCode = detail["result"]["exit_code"].int ?: detail["result"]["native"]["exit_code"].int ?: detail["result"]["output"]["exit_code"].int
                val errCode = detail["result"]["code"].string ?: detail["result"]["output"]["code"].string
                val errText = detail["result"]["error"].string ?: detail["result"]["output"]["error"].string
                val outText = detail["result"]["output"].string ?: detail["result"]["output"]["text"].string ?: detail["result"]["output"]["message"].string
                var showRaw by remember(ref) { mutableStateOf(false) }
                Text("工具：${detail["tool"].string ?: "—"}", style = MaterialTheme.typography.titleSmall)
                Text("状态：${summonStatus(execStatus)}")
                if (httpStatus != null) Text("HTTP 状态：$httpStatus")
                if (exitCode != null) Text("退出码：$exitCode")
                detail["submitted_by"]["id"].string?.let { Text("发起者：${store.name(it)}") }
                SummonReference.parse(detail["target"])?.let { Text("目标：${store.label(it)}") }
                if (errCode != null || errText != null) {
                    Text("错误信息：${listOfNotNull(errCode, errText).joinToString(" · ")}", color = LocalSummonPalette.current.warn)
                }
                if (!outText.isNullOrBlank()) {
                    Text("结果摘要", style = MaterialTheme.typography.titleSmall)
                    SelectionContainer { Text(outText.take(2000), fontFamily = FontFamily.Monospace) }
                }
                TextButton(onClick = { showRaw = !showRaw }) { Text(if (showRaw) "收起原始数据" else "查看原始数据") }
                if (showRaw) SelectionContainer { Text(detail.pretty, fontFamily = FontFamily.Monospace) }
            } else SelectionContainer { Text(detail.pretty, fontFamily = FontFamily.Monospace) }
        } else if (error == null && store.protocolReady) CircularProgressIndicator()
    }
}

private class FileState {
    var value by mutableStateOf<SummonJson>(SummonJson.Null)
    var text by mutableStateOf("")
    var cursor by mutableStateOf<String?>(null)
    var selectedRevision by mutableStateOf<Int?>(null)
    var editing by mutableStateOf(false)
    var nested by mutableStateOf<SummonReference?>(null)
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
}

private class FileReader(
    val store: SummonStore,
    val ref: SummonReference,
    val scope: CoroutineScope,
    val context: Context,
    val form: FileState,
) {
    fun perform(action: suspend () -> Unit) {
        with(form) {
            if (!store.protocolReady || busy) return
            busy = true; error = null
            scope.launch {
                try { action() }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (failure: Exception) { error = failure.localizedMessage }
                finally { busy = false }
            }
        }
    }

    suspend fun load(append: Boolean = false, rev: Int? = form.selectedRevision) {
        with(form) {
            val params = mutableListOf<String>()
            if (append && cursor != null) params.add("cursor=" + SummonApiClient.component(cursor!!))
            if (rev != null) params.add("revision=$rev")
            val base = ref.path ?: ("/api/files/" + SummonApiClient.component(ref.id))
            val next = store.request(if (params.isEmpty()) base else base + "?" + params.joinToString("&"))
            if (append && value["revision"] != next["revision"]) throw SummonApiException("资料已修订，请刷新后读取。")
            value = next
            text = (if (append) text else "") + next["content"].string.orEmpty()
            cursor = next["next_cursor"].string
        }
    }
}

@Composable
internal fun FileDetail(store: SummonStore, ref: SummonReference, room: SummonReference?, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val form = remember(ref) { FileState() }
    with(FileReader(store, ref, scope, context, form)) {
        with(form) {
            LaunchedEffect(ref, store.protocolReady) { perform { load() } }
            SummonDetailsPage(value["name"].string ?: "资料", close) {
                Revisions()
                FileActions(room)
                val rawSources = value["sources"].array.orEmpty()
                if (rawSources.isNotEmpty()) Text("来源", style = MaterialTheme.typography.titleSmall)
                rawSources.forEach { src ->
                    if (src["access"].string == "redacted") {
                        Text("受限来源（" + src["id"].stringValue.take(8) + "）", color = Color.Gray, style = MaterialTheme.typography.bodySmall)
                    } else {
                        SummonReference.parse(src)?.let { source -> TextButton(onClick = { nested = source }) { Text(store.label(source)) } }
                    }
                }
                if (text.isNotEmpty()) SelectionContainer { Text(text) }
                if (value["content_status"].string == "unavailable") Text("正文不可用", color = Color.Gray)
                if (cursor != null) TextButton(enabled = !busy && store.protocolReady, onClick = { perform { load(true) } }) { Text("读取后续正文") }
            }
            if (editing) FileEditor(store, before = value, original = text, close = { editing = false; perform { load() } })
            nested?.let { SummonReferenceDialog(store, it) { nested = null } }
        }
    }
}

@Composable
private fun FileReader.Revisions() {
    with(form) {
        value["path"].string?.let { Text(it, style = MaterialTheme.typography.titleMedium) }
        value["revision"].int?.let { rev ->
            val latest = value["latest_revision"].int ?: rev
            val scopeLabel = when (value["space"]["kind"].string) {
                "bot" -> " · 私有记忆/资料"
                "room" -> " · 本群共享资料"
                else -> ""
            }
            Text((if (rev == latest) "v$rev" else "v$rev（历史版本 · 最新 v$latest）") + scopeLabel, color = Color.Gray)
        }
        val revisions = value["revisions"].array.orEmpty()
        if (revisions.size > 1) {
            Row {
                revisions.forEach { revItem ->
                    val r = revItem["revision"].int ?: return@forEach
                    val latest = value["latest_revision"].int ?: value["revision"].int ?: r
                    TextButton(enabled = !busy && r != value["revision"].int, onClick = {
                        selectedRevision = if (r == latest) null else r
                        perform { load(append = false, rev = selectedRevision) }
                    }) { Text(if (r == latest) "v$r (正式版)" else "v$r") }
                }
            }
        }
    }
}

@Composable
private fun FileReader.FileActions(room: SummonReference?) {
    with(form) {
        if (busy) CircularProgressIndicator()
        error?.let { SummonError(it) }
        Row {
            TextButton(enabled = !busy && store.protocolReady, onClick = { perform { load(rev = selectedRevision) } }) { Text("刷新") }
            if (value["url"].string != null) TextButton(enabled = !busy && store.protocolReady, onClick = {
                perform {
                    val name = value["name"].string ?: "资料"
                    val file = if (value["url"].string?.startsWith("/api/attachments/") == true) {
                        store.attachmentFile(SummonAttachment.parse(value))
                    } else store.downloadFile(ref.id, name, selectedRevision)
                    shareFile(context, file, value["mimeType"].string ?: "application/octet-stream")
                }
            }) { Text("下载文件") }
            if (cursor == null && value["path"].string != null && value["content"].string != null) {
                TextButton(enabled = !busy && store.protocolReady, onClick = { editing = true }) { Text("编辑资料") }
            }
        }
        room?.let { space ->
            val record = store.room(space.id)
            if (record != null) {
                val pinned = ref in record.pins
                TextButton(enabled = !busy && store.protocolReady, onClick = { perform { store.setPin(ref, record, pinned) } }) {
                    Text(if (pinned) "取消置顶" else "在群里置顶")
                }
            }
        }
    }
}
