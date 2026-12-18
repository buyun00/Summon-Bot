package org.lin0.relay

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

data class SummonRoomTask(
    val id: String,
    val roomId: String,
    val title: String,
    val doneCriteria: String? = null,
    val status: String = "active",
    val runtimeStatus: String? = null,
    val runtimeReason: String? = null,
    val waitingReason: String? = null,
    val awaitingUser: Boolean = false,
    val hasPrompt: Boolean = false,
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
    val isWaiting: Boolean get() = status == "waiting" || status == "awaiting_user"
    val isAwaitingUser: Boolean get() = awaitingUser || status == "awaiting_user" || hasPrompt || steps.any { it.status == "awaiting_user" }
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
        "awaiting_user" to SummonJson.Bool(awaitingUser),
        "has_prompt" to SummonJson.Bool(hasPrompt),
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
                awaitingUser = json["awaiting_user"].bool == true,
                hasPrompt = json["has_prompt"].bool == true,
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
