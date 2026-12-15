package org.lin0.relay

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import org.lin0.relay.SummonStore.Companion.newID

suspend fun SummonStore.fetchVault(): Pair<String?, List<SummonVaultItem>> {
    val data = request("/api/vault")
    val label = data["protection"]["label"].string
    val items = data["items"].array.orEmpty().mapNotNull(SummonVaultItem::parse)
    return label to items
}
suspend fun SummonStore.fetchVaultItems(): List<SummonVaultItem> = fetchVault().second
suspend fun SummonStore.revealVaultField(id: String, key: String): String {
    val data = request(
        "/api/vault/${SummonApiClient.component(id)}/reveal",
        "POST",
        SummonJson.obj("key" to SummonJson.Str(key)),
    )
    return data["value"].string ?: throw SummonApiException.invalidResponse
}
suspend fun SummonStore.saveVaultItem(
    id: String?,
    name: String,
    category: String,
    note: String,
    fields: List<SummonVaultField>,
    allowedHosts: List<String>? = null,
    baseUrl: String? = null,
): SummonVaultItem {
    val body = SummonJson.Obj(buildMap {
        id?.trim()?.takeIf { it.isNotEmpty() }?.let { put("id", SummonJson.Str(it)) }
        put("name", SummonJson.Str(name.trim()))
        put("category", SummonJson.Str(category.ifBlank { "custom" }))
        put("note", SummonJson.Str(note.trim()))
        put("fields", SummonJson.Arr(fields.map(SummonVaultField::toJson)))
        if (allowedHosts != null || baseUrl != null) {
            val cleaned = allowedHosts.orEmpty().map { it.trim() }.filter { it.isNotEmpty() }
            val trimmedBase = baseUrl?.trim().orEmpty()
            val policyMap = buildMap<String, SummonJson> {
                if (cleaned.isNotEmpty()) put("allowed_hosts", cleaned.toJsonStrings())
                if (trimmedBase.isNotEmpty()) put("base_url", SummonJson.Str(trimmedBase))
            }
            if (policyMap.isEmpty()) put("http_policy", SummonJson.Null)
            else put("http_policy", SummonJson.Obj(policyMap))
        }
    })
    val data = request("/api/vault", "POST", body)
    return SummonVaultItem.parse(data["item"]) ?: throw SummonApiException.invalidResponse
}
suspend fun SummonStore.deleteVaultItem(id: String) {
    request("/api/vault/${SummonApiClient.component(id)}", "DELETE")
}

suspend fun SummonStore.submitSecretPrompt(message: SummonMessage, values: Map<String, String>, selections: Map<String, List<String>>,
                               saveToVault: Boolean, vaultName: String) = scope.async<Unit> {
    val origin = apiClient()
    val connection = connectionGeneration
    val prompt = message.prompt ?: return@async
    val originIsLocal = hubNodes.any { it.id == origin.nodeID && it.isLocal }
    val key = origin.nodeID to message.id
    if (key in submittingSecrets) return@async
    submittingSecrets = submittingSecrets + key
    try {
        val target = prompt["secret_target"]
        val kind = target["kind"].string ?: "vault"
        val (fields, metadata, entries, answers, visibleValues) = collectPromptFields(prompt, kind, values, selections)
        val receipt = mutableMapOf<String, SummonJson>("target_kind" to SummonJson.Str(kind))
        var placeholders = emptyList<String>()
        val auth = withContext(Dispatchers.IO) {
            val hubURL = fields["hub_url"] ?: target["hub_url"].string
            when (kind) {
                "hub_login" -> origin.hubLogin(fields["username"].orEmpty(), fields["password"].orEmpty(), hubURL)
                "hub_register" -> origin.hubRegister(fields["invite_code"] ?: fields["inviteCode"].orEmpty(),
                    fields["username"].orEmpty(), fields["password"].orEmpty(), fields["display_name"] ?: fields["displayName"], hubURL)
                "hub_password" -> {
                    origin.requestJson("/hub/auth/password", "POST", SummonJson.obj(
                        "currentPassword" to SummonJson.Str(fields["current_password"] ?: fields["currentPassword"].orEmpty()),
                        "newPassword" to SummonJson.Str(fields["new_password"] ?: fields["newPassword"].orEmpty())))
                    null
                }
                else -> {
                    val body = SummonJson.Obj(buildMap {
                        put("target", target); put("fields", SummonJson.Obj(fields.mapValues { SummonJson.Str(it.value) }))
                        put("field_meta", SummonJson.Arr(metadata)); put("save_to_vault", SummonJson.Bool(saveToVault))
                        if (entries.isNotEmpty()) put("entries", SummonJson.Arr(entries))
                        if (vaultName.isNotEmpty()) put("vault_name", SummonJson.Str(vaultName))
                    })
                    val result = origin.requestJson("/api/secrets/deliver", "POST", body, newID())
                    placeholders = result["vault_item"]["placeholders"].array.orEmpty().mapNotNull { it.string }
                    for (key in listOf("target_kind", "target_label", "configured_keys", "detail")) {
                        result.obj?.get(key)?.let { receipt[key] = it }
                    }
                    null
                }
            }
        }
        if (connection != connectionGeneration) return@async
        val owner = if (originIsLocal) auth?.localNodeId ?: origin.nodeID else origin.nodeID
        if (owner != origin.nodeID) {
            refresh(includeRemote = false)
            if (connection != connectionGeneration) return@async
        }
        val keys = receipt["configured_keys"]?.array.orEmpty().mapNotNull { it.string }
        val extra = if (visibleValues.isEmpty()) keys.joinToString("、") else visibleValues.joinToString(" · ")
        var summary = "已提交：" + (prompt["title"].string ?: receipt["target_label"]?.string ?: "隐私输入")
        if (extra.isNotEmpty()) summary += "（$extra）"
        if (placeholders.isNotEmpty()) summary += " · 保险箱替代符：" + placeholders.joinToString("、")
        sendPromptResponse(message.roomId, message, answers, summary, secretDelivery = SummonJson.Obj(receipt), originNodeID = owner)
        if (auth != null && auth.mode != "local" && connection == connectionGeneration) finishHubAuth(origin.baseURL, auth)
    } finally {
        if (connection == connectionGeneration) submittingSecrets = submittingSecrets - key
    }
}.await()

private data class PromptFields(
    val fields: Map<String, String>,
    val metadata: List<SummonJson>,
    val entries: List<SummonJson>,
    val answers: List<SummonJson>,
    val visibleValues: List<String>,
)

private fun collectPromptFields(
    prompt: SummonJson, kind: String, values: Map<String, String>, selections: Map<String, List<String>>,
): PromptFields {
    val fields = mutableMapOf<String, String>()
    val metadata = mutableListOf<SummonJson>()
    val entries = mutableListOf<SummonJson>()
    val answers = mutableListOf<SummonJson>()
    val visibleValues = mutableListOf<String>()
    for (q in prompt["questions"].array.orEmpty()) {
        val id = q["id"].stringValue
        val chosen = selections[id].orEmpty()
        val raw = values[id]?.takeIf { it.isNotEmpty() } ?: chosen.joinToString(",")
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) continue
        val key = q["field"].string ?: q["env_name"].string ?: id
        val sensitiveMeta = listOf(key, id, q["env_name"].string.orEmpty(), q["label"].string.orEmpty()).joinToString(" ")
        val looksSensitive = Regex("""(?:api[\s_-]?key|secret|token|password|passwd|pwd|auth|cred|cookie|private[\s_-]?key|pem|cert|密钥|密码|令牌|口令)""", RegexOption.IGNORE_CASE).containsMatchIn(sensitiveMeta)
        val secret = q["mode"].string == "secret" || q["secret"].bool == true || looksSensitive
        fields[key] = if (secret) raw else trimmed
        val inviteCode = kind == "hub_register" && (key == "invite_code" || key == "inviteCode")
        if (!secret && !inviteCode) visibleValues += trimmed
        metadata += SummonJson.Obj(buildMap {
            put("key", SummonJson.Str(key)); put("label", q["label"]); put("secret", SummonJson.Bool(secret))
            q["env_name"].string?.let {
                put("env_name", SummonJson.Str(it))
                entries += SummonJson.obj("name" to SummonJson.Str(it), "value" to SummonJson.Str(raw))
            }
        })
        answers += SummonJson.Obj(buildMap {
            put("question_id", SummonJson.Str(id)); put("label", q["label"])
            when {
                secret -> put("redacted", SummonJson.Bool(true))
                chosen.isNotEmpty() -> put("selected_ids", chosen.toJsonStrings())
                else -> put("custom_text", SummonJson.Str("已提交"))
            }
        })
    }
    return PromptFields(fields, metadata, entries, answers, visibleValues)
}
