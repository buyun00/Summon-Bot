package org.lin0.relay

internal enum class MarkdownColumnAlignment {
    Start,
    Center,
    End,
}

internal data class MarkdownListItem(
    val taskChecked: Boolean? = null,
    val inline: String? = null,
    val blocks: List<MarkdownBlock>? = null,
)

internal sealed interface MarkdownBlock {
    data class Paragraph(val text: String) : MarkdownBlock
    data class Heading(val level: Int, val text: String) : MarkdownBlock
    data class Code(val language: String, val code: String) : MarkdownBlock
    data class Blockquote(val blocks: List<MarkdownBlock>) : MarkdownBlock
    data class ListBlock(
        val ordered: Boolean,
        val start: Int,
        val items: List<MarkdownListItem>,
    ) : MarkdownBlock
    data class Table(
        val headers: List<String>,
        val alignments: List<MarkdownColumnAlignment>,
        val rows: List<List<String>>,
    ) : MarkdownBlock
    data object ThematicBreak : MarkdownBlock
}

internal object SummonMarkdown {
    private val escapablePunct = setOf('\\', '`', '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '|', '>', '~')
    private val trailingPunct = setOf('.', ',', ';', ':', '!', '?', '。', '，', '；', '：', '！', '？', ')', '）', '】', '》')
    private const val MAX_BLOCK_DEPTH = 8

    private data class FenceOpen(val char: Char, val length: Int, val language: String)
    private data class HeadingMatch(val level: Int, val text: String)
    private data class TableHeader(val headers: List<String>, val alignments: List<MarkdownColumnAlignment>)
    private data class ListItemMatch(val ordered: Boolean, val indent: Int, val contentIndent: Int, val start: Int, val text: String)
    internal data class LinkDest(val url: String, val endIdx: Int)
    internal data class BareLink(val url: String, val trailing: String, val totalConsumed: Int)

    fun parseBlocks(raw: String, depth: Int = 0): List<MarkdownBlock> {
        val normalized = raw.replace("\r\n", "\n").replace("\r", "\n")
        val lines = normalized.split('\n')
        val blocks = mutableListOf<MarkdownBlock>()
        var i = 0

        while (i < lines.size) {
            val line = lines[i]

            if (isBlank(line)) {
                i++
                continue
            }

            val fence = parseFenceOpen(line)
            if (fence != null) {
                val codeLines = mutableListOf<String>()
                i++
                while (i < lines.size && !isFenceClose(lines[i], fence.char, fence.length)) {
                    codeLines += lines[i]
                    i++
                }
                if (i < lines.size && isFenceClose(lines[i], fence.char, fence.length)) i++
                blocks += MarkdownBlock.Code(fence.language, codeLines.joinToString("\n"))
                continue
            }

            val heading = parseHeading(line)
            if (heading != null) {
                blocks += MarkdownBlock.Heading(heading.level, heading.text)
                i++
                continue
            }

            if (isThematicBreak(line)) {
                blocks += MarkdownBlock.ThematicBreak
                i++
                continue
            }

            if (parseBlockquoteLine(line) != null) {
                val quoteLines = mutableListOf<String>()
                while (i < lines.size) {
                    val inner = parseBlockquoteLine(lines[i]) ?: break
                    quoteLines += inner
                    i++
                }
                val joined = quoteLines.joinToString("\n")
                val innerBlocks = if (depth < MAX_BLOCK_DEPTH) {
                    parseBlocks(joined, depth + 1)
                } else {
                    listOf(MarkdownBlock.Paragraph(joined))
                }
                blocks += MarkdownBlock.Blockquote(innerBlocks)
                continue
            }

            if (i + 1 < lines.size) {
                val tableHead = parseTableHeader(line, lines[i + 1])
                if (tableHead != null) {
                    val colCount = tableHead.alignments.size
                    val rows = mutableListOf<List<String>>()
                    i += 2
                    while (i < lines.size) {
                        val rowLine = lines[i]
                        if (isBlank(rowLine) || !rowLine.contains('|')) break
                        if (parseFenceOpen(rowLine) != null || parseHeading(rowLine) != null ||
                            isThematicBreak(rowLine) || parseBlockquoteLine(rowLine) != null
                        ) {
                            break
                        }
                        val parsedCells = splitTableRow(rowLine).toMutableList()
                        val normalizedCells = when {
                            parsedCells.size < colCount -> {
                                while (parsedCells.size < colCount) parsedCells += ""
                                parsedCells
                            }
                            parsedCells.size > colCount -> {
                                val overflow = parsedCells.subList(colCount - 1, parsedCells.size).joinToString(" | ")
                                parsedCells.take(colCount - 1) + overflow
                            }
                            else -> parsedCells
                        }
                        rows += normalizedCells
                        i++
                    }
                    blocks += MarkdownBlock.Table(tableHead.headers, tableHead.alignments, rows)
                    continue
                }
            }

            if (matchListItem(line) != null) {
                val (listBlock, nextIdx) = parseListBlock(lines, i, depth)
                blocks += listBlock
                i = nextIdx
                continue
            }

            val paraLines = mutableListOf(line)
            i++
            while (i < lines.size && !isBlank(lines[i]) && !isBlockStart(lines, i)) {
                paraLines += lines[i]
                i++
            }
            blocks += MarkdownBlock.Paragraph(paraLines.joinToString("\n"))
        }

        return blocks
    }

    fun stripMarkdown(raw: String, singleLine: Boolean = true): String {
        if (raw.isBlank()) return ""
        val blocks = parseBlocks(raw)
        val lines = blocksToPlainLines(blocks, singleLine)
        return if (singleLine) {
            collapseWhitespace(lines.joinToString(" "))
        } else {
            lines.joinToString("\n")
                .replace(Regex("\n{3,}"), "\n\n")
                .trim()
        }
    }

    private fun blocksToPlainLines(blocks: List<MarkdownBlock>, singleLine: Boolean): List<String> {
        val result = mutableListOf<String>()
        for (block in blocks) {
            when (block) {
                is MarkdownBlock.Paragraph -> {
                    val parts = block.text.split('\n')
                        .map { stripInline(it).trim() }
                        .filter { it.isNotEmpty() }
                    if (parts.isNotEmpty()) {
                        result += parts.joinToString(if (singleLine) " " else "\n")
                    }
                }
                is MarkdownBlock.Heading -> {
                    val clean = stripInline(block.text).trim()
                    if (clean.isNotEmpty()) result += clean
                }
                MarkdownBlock.ThematicBreak -> Unit
                is MarkdownBlock.Code -> {
                    val clean = block.code.trim()
                    if (clean.isNotEmpty()) {
                        result += if (singleLine) collapseWhitespace(clean) else clean
                    } else if (block.language.isNotEmpty()) {
                        result += "[${block.language}]"
                    }
                }
                is MarkdownBlock.Blockquote -> {
                    val inner = blocksToPlainLines(block.blocks, singleLine)
                    if (inner.isNotEmpty()) {
                        result += inner.joinToString(if (singleLine) " " else "\n")
                    }
                }
                is MarkdownBlock.Table -> {
                    val head = block.headers.map { stripInline(it).trim() }.filter { it.isNotEmpty() }.joinToString(" · ")
                    if (head.isNotEmpty()) result += head
                    for (row in block.rows) {
                        val rowText = row.map { stripInline(it).trim() }.filter { it.isNotEmpty() }.joinToString(" · ")
                        if (rowText.isNotEmpty()) result += rowText
                    }
                }
                is MarkdownBlock.ListBlock -> {
                    var num = block.start
                    for (item in block.items) {
                        val body = if (item.blocks != null) {
                            blocksToPlainLines(item.blocks, singleLine).joinToString(if (singleLine) " " else "\n")
                        } else {
                            collapseWhitespace(stripInline(item.inline.orEmpty()))
                        }
                        val prefix = when {
                            item.taskChecked == true -> "☑ "
                            item.taskChecked == false -> "☐ "
                            block.ordered -> "${num++}. "
                            singleLine -> ""
                            else -> "• "
                        }
                        if (body.isNotEmpty()) result += prefix + body
                    }
                }
            }
        }
        return result
    }

    fun stripInline(text: String): String {
        val n = text.length
        val out = StringBuilder(n)
        var i = 0
        while (i < n) {
            val ch = text[i]
            if (ch == '\\' && i + 1 < n && text[i + 1] in escapablePunct) {
                out.append(text[i + 1])
                i += 2
                continue
            }
            if (ch == '`') {
                var run = 1
                while (i + run < n && text[i + run] == '`') run++
                val close = findClosingBackticks(text, i + run, run)
                if (close != -1) {
                    var code = text.substring(i + run, close)
                    if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.isNotBlank()) {
                        code = code.substring(1, code.length - 1)
                    }
                    out.append(code)
                    i = close + run
                    continue
                }
                i += run
                continue
            }
            if (ch == '!' && i + 1 < n && text[i + 1] == '[') {
                val closeBracket = findMatchingBracket(text, i + 1)
                if (closeBracket != -1 && closeBracket + 1 < n && text[closeBracket + 1] == '(') {
                    val dest = parseLinkDestination(text, closeBracket + 1)
                    if (dest != null) {
                        val alt = text.substring(i + 2, closeBracket).trim()
                        out.append(alt.ifEmpty { "[图片]" })
                        i = dest.endIdx + 1
                        continue
                    }
                }
            }
            if (ch == '[') {
                val closeBracket = findMatchingBracket(text, i)
                if (closeBracket != -1 && closeBracket + 1 < n && text[closeBracket + 1] == '(') {
                    val dest = parseLinkDestination(text, closeBracket + 1)
                    if (dest != null) {
                        val label = text.substring(i + 1, closeBracket)
                        out.append(stripInline(label.ifEmpty { dest.url }))
                        i = dest.endIdx + 1
                        continue
                    }
                }
            }
            if (ch == '~' && i + 1 < n && text[i + 1] == '~' && i + 2 < n && !isSpace(text[i + 2])) {
                val close = findClosingDelimiter(text, i + 2, "~~", intrawordGuard = false, requireTightClose = true)
                if (close != -1) {
                    out.append(stripInline(text.substring(i + 2, close)))
                    i = close + 2
                    continue
                }
            }
            if (ch == '*' || ch == '_') {
                val prev = if (i > 0) text[i - 1] else null
                val isUnderscore = ch == '_'
                if (!isUnderscore || !isWordChar(prev)) {
                    val triple = "$ch$ch$ch"
                    val double = "$ch$ch"
                    if (i + 3 < n && text.startsWith(triple, i) && !isSpace(text[i + 3])) {
                        val close3 = findClosingDelimiter(text, i + 3, triple, intrawordGuard = isUnderscore, requireTightClose = false)
                        if (close3 != -1) {
                            out.append(stripInline(text.substring(i + 3, close3)))
                            i = close3 + 3
                            continue
                        }
                    }
                    if (i + 2 < n && text[i + 1] == ch && text[i + 2] != ch && !isSpace(text[i + 2])) {
                        val close2 = findClosingDelimiter(text, i + 2, double, intrawordGuard = isUnderscore, requireTightClose = false)
                        if (close2 != -1) {
                            out.append(stripInline(text.substring(i + 2, close2)))
                            i = close2 + 2
                            continue
                        }
                    }
                    if (i + 1 < n && text[i + 1] != ch && !isSpace(text[i + 1])) {
                        val close1 = findClosingDelimiter(text, i + 1, ch.toString(), intrawordGuard = isUnderscore, requireTightClose = true)
                        if (close1 != -1) {
                            out.append(stripInline(text.substring(i + 1, close1)))
                            i = close1 + 1
                            continue
                        }
                    }
                    if (!isUnderscore && i + 1 < n && text[i + 1] == '*') {
                        var run = 2
                        while (i + run < n && text[i + run] == '*') run++
                        i += run
                        continue
                    }
                }
            }
            out.append(ch)
            i++
        }
        return out.toString()
    }

    // MARK: - Block helpers

    private fun isBlank(line: String): Boolean = line.all { it == ' ' || it == '\t' }

    private fun countLeadingSpaces(line: String): Int {
        var count = 0
        while (count < line.length && line[count] == ' ') count++
        return count
    }

    private fun parseFenceOpen(line: String): FenceOpen? {
        val spaces = countLeadingSpaces(line)
        if (spaces > 3 || spaces >= line.length) return null
        val first = line[spaces]
        if (first != '`' && first != '~') return null
        var len = 0
        while (spaces + len < line.length && line[spaces + len] == first) len++
        if (len < 3) return null
        val info = line.substring(spaces + len)
        if (first == '`' && info.contains('`')) return null
        val lang = info.trim().split(Regex("\\s+")).firstOrNull().orEmpty()
        return FenceOpen(first, len, lang)
    }

    private fun isFenceClose(line: String, char: Char, minLength: Int): Boolean {
        val spaces = countLeadingSpaces(line)
        if (spaces > 3 || spaces >= line.length) return false
        var len = 0
        while (spaces + len < line.length && line[spaces + len] == char) len++
        if (len < minLength) return false
        for (idx in (spaces + len) until line.length) {
            if (line[idx] != ' ' && line[idx] != '\t') return false
        }
        return true
    }

    private fun parseHeading(line: String): HeadingMatch? {
        val spaces = countLeadingSpaces(line)
        if (spaces > 3 || spaces >= line.length) return null
        var hashes = 0
        while (spaces + hashes < line.length && line[spaces + hashes] == '#') hashes++
        if (hashes !in 1..6) return null
        val afterIdx = spaces + hashes
        if (afterIdx >= line.length || (line[afterIdx] != ' ' && line[afterIdx] != '\t')) return null
        var text = line.substring(afterIdx).trim()
        var end = text.length
        while (end > 0 && text[end - 1] == '#') end--
        if (end < text.length && (end == 0 || text[end - 1] == ' ' || text[end - 1] == '\t')) {
            text = text.substring(0, end).trim()
        }
        if (text.isEmpty()) return null
        return HeadingMatch(hashes, text)
    }

    private fun isThematicBreak(line: String): Boolean {
        val spaces = countLeadingSpaces(line)
        if (spaces > 3 || spaces >= line.length) return false
        val stripped = line.substring(spaces).filter { it != ' ' && it != '\t' }
        if (stripped.length < 3) return false
        val first = stripped[0]
        if (first != '-' && first != '*' && first != '_') return false
        return stripped.all { it == first }
    }

    private fun parseBlockquoteLine(line: String): String? {
        val spaces = countLeadingSpaces(line)
        if (spaces > 3 || spaces >= line.length || line[spaces] != '>') return null
        val after = spaces + 1
        return if (after < line.length && line[after] == ' ') line.substring(after + 1) else line.substring(after)
    }

    private fun splitTableRow(line: String): List<String> {
        val trimmed = line.trim()
        if (trimmed.isEmpty()) return emptyList()
        val cells = mutableListOf<String>()
        val current = StringBuilder()
        var i = 0
        val n = trimmed.length
        while (i < n) {
            val ch = trimmed[i]
            if (ch == '\\' && i + 1 < n && trimmed[i + 1] == '|') {
                current.append('|')
                i += 2
                continue
            }
            if (ch == '`') {
                var run = 1
                while (i + run < n && trimmed[i + run] == '`') run++
                val close = findClosingBackticks(trimmed, i + run, run)
                if (close != -1) {
                    current.append(trimmed, i, close + run)
                    i = close + run
                    continue
                }
                current.append(trimmed, i, i + run)
                i += run
                continue
            }
            if (ch == '|') {
                cells += current.toString()
                current.setLength(0)
                i++
                continue
            }
            current.append(ch)
            i++
        }
        cells += current.toString()
        if (trimmed.startsWith('|') && cells.isNotEmpty()) cells.removeAt(0)
        if (trimmed.endsWith('|') && !trimmed.endsWith("\\|") && cells.isNotEmpty()) cells.removeAt(cells.lastIndex)
        return cells.map { it.trim() }
    }

    private fun parseTableHeader(headerLine: String, separatorLine: String): TableHeader? {
        if (!headerLine.contains('|') || !separatorLine.contains('|')) return null
        val headers = splitTableRow(headerLine)
        val sepCells = splitTableRow(separatorLine)
        if (headers.isEmpty() || headers.size != sepCells.size) return null
        val alignments = mutableListOf<MarkdownColumnAlignment>()
        for (cell in sepCells) {
            if (cell.isEmpty()) return null
            val left = cell.startsWith(':')
            val right = cell.endsWith(':')
            val start = if (left) 1 else 0
            val end = if (right) cell.length - 1 else cell.length
            if (start >= end) return null
            for (idx in start until end) {
                if (cell[idx] != '-') return null
            }
            alignments += when {
                left && right -> MarkdownColumnAlignment.Center
                right -> MarkdownColumnAlignment.End
                else -> MarkdownColumnAlignment.Start
            }
        }
        return TableHeader(headers, alignments)
    }

    private fun matchListItem(line: String): ListItemMatch? {
        if (isThematicBreak(line)) return null
        val indent = countLeadingSpaces(line)
        if (indent >= line.length) return null
        val first = line[indent]
        if (first == '-' || first == '*' || first == '+') {
            val sp = indent + 1
            if (sp >= line.length || (line[sp] != ' ' && line[sp] != '\t')) return null
            var textStart = sp
            while (textStart < line.length && (line[textStart] == ' ' || line[textStart] == '\t')) textStart++
            return ListItemMatch(false, indent, indent + 2, 1, line.substring(textStart))
        }
        if (first in '0'..'9') {
            var digitEnd = indent
            while (digitEnd < line.length && line[digitEnd] in '0'..'9' && digitEnd - indent < 9) digitEnd++
            if (digitEnd >= line.length) return null
            val punct = line[digitEnd]
            if (punct != '.' && punct != ')') return null
            val sp = digitEnd + 1
            if (sp >= line.length || (line[sp] != ' ' && line[sp] != '\t')) return null
            var textStart = sp
            while (textStart < line.length && (line[textStart] == ' ' || line[textStart] == '\t')) textStart++
            val startNum = line.substring(indent, digitEnd).toIntOrNull() ?: 1
            return ListItemMatch(true, indent, indent + (digitEnd - indent) + 2, startNum, line.substring(textStart))
        }
        return null
    }

    private fun isBlockStart(lines: List<String>, idx: Int): Boolean {
        val line = lines[idx]
        if (isBlank(line)) return false
        if (parseFenceOpen(line) != null) return true
        if (parseHeading(line) != null) return true
        if (isThematicBreak(line)) return true
        if (parseBlockquoteLine(line) != null) return true
        if (idx + 1 < lines.size && parseTableHeader(line, lines[idx + 1]) != null) return true
        if (matchListItem(line) != null) return true
        return false
    }

    private fun parseListBlock(lines: List<String>, startIdx: Int, depth: Int): Pair<MarkdownBlock.ListBlock, Int> {
        val first = matchListItem(lines[startIdx])!!
        val ordered = first.ordered
        val baseIndent = first.indent
        val start = first.start
        val items = mutableListOf<MarkdownListItem>()
        var i = startIdx

        while (i < lines.size) {
            val itemMatch = matchListItem(lines[i])
            if (itemMatch == null || itemMatch.ordered != ordered ||
                itemMatch.indent < baseIndent || itemMatch.indent > baseIndent + 1
            ) {
                break
            }
            val contentIndent = itemMatch.contentIndent
            val itemLines = mutableListOf(itemMatch.text)
            i++

            while (i < lines.size) {
                val line = lines[i]
                if (isBlank(line)) {
                    var next = i + 1
                    while (next < lines.size && isBlank(lines[next])) next++
                    if (next >= lines.size) {
                        i = next
                        break
                    }
                    val nextLine = lines[next]
                    val nextIndent = countLeadingSpaces(nextLine)
                    val sibling = matchListItem(nextLine)
                    if (sibling != null && sibling.ordered == ordered &&
                        sibling.indent >= baseIndent && sibling.indent <= baseIndent + 1
                    ) {
                        i = next
                        break
                    }
                    if (nextIndent >= baseIndent + 2) {
                        itemLines += ""
                        i++
                        continue
                    }
                    i = next
                    break
                }

                val indent = countLeadingSpaces(line)
                if (indent >= baseIndent + 2) {
                    val strip = minOf(indent, contentIndent)
                    itemLines += line.substring(strip)
                    i++
                    continue
                }

                if (isBlockStart(lines, i)) break
                itemLines += line.trimStart(' ', '\t')
                i++
            }

            var taskChecked: Boolean? = null
            if (!ordered && itemLines.isNotEmpty()) {
                val head = itemLines[0]
                if (head.startsWith("[ ] ") || head.startsWith("[ ]\t")) {
                    taskChecked = false
                    itemLines[0] = head.substring(3).trimStart(' ', '\t')
                } else if (head.startsWith("[x] ") || head.startsWith("[X] ") ||
                    head.startsWith("[x]\t") || head.startsWith("[X]\t")
                ) {
                    taskChecked = true
                    itemLines[0] = head.substring(3).trimStart(' ', '\t')
                }
            }

            val hasSubStructure = isBlockStart(itemLines, 0) || (
                itemLines.size > 1 && (
                    itemLines.any(::isBlank) ||
                        (1 until itemLines.size).any { isBlockStart(itemLines, it) }
                    )
                )
            items += if (hasSubStructure && depth < MAX_BLOCK_DEPTH) {
                MarkdownListItem(taskChecked = taskChecked, blocks = parseBlocks(itemLines.joinToString("\n"), depth + 1))
            } else {
                MarkdownListItem(taskChecked = taskChecked, inline = itemLines.joinToString("\n"))
            }
        }

        return MarkdownBlock.ListBlock(ordered, start, items) to i
    }

    // MARK: - Inline Scanner Helpers (shared with ChatText.kt)

    internal fun isEscapablePunct(ch: Char): Boolean = ch in escapablePunct
    internal fun isSpace(ch: Char): Boolean = ch.isWhitespace()
    internal fun isWordChar(ch: Char?): Boolean = ch != null && (ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '_')

    internal fun findClosingBackticks(text: String, start: Int, count: Int): Int {
        var i = start
        val n = text.length
        while (i < n) {
            if (text[i] == '`') {
                var end = i
                while (end < n && text[end] == '`') end++
                if (end - i == count) return i
                i = end
            } else {
                i++
            }
        }
        return -1
    }

    internal fun findMatchingBracket(text: String, openIdx: Int): Int {
        var depth = 0
        var i = openIdx
        val n = text.length
        while (i < n) {
            val ch = text[i]
            if (ch == '\\' && i + 1 < n) {
                i += 2
                continue
            }
            if (ch == '`') {
                var run = 1
                while (i + run < n && text[i + run] == '`') run++
                val close = findClosingBackticks(text, i + run, run)
                i = if (close != -1) close + run else i + run
                continue
            }
            if (ch == '[') depth++
            else if (ch == ']') {
                depth--
                if (depth == 0) return i
            }
            i++
        }
        return -1
    }

    internal fun parseLinkDestination(text: String, openParenIdx: Int): LinkDest? {
        val n = text.length
        var i = openParenIdx + 1
        while (i < n && (text[i] == ' ' || text[i] == '\t')) i++
        if (i >= n) return null

        if (text[i] == '<') {
            val endAngle = text.indexOf('>', i + 1)
            if (endAngle == -1) return null
            val url = text.substring(i + 1, endAngle).trim()
            var close = endAngle + 1
            while (close < n && text[close] != ')') {
                if (text[close] == '\n') return null
                close++
            }
            if (close >= n || text[close] != ')') return null
            return LinkDest(url, close)
        }

        var depth = 0
        val urlStart = i
        var urlEnd = -1
        while (i < n) {
            val ch = text[i]
            if (ch == '\\' && i + 1 < n) {
                i += 2
                continue
            }
            if (ch == '\n') return null
            if (ch == '(') {
                depth++
            } else if (ch == ')') {
                if (depth == 0) {
                    urlEnd = i
                    break
                }
                depth--
            } else if ((ch == ' ' || ch == '\t') && depth == 0) {
                urlEnd = i
                while (i < n && text[i] != ')') {
                    if (text[i] == '\\' && i + 1 < n) { i += 2; continue }
                    if (text[i] == '\n') return null
                    i++
                }
                if (i >= n || text[i] != ')') return null
                return LinkDest(text.substring(urlStart, urlEnd).trim(), i)
            }
            i++
        }
        if (urlEnd == -1 || i >= n || text[i] != ')') return null
        return LinkDest(text.substring(urlStart, urlEnd).trim(), i)
    }

    internal fun findClosingDelimiter(
        text: String,
        start: Int,
        delim: String,
        intrawordGuard: Boolean,
        requireTightClose: Boolean,
    ): Int {
        val len = delim.length
        val firstChar = delim[0]
        val n = text.length
        var i = start
        while (i <= n - len) {
            val ch = text[i]
            if (ch == '\\' && i + 1 < n) {
                i += 2
                continue
            }
            if (ch == '`') {
                var run = 1
                while (i + run < n && text[i + run] == '`') run++
                val close = findClosingBackticks(text, i + run, run)
                i = if (close != -1) close + run else i + run
                continue
            }
            if (text.startsWith(delim, i)) {
                val prev = if (i > 0) text[i - 1] else null
                val next = if (i + len < n) text[i + len] else null
                val insideLonger = (len == 1 && (prev == firstChar || next == firstChar))
                if (!insideLonger) {
                    val hasContent = text.substring(start, i).isNotBlank()
                    val tightOk = !requireTightClose || (prev != null && !isSpace(prev))
                    val wordOk = !intrawordGuard || !isWordChar(next)
                    if (hasContent && tightOk && wordOk) return i
                }
            }
            i++
        }
        return -1
    }

    internal fun isSafeLink(raw: String): Boolean {
        val value = raw.trim()
        if (value.isEmpty() || value.any { it.isWhitespace() || it == '<' || it == '>' || it == '"' || it == '\'' }) return false
        val lower = value.lowercase()
        return lower.startsWith("https://") || lower.startsWith("http://") ||
            value.startsWith("/api/files/") || value.startsWith("/api/attachments/") ||
            value.startsWith("/api/workspaces/") || value.startsWith("/api/games/") ||
            value.startsWith("/api/releases/")
    }

    internal fun matchBareLink(text: String, start: Int): BareLink? {
        val n = text.length
        val sub = text.substring(start)
        val lower = sub.lowercase()
        val isHttp = lower.startsWith("https://") || lower.startsWith("http://")
        val isApi = (start == 0 || !isUrlPrefixChar(text[start - 1])) && (
            sub.startsWith("/api/files/") || sub.startsWith("/api/attachments/") ||
                sub.startsWith("/api/workspaces/") || sub.startsWith("/api/games/") ||
                sub.startsWith("/api/releases/")
            )
        if (!isHttp && !isApi) return null

        var end = start
        while (end < n) {
            val c = text[end]
            if (c.isWhitespace() || c == '<' || c == '>' || c == '"' || c == '\'') break
            end++
        }
        var url = text.substring(start, end)
        val trailingBuf = StringBuilder()
        while (url.isNotEmpty() && url.last() in trailingPunct) {
            if (url.last() == ')') {
                val opens = url.count { it == '(' }
                val closes = url.count { it == ')' }
                if (closes <= opens) break
            }
            trailingBuf.insert(0, url.last())
            url = url.dropLast(1)
        }
        if (url.isEmpty() || !isSafeLink(url)) return null
        return BareLink(url, trailingBuf.toString(), end - start)
    }

    private fun isUrlPrefixChar(c: Char): Boolean =
        c in 'a'..'z' || c in 'A'..'Z' || c in '0'..'9' || c == '.' || c == '_' || c == '~' || c == '-'

    private fun collapseWhitespace(value: String): String =
        value.trim().replace(Regex("\\s+"), " ")
}
