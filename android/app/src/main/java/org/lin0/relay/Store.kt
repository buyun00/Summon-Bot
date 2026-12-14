package org.lin0.relay

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.AtomicFile
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.util.UUID

object SummonMentionParser {
    data class Target(val id: String, val name: String, val colorHex: String)
    data class Match(val botId: String, val name: String, val colorHex: String, val start: Int, val end: Int)
    data class ActiveQuery(val query: String, val start: Int, val end: Int)

    private fun isAsciiWord(c: Char): Boolean =
        (c in '0'..'9') || (c in 'A'..'Z') || (c in 'a'..'z') || c == '_'

    private fun isAsciiBeforeAt(c: Char): Boolean =
        isAsciiWord(c) || c == '.' || c == '-'

    private fun isBoundaryAfter(name: String, nextChar: Char?): Boolean {
        if (nextChar == null) return true
        if (nextChar.isWhitespace() || nextChar == '\u3000') return true
        val last = name.lastOrNull() ?: return true
        if (isAsciiWord(last) && isAsciiWord(nextChar)) return false
        return true
    }

    fun findMatches(text: String, targets: List<Target>): List<Match> {
        if (text.isEmpty() || targets.isEmpty()) return emptyList()
        val sorted = targets.filter { it.name.isNotEmpty() }.sortedByDescending { it.name.length }
        if (sorted.isEmpty()) return emptyList()
        val out = mutableListOf<Match>()
        var i = 0
        val total = text.length
        while (i < total) {
            val ch = text[i]
            if (ch == '@' || ch == '＠') {
                val validBefore = (i == 0) || !isAsciiBeforeAt(text[i - 1])
                if (validBefore) {
                    var matched: Target? = null
                    for (t in sorted) {
                        val end = i + 1 + t.name.length
                        if (end <= total && text.regionMatches(i + 1, t.name, 0, t.name.length)) {
                            val nextChar = if (end < total) text[end] else null
                            if (isBoundaryAfter(t.name, nextChar)) {
                                matched = t
                                break
                            }
                        }
                    }
                    if (matched != null) {
                        val end = i + 1 + matched.name.length
                        out.add(Match(matched.id, matched.name, matched.colorHex, i, end))
                        i = end
                        continue
                    }
                }
            }
            i += 1
        }
        return out
    }

    fun extractMentionIDs(text: String, targets: List<Target>): List<String> {
        val ids = mutableListOf<String>()
        for (m in findMatches(text, targets)) {
            if (m.botId !in ids) ids.add(m.botId)
        }
        return ids
    }

    fun detectQuery(text: String, caretLocation: Int): ActiveQuery? {
        val caret = caretLocation.coerceIn(0, text.length)
        if (caret <= 0) return null
        val lower = (caret - 25).coerceAtLeast(0)
        var i = caret - 1
        while (i >= lower) {
            val ch = text[i]
            if (ch.isWhitespace() || ch == '\u3000') return null
            if (ch == '@' || ch == '＠') {
                if (i > 0 && isAsciiBeforeAt(text[i - 1])) return null
                return ActiveQuery(text.substring(i + 1, caret), i, caret)
            }
            i -= 1
        }
        return null
    }
}

class SummonStore(private val app: Context) {
    var settings by mutableStateOf(SummonConnectionSettings(baseURL = ""))
        private set
    var userProfile by mutableStateOf<SummonUserProfile?>(null)
        private set
    var userAvatarBitmaps by mutableStateOf<Map<String, Bitmap>>(emptyMap())
        private set
    var hubNodes by mutableStateOf<List<SummonHubNode>>(emptyList())
        private set
    var activeNodeID by mutableStateOf<String?>(null)
        private set
    var filterNodeID by mutableStateOf<String?>(null)
    var remoteNodeRooms by mutableStateOf<Map<String, List<SummonRoom>>>(emptyMap())
        private set
    var remoteNodeBots by mutableStateOf<Map<String, List<SummonBot>>>(emptyMap())
        private set
    var bots by mutableStateOf<List<SummonBot>>(emptyList())
        private set
    var rooms by mutableStateOf<List<SummonRoom>>(emptyList())
        private set
    var archivedRooms by mutableStateOf<List<SummonRoom>>(emptyList())
        private set
    var pendingMessages by mutableStateOf<List<SummonPendingMessage>>(emptyList())
        private set
    var draftAttachments by mutableStateOf<Map<String, List<SummonAttachment>>>(emptyMap())
        private set
    var draftMentions by mutableStateOf<Map<String, List<String>>>(emptyMap())
        private set
    var draftReplies by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var draftReferences by mutableStateOf<Map<String, List<SummonReference>>>(emptyMap())
        private set
    var draftTaskIds by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var draftTaskTitles by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    var isLoading by mutableStateOf(false)
        private set
    var isRefreshing by mutableStateOf(false)
        private set
    var isConnected by mutableStateOf(false)
        private set
    var protocolReady by mutableStateOf(false)
        private set
    var protocolNotice by mutableStateOf<String?>(null)
        private set
    var needsClientUpdate by mutableStateOf(false)
        private set
    var sendingRoomIDs by mutableStateOf<Set<String>>(emptySet())
        private set
    var submittingSecrets by mutableStateOf<Set<Pair<String?, String>>>(emptySet())
        private set
    var dismissingRoomIDs by mutableStateOf<Set<String>>(emptySet())
        private set
    var lastSyncAt by mutableStateOf<Long?>(null)
        private set
    var modelSummary by mutableStateOf<SummonJson>(SummonJson.Null)
        private set
    var fieldActiveTensions by mutableStateOf(0)
        private set
    var fieldOpenIdeas by mutableStateOf(0)
        private set
    var openIdeas by mutableStateOf<List<SummonJson>>(emptyList())
        private set
    var proactiveSettings by mutableStateOf<SummonJson>(SummonJson.Null)
        private set
    var fieldOverview by mutableStateOf<SummonJson>(SummonJson.Null)
        private set
    var summonDetail by mutableStateOf<SummonJson>(SummonJson.Null)
        private set
    var roomMemoryRevisions by mutableStateOf<Map<String, Int>>(emptyMap())
        private set
    var hostExperienceRevision by mutableStateOf(0)
        private set
    val fieldBadgeCount: Int get() = fieldActiveTensions + fieldOpenIdeas
    var roomExecutions by mutableStateOf<Map<String, List<SummonJson>>>(emptyMap())
        private set
    var roomActivities by mutableStateOf<Map<String, List<SummonRoomActivity>>>(emptyMap())
        private set
    var roomTasks by mutableStateOf<Map<String, List<SummonRoomTask>>>(emptyMap())
        private set
    var roomWorkStates by mutableStateOf<Map<String, SummonRoomWorkState>>(emptyMap())
        private set
    var optimisticRoomWork by mutableStateOf<Map<String, SummonOptimisticWork>>(emptyMap())
        private set
    var roomSuspendedRuns by mutableStateOf<Map<String, List<SummonJson>>>(emptyMap())
        private set
    var roomMessageStates by mutableStateOf<Map<String, Map<String, SummonJson>>>(emptyMap())
        private set
    var errorMessage by mutableStateOf<String?>(null)

    private var drafts by mutableStateOf<Map<String, String>>(emptyMap())
    private var messageHistory by mutableStateOf<Map<String, List<SummonMessage>>>(emptyMap())
    private var deliveries by mutableStateOf<Map<String, List<SummonDelivery>>>(emptyMap())
    private var messageSummaries by mutableStateOf<Map<String, List<SummonMessageSummary>>>(emptyMap())
    private var cursors by mutableStateOf<Map<String, String>>(emptyMap())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var client: SummonApiClient? = null
    private var streamJob: Job? = null
    private var refreshJob: Job? = null
    private var activeRoomRefreshJob: Job? = null
    private var recoveryJob: Job? = null
    private var presenceJob: Job? = null
    private var composingRoomId: String? = null
    private var composingLastSentAtMs: Long = 0L
    private var persistenceJob: Job? = null
    private val avatarFetchInFlight = mutableMapOf<String, Deferred<Bitmap?>>()
    private val roomReads = mutableSetOf<String>()
    private val latestReadsWaiting = mutableSetOf<String>()
    private val olderReads = mutableSetOf<String>()
    private var scheduledRoomID: String? = null
    private val roomVersions = mutableMapOf<String, Int>()
    private val roomStopEpochs = mutableMapOf<String, Int>()
    private data class TaskSnapshot(val cursor: String, val records: List<SummonJson>, val tasks: List<SummonRoomTask>)
    private val taskSnapshots = mutableMapOf<String, TaskSnapshot>()
    private var nodeGeneration = 0
    private var otherComposers = mutableMapOf<String, SummonJson>()
    private var connectionGeneration = 0
    private var historyEpoch: String? = null
    private var activeRoomID by mutableStateOf<String?>(null)
    private var includeRemoteOnRefresh = false
    private var remoteRefreshJob: Job? = null
    private val remotePending = mutableSetOf<String>()
    private var refreshAgain = false
    private var foreground = false
    private val prefs = app.getSharedPreferences(SETTINGS_KEY, Context.MODE_PRIVATE)
    private val storageDirectory = File(app.filesDir, "RelayNative")

    val savedToken: String get() = SummonKeystore.token(app, settings.storageKey)
    val userDisplayName: String
        get() {
            userProfile?.let { return it.trimmedDisplayName ?: "用户" }
            val cached = settings.userName.trim()
            return if (cached.isEmpty() || cached == "本地账户") "用户" else cached
        }
    val editableDisplayName: String
        get() {
            userProfile?.let { return it.trimmedDisplayName.orEmpty() }
            val cached = settings.userName.trim()
            return if (cached == "本地账户") "" else cached
        }
    val userAvatarFallbackName: String
        get() = userProfile?.trimmedDisplayName
            ?: settings.hubUsername?.trim()?.takeIf { it.isNotEmpty() }
            ?: settings.userName
    val hasOwnerIdentity: Boolean
        get() = settings.hubUsername != null || userProfile?.trimmedDisplayName != null
    val onlineNodes: List<SummonHubNode> get() = hubNodes.filter { it.online }
    val offlineNodes: List<SummonHubNode> get() = hubNodes.filterNot { it.online }
    val mixedGroupRooms: List<Triple<String, String, SummonRoom>>
        get() = buildList {
            for (node in onlineNodes) {
                val filter = filterNodeID
                if (filter != null && filter != node.id) continue
                val list = if (node.id == activeNodeID) rooms else remoteNodeRooms[node.id].orEmpty()
                for (room in list) if (room.isGroup) add(Triple(node.id, node.name, room))
            }
        }
    fun anyBot(id: String): SummonBot? =
        bots.firstOrNull { it.id == id } ?: remoteNodeBots.values.firstNotNullOfOrNull { list -> list.firstOrNull { it.id == id } }

    init {
        val saved = prefs.getString(SETTINGS_KEY, null)
        if (saved != null) runCatching {
            val previous = SummonJson.parse(saved)
            val parsed = SummonConnectionSettings.parse(previous)
            val shouldPersist = previous.obj?.containsKey("workspaceID") == true
            settings = parsed
            if (shouldPersist) {
                prefs.edit().putString(SETTINGS_KEY, settings.toJson().encode().toString()).apply()
            }
        }
        activeNodeID = settings.activeNodeID
        client = runCatching { SummonApiClient(SummonApiClient.normalized(settings.baseURL), savedToken, activeNodeID) }.getOrNull()
        restoreSnapshot()
    }

    fun dispose() {
        disconnect()
        scope.cancel()
    }

    suspend fun start() {
        if (client == null || foreground) return
        foreground = true
        val connection = connectionGeneration
        startStream()
        startRecovery()
        refresh()
        if (!foreground || connection != connectionGeneration) return
        startPresenceLoop()
    }

    suspend fun reconnect() = start()

    fun disconnect() {
        val outgoingClient = client
        val wasReady = protocolReady
        val devId = presenceDeviceId()
        prefs.edit().putLong("presence_hidden_at_v1", System.currentTimeMillis()).apply()
        if (outgoingClient != null && wasReady) {
            scope.launch(Dispatchers.IO) {
                runCatching {
                    outgoingClient.requestJson(
                        "/api/presence/transition",
                        "POST",
                        SummonJson.obj(
                            "type" to SummonJson.Str("hidden"),
                            "device_id" to SummonJson.Str(devId),
                            "active_room_id" to SummonJson.Null,
                        ),
                    )
                }
            }
        }
        connectionGeneration++
        foreground = false
        streamJob?.cancel(); streamJob = null
        refreshJob?.cancel(); refreshJob = null
        activeRoomRefreshJob?.cancel(); activeRoomRefreshJob = null
        recoveryJob?.cancel(); recoveryJob = null
        presenceJob?.cancel(); presenceJob = null
        remoteRefreshJob?.cancel(); remoteRefreshJob = null
        remotePending.clear(); includeRemoteOnRefresh = false
        submittingSecrets = emptySet()
        avatarFetchInFlight.values.forEach { it.cancel() }
        avatarFetchInFlight.clear()
        roomReads.clear()
        latestReadsWaiting.clear()
        olderReads.clear(); scheduledRoomID = null
        optimisticRoomWork = emptyMap()
        isConnected = false; protocolReady = false; isLoading = false; isRefreshing = false; refreshAgain = false
        pendingMessages = pendingMessages.map { if (it.status == "sending") it.copy(status = "failed", error = "保存状态待确认。") else it }
        sendingRoomIDs = emptySet()
        dismissingRoomIDs = emptySet()
        persistNow()
    }

    suspend fun loginHub(baseURL: String, username: String, password: String) {
        val url = SummonApiClient.normalized(baseURL.trim().ifEmpty { SummonApiClient.DEFAULT_HUB_URL })
        val authClient = SummonApiClient(url, "")
        val result = withContext(Dispatchers.IO) { authClient.hubLogin(username.trim(), password) }
        finishHubAuth(url, result)
    }

    suspend fun registerHub(baseURL: String, inviteCode: String, username: String, password: String, displayName: String?) {
        val url = SummonApiClient.normalized(baseURL.trim().ifEmpty { SummonApiClient.DEFAULT_HUB_URL })
        val authClient = SummonApiClient(url, "")
        val result = withContext(Dispatchers.IO) {
            authClient.hubRegister(inviteCode.trim(), username.trim(), password, displayName?.trim())
        }
        finishHubAuth(url, result)
    }

    private suspend fun finishHubAuth(url: java.net.URI, result: SummonHubAuthResult) {
        val token = result.token ?: throw SummonApiException.invalidResponse
        val endpoint = url.toString()
        if (endpoint == settings.baseURL && result.username == settings.hubUsername) {
            SummonKeystore.save(app, token, settings.storageKey)
            disconnect()
            client = SummonApiClient(url, token, activeNodeID)
            start()
            return
        }
        val next = SummonConnectionSettings(
            baseURL = endpoint,
            userName = result.displayName.ifBlank { result.username },
            hubUsername = result.username,
            localStorageID = settings.localStorageID.takeIf { endpoint == settings.baseURL },
        )
        SummonKeystore.save(app, token, next.storageKey)
        disconnect()
        clearServerState()
        otherComposers.clear()
        hubNodes = emptyList()
        remoteNodeRooms = emptyMap()
        remoteNodeBots = emptyMap()
        activeNodeID = null
        filterNodeID = null
        settings = next
        prefs.edit().putString(SETTINGS_KEY, settings.toJson().encode().toString()).apply()
        client = SummonApiClient(url, token, null)
        errorMessage = null
        protocolNotice = null
        persistNow()
        start()
    }

    suspend fun logoutHub() {
        val api = client
        if (api != null) withContext(Dispatchers.IO) { api.hubLogout() }
        disconnect()
        clearServerState()
        otherComposers.clear()
        hubNodes = emptyList()
        remoteNodeRooms = emptyMap()
        remoteNodeBots = emptyMap()
        activeNodeID = null
        filterNodeID = null
        if (settings.baseURL.isNotEmpty()) SummonKeystore.save(app, "", settings.storageKey)
        settings = SummonConnectionSettings("", settings.userName, null, null)
        prefs.edit().putString(SETTINGS_KEY, settings.toJson().encode().toString()).apply()
        client = null
    }

    suspend fun switchNode(nodeID: String) {
        val api = client ?: return
        if (nodeID == activeNodeID) return
        if (hubNodes.none { it.id == nodeID && it.online }) return
        activateNode(nodeID, api)
        isRefreshing = false
        refresh()
    }

    private fun activateNode(id: String?, api: SummonApiClient) {
        if (id == activeNodeID) return
        activeNodeID?.let { otherComposers[it] = currentComposer() }
        nodeGeneration++
        activeRoomRefreshJob?.cancel(); activeRoomRefreshJob = null
        roomReads.clear(); latestReadsWaiting.clear(); olderReads.clear(); scheduledRoomID = null
        sendingRoomIDs = emptySet()
        dismissingRoomIDs = emptySet()
        clearServerState()
        activeNodeID = id
        settings = settings.copy(activeNodeID = id)
        client = api.forNode(id)
        if (id != null) {
            rooms = remoteNodeRooms[id].orEmpty()
            bots = remoteNodeBots[id].orEmpty()
            otherComposers.remove(id)?.let(::loadComposer)
        }
        protocolReady = false
        protocolNotice = null
        prefs.edit().putString(SETTINGS_KEY, settings.toJson().encode().toString()).apply()
        persistNow()
    }

    private fun applyUserProfile(profile: SummonUserProfile) {
        userProfile = profile
        val prefix = "${settings.baseURL}|${activeNodeID.orEmpty()}|"
        val currentKey = profile.normalizedAvatarPath?.let(::avatarCacheKey)
        val nextBitmaps = userAvatarBitmaps.filterKeys { !it.startsWith(prefix) || it == currentKey }
        if (nextBitmaps.size != userAvatarBitmaps.size) userAvatarBitmaps = nextBitmaps
        avatarFetchInFlight.keys.filter { it.startsWith(prefix) && it != currentKey }.forEach { avatarFetchInFlight.remove(it)?.cancel() }
        val resolved = profile.trimmedDisplayName ?: "用户"
        if (settings.userName != resolved) {
            settings = settings.copy(userName = resolved)
            prefs.edit().putString(SETTINGS_KEY, settings.toJson().encode().toString()).apply()
        }
    }

    suspend fun fetchUserProfile(): SummonUserProfile {
        val json = request("/api/user-profile", "GET")
        val profile = SummonUserProfile.parse(json) ?: throw SummonApiException.invalidResponse
        applyUserProfile(profile)
        return profile
    }

    suspend fun updateUserDisplayName(name: String): SummonUserProfile {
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

    suspend fun uploadUserAvatar(dataUrl: String): SummonUserProfile {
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

    suspend fun deleteUserAvatar(): SummonUserProfile {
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

    fun avatarCacheKey(path: String): String = "${settings.baseURL}|${activeNodeID.orEmpty()}|$path"

    fun cachedUserAvatarBitmap(path: String?): Bitmap? {
        if (path.isNullOrBlank()) return null
        return userAvatarBitmaps[avatarCacheKey(path)]
    }

    suspend fun loadUserAvatarBitmap(path: String?): Bitmap? {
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

    suspend fun refresh(includeRemote: Boolean = true) {
        val api = client ?: return
        if (!foreground) return
        if (isRefreshing) {
            refreshAgain = true
            includeRemoteOnRefresh = includeRemoteOnRefresh || includeRemote
            return
        }
        val connection = connectionGeneration
        var node = nodeGeneration
        isRefreshing = true
        isLoading = bots.isEmpty() && rooms.isEmpty()
        try {
            val nodes = withContext(Dispatchers.IO) { api.hubNodes() }
            if (connection != connectionGeneration || node != nodeGeneration) return
            hubNodes = nodes
            val online = nodes.filter { it.online }
            if (online.isEmpty()) {
                activateNode(null, api)
                node = nodeGeneration
                rooms = emptyList(); archivedRooms = emptyList(); bots = emptyList()
                remoteNodeRooms = emptyMap(); remoteNodeBots = emptyMap()
                protocolReady = false
                protocolNotice = "当前没有在线电脑。请在任意电脑启动 Summon Bot 并登录同一账号。"
                errorMessage = null
                return
            }
            if (activeNodeID == null || online.none { it.id == activeNodeID }) {
                activateNode(online.first().id, api)
                node = nodeGeneration
            }
            val activeApi = api.forNode(activeNodeID)
            client = activeApi
            if (!protocolReady || protocolNotice != null) {
                val startup = withContext(Dispatchers.IO) { activeApi.bootstrap() }
                if (connection != connectionGeneration || node != nodeGeneration) return
                acceptStartup(startup)
                if (!startup.ready) return
                activeRoomID?.let { scheduleActiveRoomRefresh(it, 0L) }
            }
            val requestedEpoch = historyEpoch
            val requestedVersions = roomVersions.toMap()
            val state = withContext(Dispatchers.IO) { activeApi.requestJson("/api/state") }
            if (connection != connectionGeneration || node != nodeGeneration) return
            val epoch = state["historyEpoch"].string
            if (requestedEpoch != historyEpoch && epoch != historyEpoch) { scheduleRefresh(); return }
            if (historyEpoch != epoch) {
                resetRoomHistory(epoch)
                activeRoomID?.let { scheduleActiveRoomRefresh(it, 0L) }
            }
            val newerRooms = (rooms + archivedRooms).filter { requestedVersions[it.id] != roomVersions[it.id] }
            bots = (state["bots"].array ?: throw SummonApiException.invalidResponse).map(SummonBot::parse)
            rooms = (state["rooms"].array ?: throw SummonApiException.invalidResponse).map { SummonRoom.parse(it) }
            archivedRooms = state["archivedRooms"].array.orEmpty().map { SummonRoom.parse(it) }
            newerRooms.filter { room(it.id) != null }.forEach(::upsertRoom)
            val previousRoomTasks = roomTasks
            val updatedWorkStates = roomWorkStates.toMutableMap()
            rooms = rooms.map { r ->
                val ws = r.workState ?: return@map r
                val known = roomStopEpochs[r.id] ?: 0
                if (ws.stopEpoch >= known) {
                    if (ws.stopEpoch > known) taskSnapshots.remove(r.id)
                    roomStopEpochs[r.id] = ws.stopEpoch
                    updatedWorkStates[r.id] = ws
                    val resolvedTasks = ws.tasks
                        ?: (if (ws.stopEpoch == known && r.id == activeRoomID && taskSnapshots.containsKey(r.id)) previousRoomTasks[r.id] else null)
                        ?: r.tasks
                    r.copy(tasks = resolvedTasks)
                } else {
                    val kept = updatedWorkStates[r.id]
                    if (kept != null) r.copy(workState = kept, tasks = kept.tasks ?: previousRoomTasks[r.id] ?: r.tasks) else r
                }
            }
            archivedRooms = archivedRooms.map { r ->
                val ws = r.workState ?: return@map r
                val known = roomStopEpochs[r.id] ?: 0
                if (ws.stopEpoch >= known) {
                    if (ws.stopEpoch > known) taskSnapshots.remove(r.id)
                    roomStopEpochs[r.id] = ws.stopEpoch
                    updatedWorkStates[r.id] = ws
                    val resolvedTasks = ws.tasks
                        ?: (if (ws.stopEpoch == known && r.id == activeRoomID && taskSnapshots.containsKey(r.id)) previousRoomTasks[r.id] else null)
                        ?: r.tasks
                    r.copy(tasks = resolvedTasks)
                } else {
                    val kept = updatedWorkStates[r.id]
                    if (kept != null) r.copy(workState = kept, tasks = kept.tasks ?: previousRoomTasks[r.id] ?: r.tasks) else r
                }
            }
            roomWorkStates = updatedWorkStates
            roomTasks = (rooms + archivedRooms).associate { r ->
                r.id to (updatedWorkStates[r.id]?.tasks ?: r.tasks)
            }.filterValues { it.isNotEmpty() }
            if (state["modelSettings"].obj != null) modelSummary = state["modelSettings"]
            if (state["fieldSummary"].obj != null) {
                fieldActiveTensions = state["fieldSummary"]["active_tensions"].int ?: 0
                fieldOpenIdeas = state["fieldSummary"]["open_ideas"].int ?: 0
            }
            openIdeas = state["openIdeas"].array.orEmpty()
            if (state["proactiveSettings"].obj != null) proactiveSettings = state["proactiveSettings"]
            val stateProfile = SummonUserProfile.parse(state["userProfile"])
            if (stateProfile != null) {
                applyUserProfile(stateProfile)
            } else if (userProfile == null) {
                val fetched = runCatching {
                    SummonUserProfile.parse(withContext(Dispatchers.IO) { activeApi.requestJson("/api/user-profile") })
                }.getOrNull()
                if (connection != connectionGeneration || node != nodeGeneration) return
                if (fetched != null) applyUserProfile(fetched)
            }
            activeNodeID?.let { id ->
                remoteNodeRooms = remoteNodeRooms + (id to rooms)
                remoteNodeBots = remoteNodeBots + (id to bots)
            }
            errorMessage = null
            lastSyncAt = System.currentTimeMillis()
            if (connection != connectionGeneration || node != nodeGeneration) return
            if (includeRemote) online.filter { it.id != activeNodeID }.forEach { scheduleRemoteRefresh(it.id) }
            if (connection == connectionGeneration && node == nodeGeneration) schedulePersistence()
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) {
            if (connection != connectionGeneration || node != nodeGeneration) return
            if ((error as? SummonApiException)?.status == 401) {
                logoutHub()
                errorMessage = "请使用 Summon Bot 账号登录。"
                return
            }
            if (!protocolReady) protocolNotice = startupError(error) else handle(error)
        } finally {
            if (connection == connectionGeneration && node == nodeGeneration) {
                isRefreshing = false; isLoading = false
                if (refreshAgain) { refreshAgain = false; scheduleRefresh(includeRemote = false) }
            }
        }
    }

    private fun acceptStartup(startup: SummonBootstrap) {
        protocolReady = startup.ready
        protocolNotice = startup.notice
        needsClientUpdate = startup.protocolVersion > SummonApiClient.PROTOCOL_VERSION
    }

    private fun startupError(error: Exception): String = when {
        error is SummonApiException && error.status == 404 && error.code == null -> "正在等待服务支持当前协议。草稿和待确认的发送已保留。"
        error is SummonApiException && error.status == 503 && error.code == "updating" -> "服务正在更新。草稿和待确认的发送已保留。"
        else -> error.localizedMessage ?: "暂时无法连接服务。"
    }

    private fun handle(error: Exception) {
        when {
            error is SummonApiException && error.status == 426 -> {
                protocolReady = false; isConnected = false
                protocolNotice = "正在重新检查服务协议。"
                scheduleRefresh()
            }
            error is SummonApiException && error.status == 503 && error.code == "updating" ->
                protocolNotice = "服务正在更新。草稿和待确认的发送已保留。"
            else -> errorMessage = error.localizedMessage
        }
    }

    suspend fun selectRoom(id: String) {
        ensureRoomActive(id)
        loadRoom(id)
    }

    fun ensureRoomActive(id: String) {
        activeRoomID = id
        recordRoomOpenedPresence(id)
    }
    fun deactivateRoom(id: String) {
        if (activeRoomID == id) {
            activeRoomID = null
            reportPresenceTransition("heartbeat", null)
        }
    }

    fun isRoomOpen(id: String): Boolean = protocolReady && activeRoomID == id

    private val workingExecutionStatuses = setOf(
        "opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"
    )

    fun workingBotIDsForRoom(id: String): Set<String> {
        if (room(id)?.isArchived != false) return emptySet()
        val ids = mutableSetOf<String>()
        for (activity in activitiesForRoom(id)) {
            if (activity.isWorking && bot(activity.botId)?.isPaused != true) {
                ids.add(activity.botId)
            }
        }
        val execs = workStateForRoom(id)?.liveExecutions ?: activeExecutionsForRoom(id)
        for (exec in execs) {
            if (exec["status"].stringValue in workingExecutionStatuses) {
                val botId = exec["execution_actor"]["id"].string ?: exec["bot_id"].string
                if (!botId.isNullOrBlank() && bot(botId)?.isPaused != true) {
                    ids.add(botId)
                }
            }
        }
        optimisticWorkForRoom(id)?.let { opt ->
            if (bot(opt.botId)?.isPaused != true) ids.add(opt.botId)
        }
        return ids
    }

    fun isBotWorkingInRoom(botId: String, roomId: String): Boolean {
        if (room(roomId)?.isArchived != false) return false
        if (bot(botId)?.isPaused == true) return false
        if (optimisticWorkForRoom(roomId)?.botId == botId) return true
        if (activitiesForRoom(roomId).any { it.botId == botId && it.isWorking }) return true
        val execs = workStateForRoom(roomId)?.liveExecutions ?: activeExecutionsForRoom(roomId)
        for (exec in execs) {
            if (exec["status"].stringValue in workingExecutionStatuses) {
                val id = exec["execution_actor"]["id"].string ?: exec["bot_id"].string
                if (id == botId) return true
            }
        }
        return false
    }

    fun isBotWorking(botId: String): Boolean {
        val target = bot(botId) ?: return false
        if (target.isPaused) return false
        if (target.activity == "working") return true
        return rooms.any { !it.isArchived && isBotWorkingInRoom(botId, it.id) }
    }

    fun botMotion(botId: String, roomId: String? = null): String {
        val target = bot(botId) ?: return "idle"
        if (target.isPaused) return "asleep"
        if (roomId != null) {
            if (isBotWorkingInRoom(botId, roomId)) return "work"
        } else if (isBotWorking(botId)) {
            return "work"
        }
        if (target.activity == "error") return "failed"
        return "idle"
    }

    fun messagesForRoom(id: String, includePending: Boolean = true): List<SummonMessage> {
        val remote = messageHistory[id].orEmpty()
        val confirmed = remote.filter(SummonMessage::isOwn).mapNotNull(SummonMessage::clientId).toSet()
        return remote + pendingMessages.filter { it.roomID == id && (includePending || it.status == "sent") && it.clientID !in confirmed }.map(SummonPendingMessage::message)
    }

    fun room(id: String): SummonRoom? = rooms.firstOrNull { it.id == id } ?: archivedRooms.firstOrNull { it.id == id }
    fun bot(id: String): SummonBot? = bots.firstOrNull { it.id == id }
    fun name(message: SummonMessage): String {
        if (message.isOwn) return userDisplayName
        return message.senderName?.takeIf { it.isNotBlank() } ?: anyBot(message.senderId)?.name ?: name(message.senderId)
    }
    fun name(id: String): String = when (id) {
        "user" -> userDisplayName
        "system", "platform" -> "Summon 平台"
        else -> bot(id)?.name ?: id
    }

    fun label(ref: SummonReference): String = when (ref.kind) {
        "bot", "user" -> name(ref.id)
        "room" -> room(ref.id)?.name ?: ref.id
        "event" -> "消息 · " + ref.id
        "file" -> "资料 · " + ref.id
        "workspace_file" -> "工作区 · " + (ref.filePath?.substringAfterLast('/') ?: ref.filePath ?: ref.id)
        "session" -> "执行会话 · " + ref.id
        "conversation" -> "内部对话 · " + ref.id
        else -> ref.id
    }

    fun activitiesForRoom(id: String): List<SummonRoomActivity> = room(id)?.activities ?: roomActivities[id].orEmpty()
    fun workStateForRoom(id: String): SummonRoomWorkState? = roomWorkStates[id] ?: room(id)?.workState
    fun tasksForRoom(id: String): List<SummonRoomTask> {
        val list = workStateForRoom(id)?.tasks ?: roomTasks[id] ?: room(id)?.tasks.orEmpty()
        return list.filterNot { it.status == "cancelled" }
    }

    private fun applyWorkState(roomId: String, workState: SummonRoomWorkState) {
        val known = roomStopEpochs[roomId] ?: 0
        if (workState.stopEpoch < known) return
        if (workState.stopEpoch > known) taskSnapshots.remove(roomId)
        roomStopEpochs[roomId] = workState.stopEpoch
        roomWorkStates = roomWorkStates + (roomId to workState)
        val wsTasks = workState.tasks
        if (wsTasks != null) {
            roomTasks = if (wsTasks.isNotEmpty()) roomTasks + (roomId to wsTasks) else roomTasks - roomId
        }
        roomExecutions = roomExecutions + (roomId to workState.liveExecutions)
        rooms = rooms.map { if (it.id == roomId) it.copy(workState = workState, tasks = wsTasks ?: it.tasks) else it }
        archivedRooms = archivedRooms.map { if (it.id == roomId) it.copy(workState = workState, tasks = wsTasks ?: it.tasks) else it }
    }
    suspend fun fetchVault(): Pair<String?, List<SummonVaultItem>> {
        val data = request("/api/vault")
        val label = data["protection"]["label"].string
        val items = data["items"].array.orEmpty().mapNotNull(SummonVaultItem::parse)
        return label to items
    }
    suspend fun fetchVaultItems(): List<SummonVaultItem> = fetchVault().second
    suspend fun revealVaultField(id: String, key: String): String {
        val data = request(
            "/api/vault/${SummonApiClient.component(id)}/reveal",
            "POST",
            SummonJson.obj("key" to SummonJson.Str(key)),
        )
        return data["value"].string ?: throw SummonApiException.invalidResponse
    }
    suspend fun saveVaultItem(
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
    suspend fun deleteVaultItem(id: String) {
        request("/api/vault/${SummonApiClient.component(id)}", "DELETE")
    }
    suspend fun resumeRoomTask(roomId: String, taskId: String, goalRevision: Int? = null, revision: Int? = null) {
        val body = SummonJson.Obj(buildMap {
            put("action", SummonJson.Str("resume"))
            if (goalRevision != null) put("goal_revision", SummonJson.Num(goalRevision.toDouble()))
            if (revision != null) put("revision", SummonJson.Num(revision.toDouble()))
        })
        val res = request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", body)
        SummonRoomWorkState.parse(res["work_state"])?.let { applyWorkState(roomId, it) }
        scheduleActiveRoomRefresh(roomId, 80L)
        scheduleRefresh()
    }
    suspend fun stopRoomTask(roomId: String, taskId: String, pauseWakeups: Boolean = true) {
        val res = request(
            roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId),
            "POST",
            SummonJson.obj("action" to SummonJson.Str("cancel"), "pause_wakeups" to SummonJson.Bool(pauseWakeups)),
        )
        SummonRoomWorkState.parse(res["work_state"])?.let { applyWorkState(roomId, it) }
        scheduleActiveRoomRefresh(roomId, 80L)
        scheduleRefresh()
    }
    suspend fun approveRoomGate(roomId: String, taskId: String, gateId: String? = null, goalRevision: Int? = null, revision: Int? = null, stageId: String? = null) {
        val body = SummonJson.Obj(buildMap {
            put("action", SummonJson.Str("approve_gate"))
            if (!gateId.isNullOrBlank()) put("gate_id", SummonJson.Str(gateId))
            if (goalRevision != null) put("goal_revision", SummonJson.Num(goalRevision.toDouble()))
            if (revision != null) put("revision", SummonJson.Num(revision.toDouble()))
            if (!stageId.isNullOrBlank()) put("stage_id", SummonJson.Str(stageId))
        })
        val res = request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", body)
        SummonRoomWorkState.parse(res["work_state"])?.let { applyWorkState(roomId, it) }
        scheduleActiveRoomRefresh(roomId, 80L)
        scheduleRefresh()
    }
    suspend fun actOnMandate(mandateId: String, action: String, version: Int? = null) {
        val body = SummonJson.Obj(buildMap {
            if (version != null) put("version", SummonJson.Num(version.toDouble()))
        })
        request("/api/mandates/${SummonApiClient.component(mandateId)}/${SummonApiClient.component(action)}", "POST", body)
        scheduleRefresh()
    }
    suspend fun pauseRoomWakeup(roomId: String, wakeup: SummonRoomWorkWakeup) {
        request(
            "/api/wakeups",
            "POST",
            SummonJson.obj(
                "bot" to SummonJson.Str(wakeup.botId),
                "id" to SummonJson.Str(wakeup.id),
                "revision" to SummonJson.Num((wakeup.revision ?: 1).toDouble()),
                "enabled" to SummonJson.Bool(false),
            ),
        )
        roomWorkStates[roomId]?.let { ws ->
            val updated = ws.copy(activeWakeups = ws.activeWakeups.filterNot { it.id == wakeup.id })
            roomWorkStates = roomWorkStates + (roomId to updated)
            rooms = rooms.map { if (it.id == roomId) it.copy(workState = updated) else it }
        }
        scheduleActiveRoomRefresh(roomId, 80L)
        scheduleRefresh()
    }
    suspend fun dismissAwaitingReply(roomId: String, taskId: String? = null, messageId: String? = null) {
        if (roomId in dismissingRoomIDs) return
        dismissingRoomIDs = dismissingRoomIDs + roomId
        val connection = connectionGeneration
        val node = nodeGeneration
        val pairs = mutableListOf<Pair<String, SummonJson>>()
        if (!taskId.isNullOrBlank()) pairs += "task_id" to SummonJson.Str(taskId)
        if (!messageId.isNullOrBlank()) pairs += "message_id" to SummonJson.Str(messageId)
        try {
            request(roomPath(roomId) + "/dismiss-awaiting-reply", "POST", SummonJson.obj(*pairs.toTypedArray()))
        } finally {
            if (connection == connectionGeneration && node == nodeGeneration) {
                dismissingRoomIDs = dismissingRoomIDs - roomId
                scheduleActiveRoomRefresh(roomId, 80L)
                scheduleRefresh(includeRemote = false)
            }
        }
    }
    suspend fun clearRoomTask(roomId: String, taskId: String) {
        val wasWaiting = tasksForRoom(roomId).firstOrNull { it.id == taskId }?.isWaiting == true
        request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", SummonJson.obj("action" to SummonJson.Str("clear")))
        val remaining = tasksForRoom(roomId).filterNot { it.id == taskId }
        roomTasks = if (remaining.isEmpty()) roomTasks - roomId else roomTasks + (roomId to remaining)
        if (wasWaiting) {
            messageHistory[roomId]?.let { history ->
                val updated = history.map { msg ->
                    if (!msg.isOwn && msg.prompt == null && msg.awaitingReply) msg.copy(awaitingReply = false) else msg
                }
                messageHistory = messageHistory + (roomId to updated)
            }
        }
        rooms = rooms.map { room ->
            if (room.id != roomId) room
            else room.copy(
                tasks = remaining,
                pendingPrompt = if (wasWaiting && room.pendingPrompt?.kind in setOf("reply", "task_waiting")) null else room.pendingPrompt,
            )
        }
        if (draftTaskIds[roomId] == taskId) setDraftTask(null, null, roomId)
        scheduleActiveRoomRefresh(roomId, 80L)
        scheduleRefresh()
    }
    suspend fun dismissTaskAlert(roomId: String, taskId: String) {
        request(roomPath(roomId) + "/tasks/" + SummonApiClient.component(taskId), "POST", SummonJson.obj("action" to SummonJson.Str("dismiss_alert")))
        val updated = tasksForRoom(roomId).map { if (it.id == taskId) it.copy(observerAlert = null) else it }
        roomTasks = roomTasks + (roomId to updated)
        rooms = rooms.map { if (it.id == roomId) it.copy(tasks = updated) else it }
        scheduleActiveRoomRefresh(roomId, 80L)
    }
    suspend fun listRoomWebhooks(roomId: String): List<SummonRoomWebhook> {
        val data = request(roomPath(roomId) + "/webhooks")
        val list = data["items"].array ?: data["webhooks"].array
        return list.orEmpty().mapNotNull(SummonRoomWebhook::parse)
    }
    suspend fun createRoomWebhook(
        roomId: String,
        name: String,
        mode: String,
        targetBotId: String?,
        instructions: String?,
        pushApns: Boolean,
    ): SummonWebhookSecret {
        val body = SummonJson.Obj(buildMap {
            put("name", SummonJson.Str(name.trim()))
            put("mode", SummonJson.Str(mode))
            if (!targetBotId.isNullOrBlank()) put("bot_id", SummonJson.Str(targetBotId))
            if (!instructions.isNullOrBlank()) put("instructions", SummonJson.Str(instructions.trim()))
            put("push_apns", SummonJson.Bool(pushApns))
        })
        val data = request(roomPath(roomId) + "/webhooks", "POST", body)
        val webhook = SummonRoomWebhook.parse(data["webhook"]) ?: throw SummonApiException.invalidResponse
        return SummonWebhookSecret(
            webhook = webhook,
            token = data["token"].string,
            hubUrl = data["hub_url"].string ?: webhook.hubUrl,
            curlExample = data["curl_example"].string,
            title = "Webhook 已创建",
        )
    }
    suspend fun updateRoomWebhook(roomId: String, webhookId: String, enabled: Boolean) {
        request(
            roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId),
            "PATCH",
            SummonJson.obj("enabled" to SummonJson.Bool(enabled)),
        )
    }
    suspend fun editRoomWebhook(
        roomId: String,
        webhookId: String,
        name: String? = null,
        mode: String? = null,
        targetBotId: String? = null,
        includeBotId: Boolean = false,
        instructions: String? = null,
        pushApns: Boolean? = null,
        rotate: Boolean = false,
    ): SummonWebhookSecret {
        val body = SummonJson.Obj(buildMap {
            if (name != null) put("name", SummonJson.Str(name.trim()))
            if (mode != null) put("mode", SummonJson.Str(mode))
            if (includeBotId) {
                put("bot_id", if (!targetBotId.isNullOrBlank()) SummonJson.Str(targetBotId) else SummonJson.Null)
            }
            if (instructions != null) put("instructions", SummonJson.Str(instructions.trim()))
            if (pushApns != null) put("push_apns", SummonJson.Bool(pushApns))
            if (rotate) put("rotate", SummonJson.Bool(true))
        })
        val data = request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId), "PATCH", body)
        val webhook = SummonRoomWebhook.parse(data["webhook"]) ?: throw SummonApiException.invalidResponse
        return SummonWebhookSecret(
            webhook = webhook,
            token = data["token"].string,
            hubUrl = data["hub_url"].string ?: webhook.hubUrl,
            curlExample = data["curl_example"].string,
            title = if (rotate) "Token 已轮换" else "Webhook 已更新",
        )
    }
    suspend fun testRoomWebhook(roomId: String, webhookId: String): SummonJson =
        request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId) + "/test", "POST", SummonJson.Obj(emptyMap()))
    suspend fun listRoomWebhookLogs(roomId: String, webhookId: String, limit: Int = 20): List<SummonWebhookLog> {
        val data = request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId) + "/logs?limit=$limit")
        return data["items"].array.orEmpty().mapNotNull(SummonWebhookLog::parse)
    }
    suspend fun deleteRoomWebhook(roomId: String, webhookId: String) {
        request(roomPath(roomId) + "/webhooks/" + SummonApiClient.component(webhookId), "DELETE", null)
    }
    fun optimisticWorkForRoom(id: String): SummonOptimisticWork? {
        val work = optimisticRoomWork[id] ?: return null
        if (System.currentTimeMillis() - work.startedAtMs > 12_000L) return null
        return work
    }
    fun executionsForRoom(id: String): List<SummonJson> = roomExecutions[id].orEmpty()
    fun activeExecutionsForRoom(id: String): List<SummonJson> {
        val live = setOf("opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input")
        return roomExecutions[id].orEmpty().filter { it["status"].stringValue in live }
    }
    fun suspendedRunsForRoom(roomId: String): List<SummonJson> =
        roomSuspendedRuns[roomId].orEmpty()
    suspend fun retrySuspendedRun(conversationId: String, runId: String?) {
        val fields = mutableListOf(
            "target" to SummonJson.obj("kind" to SummonJson.Str("conversation"), "id" to SummonJson.Str(conversationId))
        )
        if (!runId.isNullOrBlank()) fields += "run_id" to SummonJson.Str(runId)
        request("/api/executions/retry", "POST", SummonJson.Obj(fields.toMap()))
        scheduleRefresh()
    }
    suspend fun dismissSuspendedRun(roomId: String, botId: String?, runId: String?) {
        val fields = mutableListOf<Pair<String, SummonJson>>()
        if (!runId.isNullOrBlank()) fields += "run_id" to SummonJson.Str(runId)
        if (!botId.isNullOrBlank()) fields += "bot_id" to SummonJson.Str(botId)
        request(roomPath(roomId) + "/suspended/dismiss", "POST", SummonJson.Obj(fields.toMap()))
        scheduleActiveRoomRefresh(roomId, 80L)
        scheduleRefresh()
    }
    suspend fun stopRoom(roomId: String, pauseWakeups: Boolean = true) {
        optimisticRoomWork = optimisticRoomWork - roomId
        val res = request(
            roomPath(roomId) + "/stop",
            "POST",
            SummonJson.obj("pause_wakeups" to SummonJson.Bool(pauseWakeups)),
        )
        res["stop_epoch"].int?.let { epoch ->
            roomStopEpochs[roomId] = maxOf(roomStopEpochs[roomId] ?: 0, epoch)
        }
        roomActivities = roomActivities + (roomId to emptyList())
        val ws = SummonRoomWorkState.parse(res["work_state"])
        if (ws != null) {
            applyWorkState(roomId, ws)
        } else {
            roomTasks = roomTasks - roomId
            roomExecutions = roomExecutions + (roomId to emptyList())
        }
        scheduleActiveRoomRefresh(roomId, 120L)
        scheduleRefresh()
    }
    fun pendingMessage(message: SummonMessage): SummonPendingMessage? =
        pendingMessages.firstOrNull { it.clientID == message.clientId && it.roomID == message.roomId }

    fun canLoadOlder(id: String): Boolean = id in cursors

    private fun applyTaskPatch(items: List<SummonJson>, patch: SummonJson): List<SummonJson> {
        val records = items.associateBy { it["id"].stringValue }.toMutableMap()
        for (id in patch["removed"].array.orEmpty()) records.remove(id.stringValue)
        for (item in patch["upserts"].array.orEmpty()) records[item["id"].stringValue] = item
        for (update in patch["updates"].array.orEmpty()) {
            val id = update["id"].stringValue
            val record = requireNotNull(records[id]?.obj).toMutableMap()
            record.putAll(update["values"].obj.orEmpty())
            for (key in update["removedKeys"].array.orEmpty()) record.remove(key.stringValue)
            for ((key, change) in update["lists"].obj.orEmpty()) {
                record[key] = SummonJson.Arr(applyTaskPatch(record[key]?.array.orEmpty(), change))
            }
            records[id] = SummonJson.Obj(record)
        }
        val order = patch["order"].array?.map { it.stringValue } ?: items.map { it["id"].stringValue }
        return order.map { requireNotNull(records[it]) }
    }

    private fun resetRoomHistory(epoch: String?) {
        historyEpoch = epoch
        messageHistory = emptyMap(); deliveries = emptyMap(); messageSummaries = emptyMap(); cursors = emptyMap()
        roomActivities = emptyMap(); roomSuspendedRuns = emptyMap(); roomMessageStates = emptyMap(); roomExecutions = emptyMap(); roomTasks = emptyMap(); roomWorkStates = emptyMap()
        roomVersions.clear(); roomStopEpochs.clear(); taskSnapshots.clear()
    }

    suspend fun loadRoom(id: String, older: Boolean = false) {
        val api = client ?: return
        if (!protocolReady) return
        if (older) {
            if (!olderReads.add(id)) return
        } else if (!roomReads.add(id)) {
            latestReadsWaiting.add(id)
            return
        }
        val connection = connectionGeneration
        val node = nodeGeneration
        try {
            val requestedEpoch = historyEpoch
            val cursor = if (older) cursors[id] ?: return else null
            val previousTasks = taskSnapshots[id]
            val suffix = cursor?.let { "?taskSync=1&cursor=" + SummonApiClient.component(it) }
                ?: ("?active=1&taskSync=1" + (previousTasks?.let { "&sinceTask=" + SummonApiClient.component(it.cursor) } ?: ""))
            val snapshot = withContext(Dispatchers.IO) { api.requestJson(roomPath(id) + "/messages" + suffix) }
            if (connection != connectionGeneration || node != nodeGeneration) return
            val room = SummonRoom.parse(snapshot["room"])
            if (room.id != id || (this.room(id) == null && activeRoomID != id)) return
            if (older && (cursor != cursors[id] || requestedEpoch != historyEpoch)) return
            if (snapshot["historyEpoch"].string != historyEpoch) {
                if (older || requestedEpoch != historyEpoch) return
                resetRoomHistory(snapshot["historyEpoch"].string)
                scheduleRefresh()
            }
            val page = snapshot["messages"].array.orEmpty().map { SummonMessage.parse(it) }
            val cached = messageHistory[id].orEmpty()
            val pageIDs = page.map(SummonMessage::id).toSet()
            val retainCache = older || cached.any { it.id in pageIDs }
            val all = ((if (retainCache) cached else emptyList()) + page).associateBy(SummonMessage::id).values
                .sortedWith(compareBy({ it.createdAt.orEmpty() }, { it.sequence ?: 0 }, { it.id }))
            messageHistory = messageHistory + (id to all)
            if (older || all.firstOrNull()?.id == page.firstOrNull()?.id) {
                val next = snapshot["cursor"].string
                cursors = if (next != null) cursors + (id to next) else cursors - id
            }
            deliveries = deliveries + snapshot["deliveries"].obj.orEmpty().mapValues { SummonDelivery.list(it.value) }
            messageSummaries = messageSummaries + snapshot["summaries"].obj.orEmpty().mapValues { SummonMessageSummary.list(it.value) }
            val pageStates = snapshot["messageStates"].obj.orEmpty()
            val baseStates = if (retainCache) roomMessageStates[id].orEmpty() else emptyMap()
            roomMessageStates = roomMessageStates + (id to (baseStates + pageStates))
            if (!older) {
                val incomingWorkState = SummonRoomWorkState.parse(snapshot["work_state"])
                val knownEpoch = roomStopEpochs[id] ?: 0
                val isStaleWorkState = incomingWorkState != null && incomingWorkState.stopEpoch < knownEpoch
                val nextActivities = if (isStaleWorkState) roomActivities[id].orEmpty() else SummonRoomActivity.list(snapshot["activities"])
                val nextSuspended = snapshot["suspendedRuns"].array.orEmpty()
                val nextTasks = if (isStaleWorkState) {
                    roomTasks[id].orEmpty()
                } else {
                    if (incomingWorkState != null) {
                        roomStopEpochs[id] = maxOf(knownEpoch, incomingWorkState.stopEpoch)
                        roomWorkStates = roomWorkStates + (id to incomingWorkState)
                    }
                    val full = snapshot["tasks"].array
                    val taskCursor = snapshot["taskCursor"].string
                    val patches = snapshot["taskPatches"].array
                    try {
                        val wsTasks = incomingWorkState?.tasks
                        if (wsTasks != null) {
                            if (full != null && taskCursor != null) {
                                taskSnapshots[id] = TaskSnapshot(taskCursor, full, wsTasks)
                            }
                            wsTasks
                        } else {
                            val records = full ?: patches.orEmpty().fold(previousTasks?.records.orEmpty(), ::applyTaskPatch)
                            val tasks = if (previousTasks != null && full == null && patches.isNullOrEmpty()) previousTasks.tasks
                                else records.mapNotNull(SummonRoomTask::parse)
                            if (taskCursor != null) taskSnapshots[id] = TaskSnapshot(taskCursor, records, tasks)
                            else taskSnapshots.remove(id)
                            tasks
                        }
                    } catch (_: IllegalArgumentException) {
                        taskSnapshots.remove(id)
                        if (previousTasks != null) latestReadsWaiting.add(id)
                        roomTasks[id].orEmpty()
                    }
                }
                if (!isStaleWorkState) {
                    roomActivities = roomActivities + (id to nextActivities)
                    roomTasks = if (nextTasks.isNotEmpty()) roomTasks + (id to nextTasks) else roomTasks - id
                    roomExecutions = roomExecutions + (id to (incomingWorkState?.liveExecutions ?: snapshot["activeExecutions"].array.orEmpty()))
                }
                roomSuspendedRuns = roomSuspendedRuns + (id to nextSuspended)
                val resolvedWorkState = if (isStaleWorkState) roomWorkStates[id] else (incomingWorkState ?: room.workState)
                upsertRoom(room.copy(tasks = nextTasks, workState = resolvedWorkState, activities = nextActivities))
                roomVersions[id] = (roomVersions[id] ?: 0) + 1
                reconcileOptimisticWork(id, all, nextActivities, nextSuspended)
            }
            val confirmed = page.filter(SummonMessage::isOwn).mapNotNull(SummonMessage::clientId).toSet()
            val staged = pendingMessages.filter { it.roomID == id && it.clientID in confirmed }.flatMap { it.message.attachments }
            pendingMessages = pendingMessages.filterNot { it.roomID == id && it.clientID in confirmed }
            if (staged.isNotEmpty() && persistComposer()) staged.forEach(::discardStagedAttachment)
            schedulePersistence()
            lastSyncAt = System.currentTimeMillis()
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) { if (connection == connectionGeneration && node == nodeGeneration && id == activeRoomID) handle(error) }
        finally {
            if (connection == connectionGeneration && node == nodeGeneration) {
                if (older) olderReads.remove(id)
                else {
                    roomReads.remove(id)
                    if (latestReadsWaiting.remove(id) && activeRoomID == id) scheduleActiveRoomRefresh(id, 0L)
                }
            }
        }
    }

    private fun preferredWorkingBotId(roomId: String, deliveries: List<SummonDelivery>, mentions: List<String>): String? {
        for (delivery in deliveries) {
            val bot = bot(delivery.botId)
            if (bot != null && !bot.isPaused) return bot.id
        }
        val room = room(roomId) ?: return null
        for (mention in mentions) {
            if (mention in room.members) {
                val bot = bot(mention)
                if (bot != null && !bot.isPaused) return bot.id
            }
        }
        room.leadBotId?.let { leadId ->
            val lead = bot(leadId)
            if (lead != null && !lead.isPaused) return lead.id
        }
        val memberBots = room.members.mapNotNull { bot(it) }.filterNot { it.isPaused }
        memberBots.firstOrNull { it.roleId !in listOf("eggbot", "tool-onboarding") }?.let { return it.id }
        return memberBots.firstOrNull()?.id
    }

    private fun reconcileOptimisticWork(
        roomId: String,
        messages: List<SummonMessage>,
        activities: List<SummonRoomActivity>,
        suspendedRuns: List<SummonJson>,
    ) {
        val work = optimisticRoomWork[roomId] ?: return
        if (activities.isNotEmpty() || activeExecutionsForRoom(roomId).isNotEmpty() || suspendedRuns.isNotEmpty()) {
            optimisticRoomWork = optimisticRoomWork - roomId
            return
        }
        val sentIdx = messages.indexOfFirst { it.id == work.sentMessageId }
        if (sentIdx >= 0) {
            val hasReplyAfter = messages.drop(sentIdx + 1).any { !it.isOwn && it.senderId != "system" && it.senderId != "platform" }
            if (hasReplyAfter) {
                optimisticRoomWork = optimisticRoomWork - roomId
                return
            }
        }
        if (System.currentTimeMillis() - work.startedAtMs >= 3000L) {
            optimisticRoomWork = optimisticRoomWork - roomId
        }
    }

    suspend fun createBot(name: String, avatar: SummonAvatar, instructions: String): SummonBot {
        val body = SummonJson.obj("name" to SummonJson.Str(name), "instructions" to SummonJson.Str(instructions), "avatar" to avatar.toJson())
        return SummonBot.parse(request("/api/bots", "POST", body, newID())).also(::upsertBot)
    }

    suspend fun updateBot(bot: SummonBot, vararg changes: Pair<String, SummonJson>): SummonBot {
        val revision = bot.revision ?: throw SummonApiException.invalidResponse
        val body = SummonJson.Obj(mapOf(*changes) + ("revision" to revision.numOrNull()))
        val result = request("/api/bots/" + SummonApiClient.component(bot.id), "PATCH", body, newID())
        return SummonBot.parse(result).also(::upsertBot)
    }

    suspend fun setAvatar(avatar: SummonAvatar, botID: String): SummonBot {
        val result = request("/api/bots/" + SummonApiClient.component(botID), "PATCH", SummonJson.obj("avatar" to avatar.toJson()), newID())
        return SummonBot.parse(result).also(::upsertBot)
    }

    suspend fun createConversationalGroup(rawText: String, workspaceID: String? = null): SummonRoom {
        val text = rawText.trim()
        if (text.isEmpty() || !protocolReady) throw SummonApiException.invalidResponse
        val room = createRoom("", emptyList(), mode = "group", workspaceID = workspaceID, skipWelcome = true, autoTitle = true)
        refresh()
        val leadId = room.leadBotId?.takeIf { id -> id in room.members && bots.firstOrNull { it.id == id }?.isPaused != true }
            ?: bots.firstOrNull { it.roleId == "group-lead" && !it.isPaused && it.id in room.members }?.id
        val mentions = listOfNotNull(leadId)
        val id = newID()
        val message = SummonMessage(
            id = "local-$id",
            roomId = room.id,
            senderId = "user",
            content = text,
            mentions = mentions,
            clientId = id,
            createdAt = Instant.now().toString(),
        )
        pendingMessages = pendingMessages + SummonPendingMessage(id, message, "queued", null)
        deliver(id, queryFirst = false)
        return room
    }

    private suspend fun createRoom(name: String, members: List<String>, mode: String, workspaceID: String? = null, skipWelcome: Boolean = false, autoTitle: Boolean = false): SummonRoom {
        val body = SummonJson.Obj(buildMap {
            put("members", members.toJsonStrings())
            put("mode", SummonJson.Str(mode))
            if (name.isNotEmpty()) put("title", SummonJson.Str(name))
            if (!workspaceID.isNullOrEmpty()) put("workspace", SummonJson.Str(workspaceID))
            if (skipWelcome) put("skip_welcome", SummonJson.Bool(true))
            if (autoTitle) put("auto_title", SummonJson.Bool(true))
        })
        return SummonRoom.parse(request("/api/rooms", "POST", body, newID())).also(::upsertRoom)
    }

    suspend fun updateRoom(room: SummonRoom, name: String, members: List<String>, initiativePolicy: String? = null, roomPresentation: String? = null) {
        val title = name.trim()
        changeRoom(room, buildMap {
            if (title.isNotEmpty() && title != room.name) put("title", SummonJson.Str(title))
            if (!initiativePolicy.isNullOrBlank() && initiativePolicy != room.resolvedInitiativePolicy) {
                put("initiative_policy", SummonJson.Str(initiativePolicy))
            }
            if (!roomPresentation.isNullOrBlank() && roomPresentation != room.resolvedRoomPresentation) {
                put("room_presentation", SummonJson.Str(roomPresentation))
            }
            put("add_members", members.filterNot { it in room.members }.toJsonStrings())
            put("remove_members", room.members.filter { it != "user" && it !in members }.toJsonStrings())
        })
    }

    private fun presenceDeviceId(): String {
        val key = "presence_device_id_v1"
        val existing = prefs.getString(key, null)
        if (!existing.isNullOrBlank()) return existing
        val created = "android-${newID()}"
        prefs.edit().putString(key, created).apply()
        return created
    }

    private fun startPresenceLoop() {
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

    private fun recordRoomOpenedPresence(roomId: String) {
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

    fun reportPresenceTransition(type: String, roomId: String? = null, composing: Boolean? = null) {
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

    fun reportComposing(roomId: String, active: Boolean) {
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

    fun reportVisibilitySnapshot(roomId: String, lastReadSeq: Int? = null, visibleResults: List<SummonDeliveryMeta> = emptyList()) {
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

    suspend fun loadFieldOverview(): SummonJson {
        val data = request("/api/field/overview")
        fieldOverview = data
        if (data["proactive_settings"].obj != null) proactiveSettings = data["proactive_settings"]
        fieldActiveTensions = data["tensions"].array?.size ?: 0
        fieldOpenIdeas = data["ideas"].array?.size ?: 0
        return data
    }

    suspend fun dismissFieldTension(id: String, revision: Int?) {
        val body = SummonJson.Obj(buildMap {
            put("reason", SummonJson.Str("用户已取消关注"))
            if (revision != null) put("revision", revision.numOrNull())
        })
        request("/api/field/tensions/${SummonApiClient.component(id)}/dismiss", "POST", body)
        runCatching { loadFieldOverview() }
    }

    suspend fun actOnFieldIdea(id: String, action: String): String? {
        val res = request(
            "/api/field/ideas/${SummonApiClient.component(id)}/action",
            "POST",
            SummonJson.obj("action" to SummonJson.Str(action)),
        )
        openIdeas = openIdeas.filterNot { it["id"].string == id }
        fieldOpenIdeas = openIdeas.size
        runCatching { loadFieldOverview() }
        scheduleRefresh()
        return res["dispatched_room_id"].string
    }

    suspend fun sendCrossRoomReply(
        roomId: String,
        text: String,
        replyTo: String? = null,
        taskId: String? = null,
        senderId: String? = null,
    ) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val targetRoom = room(roomId)
        val body = SummonJson.Obj(buildMap {
            put("text", SummonJson.Str(clean))
            put("clientId", SummonJson.Str(newID()))
            if (!replyTo.isNullOrBlank()) {
                put("reply_to", SummonJson.obj("kind" to SummonJson.Str("event"), "id" to SummonJson.Str(replyTo)))
            }
            if (!taskId.isNullOrBlank()) {
                put("task_id", SummonJson.Str(taskId))
            }
            if (!senderId.isNullOrBlank() && senderId != "user" && senderId != "system" && targetRoom?.members?.contains(senderId) == true) {
                put("mentions", listOf(senderId).toJsonStrings())
            }
        })
        request(roomPath(roomId) + "/messages", "POST", body)
        rooms = rooms.map { r ->
            if (r.id != roomId) r else {
                val base = r.pendingPrompts.ifEmpty { listOfNotNull(r.pendingPrompt) }
                val remaining = base.filter { p ->
                    when {
                        !replyTo.isNullOrBlank() && p.messageId == replyTo -> false
                        !taskId.isNullOrBlank() && p.taskId == taskId -> false
                        else -> p.kind != "reply"
                    }
                }
                r.copy(pendingPrompt = remaining.firstOrNull(), pendingPrompts = remaining)
            }
        }
        scheduleRefresh()
    }

    suspend fun updateProactiveSettings(patch: Map<String, SummonJson>) {
        val saved = request("/api/proactive-settings", "PUT", SummonJson.Obj(patch))
        proactiveSettings = saved
        runCatching { loadFieldOverview() }
    }

    suspend fun loadSummonDetail(): SummonJson {
        val data = request("/api/summon/detail")
        summonDetail = data
        if (data["proactive_settings"].obj != null) proactiveSettings = data["proactive_settings"]
        return data
    }

    suspend fun actOnMessageCard(messageId: String, action: String): String? {
        val res = request(
            "/api/messages/${SummonApiClient.component(messageId)}/card-action",
            "POST",
            SummonJson.obj("action" to SummonJson.Str(action)),
        )
        activeRoomID?.let { loadRoom(it) }
        runCatching { loadSummonDetail() }
        return res["dispatched_room_id"].string
    }

    suspend fun removeSurfacePreference(rule: String) {
        request(
            "/api/summon/preferences/remove",
            "POST",
            SummonJson.obj("rule" to SummonJson.Str(rule)),
        )
        runCatching { loadSummonDetail() }
    }

    suspend fun leaveRoom(room: SummonRoom) {
        changeRoom(room, mapOf("remove_members" to listOf("user").toJsonStrings()))
        removeLocalRoom(room.id)
    }

    suspend fun archiveRoom(room: SummonRoom) {
        val revision = room.revision ?: throw SummonApiException.invalidResponse
        request(roomPath(room.id) + "/archive", "POST", SummonJson.obj("revision" to revision.numOrNull()))
        refresh()
    }

    suspend fun restoreRoom(room: SummonRoom) {
        val revision = room.revision ?: throw SummonApiException.invalidResponse
        request(roomPath(room.id) + "/restore", "POST", SummonJson.obj("revision" to revision.numOrNull()))
        refresh()
    }

    suspend fun deleteGroup(room: SummonRoom) {
        val revision = room.revision ?: throw SummonApiException.invalidResponse
        request(roomPath(room.id), "DELETE", SummonJson.obj("revision" to revision.numOrNull()))
        removeLocalRoom(room.id)
    }

    private fun removeLocalRoom(id: String) {
        rooms = rooms.filterNot { it.id == id }
        archivedRooms = archivedRooms.filterNot { it.id == id }
        if (activeRoomID == id) activeRoomID = null
        schedulePersistence()
    }

    suspend fun setPin(ref: SummonReference, room: SummonRoom, remove: Boolean) {
        val field = if (remove) "pin_remove" else "pin_add"
        changeRoom(room, mapOf(field to SummonJson.Arr(listOf(ref.toJson()))))
    }

    private suspend fun changeRoom(room: SummonRoom, changes: Map<String, SummonJson>) {
        val revision = room.revision ?: throw SummonApiException.invalidResponse
        val body = SummonJson.Obj(changes + ("revision" to revision.numOrNull()))
        upsertRoom(SummonRoom.parse(request(roomPath(room.id), "PATCH", body, newID())))
    }

    fun draft(id: String): String = drafts[id].orEmpty()
    fun setDraft(value: String, id: String) {
        drafts = drafts + (id to value)
        reportComposing(id, value.isNotBlank())
        schedulePersistence()
    }
    fun setDraftAttachments(value: List<SummonAttachment>, id: String) {
        draftAttachments = draftAttachments + (id to value)
        persistNow()
    }
    fun setDraftMentions(value: List<String>, id: String) { draftMentions = draftMentions + (id to value); schedulePersistence() }
    fun setDraftReply(value: String?, id: String) {
        draftReplies = if (value == null) draftReplies - id else draftReplies + (id to value)
        schedulePersistence()
    }
    fun setDraftReferences(value: List<SummonReference>, id: String) { draftReferences = draftReferences + (id to value); schedulePersistence() }
    fun setDraftTask(taskId: String?, title: String?, roomID: String) {
        if (taskId.isNullOrBlank()) {
            draftTaskIds = draftTaskIds - roomID
            draftTaskTitles = draftTaskTitles - roomID
        } else {
            draftTaskIds = draftTaskIds + (roomID to taskId)
            draftTaskTitles = if (title.isNullOrBlank()) draftTaskTitles - roomID else draftTaskTitles + (roomID to title)
        }
    }

    suspend fun sendMessage(roomID: String) {
        if (!protocolReady || roomID in sendingRoomIDs) return
        val text = draft(roomID)
        val files = draftAttachments[roomID].orEmpty()
        val refs = draftReferences[roomID].orEmpty()
        if (text.isBlank() && files.isEmpty() && refs.isEmpty()) return
        if (files.size > 8) { errorMessage = SummonApiException.tooManyAttachments.message; return }
        val id = newID()
        val roomTargets = room(roomID)?.members?.mapNotNull(::bot)
            ?.map { SummonMentionParser.Target(it.id, it.name, it.resolvedAvatar.color) }
            .orEmpty()
        val resolvedMentions = buildList {
            for (mid in SummonMentionParser.extractMentionIDs(text, roomTargets)) add(mid)
            for (legacy in draftMentions[roomID].orEmpty()) if (legacy !in this) add(legacy)
        }
        val message = SummonMessage(
            id = "local-$id",
            roomId = roomID,
            senderId = "user",
            content = text,
            attachments = files,
            references = refs,
            mentions = resolvedMentions,
            replyTo = draftReplies[roomID],
            clientId = id,
            createdAt = Instant.now().toString(),
            taskId = draftTaskIds[roomID],
        )
        pendingMessages = pendingMessages + SummonPendingMessage(id, message, "queued", null)
        drafts = drafts - roomID; draftAttachments = draftAttachments - roomID; draftMentions = draftMentions - roomID
        draftReplies = draftReplies - roomID; draftReferences = draftReferences - roomID
        draftTaskIds = draftTaskIds - roomID; draftTaskTitles = draftTaskTitles - roomID
        deliver(id, queryFirst = false)
    }

    suspend fun sendPromptResponse(roomID: String, message: SummonMessage, answers: List<SummonJson>, summaryText: String,
                                   skipped: Boolean = false, secretDelivery: SummonJson? = null, originNodeID: String? = null) {
        if (secretDelivery == null && (!protocolReady || roomID in sendingRoomIDs) || (!skipped && answers.isEmpty())) return
        val owner = originNodeID ?: activeNodeID
        val room = if (owner == activeNodeID) room(roomID) else remoteNodeRooms[owner].orEmpty().firstOrNull { it.id == roomID }
        val mentions = if (message.senderId != "user" && message.senderId != "system" && room?.members?.contains(message.senderId) == true) {
            listOf(message.senderId)
        } else emptyList()
        val promptResponse = SummonJson.Obj(buildMap {
            put("prompt_message_id", SummonJson.Str(message.id))
            put("answers", SummonJson.Arr(answers))
            if (skipped) put("skipped", SummonJson.Bool(true))
            secretDelivery?.let { put("secret_delivery", it) }
        })
        val id = newID()
        val outgoing = SummonMessage(
            id = "local-$id", roomId = roomID, senderId = "user", content = summaryText,
            mentions = mentions, replyTo = message.id, clientId = id,
            createdAt = Instant.now().toString(), promptResponse = promptResponse,
        )
        val canSend = owner == activeNodeID && protocolReady && roomID !in sendingRoomIDs
        val item = if (canSend) SummonPendingMessage(id, outgoing, "queued", null)
            else SummonPendingMessage(id, outgoing, "failed", "回执待发送，可重试。")
        if (owner != null && owner != activeNodeID) {
            val saved = otherComposers[owner] ?: SummonJson.obj("endpoint" to SummonJson.Str(settings.storageKey),
                "nodeId" to SummonJson.Str(owner))
            val queue = saved["pendingMessages"].array.orEmpty() + item.toJson()
            otherComposers[owner] = SummonJson.Obj(saved.obj.orEmpty() + ("pendingMessages" to SummonJson.Arr(queue)))
            persistComposer()
            return
        }
        pendingMessages = pendingMessages + item
        persistComposer()
        deliver(id, queryFirst = false)
        rooms = rooms.map { r ->
            if (r.id != roomID) r else {
                val base = r.pendingPrompts.ifEmpty { listOfNotNull(r.pendingPrompt) }
                val remaining = base.filter { it.messageId != message.id }
                r.copy(pendingPrompt = remaining.firstOrNull(), pendingPrompts = remaining)
            }
        }
        scheduleRefresh()
    }

    suspend fun submitSecretPrompt(message: SummonMessage, values: Map<String, String>, selections: Map<String, List<String>>,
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

    suspend fun submitPendingExecutionInput(target: SummonJson, controlVersion: Int, requestId: String?, input: String) {
        if (!protocolReady) throw SummonApiException.invalidResponse
        request(
            "/api/executions/input",
            "POST",
            SummonJson.Obj(buildMap {
                put("target", target)
                put("kind", SummonJson.Str("reply"))
                put("control_version", controlVersion.numOrNull())
                if (!requestId.isNullOrEmpty()) put("request_id", SummonJson.Str(requestId))
                put("input", SummonJson.Str(input))
            }),
            newID(),
        )
        refresh()
    }

    suspend fun retryMessage(clientID: String) = deliver(clientID, queryFirst = true)

    fun restoreRejectedMessage(item: SummonPendingMessage) {
        val id = item.roomID
        if (pendingMessages.none { it.clientID == item.clientID && it.status == "rejected" }) return
        if (draft(id).isNotEmpty() || !draftAttachments[id].isNullOrEmpty() || !draftMentions[id].isNullOrEmpty() ||
            !draftReferences[id].isNullOrEmpty() || draftReplies[id] != null) {
            throw SummonApiException("请先保存或清空输入框里的草稿，再恢复这条消息。")
        }
        val message = item.message
        drafts = drafts + (id to message.content); draftAttachments = draftAttachments + (id to message.attachments)
        draftMentions = draftMentions + (id to message.mentions); draftReferences = draftReferences + (id to message.references)
        message.replyTo?.let { draftReplies = draftReplies + (id to it) }
        pendingMessages = pendingMessages.filterNot { it.clientID == item.clientID }
        persistComposer()
    }

    private suspend fun deliver(id: String, queryFirst: Boolean) {
        val api = client ?: return
        val item = pendingMessages.firstOrNull { it.clientID == id } ?: return
        if (!protocolReady || item.status in listOf("sent", "rejected") || item.roomID in sendingRoomIDs) return
        val connection = connectionGeneration
        val node = nodeGeneration
        sendingRoomIDs = sendingRoomIDs + item.roomID
        updatePending(id) { it.copy(status = "sending", error = null) }
        var submittingMessage = false
        try {
            if (!persistComposer()) throw SummonApiException("本机发送记录无法保存。")
            val path = roomPath(item.roomID) + "/messages"
            var receipt: SummonReceipt? = null
            if (queryFirst) {
                try {
                    val result = withContext(Dispatchers.IO) { api.requestJson(path + "/receipt?clientId=" + SummonApiClient.component(id)) }
                    receipt = SummonReceipt.parse(result)
                } catch (error: SummonApiException) { if (error.status != 404) throw error }
            }
            if (receipt == null) {
                val message = item.message
                val uploaded = mutableListOf<SummonJson>()
                for (file in message.attachments) {
                    if (connection != connectionGeneration || node != nodeGeneration || !protocolReady) return
                    val prepared = withContext(Dispatchers.IO) { preparedAttachment(file, api) }
                    uploaded += SummonReference("file", prepared.id).toJson()
                }
                if (connection != connectionGeneration || node != nodeGeneration || !protocolReady) return
                val body = SummonJson.Obj(buildMap {
                    put("text", SummonJson.Str(message.content)); put("clientId", SummonJson.Str(id))
                    put("attachments", SummonJson.Arr(uploaded)); put("references", SummonJson.Arr(message.references.map(SummonReference::toJson)))
                    put("mentions", message.mentions.toJsonStrings())
                    message.replyTo?.let { put("reply_to", SummonReference("event", it).toJson()) }
                    message.promptResponse?.let { put("prompt_response", it) }
                    message.taskId?.takeIf { it.isNotBlank() }?.let { put("task_id", SummonJson.Str(it)) }
                })
                submittingMessage = true
                receipt = SummonReceipt.parse(withContext(Dispatchers.IO) { api.requestJson(path, "POST", body, id) })
            }
            if (connection != connectionGeneration || node != nodeGeneration) return
            val confirmed = receipt ?: throw SummonApiException.invalidReceipt
            val message = confirmed.message
            if (message.clientId != id || message.roomId != item.roomID || !message.isOwn || message.id.isEmpty()) throw SummonApiException.invalidReceipt
            deliveries = deliveries + (message.id to confirmed.deliveries)
            updatePending(id) { it.copy(message = message, status = "sent", error = null) }
            rooms = rooms.map {
                if (it.id == item.roomID) it.copy(lastMessage = message)
                else it
            }
            preferredWorkingBotId(item.roomID, confirmed.deliveries, message.mentions)?.let { targetBotId ->
                optimisticRoomWork = optimisticRoomWork + (item.roomID to SummonOptimisticWork(targetBotId, message.id, System.currentTimeMillis()))
            }
            if (persistComposer()) item.message.attachments.forEach(::discardStagedAttachment)
            schedulePersistence()
            scheduleActiveRoomRefresh(item.roomID, 120L)
            scope.launch {
                delay(1600)
                if (foreground && connection == connectionGeneration && node == nodeGeneration && optimisticRoomWork[item.roomID]?.sentMessageId == message.id) {
                    loadRoom(item.roomID)
                }
                delay(1800)
                if (foreground && connection == connectionGeneration && node == nodeGeneration && optimisticRoomWork[item.roomID]?.sentMessageId == message.id) {
                    loadRoom(item.roomID)
                }
            }
            scheduleRefresh()
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) {
            if (connection == connectionGeneration && node == nodeGeneration) {
                val apiErr = error as? SummonApiException
                if (submittingMessage && apiErr?.code == "plaintext_secret_blocked") {
                    pendingMessages = pendingMessages.filterNot { it.clientID == id }
                    errorMessage = error.localizedMessage
                    persistComposer()
                } else {
                    val rejected = submittingMessage && apiErr?.status in listOf(400, 413, 415, 422)
                    updatePending(id) { it.copy(status = if (rejected) "rejected" else "failed", error = error.localizedMessage) }
                    persistComposer()
                    if (apiErr?.interruptsProtocol == true) handle(error)
                }
            }
        } finally {
            if (connection == connectionGeneration && node == nodeGeneration) {
                sendingRoomIDs = sendingRoomIDs - item.roomID
                if (pendingMessages.any { it.clientID == id && it.status == "sending" }) {
                    updatePending(id) { it.copy(status = "failed", error = protocolNotice ?: "保存状态待确认。") }
                    persistComposer()
                }
            }
        }
    }

    suspend fun stageAttachment(uri: Uri): SummonAttachment = withContext(Dispatchers.IO) {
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

    fun discardStagedAttachment(attachment: SummonAttachment) {
        if (attachment.staged) stagingFile(attachment.id)?.delete()
    }

    private fun stagingFile(id: String): File? =
        if (runCatching { UUID.fromString(id).toString() == id }.getOrDefault(false)) File(storageDirectory, "attachments/$id") else null

    private fun preparedAttachment(attachment: SummonAttachment, api: SummonApiClient): SummonAttachment {
        if (!attachment.staged) return attachment
        val file = stagingFile(attachment.id)?.takeIf(File::isFile) ?: throw SummonApiException.missingAttachment
        return api.upload(file.readBytes(), attachment.name, attachment.mimeType, attachment.id)
    }

    suspend fun attachmentFile(attachment: SummonAttachment): File {
        if (attachment.unavailable) throw SummonApiException.http(404, "附件不可用。")
        val api = apiClient()
        return withContext(Dispatchers.IO) { api.download(app, attachment.downloadPath, attachment.name) }
    }

    fun stagedAttachmentFile(attachment: SummonAttachment): File? =
        if (attachment.staged) stagingFile(attachment.id)?.takeIf(File::isFile) else null

    suspend fun attachmentPreview(attachment: SummonAttachment): ByteArray {
        val path = attachment.resolvedPreviewPath
            ?: ("/api/attachments/" + SummonApiClient.component(attachment.id) + "/preview")
        return imageBytes(path, thumb = true)
    }

    suspend fun imageBytes(path: String, thumb: Boolean = true): ByteArray {
        val api = apiClient()
        val target = if (thumb && !path.contains("thumb=")) {
            path + (if (path.contains("?")) "&" else "?") + "thumb=1"
        } else path
        return withContext(Dispatchers.IO) { api.bytes(target) }
    }

    suspend fun downloadMedia(path: String, name: String): File {
        val api = apiClient()
        return withContext(Dispatchers.IO) { api.download(app, path, name.ifBlank { "image.png" }) }
    }

    suspend fun downloadFile(id: String, name: String, revision: Int? = null): File {
        val api = apiClient()
        val query = if (revision != null && revision > 0) "?revision=$revision" else ""
        return withContext(Dispatchers.IO) { api.download(app, "/api/files/" + SummonApiClient.component(id) + "/download$query", name) }
    }

    suspend fun downloadWorkspaceFile(workspaceId: String, filePath: String): File {
        val api = apiClient()
        val name = filePath.substringAfterLast('/').ifBlank { "file" }
        val endpoint = "/api/workspaces/${SummonApiClient.component(workspaceId)}/file?path=${SummonApiClient.component(filePath)}"
        return withContext(Dispatchers.IO) { api.download(app, endpoint, name) }
    }

    suspend fun downloadRelativePath(relativePath: String, fallbackName: String = "download"): File {
        val api = apiClient()
        return withContext(Dispatchers.IO) { api.download(app, relativePath, fallbackName) }
    }

    suspend fun refreshModelUsage(force: Boolean = false): SummonJson =
        request("/api/model-settings/usage", "POST", SummonJson.obj("force" to SummonJson.Bool(force))).also { modelSummary = it }

    suspend fun request(path: String, method: String = "GET", body: SummonJson? = null, clientID: String? = null): SummonJson {
        val connection = connectionGeneration
        val node = nodeGeneration
        val api = apiClient()
        try {
            val result = withContext(Dispatchers.IO) { api.requestJson(path, method, body, clientID) }
            if (connection != connectionGeneration || node != nodeGeneration) throw CancellationException()
            return result
        } catch (error: SummonApiException) {
            if (connection == connectionGeneration && node == nodeGeneration && error.interruptsProtocol) handle(error)
            throw error
        }
    }

    suspend fun read(ref: SummonReference, cursor: String? = null): SummonJson {
        val path = ref.path
        if (path != null) return request(path + (cursor?.let { "?cursor=" + SummonApiClient.component(it) }).orEmpty())
        return request("/api/platform/read", "POST", SummonJson.obj("arguments" to SummonJson.obj("ref" to ref.toJson())))["result"]
    }

    suspend fun executionPage(path: String, cursor: String? = null): SummonJson =
        request(path + (if ('?' in path) "&" else "?") + "order=recent" + (cursor?.let { "&cursor=" + SummonApiClient.component(it) } ?: ""))

    suspend fun list(path: String): List<SummonJson> {
        val items = mutableListOf<SummonJson>()
        val visited = mutableSetOf<String>()
        var cursor: String? = null
        do {
            if (cursor != null && !visited.add(cursor)) break
            val endpoint = path + (cursor?.let { (if ("?" in path) "&" else "?") + "cursor=" + SummonApiClient.component(it) }).orEmpty()
            val page = request(endpoint)
            items += page["items"].array.orEmpty()
            cursor = page["next_cursor"].string
        } while (cursor != null)
        return items
    }

    private fun apiClient(): SummonApiClient {
        val api = client ?: throw SummonApiException.noConnection
        if (!protocolReady) throw SummonApiException(protocolNotice ?: "正在连接实例。")
        return api
    }

    private fun startStream() {
        val api = client ?: return
        if (streamJob != null) return
        val connection = connectionGeneration
        streamJob = scope.launch {
            var seconds = 1L
            while (isActive && foreground && connection == connectionGeneration) {
                val started = android.os.SystemClock.elapsedRealtime()
                try {
                    val current = SummonEventStream(api)
                    withContext(Dispatchers.IO) {
                        current.consume { event ->
                            withContext(Dispatchers.Main.immediate) {
                                if (connection == connectionGeneration && foreground) {
                                    isConnected = true
                                    when (event) {
                                        is SummonStreamEvent.NodeChanged -> if (event.nodeID == activeNodeID) {
                                            when (event.eventType) {
                                                "room_memory" -> {
                                                    val key = event.roomID ?: ""
                                                    roomMemoryRevisions = roomMemoryRevisions + (key to ((roomMemoryRevisions[key] ?: 0) + 1))
                                                }
                                                "host_experience" -> hostExperienceRevision += 1
                                                else -> {
                                                    activeRoomID?.takeIf { event.roomID == null || it == event.roomID }?.let { scheduleActiveRoomRefresh(it) }
                                                    scheduleRefresh(includeRemote = false, delayMs = if (event.roomID == null) 180L else 1500L)
                                                }
                                            }
                                        } else scheduleRemoteRefresh(event.nodeID)
                                        is SummonStreamEvent.Change -> when (event.eventType) {
                                            "room_memory" -> {
                                                val key = event.roomID ?: ""
                                                roomMemoryRevisions = roomMemoryRevisions + (key to ((roomMemoryRevisions[key] ?: 0) + 1))
                                            }
                                            "host_experience" -> hostExperienceRevision += 1
                                            else -> {
                                                activeRoomID?.takeIf { event.roomID == null || it == event.roomID }?.let { scheduleActiveRoomRefresh(it) }
                                                scheduleRefresh(delayMs = if (event.roomID == null) 180L else 1500L)
                                            }
                                        }
                                        SummonStreamEvent.Connected -> {
                                            activeRoomID?.let { scheduleActiveRoomRefresh(it) }
                                            scheduleRefresh()
                                        }
                                        SummonStreamEvent.KeepAlive -> Unit
                                    }
                                }
                            }
                        }
                    }
                } catch (error: CancellationException) { throw error }
                catch (error: Exception) {
                    if (connection != connectionGeneration) return@launch
                    isConnected = false
                    if ((error as? SummonApiException)?.status == 401) {
                        protocolNotice = "账号会话已失效，请在设置中重新登录。"
                        return@launch
                    }
                    if ((error as? SummonApiException)?.interruptsProtocol == true) handle(error)
                    if (android.os.SystemClock.elapsedRealtime() - started >= 30_000) seconds = 1
                }
                delay(seconds * 1000)
                seconds = (seconds * 2).coerceAtMost(30)
            }
        }
    }

    private fun startRecovery() {
        if (recoveryJob != null) return
        recoveryJob = scope.launch {
            while (isActive && foreground) {
                delay(15_000)
                if (protocolReady) activeRoomID?.let { loadRoom(it) }
            }
        }
    }

    private fun scheduleActiveRoomRefresh(roomId: String, delayMs: Long = 120L) {
        if (!foreground || !protocolReady || activeRoomID != roomId) return
        if (activeRoomRefreshJob?.isActive == true && scheduledRoomID == roomId) return
        activeRoomRefreshJob?.cancel()
        scheduledRoomID = roomId
        val connection = connectionGeneration
        val node = nodeGeneration
        activeRoomRefreshJob = scope.launch {
            if (delayMs > 0) delay(delayMs)
            activeRoomRefreshJob = null
            if (foreground && connection == connectionGeneration && node == nodeGeneration && activeRoomID == roomId) loadRoom(roomId)
        }
    }

    private fun scheduleRemoteRefresh(id: String) {
        val api = client ?: return
        if (!foreground || id == activeNodeID) return
        remotePending.add(id)
        if (remoteRefreshJob != null) return
        val connection = connectionGeneration
        remoteRefreshJob = scope.launch {
            try {
                while (isActive && connection == connectionGeneration && remotePending.isNotEmpty()) {
                    delay(180)
                    val pending = remotePending.toList()
                    remotePending.clear()
                    for (node in pending) {
                        if (node == activeNodeID || onlineNodes.none { it.id == node }) continue
                        val snapshot = try { withContext(Dispatchers.IO) { api.forNode(node).requestJson("/api/state") } }
                        catch (cancelled: CancellationException) { throw cancelled }
                        catch (_: Exception) { continue }
                        if (connection != connectionGeneration) return@launch
                        if (node == activeNodeID || onlineNodes.none { it.id == node }) continue
                        remoteNodeRooms = remoteNodeRooms + (node to snapshot["rooms"].array.orEmpty().map { SummonRoom.parse(it) })
                        remoteNodeBots = remoteNodeBots + (node to snapshot["bots"].array.orEmpty().map(SummonBot::parse))
                    }
                }
            } finally { if (connection == connectionGeneration) remoteRefreshJob = null }
        }
    }

    private fun scheduleRefresh(includeRemote: Boolean = true, delayMs: Long = 180) {
        includeRemoteOnRefresh = includeRemoteOnRefresh || includeRemote
        if (!foreground || refreshJob != null) return
        refreshJob = scope.launch {
            delay(delayMs)
            refreshJob = null
            val remote = includeRemoteOnRefresh
            includeRemoteOnRefresh = false
            refresh(includeRemote = remote)
        }
    }

    private fun upsertRoom(room: SummonRoom) {
        val before = room(room.id)
        if (before != null && (room.revision ?: 0) < (before.revision ?: 0)) return
        if (archivedRooms.any { it.id == room.id }) archivedRooms = archivedRooms.map { if (it.id == room.id) room else it }
        else if (before != null) rooms = rooms.map { if (it.id == room.id) room else it }
        else if (room.isArchived) archivedRooms = archivedRooms + room
        else rooms = rooms + room
        schedulePersistence()
    }

    private fun upsertBot(bot: SummonBot) {
        if (this.bot(bot.id) == null) bots = bots + bot else bots = bots.map { if (it.id == bot.id) bot else it }
        schedulePersistence()
    }

    private fun updatePending(id: String, change: (SummonPendingMessage) -> SummonPendingMessage) {
        pendingMessages = pendingMessages.map { if (it.clientID == id) change(it) else it }
    }

    private fun clearServerState() {
        roomVersions.clear(); roomStopEpochs.clear(); taskSnapshots.clear()
        avatarFetchInFlight.values.forEach { it.cancel() }
        avatarFetchInFlight.clear()
        userProfile = null; userAvatarBitmaps = emptyMap()
        bots = emptyList(); rooms = emptyList(); archivedRooms = emptyList(); messageHistory = emptyMap(); deliveries = emptyMap(); messageSummaries = emptyMap(); cursors = emptyMap(); roomExecutions = emptyMap()
        roomActivities = emptyMap(); roomTasks = emptyMap(); roomWorkStates = emptyMap(); optimisticRoomWork = emptyMap(); roomSuspendedRuns = emptyMap(); roomMessageStates = emptyMap()
        pendingMessages = emptyList(); drafts = emptyMap(); draftAttachments = emptyMap(); draftMentions = emptyMap()
        draftReplies = emptyMap(); draftReferences = emptyMap(); draftTaskIds = emptyMap(); draftTaskTitles = emptyMap(); activeRoomID = null; historyEpoch = null; lastSyncAt = null
        modelSummary = SummonJson.Null
        fieldActiveTensions = 0; fieldOpenIdeas = 0; openIdeas = emptyList(); proactiveSettings = SummonJson.Null; fieldOverview = SummonJson.Null; summonDetail = SummonJson.Null
        roomMemoryRevisions = emptyMap(); hostExperienceRevision = 0
    }

    private fun snapshotFile(): File? {
        if (settings.baseURL.isEmpty()) return null
        val key = android.util.Base64.encodeToString(settings.storageKey.toByteArray(), android.util.Base64.NO_WRAP or android.util.Base64.URL_SAFE)
        val directory = key.chunked(120).fold(File(storageDirectory, "instances")) { root, part -> File(root, part) }
        return File(directory, "snapshot.json")
    }

    private fun restoreSnapshot() {
        val current = snapshotFile() ?: return
        val composerFile = File(current.parentFile, "composer.json")
        readLocal(current)?.takeIf { it["nodeId"].string == null || it["nodeId"].string == activeNodeID }?.let(::loadSnapshot)
        readLocal(composerFile)?.let { saved ->
            otherComposers = saved["nodes"].obj.orEmpty().toMutableMap()
            val owner = saved["nodeId"].string ?: activeNodeID
            if (owner == activeNodeID) loadComposer(saved)
            else if (owner != null) {
                otherComposers[owner] = SummonJson.Obj(saved.obj.orEmpty() - "nodes")
                activeNodeID?.let { otherComposers.remove(it) }?.let(::loadComposer)
            }
        }
    }

    private fun loadSnapshot(snapshot: SummonJson) {
        historyEpoch = snapshot["historyEpoch"].string
        bots = (bots + snapshot["bots"].array.orEmpty().map(SummonBot::parse)).associateBy { it.id }.values.toList()
        rooms = (rooms + snapshot["rooms"].array.orEmpty().map { SummonRoom.parse(it, stored = true) }).associateBy { it.id }.values.toList()
        messageHistory = messageHistory + snapshot["messageHistory"].obj.orEmpty().mapValues { (_, list) ->
            list.array.orEmpty().map { SummonMessage.parse(it, stored = true) }
        }
        messageSummaries = messageSummaries + snapshot["summaries"].obj.orEmpty().mapValues { SummonMessageSummary.list(it.value) }
        lastSyncAt = (snapshot["savedAt"] as? SummonJson.Num)?.value?.toLong()
    }

    private fun loadComposer(saved: SummonJson) {
        val messages = saved["pendingMessages"].array.orEmpty().map(SummonPendingMessage::parse).map {
            if (it.status in listOf("sending", "queued")) it.copy(status = "failed", error = "上次发送的保存状态待确认。") else it
        }
        pendingMessages = (pendingMessages + messages).associateBy { it.roomID to it.clientID }.values.toList()
        draftTaskIds = saved["taskIds"].obj.orEmpty().mapValues { it.value.stringValue }
        draftTaskTitles = saved["taskTitles"].obj.orEmpty().mapValues { it.value.stringValue }
        drafts = drafts + saved["drafts"].obj.orEmpty().mapValues { it.value.stringValue }
        draftAttachments = draftAttachments + saved["draftAttachments"].obj.orEmpty().mapValues { it.value.array.orEmpty().map(SummonAttachment::parse) }
        val mentions = saved["draftMentions"].obj.orEmpty().mapValues { it.value.array.orEmpty().mapNotNull { entry -> entry.string } }
        draftMentions = draftMentions + mentions
        draftReferences = draftReferences + saved["draftReferences"].obj.orEmpty().mapValues { it.value.array.orEmpty().mapNotNull(SummonReference::parse) }
        draftReplies = draftReplies + saved["draftReplies"].obj.orEmpty().mapValues { it.value.stringValue }
    }

    private fun currentComposer() = SummonJson.obj(
        "nodeId" to activeNodeID.strOrNull(),
        "taskIds" to SummonJson.Obj(draftTaskIds.mapValues { SummonJson.Str(it.value) }),
        "taskTitles" to SummonJson.Obj(draftTaskTitles.mapValues { SummonJson.Str(it.value) }),
        "endpoint" to SummonJson.Str(settings.storageKey),
        "pendingMessages" to SummonJson.Arr(pendingMessages.map(SummonPendingMessage::toJson)),
        "drafts" to SummonJson.Obj(drafts.mapValues { SummonJson.Str(it.value) }),
        "draftAttachments" to SummonJson.Obj(draftAttachments.mapValues { SummonJson.Arr(it.value.map(SummonAttachment::toJson)) }),
        "draftMentions" to SummonJson.Obj(draftMentions.mapValues { it.value.toJsonStrings() }),
        "draftReplies" to SummonJson.Obj(draftReplies.mapValues { SummonJson.Str(it.value) }),
        "draftReferences" to SummonJson.Obj(draftReferences.mapValues { SummonJson.Arr(it.value.map(SummonReference::toJson)) }),
    )

    private fun persistComposer(): Boolean {
        val target = snapshotFile() ?: return false
        val composer = SummonJson.Obj(currentComposer().obj.orEmpty() + ("nodes" to SummonJson.Obj(otherComposers.toMap())))
        return writeLocal(File(target.parentFile, "composer.json"), composer, "无法保存本机草稿和发送记录")
    }

    private fun readLocal(source: File): SummonJson? =
        runCatching { SummonJson.parse(AtomicFile(source).readFully().toString(Charsets.UTF_8)) }.getOrNull()
            ?.takeIf { it["endpoint"].string == settings.storageKey }

    private fun schedulePersistence() {
        persistenceJob?.cancel()
        persistenceJob = scope.launch {
            delay(220)
            persistenceJob = null
            persistNow()
        }
    }

    private fun persistNow() {
        persistenceJob?.cancel(); persistenceJob = null
        val target = snapshotFile() ?: return
        if (!persistComposer()) return
        val trimmedHistory = messageHistory.mapValues { it.value.takeLast(100) }
        val keptMessageIDs = trimmedHistory.values.flatten().mapTo(mutableSetOf(), SummonMessage::id)
        val cachedMessages = trimmedHistory.mapValues { SummonJson.Arr(it.value.map(SummonMessage::toJson)) }
        val cachedSummaries = messageSummaries.filterKeys { it in keptMessageIDs }
            .mapValues { SummonJson.Arr(it.value.map(SummonMessageSummary::toJson)) }
        val snapshot = SummonJson.obj(
            "endpoint" to SummonJson.Str(settings.storageKey), "nodeId" to activeNodeID.strOrNull(), "historyEpoch" to historyEpoch.strOrNull(),
            "bots" to SummonJson.Arr(bots.map(SummonBot::toJson)), "rooms" to SummonJson.Arr(rooms.map(SummonRoom::toJson)),
            "messageHistory" to SummonJson.Obj(cachedMessages),
            "summaries" to SummonJson.Obj(cachedSummaries),
            "savedAt" to SummonJson.Num((lastSyncAt ?: System.currentTimeMillis()).toDouble()),
        )
        writeLocal(target, snapshot, "无法更新本机聊天缓存")
    }

    private fun writeLocal(target: File, value: SummonJson, errorPrefix: String): Boolean {
        val file = AtomicFile(target)
        return try {
            target.parentFile?.mkdirs()
            val stream = file.startWrite()
            try { stream.write(value.bytes()); file.finishWrite(stream) }
            catch (error: Exception) { file.failWrite(stream); throw error }
            true
        } catch (error: Exception) {
            errorMessage = "$errorPrefix：" + error.localizedMessage
            false
        }
    }

    companion object {
        private const val SETTINGS_KEY = "SummonNative.connection.v1"
        fun newID(): String = UUID.randomUUID().toString()
        private fun roomPath(id: String): String = "/api/rooms/" + SummonApiClient.component(id)
    }
}
