package org.lin0.relay

// JVM-only checks against the compiled Android classes. Reflection lets us exercise
// file-private UI rules without widening their visibility for the test runner.
object AndroidScreenContracts {
    private val chatOwners = listOf("ChatScreen", "ChatActivity", "ChatWork", "ChatText", "ChatHub", "ChatMedia")
    private fun chat(name: String, value: Any?): Any? {
        val method = chatOwners.firstNotNullOf { owner ->
            val type = runCatching { Class.forName("org.lin0.relay.${owner}Kt") }.getOrNull()
            type?.declaredMethods?.firstOrNull { it.name == name && it.parameterCount == 1 }
        }
        method.isAccessible = true
        return method.invoke(null, value)
    }

    private fun Any.call(name: String, vararg args: Any?): Any? {
        val method = javaClass.declaredMethods.single { it.name == name && it.parameterCount == args.size }
        method.isAccessible = true
        return method.invoke(this, *args)
    }

    private fun expect(expected: Any?, actual: Any?) {
        check(expected == actual) { "Expected <$expected>, received <$actual>" }
    }

    private val msg = SummonMessage("m", "r", "bot", "")
    private fun json(vararg fields: Pair<String, String>) =
        SummonJson.Obj(fields.toMap().mapValues { SummonJson.Str(it.value) })

    private fun liveProgress() {
        fun progress(value: String?) = chat("formatLiveProgress", value)
        expect("正在处理中", progress(null))
        expect("正在处理中", progress("   "))
        expect("等待用户", progress(" 等待用户 "))
        expect("正在部署", progress("部署"))
        expect("正在 Run", progress("Run"))
        expect("正在 10%", progress("10%"))
        expect("已完成", progress("已完成"))
    }

    private fun workProgress() {
        val task = SummonRoomTask("task", "r", "build", status = "waiting")
        fun label(t: SummonRoomTask) = chat("formatAndroidGoalProgress", t)
        fun idle(t: SummonRoomTask) = chat("isAndroidIdleWaitingTask", t)
        expect("", label(task))
        val steps = listOf(SummonTaskStep("1", "plan", status = "done"), SummonTaskStep("2", "run"))
        val multi = task.copy(steps = steps, progress = SummonTaskProgress(total = 8))
        expect("阶段 2/2", label(multi))
        expect("2/2 阶段", label(multi.copy(status = "completed")))
        expect("3/3", label(multi.copy(gate = SummonTaskGate(total = 3, current = 4))))
        expect("阶段 4/8", label(task.copy(progress = SummonTaskProgress(total = 8, done = 3))))
        expect(true, idle(task))
        expect(false, idle(task.copy(gate = SummonTaskGate(locked = true))))
        expect(false, idle(task.copy(liveness = SummonTaskLiveness(liveSessionCount = 1))))
        expect(false, idle(task.copy(status = "active")))
    }

    private fun workLabels() {
        expect(null, chat("parseWorkIsoMillis", "malformed"))
        expect(1000L, chat("parseWorkIsoMillis", "1970-01-01T01:00:01+01:00"))
        expect("内部对话", chat("formatWorkEngineLabel", json("kind" to "conversation", "engine" to "x")))
        expect("执行", chat("formatWorkEngineLabel", json("engine" to " ")))
        expect("x", chat("formatWorkEngineLabel", json("engine" to " x ")))
        expect("", chat("formatWorkNextDue", 0L))
        expect("即将执行", chat("formatWorkNextDue", 1L))
        expect("1h 30m 后", chat("formatWorkNextDue", System.currentTimeMillis() + 5_400_000))
    }

    private fun messageSegments() {
        fun parse(text: String) = SummonMarkdown.parseBlocks(text).ifEmpty { listOf(MarkdownBlock.Paragraph(text)) }
        val fence = "```"
        val parts = parse(" intro \n${fence}kt\n  val x = 1\n${fence}\nend")
        expect(3, parts.size)
        expect(MarkdownBlock.Paragraph(" intro "), parts[0])
        expect("kt", (parts[1] as MarkdownBlock.Code).language)
        expect("  val x = 1", (parts[1] as MarkdownBlock.Code).code)
        expect(MarkdownBlock.Paragraph("end"), parts[2])
        expect("a\nb", (parse("$fence\na\nb").single() as MarkdownBlock.Code).code)
        expect(MarkdownBlock.Paragraph(" "), parse(" ").single())
    }

    private fun legacyCards() {
        fun hidden(kind: String, badge: String = "") =
            chat("isLegacySupersededHubCard", msg.copy(card = json("kind" to kind, "badge" to badge)))
        expect(false, chat("isLegacySupersededHubCard", msg))
        expect(true, hidden("idea"))
        val superseded = SummonJson.Obj(mapOf("kind" to SummonJson.Str("relay"), "superseded" to SummonJson.Bool(true)))
        expect(true, isLegacySupersededHubCard(msg.copy(card = superseded)))
        expect(false, hidden("relay", "待确认"))
        expect(false, hidden("relay", "等你回复"))
        expect(false, hidden("relay", "已响应"))
        expect(false, hidden("completion", "待确认"))
    }

    private fun media() {
        val image = SummonAttachment("a", "p.png", "image/png", 10, previewUrl = "/preview?x=1")
        val ref = SummonReference("workspace_file", "w:p", "w", "files/a b.jpg")
        val message = msg.copy(
            attachments = listOf(image, image.copy(id = "b", unavailable = true), SummonAttachment("c", "t.txt", "text/plain", 1)),
            references = listOf(ref.copy(filePath = "notes.txt"), ref),
        )
        val items = chat("extractChatMediaItems", message) as List<*>
        expect(listOf("att:a", "ws:w:files/a b.jpg"), items.map { it!!.call("getId") })
        expect("/preview?x=1&thumb=1", items[0]!!.call("getThumbPath"))
        expect("a b.jpg", items[1]!!.call("getName"))
        expect("/api/workspaces/w/file?path=files%2Fa%20b.jpg&preview=1&thumb=1", items[1]!!.call("getThumbPath"))
    }

    private fun folders() {
        val empty = Class.forName("org.lin0.relay.HomeOrg").getDeclaredConstructor().newInstance()
        val hidden = empty.call("setHidden", "x", true)!!
        val pinned = hidden.call("togglePin", "x")!!
        expect(true, pinned.call("isPinned", "x"))
        expect(emptyList<String>(), pinned.call("getHiddenKeys"))
        expect(hidden, pinned.call("setHidden", "x", true))
        expect(empty to null, empty.call("createFolder", " "))
        val (one, first) = empty.call("createFolder", " first ") as Pair<*, *>
        val id = first!!.call("getId")
        expect("first", first.call("getName"))
        val (two, second) = one!!.call("createFolder", "second") as Pair<*, *>
        val moved = two!!.call("move", "x", id)!!.call("move", "x", second!!.call("getId"))!!
        expect(second.call("getId"), moved.call("folderIdFor", "x"))
        expect(null, moved.call("move", "x", null)!!.call("folderIdFor", "x"))
        expect(one, one.call("renameFolder", id, " "))
        val collapsed = one.call("toggleCollapsed", id)!!
        expect(one, collapsed.call("toggleCollapsed", id))
        expect(empty, collapsed.call("deleteFolder", id))
    }

    private fun summaries() {
        val card = json("summary" to " a\nb ", "title" to "title")
        expect("a b", messageSummary(msg.copy(card = card, content = "body")))
        expect("hello there", messageSummary(msg.copy(content = " hello\nthere ")))
        expect("ask", messageSummary(msg.copy(prompt = json("title" to "ask"))))
        val questions = SummonJson.Arr(listOf(json("label" to "choose")))
        expect("choose", messageSummary(msg.copy(prompt = SummonJson.Obj(mapOf("questions" to questions)))))
        expect("[附件] x、y", messageSummary(msg.copy(attachments = listOf("x", "y").map { SummonAttachment(it, it, "", 1) })))
        expect("共享了引用", messageSummary(msg.copy(references = listOf(SummonReference("room", "id")))))
        expect("消息", messageSummary(msg))
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val cases = listOf(::liveProgress, ::workProgress, ::workLabels, ::messageSegments, ::legacyCards, ::media, ::folders, ::summaries)
        for (test in cases) {
            test()
            println("PASS ${test.name}")
        }
    }
}
