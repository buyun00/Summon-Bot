package org.lin0.relay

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
