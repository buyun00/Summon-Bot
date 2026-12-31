package org.lin0.relay

import android.content.Context
import android.net.Uri
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.net.URI
import java.util.UUID
import java.util.concurrent.TimeUnit

class SummonApiException(message: String, val status: Int? = null, val code: String? = null) : Exception(message) {
    val interruptsProtocol: Boolean get() = status == 426 || status == 503 && code == "updating"

    companion object {
        val invalidURL get() = SummonApiException(tr("mobile.error.invalid_url"))
        val noConnection get() = SummonApiException(tr("mobile.error.no_connection"))
        val invalidResponse get() = SummonApiException(tr("mobile.error.invalid_response"))
        val invalidReceipt get() = SummonApiException(tr("mobile.error.invalid_receipt"))
        val attachmentTooLarge get() = SummonApiException(tr("mobile.error.attachment_too_large"))
        val tooManyAttachments get() = SummonApiException(tr("mobile.error.too_many_attachments"))
        val missingAttachment get() = SummonApiException(tr("mobile.error.missing_staged_attachment"))

        fun http(status: Int, message: String, code: String? = null): SummonApiException =
            SummonApiException(when {
                status in 300..399 -> tr("mobile.error.redirect_not_allowed")
                message.isEmpty() -> tr("mobile.error.http_status", "status" to status.toString())
                else -> message
            }, status, code)

        fun fromResponse(status: Int, error: SummonJson?): SummonApiException {
            val detail = error?.get("error")?.stringValue.orEmpty()
            val code = error?.get("code")?.string
            val text = when {
                status == 401 && code == "unauthorized" -> tr("error.unauthorized")
                status == 403 -> tr("error.forbidden")
                status == 404 -> tr("error.not_found")
                detail.isNotBlank() -> tr("error.generic_with_detail", "detail" to detail)
                else -> tr("mobile.error.http_status", "status" to status.toString())
            }
            return http(status, text, code)
        }
    }
}

data class SummonRawResponse(
    val bytes: ByteArray,
    val contentType: String?,
    val revision: Long?,
)

class SummonApiClient(val baseURL: URI, private val token: String, val nodeID: String? = null) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .callTimeout(180, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .build()

    fun forNode(id: String?): SummonApiClient = SummonApiClient(baseURL, token, id)

    fun hubLogin(username: String, password: String, hubURL: String? = null): SummonHubAuthResult {
        val fields = mutableListOf(
            "username" to SummonJson.Str(username),
            "password" to SummonJson.Str(password),
            "clientType" to SummonJson.Str("android"),
            "deviceLabel" to SummonJson.Str("Android"),
        )
        hubURL?.let { fields.add("hubUrl" to SummonJson.Str(it)) }
        val data = requestJson("/hub/auth/login", "POST", SummonJson.obj(*fields.toTypedArray()))
        val user = data["user"]
        val uname = user["username"].string ?: username
        val dname = user["displayName"].string?.ifBlank { uname } ?: uname
        return SummonHubAuthResult(uname, dname, data["token"].string, data["mode"].string, data["localNodeId"].string)
    }

    fun hubRegister(inviteCode: String, username: String, password: String, displayName: String?, hubURL: String? = null): SummonHubAuthResult {
        val fields = mutableListOf(
            "inviteCode" to SummonJson.Str(inviteCode),
            "username" to SummonJson.Str(username),
            "password" to SummonJson.Str(password),
            "clientType" to SummonJson.Str("android"),
            "deviceLabel" to SummonJson.Str("Android"),
        )
        hubURL?.let { fields.add("hubUrl" to SummonJson.Str(it)) }
        if (!displayName.isNullOrBlank()) fields.add("displayName" to SummonJson.Str(displayName))
        val data = requestJson("/hub/auth/register", "POST", SummonJson.obj(*fields.toTypedArray()))
        val user = data["user"]
        val uname = user["username"].string ?: username
        val dname = user["displayName"].string?.ifBlank { uname } ?: uname
        return SummonHubAuthResult(uname, dname, data["token"].string, data["mode"].string, data["localNodeId"].string)
    }

    fun hubNodes(): List<SummonHubNode> {
        val data = requestJson("/hub/nodes")
        return data["nodes"].array.orEmpty().map(SummonHubNode::parse).filter { it.id.isNotEmpty() }
    }

    fun hubLogout() {
        runCatching { requestJson("/hub/auth/logout", "POST", SummonJson.obj()) }
    }

    fun bootstrap(): SummonBootstrap {
        val probe = http.newBuilder().callTimeout(12, TimeUnit.SECONDS).build()
        val request = build("/api/bootstrap", "GET", null, "application/json")
        probe.newCall(request).execute().use { response ->
            val payload = runCatching { SummonJson.parse(response.body?.string().orEmpty()) }.getOrNull()
            if (!response.isSuccessful) throw SummonApiException.fromResponse(response.code, payload)
            return SummonBootstrap.parse(payload ?: throw SummonApiException.invalidResponse)
        }
    }

    fun requestJson(path: String, method: String = "GET", body: SummonJson? = null, clientID: String? = null): SummonJson {
        val (responseBody, code) = execute(path, method, body, "application/json", clientID)
        if (code !in 200..299) {
            val error = runCatching { SummonJson.parse(responseBody) }.getOrNull()
            throw SummonApiException.fromResponse(code, error)
        }
        return try {
            SummonJson.parse(responseBody)
        } catch (_: Exception) {
            throw SummonApiException.invalidResponse
        }
    }

    fun upload(data: ByteArray, name: String, mimeType: String, clientID: String): SummonAttachment {
        if (data.size > 20 * 1024 * 1024) throw SummonApiException.attachmentTooLarge
        val body = SummonJson.obj(
            "name" to SummonJson.Str(name),
            "mimeType" to SummonJson.Str(mimeType),
            "data" to SummonJson.Str(android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP)),
        )
        return SummonAttachment.parse(requestJson("/api/attachments", "POST", body, clientID))
    }

    fun bytes(path: String): ByteArray {
        val request = build(path, "GET", null, "application/octet-stream")
        http.newCall(request).execute().use { response ->
            val payload = response.body?.bytes() ?: ByteArray(0)
            if (!response.isSuccessful) {
                val error = runCatching { SummonJson.parse(payload.toString(Charsets.UTF_8)) }.getOrNull()
                throw SummonApiException.fromResponse(response.code, error)
            }
            return payload
        }
    }

    fun rawBytes(path: String): SummonRawResponse {
        val request = build(path, "GET", null, "*/*")
        http.newCall(request).execute().use { response ->
            val payload = response.body?.bytes() ?: ByteArray(0)
            if (!response.isSuccessful) {
                val error = runCatching { SummonJson.parse(payload.toString(Charsets.UTF_8)) }.getOrNull()
                throw SummonApiException.fromResponse(response.code, error)
            }
            val contentType = response.header("Content-Type")
            val revision = response.header("X-Summon-Revision")?.trim()?.toLongOrNull()
            return SummonRawResponse(payload, contentType, revision)
        }
    }

    fun download(context: Context, path: String, name: String): File {
        val request = build(path, "GET", null, "*/*")
        http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val payload = response.body?.string().orEmpty()
                val error = runCatching { SummonJson.parse(payload) }.getOrNull()
                throw SummonApiException.fromResponse(response.code, error)
            }
            val root = File(context.cacheDir, "SummonDownloads/${UUID.randomUUID()}").apply { mkdirs() }
            val safe = name.replace(Regex("""[/\\]"""), "_").replace(Regex("""[\u0000-\u001F]"""), "")
            val fileName = if (safe.isEmpty() || safe == "." || safe == "..") "attachment" else safe
            val file = File(root, fileName)
            response.body?.byteStream()?.use { input -> file.outputStream().use { input.copyTo(it) } }
                ?: throw SummonApiException.invalidResponse
            return file
        }
    }

    fun streamCall(path: String = "/hub/events"): okhttp3.Call {
        val request = build(path, "GET", null, "text/event-stream").newBuilder()
            .header("Cache-Control", "no-cache")
            .build()
        val client = http.newBuilder()
            .readTimeout(60, TimeUnit.SECONDS)
            .callTimeout(24, TimeUnit.HOURS)
            .build()
        return client.newCall(request)
    }

    private fun execute(path: String, method: String, body: SummonJson?, accept: String, clientID: String?): Pair<String, Int> {
        val request = build(path, method, body, accept, clientID)
        http.newCall(request).execute().use { response ->
            return (response.body?.string().orEmpty()) to response.code
        }
    }

    private fun build(path: String, method: String, body: SummonJson?, accept: String, clientID: String? = null): Request {
        val allowed = path.startsWith("/api/") || path.startsWith("/hub/") || path.startsWith("/nodes/")
        if (!allowed || path.contains("\\")) throw SummonApiException.invalidURL
        val resolvedPath = if (path.startsWith("/api/") && !nodeID.isNullOrEmpty()) {
            "/nodes/${component(nodeID)}$path"
        } else path
        val url = baseURL.toString().trimEnd('/') + resolvedPath
        val builder = Request.Builder().url(url).header("Accept", accept)
        if (!path.startsWith("/hub/") && path != "/api/bootstrap") builder.header("X-Summon-Protocol", PROTOCOL_VERSION.toString())
        if (clientID != null) builder.header("X-Summon-Client-Id", clientID)
        if (token.isNotEmpty()) builder.header("Authorization", "Bearer $token")
        val payload = body?.encode()?.toString()?.toRequestBody("application/json; charset=utf-8".toMediaType())
        builder.method(method, if (method == "GET" || method == "HEAD") null else payload ?: "{}".toRequestBody("application/json".toMediaType()))
        return builder.build()
    }

    companion object {
        const val PROTOCOL_VERSION = 3
        const val DISCOVERY = "https://summon.jiayan.ink"
        const val MAINLAND = "https://cn.summon.jiayan.ink"
        const val GLOBAL = "https://global.summon.jiayan.ink"
        val DEFAULT_HUB_URL = BuildConfig.SUMMON_DEFAULT_HUB_URL.ifBlank { DISCOVERY }

        fun selectedHub(value: String, invite: String = ""): URI {
            val url = normalized(value.trim().ifEmpty { DEFAULT_HUB_URL })
            if (url.toString() != DISCOVERY) return url
            val code = invite.trim().uppercase()
            if (code.startsWith("SUMMON-GLOBAL-")) return normalized(GLOBAL)
            if (code.startsWith("SUMMON-")) return normalized(MAINLAND)
            val client = SummonApiClient(url, "")
            val probe = client.http.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()
            val request = client.build("/hub/region", "GET", null, "application/json")
            probe.newCall(request).execute().use { response ->
                if (!response.isSuccessful) throw SummonApiException.noConnection
                return when (SummonJson.parse(response.body?.string().orEmpty())["region"].string) {
                    "cn" -> normalized(MAINLAND)
                    "global" -> normalized(GLOBAL)
                    else -> throw SummonApiException.invalidResponse
                }
            }
        }

        fun normalized(value: String): URI {
            val cleaned = value.trim()
            val uri = try {
                URI(cleaned)
            } catch (_: Exception) {
                throw SummonApiException.invalidURL
            }
            val scheme = uri.scheme?.lowercase()
            if (scheme != "https" && scheme != "http") throw SummonApiException.invalidURL
            if (uri.host.isNullOrEmpty() || uri.userInfo != null || uri.rawQuery != null || uri.rawFragment != null) {
                throw SummonApiException.invalidURL
            }
            var path = uri.rawPath ?: ""
            while (path.endsWith("/")) path = path.dropLast(1)
            return URI(scheme, uri.userInfo, uri.host, uri.port, path, null, null)
        }

        fun component(value: String): String = buildString {
            val allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
            for (character in value) {
                if (character in allowed) append(character)
                else {
                    for (byte in character.toString().toByteArray(Charsets.UTF_8)) {
                        append("%")
                        append("%02X".format(byte.toInt() and 0xFF))
                    }
                }
            }
        }
    }
}

class SummonEventStream(private val client: SummonApiClient) {
    suspend fun consume(receive: suspend (SummonStreamEvent) -> Unit) {
        val call = client.streamCall()
        try {
            val response = call.execute()
            response.use {
                val type = it.header("Content-Type")?.lowercase().orEmpty()
                if (!it.isSuccessful) {
                    val payload = if (type.startsWith("application/json")) {
                        runCatching { SummonJson.parse(it.peekBody(16_384).string()) }.getOrNull()
                    } else null
                    throw SummonApiException.fromResponse(it.code, payload)
                }
                if (!type.startsWith("text/event-stream")) throw SummonApiException.invalidResponse
                val parser = SummonSseParser()
                val stream = it.body?.byteStream() ?: throw SummonApiException.invalidResponse
                val buffer = ByteArray(8192)
                while (true) {
                    kotlinx.coroutines.yield()
                    val count = stream.read(buffer)
                    if (count < 0) break
                    for (index in 0 until count) {
                        parser.append(buffer[index].toInt() and 0xFF)?.let { event -> receive(event) }
                    }
                }
                throw java.io.IOException("network connection lost")
            }
        } finally {
            call.cancel()
        }
    }
}

sealed class SummonStreamEvent {
    data object Connected : SummonStreamEvent()
    data object KeepAlive : SummonStreamEvent()
    data class NodeChanged(val nodeID: String, val roomID: String?, val eventType: String? = null, val payload: SummonJson? = null) : SummonStreamEvent()
    data class Change(val roomID: String?, val eventType: String? = null, val payload: SummonJson? = null) : SummonStreamEvent()
}

private class SummonSseParser {
    private val line = ArrayList<Byte>(256)
    private val dataLines = ArrayList<String>()
    private var dataBytes = 0
    private var eventName: String? = null
    private var hasComment = false
    private var previousWasCR = false
    private var firstLine = true

    fun append(byte: Int): SummonStreamEvent? {
        val value = byte and 0xFF
        if (previousWasCR) {
            previousWasCR = false
            if (value == 0x0A) return null
        }
        if (value == 0x0D || value == 0x0A) {
            previousWasCR = value == 0x0D
            var text = line.toByteArray().toString(Charsets.UTF_8)
            line.clear()
            if (firstLine) {
                firstLine = false
                if (text.startsWith("\uFEFF")) text = text.drop(1)
            }
            return consumeLine(text)
        }
        if (line.size >= 4 * 1024 * 1024) throw java.io.IOException("cannot decode content data")
        line.add(value.toByte())
        return null
    }

    private fun consumeLine(value: String): SummonStreamEvent? {
        if (value.isEmpty()) {
            val lines = dataLines.toList()
            val comment = hasComment
            val name = eventName
            dataLines.clear()
            dataBytes = 0
            eventName = null
            hasComment = false
            if (lines.isEmpty()) return if (comment) SummonStreamEvent.KeepAlive else null
            val payload = runCatching { SummonJson.parse(lines.joinToString("\n")) }.getOrNull()
            val type = payload?.get("type")?.string ?: name
            if (type == "connected") return SummonStreamEvent.Connected
            if (type == "node.event" && payload != null) payload["nodeId"].string?.let {
                val inner = payload["event"]
                return SummonStreamEvent.NodeChanged(it, inner["roomId"].string, inner["type"].string, inner.takeIf { e -> e.obj != null })
            }
            return SummonStreamEvent.Change(payload?.get("roomId")?.string, type, payload)
        }
        if (value.startsWith(":")) {
            hasComment = true
            return null
        }
        val colon = value.indexOf(':')
        val field: String
        var content: String
        if (colon >= 0) {
            field = value.substring(0, colon)
            content = value.substring(colon + 1)
            if (content.startsWith(" ")) content = content.drop(1)
        } else {
            field = value
            content = ""
        }
        if (field == "data") {
            dataBytes += content.toByteArray(Charsets.UTF_8).size
            if (dataBytes > 4 * 1024 * 1024) throw java.io.IOException("cannot decode content data")
            dataLines.add(content)
        } else if (field == "event") {
            eventName = content
        }
        return null
    }
}

object SummonKeystore {
    private const val fileName = "summon_connection_tokens"

    fun token(context: Context, endpoint: String): String =
        runCatching { prefs(context).getString(endpoint, "").orEmpty() }.getOrDefault("")

    fun save(context: Context, token: String, endpoint: String) {
        val editor = prefs(context).edit()
        if (token.isEmpty()) editor.remove(endpoint) else editor.putString(endpoint, token)
        if (!editor.commit()) throw SummonApiException(tr("mobile.error.keychain_save"))
    }

    private fun prefs(context: Context) = EncryptedSharedPreferences.create(
        context,
        fileName,
        MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )
}

fun mimeFor(context: Context, uri: Uri): String =
    context.contentResolver.getType(uri) ?: "application/octet-stream"

fun displayName(context: Context, uri: Uri): String {
    context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            val index = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
            if (index >= 0) cursor.getString(index)?.takeIf { it.isNotBlank() }?.let { return it }
        }
    }
    return uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { null } ?: "attachment"
}
