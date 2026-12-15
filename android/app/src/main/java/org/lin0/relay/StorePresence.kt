package org.lin0.relay

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.lin0.relay.SummonStore.Companion.newID

internal fun SummonStore.presenceDeviceId(): String {
    val key = "presence_device_id_v1"
    val existing = prefs.getString(key, null)
    if (!existing.isNullOrBlank()) return existing
    val created = "android-${newID()}"
    prefs.edit().putString(key, created).apply()
    return created
}

internal fun SummonStore.startPresenceLoop() {
    presenceJob?.cancel()
    val connection = connectionGeneration
    val hiddenAt = prefs.getLong("presence_hidden_at_v1", 0L)
    val awayMs = if (hiddenAt > 0L) System.currentTimeMillis() - hiddenAt else 0L
    if (awayMs >= 15L * 60L * 1000L) {
        reportPresenceTransition("focus_return", activeRoomID)
    } else {
        reportPresenceTransition("heartbeat", activeRoomID)
    }
    presenceJob = scope.launch {
        while (isActive) {
            delay(30_000L)
            if (!foreground || connection != connectionGeneration) return@launch
            reportPresenceTransition("heartbeat", activeRoomID)
        }
    }
}

internal fun SummonStore.recordRoomOpenedPresence(roomId: String) {
    composingRoomId?.takeIf { it != roomId }?.let { prevRoom ->
        composingRoomId = null
        reportPresenceTransition("heartbeat", prevRoom, composing = false)
    }
    val key = "presence_room_opened_v1_$roomId"
    val now = System.currentTimeMillis()
    val prev = prefs.getLong(key, 0L)
    prefs.edit().putLong(key, now).apply()
    if (prev > 0L && now - prev >= 12L * 3600L * 1000L) {
        reportPresenceTransition("room_entered", roomId)
    } else {
        reportPresenceTransition("heartbeat", roomId)
    }
    // Only flush previously queued offline visibility items; never mark preloaded messages as displayed on room open!
    reportVisibilitySnapshot(roomId, lastReadSeq = null, visibleResults = emptyList())
}

fun SummonStore.reportPresenceTransition(type: String, roomId: String? = null, composing: Boolean? = null) {
    val api = client ?: return
    if (!protocolReady) return
    val devId = presenceDeviceId()
    val activeId = if (type == "hidden") null else (roomId ?: activeRoomID)
    val body = SummonJson.Obj(buildMap {
        put("type", SummonJson.Str(type))
        put("device_id", SummonJson.Str(devId))
        put("active_room_id", activeId.strOrNull())
        (roomId ?: activeId)?.let { put("room_id", SummonJson.Str(it)) }
        if (composing != null) put("composing", SummonJson.Bool(composing))
    })
    scope.launch(Dispatchers.IO) {
        runCatching { api.requestJson("/api/presence/transition", "POST", body) }
    }
}

fun SummonStore.reportComposing(roomId: String, active: Boolean) {
    val now = System.currentTimeMillis()
    if (active) {
        if (composingRoomId != roomId || now - composingLastSentAtMs >= 5_000L) {
            composingRoomId = roomId
            composingLastSentAtMs = now
            reportPresenceTransition("heartbeat", roomId, composing = true)
        }
    } else if (composingRoomId == roomId) {
        composingRoomId = null
        reportPresenceTransition("heartbeat", roomId, composing = false)
    }
}

fun SummonStore.reportVisibilitySnapshot(roomId: String, lastReadSeq: Int? = null, visibleResults: List<SummonDeliveryMeta> = emptyList()) {
    val devId = presenceDeviceId()
    val queueKey = "pending_visibility_v1_$roomId"
    val merged = linkedMapOf<String, SummonDeliveryMeta>()
    prefs.getString(queueKey, null)?.let { raw ->
        runCatching { SummonJson.parse(raw).array.orEmpty().mapNotNull(SummonDeliveryMeta::parse) }.getOrNull()
            ?.forEach { merged["${it.resultId}:v${it.resultRevision}"] = it }
    }
    visibleResults.forEach { merged["${it.resultId}:v${it.resultRevision}"] = it }
    val batch = merged.values.toList()
    if (batch.isEmpty() && (lastReadSeq == null || lastReadSeq <= 0)) return
    val api = client
    if (api == null || !protocolReady) {
        prefs.edit().putString(queueKey, SummonJson.Arr(batch.map(SummonDeliveryMeta::toJson)).encode().toString()).apply()
        return
    }
    // Server processes up to 64 items per batch; only clear the exact chunk actually sent on success!
    val chunk = batch.take(64)
    val sentKeys = chunk.map { "${it.resultId}:v${it.resultRevision}" }.toSet()
    val body = SummonJson.Obj(buildMap {
        put("device_id", SummonJson.Str(devId))
        put("room_id", SummonJson.Str(roomId))
        if (lastReadSeq != null && lastReadSeq > 0) put("last_read_seq", SummonJson.Num(lastReadSeq.toDouble()))
        put("visible_results", SummonJson.Arr(chunk.map { item ->
            SummonJson.obj(
                "result_id" to SummonJson.Str(item.resultId),
                "result_revision" to SummonJson.Num(item.resultRevision.toDouble()),
                "room_id" to SummonJson.Str(roomId),
            )
        }))
    })
    scope.launch(Dispatchers.IO) {
        val ok = runCatching { api.requestJson("/api/delivery/visibility", "POST", body) }.isSuccess
        if (ok) {
            val latest = linkedMapOf<String, SummonDeliveryMeta>()
            prefs.getString(queueKey, null)?.let { raw ->
                runCatching { SummonJson.parse(raw).array.orEmpty().mapNotNull(SummonDeliveryMeta::parse) }.getOrNull()
                    ?.forEach { latest["${it.resultId}:v${it.resultRevision}"] = it }
            }
            batch.forEach { item ->
                val k = "${item.resultId}:v${item.resultRevision}"
                if (k !in sentKeys) latest[k] = item
            }
            sentKeys.forEach { latest.remove(it) }
            val remaining = latest.values.toList()
            if (remaining.isEmpty()) prefs.edit().remove(queueKey).apply()
            else prefs.edit().putString(queueKey, SummonJson.Arr(remaining.map(SummonDeliveryMeta::toJson)).encode().toString()).apply()
        } else {
            prefs.edit().putString(queueKey, SummonJson.Arr(batch.map(SummonDeliveryMeta::toJson)).encode().toString()).apply()
        }
    }
}
