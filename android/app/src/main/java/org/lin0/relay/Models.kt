package org.lin0.relay

data class SummonAvatar(
    val shape: String = "cercle",
    val color: String = "#7D824B",
    val image: String? = null,
    val secondary: String? = null,
    val ink: String? = null,
    val paper: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "shape" to SummonJson.Str(shape),
        "color" to SummonJson.Str(color),
        "image" to (image?.let { SummonJson.Str(it) } ?: SummonJson.Null),
        "secondary" to (secondary?.let { SummonJson.Str(it) } ?: SummonJson.Null),
        "ink" to (ink?.let { SummonJson.Str(it) } ?: SummonJson.Null),
        "paper" to (paper?.let { SummonJson.Str(it) } ?: SummonJson.Null),
    )

    companion object {
        val shapes = PaperLibrary.ids.zip(PaperLibrary.names)

        fun parse(json: SummonJson): SummonAvatar = SummonAvatar(
            shape = json["shape"].string ?: "cercle",
            color = json["color"].string ?: "#7D824B",
            image = json["image"].string,
            secondary = json["secondary"].string,
            ink = json["ink"].string,
            paper = json["paper"].string,
        )

        fun defaultFor(id: String): SummonAvatar {
            var value = 5381L
            for (character in id.codePoints().toArray()) value = ((value * 33) xor character.toLong()) and 0xFFFFFFFFL
            val role = when(id) { "bot-engineer" -> "squircle"; "bot-components" -> "hexagone"; "bot-qa" -> "nuage"; else -> PaperLibrary.ids[(value % PaperLibrary.ids.size).toInt()] }
            return SummonAvatar(shape=role, color=PaperLibrary.defaultColors[PaperLibrary.ids.indexOf(role)])
        }
    }
}

data class SummonReference(
    val kind: String,
    val id: String,
    val workspaceId: String? = null,
    val filePath: String? = null,
) {
    val path: String?
        get() {
            if (kind == "workspace_file" && !workspaceId.isNullOrBlank() && !filePath.isNullOrBlank()) {
                return "/api/workspaces/${SummonApiClient.component(workspaceId)}/file?path=${SummonApiClient.component(filePath)}"
            }
            val part = SummonApiClient.component(id)
            return when (kind) {
                "session", "conversation" -> "/api/executions/$kind/$part"
                "file" -> "/api/files/$part"
                "room" -> "/api/rooms/$part"
                "bot" -> "/api/bots/$part"
                "call" -> "/api/calls/$part"
                "workspace" -> "/api/workspaces/$part"
                else -> null
            }
        }

    fun toJson(): SummonJson = if (kind == "workspace_file" && !workspaceId.isNullOrBlank() && !filePath.isNullOrBlank()) {
        SummonJson.obj("kind" to SummonJson.Str(kind), "workspace_id" to SummonJson.Str(workspaceId), "path" to SummonJson.Str(filePath))
    } else {
        SummonJson.obj("kind" to SummonJson.Str(kind), "id" to SummonJson.Str(id))
    }

    companion object {
        fun parse(json: SummonJson): SummonReference? {
            val kind = json["kind"].string ?: return null
            if (kind == "workspace_file") {
                val wsId = json["workspace_id"].string?.takeIf { it.isNotEmpty() } ?: return null
                val relPath = json["path"].string?.takeIf { it.isNotEmpty() } ?: return null
                return SummonReference(kind = kind, id = "$wsId:$relPath", workspaceId = wsId, filePath = relPath)
            }
            val id = json["id"].string?.takeIf { it.isNotEmpty() } ?: return null
            return SummonReference(kind, id)
        }
    }
}

data class SummonBot(
    val id: String,
    val name: String,
    val instructions: String?,
    val model: SummonJson,
    val revision: Int?,
    val enabled: Boolean?,
    val control: SummonJson,
    val avatar: SummonAvatar?,
    val memoryItems: List<SummonJson> = emptyList(),
    val activity: String? = null,
    val roleId: String? = null,
    val homeRoomId: String? = null,
) {
    val isPaused: Boolean get() = enabled == false || control["state"].string == "paused" || activity == "paused"
    val resolvedAvatar: SummonAvatar get() = avatar ?: SummonAvatar.defaultFor(id)

    fun toJson(): SummonJson = SummonJson.obj(
        "id" to SummonJson.Str(id), "name" to SummonJson.Str(name),
        "instructions" to instructions.strOrNull(), "model" to model,
        "revision" to revision.numOrNull(), "enabled" to (enabled?.let(SummonJson::Bool) ?: SummonJson.Null),
        "control" to control,
        "avatar" to (avatar?.toJson() ?: SummonJson.Null),
        "memory_items" to SummonJson.Arr(memoryItems),
        "activity" to activity.strOrNull(),
        "role_id" to roleId.strOrNull(),
        "home_room_id" to homeRoomId.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonBot {
            val id = json["id"].string ?: throw SummonApiException.invalidResponse
            return SummonBot(id, json["name"].string ?: id, json["instructions"].string, json["model"], json["revision"].int,
                json["enabled"].bool, json["control"],
                json["avatar"].takeIf { it.obj != null }?.let(SummonAvatar::parse),
                json["memory_items"].array.orEmpty(),
                json["activity"].string,
                json["role_id"].string,
                json["home_room_id"].string)
        }
    }
}

data class SummonAttachment(
    val id: String,
    val name: String,
    val mimeType: String,
    val size: Int,
    val revision: Int? = null,
    val url: String? = null,
    val previewUrl: String? = null,
    val unavailable: Boolean = false,
    val staged: Boolean = false,
) {
    val downloadPath: String
        get() {
            val part = SummonApiClient.component(id)
            return if (url?.startsWith("/api/files/") == true) url else "/api/attachments/$part"
        }

    val isImage: Boolean
        get() = !unavailable && (
            !previewUrl.isNullOrBlank()
                || mimeType.lowercase().startsWith("image/")
                || isImageFileName(name)
        )

    val resolvedPreviewPath: String?
        get() {
            if (unavailable) return null
            if (!previewUrl.isNullOrBlank()) return previewUrl
            if (!isImage) return null
            if (url?.startsWith("/api/files/") == true) {
                return url + (if (url.contains("?")) "&" else "?") + "preview=1"
            }
            return "/api/attachments/${SummonApiClient.component(id)}/preview"
        }

    fun toJson(): SummonJson = SummonJson.obj(
        "id" to SummonJson.Str(id), "name" to SummonJson.Str(name),
        "mimeType" to SummonJson.Str(mimeType), "size" to size.numOrNull(),
        "revision" to revision.numOrNull(),
        "url" to url.strOrNull(), "previewUrl" to previewUrl.strOrNull(),
        "unavailable" to SummonJson.Bool(unavailable), "staged" to SummonJson.Bool(staged),
    )

    companion object {
        fun isImageFileName(name: String): Boolean {
            val lower = name.trim().lowercase()
            return lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                || lower.endsWith(".webp") || lower.endsWith(".gif")
        }

        fun parse(json: SummonJson): SummonAttachment = SummonAttachment(
            id = json["id"].string ?: throw SummonApiException.invalidResponse,
            name = json["name"].string ?: "附件",
            mimeType = json["mimeType"].string ?: "application/octet-stream",
            size = json["size"].int ?: 0,
            revision = json["revision"].int,
            url = json["url"].string,
            previewUrl = json["previewUrl"].string,
            unavailable = json["unavailable"].bool == true,
            staged = json["staged"].bool == true,
        )
    }
}

data class SummonMessageAck(
    val botId: String,
    val label: String = "收到",
    val at: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "botId" to SummonJson.Str(botId),
        "label" to SummonJson.Str(label),
        "at" to at.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonMessageAck? {
            val botId = json["botId"].string?.takeIf { it.isNotBlank() } ?: return null
            return SummonMessageAck(
                botId = botId,
                label = json["label"].string?.takeIf { it.isNotBlank() } ?: "收到",
                at = json["at"].string,
            )
        }
    }
}

data class SummonDeliveryMeta(
    val resultId: String,
    val resultRevision: Int = 1,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "result_id" to SummonJson.Str(resultId),
        "result_revision" to SummonJson.Num(resultRevision.toDouble()),
    )

    companion object {
        fun parse(json: SummonJson): SummonDeliveryMeta? {
            if (json.obj == null) return null
            val rid = json["result_id"].string?.takeIf { it.isNotBlank() } ?: return null
            return SummonDeliveryMeta(rid, (json["result_revision"].int ?: 1).coerceAtLeast(1))
        }
    }
}

data class SummonMessage(
    val id: String,
    val roomId: String,
    val senderId: String,
    val content: String,
    val attachments: List<SummonAttachment> = emptyList(),
    val references: List<SummonReference> = emptyList(),
    val mentions: List<String> = emptyList(),
    val replyTo: String? = null,
    val clientId: String? = null,
    val createdAt: String? = null,
    val sequence: Int? = null,
    val prompt: SummonJson? = null,
    val promptResponse: SummonJson? = null,
    val promptAnswer: SummonJson? = null,
    val taskId: String? = null,
    val details: String? = null,
    val internalOnly: Boolean = false,
    val awaitingReply: Boolean = false,
    val acks: List<SummonMessageAck> = emptyList(),
    val senderName: String? = null,
    val card: SummonJson? = null,
    val deliveryMeta: SummonDeliveryMeta? = null,
) {
    val effectiveDeliveryMeta: SummonDeliveryMeta?
        get() = deliveryMeta ?: card?.get("delivery_meta")?.let(SummonDeliveryMeta::parse)
    val isOwn: Boolean get() = senderId == "user"
    val stableListID: String get() = if (isOwn) (clientId ?: id) else id
    val trimmedDetails: String? get() = details?.trim()?.takeIf { it.isNotEmpty() }
    val isInternalOnly: Boolean
        get() = card == null && (internalOnly || (
            content.isBlank()
                && trimmedDetails != null
                && attachments.isEmpty()
                && prompt == null
                && promptResponse == null
            ))

    fun toJson(): SummonJson = SummonJson.obj(
        "id" to SummonJson.Str(id), "roomId" to SummonJson.Str(roomId), "senderId" to SummonJson.Str(senderId),
        "senderName" to senderName.strOrNull(),
        "content" to SummonJson.Str(content), "attachments" to SummonJson.Arr(attachments.map(SummonAttachment::toJson)),
        "references" to SummonJson.Arr(references.map(SummonReference::toJson)), "mentions" to mentions.toJsonStrings(),
        "replyTo" to replyTo.strOrNull(), "clientId" to clientId.strOrNull(), "createdAt" to createdAt.strOrNull(),
        "sequence" to sequence.numOrNull(),
        "prompt" to (prompt ?: SummonJson.Null),
        "promptResponse" to (promptResponse ?: SummonJson.Null),
        "promptAnswer" to (promptAnswer ?: SummonJson.Null),
        "card" to (card ?: SummonJson.Null),
        "delivery_meta" to (deliveryMeta?.toJson() ?: SummonJson.Null),
        "taskId" to taskId.strOrNull(),
        "details" to details.strOrNull(),
        "internalOnly" to SummonJson.Bool(isInternalOnly),
        "awaitingReply" to SummonJson.Bool(awaitingReply),
        "acks" to SummonJson.Arr(acks.map(SummonMessageAck::toJson)),
    )

    companion object {
        fun parse(json: SummonJson, stored: Boolean = false): SummonMessage = SummonMessage(
            id = json["id"].string ?: throw SummonApiException.invalidResponse,
            roomId = json["roomId"].string ?: throw SummonApiException.invalidResponse,
            senderId = json["senderId"].string ?: "platform",
            senderName = json["senderName"].string,
            content = json["content"].string.orEmpty(),
            attachments = json["attachments"].array.orEmpty().map(SummonAttachment::parse),
            references = json["references"].array.orEmpty().mapNotNull(SummonReference::parse),
            mentions = json["mentions"].array?.mapNotNull { it.string }
                ?: (if (stored) listOfNotNull(json["toBotId"].string) else emptyList()),
            replyTo = json["replyTo"].string,
            clientId = json["clientId"].string,
            createdAt = json["createdAt"].string,
            sequence = json["sequence"].int,
            prompt = json["prompt"].takeIf { it.obj != null },
            promptResponse = json["promptResponse"].takeIf { it.obj != null },
            promptAnswer = json["promptAnswer"].takeIf { it.obj != null },
            card = json["card"].takeIf { it.obj != null },
            deliveryMeta = SummonDeliveryMeta.parse(json["delivery_meta"]),
            taskId = json["taskId"].string ?: json["task_id"].string,
            details = json["details"].string?.trim()?.takeIf { it.isNotEmpty() },
            internalOnly = json["internalOnly"].bool == true || json["internal_only"].bool == true,
            awaitingReply = json["awaitingReply"].bool == true || json["awaiting_reply"].bool == true,
            acks = json["acks"].array.orEmpty().mapNotNull(SummonMessageAck::parse),
        )
    }
}

data class SummonTaskHandoff(
    val id: String,
    val senderId: String,
    val senderName: String? = null,
    val details: String,
    val createdAt: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "id" to SummonJson.Str(id),
        "sender_id" to SummonJson.Str(senderId),
        "sender_name" to senderName.strOrNull(),
        "details" to SummonJson.Str(details),
        "created_at" to createdAt.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonTaskHandoff? {
            if (json.obj == null) return null
            val id = json["id"].string ?: return null
            val details = json["details"].string?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return SummonTaskHandoff(
                id = id,
                senderId = json["sender_id"].string ?: json["senderId"].string ?: "platform",
                senderName = json["sender_name"].string ?: json["senderName"].string,
                details = details,
                createdAt = json["created_at"].string ?: json["createdAt"].string,
            )
        }
    }
}

data class SummonTaskStep(
    val id: String,
    val title: String,
    val owner: String? = null,
    val status: String = "pending",
    val note: String? = null,
    val gateHint: String? = null,
    val updatedAt: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "id" to SummonJson.Str(id),
        "title" to SummonJson.Str(title),
        "owner" to owner.strOrNull(),
        "status" to SummonJson.Str(status),
        "note" to note.strOrNull(),
        "gate_hint" to gateHint.strOrNull(),
        "updated_at" to updatedAt.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonTaskStep? {
            val id = json["id"].string ?: return null
            val title = json["title"].string ?: return null
            return SummonTaskStep(
                id = id,
                title = title,
                owner = json["owner"].string,
                status = json["status"].string ?: "pending",
                note = json["note"].string,
                gateHint = json["gate_hint"].string?.takeIf { it.isNotBlank() },
                updatedAt = json["updated_at"].string,
            )
        }
    }
}

data class SummonTaskProgress(
    val done: Int? = null,
    val total: Int? = null,
    val currentStepId: String? = null,
    val currentStepIndex: Int? = null,
    val currentStepTitle: String? = null,
    val currentStepOwner: String? = null,
    val currentStepStatus: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "done" to done.numOrNull(),
        "total" to total.numOrNull(),
        "current_step_id" to currentStepId.strOrNull(),
        "current_step_index" to currentStepIndex.numOrNull(),
        "current_step_title" to currentStepTitle.strOrNull(),
        "current_step_owner" to currentStepOwner.strOrNull(),
        "current_step_status" to currentStepStatus.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonTaskProgress? {
            if (json.obj == null) return null
            return SummonTaskProgress(
                done = json["done"].int,
                total = json["total"].int,
                currentStepId = json["current_step_id"].string,
                currentStepIndex = json["current_step_index"].int,
                currentStepTitle = json["current_step_title"].string,
                currentStepOwner = json["current_step_owner"].string,
                currentStepStatus = json["current_step_status"].string,
            )
        }
    }
}

data class SummonTaskMilestone(
    val text: String,
    val at: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "text" to SummonJson.Str(text),
        "at" to at.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonTaskMilestone? {
            val text = json["text"].string?.takeIf { it.isNotBlank() } ?: return null
            return SummonTaskMilestone(text = text, at = json["at"].string)
        }
    }
}

data class SummonTaskAlert(
    val severity: String = "warning",
    val summary: String,
    val suggestion: String? = null,
    val at: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "severity" to SummonJson.Str(severity),
        "summary" to SummonJson.Str(summary),
        "suggestion" to suggestion.strOrNull(),
        "at" to at.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonTaskAlert? {
            if (json.obj == null) return null
            if (json["resolved"].bool == true) return null
            val summary = json["summary"].string?.takeIf { it.isNotBlank() } ?: return null
            return SummonTaskAlert(
                severity = json["severity"].string ?: "warning",
                summary = summary,
                suggestion = json["suggested_action"].string ?: json["suggestion"].string,
                at = json["at"].string,
            )
        }
    }
}

data class SummonTaskGate(
    val gateId: String? = null,
    val gateRevision: Int? = null,
    val stageId: String? = null,
    val total: Int? = null,
    val current: Int? = null,
    val label: String? = null,
    val reason: String? = null,
    val locked: Boolean = false,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "gate_id" to gateId.strOrNull(),
        "gate_revision" to gateRevision.numOrNull(),
        "stage_id" to stageId.strOrNull(),
        "total" to total.numOrNull(),
        "current" to current.numOrNull(),
        "label" to label.strOrNull(),
        "reason" to reason.strOrNull(),
        "locked" to SummonJson.Bool(locked),
    )

    companion object {
        fun parse(json: SummonJson): SummonTaskGate? {
            if (json.obj == null) return null
            return SummonTaskGate(
                gateId = json["gate_id"].string,
                gateRevision = json["gate_revision"].int,
                stageId = json["stage_id"].string,
                total = json["total"].int,
                current = json["current"].int,
                label = json["label"].string,
                reason = json["reason"].string,
                locked = json["locked"].bool == true,
            )
        }
    }
}

data class SummonTaskLiveness(
    val state: String? = null,
    val hasLiveWork: Boolean = false,
    val liveSessionCount: Int = 0,
    val silentMs: Long? = null,
    val activityText: String? = null,
) {
    fun toJson(): SummonJson = SummonJson.obj(
        "state" to state.strOrNull(),
        "has_live_work" to SummonJson.Bool(hasLiveWork),
        "live_session_count" to SummonJson.Num(liveSessionCount.toDouble()),
        "silent_ms" to (silentMs?.let { SummonJson.Num(it.toDouble()) } ?: SummonJson.Null),
        "activity_text" to activityText.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonTaskLiveness? {
            if (json.obj == null) return null
            return SummonTaskLiveness(
                state = json["state"].string,
                hasLiveWork = json["has_live_work"].bool == true,
                liveSessionCount = json["live_session_count"].int ?: 0,
                silentMs = json["silent_ms"].long,
                activityText = json["activity_text"].string,
            )
        }
    }
}

data class SummonOpenPrompt(
    val messageId: String,
    val kind: String? = null,
    val title: String? = null,
    val preview: String? = null,
    val taskId: String? = null,
    val senderId: String? = null,
    val senderName: String? = null,
) {
    companion object {
        fun parse(json: SummonJson): SummonOpenPrompt? {
            val messageId = json["message_id"].string ?: return null
            return SummonOpenPrompt(
                messageId = messageId,
                kind = json["kind"].string,
                title = json["title"].string,
                preview = json["preview"].string,
                taskId = json["task_id"].string,
                senderId = json["sender_id"].string,
                senderName = json["sender_name"].string,
            )
        }
    }
}

data class SummonRoomWorkWakeup(
    val id: String,
    val botId: String,
    val botName: String? = null,
    val taskId: String? = null,
    val note: String? = null,
    val intervalMs: Long? = null,
    val nextDue: Long? = null,
    val revision: Int? = null,
) {
    companion object {
        fun parse(json: SummonJson): SummonRoomWorkWakeup? {
            val id = json["id"].string ?: return null
            val botId = json["bot_id"].string ?: return null
            return SummonRoomWorkWakeup(
                id = id,
                botId = botId,
                botName = json["bot_name"].string,
                taskId = json["task_id"].string,
                note = json["note"].string,
                intervalMs = json["interval_ms"].long,
                nextDue = json["next_due"].long,
                revision = json["revision"].int,
            )
        }
    }
}

data class SummonRoomWorkSummary(
    val visible: Boolean = false,
    val tone: String = "idle",
    val live: Boolean = false,
    val title: String = "",
    val progress: String? = null,
    val detail: String? = null,
    val startedAt: Long? = null,
    val silentMs: Long? = null,
    val railPct: Double? = null,
) {
    val isWarn: Boolean get() = tone == "warn"

    companion object {
        fun parse(json: SummonJson): SummonRoomWorkSummary? {
            if (json.obj == null) return null
            return SummonRoomWorkSummary(
                visible = json["visible"].bool == true,
                tone = json["tone"].string ?: "idle",
                live = json["live"].bool == true,
                title = json["title"].string.orEmpty(),
                progress = json["progress"].string,
                detail = json["detail"].string,
                startedAt = json["started_at"].long,
                silentMs = json["silent_ms"].long,
                railPct = json["rail_pct"].double,
            )
        }
    }
}

data class SummonRoomWorkState(
    val stopEpoch: Int = 0,
    val tasks: List<SummonRoomTask>? = null,
    val liveExecutions: List<SummonJson> = emptyList(),
    val activeWakeups: List<SummonRoomWorkWakeup> = emptyList(),
    val openPrompts: List<SummonOpenPrompt> = emptyList(),
    val summary: SummonRoomWorkSummary? = null,
) {
    companion object {
        fun parse(json: SummonJson): SummonRoomWorkState? {
            if (json.obj == null) return null
            return SummonRoomWorkState(
                stopEpoch = json["stop_epoch"].int ?: 0,
                tasks = json["tasks"].array?.mapNotNull(SummonRoomTask::parse),
                liveExecutions = json["live_executions"].array.orEmpty(),
                activeWakeups = json["active_wakeups"].array.orEmpty().mapNotNull(SummonRoomWorkWakeup::parse),
                openPrompts = json["open_prompts"].array.orEmpty().mapNotNull(SummonOpenPrompt::parse),
                summary = SummonRoomWorkSummary.parse(json["summary"]),
            )
        }
    }
}

data class SummonRoomTask(
    val id: String,
    val roomId: String,
    val title: String,
    val doneCriteria: String? = null,
    val status: String = "active",
    val runtimeStatus: String? = null,
    val runtimeReason: String? = null,
    val waitingReason: String? = null,
    val ownerBotId: String? = null,
    val progress: SummonTaskProgress? = null,
    val gate: SummonTaskGate? = null,
    val liveness: SummonTaskLiveness? = null,
    val sessionIds: List<String> = emptyList(),
    val steps: List<SummonTaskStep> = emptyList(),
    val stalled: Boolean = false,
    val stallReason: String? = null,
    val liveSummary: String? = null,
    val liveSummaryScope: String? = null,
    val milestones: List<SummonTaskMilestone> = emptyList(),
    val handoffs: List<SummonTaskHandoff> = emptyList(),
    val observerAlert: SummonTaskAlert? = null,
    val goalRevision: Int? = null,
    val revision: Int? = null,
    val createdAt: String? = null,
    val updatedAt: String? = null,
) {
    val isWaiting: Boolean get() = status == "waiting"
    val isGateLocked: Boolean get() = gate?.locked == true
    val effectiveRuntimeStatus: String?
        get() = runtimeStatus?.takeIf { it.isNotBlank() }
    val doneCount: Int get() = steps.count { it.status == "done" || it.status == "skipped" }
    val totalCount: Int get() = steps.size
    val currentStep: SummonTaskStep?
        get() = steps.firstOrNull { it.status == "in_progress" }
            ?: steps.firstOrNull { it.status == "waiting" || it.status == "blocked" }
            ?: steps.firstOrNull { it.status == "pending" }
            ?: steps.lastOrNull()
    val currentStepIndex: Int
        get() {
            val active = currentStep ?: return totalCount
            val idx = steps.indexOfFirst { it.id == active.id }
            return if (idx >= 0) idx + 1 else totalCount
        }

    fun toJson(): SummonJson = SummonJson.obj(
        "id" to SummonJson.Str(id),
        "room_id" to SummonJson.Str(roomId),
        "title" to SummonJson.Str(title),
        "done_criteria" to doneCriteria.strOrNull(),
        "status" to SummonJson.Str(status),
        "runtime_status" to runtimeStatus.strOrNull(),
        "runtime_reason" to runtimeReason.strOrNull(),
        "waiting_reason" to waitingReason.strOrNull(),
        "owner_bot_id" to ownerBotId.strOrNull(),
        "progress" to (progress?.toJson() ?: SummonJson.Null),
        "gate" to (gate?.toJson() ?: SummonJson.Null),
        "liveness" to (liveness?.toJson() ?: SummonJson.Null),
        "session_ids" to sessionIds.toJsonStrings(),
        "steps" to SummonJson.Arr(steps.map(SummonTaskStep::toJson)),
        "stalled" to SummonJson.Bool(stalled),
        "stall_reason" to stallReason.strOrNull(),
        "live_summary" to liveSummary.strOrNull(),
        "live_summary_scope" to liveSummaryScope.strOrNull(),
        "milestones" to SummonJson.Arr(milestones.map(SummonTaskMilestone::toJson)),
        "handoffs" to SummonJson.Arr(handoffs.map(SummonTaskHandoff::toJson)),
        "alert" to (observerAlert?.toJson() ?: SummonJson.Null),
        "goal_revision" to goalRevision.numOrNull(),
        "revision" to revision.numOrNull(),
        "created_at" to createdAt.strOrNull(),
        "updated_at" to updatedAt.strOrNull(),
    )

    companion object {
        fun parse(json: SummonJson): SummonRoomTask? {
            if (json.obj == null) return null
            val id = json["id"].string ?: json["room_id"].string ?: return null
            val title = json["title"].string ?: return null
            return SummonRoomTask(
                id = id,
                roomId = json["room_id"].string ?: id,
                title = title,
                doneCriteria = json["done_criteria"].string,
                status = json["status"].string ?: "active",
                runtimeStatus = json["runtime_status"].string,
                runtimeReason = json["runtime_reason"].string,
                waitingReason = json["waiting_reason"].string,
                ownerBotId = json["owner_bot_id"].string,
                progress = SummonTaskProgress.parse(json["progress"]),
                gate = SummonTaskGate.parse(json["gate"]),
                liveness = SummonTaskLiveness.parse(json["liveness"]),
                sessionIds = json["session_ids"].array.orEmpty().mapNotNull { it.string },
                steps = json["steps"].array.orEmpty().mapNotNull(SummonTaskStep::parse),
                stalled = json["stalled"].bool == true,
                stallReason = json["stall_reason"].string,
                liveSummary = json["live_summary"].string,
                liveSummaryScope = json["live_summary_scope"].string,
                milestones = json["milestones"].array.orEmpty().mapNotNull(SummonTaskMilestone::parse),
                handoffs = json["handoffs"].array.orEmpty().mapNotNull(SummonTaskHandoff::parse),
                observerAlert = SummonTaskAlert.parse(json["alert"]) ?: SummonTaskAlert.parse(json["observer_alert"]),
                goalRevision = json["goal_revision"].int,
                revision = json["revision"].int,
                createdAt = json["created_at"].string,
                updatedAt = json["updated_at"].string,
            )
        }
    }
}

data class SummonVaultField(
    val key: String,
    val label: String? = null,
    val value: String? = null,
    val secret: Boolean = true,
    val envName: String? = null,
    val placeholder: String? = null,
    val hasValue: Boolean = true,
    val masked: Boolean = false,
    val keepExisting: Boolean = false,
    val originalKey: String? = null,
) {
    val displayLabel: String get() = label?.takeIf { it.isNotBlank() } ?: key
    fun toJson(): SummonJson = SummonJson.Obj(buildMap {
        put("key", SummonJson.Str(key))
        put("label", SummonJson.Str(displayLabel))
        if (keepExisting) {
            put("keep_existing", SummonJson.Bool(true))
        } else {
            put("value", SummonJson.Str(value.orEmpty()))
        }
        originalKey?.trim()?.takeIf { it.isNotEmpty() }?.let { put("original_key", SummonJson.Str(it)) }
        put("secret", SummonJson.Bool(secret))
        envName?.trim()?.takeIf { it.isNotEmpty() }?.let { put("env_name", SummonJson.Str(it)) }
    })

    companion object {
        fun parse(json: SummonJson): SummonVaultField? {
            val key = json["key"].string?.takeIf { it.isNotBlank() } ?: return null
            return SummonVaultField(
                key = key,
                label = json["label"].string,
                value = json["value"].string,
                secret = json["secret"].bool != false,
                envName = json["env_name"].string,
                placeholder = json["placeholder"].string,
                hasValue = json["has_value"].bool != false,
                masked = json["masked"].bool == true,
            )
        }
    }
}

data class SummonVaultItem(
    val id: String,
    val name: String,
    val category: String = "custom",
    val note: String? = null,
    val fields: List<SummonVaultField> = emptyList(),
    val updatedAt: String? = null,
    val allowedHosts: List<String> = emptyList(),
    val baseUrl: String? = null,
) {
    val displayCategory: String
        get() = when (category) {
            "account" -> "账号密码"
            "ssh", "server" -> "SSH / 服务器"
            "api", "token" -> "API / Token"
            "url" -> "链接地址"
            "env" -> "环境变量"
            else -> "其他凭据"
        }

    companion object {
        fun parse(json: SummonJson): SummonVaultItem? {
            val id = json["id"].string?.takeIf { it.isNotBlank() } ?: return null
            val name = json["name"].string?.takeIf { it.isNotBlank() } ?: id
            return SummonVaultItem(
                id = id,
                name = name,
                category = json["category"].string?.takeIf { it.isNotBlank() } ?: "custom",
                note = json["note"].string,
                fields = json["fields"].array.orEmpty().mapNotNull(SummonVaultField::parse),
                updatedAt = json["updated_at"].string,
                allowedHosts = json["http_policy"]["allowed_hosts"].array.orEmpty().mapNotNull { it.string },
                baseUrl = json["http_policy"]["base_url"].string,
            )
        }
    }
}

data class SummonRoomWebhook(
    val id: String,
    val shortId: String? = null,
    val roomId: String,
    val name: String,
    val mode: String = "notify",
    val targetBotId: String? = null,
    val instructions: String? = null,
    val pushApns: Boolean = true,
    val enabled: Boolean = true,
    val tokenPreview: String? = null,
    val ingestPath: String? = null,
    val shortPath: String? = null,
    val hubUrl: String? = null,
    val lastReceivedAt: String? = null,
    val lastStatus: String? = null,
    val receiveCount: Int = 0,
) {
    fun preferredUrl(fallbackBase: String): String {
        if (!hubUrl.isNullOrBlank()) return hubUrl
        val base = fallbackBase.trimEnd('/')
        val path = shortPath ?: ingestPath ?: "/api/webhooks/$id/ingest"
        return if (base.isNotEmpty()) base + path else path
    }

    companion object {
        fun parse(json: SummonJson): SummonRoomWebhook? {
            if (json.obj == null) return null
            val id = json["id"].string ?: return null
            return SummonRoomWebhook(
                id = id,
                shortId = json["short_id"].string,
                roomId = json["room_id"].string.orEmpty(),
                name = json["name"].string ?: "Webhook",
                mode = json["mode"].string ?: "notify",
                targetBotId = json["bot_id"].string ?: json["target_bot_id"].string,
                instructions = json["instructions"].string,
                pushApns = json["push_apns"].bool != false,
                enabled = json["enabled"].bool != false,
                tokenPreview = json["token_preview"].string,
                ingestPath = json["ingest_path"].string ?: "/api/webhooks/$id/ingest",
                shortPath = json["short_path"].string,
                hubUrl = json["hub_url"].string,
                lastReceivedAt = json["last_triggered_at"].string ?: json["last_received_at"].string,
                lastStatus = json["last_status"].string,
                receiveCount = json["trigger_count"].int ?: json["receive_count"].int ?: 0,
            )
        }
    }
}

data class SummonWebhookLog(
    val id: String,
    val at: String? = null,
    val source: String? = null,
    val status: String? = null,
    val httpStatus: Int? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
    val queuedAt: String? = null,
    val preview: String? = null,
) {
    companion object {
        fun parse(json: SummonJson): SummonWebhookLog? {
            if (json.obj == null) return null
            val id = json["id"].string ?: return null
            return SummonWebhookLog(
                id = id,
                at = json["at"].string,
                source = json["source"].string,
                status = json["status"].string,
                httpStatus = json["http_status"].int,
                errorCode = json["error_code"].string,
                errorMessage = json["error_message"].string,
                queuedAt = json["queued_at"].string,
                preview = json["preview"].string,
            )
        }
    }
}

data class SummonWebhookSecret(
    val webhook: SummonRoomWebhook,
    val token: String? = null,
    val hubUrl: String? = null,
    val curlExample: String? = null,
    val title: String = "Webhook 已创建",
)

data class SummonPendingPrompt(
    val kind: String,
    val messageId: String,
    val sequence: Int? = null,
    val senderId: String? = null,
    val senderName: String? = null,
    val title: String? = null,
    val preview: String? = null,
    val content: String? = null,
    val createdAt: String? = null,
    val taskId: String? = null,
    val prompt: SummonJson? = null,
    val count: Int = 1,
) {
    val isStrongConfirm: Boolean get() = kind in setOf("confirm", "permission", "secret")

    fun toJson(): SummonJson = SummonJson.obj(
        "kind" to SummonJson.Str(kind),
        "message_id" to SummonJson.Str(messageId),
        "sequence" to sequence.numOrNull(),
        "sender_id" to senderId.strOrNull(),
        "sender_name" to senderName.strOrNull(),
        "title" to title.strOrNull(),
        "preview" to preview.strOrNull(),
        "content" to content.strOrNull(),
        "created_at" to createdAt.strOrNull(),
        "task_id" to taskId.strOrNull(),
        "prompt" to (prompt ?: SummonJson.Null),
        "count" to SummonJson.Num(count.toDouble()),
    )

    companion object {
        fun parse(json: SummonJson): SummonPendingPrompt? {
            if (json.obj == null) return null
            val kind = json["kind"].string ?: return null
            val msgId = json["message_id"].string ?: return null
            return SummonPendingPrompt(
                kind = kind,
                messageId = msgId,
                sequence = json["sequence"].int,
                senderId = json["sender_id"].string,
                senderName = json["sender_name"].string,
                title = json["title"].string,
                preview = json["preview"].string,
                content = json["content"].string,
                createdAt = json["created_at"].string,
                taskId = json["task_id"].string,
                prompt = json["prompt"].takeIf { it.obj != null },
                count = json["count"].int ?: 1,
            )
        }
    }
}

data class SummonRoom(
    val id: String,
    val name: String,
    val members: List<String>,
    val pins: List<SummonReference>,
    val revision: Int?,
    val lastMessage: SummonMessage?,
    val createdAt: String?,
    val updatedAt: String?,
    val deletable: Boolean = false,
    val archivable: Boolean = false,
    val archivedAt: String? = null,
    val leadBotId: String? = null,
    val initiativePolicy: String? = null,
    val roomPresentation: String? = null,
    val autoTitlePending: Boolean = false,
    val pendingPrompt: SummonPendingPrompt? = null,
    val pendingPrompts: List<SummonPendingPrompt> = emptyList(),
    val mode: String? = null,
    val tasks: List<SummonRoomTask> = emptyList(),
    val workState: SummonRoomWorkState? = null,
    val activities: List<SummonRoomActivity>? = null,
) {
    val isHub: Boolean get() = id == SUMMON_HUB_ROOM_ID
    val isMaintenance: Boolean get() = id == BOT_MAINTENANCE_ROOM_ID
    val isProjectPlaybookRoom: Boolean get() = isGroup && !isHub && !isMaintenance
    val isArchived: Boolean get() = !archivedAt.isNullOrBlank()
    val resolvedInitiativePolicy: String get() = when (initiativePolicy) {
        "important_only", "ambient", "off" -> initiativePolicy
        else -> if (isHub) "ambient" else "important_only"
    }
    val resolvedRoomPresentation: String get() = when (roomPresentation) {
        "work", "companion" -> roomPresentation
        else -> if (isHub) "companion" else "work"
    }
    val isCompanion: Boolean get() = resolvedRoomPresentation == "companion"
    val isGroup: Boolean get() = if (mode != null) mode != "direct" else members.size != 2 || "user" !in members

    fun toJson(): SummonJson = SummonJson.obj(
        "id" to SummonJson.Str(id), "name" to SummonJson.Str(name), "members" to members.toJsonStrings(),
        "mode" to mode.strOrNull(),
        "deletable" to SummonJson.Bool(deletable),
        "archivable" to SummonJson.Bool(archivable),
        "archived_at" to archivedAt.strOrNull(),
        "lead_bot_id" to leadBotId.strOrNull(),
        "initiative_policy" to initiativePolicy.strOrNull(),
        "room_presentation" to roomPresentation.strOrNull(),
        "auto_title_pending" to SummonJson.Bool(autoTitlePending),
        "pending_prompt" to (pendingPrompt?.toJson() ?: SummonJson.Null),
        "pending_prompts" to SummonJson.Arr(pendingPrompts.map(SummonPendingPrompt::toJson)),
        "pins" to SummonJson.Arr(pins.map(SummonReference::toJson)), "revision" to revision.numOrNull(),
        "lastMessage" to (lastMessage?.toJson() ?: SummonJson.Null),
        "tasks" to SummonJson.Arr(tasks.map(SummonRoomTask::toJson)),
        "createdAt" to createdAt.strOrNull(), "updatedAt" to updatedAt.strOrNull(),
    )

    companion object {
        const val SUMMON_HUB_ROOM_ID = "room-default-summon"
        const val BOT_MAINTENANCE_ROOM_ID = "room-default-bot-maintenance"

        fun parse(json: SummonJson, stored: Boolean = false): SummonRoom = SummonRoom(
            deletable = json["deletable"].bool == true,
            archivable = json["archivable"].bool == true,
            archivedAt = json["archived_at"].string,
            id = json["id"].string ?: throw SummonApiException.invalidResponse,
            name = json["name"].string ?: "会话",
            members = json["members"].array.orEmpty().mapNotNull { it.string },
            pins = json["pins"].array.orEmpty().mapNotNull(SummonReference::parse),
            revision = json["revision"].int,
            lastMessage = json["lastMessage"].takeIf { it.obj != null }?.let { SummonMessage.parse(it, stored) },
            createdAt = json["createdAt"].string,
            updatedAt = json["updatedAt"].string,
            leadBotId = json["lead_bot_id"].string,
            initiativePolicy = json["initiative_policy"].string,
            roomPresentation = json["room_presentation"].string,
            autoTitlePending = json["auto_title_pending"].bool == true,
            pendingPrompt = SummonPendingPrompt.parse(json["pending_prompt"]),
            pendingPrompts = json["pending_prompts"].array.orEmpty().mapNotNull(SummonPendingPrompt::parse),
            mode = json["mode"].string,
            tasks = json["tasks"].array.orEmpty().mapNotNull(SummonRoomTask::parse),
            workState = SummonRoomWorkState.parse(json["work_state"]),
            activities = json["activities"].array?.let { SummonRoomActivity.list(json["activities"]) },
        )
    }
}

data class SummonDelivery(val botId: String, val status: String, val diagnostic: String?) {
    companion object {
        fun list(json: SummonJson): List<SummonDelivery> = json.array.orEmpty().mapNotNull {
            val id = it["bot_id"].string ?: return@mapNotNull null
            val status = it["status"].string ?: return@mapNotNull null
            SummonDelivery(id, status, it["fast_read_diagnostic"]["message"].string)
        }
    }
}

data class SummonMessageSummary(val botId: String, val summary: String, val updatedAt: String? = null) {
    fun toJson(): SummonJson = SummonJson.obj(
        "bot_id" to SummonJson.Str(botId),
        "summary" to SummonJson.Str(summary),
        "updated_at" to updatedAt.strOrNull(),
    )

    companion object {
        fun list(json: SummonJson): List<SummonMessageSummary> = json.array.orEmpty().mapNotNull {
            val id = it["bot_id"].string ?: return@mapNotNull null
            val summary = it["summary"].string?.takeIf { text -> text.isNotBlank() } ?: return@mapNotNull null
            SummonMessageSummary(id, summary, it["updated_at"].string)
        }
    }
}

data class SummonOptimisticWork(
    val botId: String,
    val sentMessageId: String,
    val startedAtMs: Long,
)

data class SummonRoomActivity(
    val botId: String,
    val phase: String? = null,
    val text: String,
    val workSummary: String? = null,
    val executionRef: SummonReference? = null,
    val startedAt: String? = null,
    val updatedAt: String? = null,
) {
    val isWorking: Boolean get() = phase != "waiting_input" && phase != "planned"

    companion object {
        fun list(json: SummonJson): List<SummonRoomActivity> = json.array.orEmpty().mapNotNull {
            val id = it["bot_id"].string ?: return@mapNotNull null
            val text = it["text"].string?.takeIf { value -> value.isNotBlank() } ?: return@mapNotNull null
            SummonRoomActivity(
                botId = id,
                phase = it["phase"].string,
                text = text,
                workSummary = it["work_summary"].string,
                executionRef = SummonReference.parse(it["execution_ref"]),
                startedAt = it["started_at"].string,
                updatedAt = it["updated_at"].string,
            )
        }
    }
}

data class SummonReceipt(val message: SummonMessage, val deliveries: List<SummonDelivery>) {
    companion object {
        fun parse(json: SummonJson): SummonReceipt = SummonReceipt(SummonMessage.parse(json["message"]), SummonDelivery.list(json["deliveries"]))
    }
}


data class SummonBootstrap(val protocolVersion: Int, val updating: Boolean, val version: String?, val releasesUrl: String?) {
    val ready: Boolean get() = protocolVersion == SummonApiClient.PROTOCOL_VERSION
    val notice: String?
        get() = when {
            updating -> "服务正在更新。草稿和待确认的发送已保留。"
            protocolVersion > SummonApiClient.PROTOCOL_VERSION -> "当前客户端需要更新。"
            protocolVersion < SummonApiClient.PROTOCOL_VERSION -> "正在等待服务更新。草稿和待确认的发送已保留。"
            else -> null
        }

    companion object {
        fun parse(json: SummonJson): SummonBootstrap = SummonBootstrap(
            json["protocolVersion"].int ?: throw SummonApiException.invalidResponse,
            json["updating"].bool ?: throw SummonApiException.invalidResponse,
            json["version"].string, json["releasesUrl"].string,
        )
    }
}

data class SummonInputOption(val kind: String, val requestId: String? = null, val question: String? = null, val choices: List<SummonJson> = emptyList()) {
    val label: String get() = when (kind) {
        "reply" -> "回答"
        "steer" -> "运行中补充"
        else -> "发送下一轮输入"
    }

    companion object {
        fun options(detail: SummonJson): List<SummonInputOption> = buildList {
            val pending = detail["pending_requests"].array ?: detail["pending_input"].array.orEmpty()
            pending.forEach { req ->
                val rid = req["request_id"].string ?: req["id"].string
                val question = req["question"].string ?: req["text"].string ?: req["prompt"].string
                add(SummonInputOption("reply", rid, question, req["choices"].array.orEmpty()))
            }
            if (detail["can_steer"].bool == true) add(SummonInputOption("steer"))
            if (detail["can_continue"].bool == true) add(SummonInputOption("next"))
        }
    }
}

internal fun String?.strOrNull(): SummonJson = this?.let(SummonJson::Str) ?: SummonJson.Null
internal fun Int?.numOrNull(): SummonJson = this?.let { SummonJson.Num(it.toDouble()) } ?: SummonJson.Null
internal fun List<String>.toJsonStrings(): SummonJson = SummonJson.Arr(map(SummonJson::Str))

data class SummonPendingMessage(
    val clientID: String,
    val message: SummonMessage,
    val status: String,
    val error: String? = null,
) {
    val roomID: String get() = message.roomId

    fun toJson(): SummonJson = SummonJson.obj(
        "clientID" to SummonJson.Str(clientID),
        "message" to message.toJson(),
        "status" to SummonJson.Str(status),
        "error" to (error?.let(SummonJson::Str) ?: SummonJson.Null),
    )

    companion object {
        fun parse(json: SummonJson): SummonPendingMessage = SummonPendingMessage(
            clientID = json["clientID"].string ?: json["clientId"].string ?: "",
            message = SummonMessage.parse(json["message"], stored = true),
            status = json["status"].string ?: "failed",
            error = json["error"].string,
        )
    }
}

data class SummonHubNode(
    val id: String,
    val name: String,
    val platform: String? = null,
    val hostname: String? = null,
    val online: Boolean = false,
    val isLocal: Boolean = false,
) {
    companion object {
        fun parse(json: SummonJson): SummonHubNode = SummonHubNode(
            id = json["id"].string.orEmpty(),
            name = json["name"].string?.ifBlank { "PC" } ?: "PC",
            platform = json["platform"].string,
            hostname = json["hostname"].string,
            online = json["online"].bool == true,
            isLocal = json["isLocal"].bool == true,
        )
    }
}

data class SummonHubAuthResult(
    val username: String,
    val displayName: String,
    val token: String?,
    val mode: String?,
    val localNodeId: String?,
)

data class SummonUserProfile(
    val displayName: String? = null,
    val avatarPath: String? = null,
    val avatarVersion: Int? = null,
) {
    val trimmedDisplayName: String?
        get() = displayName?.trim()?.takeIf { it.isNotEmpty() }

    val normalizedAvatarPath: String?
        get() = avatarPath?.trim()?.takeIf { it.isNotEmpty() }

    companion object {
        fun parse(json: SummonJson): SummonUserProfile? {
            if (json.obj == null) return null
            return SummonUserProfile(
                displayName = json["displayName"].string,
                avatarPath = json["avatarPath"].string,
                avatarVersion = json["avatarVersion"].int,
            )
        }
    }
}

data class SummonConnectionSettings(
    val baseURL: String = "",
    val userName: String = "本地账户",
    val hubUsername: String? = null,
    val activeNodeID: String? = null,
    // Keystore and offline data keep their local identifier when the Hub moves.
    val localStorageID: String? = null,
) {
    val storageKey: String get() = localStorageID ?: baseURL

    fun toJson(): SummonJson = SummonJson.obj(
        "baseURL" to SummonJson.Str(baseURL),
        "userName" to SummonJson.Str(userName),
        "hubUsername" to (hubUsername?.let { SummonJson.Str(it) } ?: SummonJson.Null),
        "activeNodeID" to (activeNodeID?.let { SummonJson.Str(it) } ?: SummonJson.Null),
        "localStorageID" to (localStorageID?.let { SummonJson.Str(it) } ?: SummonJson.Null),
    )

    companion object {
        fun parse(json: SummonJson): SummonConnectionSettings = SummonConnectionSettings(
            baseURL = json["baseURL"].string ?: "",
            userName = json["userName"].string?.ifBlank { "本地账户" } ?: "本地账户",
            hubUsername = json["hubUsername"].string,
            activeNodeID = json["activeNodeID"].string,
            localStorageID = json["localStorageID"].string,
        )
    }
}
