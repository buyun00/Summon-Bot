package org.lin0.relay

import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Link
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.ClipboardManager
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

private class MessageActions {
    var reference by mutableStateOf<SummonReference?>(null)
    var menu by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
}

private class MessageExpansion {
    var showDetails by mutableStateOf(false)
    var showHandoffs by mutableStateOf(false)
    var showMentions by mutableStateOf(false)
}

@Composable
internal fun MessageRow(
    store: SummonStore,
    roomID: String,
    message: SummonMessage,
    previousId: String? = null,
    grouped: Boolean = false,
    attachedHandoffs: List<SummonTaskHandoff> = emptyList(),
    isLatestAvatarForSender: Boolean = false,
    onReply: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val bot = store.bot(message.senderId)
    val pending = store.pendingMessage(message)
    val room = store.room(roomID)
    val ref = SummonReference("event", message.id)
    val saved = pending == null || pending.status == "sent"
    val actions = remember { MessageActions() }
    val expansion = remember(message.id) { MessageExpansion() }

    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (message.isOwn) Alignment.End else Alignment.Start) {
        Row(verticalAlignment = Alignment.Top) {
            if (!message.isOwn) {
                if (grouped) {
                    Spacer(Modifier.width(38.dp))
                } else {
                    if (bot != null) {
                        MemberAvatar(
                            bot,
                            28.dp,
                            motion = store.botMotion(bot.id, roomID),
                            animated = isLatestAvatarForSender,
                        )
                    } else {
                        Icon(Icons.Filled.Info, null, Modifier.size(28.dp), tint = palette.textSecondary)
                    }
                    Spacer(Modifier.width(10.dp))
                }
            }
            Box(Modifier.weight(1f, fill = false)) {
                Column(
                    horizontalAlignment = if (message.isOwn) Alignment.End else Alignment.Start,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (!message.isOwn && !grouped) {
                        Text(store.name(message), style = MaterialTheme.typography.labelMedium, color = palette.textSecondary)
                    }
                    MessageQuote(store, message, roomID, previousId, actions)
                    val allMentionTargets = remember(store.bots) {
                        store.bots.map { SummonMentionParser.Target(it.id, it.name, it.resolvedAvatar.color) }
                    }
                    MessageMentions(store, room, message, allMentionTargets, expansion)
                    val hasBubbleContent = message.content.isNotEmpty() || message.trimmedDetails != null
                    if (hasBubbleContent) {
                        MessageBubble(store, message, saved, allMentionTargets, actions, expansion)
                    }
                    HandoffDetails(store, attachedHandoffs, expansion)
                    if (!message.isOwn && message.prompt != null && !message.prompt["questions"].array.isNullOrEmpty()) {
                        MessagePromptCard(store, roomID, message, message.prompt)
                    }
                    MessageFiles(store, message, actions)
                    if (!hasBubbleContent && message.acks.isNotEmpty()) Acknowledgments(store, message)
                    MessageDelivery(store, roomID, pending, scope, actions)
                }
                if (saved) {
                    MessageMenu(store, room, message, ref, context, scope, clipboard, actions, onReply)
                }
            }
        }
    }
    actions.reference?.let { SummonReferenceDialog(store, it) { actions.reference = null } }
}

@Composable
private fun MessageQuote(
    store: SummonStore, message: SummonMessage, roomID: String, previousId: String?, actions: MessageActions,
) {
    val palette = LocalSummonPalette.current
    message.replyTo?.takeIf { it != previousId }?.let { id ->
        val quoted = store.messagesForRoom(roomID).firstOrNull { it.id == id }
        if (quoted != null) {
            Row(
                Modifier.clip(RoundedCornerShape(12.dp)).background(palette.quoteBg).height(IntrinsicSize.Min)
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box(Modifier.width(2.5.dp).fillMaxHeight().clip(CircleShape).background(palette.ok))
                Text(
                    store.name(quoted) + "：" + messageSummary(quoted),
                    color = palette.textSecondary,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 3,
                )
            }
        } else {
            TextButton(onClick = { actions.reference = SummonReference("event", id) }) { Text("查看引用的消息") }
        }
    }
}

@Composable
private fun MentionMiniAvatar(store: SummonStore, id: String) {
    val palette = LocalSummonPalette.current
    Surface(
        shape = CircleShape,
        color = palette.surface,
        border = BorderStroke(1.2.dp, palette.surface),
        modifier = Modifier.size(16.dp),
    ) {
        if (id == "user") {
            OwnerAvatar(name = store.name("user"), signedIn = true, size = 16.dp)
        } else {
            val bot = store.bot(id)
            if (bot != null) {
                MemberAvatar(bot, 16.dp, animated = false)
            } else {
                Box(
                    Modifier.size(16.dp).background(palette.ok.copy(alpha = 0.2f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        store.name(id).take(1),
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.ok,
                    )
                }
            }
        }
    }
}

@Composable
private fun MentionPill(store: SummonStore, id: String) {
    val palette = LocalSummonPalette.current
    Surface(shape = RoundedCornerShape(8.dp), color = palette.ok.copy(alpha = 0.12f)) {
        Row(
            Modifier.padding(start = 4.dp, end = 8.dp, top = 3.dp, bottom = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            MentionMiniAvatar(store, id)
            Text(
                "@" + store.name(id),
                style = MaterialTheme.typography.labelSmall,
                color = palette.ok,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
private fun MessageMentions(
    store: SummonStore, room: SummonRoom?, message: SummonMessage, allMentionTargets: List<SummonMentionParser.Target>,
    expansion: MessageExpansion,
) {
    val palette = LocalSummonPalette.current
    val inlineMentionIds = remember(message.content, allMentionTargets) {
        SummonMentionParser.extractMentionIDs(message.content, allMentionTargets).toSet()
    }
    val topMentions = remember(message.mentions, inlineMentionIds) {
        message.mentions.filterNot { it in inlineMentionIds }.distinct()
    }
    if (topMentions.isEmpty()) return
    val otherMembers = remember(room?.members, message.senderId) {
        room?.members.orEmpty().filter { it != message.senderId && it != "system" && it != "platform" }
    }
    val isAllMembers = otherMembers.size >= 3 && otherMembers.all { it in topMentions }

    if (topMentions.size == 1 && !isAllMembers) {
        MentionPill(store, topMentions[0])
        return
    }

    if (!expansion.showMentions) {
        val firstName = store.name(topMentions[0])
        val label = if (isAllMembers) "@全体成员（${topMentions.size} 人）" else "@$firstName 等 ${topMentions.size} 人"
        Surface(
            shape = CircleShape,
            color = palette.surface.copy(alpha = 0.85f),
            border = BorderStroke(0.6.dp, palette.bubbleStroke),
            modifier = Modifier.clip(CircleShape).clickable { expansion.showMentions = true },
        ) {
            Row(
                Modifier.padding(start = 5.dp, end = 9.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy((-5).dp)) {
                    topMentions.take(3).forEach { id ->
                        MentionMiniAvatar(store, id)
                    }
                }
                Text(
                    label,
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Text(
                    "▾",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary.copy(alpha = 0.75f),
                )
            }
        }
    } else {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            topMentions.forEach { id ->
                MentionPill(store, id)
            }
            Surface(
                shape = RoundedCornerShape(8.dp),
                color = palette.surface.copy(alpha = 0.85f),
                border = BorderStroke(0.6.dp, palette.bubbleStroke),
                modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { expansion.showMentions = false },
            ) {
                Text(
                    "收起 ▴",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
private fun MessageBubble(
    store: SummonStore, message: SummonMessage, saved: Boolean, allMentionTargets: List<SummonMentionParser.Target>,
    actions: MessageActions, expansion: MessageExpansion,
) {
    val palette = LocalSummonPalette.current
    val bubbleShape = RoundedCornerShape(
        topStart = 20.dp,
        topEnd = 20.dp,
        bottomStart = if (message.isOwn) 20.dp else 6.dp,
        bottomEnd = if (message.isOwn) 6.dp else 20.dp,
    )
    val openLink = rememberSummonLinkOpener(store) { actions.error = it }
    Surface(
        shape = bubbleShape,
        color = if (message.isOwn) palette.userBubble else palette.botBubble,
        border = if (message.isOwn) null else BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.clip(bubbleShape).combinedClickable(
            onClick = {},
            onLongClick = { if (saved) actions.menu = true },
        ),
    ) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (message.content.isNotEmpty()) {
                MarkdownMessageContent(
                    text = message.content,
                    color = if (message.isOwn) palette.userBubbleText else MaterialTheme.colorScheme.onSurface,
                    linkColor = if (message.isOwn) palette.userBubbleText else MaterialTheme.colorScheme.primary,
                    isOwn = message.isOwn,
                    mentionTargets = allMentionTargets,
                    onOpenLink = openLink,
                )
            }
            TechnicalDetails(message, expansion, openLink)
            if (message.acks.isNotEmpty()) Acknowledgments(store, message)
        }
    }
}

@Composable
private fun TechnicalDetails(
    message: SummonMessage,
    expansion: MessageExpansion,
    onOpenLink: (String, String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    message.trimmedDetails?.let { detailText ->
        if (message.content.isNotEmpty()) {
            HorizontalDivider(thickness = 0.6.dp, color = palette.hairline)
        }
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                if (expansion.showDetails) "▾ 收起技术明细" else "▸ 展开技术明细",
                style = MaterialTheme.typography.labelSmall,
                color = palette.textSecondary,
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { expansion.showDetails = !expansion.showDetails }
                    .padding(vertical = 2.dp),
            )
            if (expansion.showDetails) {
                MarkdownMessageContent(
                    text = detailText,
                    color = palette.textSecondary,
                    linkColor = MaterialTheme.colorScheme.primary,
                    isOwn = false,
                    baseStyle = MaterialTheme.typography.bodySmall,
                    onOpenLink = onOpenLink,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Acknowledgments(store: SummonStore, message: SummonMessage) {
    val palette = LocalSummonPalette.current
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        message.acks.forEach { ack ->
            Surface(
                shape = CircleShape,
                color = palette.surface.copy(alpha = 0.85f),
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
            ) {
                Row(
                    Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(11.dp))
                    Text(
                        ack.label,
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = palette.ok,
                    )
                    Text(
                        store.name(ack.botId),
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun HandoffDetails(store: SummonStore, attachedHandoffs: List<SummonTaskHandoff>, expansion: MessageExpansion) {
    val palette = LocalSummonPalette.current
    if (attachedHandoffs.isNotEmpty()) {
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = palette.surface,
            border = BorderStroke(0.6.dp, palette.bubbleStroke),
        ) {
            Column(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    (if (expansion.showHandoffs) "▾ 收起" else "▸ 查看") + "协作过程（${attachedHandoffs.size} 条内部交接）",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable { expansion.showHandoffs = !expansion.showHandoffs }
                        .padding(vertical = 2.dp),
                )
                if (expansion.showHandoffs) {
                    val openLink = rememberSummonLinkOpener(store)
                    attachedHandoffs.forEach { handoff ->
                        Column(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .background(palette.surfaceElevated)
                                .padding(8.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                handoff.senderName?.takeIf { it.isNotBlank() } ?: store.name(handoff.senderId),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = palette.textSecondary,
                            )
                            MarkdownMessageContent(
                                text = handoff.details,
                                color = MaterialTheme.colorScheme.onSurface,
                                linkColor = MaterialTheme.colorScheme.primary,
                                isOwn = false,
                                baseStyle = MaterialTheme.typography.bodySmall,
                                onOpenLink = openLink,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MessageFiles(store: SummonStore, message: SummonMessage, actions: MessageActions) {
    val palette = LocalSummonPalette.current
    val mediaItems = remember(message.id, message.attachments, message.references) {
        extractChatMediaItems(message)
    }
    val fileAttachments = remember(message.id, message.attachments) {
        message.attachments.filter { !it.isImage || it.resolvedPreviewPath == null }
    }
    val nonImageRefs = remember(message.id, message.references) {
        message.references.filterNot { ref ->
            ref.kind == "workspace_file" && !ref.filePath.isNullOrBlank() && SummonAttachment.isImageFileName(ref.filePath) && ref.path != null
        }
    }
    if (mediaItems.isNotEmpty()) {
        ChatMediaGallery(store, mediaItems)
    }
    fileAttachments.forEach { AttachmentRow(store, it) }
    nonImageRefs.forEach { item ->
        Surface(
            shape = CircleShape,
            color = palette.surface,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.clip(CircleShape).clickable { actions.reference = item },
        ) {
            Row(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Filled.Link, null, tint = palette.textSecondary, modifier = Modifier.size(14.dp))
                Text(store.label(item), style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

@Composable
private fun MessageDelivery(
    store: SummonStore, roomID: String, pending: SummonPendingMessage?, scope: CoroutineScope, actions: MessageActions,
) {
    val palette = LocalSummonPalette.current
    if (pending != null && pending.status != "sent") {
        if (pending.status == "sending" || pending.status == "queued") {
            LinearProgressIndicator(
                modifier = Modifier
                    .padding(top = 2.dp)
                    .width(76.dp)
                    .height(3.dp)
                    .clip(CircleShape),
                color = palette.textSecondary.copy(alpha = 0.72f),
                trackColor = palette.textSecondary.copy(alpha = 0.18f),
            )
        } else {
            Text(pending.error ?: "保存状态待确认", color = palette.warn, style = MaterialTheme.typography.labelSmall)
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (pending.status == "rejected") {
                    TextButton(onClick = {
                        try { store.restoreRejectedMessage(pending) }
                        catch (failure: Exception) { actions.error = failure.localizedMessage }
                    }) { Text("转回草稿") }
                } else {
                    TextButton(
                        enabled = store.protocolReady && roomID !in store.sendingRoomIDs,
                        onClick = { scope.launch { store.retryMessage(pending.clientID) } },
                    ) { Text("查询并重试") }
                }
                TextButton(onClick = { store.discardPendingMessage(pending) }) {
                    Text("取消", color = palette.textSecondary)
                }
            }
        }
    }
    actions.error?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
}

@Composable
private fun MessageMenu(
    store: SummonStore, room: SummonRoom?, message: SummonMessage, ref: SummonReference,
    context: Context, scope: CoroutineScope, clipboard: ClipboardManager, actions: MessageActions, onReply: () -> Unit,
) {
    DropdownMenu(actions.menu, { actions.menu = false }) {
        if (room != null && !room.isArchived) DropdownMenuItem(text = { Text("回复") }, onClick = { actions.menu = false; onReply() })
        if (room != null && !room.isArchived && store.protocolReady) {
            val pinned = ref in room.pins
            DropdownMenuItem(text = { Text(if (pinned) "取消置顶" else "置顶") }, onClick = {
                actions.menu = false
                scope.launch {
                    try { store.setPin(ref, room, pinned); actions.error = null }
                    catch (failure: Exception) { actions.error = failure.localizedMessage }
                }
            })
        }
        if (message.content.isNotEmpty()) {
            DropdownMenuItem(text = { Text("复制") }, onClick = { actions.menu = false; clipboard.setText(AnnotatedString(message.content)) })
            DropdownMenuItem(text = { Text("分享") }, onClick = { actions.menu = false; shareText(context, message.content) })
        }
    }
}
