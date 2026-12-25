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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.HelpOutline
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

internal data class ChatPrompts(
    val unansweredStructuredPrompts: List<SummonMessage>,
    val unansweredOpenReply: SummonPendingPrompt?,
    val waitingUserTask: SummonRoomTask?,
    val isAwaitingReply: Boolean,
)

@Composable
internal fun ChatRoomContext.rememberPrompts(visibleMessages: List<SummonMessage>, pendingInputExecutions: List<SummonJson>): ChatPrompts {
    val unansweredStructuredPrompts = remember(messages, visibleMessages, room?.isArchived) {
        if (room?.isArchived == true) emptyList()
        else {
            val answeredIds = buildSet {
                for (m in store.messagesForRoom(roomID, includePending = false)) {
                    if (m.promptAnswer != null) add(m.id)
                    m.promptResponse?.get("prompt_message_id")?.string?.takeIf { it.isNotBlank() }?.let(::add)
                }
            }
            visibleMessages.asReversed().filter { m ->
                !m.isOwn && m.senderId != "system" &&
                    m.prompt?.get("questions")?.array?.isNotEmpty() == true &&
                    m.id !in answeredIds
            }.sortedBy { m ->
                val kind = m.prompt?.get("kind")?.string ?: "question"
                if (kind in setOf("confirm", "permission", "secret")) 0 else 1
            }
        }
    }
    val unansweredOpenReply = room?.takeUnless { it.isArchived }?.pendingPrompt?.takeIf { it.kind == "reply" }
    val waitingUserTask = remember(roomTasks, room?.isArchived) {
        if (room?.isArchived == true) null
        else roomTasks.firstOrNull { t ->
            t.isWaiting && !t.isGateLocked && t.effectiveRuntimeStatus == null && t.isAwaitingUser
        }
    }
    val isAwaitingReply = unansweredStructuredPrompts.isEmpty() && pendingInputExecutions.isEmpty() &&
        (unansweredOpenReply != null || waitingUserTask != null)
    return ChatPrompts(unansweredStructuredPrompts, unansweredOpenReply, waitingUserTask, isAwaitingReply)
}

@Composable
internal fun ChatRoomContext.ChatDock(
    visibleMessages: List<SummonMessage>,
    listState: LazyListState,
    activity: ChatActivity,
    ticker: ActivityTicker,
    prompts: ChatPrompts,
    draft: ChatDraft,
    editor: MentionEditor,
    pickers: AttachmentPickers,
    onOpenModels: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(
                Brush.verticalGradient(
                    0f to Color.Transparent,
                    0.28f to palette.background.copy(alpha = 0.72f),
                    0.58f to palette.background.copy(alpha = 0.94f),
                    1f to palette.background,
                )
            )
            .onSizeChanged { viewport.composerHeightPx = it.height }
            .navigationBarsPadding()
            .padding(top = 18.dp, bottom = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        ui.localError?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp)) }
        store.protocolNotice?.let { notice ->
            Text(notice, color = palette.warn, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp))
        }
        ExecutionDrawer(activity, visibleMessages, listState)
        ActivityBand(activity.activeBotItems, ticker)
        SuspendedRuns(onOpenModels)
        PromptDock(prompts)
        PendingExecutions(activity.pendingInputExecutions)
        DraftItems(draft.attachments, draft.references)
        MentionOptions(editor)
        when {
            room != null && room.isArchived -> Surface(
                shape = RoundedCornerShape(18.dp),
                color = palette.glassPill,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Filled.Archive, null, tint = palette.textSecondary, modifier = Modifier.size(18.dp))
                        Text("该群聊已归档", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                    }
                    TextButton(onClick = {
                        scope.launch {
                            runCatching { store.restoreRoom(room) }
                                .onFailure { ui.localError = it.localizedMessage }
                        }
                    }) { Text("移出归档") }
                }
            }
            room != null && !room.members.contains("user") -> Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Visibility, null, tint = palette.textSecondary)
                Spacer(Modifier.width(8.dp))
                Text("正在查看 Bot 之间的对话", color = palette.textSecondary)
            }
            else -> Composer(draft, prompts, editor, pickers, visibleMessages, listState)
        }
    }
}

@Composable
private fun ChatRoomContext.PromptDock(prompts: ChatPrompts) {
    val unansweredStructuredPrompts = prompts.unansweredStructuredPrompts
    val unansweredOpenReply = prompts.unansweredOpenReply
    if (unansweredStructuredPrompts.isNotEmpty() || unansweredOpenReply != null) {
        val topStructured = unansweredStructuredPrompts.firstOrNull()
        if (topStructured != null && topStructured.prompt != null) {
            val kind = topStructured.prompt["kind"].string ?: "question"
            val dockKey = topStructured.id
            val collapsed = dockKey in ui.collapsedPromptDockKeys
            val badgeText = when (kind) {
                "secret" -> "隐私输入"
                "permission" -> "权限确认"
                "confirm" -> "待你确认"
                else -> "待你选择"
            }
            val titleText = topStructured.prompt["title"].string
                ?: topStructured.prompt["questions"].array?.firstOrNull()?.get("label")?.string
                ?: badgeText
            val extra = unansweredStructuredPrompts.size + (if (unansweredOpenReply != null) 1 else 0) - 1
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = Color(0x1FEA580C),
                border = BorderStroke(1.2.dp, Color(0x73EA580C)),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp),
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFFEA580C)))
                        Surface(shape = CircleShape, color = Color(0xFFEA580C)) {
                            Text(
                                badgeText,
                                color = Color.White,
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                            )
                        }
                        Text(
                            titleText,
                            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (extra > 0) {
                            Text("+$extra", style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold), color = Color(0xFFEA580C))
                        }
                        Text(
                            if (collapsed) "展开" else "收起",
                            color = Color(0xFFEA580C),
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                            modifier = Modifier
                                .clip(CircleShape)
                                .clickable {
                                    ui.collapsedPromptDockKeys = if (collapsed) ui.collapsedPromptDockKeys - dockKey else ui.collapsedPromptDockKeys + dockKey
                                }
                                .padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                    if (!collapsed) {
                        Column(
                            Modifier.fillMaxWidth().heightIn(max = 260.dp).verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            MessagePromptCard(store, roomID, topStructured, topStructured.prompt)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatRoomContext.PendingExecutions(pendingInputExecutions: List<SummonJson>) {
    if (pendingInputExecutions.isNotEmpty()) {
        Column(
            Modifier.fillMaxWidth().heightIn(max = 260.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            pendingInputExecutions.forEach { pendingInputExec ->
                val pendingRef = SummonReference.parse(pendingInputExec["execution_ref"])
                val pendingRequests = pendingInputExec["pending_requests"].array.orEmpty()
                if (pendingRequests.isNotEmpty()) {
                    pendingRequests.forEach { request ->
                        androidx.compose.runtime.key(pendingRef, pendingInputExec["control_version"].int, request["request_id"].string ?: request["id"].string) {
                            ExecutionPendingPromptCard(store, pendingInputExec, request) { ui.localError = it }
                        }
                    }
                } else {
                    val targetExecId = pendingRef?.id
                    val targetCtrlVer = pendingInputExec["control_version"].int
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = palette.glassPill,
                        border = BorderStroke(0.8.dp, palette.warn.copy(alpha = 0.45f)),
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp).clip(RoundedCornerShape(16.dp))
                            .clickable {
                                scope.launch {
                                    val result = runCatching { store.refresh() }
                                    val storeErr = store.errorMessage?.takeIf(String::isNotBlank)
                                        ?: store.protocolNotice?.takeIf(String::isNotBlank)
                                    if (result.isFailure || storeErr != null) {
                                        ui.localError = "刷新待处理请求失败：${storeErr ?: result.exceptionOrNull()?.localizedMessage ?: "网络异常"}"
                                    } else {
                                        val latest = store.executionsForRoom(roomID).firstOrNull { ex ->
                                            ex["execution_ref"]["id"].string == targetExecId &&
                                                (targetCtrlVer == null || ex["control_version"].int == targetCtrlVer)
                                        }
                                        ui.localError = when {
                                            latest == null || latest["status"].stringValue !in setOf("needs_input", "awaiting_input") -> null
                                            latest["pending_requests"].array.orEmpty().isEmpty() -> "已刷新，该待确认请求仍暂无详情（可能已过期或需在桌面端查看）"
                                            else -> null
                                        }
                                    }
                                }
                            },
                    ) {
                        Row(
                            Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.HelpOutline, null, tint = palette.warn, modifier = Modifier.size(18.dp))
                            Text("待处理确认正在同步，点击刷新查看", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                            Text("刷新", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.warn)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatRoomContext.DraftItems(attachments: List<SummonAttachment>, references: List<SummonReference>) {
    if (attachments.isNotEmpty() || references.isNotEmpty()) {
        Row(
            Modifier
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            attachments.forEach { item ->
                if (item.isImage) {
                    StagedImageThumb(store, item) {
                        store.setDraftAttachments(attachments.filterNot { it.id == item.id }, roomID)
                        store.discardStagedAttachment(item)
                    }
                } else {
                    DraftToken(item.name) {
                        store.setDraftAttachments(attachments.filterNot { it.id == item.id }, roomID)
                        store.discardStagedAttachment(item)
                    }
                }
            }
            references.forEach { ref ->
                DraftToken(store.label(ref)) { store.setDraftReferences(references.filterNot { it == ref }, roomID) }
            }
        }
    }
}

@Composable
private fun DraftToken(title: String, remove: () -> Unit) {
    val palette = LocalSummonPalette.current
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = palette.surface,
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.padding(end = 8.dp),
    ) {
        Row(Modifier.padding(start = 12.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelSmall, modifier = Modifier.widthIn(max = 140.dp))
            IconButton(onClick = remove, modifier = Modifier.size(30.dp)) {
                Icon(Icons.Filled.Close, "移除 $title", tint = palette.textSecondary, modifier = Modifier.size(15.dp))
            }
        }
    }
}
