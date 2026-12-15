package org.lin0.relay

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Image
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

@Composable
internal fun ChatRoomContext.Composer(
    draft: ChatDraft,
    prompts: ChatPrompts,
    editor: MentionEditor,
    pickers: AttachmentPickers,
    visibleMessages: List<SummonMessage>,
    listState: LazyListState,
) {
    val (text, attachments, _, references, replyID, draftTaskId) = draft
    val (_, unansweredOpenReply, waitingUserTask, isAwaitingReply) = prompts
    val hasWaitingTaskDismiss = false
    val quotedReply = replyID?.let { id -> messages.firstOrNull { it.id == id } }
    val hasInlineContext = draftTaskId != null || replyID != null
    val composerRadius = 24.dp
    val composerPlaceholder = when {
        quotedReply != null -> {
            val label = quotedReply.card?.let { it["source_room_name"].string ?: it["title"].string ?: "该动态" }
                ?: store.name(quotedReply)
            "回复 $label…"
        }
        unansweredOpenReply != null -> "回复 ${unansweredOpenReply.senderName ?: store.name(unansweredOpenReply.senderId.orEmpty())}…"
        waitingUserTask != null -> "输入回复以继续任务…"
        isHub -> "随手问点什么、搜动态，或说“几天后提醒我…”"
        else -> "给 $title 发消息"
    }
    val canSend = store.protocolReady && room?.members?.contains("user") == true && roomID !in store.sendingRoomIDs &&
        !ui.staging && (text.isNotBlank() || attachments.isNotEmpty() || references.isNotEmpty())
    val subtleBtnBg = MaterialTheme.colorScheme.onSurface.copy(alpha = if (palette.isDark) 0.11f else 0.065f)
    val showDismissWait = isAwaitingReply && !hasWaitingTaskDismiss
    val textMeasurer = rememberTextMeasurer()
    val composerTextStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface)
    Surface(
        shape = RoundedCornerShape(composerRadius),
        color = palette.glassPill,
        border = if (isAwaitingReply) null else BorderStroke(0.8.dp, palette.bubbleStroke),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp)
            .awaitingReplyGlowBorder(active = isAwaitingReply, cornerRadius = composerRadius, isDark = palette.isDark),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .padding(
                    start = 7.dp,
                    end = 7.dp,
                    top = if (hasInlineContext) 8.dp else 7.dp,
                    bottom = 7.dp,
                ),
        ) {
            if (hasInlineContext) {
                Column(
                    Modifier.fillMaxWidth().padding(start = 3.dp, end = 3.dp, bottom = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (draftTaskId != null) TaskAnchor(draftTaskId, draft.draftTaskTitle)
                    if (replyID != null) QuotedReply(replyID, quotedReply, visibleMessages, listState)
                }
            }
            ComposerLayout(hasInlineContext, showDismissWait, editor, textMeasurer, composerTextStyle) {
                ChatTextInput(editor, text, composerTextStyle, composerPlaceholder, draft.composerAccent)
                AttachmentButton(attachments, pickers, subtleBtnBg)
                SendButton(canSend, draft.composerAccent, subtleBtnBg)
                if (showDismissWait) DismissWaitButton(unansweredOpenReply)
            }
        }
    }
}

@Composable
private fun ChatRoomContext.TaskAnchor(draftTaskId: String, draftTaskTitle: String?) {
    Surface(
        shape = RoundedCornerShape(11.dp),
        color = palette.surface.copy(alpha = 0.65f),
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            Modifier.padding(start = 9.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
                Text(
                    "任务",
                    color = palette.ok,
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                )
            }
            Text(
                "针对「${draftTaskTitle?.takeIf { it.isNotBlank() } ?: draftTaskId}」补充/纠偏",
                color = palette.textSecondary,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            IconButton(onClick = { store.setDraftTask(null, null, roomID) }, modifier = Modifier.size(24.dp)) {
                Icon(Icons.Filled.Close, "取消任务关联", tint = palette.textSecondary, modifier = Modifier.size(14.dp))
            }
        }
    }
}

@Composable
private fun ChatRoomContext.QuotedReply(
    replyID: String,
    quotedReply: SummonMessage?,
    visibleMessages: List<SummonMessage>,
    listState: LazyListState,
) {
    Surface(
        shape = RoundedCornerShape(11.dp),
        color = palette.surface.copy(alpha = 0.65f),
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            Modifier.padding(start = 10.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                if (quotedReply != null) "${store.name(quotedReply)}：${messageSummary(quotedReply)}" else "回复消息",
                color = palette.textSecondary,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.weight(1f).clickable(enabled = quotedReply != null) {
                    val index = visibleMessages.indexOfFirst { it.id == replyID }
                    if (index >= 0) {
                        viewport.nearBottom = false
                        scope.launch { listState.animateScrollToItem(index + if (store.canLoadOlder(roomID)) 1 else 0) }
                    }
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            IconButton(onClick = { store.setDraftReply(null, roomID) }, modifier = Modifier.size(24.dp)) {
                Icon(Icons.Filled.Close, "取消回复", tint = palette.textSecondary, modifier = Modifier.size(14.dp))
            }
        }
    }
}

@Composable
private fun ChatRoomContext.ChatTextInput(
    editor: MentionEditor,
    text: String,
    composerTextStyle: TextStyle,
    composerPlaceholder: String,
    composerAccent: Color,
) {
    var fieldValue by editor.field
    val roomMentionTargets = editor.roomMentionTargets
    val mentionVisualTransformation = editor.mentionVisualTransformation
    Box(Modifier.padding(vertical = 4.dp)) {
        if (fieldValue.text.isEmpty()) {
            Text(
                composerPlaceholder,
                color = palette.textTertiary,
                style = MaterialTheme.typography.bodyLarge,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        BasicTextField(
            value = fieldValue,
            onValueChange = { incoming ->
                val prev = fieldValue
                var next = incoming
                if (prev.composition == null && incoming.composition == null &&
                    prev.selection.collapsed && incoming.selection.collapsed &&
                    incoming.text.length == prev.text.length - 1 &&
                    incoming.selection.start == prev.selection.start - 1
                ) {
                    val hit = SummonMentionParser.findMatches(prev.text, roomMentionTargets)
                        .firstOrNull { it.end == prev.selection.start }
                    if (hit != null) {
                        val updated = prev.text.removeRange(hit.start, hit.end)
                        next = TextFieldValue(updated, TextRange(hit.start))
                    }
                }
                fieldValue = next
                if (next.text != text) {
                    store.setDraft(next.text, roomID)
                }
            },
            modifier = Modifier.fillMaxWidth().heightIn(min = 24.dp),
            textStyle = composerTextStyle,
            cursorBrush = SolidColor(composerAccent),
            visualTransformation = mentionVisualTransformation,
            maxLines = 6,
        )
    }
}

@Composable
private fun ChatRoomContext.AttachmentButton(
    attachments: List<SummonAttachment>,
    pickers: AttachmentPickers,
    subtleBtnBg: Color,
) {
    Box {
        Surface(
            shape = CircleShape,
            color = subtleBtnBg,
            modifier = Modifier.size(34.dp).clip(CircleShape).clickable(enabled = !ui.staging) { viewport.attachMenu = true },
        ) {
            Box(contentAlignment = Alignment.Center) {
                if (ui.staging) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                else Icon(Icons.Filled.Add, "添加附件", tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.78f), modifier = Modifier.size(18.dp))
            }
        }
        DropdownMenu(viewport.attachMenu, { viewport.attachMenu = false }) {
            DropdownMenuItem(
                text = { Text("图片") },
                enabled = attachments.size < 8,
                leadingIcon = { Icon(Icons.Filled.Image, null) },
                onClick = { viewport.attachMenu = false; pickers.launchImagePicker() },
            )
            DropdownMenuItem(
                text = { Text("文件") },
                enabled = attachments.size < 8,
                leadingIcon = { Icon(Icons.Filled.Folder, null) },
                onClick = {
                    viewport.attachMenu = false
                    pickers.launchFiles()
                },
            )
        }
    }
}

@Composable
private fun ChatRoomContext.SendButton(canSend: Boolean, composerAccent: Color, subtleBtnBg: Color) {
    Surface(
        shape = CircleShape,
        color = if (canSend) composerAccent else subtleBtnBg,
        modifier = Modifier.size(34.dp).clip(CircleShape).clickable(enabled = canSend) {
            viewport.nearBottom = true; ui.sentRevision += 1; ui.localError = null
            scope.launch { store.sendMessage(roomID) }
        },
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(
                Icons.Filled.ArrowUpward,
                "发送消息",
                tint = if (canSend) Color.White else palette.textTertiary,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

@Composable
private fun ChatRoomContext.DismissWaitButton(unansweredOpenReply: SummonPendingPrompt?) {
    Surface(
        shape = CircleShape,
        color = palette.surface.copy(alpha = 0.78f),
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier
            .clip(CircleShape)
            .clickable(enabled = roomID !in store.dismissingRoomIDs) {
                scope.launch {
                    runCatching {
                        store.dismissAwaitingReply(roomID, messageId = unansweredOpenReply?.messageId)
                        ui.localError = null
                    }.onFailure { ui.localError = it.localizedMessage }
                }
            },
    ) {
        Row(
            Modifier.padding(start = 9.dp, end = 7.dp, top = 5.dp, bottom = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text("不回复", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
            Icon(Icons.Filled.Close, "关闭等待回复", tint = palette.textSecondary, modifier = Modifier.size(12.dp))
        }
    }
}

@Composable
private fun ComposerLayout(
    hasInlineContext: Boolean,
    showDismissWait: Boolean,
    editor: MentionEditor,
    textMeasurer: TextMeasurer,
    composerTextStyle: TextStyle,
    content: @Composable () -> Unit,
) {
    val fieldValue by editor.field
    Layout(content = content, modifier = Modifier.fillMaxWidth()) { measurables, constraints ->
        val maxWidth = constraints.maxWidth
        val gapPx = 8.dp.roundToPx()
        val expandedPadPx = 8.dp.roundToPx()
        val rowGapPx = 6.dp.roundToPx()
        val topPadPx = 3.dp.roundToPx()

        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val leadingPlaceable = measurables[1].measure(loose)
        val sendPlaceable = measurables[2].measure(loose)
        val dismissPlaceable = if (measurables.size > 3) measurables[3].measure(loose) else null

        val compactInputWidth = (maxWidth - leadingPlaceable.width - sendPlaceable.width - gapPx * 2).coerceAtLeast(80)
        val rawText = fieldValue.text
        val textOverflows = when {
            rawText.isEmpty() -> false
            rawText.contains('\n') -> true
            else -> textMeasurer.measure(
                text = AnnotatedString(rawText),
                style = composerTextStyle,
                constraints = Constraints(maxWidth = (compactInputWidth - 4.dp.roundToPx()).coerceAtLeast(40)),
            ).lineCount > 1
        }
        val expanded = hasInlineContext || showDismissWait || textOverflows

        if (expanded) {
            val expandedInputWidth = (maxWidth - expandedPadPx * 2).coerceAtLeast(80)
            val inputPlaceable = measurables[0].measure(
                Constraints(minWidth = expandedInputWidth, maxWidth = expandedInputWidth, minHeight = 0, maxHeight = constraints.maxHeight),
            )
            val row2Height = maxOf(leadingPlaceable.height, sendPlaceable.height, dismissPlaceable?.height ?: 0)
            val totalHeight = topPadPx + inputPlaceable.height + rowGapPx + row2Height
            layout(maxWidth, totalHeight) {
                inputPlaceable.placeRelative(expandedPadPx, topPadPx)
                val row2Y = topPadPx + inputPlaceable.height + rowGapPx
                leadingPlaceable.placeRelative(0, row2Y + (row2Height - leadingPlaceable.height) / 2)
                sendPlaceable.placeRelative(maxWidth - sendPlaceable.width, row2Y + (row2Height - sendPlaceable.height) / 2)
                if (dismissPlaceable != null) {
                    dismissPlaceable.placeRelative(
                        maxWidth - sendPlaceable.width - gapPx - dismissPlaceable.width,
                        row2Y + (row2Height - dismissPlaceable.height) / 2,
                    )
                }
            }
        } else {
            val inputPlaceable = measurables[0].measure(
                Constraints(minWidth = compactInputWidth, maxWidth = compactInputWidth, minHeight = 0, maxHeight = constraints.maxHeight),
            )
            val totalHeight = maxOf(leadingPlaceable.height, sendPlaceable.height, inputPlaceable.height)
            layout(maxWidth, totalHeight) {
                leadingPlaceable.placeRelative(0, (totalHeight - leadingPlaceable.height) / 2)
                inputPlaceable.placeRelative(leadingPlaceable.width + gapPx, (totalHeight - inputPlaceable.height) / 2)
                sendPlaceable.placeRelative(maxWidth - sendPlaceable.width, (totalHeight - sendPlaceable.height) / 2)
            }
        }
    }
}

@Composable
private fun Modifier.awaitingReplyGlowBorder(active: Boolean, cornerRadius: Dp, isDark: Boolean): Modifier {
    if (!active) return this
    val transition = rememberInfiniteTransition(label = "awaitingReplyGlow")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 7500, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "awaitingReplyAngle",
    )
    val colorInts = remember(isDark) {
        if (isDark) {
            intArrayOf(
                0xFFCFA065.toInt(),
                0xFFC97B68.toInt(),
                0xFFA288BF.toInt(),
                0xFF6E9FC0.toInt(),
                0xFF6FA17D.toInt(),
                0xFFCFA065.toInt(),
            )
        } else {
            intArrayOf(
                0xFFC48B52.toInt(),
                0xFFBD7160.toInt(),
                0xFFA87D91.toInt(),
                0xFF658AA0.toInt(),
                0xFF6E9170.toInt(),
                0xFFC48B52.toInt(),
            )
        }
    }
    return this.drawWithContent {
        drawContent()
        val radiusPx = cornerRadius.toPx()
        val strokePx = 2.dp.toPx()
        val auraPx = 5.dp.toPx()
        val brush = object : androidx.compose.ui.graphics.ShaderBrush() {
            override fun createShader(size: androidx.compose.ui.geometry.Size): android.graphics.Shader {
                return android.graphics.SweepGradient(size.width / 2f, size.height / 2f, colorInts, null).apply {
                    val matrix = android.graphics.Matrix()
                    matrix.setRotate(angle, size.width / 2f, size.height / 2f)
                    setLocalMatrix(matrix)
                }
            }
        }
        drawRoundRect(
            brush = brush,
            cornerRadius = CornerRadius(radiusPx, radiusPx),
            style = Stroke(width = auraPx),
            alpha = if (isDark) 0.24f else 0.18f,
        )
        drawRoundRect(
            brush = brush,
            cornerRadius = CornerRadius(radiusPx, radiusPx),
            style = Stroke(width = strokePx),
        )
    }
}
