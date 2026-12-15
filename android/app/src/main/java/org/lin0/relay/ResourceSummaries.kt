package org.lin0.relay

internal val overviewLiveStatuses = setOf(
    "opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"
)

private fun cleanSummaryLine(raw: String?, fallback: String = ""): String {
    val trimmed = (raw ?: "").replace('\n', ' ').replace(Regex("\\s+"), " ").trim()
    if (trimmed.isEmpty()) return fallback
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
        val parsed = runCatching { SummonJson.parse(trimmed) }.getOrNull()
        if (parsed != null) {
            for (k in listOf("summary", "title", "message", "text", "result")) {
                val extracted = parsed[k].string?.replace('\n', ' ')?.trim()
                if (!extracted.isNullOrEmpty()) {
                    return if (extracted.length > 100) extracted.take(98) + "…" else extracted
                }
            }
            return fallback.ifEmpty { "结构化执行输出（点开可查看详情）" }
        }
    }
    return if (trimmed.length > 100) trimmed.take(98) + "…" else trimmed
}

internal fun executionReadableSummary(item: SummonJson): String {
    val status = item["status"].stringValue
    if (status == "needs_input" || status == "awaiting_input") {
        return cleanSummaryLine(
            item["waiting_summary"].string ?: item["live_progress"].string ?: item["work_summary"].string,
            "等待确认或输入",
        )
    }
    if (status in overviewLiveStatuses) {
        return cleanSummaryLine(
            item["live_progress"].string ?: item["work_summary"].string ?: item["waiting_summary"].string,
            "正在执行任务…",
        )
    }
    if (status == "failed") {
        val err = item["last_error"]["message"].string
        if (!err.isNullOrBlank()) return cleanSummaryLine(item["work_summary"].string ?: err)
    }
    val fallback = (if (item["kind"].string == "conversation") "内部对话" else item["engine"].string ?: "执行会话") +
        " · " + summonStatus(status)
    return cleanSummaryLine(
        item["work_summary"].string ?: item["last_output_summary"].string ?: item["live_progress"].string,
        fallback,
    )
}

internal fun memorySummaryText(item: SummonJson): String {
    item.string?.let { return cleanSummaryLine(it) }
    for (k in listOf("summary", "content", "text", "title", "note", "fact")) {
        val text = item[k].string?.trim()
        if (!text.isNullOrEmpty()) return cleanSummaryLine(text)
    }
    return "长期记忆条目"
}

internal fun memoryScopeLabel(item: SummonJson, rooms: List<SummonRoom>): String {
    val scopes = item["applies_to"].array.orEmpty()
    if (scopes.isEmpty()) return "默认范围"
    return scopes.joinToString(" · ") { scope ->
        when (scope["kind"].stringValue) {
            "bot" -> "全群通用"
            "room" -> {
                val rid = scope["id"].stringValue
                val name = rooms.firstOrNull { it.id == rid }?.name ?: rid.take(8)
                "仅限 $name"
            }
            else -> scope["kind"].stringValue
        }
    }
}
