package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Info
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

internal fun isLegacySupersededHubCard(message: SummonMessage): Boolean {
    val card = message.card ?: return false
    if (card["superseded"].bool == true) return true
    val kind = card["kind"].string ?: ""
    if (kind == "idea") return true
    return false
}

@Composable
internal fun HubCardRow(
    store: SummonStore,
    roomID: String,
    message: SummonMessage,
    card: SummonJson,
    onReply: () -> Unit,
    onJumpRoom: ((String) -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    var busy by remember(message.id) { mutableStateOf(false) }
    val menuState = remember(message.id) { mutableStateOf(false) }
    val foldState = remember(message.id) { mutableStateOf(false) }

    val kind = card["kind"].string ?: "relay"
    if (kind == "focus_handoff") {
        val targetId = card["target_room_id"].string
        val targetRoom = targetId?.let { store.room(it) }
        val label = targetRoom?.name ?: card["title"].string ?: "轻量主题"
        val enabled = targetRoom != null && onJumpRoom != null
        val pillText = if (targetRoom == null) "已展开「$label」· 已删除" else "已单独展开「$label」"
        Box(Modifier.fillMaxWidth().padding(vertical = 4.dp), contentAlignment = Alignment.Center) {
            Surface(
                shape = CircleShape,
                color = palette.surface.copy(alpha = if (enabled) 0.9f else 0.55f),
                border = BorderStroke(0.6.dp, palette.hairline),
                modifier = Modifier
                    .clip(CircleShape)
                    .then(if (enabled) Modifier.clickable { onJumpRoom!!(targetRoom!!.id) } else Modifier),
            ) {
                Row(
                    Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Surface(shape = CircleShape, color = Color(0xFF0A84FF).copy(alpha = if (enabled) 0.85f else 0.35f), modifier = Modifier.size(6.dp)) {}
                    Text(
                        pillText,
                        style = MaterialTheme.typography.labelSmall,
                        color = if (enabled) palette.textSecondary else palette.textTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (enabled) {
                        Text("›", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                    }
                }
            }
        }
        return
    }
    val status = card["status"].string ?: "open"
    val isActed = status != "open"
    val isUrgent = card["urgent"].bool == true
    val hubRoom = store.room(roomID)
    val sourceRoom = card["source_room_id"].string?.takeIf { it.isNotBlank() && it != roomID }?.let { store.room(it) }
    val sourceLabel = if (kind == "reminder") {
        hubRoom?.leadBotId?.let { store.bot(it)?.name } ?: "Summon"
    } else {
        card["source_room_name"].string ?: card["title"].string ?: "动态"
    }
    val bodyText = (card["summary"].string ?: message.content).trim().ifEmpty { messageSummary(message) }
    val foldedItems = card["items"].array.orEmpty().takeIf { it.size > 1 }.orEmpty()
    val bubbleShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 6.dp, bottomEnd = 20.dp)

    fun runAction(action: String) {
        if (busy) return
        scope.launch {
            busy = true
            try {
                store.actOnMessageCard(message.id, action)
            } finally {
                busy = false
            }
        }
    }

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        val leadBot = hubRoom?.leadBotId?.let { store.bot(it) }
        val sourceBot = card["source_bot_id"].string?.let { store.bot(it) }
        when {
            kind == "reminder" && leadBot != null -> MemberAvatar(leadBot, 28.dp)
            sourceRoom != null -> RoomAvatar(sourceRoom, store.bots, 28.dp, showOutline = false)
            sourceBot != null -> MemberAvatar(sourceBot, 28.dp)
            hubRoom != null -> RoomAvatar(hubRoom, store.bots, 28.dp, showOutline = false)
            else -> Icon(Icons.Filled.Info, null, Modifier.size(28.dp), tint = palette.textSecondary)
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            HubCardHeading(
                sourceLabel, kind, isUrgent, message, card, menuState, sourceRoom, isActed,
                onReply, onJumpRoom, ::runAction,
            )
            HubCardBody(
                store, card, bubbleShape, isUrgent, kind, sourceLabel, bodyText, foldedItems, foldState,
                sourceRoom, onJumpRoom, isActed, busy, ::runAction,
            )
        }
    }
}

@Composable
private fun HubCardHeading(
    sourceLabel: String, kind: String, isUrgent: Boolean, message: SummonMessage, card: SummonJson,
    menuState: MutableState<Boolean>, sourceRoom: SummonRoom?, isActed: Boolean,
    onReply: () -> Unit, onJumpRoom: ((String) -> Unit)?, runAction: (String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    var menuOpen by menuState
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(sourceLabel, style = MaterialTheme.typography.labelMedium, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (kind == "reminder") {
            Surface(shape = CircleShape, color = Color(0xFFB67D2E).copy(alpha = 0.14f)) {
                Text("提醒", style = MaterialTheme.typography.labelSmall, color = Color(0xFFB67D2E), modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
            }
        } else if (kind == "mandate") {
            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)) {
                Text("委托草案", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
            }
        } else if (isUrgent) {
            Surface(shape = CircleShape, color = Color(0xFFD96B38).copy(alpha = 0.15f)) {
                Text(card["badge"].string ?: "告警", style = MaterialTheme.typography.labelSmall, color = Color(0xFFD96B38), modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
            }
        }
        val timeText = formatSummonTime(message.createdAt)
        if (timeText.isNotEmpty()) {
            Text(timeText, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
        }
        Spacer(Modifier.weight(1f))
        Box {
            Text(
                "⋯",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textTertiary,
                modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { menuOpen = true }.padding(horizontal = 6.dp, vertical = 2.dp),
            )
            DropdownMenu(menuOpen, { menuOpen = false }) {
                DropdownMenuItem(text = { Text("引用回复") }, onClick = { menuOpen = false; onReply() })
                if (kind == "relay" && !isActed) {
                    DropdownMenuItem(text = { Text("少推这类") }, onClick = { menuOpen = false; runAction("less_like_this") })
                }
                if (sourceRoom != null && onJumpRoom != null) {
                    DropdownMenuItem(text = { Text("去原群") }, onClick = { menuOpen = false; onJumpRoom(sourceRoom.id) })
                }
            }
        }
    }
}

@Composable
private fun HubCardBody(
    store: SummonStore, card: SummonJson, bubbleShape: RoundedCornerShape, isUrgent: Boolean,
    kind: String, sourceLabel: String, bodyText: String, foldedItems: List<SummonJson>,
    foldState: MutableState<Boolean>, sourceRoom: SummonRoom?, onJumpRoom: ((String) -> Unit)?,
    isActed: Boolean, busy: Boolean, runAction: (String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val openLink = rememberSummonLinkOpener(store)
    var foldOpen by foldState
    Surface(
        shape = bubbleShape,
        color = palette.botBubble,
        border = BorderStroke(0.7.dp, if (isUrgent) Color(0xFFD96B38).copy(alpha = 0.42f) else palette.bubbleStroke),
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (kind == "relay" || kind == "mandate") {
                card["title"].string?.takeIf { it.isNotBlank() && it != sourceLabel }?.let {
                    Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
                }
            }
            MarkdownMessageContent(
                text = bodyText,
                color = MaterialTheme.colorScheme.onSurface,
                linkColor = MaterialTheme.colorScheme.primary,
                isOwn = false,
                onOpenLink = openLink,
            )
            if (foldedItems.isNotEmpty()) {
                Text(
                    (if (foldOpen) "▾ " else "▸ ") + "已合并近 20 分钟内 ${foldedItems.size} 条同类动态",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                    modifier = Modifier.clickable { foldOpen = !foldOpen }.padding(vertical = 2.dp),
                )
                if (foldOpen) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        foldedItems.forEach { it ->
                            Text(
                                "${formatSummonTime(it["at"].string)}  ${SummonMarkdown.stripMarkdown(it["summary"].string.orEmpty(), singleLine = true)}",
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textSecondary,
                            )
                        }
                    }
                }
            }
            if (kind == "relay" && sourceRoom != null && onJumpRoom != null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    Text(
                        "去「${sourceRoom.name}」↗",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                        modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { onJumpRoom(sourceRoom.id) }.padding(horizontal = 4.dp, vertical = 2.dp),
                    )
                }
            } else if (kind == "reminder") {
                if (!isActed) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                        OutlinedButton(enabled = !busy, onClick = { runAction("snooze_reminder") }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp)) { Text("1 小时后") }
                        Button(enabled = !busy, onClick = { runAction("ack") }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp)) { Text("知道了") }
                    }
                } else {
                    card["status_label"].string?.takeIf { it.isNotBlank() }?.let { label ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            Text(label, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                        }
                    }
                }
            } else if (kind == "mandate") {
                if (!isActed) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                        TextButton(enabled = !busy, onClick = { runAction("revoke_mandate") }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)) { Text("撤销") }
                        OutlinedButton(enabled = !busy, onClick = { runAction("pause_mandate") }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp)) { Text("暂停") }
                        Button(enabled = !busy, onClick = { runAction("confirm_mandate") }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp)) { Text("确认授权") }
                    }
                } else {
                    card["status_label"].string?.takeIf { it.isNotBlank() }?.let { label ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            Text(label, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                        }
                    }
                }
            }
        }
    }
}

private class HubReplyState {
    var replying by mutableStateOf(false)
    var replyText by mutableStateOf("")
    var busy by mutableStateOf(false)
    var feedback by mutableStateOf<String?>(null)
}

@Composable
internal fun HubQuestionBubbleRow(
    store: SummonStore,
    sourceRoom: SummonRoom,
    pending: SummonPendingPrompt,
    onJumpRoom: ((String) -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val reply = remember(sourceRoom.id, pending.messageId) { HubReplyState() }

    val senderBot = (pending.senderId ?: sourceRoom.leadBotId)?.let { store.bot(it) }
    val senderName = pending.senderName ?: senderBot?.name ?: sourceRoom.name
    val bubbleShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 6.dp, bottomEnd = 20.dp)

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        if (senderBot != null) MemberAvatar(senderBot, 28.dp)
        else RoomAvatar(sourceRoom, store.bots, 28.dp, showOutline = false)
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(senderName, style = MaterialTheme.typography.labelMedium, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    "来自「${sourceRoom.name}」↗",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textTertiary,
                    modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { onJumpRoom?.invoke(sourceRoom.id) }.padding(horizontal = 4.dp, vertical = 1.dp),
                )
                val timeText = formatSummonTime(pending.createdAt)
                if (timeText.isNotEmpty()) {
                    Text(timeText, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                }
            }
            Surface(
                shape = bubbleShape,
                color = if (reply.feedback != null) palette.ok.copy(alpha = 0.08f) else palette.botBubble,
                border = BorderStroke(0.7.dp, if (reply.feedback != null) palette.ok.copy(alpha = 0.30f) else palette.bubbleStroke),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val fb = reply.feedback
                    val prompt = pending.prompt
                    if (fb != null) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(15.dp))
                            Text(fb, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium), color = palette.ok)
                        }
                    } else if (prompt != null && !prompt["questions"].array.isNullOrEmpty()) {
                        val virtualMsg = SummonMessage(
                            id = pending.messageId,
                            roomId = sourceRoom.id,
                            senderId = pending.senderId ?: sourceRoom.leadBotId ?: "system",
                            content = pending.content ?: pending.preview.orEmpty(),
                            createdAt = pending.createdAt,
                            prompt = prompt,
                            senderName = senderName,
                        )
                        val ctx = pending.content?.trim().orEmpty()
                        if (ctx.isNotEmpty() && ctx != prompt["title"].string) {
                            val openLink = rememberSummonLinkOpener(store)
                            MarkdownMessageContent(
                                text = ctx,
                                color = MaterialTheme.colorScheme.onSurface,
                                linkColor = MaterialTheme.colorScheme.primary,
                                isOwn = false,
                                onOpenLink = openLink,
                            )
                        }
                        MessagePromptCard(store, sourceRoom.id, virtualMsg, prompt)
                    } else {
                        QuickReply(store, sourceRoom, pending, reply, scope)
                    }
                }
            }
        }
    }
}

@Composable
private fun QuickReply(
    store: SummonStore, sourceRoom: SummonRoom, pending: SummonPendingPrompt,
    reply: HubReplyState, scope: CoroutineScope,
) {
    val bodyText = pending.content?.takeIf { it.isNotBlank() } ?: pending.preview ?: pending.title ?: "等待你的回复"
    val openLink = rememberSummonLinkOpener(store)
    MarkdownMessageContent(
        text = bodyText,
        color = MaterialTheme.colorScheme.onSurface,
        linkColor = MaterialTheme.colorScheme.primary,
        isOwn = false,
        onOpenLink = openLink,
    )
    if (reply.replying) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = reply.replyText,
                onValueChange = { reply.replyText = it },
                singleLine = true,
                placeholder = { Text("回复到「${sourceRoom.name}」…") },
                modifier = Modifier.weight(1f),
            )
            Button(
                enabled = !reply.busy && reply.replyText.isNotBlank(),
                onClick = {
                    scope.launch {
                        reply.busy = true
                        try {
                            store.sendCrossRoomReply(
                                roomId = sourceRoom.id,
                                text = reply.replyText,
                                replyTo = if (pending.kind == "reply") pending.messageId else null,
                                taskId = pending.taskId,
                                senderId = pending.senderId,
                            )
                            reply.replyText = ""
                            reply.replying = false
                            reply.feedback = "已回复至「${sourceRoom.name}」"
                        } finally {
                            reply.busy = false
                        }
                    }
                },
            ) { Text("发送") }
        }
    } else {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
            OutlinedButton(
                enabled = !reply.busy,
                onClick = {
                    scope.launch {
                        reply.busy = true
                        try {
                            store.dismissAwaitingReply(
                                sourceRoom.id,
                                taskId = pending.taskId,
                                messageId = if (pending.kind == "reply") pending.messageId else null,
                            )
                            reply.feedback = "已关闭等待 · 「${sourceRoom.name}」"
                        } finally {
                            reply.busy = false
                        }
                    }
                },
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
            ) { Text("不用等") }
            Button(
                enabled = !reply.busy,
                onClick = { reply.replying = true },
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp),
            ) { Text("回复到原群") }
        }
    }
}

@Composable
internal fun HubIdeaBubbleRow(
    store: SummonStore,
    idea: SummonJson,
    onJumpRoom: ((String) -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val ideaId = idea["id"].string.orEmpty()
    var busy by remember(ideaId) { mutableStateOf(false) }
    var feedback by remember(ideaId) { mutableStateOf<String?>(null) }

    val senderBot = idea["source_bot_id"].string?.let { store.bot(it) }
        ?: store.bots.firstOrNull { it.id == "bot-lead-room-default-bot-maintenance" || it.roleId == "group-lead" || it.roleId == "eggbot" }
    val senderName = idea["source_bot_name"].string ?: senderBot?.name ?: "Summon"
    val sourceRoomId = idea["room_id"].string?.takeIf { it.isNotBlank() && store.room(it) != null }
    val sourceRoomName = idea["source_room_name"].string ?: sourceRoomId?.let { store.room(it)?.name }
    val bubbleShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 6.dp, bottomEnd = 20.dp)

    fun runAction(action: String) {
        if (busy || ideaId.isBlank()) return
        scope.launch {
            busy = true
            try {
                store.actOnFieldIdea(ideaId, action)
                feedback = when (action) {
                    "adopt" -> "已采纳建议"
                    "snooze" -> "已延后 24 小时"
                    else -> "已忽略"
                }
            } finally {
                busy = false
            }
        }
    }

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        if (senderBot != null) MemberAvatar(senderBot, 28.dp)
        else Icon(Icons.Filled.Info, null, Modifier.size(28.dp), tint = palette.ok)
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            IdeaSource(senderName, sourceRoomName, sourceRoomId, onJumpRoom)
            Surface(
                shape = bubbleShape,
                color = palette.botBubble,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
            ) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val fb = feedback
                    if (fb != null) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(15.dp))
                            Text(fb, style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium), color = palette.ok)
                        }
                    } else {
                        idea["title"].string?.takeIf { it.isNotBlank() }?.let {
                            Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
                        }
                        idea["summary"].string?.takeIf { it.isNotBlank() }?.let {
                            val openLink = rememberSummonLinkOpener(store)
                            MarkdownMessageContent(
                                text = it,
                                color = MaterialTheme.colorScheme.onSurface,
                                linkColor = MaterialTheme.colorScheme.primary,
                                isOwn = false,
                                onOpenLink = openLink,
                            )
                        }
                        idea["suggested_action"].string?.takeIf { it.isNotBlank() }?.let {
                            Text("建议：$it", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End)) {
                            TextButton(enabled = !busy, onClick = { runAction("dismiss") }, contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp)) { Text("不用了") }
                            OutlinedButton(enabled = !busy, onClick = { runAction("snooze") }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp)) { Text("稍后") }
                            Button(enabled = !busy, onClick = { runAction("adopt") }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp)) { Text("采纳") }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun IdeaSource(
    senderName: String, sourceRoomName: String?, sourceRoomId: String?, onJumpRoom: ((String) -> Unit)?,
) {
    val palette = LocalSummonPalette.current
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(senderName, style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
        Surface(shape = CircleShape, color = palette.ok.copy(alpha = 0.14f)) {
            Text("建议", style = MaterialTheme.typography.labelSmall, color = palette.ok, modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
        }
        if (!sourceRoomName.isNullOrBlank()) {
            Text(
                "关联「$sourceRoomName」" + if (sourceRoomId != null) "↗" else "",
                style = MaterialTheme.typography.labelSmall,
                color = palette.textTertiary,
                modifier = if (sourceRoomId != null && onJumpRoom != null) {
                    Modifier.clip(RoundedCornerShape(6.dp)).clickable { onJumpRoom(sourceRoomId) }.padding(horizontal = 4.dp, vertical = 1.dp)
                } else Modifier,
            )
        }
    }
}
