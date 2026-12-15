package org.lin0.relay

import android.content.Context

// The JVM task supplies a minimal in-memory Context. No device, credentials or network are needed.
object AndroidStoreContracts {
    private fun store() = SummonStore(Context::class.java.getDeclaredConstructor().newInstance())
    private val cat = SummonMentionParser.Target("c", "Cat", "#000")
    private val toy = SummonMentionParser.Target("t", "Cat Toy", "#111")
    private val names = listOf(cat, toy, SummonMentionParser.Target("m", "明", "#222"))
    private val room = SummonRoom("r", "Test", listOf("user", "a", "b"), emptyList(), null, null, null, null)
    private val bot = SummonBot("a", "Alice", null, SummonJson.Null, 1, true, SummonJson.Null, null)

    private fun SummonStore.seed(key: String, value: Any) {
        val field = javaClass.getDeclaredField(key + "\$delegate").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        val state = field.get(this) as androidx.compose.runtime.MutableState<Any>
        state.value = value
    }

    // The original private functions become file-local or internal store extensions.
    private fun SummonStore.call(name: String, vararg args: Any?): Any? {
        val member = javaClass.declaredMethods.firstOrNull { it.name == name && it.parameterCount == args.size }
        if (member != null) return member.apply { isAccessible = true }.invoke(this, *args)
        val owners = listOf("StoreHistory", "StorePersistence", "StoreActivity")
        val method = owners.firstNotNullOf { file ->
            runCatching { Class.forName("org.lin0.relay.${file}Kt") }.getOrNull()?.declaredMethods?.firstOrNull {
                it.name == name && it.parameterCount == args.size + 1
            }
        }
        return method.apply { isAccessible = true }.invoke(null, this, *args)
    }

    private fun record(id: String, vararg fields: Pair<String, SummonJson>) =
        SummonJson.obj("id" to SummonJson.Str(id), *fields)
    private fun pending(id: String, roomId: String, status: String) =
        SummonPendingMessage(id, SummonMessage("message-$id", roomId, "user", "body-$id", clientId = id), status)

    @JvmStatic
    fun main(args: Array<String>) {
        var count = 0
        fun run(label: String, block: () -> Unit) {
            try { block() } catch (error: Throwable) { throw AssertionError(label, error) }
            count++
        }
        run("longest name, ordered uniqueness, fullwidth at") {
            check(SummonMentionParser.extractMentionIDs("＠Cat Toy @明， @Cat @Cat Toy", names) == listOf("t", "m", "c"))
        }
        run("email and word boundaries") {
            check(SummonMentionParser.findMatches("a@Cat .@Cat -@Cat @Cat1 @Cat_", names).isEmpty())
        }
        run("UTF-16 offsets and overlapping names") {
            val item = SummonMentionParser.findMatches("🐈 @Cat Toy!", names).single()
            check(item.start == 3 && item.end == 11 && item.botId == "t")
        }
        run("caret and query limit") {
            check(SummonMentionParser.detectQuery("@abc", 5)?.query == "abc")
            check(SummonMentionParser.detectQuery("hi ＠明", 5)?.start == 3)
            check(SummonMentionParser.detectQuery("@" + "a".repeat(24), 25) != null)
            check(SummonMentionParser.detectQuery("@" + "a".repeat(25), 26) == null)
            check(SummonMentionParser.detectQuery("@a b", 4) == null)
        }
        run("defaults, labels and owner fallback") {
            val s = store()
            check(!s.isConnected && !s.protocolReady && !s.hasOwnerIdentity)
            check(s.name("user") == "用户" && s.name("platform") == "Summon 平台")
            check(s.label(SummonReference("workspace_file", "id", "ws", "dir/file.txt")) == "工作区 · file.txt")
            check(s.label(SummonReference("session", "s")) == "执行会话 · s")
        }
        run("draft task scopes, replacement and clear") {
            val s = store()
            s.setDraftTask("t", "A", "r")
            s.setDraftTask("u", "B", "r2")
            s.setDraftTask("t2", " ", "r")
            check(s.draftTaskIds["r"] == "t2" && "r" !in s.draftTaskTitles)
            s.setDraftTask(null, null, "r2")
            check("r2" !in s.draftTaskIds && s.draftTaskTitles.isEmpty())
        }
        run("working set excludes paused bots and archived rooms") {
            val s = store()
            val activities = listOf("a", "b").map { SummonRoomActivity(it, text = "run") }
            s.seed("rooms", listOf(room.copy(activities = activities)))
            s.seed("bots", listOf(bot, bot.copy(id = "b", enabled = false)))
            check(s.workingBotIDsForRoom("r") == setOf("a"))
            check(s.botMotion("a", "r") == "work" && s.botMotion("b", "r") == "asleep")
            s.seed("rooms", listOf(room.copy(activities = activities, archivedAt = "2026-01-01")))
            check(!s.isBotWorkingInRoom("a", "r") && s.workingBotIDsForRoom("r").isEmpty())
        }
        run("confirmed receipts only suppress the same own client id") {
            val s = store()
            val sent = pending("1", "r", "sent")
            val retry = pending("2", "r", "failed")
            s.seed("pendingMessages", listOf(sent, retry, pending("3", "other", "sent")))
            s.seed("messageHistory", mapOf("r" to listOf(sent.message, retry.message.copy(senderId = "bot"))))
            check(s.messagesForRoom("r").map { it.clientId } == listOf("1", "2", "2"))
            check(s.messagesForRoom("r", false).map { it.clientId } == listOf("1", "2"))
        }
        run("pending send recovery preserves drafts, status and per-room identity") {
            val s = store()
            s.seed("pendingMessages", listOf(pending("a", "r", "queued"), pending("a", "r2", "sending")))
            s.seed("drafts", mapOf("r" to "draft"))
            s.setDraftTask("t", "Todo", "r")
            val saved = s.call("currentComposer") as SummonJson
            val restored = store()
            repeat(2) { restored.call("loadComposer", saved) }
            check(restored.draft("r") == "draft" && restored.draftTaskTitles["r"] == "Todo")
            check(restored.pendingMessages.size == 2 && restored.pendingMessages.all { it.status == "failed" })
        }
        run("rejected message cannot overwrite drafts") {
            val s = store()
            val rejected = pending("c", "r", "rejected")
            s.seed("pendingMessages", listOf(rejected))
            s.seed("drafts", mapOf("r" to "original"))
            check(runCatching { s.restoreRejectedMessage(rejected) }.exceptionOrNull() is SummonApiException)
            check(s.draft("r") == "original" && s.pendingMessages.single() == rejected)
            s.seed("drafts", emptyMap<String, String>())
            s.restoreRejectedMessage(rejected)
            check(s.draft("r") == "body-c" && s.pendingMessages.isEmpty())
        }
        run("task deltas remove, merge and reorder nested steps") {
            val source = listOf(record("t", "steps" to SummonJson.Arr(listOf(record("1"),record("2")))), record("old"))
            val nested = SummonJson.obj("removed" to SummonJson.Arr(listOf(SummonJson.Str("1"))),
                "order" to SummonJson.Arr(listOf(SummonJson.Str("2"))))
            val update = record("t", "lists" to SummonJson.obj("steps" to nested))
            val patch = SummonJson.obj("updates" to SummonJson.Arr(listOf(update)),
                "removed" to SummonJson.Arr(listOf(SummonJson.Str("old"))),
                "upserts" to SummonJson.Arr(listOf(record("new"))),
                "order" to SummonJson.Arr(listOf(SummonJson.Str("new"), SummonJson.Str("t"))))
            val actual = store().call("applyTaskPatch", source, patch)
            check(actual == listOf(record("new"), record("t", "steps" to SummonJson.Arr(listOf(record("2"))))))
            check(source.first()["steps"].array?.size == 2)
        }
        run("unknown task deltas are rejected") {
            val patch = SummonJson.obj("updates" to SummonJson.Arr(listOf(record("missing"))))
            val error = runCatching { store().call("applyTaskPatch", emptyList<SummonJson>(), patch) }.exceptionOrNull()
            check(error?.cause is IllegalArgumentException)
        }
        run("delivery, mention and lead priority") {
            val s = store()
            s.seed("rooms", listOf(room.copy(leadBotId = "b")))
            s.seed("bots", listOf(bot, bot.copy(id = "b")))
            val none = emptyList<SummonDelivery>()
            val mention = listOf("a")
            check(s.call("preferredWorkingBotId","r", listOf(SummonDelivery("b","sent",null)), mention) == "b")
            check(s.call("preferredWorkingBotId","r", none, mention) == "a")
            check(s.call("preferredWorkingBotId","r", none, emptyList<String>()) == "b")
        }
        println("Android store contracts passed: $count")
    }
}
