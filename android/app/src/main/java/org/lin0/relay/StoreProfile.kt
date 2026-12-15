package org.lin0.relay

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

suspend fun SummonStore.fetchUserProfile(): SummonUserProfile {
    val json = request("/api/user-profile", "GET")
    val profile = SummonUserProfile.parse(json) ?: throw SummonApiException.invalidResponse
    applyUserProfile(profile)
    return profile
}

suspend fun SummonStore.updateUserDisplayName(name: String): SummonUserProfile {
    val trimmed = name.trim()
    val json = request(
        "/api/user-profile",
        "PUT",
        SummonJson.obj("displayName" to SummonJson.Str(trimmed)),
    )
    val profile = SummonUserProfile.parse(json) ?: throw SummonApiException.invalidResponse
    applyUserProfile(profile)
    if (!settings.hubUsername.isNullOrBlank()) {
        val api = client
        if (api != null) {
            withContext(Dispatchers.IO) {
                runCatching { api.requestJson("/hub/auth/profile", "PUT", SummonJson.obj("displayName" to SummonJson.Str(trimmed))) }
            }
        }
    }
    return profile
}

suspend fun SummonStore.uploadUserAvatar(dataUrl: String): SummonUserProfile {
    try {
        val json = request(
            "/api/user-profile/avatar",
            "PUT",
            SummonJson.obj("dataUrl" to SummonJson.Str(dataUrl)),
        )
        val profile = SummonUserProfile.parse(json) ?: throw SummonApiException.invalidResponse
        applyUserProfile(profile)
        profile.normalizedAvatarPath?.let { loadUserAvatarBitmap(it) }
        if (!settings.hubUsername.isNullOrBlank()) {
            val api = client
            if (api != null) {
                withContext(Dispatchers.IO) {
                    runCatching { api.requestJson("/hub/auth/avatar", "PUT", SummonJson.obj("dataUrl" to SummonJson.Str(dataUrl))) }
                }
            }
        }
        return profile
    } catch (error: SummonApiException) {
        if (error.status == 413) throw SummonApiException("头像太大了，换一张", 413, error.code)
        throw error
    }
}

suspend fun SummonStore.deleteUserAvatar(): SummonUserProfile {
    val json = request("/api/user-profile/avatar", "DELETE", null)
    val profile = SummonUserProfile.parse(json) ?: throw SummonApiException.invalidResponse
    userAvatarBitmaps = emptyMap()
    applyUserProfile(profile)
    if (!settings.hubUsername.isNullOrBlank()) {
        val api = client
        if (api != null) {
            withContext(Dispatchers.IO) {
                runCatching { api.requestJson("/hub/auth/avatar", "DELETE", null) }
            }
        }
    }
    return profile
}

fun SummonStore.avatarCacheKey(path: String): String = "${settings.baseURL}|${activeNodeID.orEmpty()}|$path"

fun SummonStore.cachedUserAvatarBitmap(path: String?): Bitmap? {
    if (path.isNullOrBlank()) return null
    return userAvatarBitmaps[avatarCacheKey(path)]
}

suspend fun SummonStore.loadUserAvatarBitmap(path: String?): Bitmap? {
    if (path.isNullOrBlank() || !protocolReady) return null
    val api = client ?: return null
    val key = avatarCacheKey(path)
    userAvatarBitmaps[key]?.let { return it }
    val connection = connectionGeneration
    val requestNodeID = activeNodeID
    val deferred = avatarFetchInFlight[key] ?: run {
        var created: Deferred<Bitmap?>? = null
        val job = scope.async {
            try {
                val bitmap = withContext(Dispatchers.IO) {
                    try {
                        val bytes = api.bytes(path)
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                    } catch (error: CancellationException) {
                        throw error
                    } catch (_: Exception) {
                        null
                    }
                }
                if (bitmap != null && isActive) {
                    val base = if (userAvatarBitmaps.size >= 8) emptyMap() else userAvatarBitmaps
                    userAvatarBitmaps = base + (key to bitmap)
                }
                bitmap
            } finally {
                if (avatarFetchInFlight[key] === created) avatarFetchInFlight.remove(key)
            }
        }
        created = job
        if (job.isActive) avatarFetchInFlight[key] = job
        job
    }
    val bitmap = try {
        deferred.await()
    } catch (error: CancellationException) {
        if (!currentCoroutineContext().isActive) throw error
        null
    }
    if (connection != connectionGeneration || requestNodeID != activeNodeID) return null
    return bitmap
}
