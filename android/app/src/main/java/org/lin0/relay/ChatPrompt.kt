package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

private class PromptForm(target: SummonJson, prompt: SummonJson, kind: String, questions: List<SummonJson>) {
    var deliveryError by mutableStateOf<String?>(null)
    var saveToVault by mutableStateOf(true)
    var vaultName by mutableStateOf(target["vault_name"].string ?: target["label"].string ?: prompt["title"].string.orEmpty())
    var selectedByQ by mutableStateOf<Map<String, List<String>>>(emptyMap())
    var customByQ by mutableStateOf<Map<String, String>>(if (kind == "secret") questions.mapNotNull { q ->
            if (q["mode"].string == "secret" || q["secret"].bool == true) return@mapNotNull null
            q["default_value"].string?.let { q["id"].stringValue to it }
        }.toMap() else emptyMap())
    var localSubmitting by mutableStateOf(false)
}

private class PromptActions(
    val store: SummonStore,
    val scope: CoroutineScope,
    val roomID: String,
    val message: SummonMessage,
    val prompt: SummonJson,
    val questions: List<SummonJson>,
    val form: PromptForm,
    val kind: String,
    val targetKind: String,
) {
    val submitting = form.localSubmitting || (store.activeNodeID to message.id) in store.submittingSecrets

    val isReady = questions.isNotEmpty() && questions.all { q ->
        if (q["required"].bool == false) true
        else {
            val qid = q["id"].stringValue
            val mode = q["mode"].string ?: "single"
            val hasSelected = !form.selectedByQ[qid].isNullOrEmpty()
            val hasCustom = !form.customByQ[qid].isNullOrBlank()
            if (mode == "text") hasCustom else (hasSelected || hasCustom)
        }
    }
    val isInstantSingle = kind != "secret" && questions.size == 1 &&
        (questions[0]["mode"].string ?: "single") == "single" &&
        questions[0]["options"].array.orEmpty().isNotEmpty()
    val instantHasCustomText = isInstantSingle && !form.customByQ[questions[0]["id"].stringValue].isNullOrBlank()

    fun doSubmit(overrideSelected: Map<String, List<String>>? = null, overrideCustom: Map<String, String>? = null) {
        if (!submitting && store.protocolReady && (overrideSelected != null || isReady)) {
            val activeSelected = overrideSelected ?: form.selectedByQ
            val activeCustom = overrideCustom ?: form.customByQ
            form.localSubmitting = true
            scope.launch {
                try {
                    if (kind == "secret") {
                        val values = activeCustom
                        form.customByQ = emptyMap()
                        store.submitSecretPrompt(message, values, activeSelected, form.saveToVault && targetKind != "model_api_key", form.vaultName)
                        form.deliveryError = null
                        return@launch
                    }
                    val answers = mutableListOf<SummonJson>()
                    val lines = mutableListOf<String>()
                    for (q in questions) {
                        val qid = q["id"].stringValue
                        val label = q["label"].stringValue
                        val optMap = q["options"].array.orEmpty().associate { it["id"].stringValue to it["label"].stringValue }
                        val selIds = activeSelected[qid].orEmpty().filter { it in optMap }
                        val selLabels = selIds.mapNotNull { optMap[it] }
                        val customText = activeCustom[qid].orEmpty().trim()
                        if (selIds.isEmpty() && customText.isEmpty()) continue
                        answers += SummonJson.Obj(buildMap {
                            put("question_id", SummonJson.Str(qid))
                            put("label", SummonJson.Str(label))
                            put("selected_ids", selIds.toJsonStrings())
                            put("selected_labels", selLabels.toJsonStrings())
                            if (q["mode"].string == "secret" || q["secret"].bool == true) put("redacted", SummonJson.Bool(true))
                            else if (customText.isNotEmpty()) put("custom_text", SummonJson.Str(customText))
                        })
                        if (q["mode"].string == "secret" || q["secret"].bool == true) {
                            lines += label + "：已填写"
                            continue
                        }
                        val parts = selLabels + listOfNotNull(customText.takeIf { it.isNotEmpty() }?.let { if (selLabels.isEmpty()) it else "补充：$it" })
                        lines += if (questions.size == 1) "已选择：${parts.joinToString("、")}" else "$label：${parts.joinToString("、")}"
                    }
                    if (answers.isNotEmpty()) {
                        store.sendPromptResponse(roomID, message, answers, lines.joinToString("\n"))
                    }
                } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { form.deliveryError = e.localizedMessage }
                finally { form.localSubmitting = false }
            }
        }
    }
}

@Composable
internal fun MessagePromptCard(store: SummonStore, roomID: String, message: SummonMessage, prompt: SummonJson) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val kind = prompt["kind"].string ?: "question"
    val questions = prompt["questions"].array.orEmpty()
    val isClosed = remember(message.id, message.promptAnswer) {
        message.promptAnswer?.get("closed")?.bool == true
    }
    val closedReason = remember(message.id, message.promptAnswer) {
        message.promptAnswer?.get("reason")?.string?.takeIf { it.isNotBlank() } ?: "已随对话推进"
    }
    val isSkipped = remember(message.id, message.promptAnswer, store.messagesForRoom(roomID, includePending = false)) {
        message.promptAnswer?.get("skipped")?.bool == true ||
            store.messagesForRoom(roomID, includePending = false)
                .firstOrNull { it.promptResponse?.get("prompt_message_id")?.string == message.id }
                ?.promptResponse?.get("skipped")?.bool == true
    }
    val answeredItems = remember(message.id, message.promptAnswer, store.messagesForRoom(roomID, includePending = false), isSkipped, isClosed) {
        if (isClosed || isSkipped) emptyList()
        else message.promptAnswer?.get("answers")?.array?.takeIf { it.isNotEmpty() }
            ?: store.messagesForRoom(roomID, includePending = false)
                .firstOrNull { it.promptResponse?.get("prompt_message_id")?.string == message.id }
                ?.promptResponse?.get("answers")?.array?.takeIf { it.isNotEmpty() }
    }
    val target = prompt["secret_target"]
    val form = remember(message.id) { PromptForm(target, prompt, kind, questions) }
    val targetKind = target["kind"].string ?: "vault"
    LaunchedEffect(message.id, answeredItems != null) {
        if (answeredItems != null && kind == "secret") form.customByQ = emptyMap()
    }
    val actions = PromptActions(store, scope, roomID, message, prompt, questions, form, kind, targetKind)
    val borderColor = when {
        isClosed || isSkipped -> palette.bubbleStroke
        answeredItems != null -> palette.ok.copy(alpha = 0.28f)
        kind == "permission" -> palette.warn.copy(alpha = 0.45f)
        else -> palette.bubbleStroke
    }
    val cardColor = when {
        isClosed || isSkipped -> palette.quoteBg
        answeredItems != null -> palette.ok.copy(alpha = 0.07f)
        else -> palette.surface
    }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = cardColor,
        border = BorderStroke(0.9.dp, borderColor),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            PromptHeader(prompt, kind, isClosed, isSkipped, answeredItems, closedReason)
            if (answeredItems != null) {
                AnsweredPrompt(isClosed, isSkipped, answeredItems)
            } else {
                actions.Questions()
                actions.PromptButtons()
            }
        }
    }
}

@Composable
private fun PromptHeader(
    prompt: SummonJson, kind: String, isClosed: Boolean, isSkipped: Boolean,
    answeredItems: List<SummonJson>?, closedReason: String,
) {
    val palette = LocalSummonPalette.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val badgeBg = when {
            isClosed || isSkipped -> palette.bubbleStroke
            answeredItems != null -> palette.ok.copy(alpha = 0.14f)
            kind == "permission" -> palette.warn.copy(alpha = 0.14f)
            else -> palette.quoteBg
        }
        val badgeFg = when {
            isClosed || isSkipped -> palette.textSecondary
            answeredItems != null -> palette.ok
            kind == "permission" -> palette.warn
            else -> palette.textSecondary
        }
        val badgeText = when {
            isClosed -> "已翻篇"
            isSkipped -> "已跳过"
            answeredItems != null -> when (kind) {
                "secret" -> "已安全提交"
                "permission" -> "已确认权限"
                "confirm" -> "已确认"
                else -> "已提交选择"
            }
            kind == "secret" -> "隐私输入"
            kind == "permission" -> "权限确认"
            kind == "confirm" -> "操作确认"
            else -> "待你选择"
        }
        Surface(shape = CircleShape, color = badgeBg) {
            Row(Modifier.padding(horizontal = 8.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (answeredItems != null && !isSkipped && !isClosed) Icon(Icons.Filled.Check, null, tint = badgeFg, modifier = Modifier.size(12.dp))
                Text(badgeText, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = badgeFg)
            }
        }
        if (isClosed) {
            Text(closedReason, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
        } else {
            prompt["title"].string?.takeIf { it.isNotEmpty() }?.let { title ->
                Text(title, style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold))
            }
        }
    }
}

@Composable
private fun AnsweredPrompt(isClosed: Boolean, isSkipped: Boolean, answeredItems: List<SummonJson>) {
    val palette = LocalSummonPalette.current
    if (isClosed) {
        // Compact single-line closed state
    } else if (isSkipped) {
        Text("已跳过本次选择，由 Bot 自行处理", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
    } else {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            answeredItems.forEach { ans ->
                val labels = ans["selected_labels"].array.orEmpty().mapNotNull { it.string }
                val custom = ans["custom_text"].string.orEmpty()
                val summary = (labels + listOfNotNull(custom.takeIf { it.isNotEmpty() })).joinToString(" · ")
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(ans["label"].string ?: ans["question_id"].stringValue, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                    Text(if (ans["redacted"].bool == true) "已提交" else summary.ifEmpty { "—" }, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium))
                }
            }
        }
    }
}

@Composable
private fun PromptActions.Questions() {
    val palette = LocalSummonPalette.current
    questions.forEachIndexed { idx, q ->
        val qid = q["id"].stringValue
        val mode = q["mode"].string ?: "single"
        val allowCustom = q["allow_custom"].bool ?: (mode != "text" && kind != "permission")
        val options = q["options"].array.orEmpty()
        Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    (if (questions.size > 1) "${idx + 1}. " else "") + q["label"].stringValue,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                    modifier = Modifier.weight(1f),
                )
                Text(
                    (if (mode == "secret") "隐私输入" else if (mode == "multi") "多选" else if (mode == "text") "填写" else "单选") +
                        (if (q["required"].bool == false) " · 选填" else ""),
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textTertiary,
                )
            }
            if (mode != "text") {
                QuestionOptions(options, mode, qid)
            }
            val masked = mode == "secret" || q["secret"].bool == true
            if (masked || mode == "text" || allowCustom) {
                val placeholder = q["custom_placeholder"].string
                    ?: if (mode == "text") "请输入回答…" else if (mode == "multi") "补充说明或自填其他选项（选填）" else "或自定义填写其他想法…"
                OutlinedTextField(
                    value = form.customByQ[qid].orEmpty(),
                    onValueChange = { value ->
                        form.customByQ = form.customByQ + (qid to value)
                        if (mode == "single" && value.isNotBlank()) form.selectedByQ = form.selectedByQ + (qid to emptyList())
                    },
                    placeholder = { Text(placeholder, style = MaterialTheme.typography.bodySmall) },
                    enabled = !submitting,
                    singleLine = true,
                    visualTransformation = if (masked) androidx.compose.ui.text.input.PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
                    keyboardOptions = KeyboardOptions(keyboardType = if (masked) androidx.compose.ui.text.input.KeyboardType.Password else androidx.compose.ui.text.input.KeyboardType.Text, imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { doSubmit() }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun PromptActions.QuestionOptions(options: List<SummonJson>, mode: String, qid: String) {
    val palette = LocalSummonPalette.current
    options.forEach { opt ->
        val oid = opt["id"].stringValue
        val selected = oid in form.selectedByQ[qid].orEmpty()
        val tone = opt["tone"].string ?: "default"
        val accent = when (tone) {
            "primary" -> palette.ok
            "danger" -> Color(0xFFC44954)
            else -> MaterialTheme.colorScheme.onSurface
        }
        Surface(
            shape = RoundedCornerShape(10.dp),
            color = if (selected) accent.copy(alpha = 0.10f) else Color.Transparent,
            border = BorderStroke(if (selected) 1.2.dp else 0.7.dp, if (selected) accent.copy(alpha = 0.65f) else palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(enabled = !submitting && (!isInstantSingle || store.protocolReady)) {
                if (isInstantSingle) {
                    form.selectedByQ = form.selectedByQ + (qid to listOf(oid))
                    form.customByQ = form.customByQ + (qid to "")
                    doSubmit(overrideSelected = mapOf(qid to listOf(oid)), overrideCustom = mapOf(qid to ""))
                } else {
                    val current = form.selectedByQ[qid].orEmpty()
                    val next = if (mode == "multi") {
                        if (oid in current) current - oid else current + oid
                    } else {
                        if (current == listOf(oid)) emptyList() else listOf(oid)
                    }
                    form.selectedByQ = form.selectedByQ + (qid to next)
                    if (mode != "multi" && next.isNotEmpty()) form.customByQ = form.customByQ + (qid to "")
                }
            },
        ) {
            Row(Modifier.padding(horizontal = 10.dp, vertical = 9.dp), verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                Surface(
                    shape = if (mode == "multi") RoundedCornerShape(4.dp) else CircleShape,
                    color = if (selected) accent else Color.Transparent,
                    border = BorderStroke(1.5.dp, if (selected) accent else palette.textTertiary),
                    modifier = Modifier.padding(top = 2.dp).size(16.dp),
                ) {
                    if (selected) Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.Filled.Check, null, tint = palette.surface, modifier = Modifier.size(11.dp))
                    }
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            opt["label"].stringValue,
                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                        )
                        if (submitting && selected && isInstantSingle) {
                            Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
                                Text("提交中…", style = MaterialTheme.typography.labelSmall, color = palette.ok, modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                            }
                        } else if (opt["recommended"].bool == true) {
                            Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
                                Text("推荐", style = MaterialTheme.typography.labelSmall, color = palette.ok, modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                            }
                        }
                    }
                    opt["description"].string?.takeIf { it.isNotEmpty() }?.let { desc ->
                        Text(desc, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                    }
                }
            }
        }
    }
}

@Composable
private fun PromptActions.PromptButtons() {
    val palette = LocalSummonPalette.current
    if (kind == "secret" && targetKind !in setOf("hub_login", "hub_register", "hub_password", "model_api_key")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            androidx.compose.material3.Checkbox(checked = form.saveToVault, onCheckedChange = { form.saveToVault = it }, enabled = !submitting && targetKind != "vault" && targetKind != "env")
            Text("保存到凭据保险箱")
        }
        if (form.saveToVault) OutlinedTextField(value = form.vaultName, onValueChange = { form.vaultName = it },
            label = { Text("保险箱条目名称") }, singleLine = true)
    }
    form.deliveryError?.let { Text(it, color = palette.warn) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
        TextButton(
            enabled = !submitting && store.protocolReady,
            onClick = {
                form.localSubmitting = true
                scope.launch {
                    try {
                        form.customByQ = emptyMap()
                        val text = if (kind == "permission") "已跳过权限确认" else "已跳过选择，由你自行处理"
                        store.sendPromptResponse(roomID, message, emptyList(), text, skipped = true)
                    } finally { form.localSubmitting = false }
                }
            },
        ) { Text("跳过") }
        if (!isInstantSingle || instantHasCustomText) {
            Button(
                enabled = !submitting && store.protocolReady && isReady,
                onClick = { doSubmit() },
            ) {
                Text(if (submitting) "提交中…" else prompt["submit_label"].string ?: if (kind == "permission") "确认授权" else if (kind == "confirm") "确认" else "提交选择")
            }
        }
    }
}

@Composable
internal fun ExecutionPendingPromptCard(store: SummonStore, exec: SummonJson, request: SummonJson, onError: (String) -> Unit) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val isApproval = request["kind"].string == "approval"
    val choices = request["choices"].array.orEmpty()
    val requestId = request["request_id"].string ?: request["id"].string
    var selectedChoice by remember(requestId) { mutableStateOf("") }
    var freeText by remember(requestId) { mutableStateOf("") }
    var busy by remember(requestId) { mutableStateOf(false) }
    val currentVal = if (choices.isEmpty()) freeText.trim() else selectedChoice
    fun submitExecInput(value: String) {
        val trimmed = value.trim()
        if (busy || !store.protocolReady || trimmed.isEmpty()) return
        busy = true
        scope.launch {
            try {
                store.submitPendingExecutionInput(
                    target = exec["execution_ref"],
                    controlVersion = exec["control_version"].int ?: 1,
                    requestId = requestId,
                    input = trimmed,
                )
                selectedChoice = ""; freeText = ""
            } catch (failure: Exception) {
                onError(failure.localizedMessage ?: "提交失败")
            } finally { busy = false }
        }
    }

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.surface,
        border = BorderStroke(0.9.dp, palette.warn.copy(alpha = 0.45f)),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            ExecutionQuestion(store, exec, request, isApproval)
            if (choices.isNotEmpty()) {
                ExecutionOptions(choices, selectedChoice, busy, store) { cid ->
                    selectedChoice = cid
                    submitExecInput(cid)
                }
            } else {
                OutlinedTextField(
                    value = freeText,
                    onValueChange = { freeText = it },
                    placeholder = { Text("输入回答…", style = MaterialTheme.typography.bodySmall) },
                    enabled = !busy,
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { submitExecInput(currentVal) }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            val skipChoiceId = choices.firstOrNull { it["id"].stringValue in listOf("cancel", "decline", "deny") }?.get("id")?.string
            if (choices.isEmpty() || skipChoiceId != null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    if (skipChoiceId != null) {
                        TextButton(
                            enabled = !busy && store.protocolReady,
                            onClick = { submitExecInput(skipChoiceId) },
                        ) { Text("跳过") }
                    }
                    if (choices.isEmpty()) {
                        Button(
                            enabled = !busy && store.protocolReady && currentVal.isNotEmpty(),
                            onClick = { submitExecInput(currentVal) },
                        ) {
                            Text(if (busy) "提交中…" else if (isApproval) "确认审批" else "提交回答")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ExecutionQuestion(store: SummonStore, exec: SummonJson, request: SummonJson, isApproval: Boolean) {
    val palette = LocalSummonPalette.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Surface(shape = CircleShape, color = palette.warn.copy(alpha = 0.14f)) {
            Text(
                if (isApproval) "执行权限审批" else "执行会话提问",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = palette.warn,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            )
        }
        val actorId = exec["execution_actor"]["id"].string ?: exec["bot_id"].string.orEmpty()
        val engine = exec["engine"].string
        Text(
            store.name(actorId) + (if (!engine.isNullOrEmpty()) " · $engine" else ""),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
    request["question"].string?.takeIf { it.isNotEmpty() }?.let { q ->
        Text(q, style = MaterialTheme.typography.bodySmall)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ExecutionOptions(
    choices: List<SummonJson>, selectedChoice: String, busy: Boolean, store: SummonStore,
    onSelect: (String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        choices.forEach { choice ->
            val cid = choice["id"].stringValue
            val label = choice["label"].string ?: cid
            val selected = selectedChoice == cid
            val accent = when {
                cid == "accept" -> palette.ok
                cid in listOf("deny", "decline", "cancel") -> Color(0xFFC44954)
                else -> MaterialTheme.colorScheme.onSurface
            }
            Surface(
                shape = CircleShape,
                color = if (selected) accent.copy(alpha = 0.14f) else Color.Transparent,
                border = BorderStroke(if (selected) 1.2.dp else 0.7.dp, if (selected) accent else palette.bubbleStroke),
                modifier = Modifier.clip(CircleShape).clickable(enabled = !busy && store.protocolReady) {
                    onSelect(cid)
                },
            ) {
                Text(
                    if (busy && selected) "$label · 提交中…" else label,
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                )
            }
        }
    }
}
