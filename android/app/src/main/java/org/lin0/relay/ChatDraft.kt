package org.lin0.relay

import android.net.Uri
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

internal data class ChatDraft(
    val text: String,
    val attachments: List<SummonAttachment>,
    val mentions: List<String>,
    val references: List<SummonReference>,
    val replyID: String?,
    val draftTaskId: String?,
    val draftTaskTitle: String?,
    val composerAccent: Color,
)

@Composable
internal fun ChatRoomContext.readDraft(): ChatDraft {
    val composerAccent = remember(directBot, roomBots) {
        val bot = directBot ?: roomBots.firstOrNull()
        summonColor(bot?.resolvedAvatar?.color ?: SummonAvatar().color)
    }
    val text = store.draft(roomID)
    val attachments = store.draftAttachments[roomID].orEmpty()
    val mentions = store.draftMentions[roomID].orEmpty()
    val references = store.draftReferences[roomID].orEmpty()
    val replyID = store.draftReplies[roomID]
    val draftTaskId = store.draftTaskIds[roomID]
    val draftTaskTitle = store.draftTaskTitles[roomID]
    return ChatDraft(text, attachments, mentions, references, replyID, draftTaskId, draftTaskTitle, composerAccent)
}

internal data class MentionEditor(
    val field: MutableState<TextFieldValue>,
    val roomMentionTargets: List<SummonMentionParser.Target>,
    val activeMentionQuery: SummonMentionParser.ActiveQuery?,
    val mentionCandidates: List<SummonBot>,
    val mentionVisualTransformation: VisualTransformation,
)

@Composable
internal fun ChatRoomContext.rememberMentionEditor(text: String): MentionEditor {
    val field = remember(roomID) { mutableStateOf(TextFieldValue(text, TextRange(text.length))) }
    var fieldValue by field
    LaunchedEffect(text) {
        if (fieldValue.text != text) {
            fieldValue = TextFieldValue(text, TextRange(text.length))
        }
    }
    val roomMentionTargets = remember(roomBots) {
        roomBots.map { SummonMentionParser.Target(it.id, it.name, it.resolvedAvatar.color) }
    }
    val activeMentionQuery = remember(fieldValue.text, fieldValue.selection, roomMentionTargets) {
        if (fieldValue.selection.collapsed && roomMentionTargets.isNotEmpty()) {
            SummonMentionParser.detectQuery(fieldValue.text, fieldValue.selection.start)
        } else null
    }
    val mentionCandidates = remember(activeMentionQuery, roomBots) {
        val query = activeMentionQuery ?: return@remember emptyList()
        val q = query.query.trim().lowercase()
        roomBots.filter { bot ->
            q.isEmpty() ||
                bot.name.lowercase().contains(q) ||
                bot.roleId.orEmpty().lowercase().contains(q) ||
                bot.id.lowercase().contains(q)
        }
    }
    val mentionVisualTransformation = remember(roomMentionTargets) {
        VisualTransformation { annotated ->
            val raw = annotated.text
            val matches = SummonMentionParser.findMatches(raw, roomMentionTargets)
            if (matches.isEmpty()) return@VisualTransformation TransformedText(annotated, OffsetMapping.Identity)
            val styled = buildAnnotatedString {
                append(raw)
                for (m in matches) {
                    addStyle(
                        SpanStyle(color = summonColor(m.colorHex), fontWeight = FontWeight.SemiBold),
                        start = m.start,
                        end = m.end,
                    )
                }
            }
            TransformedText(styled, OffsetMapping.Identity)
        }
    }
    return MentionEditor(field, roomMentionTargets, activeMentionQuery, mentionCandidates, mentionVisualTransformation)
}

@Composable
internal fun ChatRoomContext.MentionOptions(editor: MentionEditor) {
    val activeMentionQuery = editor.activeMentionQuery
    val mentionCandidates = editor.mentionCandidates
    var fieldValue by editor.field
    if (activeMentionQuery != null && mentionCandidates.isNotEmpty() && room?.isArchived != true && room?.members?.contains("user") != false) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.glassPill,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            shadowElevation = 6.dp,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 4.dp),
        ) {
            Column(
                Modifier
                    .heightIn(max = 210.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(6.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                mentionCandidates.forEach { bot ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .clickable {
                                val q = activeMentionQuery
                                val raw = fieldValue.text
                                val start = q.start.coerceIn(0, raw.length)
                                val end = q.end.coerceIn(start, raw.length)
                                val insertion = "@${bot.name} "
                                val updated = raw.substring(0, start) + insertion + raw.substring(end).removePrefix(" ")
                                val nextCaret = start + insertion.length
                                fieldValue = TextFieldValue(updated, TextRange(nextCaret))
                                store.setDraft(updated, roomID)
                            }
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        MemberAvatar(bot, 28.dp, animated = false)
                        Text(
                            bot.name,
                            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = summonColor(bot.resolvedAvatar.color),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        val roleTag = bot.roleId?.takeIf { it.isNotBlank() && it != "custom" }
                        if (roleTag != null) {
                            Text(
                                if (roleTag == "eggbot") "群助手" else roleTag,
                                style = MaterialTheme.typography.labelSmall,
                                color = palette.textSecondary,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

internal data class AttachmentPickers(val launchImagePicker: () -> Unit, val launchFiles: () -> Unit)

@Composable
internal fun ChatRoomContext.rememberPickers(): AttachmentPickers {
    fun stage(uris: List<Uri>) {
        if (ui.staging || uris.isEmpty()) return
        ui.staging = true
        ui.localError = null
        val settings = store.settings
        scope.launch {
            try {
                for (uri in uris) {
                    val current = store.draftAttachments[roomID].orEmpty()
                    if (current.size >= 8) { ui.localError = "每条消息最多添加 8 个附件。"; break }
                    val file = store.stageAttachment(uri)
                    if (settings.baseURL != store.settings.baseURL || settings.activeNodeID != store.activeNodeID) {
                        store.discardStagedAttachment(file)
                        break
                    }
                    store.setDraftAttachments(store.draftAttachments[roomID].orEmpty() + file, roomID)
                }
            } catch (error: kotlinx.coroutines.CancellationException) { throw error }
            catch (error: Exception) { ui.localError = error.localizedMessage }
            finally { ui.staging = false }
        }
    }

    val galleryPhotos = androidx.activity.compose.rememberLauncherForActivityResult(
        ActivityResultContracts.GetMultipleContents(),
        ::stage,
    )
    val files = androidx.activity.compose.rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments(), ::stage)
    fun launchImagePicker() {
        runCatching { galleryPhotos.launch("image/*") }
            .onFailure {
                runCatching { files.launch(arrayOf("image/*")) }
                    .onFailure { err -> ui.localError = err.localizedMessage ?: "无法打开相册" }
            }
    }
    return AttachmentPickers(::launchImagePicker) {
        runCatching { files.launch(arrayOf("*/*")) }
            .onFailure { err -> ui.localError = err.localizedMessage ?: "无法打开文件选择器" }
    }
}
