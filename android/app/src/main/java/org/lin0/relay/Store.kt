package org.lin0.relay

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID

class SummonStore(internal val app: Context) {
    var settings by mutableStateOf(SummonConnectionSettings(baseURL = ""))
        private set
    var userProfile by mutableStateOf<SummonUserProfile?>(null)
        private set
    var userAvatarBitmaps by mutableStateOf<Map<String, Bitmap>>(emptyMap())
        internal set
    var hubNodes by mutableStateOf<List<SummonHubNode>>(emptyList())
        internal set
    var activeNodeID by mutableStateOf<String?>(null)
        private set
    var filterNodeID by mutableStateOf<String?>(null)
    var remoteNodeRooms by mutableStateOf<Map<String, List<SummonRoom>>>(emptyMap())
        internal set
    var remoteNodeShelvedRooms by mutableStateOf<Map<String, List<SummonRoom>>>(emptyMap())
        internal set
    var remoteNodeBots by mutableStateOf<Map<String, List<SummonBot>>>(emptyMap())
        internal set
    var bots by mutableStateOf<List<SummonBot>>(emptyList())
        internal set
    var rooms by mutableStateOf<List<SummonRoom>>(emptyList())
        internal set
    var shelvedRooms by mutableStateOf<List<SummonRoom>>(emptyList())
        internal set
    var archivedRooms by mutableStateOf<List<SummonRoom>>(emptyList())
        internal set
    var lastFocusDetached by mutableStateOf<SummonJson?>(null)
        internal set
    internal val handledFocusDetachIds = mutableSetOf<String>()
    var pendingMessages by mutableStateOf<List<SummonPendingMessage>>(emptyList())
        internal set
    var draftAttachments by mutableStateOf<Map<String, List<SummonAttachment>>>(emptyMap())
        internal set
    var draftMentions by mutableStateOf<Map<String, List<String>>>(emptyMap())
        internal set
    var draftReplies by mutableStateOf<Map<String, String>>(emptyMap())
        internal set
    var draftReferences by mutableStateOf<Map<String, List<SummonReference>>>(emptyMap())
        internal set
    var draftTaskIds by mutableStateOf<Map<String, String>>(emptyMap())
        internal set
    var draftTaskTitles by mutableStateOf<Map<String, String>>(emptyMap())
        internal set
    var canvasDesignModes by mutableStateOf<Map<String, SummonCanvasDesignMode>>(emptyMap())
        internal set
    var canvasPrefills by mutableStateOf<Map<String, SummonCanvasPrefill>>(emptyMap())
        internal set
    var roomCanvasEvents by mutableStateOf<Map<String, Int>>(emptyMap())
        internal set
    var roomCanvasLastEventType by mutableStateOf<Map<String, String>>(emptyMap())
        internal set
    // Stream retries keep connectionGeneration. Record invalidation before UI notifications coalesce.
    internal var canvasStreamGeneration by mutableStateOf(0)
    internal var canvasStreamRevoked by mutableStateOf(false)
    internal var canvasFileGeneration = 0
    var roomCanvasDataTicks by mutableStateOf<Map<String, Int>>(emptyMap())
        internal set
    var isLoading by mutableStateOf(false)
        internal set
    var isRefreshing by mutableStateOf(false)
        internal set
    var isConnected by mutableStateOf(false)
        internal set
    // Only a fresh room or directory snapshot may supply per-turn indicators.
    internal var liveStatusRoomID by mutableStateOf<String?>(null)
    var protocolReady by mutableStateOf(false)
        internal set
    var protocolNotice by mutableStateOf<String?>(null)
        internal set
    var needsClientUpdate by mutableStateOf(false)
        private set
    var sendingRoomIDs by mutableStateOf<Set<String>>(emptySet())
        internal set
    var submittingSecrets by mutableStateOf<Set<Pair<String?, String>>>(emptySet())
        internal set
    var dismissingRoomIDs by mutableStateOf<Set<String>>(emptySet())
        internal set
    var lastSyncAt by mutableStateOf<Long?>(null)
        internal set
    var modelSummary by mutableStateOf<SummonJson>(SummonJson.Null)
        internal set
    var fieldActiveTensions by mutableStateOf(0)
        internal set
    var fieldOpenIdeas by mutableStateOf(0)
        internal set
    var openIdeas by mutableStateOf<List<SummonJson>>(emptyList())
        internal set
    var proactiveSettings by mutableStateOf<SummonJson>(SummonJson.Null)
        internal set
    var fieldOverview by mutableStateOf<SummonJson>(SummonJson.Null)
        internal set
    var summonDetail by mutableStateOf<SummonJson>(SummonJson.Null)
        internal set
    var roomMemoryRevisions by mutableStateOf<Map<String, Int>>(emptyMap())
        internal set
    var hostExperienceRevision by mutableStateOf(0)
    internal var hubDigestRevision by mutableStateOf(0)
        internal set
    val fieldBadgeCount: Int get() = fieldActiveTensions + fieldOpenIdeas
    var roomExecutions by mutableStateOf<Map<String, List<SummonJson>>>(emptyMap())
        internal set
    var roomActivities by mutableStateOf<Map<String, List<SummonRoomActivity>>>(emptyMap())
        internal set
    var roomTasks by mutableStateOf<Map<String, List<SummonRoomTask>>>(emptyMap())
        internal set
    var roomWorkStates by mutableStateOf<Map<String, SummonRoomWorkState>>(emptyMap())
        internal set
    var optimisticRoomWork by mutableStateOf<Map<String, SummonOptimisticWork>>(emptyMap())
        internal set
    var roomSuspendedRuns by mutableStateOf<Map<String, List<SummonJson>>>(emptyMap())
        internal set
    var roomMessageStates by mutableStateOf<Map<String, Map<String, SummonJson>>>(emptyMap())
        internal set
    var roomSpeedSnapshots by mutableStateOf<Map<String, SummonRoomSpeed>>(emptyMap())
        internal set
    var optimisticSpeedTargets by mutableStateOf<Map<String, Boolean>>(emptyMap())
        internal set
    var speedLoadingRooms by mutableStateOf<Set<String>>(emptySet())
        internal set
    var speedErrors by mutableStateOf<Map<String, String>>(emptyMap())
        internal set
    var errorMessage by mutableStateOf<String?>(null)

    internal var drafts by mutableStateOf<Map<String, String>>(emptyMap())
    internal var messageHistory by mutableStateOf<Map<String, List<SummonMessage>>>(emptyMap())
    internal var deliveries by mutableStateOf<Map<String, List<SummonDelivery>>>(emptyMap())
    internal var messageSummaries by mutableStateOf<Map<String, List<SummonMessageSummary>>>(emptyMap())
    internal var cursors by mutableStateOf<Map<String, String>>(emptyMap())
    internal val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    internal var client: SummonApiClient? = null
    internal var streamJob: Job? = null
    internal var refreshJob: Job? = null
    internal var activeRoomRefreshJob: Job? = null
    internal var recoveryJob: Job? = null
    internal var presenceJob: Job? = null
    internal var composingRoomId: String? = null
    internal var composingLastSentAtMs: Long = 0L
    internal var persistenceJob: Job? = null
    internal val avatarFetchInFlight = mutableMapOf<String, Deferred<Bitmap?>>()
    internal val roomReads = mutableSetOf<String>()
    internal val latestReadsWaiting = mutableSetOf<String>()
    internal val olderReads = mutableSetOf<String>()
    internal var scheduledRoomID: String? = null
    internal val roomVersions = mutableMapOf<String, Int>()
    internal val roomStopEpochs = mutableMapOf<String, Int>()
    internal data class TaskSnapshot(val cursor: String, val records: List<SummonJson>, val tasks: List<SummonRoomTask>)
    internal val taskSnapshots = mutableMapOf<String, TaskSnapshot>()
    internal val knownSpeedTargets = mutableMapOf<String, SummonSpeedTarget>()
    internal val speedToggleJobs = mutableMapOf<String, Job>()
    internal val speedToggleIntents = mutableMapOf<String, SpeedToggleIntent>()
    internal val speedPanelLoadSeq = mutableMapOf<String, Int>()
    internal val speedMutationSeq = mutableMapOf<String, Int>()
    internal var languageContextChanged: (() -> Unit)? = null
    internal var nodeGeneration = 0
    internal var otherComposers = mutableMapOf<String, SummonJson>()
    internal var connectionGeneration by mutableStateOf(0)
    internal var historyEpoch by mutableStateOf<String?>(null)
    internal val nodeReads = mutableMapOf<String, NodeReads>()
    internal val activeReads: NodeReads? get() = activeNodeID?.let { nodeReads[it] }
    internal var readResetSerial = 0
    internal val deferredRoomReads = mutableMapOf<String, MutableSet<String>>()
    internal val remoteReadAttempts = mutableMapOf<String, Int>()
    internal var activeRoomID by mutableStateOf<String?>(null)
    internal var includeRemoteOnRefresh = false
    internal var remoteRefreshJob: Job? = null
    internal val remotePending = mutableSetOf<String>()
    internal var refreshAgain = false
    internal var foreground by mutableStateOf(false)
    internal val prefs = app.getSharedPreferences(SETTINGS_KEY, Context.MODE_PRIVATE)
    internal val storageDirectory = File(app.filesDir, "RelayNative")

    val savedToken: String get() = SummonKeystore.token(app, settings.storageKey)
    val userDisplayName: String
        get() = editableDisplayName.ifEmpty { tr("account.default_user") }
    val editableDisplayName: String
        get() {
            userProfile?.let { return it.trimmedDisplayName.orEmpty() }
            val cached = settings.userName.trim()
            return if (cached == "本地账户") "" else cached
        }
    val userAvatarFallbackName: String
        get() = userProfile?.trimmedDisplayName
            ?: settings.hubUsername?.trim()?.takeIf { it.isNotEmpty() }
            ?: userDisplayName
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
            val migrate = parsed.baseURL.trimEnd('/') == SummonApiClient.DISCOVERY
            val shouldPersist = migrate || previous.obj?.containsKey("workspaceID") == true
            settings = if (migrate) parsed.copy(baseURL = SummonApiClient.MAINLAND, localStorageID = parsed.storageKey) else parsed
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
        nodeReads.values.forEach { it.pause() }
        deferredRoomReads.clear()
        remoteReadAttempts.clear()
        canvasStreamRevoked = false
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
        speedToggleJobs.values.forEach { it.cancel() }
        speedToggleJobs.clear()
        speedToggleIntents.clear()
        optimisticSpeedTargets = emptyMap()
        speedLoadingRooms = emptySet()
        roomReads.clear()
        latestReadsWaiting.clear()
        olderReads.clear(); scheduledRoomID = null
        optimisticRoomWork = emptyMap()
        liveStatusRoomID = null
        isConnected = false; protocolReady = false; isLoading = false; isRefreshing = false; refreshAgain = false
        pendingMessages = pendingMessages.map { if (it.status == "sending") it.copy(status = "failed", error = null, localErrorKey = "android.store.uncertain") else it }
        sendingRoomIDs = emptySet()
        dismissingRoomIDs = emptySet()
        persistNow()
    }

    suspend fun loginHub(baseURL: String, username: String, password: String) {
        val url = withContext(Dispatchers.IO) { SummonApiClient.selectedHub(baseURL) }
        val authClient = SummonApiClient(url, "")
        val result = withContext(Dispatchers.IO) { authClient.hubLogin(username.trim(), password) }
        finishHubAuth(url, result)
    }

    suspend fun registerHub(baseURL: String, inviteCode: String, username: String, password: String, displayName: String?) {
        val url = withContext(Dispatchers.IO) { SummonApiClient.selectedHub(baseURL, inviteCode) }
        val authClient = SummonApiClient(url, "")
        val result = withContext(Dispatchers.IO) {
            authClient.hubRegister(inviteCode.trim(), username.trim(), password, displayName?.trim())
        }
        finishHubAuth(url, result)
    }

    internal suspend fun finishHubAuth(url: java.net.URI, result: SummonHubAuthResult) {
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
        nodeReads.clear()
        otherComposers.clear()
        hubNodes = emptyList()
        remoteNodeRooms = emptyMap()
        remoteNodeShelvedRooms = emptyMap()
        remoteNodeBots = emptyMap()
        activeNodeID = null
        filterNodeID = null
        settings = next
        languageContextChanged?.invoke()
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
        nodeReads.clear()
        otherComposers.clear()
        hubNodes = emptyList()
        remoteNodeRooms = emptyMap()
        remoteNodeShelvedRooms = emptyMap()
        remoteNodeBots = emptyMap()
        activeNodeID = null
        filterNodeID = null
        if (settings.baseURL.isNotEmpty()) SummonKeystore.save(app, "", settings.storageKey)
        settings = SummonConnectionSettings("", settings.userName, null, null)
        languageContextChanged?.invoke()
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

    internal fun activateNode(id: String?, api: SummonApiClient) {
        if (id == activeNodeID) return
        activeNodeID?.let {
            otherComposers[it] = currentComposer()
            remoteNodeRooms = remoteNodeRooms + (it to rooms)
            remoteNodeShelvedRooms = remoteNodeShelvedRooms + (it to shelvedRooms)
        }
        nodeGeneration++
        activeRoomRefreshJob?.cancel(); activeRoomRefreshJob = null
        roomReads.clear(); latestReadsWaiting.clear(); olderReads.clear(); scheduledRoomID = null
        sendingRoomIDs = emptySet()
        dismissingRoomIDs = emptySet()
        clearServerState()
        activeNodeID = id
        settings = settings.copy(activeNodeID = id)
        client = api.forNode(id)
        languageContextChanged?.invoke()
        if (id != null) {
            historyEpoch = nodeReads[id]?.epoch
            rooms = remoteNodeRooms[id].orEmpty().map { mergingReads(it) }
            shelvedRooms = remoteNodeShelvedRooms[id].orEmpty().map { mergingReads(it) }
            bots = remoteNodeBots[id].orEmpty()
            otherComposers.remove(id)?.let(::loadComposer)
        }
        protocolReady = false
        protocolNotice = null
        prefs.edit().putString(SETTINGS_KEY, settings.toJson().encode().toString()).apply()
        persistNow()
    }

    internal fun applyUserProfile(profile: SummonUserProfile) {
        userProfile = profile
        val prefix = "${settings.baseURL}|${activeNodeID.orEmpty()}|"
        val currentKey = profile.normalizedAvatarPath?.let(::avatarCacheKey)
        val nextBitmaps = userAvatarBitmaps.filterKeys { !it.startsWith(prefix) || it == currentKey }
        if (nextBitmaps.size != userAvatarBitmaps.size) userAvatarBitmaps = nextBitmaps
        avatarFetchInFlight.keys.filter { it.startsWith(prefix) && it != currentKey }.forEach { avatarFetchInFlight.remove(it)?.cancel() }
        val resolved = profile.trimmedDisplayName.orEmpty()
        if (settings.userName != resolved) {
            settings = settings.copy(userName = resolved)
            prefs.edit().putString(SETTINGS_KEY, settings.toJson().encode().toString()).apply()
        }
    }

    internal fun acceptStartup(startup: SummonBootstrap) {
        protocolReady = startup.ready
        protocolNotice = startup.notice
        needsClientUpdate = startup.protocolVersion > SummonApiClient.PROTOCOL_VERSION
    }

    internal fun startupError(error: Exception): String = when {
        error is SummonApiException && error.status == 404 && error.code == null -> tr("android.store.waiting")
        error is SummonApiException && error.status == 503 && error.code == "updating" -> tr("mobile.error.protocol_updating")
        else -> error.localizedMessage ?: tr("android.store.offline")
    }

    internal fun handle(error: Exception) {
        when {
            error is SummonApiException && error.status == 426 -> {
                liveStatusRoomID = null
                protocolReady = false; isConnected = false
                protocolNotice = tr("mobile.error.protocol_rechecking")
                scheduleRefresh()
            }
            error is SummonApiException && error.status == 503 && error.code == "updating" ->
                protocolNotice = tr("mobile.error.protocol_updating")
            else -> errorMessage = error.localizedMessage
        }
    }

    internal fun upsertRoom(incoming: SummonRoom) {
        val room = mergingReads(incoming)
        val before = room(room.id)
        if (before != null && (room.revision ?: 0) < (before.revision ?: 0)) {
            activeReads?.let { publishRead(it, room.id) }
            return
        }
        val baseRooms = rooms.filterNot { it.id == room.id }
        val baseShelved = shelvedRooms.filterNot { it.id == room.id }
        val baseArchived = archivedRooms.filterNot { it.id == room.id }
        when {
            room.isArchived -> {
                rooms = baseRooms
                shelvedRooms = baseShelved
                archivedRooms = baseArchived + room
            }
            room.isShelved -> {
                rooms = baseRooms
                shelvedRooms = baseShelved + room
                archivedRooms = baseArchived
            }
            else -> {
                rooms = if (rooms.any { it.id == room.id }) rooms.map { if (it.id == room.id) room else it } else baseRooms + room
                shelvedRooms = baseShelved
                archivedRooms = baseArchived
            }
        }
        schedulePersistence()
    }

    internal fun upsertBot(bot: SummonBot) {
        if (this.bot(bot.id) == null) bots = bots + bot else bots = bots.map { if (it.id == bot.id) bot else it }
        schedulePersistence()
    }

    internal fun updatePending(id: String, change: (SummonPendingMessage) -> SummonPendingMessage) {
        pendingMessages = pendingMessages.map { if (it.clientID == id) change(it) else it }
    }

    private fun clearServerState() {
        roomVersions.clear(); roomStopEpochs.clear(); taskSnapshots.clear()
        speedToggleJobs.values.forEach { it.cancel() }
        speedToggleJobs.clear()
        speedToggleIntents.clear()
        knownSpeedTargets.clear()
        speedPanelLoadSeq.clear()
        speedMutationSeq.clear()
        roomSpeedSnapshots = emptyMap()
        optimisticSpeedTargets = emptyMap()
        speedLoadingRooms = emptySet()
        speedErrors = emptyMap()
        avatarFetchInFlight.values.forEach { it.cancel() }
        avatarFetchInFlight.clear()
        userProfile = null; userAvatarBitmaps = emptyMap()
        bots = emptyList(); rooms = emptyList(); shelvedRooms = emptyList(); archivedRooms = emptyList(); lastFocusDetached = null; handledFocusDetachIds.clear(); messageHistory = emptyMap(); deliveries = emptyMap(); messageSummaries = emptyMap(); cursors = emptyMap(); roomExecutions = emptyMap()
        roomActivities = emptyMap(); roomTasks = emptyMap(); roomWorkStates = emptyMap(); optimisticRoomWork = emptyMap(); roomSuspendedRuns = emptyMap(); roomMessageStates = emptyMap()
        pendingMessages = emptyList(); drafts = emptyMap(); draftAttachments = emptyMap(); draftMentions = emptyMap()
        draftReplies = emptyMap(); draftReferences = emptyMap(); draftTaskIds = emptyMap(); draftTaskTitles = emptyMap()
        canvasDesignModes = emptyMap(); canvasPrefills = emptyMap(); roomCanvasEvents = emptyMap(); roomCanvasLastEventType = emptyMap(); roomCanvasDataTicks = emptyMap()
        activeRoomID = null; historyEpoch = null; lastSyncAt = null
        modelSummary = SummonJson.Null
        fieldActiveTensions = 0; fieldOpenIdeas = 0; openIdeas = emptyList(); proactiveSettings = SummonJson.Null; fieldOverview = SummonJson.Null; summonDetail = SummonJson.Null
        roomMemoryRevisions = emptyMap(); hostExperienceRevision = 0
    }

    companion object {
        private const val SETTINGS_KEY = "SummonNative.connection.v1"
        fun newID(): String = UUID.randomUUID().toString()
        internal fun roomPath(id: String): String = "/api/rooms/" + SummonApiClient.component(id)
    }
}
