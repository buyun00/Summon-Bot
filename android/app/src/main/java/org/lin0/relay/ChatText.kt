package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun rememberSummonLinkOpener(
    store: SummonStore,
    onError: (String?) -> Unit = {},
): (String, String) -> Unit {
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    return remember(store, context, uriHandler, scope) {
        { targetUrl: String, label: String ->
            if (targetUrl.startsWith("http://", ignoreCase = true) || targetUrl.startsWith("https://", ignoreCase = true)) {
                runCatching { uriHandler.openUri(targetUrl) }
                    .onFailure { onError(it.localizedMessage) }
            } else if (targetUrl.startsWith("/api/")) {
                scope.launch {
                    try {
                        val fileName = label.substringAfterLast('/').ifBlank { "file" }
                        val downloaded = store.downloadRelativePath(targetUrl, fileName)
                        shareFile(context, downloaded, "application/octet-stream")
                    } catch (failure: Exception) {
                        onError(failure.localizedMessage)
                    }
                }
            }
        }
    }
}

@Composable
internal fun MarkdownMessageContent(
    text: String,
    color: Color,
    linkColor: Color,
    isOwn: Boolean = false,
    baseStyle: TextStyle = MaterialTheme.typography.bodyMedium,
    mentionTargets: List<SummonMentionParser.Target> = emptyList(),
    onOpenLink: (String, String) -> Unit,
) {
    val blocks = remember(text) {
        SummonMarkdown.parseBlocks(text).ifEmpty { listOf(MarkdownBlock.Paragraph(text)) }
    }
    MarkdownBlocksColumn(
        blocks = blocks,
        color = color,
        linkColor = linkColor,
        isOwn = isOwn,
        baseStyle = baseStyle,
        mentionTargets = mentionTargets,
        listDepth = 0,
        onOpenLink = onOpenLink,
    )
}

@Composable
private fun MarkdownBlocksColumn(
    blocks: List<MarkdownBlock>,
    color: Color,
    linkColor: Color,
    isOwn: Boolean,
    baseStyle: TextStyle,
    mentionTargets: List<SummonMentionParser.Target>,
    listDepth: Int,
    onOpenLink: (String, String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val secondaryColor = if (isOwn) color.copy(alpha = 0.74f) else palette.textSecondary
    val hairlineColor = if (isOwn) Color.White.copy(alpha = 0.18f) else palette.hairline

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.Paragraph -> {
                    MarkdownInlineText(
                        text = block.text,
                        color = color,
                        linkColor = linkColor,
                        isOwn = isOwn,
                        style = baseStyle,
                        mentionTargets = mentionTargets,
                        onOpenLink = onOpenLink,
                    )
                }

                is MarkdownBlock.Heading -> {
                    val headingStyle = headingTextStyle(block.level, baseStyle)
                    val headingColor = if (block.level >= 5) secondaryColor else color
                    Column(
                        Modifier.padding(top = if (block.level <= 2) 4.dp else 2.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        MarkdownInlineText(
                            text = block.text,
                            color = headingColor,
                            linkColor = linkColor,
                            isOwn = isOwn,
                            style = headingStyle,
                            mentionTargets = mentionTargets,
                            onOpenLink = onOpenLink,
                        )
                        if (block.level <= 2) {
                            HorizontalDivider(thickness = 0.7.dp, color = hairlineColor)
                        }
                    }
                }

                is MarkdownBlock.Code -> {
                    CodeBlockCard(block.language, block.code)
                }

                is MarkdownBlock.Blockquote -> {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(if (isOwn) Color.White.copy(alpha = 0.08f) else palette.quoteBg)
                            .height(IntrinsicSize.Min)
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Box(
                            Modifier
                                .width(3.dp)
                                .fillMaxHeight()
                                .clip(RoundedCornerShape(2.dp))
                                .background(if (isOwn) Color.White.copy(alpha = 0.45f) else palette.textSecondary.copy(alpha = 0.5f)),
                        )
                        Box(Modifier.weight(1f)) {
                            MarkdownBlocksColumn(
                                blocks = block.blocks,
                                color = color.copy(alpha = 0.90f),
                                linkColor = linkColor,
                                isOwn = isOwn,
                                baseStyle = baseStyle,
                                mentionTargets = mentionTargets,
                                listDepth = listDepth,
                                onOpenLink = onOpenLink,
                            )
                        }
                    }
                }

                is MarkdownBlock.ListBlock -> {
                    Column(
                        modifier = Modifier.padding(start = if (listDepth > 0) 6.dp else 0.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        block.items.forEachIndexed { idx, item ->
                            Row(
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(7.dp),
                            ) {
                                ListItemMarker(
                                    ordered = block.ordered,
                                    number = block.start + idx,
                                    taskChecked = item.taskChecked,
                                    depth = listDepth,
                                    markerColor = secondaryColor,
                                    okColor = palette.ok,
                                    style = baseStyle,
                                )
                                Box(Modifier.weight(1f, fill = false)) {
                                    if (item.blocks != null) {
                                        MarkdownBlocksColumn(
                                            blocks = item.blocks,
                                            color = color,
                                            linkColor = linkColor,
                                            isOwn = isOwn,
                                            baseStyle = baseStyle,
                                            mentionTargets = mentionTargets,
                                            listDepth = listDepth + 1,
                                            onOpenLink = onOpenLink,
                                        )
                                    } else {
                                        MarkdownInlineText(
                                            text = item.inline.orEmpty(),
                                            color = color,
                                            linkColor = linkColor,
                                            isOwn = isOwn,
                                            style = baseStyle,
                                            mentionTargets = mentionTargets,
                                            onOpenLink = onOpenLink,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                is MarkdownBlock.Table -> {
                    MarkdownTableCard(
                        table = block,
                        color = color,
                        linkColor = linkColor,
                        isOwn = isOwn,
                        mentionTargets = mentionTargets,
                        onOpenLink = onOpenLink,
                    )
                }

                MarkdownBlock.ThematicBreak -> {
                    HorizontalDivider(
                        thickness = 0.8.dp,
                        color = hairlineColor,
                        modifier = Modifier.padding(vertical = 3.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun ListItemMarker(
    ordered: Boolean,
    number: Int,
    taskChecked: Boolean?,
    depth: Int,
    markerColor: Color,
    okColor: Color,
    style: TextStyle,
) {
    when {
        taskChecked != null -> {
            Box(
                modifier = Modifier
                    .padding(top = 4.dp)
                    .size(16.dp)
                    .clip(RoundedCornerShape(4.dp))
                    .background(if (taskChecked) okColor else Color.Transparent)
                    .border(
                        width = 1.4.dp,
                        color = if (taskChecked) okColor else markerColor.copy(alpha = 0.7f),
                        shape = RoundedCornerShape(4.dp),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                if (taskChecked) {
                    Icon(Icons.Filled.Check, null, tint = Color.White, modifier = Modifier.size(11.dp))
                }
            }
        }
        ordered -> {
            Text(
                "$number.",
                style = style,
                color = markerColor,
                modifier = Modifier.widthIn(min = 20.dp),
                textAlign = TextAlign.End,
            )
        }
        else -> {
            val bullet = when (depth) {
                0 -> "•"
                1 -> "◦"
                else -> "▪"
            }
            Text(
                bullet,
                style = style,
                color = markerColor,
                modifier = Modifier.width(14.dp),
                textAlign = TextAlign.Center,
            )
        }
    }
}

private fun headingTextStyle(level: Int, base: TextStyle): TextStyle {
    val baseSize = if (base.fontSize.isSp) base.fontSize.value else 16f
    val (scale, weight) = when (level) {
        1 -> 1.24f to FontWeight.Bold
        2 -> 1.14f to FontWeight.SemiBold
        3 -> 1.06f to FontWeight.SemiBold
        4 -> 1.0f to FontWeight.SemiBold
        else -> 0.94f to FontWeight.SemiBold
    }
    val size = (baseSize * scale).sp
    return base.copy(
        fontSize = size,
        lineHeight = (baseSize * scale * 1.38f).sp,
        fontWeight = weight,
    )
}

private fun estimateCellWidthUnits(text: String): Int {
    val plain = SummonMarkdown.stripInline(text).trim()
    var units = 0
    for (ch in plain) {
        units += if (ch.code > 0x7F) 2 else 1
    }
    return units
}

private fun computeColumnWidths(table: MarkdownBlock.Table): List<Dp> {
    val colCount = table.headers.size
    return List(colCount) { col ->
        var maxUnits = estimateCellWidthUnits(table.headers[col])
        for (row in table.rows) {
            if (col < row.size) {
                maxUnits = maxOf(maxUnits, estimateCellWidthUnits(row[col]))
            }
        }
        val estimatedDp = (maxUnits * 7.8f + 24f).coerceIn(88f, 224f)
        estimatedDp.dp
    }
}

@Composable
private fun MarkdownTableCard(
    table: MarkdownBlock.Table,
    color: Color,
    linkColor: Color,
    isOwn: Boolean,
    mentionTargets: List<SummonMentionParser.Target>,
    onOpenLink: (String, String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val borderColor = if (isOwn) Color.White.copy(alpha = 0.18f) else palette.bubbleStroke
    val headerBg = if (isOwn) Color.White.copy(alpha = 0.10f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.055f)
    val stripeBg = if (isOwn) Color.White.copy(alpha = 0.04f) else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.025f)
    val cardBg = if (isOwn) Color.White.copy(alpha = 0.05f) else palette.surfaceElevated.copy(alpha = 0.58f)
    val colWidths = remember(table) { computeColumnWidths(table) }
    val totalTableWidth = remember(colWidths) {
        val dividerSum = 0.6.dp * (colWidths.size - 1).coerceAtLeast(0)
        colWidths.fold(0.dp) { acc, w -> acc + w } + dividerSum
    }
    val cellBaseStyle = MaterialTheme.typography.bodySmall

    Surface(
        shape = RoundedCornerShape(11.dp),
        color = cardBg,
        border = BorderStroke(0.7.dp, borderColor),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(Modifier.horizontalScroll(rememberScrollState())) {
            Column(Modifier.width(totalTableWidth)) {
                // Header row
                Row(
                    Modifier
                        .background(headerBg)
                        .height(IntrinsicSize.Min),
                ) {
                    table.headers.forEachIndexed { col, cell ->
                        val align = table.alignments.getOrElse(col) { MarkdownColumnAlignment.Start }
                        Box(
                            Modifier
                                .width(colWidths[col])
                                .padding(horizontal = 10.dp, vertical = 7.dp),
                            contentAlignment = when (align) {
                                MarkdownColumnAlignment.Start -> Alignment.TopStart
                                MarkdownColumnAlignment.Center -> Alignment.TopCenter
                                MarkdownColumnAlignment.End -> Alignment.TopEnd
                            },
                        ) {
                            MarkdownInlineText(
                                text = cell,
                                color = color,
                                linkColor = linkColor,
                                isOwn = isOwn,
                                style = cellBaseStyle.copy(
                                    fontWeight = FontWeight.SemiBold,
                                    textAlign = when (align) {
                                        MarkdownColumnAlignment.Start -> TextAlign.Start
                                        MarkdownColumnAlignment.Center -> TextAlign.Center
                                        MarkdownColumnAlignment.End -> TextAlign.End
                                    },
                                ),
                                mentionTargets = mentionTargets,
                                onOpenLink = onOpenLink,
                            )
                        }
                        if (col < table.headers.lastIndex) {
                            Box(Modifier.width(0.6.dp).fillMaxHeight().background(borderColor))
                        }
                    }
                }

                // Body rows
                table.rows.forEachIndexed { rowIdx, row ->
                    HorizontalDivider(thickness = 0.6.dp, color = borderColor)
                    Row(
                        Modifier
                            .background(if (rowIdx % 2 == 1) stripeBg else Color.Transparent)
                            .height(IntrinsicSize.Min),
                    ) {
                        row.forEachIndexed { col, cell ->
                            val align = table.alignments.getOrElse(col) { MarkdownColumnAlignment.Start }
                            val width = colWidths.getOrElse(col) { 120.dp }
                            Box(
                                Modifier
                                    .width(width)
                                    .padding(horizontal = 10.dp, vertical = 7.dp),
                                contentAlignment = when (align) {
                                    MarkdownColumnAlignment.Start -> Alignment.TopStart
                                    MarkdownColumnAlignment.Center -> Alignment.TopCenter
                                    MarkdownColumnAlignment.End -> Alignment.TopEnd
                                },
                            ) {
                                MarkdownInlineText(
                                    text = cell,
                                    color = color,
                                    linkColor = linkColor,
                                    isOwn = isOwn,
                                    style = cellBaseStyle.copy(
                                        textAlign = when (align) {
                                            MarkdownColumnAlignment.Start -> TextAlign.Start
                                            MarkdownColumnAlignment.Center -> TextAlign.Center
                                            MarkdownColumnAlignment.End -> TextAlign.End
                                        },
                                    ),
                                    mentionTargets = mentionTargets,
                                    onOpenLink = onOpenLink,
                                )
                            }
                            if (col < row.lastIndex) {
                                Box(Modifier.width(0.6.dp).fillMaxHeight().background(borderColor))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun MarkdownInlineText(
    text: String,
    color: Color,
    linkColor: Color,
    isOwn: Boolean = false,
    style: TextStyle = MaterialTheme.typography.bodyMedium,
    mentionTargets: List<SummonMentionParser.Target> = emptyList(),
    onOpenLink: (String, String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val inlineCodeBg = if (isOwn) Color.White.copy(alpha = 0.14f) else palette.codeBg
    val annotated = remember(text, linkColor, isOwn, inlineCodeBg, mentionTargets) {
        buildAnnotatedString {
            appendInlineMarkdown(
                text = text,
                isOwn = isOwn,
                inLink = false,
                linkColor = linkColor,
                inlineCodeBg = inlineCodeBg,
                mentionTargets = mentionTargets,
                onOpenLink = onOpenLink,
            )
        }
    }
    Text(annotated, color = color, style = style)
}

private fun AnnotatedString.Builder.appendPlainWithMentions(
    chunk: String,
    isOwn: Boolean,
    inLink: Boolean,
    mentionTargets: List<SummonMentionParser.Target>,
) {
    if (inLink || mentionTargets.isEmpty() || (!chunk.contains('@') && !chunk.contains('＠'))) {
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
        val span = if (isOwn) {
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
        withStyle(span) { append(chunk.substring(m.start, m.end)) }
        cursor = m.end
    }
    if (cursor < chunk.length) append(chunk.substring(cursor))
}

private fun AnnotatedString.Builder.appendInlineMarkdown(
    text: String,
    isOwn: Boolean,
    inLink: Boolean,
    linkColor: Color,
    inlineCodeBg: Color,
    mentionTargets: List<SummonMentionParser.Target>,
    onOpenLink: (String, String) -> Unit,
) {
    val n = text.length
    val buffer = StringBuilder()
    var i = 0

    fun flushBuffer() {
        if (buffer.isNotEmpty()) {
            appendPlainWithMentions(buffer.toString(), isOwn, inLink, mentionTargets)
            buffer.setLength(0)
        }
    }

    while (i < n) {
        val ch = text[i]

        if (ch == '\\' && i + 1 < n && SummonMarkdown.isEscapablePunct(text[i + 1])) {
            buffer.append(text[i + 1])
            i += 2
            continue
        }

        if (ch == '`') {
            var run = 1
            while (i + run < n && text[i + run] == '`') run++
            val close = SummonMarkdown.findClosingBackticks(text, i + run, run)
            if (close != -1) {
                flushBuffer()
                var code = text.substring(i + run, close)
                if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.isNotBlank()) {
                    code = code.substring(1, code.length - 1)
                }
                withStyle(
                    SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        background = inlineCodeBg,
                    ),
                ) {
                    append(" $code ")
                }
                i = close + run
                continue
            }
            buffer.append("`".repeat(run))
            i += run
            continue
        }

        if (!inLink && ch == '!' && i + 1 < n && text[i + 1] == '[') {
            val closeBracket = SummonMarkdown.findMatchingBracket(text, i + 1)
            if (closeBracket != -1 && closeBracket + 1 < n && text[closeBracket + 1] == '(') {
                val dest = SummonMarkdown.parseLinkDestination(text, closeBracket + 1)
                if (dest != null && SummonMarkdown.isSafeLink(dest.url)) {
                    flushBuffer()
                    val alt = text.substring(i + 2, closeBracket).trim().ifEmpty { "查看图片" }
                    val targetUrl = dest.url
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "link",
                            styles = TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
                            linkInteractionListener = { onOpenLink(targetUrl, alt) },
                        ),
                    ) { append(alt) }
                    i = dest.endIdx + 1
                    continue
                }
            }
        }

        if (!inLink && ch == '[') {
            val closeBracket = SummonMarkdown.findMatchingBracket(text, i)
            if (closeBracket != -1 && closeBracket + 1 < n && text[closeBracket + 1] == '(') {
                val dest = SummonMarkdown.parseLinkDestination(text, closeBracket + 1)
                if (dest != null && SummonMarkdown.isSafeLink(dest.url)) {
                    flushBuffer()
                    val label = text.substring(i + 1, closeBracket).ifEmpty { dest.url }
                    val targetUrl = dest.url
                    val plainLabel = SummonMarkdown.stripInline(label).ifEmpty { targetUrl }
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "link",
                            styles = TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
                            linkInteractionListener = { onOpenLink(targetUrl, plainLabel) },
                        ),
                    ) {
                        appendInlineMarkdown(
                            text = label,
                            isOwn = isOwn,
                            inLink = true,
                            linkColor = linkColor,
                            inlineCodeBg = inlineCodeBg,
                            mentionTargets = mentionTargets,
                            onOpenLink = onOpenLink,
                        )
                    }
                    i = dest.endIdx + 1
                    continue
                }
            }
        }

        if (!inLink && ch == '<') {
            val closeAngle = text.indexOf('>', i + 1)
            if (closeAngle != -1 && closeAngle - i <= 2050) {
                val candidate = text.substring(i + 1, closeAngle)
                if ((candidate.startsWith("https://", ignoreCase = true) || candidate.startsWith("http://", ignoreCase = true)) &&
                    SummonMarkdown.isSafeLink(candidate)
                ) {
                    flushBuffer()
                    withLink(
                        LinkAnnotation.Clickable(
                            tag = "link",
                            styles = TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
                            linkInteractionListener = { onOpenLink(candidate, candidate) },
                        ),
                    ) { append(candidate) }
                    i = closeAngle + 1
                    continue
                }
            }
        }

        if (!inLink && (ch == 'h' || ch == 'H' || ch == '/')) {
            val bare = SummonMarkdown.matchBareLink(text, i)
            if (bare != null) {
                flushBuffer()
                val targetUrl = bare.url
                withLink(
                    LinkAnnotation.Clickable(
                        tag = "link",
                        styles = TextLinkStyles(SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline)),
                        linkInteractionListener = { onOpenLink(targetUrl, targetUrl) },
                    ),
                ) { append(targetUrl) }
                if (bare.trailing.isNotEmpty()) buffer.append(bare.trailing)
                i += bare.totalConsumed
                continue
            }
        }

        if (ch == '~' && i + 1 < n && text[i + 1] == '~' && i + 2 < n && !SummonMarkdown.isSpace(text[i + 2])) {
            val close = SummonMarkdown.findClosingDelimiter(text, i + 2, "~~", intrawordGuard = false, requireTightClose = true)
            if (close != -1) {
                flushBuffer()
                withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
                    appendInlineMarkdown(
                        text = text.substring(i + 2, close),
                        isOwn = isOwn,
                        inLink = inLink,
                        linkColor = linkColor,
                        inlineCodeBg = inlineCodeBg,
                        mentionTargets = mentionTargets,
                        onOpenLink = onOpenLink,
                    )
                }
                i = close + 2
                continue
            }
        }

        if (ch == '*' || ch == '_') {
            val prev = if (i > 0) text[i - 1] else null
            val isUnderscore = ch == '_'
            if (!isUnderscore || !SummonMarkdown.isWordChar(prev)) {
                val triple = "$ch$ch$ch"
                val double = "$ch$ch"
                if (i + 3 < n && text.startsWith(triple, i) && !SummonMarkdown.isSpace(text[i + 3])) {
                    val close3 = SummonMarkdown.findClosingDelimiter(text, i + 3, triple, intrawordGuard = isUnderscore, requireTightClose = false)
                    if (close3 != -1) {
                        flushBuffer()
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold, fontStyle = FontStyle.Italic)) {
                            appendInlineMarkdown(
                                text = text.substring(i + 3, close3),
                                isOwn = isOwn,
                                inLink = inLink,
                                linkColor = linkColor,
                                inlineCodeBg = inlineCodeBg,
                                mentionTargets = mentionTargets,
                                onOpenLink = onOpenLink,
                            )
                        }
                        i = close3 + 3
                        continue
                    }
                    val close2 = SummonMarkdown.findClosingDelimiter(text, i + 2, double, intrawordGuard = isUnderscore, requireTightClose = false)
                    val close1 = SummonMarkdown.findClosingDelimiter(text, i + 1, ch.toString(), intrawordGuard = isUnderscore, requireTightClose = true)
                    if (close2 != -1 && (close1 == -1 || close2 > close1)) {
                        flushBuffer()
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                            appendInlineMarkdown(
                                text = text.substring(i + 2, close2),
                                isOwn = isOwn,
                                inLink = inLink,
                                linkColor = linkColor,
                                inlineCodeBg = inlineCodeBg,
                                mentionTargets = mentionTargets,
                                onOpenLink = onOpenLink,
                            )
                        }
                        i = close2 + 2
                        continue
                    }
                    if (close1 != -1) {
                        flushBuffer()
                        withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                            appendInlineMarkdown(
                                text = text.substring(i + 1, close1),
                                isOwn = isOwn,
                                inLink = inLink,
                                linkColor = linkColor,
                                inlineCodeBg = inlineCodeBg,
                                mentionTargets = mentionTargets,
                                onOpenLink = onOpenLink,
                            )
                        }
                        i = close1 + 1
                        continue
                    }
                }
                if (i + 2 < n && text[i + 1] == ch && text[i + 2] != ch && !SummonMarkdown.isSpace(text[i + 2])) {
                    val close2 = SummonMarkdown.findClosingDelimiter(text, i + 2, double, intrawordGuard = isUnderscore, requireTightClose = false)
                    if (close2 != -1) {
                        flushBuffer()
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
                            appendInlineMarkdown(
                                text = text.substring(i + 2, close2),
                                isOwn = isOwn,
                                inLink = inLink,
                                linkColor = linkColor,
                                inlineCodeBg = inlineCodeBg,
                                mentionTargets = mentionTargets,
                                onOpenLink = onOpenLink,
                            )
                        }
                        i = close2 + 2
                        continue
                    }
                }
                if (i + 1 < n && text[i + 1] != ch && !SummonMarkdown.isSpace(text[i + 1])) {
                    val close1 = SummonMarkdown.findClosingDelimiter(text, i + 1, ch.toString(), intrawordGuard = isUnderscore, requireTightClose = true)
                    if (close1 != -1) {
                        flushBuffer()
                        withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                            appendInlineMarkdown(
                                text = text.substring(i + 1, close1),
                                isOwn = isOwn,
                                inLink = inLink,
                                linkColor = linkColor,
                                inlineCodeBg = inlineCodeBg,
                                mentionTargets = mentionTargets,
                                onOpenLink = onOpenLink,
                            )
                        }
                        i = close1 + 1
                        continue
                    }
                }
            }
        }

        buffer.append(ch)
        i++
    }
    flushBuffer()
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
