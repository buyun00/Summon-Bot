package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal fun executionTitle(store: SummonStore, value: SummonJson): String {
    val title = if (value["kind"].string == "conversation") "内部对话" else value["engine"].string ?: "执行会话"
    return title + (value["bot_id"].string?.let { " · " + store.name(it) } ?: "")
}

private data class ExecutionRequest(val kind: String, val body: SummonJson, val id: String)

private class ExecutionState {
    var detail by mutableStateOf<SummonJson>(SummonJson.Null)
    var pages by mutableStateOf<List<SummonJson>>(emptyList())
    var stopResults by mutableStateOf<List<SummonJson>>(emptyList())
    var pending by mutableStateOf<ExecutionRequest?>(null)
    var showStop by mutableStateOf(false)
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var nested by mutableStateOf<SummonReference?>(null)
    var showRawLogs by mutableStateOf(false)
}

private class ExecutionControl(
    val store: SummonStore,
    val ref: SummonReference,
    val scope: CoroutineScope,
    val form: ExecutionState,
) {
    fun perform(work: suspend () -> Unit) {
        with(form) {
            if (busy || !store.protocolReady) return
            busy = true; error = null
            scope.launch {
                try { work() }
                catch (cancelled: CancellationException) { throw cancelled }
                catch (failure: Exception) { error = failure.localizedMessage }
                finally { busy = false }
            }
        }
    }

    suspend fun load(append: Boolean = false) {
        with(form) {
            val cursor = if (append) pages.lastOrNull()?.get("next_cursor")?.string else null
            val next = store.read(ref, cursor)
            detail = next
            if (!append) pages = listOf(next)
            else if (next["next_cursor"].string != cursor || next["output_page"]["text"].stringValue.isNotEmpty() ||
                next["messages"].array.orEmpty().isNotEmpty() || next["output_events"].array.orEmpty().isNotEmpty()) pages = pages + next
        }
    }

    fun command(kind: String, input: SummonJson? = null, requestId: String? = null, stopScope: String? = null) {
        with(form) {
            val version = detail["control_version"].int ?: return
            val execution = SummonReference.parse(detail["execution_ref"]) ?: return
            if (execution != ref || busy || !store.protocolReady) return
            val body = SummonJson.Obj(buildMap {
                put("target", execution.toJson()); put("control_version", version.numOrNull())
                if (kind == "stop" && stopScope != null) put("scope", SummonJson.Str(stopScope))
                else {
                    put("kind", SummonJson.Str(kind))
                    if (input != null) put("input", input)
                    if (!requestId.isNullOrEmpty()) put("request_id", SummonJson.Str(requestId))
                }
            })
            val request = pending?.takeIf { it.kind == kind && it.body == body } ?: ExecutionRequest(kind, body, SummonStore.newID())
            pending = request
            perform {
                val result = store.request("/api/executions/" + (if (kind == "stop") "stop" else "input"), "POST", request.body, request.id)
                if (result["status"].string in listOf("unknown", "prepared", "not_submitted", "failed", "unsupported")) {
                    error = summonStatus(result["status"].stringValue) + (result["call_id"].string?.let { " · " + it } ?: "")
                } else pending = null
                if (kind == "stop") stopResults = result["targets"].array.orEmpty()
                load()
            }
        }
    }
}

@Composable
internal fun ExecutionDetail(store: SummonStore, ref: SummonReference, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    val form = remember(ref) { ExecutionState() }
    with(ExecutionControl(store, ref, scope, form)) {
        with(form) {
            LaunchedEffect(ref, store.protocolReady) { perform { load() } }
            SummonDetailsPage(if (detail == SummonJson.Null) store.label(ref) else executionTitle(store, detail), close) {
                Row {
                    TextButton(enabled = !busy && store.protocolReady, onClick = { perform { load() } }) { Text("刷新") }
                    if (detail["can_stop"].bool == true && detail["control"]["state"].string != "paused") {
                        TextButton(enabled = !busy && store.protocolReady, onClick = { showStop = true }) { Text("暂停并请求停止") }
                    }
                }
                if (busy) CircularProgressIndicator()
                error?.let { SummonError(it) }
                ExecutionStatus()
                RawLogs()
            }
            if (showStop) AlertDialog(onDismissRequest = { showStop = false }, title = { Text("选择停止范围") },
                confirmButton = { TextButton(onClick = { showStop = false; command("stop", stopScope = "target") }) { Text("当前目标") } },
                dismissButton = { TextButton(onClick = { showStop = false; command("stop", stopScope = "target_and_owned_calls") }) { Text("当前目标及其独占调用") } })
            nested?.let { SummonReferenceDialog(store, it) { nested = null } }
        }
    }
}

@Composable
private fun ExecutionControl.ExecutionStatus() {
    with(form) {
        if (detail != SummonJson.Null) {
            val readableSummary = executionReadableSummary(detail)
            if (readableSummary.isNotBlank()) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = LocalSummonPalette.current.surface,
                    border = BorderStroke(0.6.dp, LocalSummonPalette.current.hairline),
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                ) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("任务摘要", style = MaterialTheme.typography.labelSmall, color = LocalSummonPalette.current.textSecondary)
                        SelectionContainer { Text(readableSummary, style = MaterialTheme.typography.bodyMedium) }
                    }
                }
            }
        }
        detail["status"].string?.let { Text("状态 · " + summonStatus(it)) }
        val lastError = detail["last_error"]
        val errorText = listOfNotNull(lastError["code"].string, lastError["message"].string)
            .filter { it.isNotEmpty() }.joinToString(" · ")
        if (errorText.isNotEmpty()) SummonError("最近错误 · " + errorText)
        detail["control"]["state"].string?.let { Text("控制 · " + summonStatus(it)) }
        detail["control"]["stop_status"].string?.let { Text("停止结果 · " + summonStatus(it)) }
        (detail["execution_actor"]["id"].string ?: detail["bot_id"].string)?.let { Text("执行身份 · " + store.name(it)) }
        detail["submitted_by"]["id"].string?.let { Text("提交者 · " + store.name(it)) }
        detail["latest_call_id"].string?.let { id -> TextButton(onClick = { nested = SummonReference("call", id) }) { Text("调用 $id") } }
        stopResults.forEach { row ->
            val target = SummonReference.parse(row["target"]) ?: return@forEach
            Text(store.label(target) + " · " + summonStatus(row["control"]["stop_status"].stringValue))
        }
        SummonInputOption.options(detail).forEach { option ->
            key(detail["control_version"], option.kind, option.requestId) {
                NativeInput(option, busy || !store.protocolReady) { value -> command(option.kind, value, option.requestId) }
            }
        }
    }
}

@Composable
private fun ExecutionControl.RawLogs() {
    with(form) {
        if (pages.isNotEmpty() || detail["native"].obj != null) {
            TextButton(onClick = { showRawLogs = !showRawLogs }) {
                Text(if (showRawLogs) "收起原始执行日志" else "查看原始执行日志（排障）")
            }
            if (showRawLogs) {
                if (detail["native"].obj != null) SelectionContainer { Text(detail["native"].pretty, fontFamily = FontFamily.Monospace) }
                pages.forEach { page ->
                    val outputs = page["output_pages"].array ?: listOfNotNull(page["output_page"].takeUnless { it == SummonJson.Null })
                    if (outputs.isEmpty() && page["output"] != SummonJson.Null) {
                        SelectionContainer { Text(page["output"].string ?: page["output"].pretty, fontFamily = FontFamily.Monospace) }
                    }
                    outputs.forEach { output -> SelectionContainer { Text(output["text"].stringValue, fontFamily = FontFamily.Monospace) } }
                    (page["messages"].array.orEmpty() + page["output_events"].array.orEmpty()).forEach { entry ->
                        val message = entry["message"].takeUnless { it == SummonJson.Null } ?: entry
                        val content = message["content"].array?.joinToString("\n") { it["text"].string ?: it.pretty }
                            ?: message["content"].string ?: message["text"].string ?: message.pretty
                        Text(message["role"].string ?: entry["type"].string ?: "输出", style = MaterialTheme.typography.labelSmall, color = Color.Gray)
                        SelectionContainer { Text(content, fontFamily = FontFamily.Monospace) }
                    }
                }
                if (pages.lastOrNull()?.get("next_cursor")?.string != null) {
                    TextButton(enabled = !busy && store.protocolReady, onClick = { perform { load(append = true) } }) { Text("读取后续日志") }
                }
            }
        }
    }
}

@Composable
private fun NativeInput(option: SummonInputOption, disabled: Boolean, submit: (SummonJson) -> Unit) {
    var input by remember { mutableStateOf("") }
    HorizontalDivider()
    Text(option.label, style = MaterialTheme.typography.titleMedium)
    option.requestId?.takeIf { it.isNotEmpty() }?.let {
        SelectionContainer { Text(it, color = Color.Gray, style = MaterialTheme.typography.bodySmall) }
    }
    option.question?.let { Text(it) }
    if (option.choices.isEmpty()) {
        SummonTextField("输入", input, { input = it }, multiline = true, enabled = !disabled)
    } else SummonChoice("回答", input, option.choices.mapNotNull {
        it["id"].string?.let { id -> id to (it["label"].string ?: id) }
    }) { input = it }
    Button(enabled = !disabled && input.isNotBlank(), onClick = { submit(SummonJson.Str(input)) }) { Text(option.label) }
}
