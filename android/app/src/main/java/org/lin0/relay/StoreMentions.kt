package org.lin0.relay

object SummonMentionParser {
    data class Target(val id: String, val name: String, val colorHex: String)
    data class Match(val botId: String, val name: String, val colorHex: String, val start: Int, val end: Int)
    data class ActiveQuery(val query: String, val start: Int, val end: Int)

    private fun isAsciiWord(c: Char): Boolean =
        (c in '0'..'9') || (c in 'A'..'Z') || (c in 'a'..'z') || c == '_'

    private fun isAsciiBeforeAt(c: Char): Boolean =
        isAsciiWord(c) || c == '.' || c == '-'

    private fun isBoundaryAfter(name: String, nextChar: Char?): Boolean {
        if (nextChar == null) return true
        if (nextChar.isWhitespace() || nextChar == '\u3000') return true
        val last = name.lastOrNull() ?: return true
        if (isAsciiWord(last) && isAsciiWord(nextChar)) return false
        return true
    }

    fun findMatches(text: String, targets: List<Target>): List<Match> {
        if (text.isEmpty() || targets.isEmpty()) return emptyList()
        val sorted = targets.filter { it.name.isNotEmpty() }.sortedByDescending { it.name.length }
        if (sorted.isEmpty()) return emptyList()
        val out = mutableListOf<Match>()
        var i = 0
        val total = text.length
        while (i < total) {
            val ch = text[i]
            if (ch == '@' || ch == '＠') {
                val validBefore = (i == 0) || !isAsciiBeforeAt(text[i - 1])
                if (validBefore) {
                    var matched: Target? = null
                    for (t in sorted) {
                        val end = i + 1 + t.name.length
                        if (end <= total && text.regionMatches(i + 1, t.name, 0, t.name.length)) {
                            val nextChar = if (end < total) text[end] else null
                            if (isBoundaryAfter(t.name, nextChar)) {
                                matched = t
                                break
                            }
                        }
                    }
                    if (matched != null) {
                        val end = i + 1 + matched.name.length
                        out.add(Match(matched.id, matched.name, matched.colorHex, i, end))
                        i = end
                        continue
                    }
                }
            }
            i += 1
        }
        return out
    }

    fun extractMentionIDs(text: String, targets: List<Target>): List<String> {
        val ids = mutableListOf<String>()
        for (m in findMatches(text, targets)) {
            if (m.botId !in ids) ids.add(m.botId)
        }
        return ids
    }

    fun detectQuery(text: String, caretLocation: Int): ActiveQuery? {
        val caret = caretLocation.coerceIn(0, text.length)
        if (caret <= 0) return null
        val lower = (caret - 25).coerceAtLeast(0)
        var i = caret - 1
        while (i >= lower) {
            val ch = text[i]
            if (ch.isWhitespace() || ch == '\u3000') return null
            if (ch == '@' || ch == '＠') {
                if (i > 0 && isAsciiBeforeAt(text[i - 1])) return null
                return ActiveQuery(text.substring(i + 1, caret), i, caret)
            }
            i -= 1
        }
        return null
    }
}
