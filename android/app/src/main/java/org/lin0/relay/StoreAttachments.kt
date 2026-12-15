package org.lin0.relay

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID
import org.lin0.relay.SummonStore.Companion.newID

suspend fun SummonStore.stageAttachment(uri: Uri): SummonAttachment = withContext(Dispatchers.IO) {
    val max = 20 * 1024 * 1024
    val data = app.contentResolver.openInputStream(uri)?.use { stream ->
        val buffer = ByteArray(8192)
        val output = java.io.ByteArrayOutputStream()
        while (true) {
            val count = stream.read(buffer)
            if (count < 0) break
            if (output.size() + count > max) throw SummonApiException.attachmentTooLarge
            output.write(buffer, 0, count)
        }
        output.toByteArray()
    } ?: throw SummonApiException.missingAttachment
    val rawMime = mimeFor(app, uri)
    val rawName = displayName(app, uri)
    var finalBytes = data
    var finalMime = rawMime
    var finalName = rawName
    if (rawMime.equals("image/heic", ignoreCase = true) || rawMime.equals("image/heif", ignoreCase = true)) {
        val decoded = runCatching { android.graphics.BitmapFactory.decodeByteArray(data, 0, data.size) }.getOrNull()
        if (decoded != null) {
            val out = java.io.ByteArrayOutputStream()
            decoded.compress(android.graphics.Bitmap.CompressFormat.JPEG, 88, out)
            decoded.recycle()
            finalBytes = out.toByteArray()
            finalMime = "image/jpeg"
            finalName = rawName.substringBeforeLast('.') + ".jpg"
        }
    }
    val id = newID()
    val file = stagingFile(id) ?: throw SummonApiException.missingAttachment
    file.parentFile?.mkdirs()
    file.writeBytes(finalBytes)
    SummonAttachment(id, finalName, finalMime, finalBytes.size, staged = true)
}

fun SummonStore.discardStagedAttachment(attachment: SummonAttachment) {
    if (attachment.staged) stagingFile(attachment.id)?.delete()
}

private fun SummonStore.stagingFile(id: String): File? =
    if (runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false)) File(storageDirectory, "attachments/$id") else null

internal fun SummonStore.preparedAttachment(attachment: SummonAttachment, api: SummonApiClient): SummonAttachment {
    if (!attachment.staged) return attachment
    val file = stagingFile(attachment.id)?.takeIf(File::isFile) ?: throw SummonApiException.missingAttachment
    return api.upload(file.readBytes(), attachment.name, attachment.mimeType, attachment.id)
}

suspend fun SummonStore.attachmentFile(attachment: SummonAttachment): File {
    if (attachment.unavailable) throw SummonApiException.http(404, "附件不可用。")
    val api = apiClient()
    return withContext(Dispatchers.IO) { api.download(app, attachment.downloadPath, attachment.name) }
}

fun SummonStore.stagedAttachmentFile(attachment: SummonAttachment): File? =
    if (attachment.staged) stagingFile(attachment.id)?.takeIf(File::isFile) else null

suspend fun SummonStore.attachmentPreview(attachment: SummonAttachment): ByteArray {
    val path = attachment.resolvedPreviewPath
        ?: ("/api/attachments/" + SummonApiClient.component(attachment.id) + "/preview")
    return imageBytes(path, thumb = true)
}

suspend fun SummonStore.imageBytes(path: String, thumb: Boolean = true): ByteArray {
    val api = apiClient()
    val target = if (thumb && !path.contains("thumb=")) {
        path + (if (path.contains("?")) "&" else "?") + "thumb=1"
    } else path
    return withContext(Dispatchers.IO) { api.bytes(target) }
}

suspend fun SummonStore.downloadMedia(path: String, name: String): File {
    val api = apiClient()
    return withContext(Dispatchers.IO) { api.download(app, path, name.ifBlank { "image.png" }) }
}

suspend fun SummonStore.downloadFile(id: String, name: String, revision: Int? = null): File {
    val api = apiClient()
    val query = if (revision != null && revision > 0) "?revision=$revision" else ""
    return withContext(Dispatchers.IO) { api.download(app, "/api/files/" + SummonApiClient.component(id) + "/download$query", name) }
}

suspend fun SummonStore.downloadWorkspaceFile(workspaceId: String, filePath: String): File {
    val api = apiClient()
    val name = filePath.substringAfterLast('/').ifBlank { "file" }
    val endpoint = "/api/workspaces/${SummonApiClient.component(workspaceId)}/file?path=${SummonApiClient.component(filePath)}"
    return withContext(Dispatchers.IO) { api.download(app, endpoint, name) }
}

suspend fun SummonStore.downloadRelativePath(relativePath: String, fallbackName: String = "download"): File {
    val api = apiClient()
    return withContext(Dispatchers.IO) { api.download(app, relativePath, fallbackName) }
}
