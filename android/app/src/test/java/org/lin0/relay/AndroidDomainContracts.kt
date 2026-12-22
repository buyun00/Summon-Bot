package org.lin0.relay

object AndroidDomainContracts {
    private fun expect(expected: Any?, actual: Any?) {
        check(expected == actual) { "Expected <$expected>, received <$actual>" }
    }

    private fun fields(vararg pairs: Pair<String, Any>): SummonJson =
        SummonJson.Obj(pairs.associate { (key, value) ->
            key to when (value) {
                is String -> SummonJson.Str(value)
                is Boolean -> SummonJson.Bool(value)
                is Number -> SummonJson.Num(value.toDouble())
                is SummonJson -> value
                else -> error("Unsupported fixture")
            }
        })

    private fun array(vararg items: SummonJson) = SummonJson.Arr(items.toList())

    // Locate file-private functions in the actual production bytecode.
    private fun rule(name: String, vararg args: Any?): Any? {
        val owners = listOf("ModelSettingsScreen", "ModelQuota", "ResourcesScreen", "WorkspaceOverview", "ResourceSummaries")
        val method = owners.firstNotNullOf { file ->
            val type = runCatching { Class.forName("org.lin0.relay.${file}Kt") }.getOrNull()
            type?.declaredMethods?.firstOrNull { it.name == name && it.parameterCount == args.size }
        }
        method.isAccessible = true
        return method.invoke(null, *args)
    }

    private fun roomPolicies() {
        val hub = SummonRoom.parse(fields("id" to SummonRoom.SUMMON_HUB_ROOM_ID))
        expect(true, hub.isCompanion)
        expect("ambient", hub.resolvedInitiativePolicy)
        expect(false, hub.isProjectPlaybookRoom)
        val direct = hub.copy(id = "r", members = listOf("user", "bot"))
        expect(false, direct.isGroup)
        val group = direct.copy(mode = "group", archivedAt = "when")
        expect(true, group.isProjectPlaybookRoom)
        expect(true, group.isArchived)
        expect("work", group.resolvedRoomPresentation)
        expect("important_only", group.resolvedInitiativePolicy)
        expect(group, SummonRoom.parse(group.toJson()))
    }

    private fun messageStorage() {
        val sent = SummonMessage("server", "r", "user", "ok", clientId = "local")
        expect("local", sent.stableListID)
        val internal = sent.copy(content = "", senderId = "bot", details = " note ")
        expect(true, internal.isInternalOnly)
        expect("server", internal.stableListID)
        expect(false, internal.copy(card = fields("kind" to "relay")).isInternalOnly)
        expect("note", SummonMessage.parse(internal.toJson(), stored = true).details)
        expect(null, SummonTaskHandoff.parse(fields("id" to "x", "details" to "  ")))
        val task = SummonRoomTask("id", "r", "t", steps = listOf(
            SummonTaskStep("first", "a", status = "done"),
            SummonTaskStep("later", "b", status = "waiting"),
            SummonTaskStep("running", "c", status = "in_progress"),
        ))
        expect("running", task.currentStep?.id)
        expect(1, task.doneCount)
        expect("running", SummonRoomTask.parse(task.toJson())?.currentStep?.id)
    }

    private fun fieldSerialization() {
        val kept = SummonVaultField("key", value = "sample", keepExisting = true, originalKey = " old ")
        expect(null, kept.toJson()["value"].string)
        expect("old", kept.toJson()["original_key"].string)
        expect(true, kept.toJson()["keep_existing"].bool)
        expect("sample", kept.copy(keepExisting = false).toJson()["value"].string)
        val file = SummonReference.parse(fields("kind" to "workspace_file", "workspace_id" to "w", "path" to "a/b"))
        expect("/api/workspaces/w/file?path=a%2Fb", file?.path)
        expect(null, SummonReference.parse(fields("kind" to "workspace_file", "workspace_id" to "w")))
    }

    private fun webhookUrls() {
        val hook = SummonRoomWebhook.parse(fields("id" to "h", "short_path" to "/s", "bot_id" to "b"))!!
        expect("https://app.invalid/s", hook.preferredUrl("https://app.invalid/"))
        expect("/api/webhooks/h/ingest", hook.copy(shortPath = null).preferredUrl(""))
        expect("https://hub.invalid/h", hook.copy(hubUrl = "https://hub.invalid/h").preferredUrl("https://app.invalid/"))
        expect(true, hook.enabled)
        expect("b", hook.targetBotId)
    }

    private fun webhookEditor() {
        val type = Class.forName("org.lin0.relay.RoomWebhookDraft")
        val init = type.getDeclaredConstructor(SummonRoomWebhook::class.java, String::class.java)
        init.isAccessible = true
        val draft = init.newInstance(null, "bot")
        fun value(name: String) = type.getMethod("get$name").invoke(draft)
        expect("notify", value("Mode"))
        expect(true, value("PushApns"))
        expect(null, value("EventBotId"))
        type.getMethod("setMode", String::class.java).invoke(draft, "event")
        expect("bot", value("EventBotId"))
        type.getMethod("setMode", String::class.java).invoke(draft, "notify")
        expect(null, value("EventBotId"))
    }

    private fun sidebar() {
        val chat = fields("id" to "chat", "label" to "name", "shortLabel" to " Alias ", "connectionIds" to array(SummonJson.Str("c")))
        val engine = fields("id" to "exe", "engineIds" to array(SummonJson.Str("e")))
        val tanks = array(chat, engine, fields("id" to "later"))
        expect(listOf(chat), modelQuotaTanks(fields("chat" to chat)))
        expect("Alias", modelTankDisplayLabel(chat))
        expect(listOf("聊天", "主引擎"), modelQuotaSidebarSlots(fields("tanks" to tanks)).map { it.roleLabel })
        val slots = array(fields("tankId" to "missing"), fields("tankId" to "exe", "roleLabel" to "custom"))
        expect(listOf(ModelSidebarSlot(engine, "custom")), modelQuotaSidebarSlots(fields("tanks" to tanks, "sidebarSlots" to slots)))
    }

    private fun quota() {
        fun metric(item: SummonJson, getter: String): Any? {
            val result = rule("modelCardMetrics", item)!!
            return result.javaClass.getMethod(getter).invoke(result)
        }
        val windows = array(
            fields("name" to "5 hours", "durationMinutes" to 300, "remainingPercent" to 99),
            fields("name" to "5 hours", "durationMinutes" to 300, "remainingPercent" to 15, "limitId" to "primary"),
            fields("name" to "每周", "durationMinutes" to 10080, "remainingPercent" to 130, "limitId" to "codex"),
        )
        val item = fields("usage" to fields("windows" to windows))
        expect(null, metric(fields("usage" to fields("windows" to array(fields("name" to "5 hours", "remainingPercent" to 15)))), "getFiveHourPercent"))
        expect(15.0, metric(item, "getFiveHourPercent"))
        expect(100.0, metric(item, "getWeeklyPercent"))
        expect(true, metric(item, "isLow"))
        expect(true, metric(fields("status" to "error"), "isError"))
        expect(true, metric(fields("status" to "loading"), "isLoading"))
        expect("5", metric(fields("kind" to "balance", "balanceLabel" to "5"), "getBalanceText"))
    }

    private fun engineSelection() {
        val engines = listOf(
            fields("id" to "codex", "installed" to true),
            fields("id" to "agy", "installed" to false),
            fields("id" to "x", "available" to true),
            fields("id" to "claude-code", "available" to true),
        )
        expect(listOf(engines[3], engines[2], engines[0], engines[1]), rule("sortAndroidEngines", engines))
        val vision = fields("vision" to fields("status" to "unsupported"), "latencyMs" to 14)
        expect(true, rule("isVisionUnsupported", vision))
        expect("连通 14ms · 实测不支持看图，仅可用于快读/观察" to true, rule("formatModelTestNotice", vision))
    }

    private fun executions() {
        fun summary(status: String) = rule("executionReadableSummary", fields(
            "status" to status, "live_progress" to " live ", "work_summary" to "done", "waiting_summary" to "hold",
        ))
        expect("hold", summary("awaiting_input"))
        expect("live", summary("queued"))
        expect("done", summary("completed"))
        expect("a b", rule("cleanSummaryLine", " a\n  b ", "fallback"))
        expect("x".repeat(98) + "…", rule("cleanSummaryLine", "x".repeat(101), "fallback"))
        val pending = fields("request_id" to "r", "text" to "q")
        val options = SummonInputOption.options(fields(
            "pending_requests" to array(pending), "can_steer" to true, "can_continue" to true,
        ))
        expect(listOf("reply", "steer", "next"), options.map { it.kind })
        expect("r", options.first().requestId)
    }

    private fun memories() {
        expect("higher", rule("memorySummaryText", fields("summary" to "higher", "text" to "lower")))
        expect("长期记忆条目", rule("memorySummaryText", fields()))
        val room = SummonRoom.parse(fields("id" to "r", "name" to "Team"))
        val scopes = array(fields("kind" to "bot"), fields("kind" to "room", "id" to "r"))
        expect("全群通用 · 仅限 Team", rule("memoryScopeLabel", fields("applies_to" to scopes), listOf(room)))
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val cases = listOf(
            ::roomPolicies, ::messageStorage, ::fieldSerialization, ::webhookUrls, ::webhookEditor,
            ::sidebar, ::quota, ::engineSelection, ::executions, ::memories,
        )
        for (test in cases) {
            test()
            println("PASS ${test.name}")
        }
    }
}
