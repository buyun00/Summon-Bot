package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal sealed interface AndroidMessageSegment {
    data class Plain(val text: String) : AndroidMessageSegment
    data class Code(val language: String, val code: String) : AndroidMessageSegment
}

internal fun parseMessageSegments(source: String): List<AndroidMessageSegment> {
    val lines = source.split('\n')
    val segments = mutableListOf<AndroidMessageSegment>()
    val textBuf = mutableListOf<String>()
    val codeBuf = mutableListOf<String>()
    var inCode = false
    var language = ""
    fun flushText() {
        val joined = textBuf.joinToString("\n").trim()
        if (joined.isNotEmpty()) segments += AndroidMessageSegment.Plain(joined)
        textBuf.clear()
    }
    for (line in lines) {
        val trimmed = line.trim()
        if (trimmed.startsWith("```")) {
            if (inCode) {
                segments += AndroidMessageSegment.Code(language, codeBuf.joinToString("\n"))
                codeBuf.clear(); language = ""; inCode = false
            } else {
                flushText()
                language = trimmed.removePrefix("```").trim()
                inCode = true
            }
        } else if (inCode) {
            codeBuf += line
        } else {
            textBuf += line
        }
    }
    if (inCode) segments += AndroidMessageSegment.Code(language, codeBuf.joinToString("\n")) else flushText()
    return segments.ifEmpty { listOf(AndroidMessageSegment.Plain(source)) }
}

private val messageLinkRegex = Regex("""\[([^\]\n]{1,200})]\(([^)\s]{1,2048})\)|(https?://[^\s<>"'()]+|/api/(?:files|attachments|workspaces|games)/[^\s<>"'()]+)""")

@Composable
internal fun LinkedPlainText(
    text: String,
    color: Color,
    linkColor: Color,
    isOwn: Boolean = false,
    mentionTargets: List<SummonMentionParser.Target> = emptyList(),
    onOpenLink: (String, String) -> Unit,
) {
    val annotated = remember(text, linkColor, isOwn, mentionTargets) {
        buildAnnotatedString {
            fun appendWithMentions(chunk: String) {
                if (mentionTargets.isEmpty() || (!chunk.contains('@') && !chunk.contains('＠'))) {
                    append(chunk)
                    return
                }
                val matches = SummonMentionParser.findMatches(chunk, mentionTargets)
                if (matches.isEmpty()) {
                    append(chunk)
                    return
                }
                var cursor = 0
                for (m in matches) {
                    if (m.start > cursor) append(chunk.substring(cursor, m.start))
                    val style = if (isOwn) {
                        SpanStyle(
                            color = Color.White,
                            background = Color.White.copy(alpha = 0.18f),
                            fontWeight = FontWeight.SemiBold,
                        )
                    } else {
                        SpanStyle(
                            color = summonColor(m.colorHex),
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                    withStyle(style) { append(chunk.substring(m.start, m.end)) }
                    cursor = m.end
                }
                if (cursor < chunk.length) append(chunk.substring(cursor))
            }
            var last = 0
            for (match in messageLinkRegex.findAll(text)) {
                if (match.range.first > last) appendWithMentions(text.substring(last, match.range.first))
                val mdLabel = match.groupValues[1]
                val mdUrl = match.groupValues[2]
                val bareUrl = match.groupValues[3]
                var rawUrl = if (mdLabel.isNotEmpty()) mdUrl else bareUrl
                var trailing = ""
                if (mdLabel.isEmpty()) {
                    val trimmed = rawUrl.trimEnd('.', ',', ';', ':', '!', '?', '。', '，', '；', '：', '！', '？', ')', '）', '】', '》')
                    trailing = rawUrl.substring(trimmed.length)
                    rawUrl = trimmed
                }
                val safe = rawUrl.startsWith("https://") || rawUrl.startsWith("http://") ||
                    rawUrl.startsWith("/api/files/") || rawUrl.startsWith("/api/attachments/") ||
                    rawUrl.startsWith("/api/workspaces/") || rawUrl.startsWith("/api/games/")
                if (safe && rawUrl.isNotEmpty()) {
                    val label = mdLabel.ifEmpty { rawUrl }
                    val targetUrl = rawUrl
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "link",
                            styles = TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
                            linkInteractionListener = { onOpenLink(targetUrl, label) },
                        ),
                    ) { append(label) }
                    if (trailing.isNotEmpty()) appendWithMentions(trailing)
                } else {
                    appendWithMentions(match.value)
                }
                last = match.range.last + 1
            }
            if (last < text.length) appendWithMentions(text.substring(last))
        }
    }
    Text(annotated, color = color)
}

@Composable
internal fun CodeBlockCard(language: String, code: String) {
    val palette = LocalSummonPalette.current
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()
    var copied by remember(code) { mutableStateOf(false) }

    Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.codeBg,
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    if (language.isBlank()) "代码" else language.uppercase(),
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.textSecondary,
                )
                Row(
                    Modifier.clip(RoundedCornerShape(8.dp)).clickable {
                        clipboard.setText(AnnotatedString(code))
                        copied = true
                        scope.launch { delay(1400); copied = false }
                    }.padding(horizontal = 6.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        if (copied) Icons.Filled.Check else Icons.Filled.ContentCopy,
                        "复制代码",
                        tint = if (copied) palette.ok else palette.textSecondary,
                        modifier = Modifier.size(13.dp),
                    )
                    Text(
                        if (copied) "已复制" else "复制",
                        fontSize = 11.sp,
                        color = if (copied) palette.ok else palette.textSecondary,
                    )
                }
            }
            HorizontalDivider(thickness = 0.6.dp, color = palette.hairline)
            Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(12.dp)) {
                Text(
                    code,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 13.sp,
                    lineHeight = 20.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}
