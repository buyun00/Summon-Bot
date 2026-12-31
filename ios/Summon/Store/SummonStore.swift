import Foundation
import Observation
import UIKit

@MainActor
@Observable
final class SummonStore {
    private(set) var settings = SummonConnectionSettings()
    private(set) var userProfile: SummonUserProfile?
    private(set) var userAvatarImages: [String: UIImage] = [:]
    private(set) var hubNodes: [SummonHubNode] = []
    private(set) var activeNodeID: String?
    var filterNodeID: String?
    private(set) var remoteNodeRooms: [String: [SummonRoom]] = [:]
    private(set) var remoteNodeShelvedRooms: [String: [SummonRoom]] = [:]
    private(set) var remoteNodeBots: [String: [SummonBot]] = [:]
    private(set) var bots: [SummonBot] = []
    private(set) var rooms: [SummonRoom] = []
    private(set) var shelvedRooms: [SummonRoom] = []
    private(set) var archivedRooms: [SummonRoom] = []
    var lastFocusDetached: SummonJSONValue? = nil
    var handledFocusDetachIDs: Set<String> = []
    let deliveryQueue = SummonDeliveryQueue()
    var pendingMessages: [SummonPendingMessage] { deliveryQueue.pendingMessages }
    private(set) var drafts: [String: String] = [:]
    private(set) var draftAttachments: [String: [SummonAttachment]] = [:]
    private(set) var draftMentions: [String: [String]] = [:]
    private(set) var draftReplies: [String: String] = [:]
    private(set) var draftReferences: [String: [SummonReference]] = [:]
    private(set) var draftTaskIDs: [String: String] = [:]
    private(set) var draftTaskTitles: [String: String] = [:]
    var canvasDesignModes: [String: SummonCanvasDesignMode] = [:]
    var canvasPrefills: [String: SummonCanvasPrefill] = [:]
    private(set) var roomCanvasEvents: [String: Int] = [:]
    private(set) var roomCanvasLastEventType: [String: String] = [:]
    // Stream retries keep connectionGeneration. Record invalidation before UI notifications coalesce.
    private(set) var canvasStreamGeneration = 0
    private(set) var canvasStreamRevoked = false
    @ObservationIgnored private(set) var canvasFileGeneration = 0
    private(set) var roomCanvasDataTicks: [String: Int] = [:]
    private(set) var selectedRoomID: String?
    private(set) var isLoading = false
    private(set) var isRefreshing = false
    private(set) var isConnected = false {
        didSet { if !isConnected { liveStatusRoomID = nil } }
    }
    // Only a fresh room or directory snapshot may supply per-turn indicators.
    private(set) var liveStatusRoomID: String?
    private(set) var protocolReady = false
    private(set) var protocolNotice: String?
    private(set) var needsClientUpdate = false
    var sendingRoomIDs: Set<String> { deliveryQueue.sendingRoomIDs }
    private(set) var dismissingRoomIDs: Set<String> = []
    private(set) var submittingSecrets: Set<[String?]> = []
    private(set) var lastSyncAt: Date?
    private(set) var modelSummary: SummonJSONValue = .null
    private(set) var fieldSummary = SummonFieldSummary()
    private(set) var openIdeas: [SummonJSONValue] = []
    private(set) var proactiveSettings: SummonJSONValue = .null
    private(set) var fieldOverview: SummonJSONValue = .null
    private(set) var roomMemoryRevisions: [String: Int] = [:]
    private(set) var hostExperienceRevision = 0
    private(set) var hubDigestRevision = 0
    private(set) var summonDetail: SummonJSONValue = .null
    private(set) var roomExecutions: [String: [SummonJSONValue]] = [:]
    private(set) var roomActivities: [String: [SummonRoomActivity]] = [:]
    private(set) var roomTasks: [String: [SummonRoomTask]] = [:]
    private(set) var roomWorkStates: [String: SummonRoomWorkState] = [:]
    private(set) var optimisticRoomWork: [String: SummonOptimisticWork] = [:]
    private(set) var roomSuspendedRuns: [String: [SummonJSONValue]] = [:]
    var roomSpeedSnapshots: [String: SummonRoomSpeed] = [:]
    var optimisticSpeedTargets: [String: Bool] = [:]
    var speedLoadingRooms: Set<String> = []
    var speedErrors: [String: String] = [:]
    var roomMessageStates: [String: [String: SummonJSONValue]] { timeline.roomMessageStates }
    var errorMessage: String?

    private let timeline = SummonMessageHistory()
    var cursors: [String: String] { timeline.cursors }

    @ObservationIgnored private(set) var client: SummonAPIClient?
    @ObservationIgnored var streamTask: Task<Void, Never>?
    @ObservationIgnored var refreshTask: Task<Void, Never>?
    @ObservationIgnored var activeRoomRefreshTask: Task<Void, Never>?
    @ObservationIgnored var recoveryTask: Task<Void, Never>?
    @ObservationIgnored var presenceTask: Task<Void, Never>?
    @ObservationIgnored var composingRoomID: String?
    @ObservationIgnored var composingLastSentAt: TimeInterval = 0
    @ObservationIgnored var nodeReads: [String: SummonNodeReads] = [:]
    @ObservationIgnored var readResetSerial = 0
    @ObservationIgnored var deferredRoomReads: [String: Set<String>] = [:]
    @ObservationIgnored var remoteReadAttempts: [String: Int] = [:]
    @ObservationIgnored var persistenceTask: Task<Void, Never>?
    @ObservationIgnored var avatarFetchTasks: [String: Task<UIImage?, Never>] = [:]
    @ObservationIgnored var roomReads: Set<String> = []
    @ObservationIgnored var latestReadsWaiting: Set<String> = []
    @ObservationIgnored var olderReads: Set<String> = []
    @ObservationIgnored private var roomVersions: [String: Int] = [:]
    @ObservationIgnored private var roomStopEpochs: [String: Int] = [:]
    @ObservationIgnored var taskSnapshots: [String: TaskSnapshot] = [:]
    @ObservationIgnored var knownSpeedTargets: [String: SummonSpeedTarget] = [:]
    @ObservationIgnored var speedToggleTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored var speedToggleTaskIDs: [String: UUID] = [:]
    @ObservationIgnored var speedToggleIntents: [String: SpeedToggleIntent] = [:]
    @ObservationIgnored var speedToggleWaiters: [UUID: (roomID: String, continuation: CheckedContinuation<Void, Never>)] = [:]
    @ObservationIgnored var speedPanelLoadSeq: [String: Int] = [:]
    @ObservationIgnored var speedMutationSeq: [String: Int] = [:]
    @ObservationIgnored var scheduledRoomID: String?
    @ObservationIgnored private(set) var nodeGeneration = 0
    @ObservationIgnored private var otherComposers: [String: LocalComposer] = [:]
    private(set) var connectionGeneration = 0
    @ObservationIgnored private var pushGeneration: Int?
    private(set) var historyEpoch: String?
    private(set) var activeRoomID: String? {
        didSet { if oldValue != activeRoomID { liveStatusRoomID = nil } }
    }
    @ObservationIgnored var includeRemoteOnRefresh = false
    @ObservationIgnored var remoteRefreshTask: Task<Void, Never>?
    @ObservationIgnored var remotePending: Set<String> = []
    @ObservationIgnored private var refreshAgain = false
    var foreground = false
    @ObservationIgnored let defaults = UserDefaults.standard
    @ObservationIgnored private let settingsKey = "SummonNative.connection.v1"
    @ObservationIgnored private(set) var storageDirectory: URL?

    init() {
        if let data = defaults.data(forKey: settingsKey),
           let saved = try? JSONDecoder().decode(SummonConnectionSettings.self, from: data) {
            var pinned = saved
            let migrate = saved.baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == SummonAPIClient.discoveryHub
            if migrate {
                pinned.localStorageID = saved.storageKey
                pinned.baseURL = SummonAPIClient.mainlandHub
            }
            settings = pinned
            if migrate || ((try? JSONSerialization.jsonObject(with: data) as? [String: Any])?.keys.contains("workspaceID") == true),
               let updated = try? JSONEncoder().encode(pinned) {
                defaults.set(updated, forKey: settingsKey)
            }
        }
        if let url = try? SummonAPIClient.normalizedURL(settings.baseURL) {
            activeNodeID = settings.activeNodeID
            client = SummonAPIClient(baseURL: url, token: savedToken, nodeID: activeNodeID)
        }
        if let root = try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true) {
            var directory = root.appending(path: "SummonNative", directoryHint: .isDirectory)
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? directory.setResourceValues(values)
            storageDirectory = directory
        }
        restoreSnapshot()
    }

    // MARK: - Connection and node changes

    func disconnect() {
        recordHiddenPresence()
        connectionGeneration += 1
        for source in nodeReads.values { source.suspend() }
        deferredRoomReads.removeAll()
        remoteReadAttempts.removeAll()
        canvasStreamRevoked = false
        foreground = false
        streamTask?.cancel(); streamTask = nil
        refreshTask?.cancel(); refreshTask = nil
        activeRoomRefreshTask?.cancel(); activeRoomRefreshTask = nil
        recoveryTask?.cancel(); recoveryTask = nil
        presenceTask?.cancel(); presenceTask = nil
        remoteRefreshTask?.cancel(); remoteRefreshTask = nil
        remotePending.removeAll(); includeRemoteOnRefresh = false
        submittingSecrets.removeAll()
        for task in avatarFetchTasks.values { task.cancel() }
        avatarFetchTasks.removeAll()
        for task in speedToggleTasks.values { task.cancel() }
        speedToggleTasks.removeAll()
        speedToggleTaskIDs.removeAll()
        speedToggleIntents.removeAll()
        resumeRoomSpeedWaiters()
        optimisticSpeedTargets.removeAll()
        speedLoadingRooms.removeAll()
        roomReads.removeAll()
        latestReadsWaiting.removeAll()
        olderReads.removeAll(); scheduledRoomID = nil
        optimisticRoomWork.removeAll()
        isConnected = false
        protocolReady = false
        isLoading = false
        isRefreshing = false
        refreshAgain = false
        deliveryQueue.interrupt()
        dismissingRoomIDs.removeAll()
        persistNow()
    }

    func finishHubAuth(url: URL, result: SummonHubAuthResponse) async throws {
        guard let token = result.token else { throw SummonAPIError.invalidResponse }
        let endpoint = url.absoluteString
        if endpoint == settings.baseURL, result.user.username == settings.hubUsername {
            try SummonKeychain.save(token: token, for: settings.storageKey)
            disconnect()
            client = SummonAPIClient(baseURL: url, token: token, nodeID: activeNodeID)
            await start()
            return
        }
        let next = connectionSettings(endpoint: endpoint, user: result.user)
        try SummonKeychain.save(token: token, for: next.storageKey)
        clearHubSession()
        settings = next
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
        client = SummonAPIClient(baseURL: url, token: token, nodeID: nil)
        errorMessage = nil
        protocolNotice = nil
        persistNow()
        await start()
    }

    func logoutHub() async {
        if let current = client {
            await current.hubLogout()
        }
        clearHubSession()
        if !settings.baseURL.isEmpty {
            try? SummonKeychain.save(token: "", for: settings.storageKey)
        }
        settings = SummonConnectionSettings(baseURL: "", userName: settings.userName, hubUsername: nil, activeNodeID: nil)
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
        client = nil
    }

    private func clearHubSession() {
        SummonPush.shared.changeServer()
        disconnect()
        clearServerState()
        nodeReads.removeAll()
        otherComposers.removeAll()
        hubNodes = []
        remoteNodeRooms = [:]
        remoteNodeShelvedRooms = [:]
        remoteNodeBots = [:]
        activeNodeID = nil
        filterNodeID = nil
    }

    func switchNode(_ nodeID: String) async {
        guard nodeID != activeNodeID, let baseClient = client else { return }
        guard hubNodes.contains(where: { $0.id == nodeID && $0.online }) else { return }
        activateNode(nodeID, using: baseClient)
        isRefreshing = false
        await refresh()
    }

    private func activateNode(_ id: String?, using baseClient: SummonAPIClient) {
        guard id != activeNodeID else { return }
        if let previous = activeNodeID {
            otherComposers[previous] = currentComposer()
            remoteNodeRooms[previous] = rooms
            remoteNodeShelvedRooms[previous] = shelvedRooms
        }
        nodeGeneration += 1
        activeRoomRefreshTask?.cancel(); activeRoomRefreshTask = nil
        roomReads.removeAll(); latestReadsWaiting.removeAll(); olderReads.removeAll(); scheduledRoomID = nil
        deliveryQueue.resetSending()
        dismissingRoomIDs.removeAll()
        clearServerState()
        activeNodeID = id
        settings.activeNodeID = id
        client = baseClient.forNode(id)
        if let id {
            historyEpoch = nodeReads[id]?.epoch
            rooms = (remoteNodeRooms[id] ?? []).map { mergingReads($0) }
            shelvedRooms = (remoteNodeShelvedRooms[id] ?? []).map { mergingReads($0) }
            bots = remoteNodeBots[id] ?? []
            if let composer = otherComposers.removeValue(forKey: id) { loadComposer(composer) }
        }
        protocolReady = false
        protocolNotice = nil
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
        persistNow()
    }

    func acceptPushRoom(_ room: SummonRoom, requestedID id: String) {
        if room.id == id, self.room(id: id) == nil { rooms.append(room) }
    }

    // MARK: - Account

    func applyUserProfile(_ profile: SummonUserProfile) {
        userProfile = profile
        let prefix = "\(settings.baseURL)|\(activeNodeID ?? "")|"
        let currentKey = profile.normalizedAvatarPath.map { avatarCacheKey(for: $0) }
        for key in userAvatarImages.keys.filter({ $0.hasPrefix(prefix) && $0 != currentKey }) { userAvatarImages.removeValue(forKey: key) }
        for key in avatarFetchTasks.keys.filter({ $0.hasPrefix(prefix) && $0 != currentKey }) { avatarFetchTasks.removeValue(forKey: key)?.cancel() }
        let resolved = profile.trimmedDisplayName ?? "本地账户"
        if settings.userName != resolved {
            settings.userName = resolved
            if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
        }
    }

    @discardableResult
    func deleteUserAvatar() async throws -> SummonUserProfile {
        if let client {
            _ = try? await client.request(SummonJSONValue.self, path: "/hub/auth/avatar", method: "DELETE", body: nil)
        }
        let profile = try await business(SummonUserProfile.self, "/api/user-profile/avatar", "DELETE", nil)
        userAvatarImages.removeAll()
        applyUserProfile(profile)
        return profile
    }

    func finishAvatarFetch(_ image: UIImage?, for key: String) {
        if let image {
            if userAvatarImages.count >= 8 { userAvatarImages.removeAll() }
            userAvatarImages[key] = image
        }
        avatarFetchTasks.removeValue(forKey: key)
    }

    // MARK: - Directory synchronization

    func refresh(includeRemote: Bool = true) async {
        guard let client, foreground else { return }
        if isRefreshing {
            refreshAgain = true
            includeRemoteOnRefresh = includeRemoteOnRefresh || includeRemote
            return
        }
        let connection = connectionGeneration
        var node = nodeGeneration
        isRefreshing = true
        isLoading = rooms.isEmpty && bots.isEmpty
        defer {
            if connection == connectionGeneration, node == nodeGeneration {
                isLoading = false
                isRefreshing = false
                if refreshAgain { refreshAgain = false; scheduleRefresh(includeRemote: false) }
            }
        }
        do {
            let nodes = try await client.hubNodes()
            guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
            let online = acceptNodes(nodes, connection: connection, client: client)
            guard !online.isEmpty else {
                deactivateUnavailableNodes(using: client)
                node = nodeGeneration
                return
            }
            if activeNodeID == nil || !online.contains(where: { $0.id == activeNodeID }) {
                activateNode(online.first?.id, using: client)
                node = nodeGeneration
            }
            let activeClient = client.forNode(activeNodeID)
            self.client = activeClient
            if !protocolReady || protocolNotice != nil {
                let startup = try await activeClient.bootstrap(probe: true)
                guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
                acceptStartup(startup)
                guard startup.ready else { return }
                if let id = activeRoomID { scheduleActiveRoomRefresh(id, delayMs: 0) }
            }
            let requestedEpoch = historyEpoch, requestedVersions = roomVersions
            let state = try await activeClient.request(SummonState.self, path: "/api/state")
            guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
            if requestedEpoch != historyEpoch && state.historyEpoch != historyEpoch { scheduleRefresh(); return }
            if historyEpoch != state.historyEpoch {
                resetRoomHistory(to: state.historyEpoch)
                if let id = activeRoomID { scheduleActiveRoomRefresh(id, delayMs: 0) }
            }
            if let id = activeNodeID { bindReads(nodeID: id, epoch: state.historyEpoch) }
            applyDirectory(state, requestedVersions: requestedVersions)
            if let profile = state.userProfile {
                applyUserProfile(profile)
            } else if userProfile == nil {
                let fetched = try? await activeClient.request(SummonUserProfile.self, path: "/api/user-profile")
                guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
                if let fetched { applyUserProfile(fetched) }
            }
            finishSync(state)
            guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
            if includeRemote {
                for other in online where other.id != activeNodeID { scheduleRemoteRefresh(other.id) }
            }
            guard connection == connectionGeneration, node == nodeGeneration else { return }
            schedulePersistence()
        } catch {
            guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
            if case SummonAPIError.http(401, _, _) = error {
                await logoutHub()
                errorMessage = SummonI18n.active.t("mobile.error.sign_in_required")
                return
            }
            if !protocolReady { protocolNotice = startupError(error).localizedDescription }
            else { handle(error) }
        }
    }

    private func acceptNodes(_ nodes: [SummonHubNode], connection: Int, client: SummonAPIClient) -> [SummonHubNode] {
        hubNodes = nodes
        let online = nodes.filter(\.online)
        for source in nodeReads.values where !online.contains(where: { $0.id == source.nodeID }) {
            source.suspend()
        }
        if pushGeneration != connection {
            pushGeneration = connection
            Task { await SummonPush.shared.connect(client) }
        }
        return online
    }

    private func deactivateUnavailableNodes(using client: SummonAPIClient) {
        activateNode(nil, using: client)
        rooms = []
        shelvedRooms = []
        archivedRooms = []
        bots = []
        remoteNodeRooms = [:]
        remoteNodeShelvedRooms = [:]
        remoteNodeBots = [:]
        protocolReady = false
        protocolNotice = SummonI18n.active.t("mobile.error.no_online_computers")
        errorMessage = nil
    }

    private func applyDirectory(_ state: SummonState, requestedVersions: [String: Int]) {
        let newerRooms = (rooms + shelvedRooms + archivedRooms).filter { requestedVersions[$0.id] != roomVersions[$0.id] }
        bots = state.bots
        let previousRoomTasks = roomTasks
        rooms = state.rooms.map { mergingReads($0) }
        shelvedRooms = (state.shelvedRooms ?? []).map { mergingReads($0) }
        archivedRooms = (state.archivedRooms ?? []).map { mergingReads($0) }
        for newer in newerRooms where room(id: newer.id) != nil { upsertRoom(newer) }
        if let id = activeRoomID, requestedVersions[id] == roomVersions[id] {
            liveStatusRoomID = room(id: id).flatMap { room in
                (room.work_state?.stop_epoch ?? 0) >= (roomStopEpochs[id] ?? 0) ? id : nil
            }
        }
        mergeRoomWork(in: \.rooms, previousRoomTasks: previousRoomTasks)
        mergeRoomWork(in: \.shelvedRooms, previousRoomTasks: previousRoomTasks)
        mergeRoomWork(in: \.archivedRooms, previousRoomTasks: previousRoomTasks)
        for idx in rooms.indices {
            rooms[idx].inference_speed = mergeRoomSpeed(rooms[idx].inference_speed, for: rooms[idx].id)
        }
        for idx in shelvedRooms.indices {
            shelvedRooms[idx].inference_speed = mergeRoomSpeed(shelvedRooms[idx].inference_speed, for: shelvedRooms[idx].id)
        }
        for idx in archivedRooms.indices {
            archivedRooms[idx].inference_speed = mergeRoomSpeed(archivedRooms[idx].inference_speed, for: archivedRooms[idx].id)
        }
        roomTasks = Dictionary(uniqueKeysWithValues: (rooms + shelvedRooms + archivedRooms).compactMap { r in
            let list = roomWorkStates[r.id]?.tasks ?? r.tasks ?? []
            guard !list.isEmpty else { return nil }
            return (r.id, list)
        })
        if let model = state.modelSettings { modelSummary = model }
        if let summary = state.fieldSummary { fieldSummary = summary }
        openIdeas = state.openIdeas ?? []
        if let proactive = state.proactiveSettings { proactiveSettings = proactive }
    }

    private func mergeRoomWork(in list: ReferenceWritableKeyPath<SummonStore, [SummonRoom]>,
                               previousRoomTasks: [String: [SummonRoomTask]]) {
        for idx in self[keyPath: list].indices {
            let rid = self[keyPath: list][idx].id
            if let ws = self[keyPath: list][idx].work_state {
                let incoming = ws.stop_epoch ?? 0
                let known = roomStopEpochs[rid] ?? 0
                if incoming >= known {
                    if incoming > known { taskSnapshots[rid] = nil }
                    roomStopEpochs[rid] = incoming
                    roomWorkStates[rid] = ws
                    if let wsTasks = ws.tasks {
                        self[keyPath: list][idx].tasks = wsTasks
                    } else if incoming == known, rid == activeRoomID, taskSnapshots[rid] != nil, let keptTasks = previousRoomTasks[rid] {
                        self[keyPath: list][idx].tasks = keptTasks
                    }
                } else if let kept = roomWorkStates[rid] {
                    self[keyPath: list][idx].work_state = kept
                    self[keyPath: list][idx].tasks = kept.tasks ?? previousRoomTasks[rid] ?? self[keyPath: list][idx].tasks
                }
            }
        }
    }

    private func finishSync(_ state: SummonState) {
        if let aid = activeNodeID {
            remoteNodeRooms[aid] = rooms
            remoteNodeShelvedRooms[aid] = shelvedRooms
            remoteNodeBots[aid] = state.bots
        }
        errorMessage = nil
        lastSyncAt = Date()
    }

    private func acceptStartup(_ startup: SummonBootstrap) {
        protocolReady = startup.ready
        protocolNotice = startup.notice
        needsClientUpdate = startup.protocolVersion > SummonAPIClient.protocolVersion
    }

    func handle(_ error: Error) {
        if case SummonAPIError.http(426, _, _) = error {
            protocolReady = false
            isConnected = false
            protocolNotice = SummonI18n.active.t("mobile.error.protocol_rechecking")
            scheduleRefresh()
        } else if case SummonAPIError.http(503, _, "updating") = error {
            protocolNotice = SummonI18n.active.t("mobile.error.protocol_updating")
        } else { errorMessage = error.localizedDescription }
    }

    // MARK: - Room snapshots and revisions

    func ensureRoomActive(_ id: String) {
        selectedRoomID = id
        activeRoomID = id
        schedulePersistence()
        recordRoomOpenedPresence(id)
    }

    func deactivateRoom(_ id: String) {
        if activeRoomID == id {
            activeRoomID = nil
            reportPresenceTransition("heartbeat", roomID: nil)
        }
    }

    func isRoomOpen(_ id: String) -> Bool { protocolReady && activeRoomID == id }

    func upsertBot(_ bot: SummonBot) {
        if let index = bots.firstIndex(where: { $0.id == bot.id }) { bots[index] = bot }
        else { bots.append(bot) }
        schedulePersistence()
    }

    func upsertRoom(_ incoming: SummonRoom) {
        let room = mergingReads(incoming)
        if let before = self.room(id: room.id), (room.revision ?? 0) < (before.revision ?? 0) {
            if let id = activeNodeID, let source = nodeReads[id] { publishRead(source, roomID: room.id) }
            return
        }
        if room.isArchived {
            rooms.removeAll { $0.id == room.id }
            shelvedRooms.removeAll { $0.id == room.id }
            archivedRooms.upsertRoomRecord(room)
        } else if room.isShelved {
            rooms.removeAll { $0.id == room.id }
            archivedRooms.removeAll { $0.id == room.id }
            shelvedRooms.upsertRoomRecord(room)
        } else {
            shelvedRooms.removeAll { $0.id == room.id }
            archivedRooms.removeAll { $0.id == room.id }
            rooms.upsertRoomRecord(room)
        }
        schedulePersistence()
    }

    func removeLocalRoom(_ id: String) {
        rooms.removeAll { $0.id == id }
        shelvedRooms.removeAll { $0.id == id }
        archivedRooms.removeAll { $0.id == id }
        if activeRoomID == id { activeRoomID = nil }
        if selectedRoomID == id { selectedRoomID = nil }
        schedulePersistence()
    }

    func setRoomInferenceSpeed(_ speed: SummonRoomSpeed, for roomID: String) {
        roomSpeedSnapshots[roomID] = speed
        if let idx = rooms.firstIndex(where: { $0.id == roomID }) { rooms[idx].inference_speed = speed }
        if let idx = shelvedRooms.firstIndex(where: { $0.id == roomID }) { shelvedRooms[idx].inference_speed = speed }
        if let idx = archivedRooms.firstIndex(where: { $0.id == roomID }) { archivedRooms[idx].inference_speed = speed }
    }

    func resetRoomHistory(to epoch: String?) {
        liveStatusRoomID = nil
        historyEpoch = epoch
        if let id = activeNodeID {
            bindReads(nodeID: id, epoch: epoch)
            func reset(_ original: SummonRoom) -> SummonRoom {
                var room = SummonRoomRead().applying(to: original)
                room.lastMessage = nil
                return room
            }
            rooms = rooms.map(reset)
            shelvedRooms = shelvedRooms.map(reset)
            archivedRooms = archivedRooms.map(reset)
            remoteNodeRooms[id] = rooms
            remoteNodeShelvedRooms[id] = shelvedRooms
        }
        timeline.reset()
        roomActivities = [:]; roomSuspendedRuns = [:]; roomExecutions = [:]; roomTasks = [:]; roomWorkStates = [:]
        roomSpeedSnapshots = [:]; speedErrors = [:]
        knownSpeedTargets = [:]; speedPanelLoadSeq = [:]; speedMutationSeq = [:]
        roomVersions = [:]; roomStopEpochs = [:]; taskSnapshots = [:]
    }

    private static let isoFractionalFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private static let isoStandardFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    private static func timestampSeconds(_ raw: String?) -> TimeInterval {
        guard let raw, !raw.isEmpty else { return 0 }
        if let d = isoFractionalFormatter.date(from: raw) { return d.timeIntervalSince1970 }
        if let d = isoStandardFormatter.date(from: raw) { return d.timeIntervalSince1970 }
        return 0
    }

    func isCurrentMessage(_ message: SummonMessage) -> Bool {
        guard message.isOwn else { return true }
        return room(id: message.roomId)?.lastMessage?.id == message.id ||
            timeline.confirmedMessages(in: message.roomId).contains { $0.id == message.id }
    }

    func messagesForRoom(_ id: String, includePending: Bool = true) -> [SummonMessage] {
        let remote = timeline.confirmedMessages(in: id)
        let confirmed = Set(remote.filter(\.isOwn).compactMap(\.clientId))
        let pending = pendingMessages.filter { $0.roomID == id && (includePending || $0.status == "sent") && !confirmed.contains($0.clientID) }
        guard !pending.isEmpty else { return remote }
        let inFlight = pending.filter { $0.status == "sending" || $0.status == "queued" }.map(\.message)
        let chronological = pending.filter { $0.status != "sending" && $0.status != "queued" }.map(\.message)
        guard !chronological.isEmpty else { return remote + inFlight }
        var indexed: [(message: SummonMessage, ts: TimeInterval, isLocal: Int, idx: Int)] = []
        indexed.reserveCapacity(remote.count + chronological.count)
        for (idx, msg) in remote.enumerated() {
            indexed.append((msg, Self.timestampSeconds(msg.createdAt), 0, idx))
        }
        for (idx, msg) in chronological.enumerated() {
            indexed.append((msg, Self.timestampSeconds(msg.createdAt), 1, idx))
        }
        indexed.sort { lhs, rhs in
            if lhs.ts != rhs.ts { return lhs.ts < rhs.ts }
            if lhs.isLocal != rhs.isLocal { return lhs.isLocal < rhs.isLocal }
            return lhs.idx < rhs.idx
        }
        return indexed.map(\.message) + inFlight
    }

    func mergeMessages(_ snapshot: SummonRoomSnapshot, for id: String, older: Bool) -> [SummonMessage] {
        if older, let node = activeNodeID, let source = nodeReads[node] {
            _ = mergingReads(snapshot.room, messages: snapshot.messages)
            publishRead(source, roomID: id)
        }
        return timeline.mergeMessages(snapshot, for: id, older: older)
    }

    func applyCurrentRoom(_ snapshot: SummonRoomSnapshot, for id: String, previousTasks: TaskSnapshot?,
                          messages sortedMessages: [SummonMessage]) {
        let incomingEpoch = snapshot.work_state?.stop_epoch
        let knownEpoch = roomStopEpochs[id] ?? 0
        let isStaleWorkState = incomingEpoch != nil && incomingEpoch! < knownEpoch
        let nextActivities = isStaleWorkState ? (roomActivities[id] ?? []) : (snapshot.activities ?? [])
        let nextSuspended = snapshot.suspendedRuns ?? []
        if !isStaleWorkState {
            roomActivities[id] = nextActivities
        }
        roomSuspendedRuns[id] = nextSuspended
        var nextTasks = roomTasks[id] ?? []
        if !isStaleWorkState {
            if let ws = snapshot.work_state {
                roomStopEpochs[id] = max(knownEpoch, ws.stop_epoch ?? 0)
                roomWorkStates[id] = ws
            }
            updateTaskSnapshot(snapshot, for: id, previousTasks: previousTasks, nextTasks: &nextTasks)
            if !nextTasks.isEmpty {
                roomTasks[id] = nextTasks
            } else {
                roomTasks.removeValue(forKey: id)
            }
            roomExecutions[id] = snapshot.work_state?.live_executions ?? snapshot.activeExecutions ?? []
        }
        var updatedRoom = mergingReads(snapshot.room, messages: snapshot.messages)
        updatedRoom.tasks = nextTasks
        updatedRoom.activities = nextActivities
        updatedRoom.work_state = isStaleWorkState ? roomWorkStates[id] : (snapshot.work_state ?? updatedRoom.work_state)
        updatedRoom.inference_speed = mergeRoomSpeed(snapshot.inference_speed ?? updatedRoom.inference_speed, for: id)
        upsertRoom(updatedRoom)
        if id == activeRoomID {
            liveStatusRoomID = !isStaleWorkState && room(id: id) == updatedRoom ? id : nil
        }
        roomVersions[id, default: 0] += 1
        roomCanvasDataTicks[id, default: 0] += 1
        reconcileOptimisticWork(roomID: id, messages: sortedMessages, activities: nextActivities, suspendedRuns: nextSuspended)
    }

    func acknowledgeMessages(in snapshot: SummonRoomSnapshot, for id: String) {
        let staged = deliveryQueue.acknowledge(snapshot, roomID: id)
        if !staged.isEmpty, persistComposer() { staged.forEach(attachmentStaging.discardStagedAttachment) }
        schedulePersistence()
        lastSyncAt = Date()
    }

    private func reconcileOptimisticWork(roomID: String, messages: [SummonMessage], activities: [SummonRoomActivity], suspendedRuns: [SummonJSONValue]) {
        guard let work = optimisticRoomWork[roomID] else { return }
        if !activities.isEmpty || !activeExecutionsForRoom(roomID).isEmpty || !suspendedRuns.isEmpty {
            optimisticRoomWork.removeValue(forKey: roomID)
            return
        }
        if let sentIdx = messages.firstIndex(where: { $0.id == work.sentMessageID }) {
            let hasReplyAfter = messages[(sentIdx + 1)...].contains { !$0.isOwn && $0.senderId != "system" && $0.senderId != "platform" }
            if hasReplyAfter {
                optimisticRoomWork.removeValue(forKey: roomID)
                return
            }
        }
        if Date().timeIntervalSince(work.startedAt) >= 3.0 {
            optimisticRoomWork.removeValue(forKey: roomID)
        }
    }

    // MARK: - Work transitions

    func applyWorkState(_ workState: SummonRoomWorkState, for roomID: String) {
        let incoming = workState.stop_epoch ?? 0
        let known = roomStopEpochs[roomID] ?? 0
        guard incoming >= known else { return }
        // Action responses replace work_state without replacing activities.
        if liveStatusRoomID == roomID { liveStatusRoomID = nil }
        if incoming > known { taskSnapshots[roomID] = nil }
        roomStopEpochs[roomID] = incoming
        roomWorkStates[roomID] = workState
        if let tasks = workState.tasks {
            if !tasks.isEmpty { roomTasks[roomID] = tasks }
            else { roomTasks.removeValue(forKey: roomID) }
        }
        if let execs = workState.live_executions { roomExecutions[roomID] = execs }
        if let idx = rooms.firstIndex(where: { $0.id == roomID }) {
            rooms[idx].work_state = workState
            if let tasks = workState.tasks { rooms[idx].tasks = tasks }
        }
        if let idx = shelvedRooms.firstIndex(where: { $0.id == roomID }) {
            shelvedRooms[idx].work_state = workState
            if let tasks = workState.tasks { shelvedRooms[idx].tasks = tasks }
        }
        if let idx = archivedRooms.firstIndex(where: { $0.id == roomID }) {
            archivedRooms[idx].work_state = workState
            if let tasks = workState.tasks { archivedRooms[idx].tasks = tasks }
        }
    }

    func removeWakeup(_ wakeup: SummonRoomWorkWakeup, from roomID: String) {
        if var ws = roomWorkStates[roomID] {
            ws.active_wakeups = (ws.active_wakeups ?? []).filter { $0.id != wakeup.id }
            roomWorkStates[roomID] = ws
            if let idx = rooms.firstIndex(where: { $0.id == roomID }) { rooms[idx].work_state = ws }
        }
    }

    func dismissAwaitingReply(_ roomID: String, taskID: String? = nil, messageID: String? = nil) async throws {
        guard dismissingRoomIDs.insert(roomID).inserted else { return }
        let connection = connectionGeneration, node = nodeGeneration
        var payload: [String: SummonJSONValue] = [:]
        if let taskID, !taskID.isEmpty { payload["task_id"] = .string(taskID) }
        if let messageID, !messageID.isEmpty { payload["message_id"] = .string(messageID) }
        defer {
            if connection == connectionGeneration, node == nodeGeneration {
                dismissingRoomIDs.remove(roomID)
                scheduleActiveRoomRefresh(roomID, delayMs: 80)
                scheduleRefresh(includeRemote: false)
            }
        }
        _ = try await request(path: Self.roomPath(roomID) + "/dismiss-awaiting-reply", method: "POST", body: .object(payload))
    }
    func removeClearedTask(_ taskID: String, from roomID: String, wasWaiting: Bool) {
        roomTasks[roomID] = (roomTasks[roomID] ?? []).filter { $0.id != taskID }
        if draftTaskIDs[roomID] == taskID { draftTaskIDs.removeValue(forKey: roomID); draftTaskTitles.removeValue(forKey: roomID) }
        if wasWaiting { timeline.clearAwaitingReplies(in: roomID) }
        if let index = rooms.firstIndex(where: { $0.id == roomID }) {
            rooms[index].tasks = roomTasks[roomID]
            if wasWaiting, let kind = rooms[index].pending_prompt?.kind, kind == "reply" || kind == "task_waiting" {
                rooms[index].pending_prompt = nil
            }
        }
    }

    func stopRoom(_ roomID: String, pauseWakeups: Bool = true) async throws {
        optimisticRoomWork.removeValue(forKey: roomID)
        let res = try await request(path: Self.roomPath(roomID) + "/stop", method: "POST", body: .object(["pause_wakeups": .bool(pauseWakeups)]))
        if let epoch = res["stop_epoch"].int {
            roomStopEpochs[roomID] = max(roomStopEpochs[roomID] ?? 0, epoch)
        }
        roomActivities[roomID] = []
        if let ws = decodeWorkState(from: res["work_state"]) {
            applyWorkState(ws, for: roomID)
        } else {
            roomTasks.removeValue(forKey: roomID)
            roomExecutions[roomID] = []
        }
        scheduleActiveRoomRefresh(roomID, delayMs: 120)
        scheduleRefresh()
    }

    // MARK: - Draft and delivery state

    func draft(for id: String) -> String { drafts[id] ?? "" }
    func setDraft(_ value: String, for id: String) {
        drafts[id] = value
        reportComposing(roomID: id, active: !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        schedulePersistence()
    }
    func setDraftAttachments(_ value: [SummonAttachment], for id: String) { draftAttachments[id] = value; persistNow() }
    func setDraftMentions(_ value: [String], for id: String) { draftMentions[id] = value; schedulePersistence() }
    func setDraftReply(_ value: String?, for id: String) { draftReplies[id] = value; schedulePersistence() }
    func setDraftReferences(_ value: [SummonReference], for id: String) { draftReferences[id] = value; schedulePersistence() }
    func setDraftTask(_ task: SummonRoomTask?, for id: String) {
        if let task {
            draftTaskIDs[id] = task.id
            draftTaskTitles[id] = task.title
        } else {
            draftTaskIDs.removeValue(forKey: id)
            draftTaskTitles.removeValue(forKey: id)
        }
    }

    func setDraftTaskRaw(id taskID: String?, title: String?, for roomID: String) {
        if let taskID, !taskID.isEmpty {
            draftTaskIDs[roomID] = taskID
            if let title, !title.isEmpty { draftTaskTitles[roomID] = title }
            else { draftTaskTitles.removeValue(forKey: roomID) }
        } else {
            draftTaskIDs.removeValue(forKey: roomID)
            draftTaskTitles.removeValue(forKey: roomID)
        }
    }

    func clearTransientDraft(for roomID: String) {
        drafts[roomID] = ""
        draftAttachments[roomID] = []
        draftMentions[roomID] = []
        draftReplies.removeValue(forKey: roomID)
        draftReferences[roomID] = []
        draftTaskIDs.removeValue(forKey: roomID)
        draftTaskTitles.removeValue(forKey: roomID)
    }

    func enqueueMessage(_ message: SummonMessage, clientID id: String, clearingDraftIn roomID: String? = nil) {
        deliveryQueue.enqueue(SummonPendingMessage(clientID: id, message: message, status: "queued"))
        guard let roomID else { return }
        drafts[roomID] = nil
        draftAttachments[roomID] = nil
        draftMentions[roomID] = nil
        draftReplies[roomID] = nil
        draftReferences[roomID] = nil
        draftTaskIDs[roomID] = nil
        draftTaskTitles[roomID] = nil
    }

    func queuePromptReply(_ item: SummonPendingMessage, owner: String?) -> Bool {
        if let owner, owner != activeNodeID {
            let empty = LocalComposer(endpoint: settings.storageKey, nodeID: owner, pendingMessages: [], drafts: [:],
                                      draftAttachments: [:], draftReplies: [:])
            otherComposers[owner, default: empty].pendingMessages.append(item)
            persistComposer()
            return false
        }
        deliveryQueue.enqueue(item)
        persistComposer()
        return true
    }

    func confirmPromptResponse(messageID: String, roomID: String) {
        rooms.retainPrompts(in: roomID) { $0.message_id != messageID }
        shelvedRooms.retainPrompts(in: roomID) { $0.message_id != messageID }
    }

    func restoreRejectedMessage(_ item: SummonPendingMessage) throws {
        let id = item.roomID
        guard pendingMessages.contains(where: { $0.clientID == item.clientID && $0.status == "rejected" }) else { return }
        guard draft(for: id).isEmpty, draftAttachments[id]?.isEmpty != false, draftMentions[id]?.isEmpty != false,
              draftReferences[id]?.isEmpty != false, draftReplies[id] == nil else {
            throw SummonAPIError.http(0, SummonI18n.active.t("mobile.error.clear_draft_before_restore"))
        }
        let message = item.message
        if message.canvasDesign == true {
            let saved = captureNormalDraftForCanvas(roomID: id)
            let targetFile = Self.extractCanvasDesignFile(from: message.content) ?? "index.html"
            let cleanBody = Self.stripCanvasDesignPrefix(from: message.content)
            canvasPrefills.removeValue(forKey: id)
            canvasDesignModes[id] = SummonCanvasDesignMode(
                file: targetFile,
                leadID: message.mentions.first,
                savedDraft: saved
            )
            drafts[id] = cleanBody; draftAttachments[id] = message.attachments
            draftMentions[id] = []; draftReferences[id] = message.references; draftReplies[id] = nil
        } else if message.directed == true, let targetBotID = message.mentions.first {
            let saved = captureNormalDraftForCanvas(roomID: id)
            canvasDesignModes.removeValue(forKey: id)
            canvasPrefills[id] = SummonCanvasPrefill(
                targetBotID: targetBotID,
                targetName: name(for: targetBotID),
                directed: true,
                compact: message.compact == true,
                savedDraft: saved
            )
            drafts[id] = message.content; draftAttachments[id] = message.attachments
            draftMentions[id] = []; draftReferences[id] = message.references; draftReplies[id] = nil
        } else {
            drafts[id] = message.content; draftAttachments[id] = message.attachments
            draftMentions[id] = message.mentions; draftReferences[id] = message.references; draftReplies[id] = message.replyTo
        }
        deliveryQueue.removeRejected(item.clientID)
        persistComposer()
    }

    private nonisolated static func extractCanvasDesignFile(from text: String) -> String? {
        guard let start = text.range(of: "[调整本群画布 canvas/") else { return nil }
        let rest = text[start.upperBound...]
        guard let end = rest.firstIndex(where: { $0 == "]" || $0 == "｜" || $0 == "|" }) else { return nil }
        let file = String(rest[..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
        return file.isEmpty ? nil : file
    }

    private nonisolated static func stripCanvasDesignPrefix(from text: String) -> String {
        guard text.hasPrefix("[调整本群画布 canvas/"), let end = text.firstIndex(of: "]") else { return text }
        return String(text[text.index(after: end)...]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func discardPendingMessage(_ item: SummonPendingMessage) {
        let staged = deliveryQueue.removePending(item.clientID)
        if persistComposer() {
            staged.forEach(attachmentStaging.discardStagedAttachment)
        }
    }

    func acceptReceipt(_ receipt: SummonReceipt, for item: SummonPendingMessage, id: String) {
        timeline.recordDelivery(receipt)
        deliveryQueue.confirm(receipt, id: id)
        if let index = rooms.firstIndex(where: { $0.id == item.roomID }) {
            var room = rooms[index]
            room.lastMessage = receipt.message
            rooms[index] = mergingReads(room)
        }
        if let targetBotID = preferredWorkingBotID(in: item.roomID, deliveries: receipt.deliveries, mentions: receipt.message.mentions) {
            optimisticRoomWork[item.roomID] = SummonOptimisticWork(botID: targetBotID, sentMessageID: receipt.message.id, startedAt: Date())
        }
        if persistComposer() { item.attachments.forEach(attachmentStaging.discardStagedAttachment) }
        schedulePersistence()
        scheduleActiveRoomRefresh(item.roomID, delayMs: 120)
    }

    func beginSecretSubmission(_ key: [String?]) -> Bool {
        submittingSecrets.insert(key).inserted
    }

    func endSecretSubmission(_ key: [String?], connection: Int) {
        if connection == connectionGeneration { submittingSecrets.remove(key) }
    }

    // MARK: - Hub activity

    func applyFieldOverview(_ data: SummonJSONValue) {
        fieldOverview = data
        if data["proactive_settings"].object != nil {
            proactiveSettings = data["proactive_settings"]
        }
        fieldSummary = SummonFieldSummary(
            active_tensions: data["tensions"].array?.count ?? 0,
            open_ideas: data["ideas"].array?.count ?? 0
        )
    }

    func removeActionedIdea(id: String) {
        openIdeas.removeAll { $0["id"].string == id }
        fieldSummary = SummonFieldSummary(
            active_tensions: fieldSummary.active_tensions,
            open_ideas: openIdeas.count
        )
    }

    func clearRepliedPrompts(roomID: String, replyTo: String?, taskID: String?) {
        func keep(_ p: SummonPendingPrompt) -> Bool {
            if let replyTo, p.message_id == replyTo { return false }
            if let taskID, p.task_id == taskID { return false }
            return p.kind != "reply"
        }
        rooms.retainPrompts(in: roomID, matching: keep)
        shelvedRooms.retainPrompts(in: roomID, matching: keep)
    }

    func updateProactiveSettings(_ patch: [String: SummonJSONValue]) async throws {
        let saved = try await request(path: "/api/proactive-settings", method: "PUT", body: .object(patch))
        proactiveSettings = saved
        _ = try? await loadFieldOverview()
    }

    func applySummonDetail(_ data: SummonJSONValue) {
        summonDetail = data
        if data["proactive_settings"].object != nil {
            proactiveSettings = data["proactive_settings"]
        }
    }

    @discardableResult
    func refreshModelUsage(force: Bool = false) async throws -> SummonJSONValue {
        let result = try await request(path: "/api/model-settings/usage", method: "POST", body: .object(["force": .bool(force)]))
        modelSummary = result
        return result
    }

    // MARK: - Stream updates

    func handleStreamFailure(_ error: Error) -> Bool {
        isConnected = false
        for source in nodeReads.values { source.suspend() }
        if case SummonAPIError.http(let status, _, _) = error, status == 401 || status == 403 {
            canvasStreamRevoked = true
        }
        if case SummonAPIError.http(401, _, _) = error {
            self.protocolNotice = SummonI18n.active.t("mobile.error.session_expired_settings")
            return false
        }
        if (error as? SummonAPIError)?.interruptsProtocol == true { self.handle(error) }
        return true
    }

    func receiveStream(_ event: SummonStreamEvent, connection: Int, streamNode: String?, streamSerial: Int) {
        guard foreground, connection == connectionGeneration else { return }
        if !isConnected {
            canvasStreamRevoked = false
            canvasStreamGeneration += 1
            if let id = activeRoomID { scheduleActiveRoomRefresh(id) }
            scheduleRefresh()
        }
        isConnected = true
        switch event {
        case .connected: break
        case .change(let changedRoom, let eventType, let payload):
            if eventType == "room_read" {
                if let id = streamNode ?? onlineNodes.first(where: { $0.isLocal == true })?.id, let changedRoom {
                    receiveRoomRead(nodeID: id, roomID: changedRoom, attention: payload?["attention"], streamSerial: streamSerial)
                } else if let changedRoom, onlineNodes.count == 1, let id = onlineNodes.first?.id {
                    receiveRoomRead(nodeID: id, roomID: changedRoom, attention: nil, streamSerial: streamSerial)
                }
                return
            }
            receiveChange(room: changedRoom, type: eventType, payload: payload, includeRemote: true)
        case .nodeChanged(let id, let changedRoom, let eventType, let payload):
            if eventType == "room_read" {
                if let changedRoom {
                    receiveRoomRead(nodeID: id, roomID: changedRoom, attention: payload?["attention"], streamSerial: streamSerial)
                }
                return
            }
            if id == activeNodeID {
                receiveChange(room: changedRoom, type: eventType, payload: payload, includeRemote: false)
            } else { scheduleRemoteRefresh(id) }
        case .keepAlive: break
        }
    }

    private func receiveChange(room changedRoom: String?, type eventType: String?, payload: SummonJSONValue? = nil, includeRemote: Bool) {
        if let eventType, ["hub_notices", "hub_source_seen", "message", "task", "room", "inference_speed", "field"].contains(eventType) {
            hubDigestRevision += 1
            if eventType == "hub_notices" || eventType == "hub_source_seen" { return }
        }
        if eventType == "room_memory" {
            roomMemoryRevisions[changedRoom ?? "", default: 0] += 1
            return
        }
        if eventType == "host_experience" {
            hostExperienceRevision += 1
            return
        }
        if eventType == "focus_detached" {
            if let payload { lastFocusDetached = payload }
            if let room = activeRoomID { scheduleActiveRoomRefresh(room, delayMs: 60) }
            scheduleRefresh(includeRemote: false, delayMs: 60)
            return
        }
        if let room = activeRoomID, changedRoom == nil || changedRoom == room { scheduleActiveRoomRefresh(room) }
        let canvasTargetRoom = changedRoom ?? activeRoomID
        if eventType == "file", canvasTargetRoom == activeRoomID { canvasFileGeneration += 1 }
        if let canvasTargetRoom, let evt = eventType, ["message", "execution", "file", "room", "change", "state"].contains(evt) {
            roomCanvasLastEventType[canvasTargetRoom] = evt
            roomCanvasEvents[canvasTargetRoom, default: 0] += 1
        } else if let canvasTargetRoom, eventType == nil {
            roomCanvasLastEventType[canvasTargetRoom] = "change"
            roomCanvasEvents[canvasTargetRoom, default: 0] += 1
        }
        scheduleRefresh(includeRemote: includeRemote, delayMs: changedRoom == nil ? 180 : 1500)
    }

    func cacheRemoteState(_ snapshot: SummonState, for id: String) {
        bindReads(nodeID: id, epoch: snapshot.historyEpoch)
        remoteNodeRooms[id] = snapshot.rooms.map { mergingReads($0, nodeID: id) }
        remoteNodeShelvedRooms[id] = (snapshot.shelvedRooms ?? []).map { mergingReads($0, nodeID: id) }
        remoteNodeBots[id] = snapshot.bots
    }

    func publishRead(_ source: SummonNodeReads, roomID: String, includePreview: Bool = true) {
        guard let read = source.rooms[roomID], nodeReads[source.nodeID] === source else { return }
        func patch(_ list: inout [SummonRoom]) {
            guard let index = list.firstIndex(where: { $0.id == roomID }) else { return }
            list[index] = read.applying(to: list[index], includePreview: includePreview)
        }
        if source.nodeID == activeNodeID {
            patch(&rooms)
            patch(&shelvedRooms)
            patch(&archivedRooms)
            schedulePersistence()
        }
        if remoteNodeRooms[source.nodeID] != nil { patch(&remoteNodeRooms[source.nodeID, default: []]) }
        if remoteNodeShelvedRooms[source.nodeID] != nil { patch(&remoteNodeShelvedRooms[source.nodeID, default: []]) }
    }

    // MARK: - Local cache

    private func clearServerState() {
        for task in avatarFetchTasks.values { task.cancel() }
        avatarFetchTasks.removeAll()
        for task in speedToggleTasks.values { task.cancel() }
        speedToggleTasks.removeAll()
        speedToggleTaskIDs.removeAll()
        speedToggleIntents.removeAll()
        resumeRoomSpeedWaiters()
        knownSpeedTargets.removeAll()
        speedPanelLoadSeq.removeAll()
        speedMutationSeq.removeAll()
        roomSpeedSnapshots = [:]
        optimisticSpeedTargets = [:]
        speedLoadingRooms = []
        speedErrors = [:]
        userProfile = nil; userAvatarImages = [:]
        bots = []; rooms = []; shelvedRooms = []; archivedRooms = []; lastFocusDetached = nil; handledFocusDetachIDs = []; timeline.reset(); roomExecutions = [:]
        roomActivities = [:]; roomTasks = [:]; roomWorkStates = [:]; draftTaskIDs = [:]; draftTaskTitles = [:]; optimisticRoomWork = [:]; roomSuspendedRuns = [:]
        deliveryQueue.resetPending(); drafts = [:]; draftAttachments = [:]; draftMentions = [:]; draftReplies = [:]; draftReferences = [:]
        canvasDesignModes = [:]; canvasPrefills = [:]; roomCanvasEvents = [:]; roomCanvasLastEventType = [:]; roomCanvasDataTicks = [:]
        selectedRoomID = nil; activeRoomID = nil; historyEpoch = nil; roomVersions = [:]; roomStopEpochs = [:]; taskSnapshots = [:]; lastSyncAt = nil; modelSummary = .null
        fieldSummary = SummonFieldSummary(); openIdeas = []; proactiveSettings = .null; fieldOverview = .null; summonDetail = .null
        roomMemoryRevisions = [:]; hostExperienceRevision = 0
    }

    func cachedSnapshot() -> LocalSnapshot {
        var snapshot = timeline.makeSnapshot(endpoint: settings.storageKey, account: settings.hubUsername,
                                             activeNodeID: activeNodeID, historyEpoch: historyEpoch,
                                             bots: bots, rooms: rooms, shelvedRooms: shelvedRooms, lastSyncAt: lastSyncAt)
        if let id = activeNodeID, let source = nodeReads[id] {
            snapshot.unresolvedReads = source.rooms.compactMapValues { $0.needsRefresh ? $0.bounds : nil }
        }
        return snapshot
    }

    func loadSnapshot(_ saved: LocalSnapshot) {
        guard let id = activeNodeID, saved.nodeID == id, saved.account == settings.hubUsername else { return }
        historyEpoch = saved.historyEpoch
        bindReads(nodeID: id, epoch: historyEpoch, cached: true)
        for (roomID, bounds) in saved.unresolvedReads ?? [:] {
            nodeReads[id]?.rooms[roomID] = SummonRoomRead(read: bounds.read, through: bounds.through, hasProjection: true)
        }
        func restore(_ room: SummonRoom) -> SummonRoom {
            // Unresolved bounds can be newer than the last displayed count.
            if saved.unresolvedReads?[room.id] != nil, let count = room.attention?.unread_count, count > 0 {
                nodeReads[id]?.rooms[room.id]?.provisionalCount = count
            }
            return mergingReads(room, messages: saved.messageHistory[room.id] ?? [])
        }
        let botIDs = Set(saved.bots.map(\.id)), roomIDs = Set(saved.rooms.map(\.id))
        bots = bots.filter { !botIDs.contains($0.id) } + saved.bots
        rooms = rooms.filter { !roomIDs.contains($0.id) } + saved.rooms.map(restore)
        if let savedShelved = saved.shelvedRooms {
            let shelvedIDs = Set(savedShelved.map(\.id))
            shelvedRooms = shelvedRooms.filter { !shelvedIDs.contains($0.id) } + savedShelved.map(restore)
        }
        timeline.restore(saved)
        lastSyncAt = saved.savedAt
    }

    func restoreNodeComposers(_ composer: LocalComposer) {
        otherComposers = composer.nodes ?? [:]
        let owner = composer.nodeID ?? activeNodeID
        if owner == activeNodeID { loadComposer(composer) }
        else if let owner {
            var previous = composer
            previous.nodes = nil
            otherComposers[owner] = previous
            if let activeNodeID, let current = otherComposers.removeValue(forKey: activeNodeID) { loadComposer(current) }
        }
    }

    func composerForPersistence() -> LocalComposer {
        var composer = currentComposer()
        composer.nodes = otherComposers
        return composer
    }

    private func loadComposer(_ composer: LocalComposer) {
        deliveryQueue.restorePending(composer)
        draftTaskIDs = composer.taskIDs ?? [:]
        draftTaskTitles = composer.taskTitles ?? [:]
        drafts.merge(composer.drafts) { _, latest in latest }
        draftAttachments.merge(composer.draftAttachments) { _, latest in latest }
        draftMentions.merge(composer.draftMentions ?? [:]) { _, latest in latest }
        draftReplies.merge(composer.draftReplies) { _, latest in latest }
        draftReferences.merge(composer.draftReferences ?? [:]) { _, latest in latest }
        canvasDesignModes.merge(composer.canvasDesignModes ?? [:]) { _, latest in latest }
        canvasPrefills.merge(composer.canvasPrefills ?? [:]) { _, latest in latest }
    }
}
