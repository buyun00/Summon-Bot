package org.lin0.relay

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
    val deliveryMetas: List<SummonDeliveryMeta> = emptyList(),
    val foldedIntoRoomId: String? = null,
    val detachedFromMessageId: String? = null,
) {
    val effectiveDeliveryMeta: SummonDeliveryMeta?
        get() = card?.get("delivery_meta")?.let(SummonDeliveryMeta::parse) ?: deliveryMeta ?: deliveryMetas.firstOrNull()
    val effectiveDeliveryMetas: List<SummonDeliveryMeta>
        get() = buildList {
            val seen = mutableSetOf<String>()
            fun push(item: SummonDeliveryMeta?) {
                if (item == null || item.resultId.isBlank()) return
                if (seen.add("${item.resultId}:v${item.resultRevision}")) add(item)
            }
            card?.get("delivery_metas")?.array.orEmpty().mapNotNull(SummonDeliveryMeta::parse).forEach(::push)
            card?.get("items")?.array.orEmpty().forEach { foldItem ->
                foldItem["delivery_metas"].array.orEmpty().mapNotNull(SummonDeliveryMeta::parse).forEach(::push)
                push(SummonDeliveryMeta.parse(foldItem["delivery_meta"]))
            }
            deliveryMetas.forEach(::push)
            push(effectiveDeliveryMeta)
        }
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
        "delivery_metas" to SummonJson.Arr(deliveryMetas.map(SummonDeliveryMeta::toJson)),
        "foldedIntoRoomId" to foldedIntoRoomId.strOrNull(),
        "detachedFromMessageId" to detachedFromMessageId.strOrNull(),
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
            deliveryMetas = json["delivery_metas"].array.orEmpty().mapNotNull(SummonDeliveryMeta::parse),
            foldedIntoRoomId = json["foldedIntoRoomId"].string,
            detachedFromMessageId = json["detachedFromMessageId"].string,
            taskId = json["taskId"].string ?: json["task_id"].string,
            details = json["details"].string?.trim()?.takeIf { it.isNotEmpty() },
            internalOnly = json["internalOnly"].bool == true || json["internal_only"].bool == true,
            awaitingReply = json["awaitingReply"].bool == true || json["awaiting_reply"].bool == true,
            acks = json["acks"].array.orEmpty().mapNotNull(SummonMessageAck::parse),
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

data class SummonReceipt(val message: SummonMessage, val deliveries: List<SummonDelivery>) {
    companion object {
        fun parse(json: SummonJson): SummonReceipt = SummonReceipt(SummonMessage.parse(json["message"]), SummonDelivery.list(json["deliveries"]))
    }
}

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
