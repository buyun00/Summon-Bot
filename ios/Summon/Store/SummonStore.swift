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
    private(set) var pendingMessages: [SummonPendingMessage] = []
    private(set) var drafts: [String: String] = [:]
    private(set) var draftAttachments: [String: [SummonAttachment]] = [:]
    private(set) var draftMentions: [String: [String]] = [:]
    private(set) var draftReplies: [String: String] = [:]
    private(set) var draftReferences: [String: [SummonReference]] = [:]
    private(set) var draftTaskIDs: [String: String] = [:]
    private(set) var draftTaskTitles: [String: String] = [:]
    private(set) var selectedRoomID: String?
    private(set) var isLoading = false
    private(set) var isRefreshing = false
    private(set) var isConnected = false
    private(set) var protocolReady = false
    private(set) var protocolNotice: String?
    private(set) var needsClientUpdate = false
    private(set) var sendingRoomIDs: Set<String> = []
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
    private(set) var summonDetail: SummonJSONValue = .null
    private(set) var roomExecutions: [String: [SummonJSONValue]] = [:]
    private(set) var roomActivities: [String: [SummonRoomActivity]] = [:]
    private(set) var roomTasks: [String: [SummonRoomTask]] = [:]
    private(set) var roomWorkStates: [String: SummonRoomWorkState] = [:]
    private(set) var optimisticRoomWork: [String: SummonOptimisticWork] = [:]
    private(set) var roomSuspendedRuns: [String: [SummonJSONValue]] = [:]
    private(set) var roomMessageStates: [String: [String: SummonJSONValue]] = [:]
    var errorMessage: String?

    private var messageHistory: [String: [SummonMessage]] = [:]
    private var deliveries: [String: [SummonDelivery]] = [:]
    private var messageSummaries: [String: [SummonMessageSummary]] = [:]
    private(set) var cursors: [String: String] = [:]

    @ObservationIgnored private(set) var client: SummonAPIClient?
    @ObservationIgnored var streamTask: Task<Void, Never>?
    @ObservationIgnored var refreshTask: Task<Void, Never>?
    @ObservationIgnored var activeRoomRefreshTask: Task<Void, Never>?
    @ObservationIgnored var recoveryTask: Task<Void, Never>?
    @ObservationIgnored var presenceTask: Task<Void, Never>?
    @ObservationIgnored var composingRoomID: String?
    @ObservationIgnored var composingLastSentAt: TimeInterval = 0
    @ObservationIgnored var visibleResultBuffer: [String: (lastSeq: Int?, items: [String: SummonDeliveryMeta])] = [:]
    @ObservationIgnored var visibleFlushTask: Task<Void, Never>?
    @ObservationIgnored var sentVisibilityKeys: Set<String> = []
    @ObservationIgnored var persistenceTask: Task<Void, Never>?
    @ObservationIgnored var avatarFetchTasks: [String: Task<UIImage?, Never>] = [:]
    @ObservationIgnored var roomReads: Set<String> = []
    @ObservationIgnored var latestReadsWaiting: Set<String> = []
    @ObservationIgnored var olderReads: Set<String> = []
    @ObservationIgnored private var roomVersions: [String: Int] = [:]
    @ObservationIgnored private var roomStopEpochs: [String: Int] = [:]
    @ObservationIgnored var taskSnapshots: [String: TaskSnapshot] = [:]
    @ObservationIgnored var scheduledRoomID: String?
    @ObservationIgnored private(set) var nodeGeneration = 0
    @ObservationIgnored private var otherComposers: [String: LocalComposer] = [:]
    @ObservationIgnored private(set) var connectionGeneration = 0
    @ObservationIgnored private var pushGeneration: Int?
    @ObservationIgnored private(set) var historyEpoch: String?
    private(set) var activeRoomID: String?
    @ObservationIgnored var includeRemoteOnRefresh = false
    @ObservationIgnored var remoteRefreshTask: Task<Void, Never>?
    @ObservationIgnored var remotePending: Set<String> = []
    @ObservationIgnored private var refreshAgain = false
    @ObservationIgnored var foreground = false
    @ObservationIgnored let defaults = UserDefaults.standard
    @ObservationIgnored private let settingsKey = "SummonNative.connection.v1"
    @ObservationIgnored private(set) var storageDirectory: URL?

    init() {
        if let data = defaults.data(forKey: settingsKey),
           let saved = try? JSONDecoder().decode(SummonConnectionSettings.self, from: data) {
            settings = saved
            if ((try? JSONSerialization.jsonObject(with: data) as? [String: Any])?.keys.contains("workspaceID") == true),
               let updated = try? JSONEncoder().encode(saved) {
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
        roomReads.removeAll()
        latestReadsWaiting.removeAll()
        olderReads.removeAll(); scheduledRoomID = nil
        optimisticRoomWork.removeAll()
        isConnected = false
        protocolReady = false
        isLoading = false
        isRefreshing = false
        refreshAgain = false
        for index in pendingMessages.indices where pendingMessages[index].status == "sending" {
            pendingMessages[index].status = "failed"
            pendingMessages[index].error = "保存状态待确认。"
        }
        sendingRoomIDs.removeAll()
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
        if let previous = activeNodeID { otherComposers[previous] = currentComposer() }
        nodeGeneration += 1
        activeRoomRefreshTask?.cancel(); activeRoomRefreshTask = nil
        roomReads.removeAll(); latestReadsWaiting.removeAll(); olderReads.removeAll(); scheduledRoomID = nil
        sendingRoomIDs.removeAll()
        dismissingRoomIDs.removeAll()
        clearServerState()
        activeNodeID = id
        settings.activeNodeID = id
        client = baseClient.forNode(id)
        if let id {
            rooms = remoteNodeRooms[id] ?? []
            shelvedRooms = remoteNodeShelvedRooms[id] ?? []
            bots = remoteNodeBots[id] ?? []
            if let composer = otherComposers.removeValue(forKey: id) { loadComposer(composer) }
        }
        protocolReady = false
        protocolNotice = nil
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
        persistNow()
    }

    func acceptPushRoom(_ room: SummonRoom, requestedID id: String) {
        if self.room(id: id) == nil { rooms.append(room) }
    }

    // MARK: - Account

    func applyUserProfile(_ profile: SummonUserProfile) {
        userProfile = profile
        let prefix = "\(settings.baseURL)|\(activeNodeID ?? "")|"
        let currentKey = profile.normalizedAvatarPath.map { avatarCacheKey(for: $0) }
        for key in userAvatarImages.keys.filter({ $0.hasPrefix(prefix) && $0 != currentKey }) { userAvatarImages.removeValue(forKey: key) }
        for key in avatarFetchTasks.keys.filter({ $0.hasPrefix(prefix) && $0 != currentKey }) { avatarFetchTasks.removeValue(forKey: key)?.cancel() }
        let resolved = profile.trimmedDisplayName ?? "用户"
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
                errorMessage = "请使用 Summon Bot 账号登录。"
                return
            }
            if !protocolReady { protocolNotice = startupError(error).localizedDescription }
            else { handle(error) }
        }
    }

    private func acceptNodes(_ nodes: [SummonHubNode], connection: Int, client: SummonAPIClient) -> [SummonHubNode] {
        hubNodes = nodes
        let online = nodes.filter(\.online)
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
        protocolNotice = "当前没有在线电脑。请在任意电脑启动 Summon Bot 并登录同一账号。"
        errorMessage = nil
    }

    private func applyDirectory(_ state: SummonState, requestedVersions: [String: Int]) {
        let newerRooms = (rooms + shelvedRooms + archivedRooms).filter { requestedVersions[$0.id] != roomVersions[$0.id] }
        bots = state.bots
        let previousRoomTasks = roomTasks
        rooms = state.rooms
        shelvedRooms = state.shelvedRooms ?? []
        archivedRooms = state.archivedRooms ?? []
        for newer in newerRooms where room(id: newer.id) != nil { upsertRoom(newer) }
        mergeRoomWork(in: \.rooms, previousRoomTasks: previousRoomTasks)
        mergeRoomWork(in: \.shelvedRooms, previousRoomTasks: previousRoomTasks)
        mergeRoomWork(in: \.archivedRooms, previousRoomTasks: previousRoomTasks)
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
            remoteNodeRooms[aid] = state.rooms
            remoteNodeShelvedRooms[aid] = state.shelvedRooms ?? []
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
            protocolNotice = "正在重新检查服务协议。"
            scheduleRefresh()
        } else if case SummonAPIError.http(503, _, "updating") = error {
            protocolNotice = "服务正在更新。草稿和待确认的发送已保留。"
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

    func upsertRoom(_ room: SummonRoom) {
        if let before = self.room(id: room.id), (room.revision ?? 0) < (before.revision ?? 0) {
            return
        }
        if room.isArchived {
            rooms.removeAll { $0.id == room.id }
            shelvedRooms.removeAll { $0.id == room.id }
            if let index = archivedRooms.firstIndex(where: { $0.id == room.id }) {
                archivedRooms[index] = room
            } else {
                archivedRooms.append(room)
            }
        } else if room.isShelved {
            rooms.removeAll { $0.id == room.id }
            archivedRooms.removeAll { $0.id == room.id }
            if let index = shelvedRooms.firstIndex(where: { $0.id == room.id }) {
                shelvedRooms[index] = room
            } else {
                shelvedRooms.append(room)
            }
        } else {
            shelvedRooms.removeAll { $0.id == room.id }
            archivedRooms.removeAll { $0.id == room.id }
            if let index = rooms.firstIndex(where: { $0.id == room.id }) {
                rooms[index] = room
            } else {
                rooms.append(room)
            }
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

    func resetRoomHistory(to epoch: String?) {
        historyEpoch = epoch
        messageHistory = [:]; deliveries = [:]; messageSummaries = [:]; cursors = [:]
        roomActivities = [:]; roomSuspendedRuns = [:]; roomMessageStates = [:]; roomExecutions = [:]; roomTasks = [:]; roomWorkStates = [:]
        roomVersions = [:]; roomStopEpochs = [:]; taskSnapshots = [:]
    }

    func messagesForRoom(_ id: String, includePending: Bool = true) -> [SummonMessage] {
        let remote = messageHistory[id] ?? []
        let confirmed = Set(remote.filter(\.isOwn).compactMap(\.clientId))
        return remote + pendingMessages.filter { $0.roomID == id && (includePending || $0.status == "sent") && !confirmed.contains($0.clientID) }.map(\.message)
    }

    func mergeMessages(_ snapshot: SummonRoomSnapshot, for id: String, older: Bool) -> [SummonMessage] {
        let cached = messageHistory[id] ?? []
        let pageIDs = Set(snapshot.messages.map(\.id))
        let retainCache = older || cached.contains { pageIDs.contains($0.id) }
        var byID: [String: SummonMessage] = [:]
        if retainCache { for message in cached { byID[message.id] = message } }
        for message in snapshot.messages { byID[message.id] = message }
        let sortedMessages = byID.values.sorted(by: Self.messageOrder)
        messageHistory[id] = sortedMessages
        let oldest = sortedMessages.first?.id
        if older || oldest == snapshot.messages.first?.id { cursors[id] = snapshot.cursor }
        deliveries.merge(snapshot.deliveries ?? [:]) { _, new in new }
        messageSummaries.merge(snapshot.summaries ?? [:]) { _, new in new }
        if let states = snapshot.messageStates {
            var merged = retainCache ? (roomMessageStates[id] ?? [:]) : [:]
            merged.merge(states) { _, new in new }
            roomMessageStates[id] = merged
        } else if !retainCache && !older {
            roomMessageStates[id] = [:]
        }
        return sortedMessages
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
        var updatedRoom = snapshot.room
        updatedRoom.tasks = nextTasks
        updatedRoom.activities = nextActivities
        updatedRoom.work_state = isStaleWorkState ? roomWorkStates[id] : (snapshot.work_state ?? updatedRoom.work_state)
        upsertRoom(updatedRoom)
        roomVersions[id, default: 0] += 1
        reconcileOptimisticWork(roomID: id, messages: sortedMessages, activities: nextActivities, suspendedRuns: nextSuspended)
    }

    func acknowledgeMessages(in snapshot: SummonRoomSnapshot, for id: String) {
        let confirmed = Set(snapshot.messages.filter(\.isOwn).compactMap(\.clientId))
        let staged = pendingMessages.filter { $0.roomID == id && confirmed.contains($0.clientID) }.flatMap(\.attachments)
        pendingMessages.removeAll { $0.roomID == id && confirmed.contains($0.clientID) }
        if !staged.isEmpty, persistComposer() { staged.forEach(discardStagedAttachment) }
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
        if wasWaiting, var history = messageHistory[roomID] {
            for idx in history.indices where !history[idx].isOwn && history[idx].prompt == nil && history[idx].awaitingReply == true {
                history[idx].awaitingReply = false
            }
            messageHistory[roomID] = history
        }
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

    func enqueueMessage(_ message: SummonMessage, clientID id: String, clearingDraftIn roomID: String? = nil) {
        pendingMessages.append(SummonPendingMessage(clientID: id, message: message, status: "queued"))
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
        pendingMessages.append(item)
        persistComposer()
        return true
    }

    func confirmPromptResponse(messageID: String, roomID: String) {
        if let idx = rooms.firstIndex(where: { $0.id == roomID }) {
            let remaining = (rooms[idx].pending_prompts ?? []).filter { $0.message_id != messageID }
            rooms[idx].pending_prompts = remaining.isEmpty ? nil : remaining
            rooms[idx].pending_prompt = remaining.first
        }
        if let idx = shelvedRooms.firstIndex(where: { $0.id == roomID }) {
            let remaining = (shelvedRooms[idx].pending_prompts ?? []).filter { $0.message_id != messageID }
            shelvedRooms[idx].pending_prompts = remaining.isEmpty ? nil : remaining
            shelvedRooms[idx].pending_prompt = remaining.first
        }
    }

    func restoreRejectedMessage(_ item: SummonPendingMessage) throws {
        let id = item.roomID
        guard pendingMessages.contains(where: { $0.clientID == item.clientID && $0.status == "rejected" }) else { return }
        guard draft(for: id).isEmpty, draftAttachments[id]?.isEmpty != false, draftMentions[id]?.isEmpty != false,
              draftReferences[id]?.isEmpty != false, draftReplies[id] == nil else {
            throw SummonAPIError.http(0, "请先保存或清空输入框里的草稿，再恢复这条消息。")
        }
        let message = item.message
        drafts[id] = message.content; draftAttachments[id] = message.attachments
        draftMentions[id] = message.mentions; draftReferences[id] = message.references; draftReplies[id] = message.replyTo
        pendingMessages.removeAll { $0.clientID == item.clientID }
        persistComposer()
    }

    func beginDelivery(_ item: SummonPendingMessage) -> Bool {
        sendingRoomIDs.insert(item.roomID).inserted
    }

    func prepareDelivery(_ id: String) -> Bool {
        updatePending(id) { $0.status = "sending"; $0.error = nil }
        guard persistComposer() else {
            updatePending(id) { $0.status = "failed"; $0.error = "本机发送记录无法保存。" }
            return false
        }
        return true
    }

    func endDelivery(_ item: SummonPendingMessage, id: String) {
        sendingRoomIDs.remove(item.roomID)
        if pendingMessages.first(where: { $0.id == id })?.status == "sending" {
            updatePending(id) { $0.status = "failed"; $0.error = protocolNotice ?? "保存状态待确认。" }
            persistComposer()
        }
    }

    func acceptReceipt(_ receipt: SummonReceipt, for item: SummonPendingMessage, id: String) {
        deliveries[receipt.message.id] = receipt.deliveries
        updatePending(id) { $0.message = receipt.message; $0.status = "sent"; $0.error = nil }
        if let index = rooms.firstIndex(where: { $0.id == item.roomID }) {
            rooms[index].lastMessage = receipt.message
        }
        if let targetBotID = preferredWorkingBotID(in: item.roomID, deliveries: receipt.deliveries, mentions: receipt.message.mentions) {
            optimisticRoomWork[item.roomID] = SummonOptimisticWork(botID: targetBotID, sentMessageID: receipt.message.id, startedAt: Date())
        }
        if persistComposer() { item.attachments.forEach(discardStagedAttachment) }
        schedulePersistence()
        scheduleActiveRoomRefresh(item.roomID, delayMs: 120)
    }

    func rejectDelivery(_ id: String, error: Error, submittingMessage: Bool) {
        if submittingMessage, case SummonAPIError.http(_, _, code: let code) = error, code == "plaintext_secret_blocked" {
            pendingMessages.removeAll { $0.clientID == id }
            errorMessage = error.localizedDescription
            persistComposer()
            return
        }
        var rejected = false
        if submittingMessage, case SummonAPIError.http(let status, _, _) = error { rejected = [400, 413, 415, 422].contains(status) }
        updatePending(id) { $0.status = rejected ? "rejected" : "failed"; $0.error = error.localizedDescription }
        persistComposer()
        if (error as? SummonAPIError)?.interruptsProtocol == true { handle(error) }
    }

    private func updatePending(_ id: String, _ mutate: (inout SummonPendingMessage) -> Void) {
        if let index = pendingMessages.firstIndex(where: { $0.id == id }) { mutate(&pendingMessages[index]) }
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
        if let idx = rooms.firstIndex(where: { $0.id == roomID }) {
            let remaining = (rooms[idx].pending_prompts ?? []).filter { p in
                if let replyTo, p.message_id == replyTo { return false }
                if let taskID, p.task_id == taskID { return false }
                return p.kind != "reply"
            }
            rooms[idx].pending_prompts = remaining.isEmpty ? nil : remaining
            rooms[idx].pending_prompt = remaining.first
        }
        if let idx = shelvedRooms.firstIndex(where: { $0.id == roomID }) {
            let remaining = (shelvedRooms[idx].pending_prompts ?? []).filter { p in
                if let replyTo, p.message_id == replyTo { return false }
                if let taskID, p.task_id == taskID { return false }
                return p.kind != "reply"
            }
            shelvedRooms[idx].pending_prompts = remaining.isEmpty ? nil : remaining
            shelvedRooms[idx].pending_prompt = remaining.first
        }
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
        if case SummonAPIError.http(401, _, _) = error {
            self.protocolNotice = "账号会话已失效，请在设置中重新登录。"
            return false
        }
        if (error as? SummonAPIError)?.interruptsProtocol == true { self.handle(error) }
        return true
    }

    func receiveStream(_ event: SummonStreamEvent, connection: Int) {
        guard foreground, connection == connectionGeneration else { return }
        isConnected = true
        switch event {
        case .connected:
            if let id = activeRoomID { scheduleActiveRoomRefresh(id) }
            scheduleRefresh()
        case .change(let changedRoom, let eventType, let payload):
            receiveChange(room: changedRoom, type: eventType, payload: payload, includeRemote: true)
        case .nodeChanged(let id, let changedRoom, let eventType, let payload):
            if id == activeNodeID {
                receiveChange(room: changedRoom, type: eventType, payload: payload, includeRemote: false)
            } else { scheduleRemoteRefresh(id) }
        case .keepAlive: break
        }
    }

    private func receiveChange(room changedRoom: String?, type eventType: String?, payload: SummonJSONValue? = nil, includeRemote: Bool) {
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
        scheduleRefresh(includeRemote: includeRemote, delayMs: changedRoom == nil ? 180 : 1500)
    }

    func cacheRemoteState(_ snapshot: SummonState, for id: String) {
        remoteNodeRooms[id] = snapshot.rooms
        remoteNodeShelvedRooms[id] = snapshot.shelvedRooms ?? []
        remoteNodeBots[id] = snapshot.bots
    }

    // MARK: - Local cache

    private func clearServerState() {
        for task in avatarFetchTasks.values { task.cancel() }
        avatarFetchTasks.removeAll()
        userProfile = nil; userAvatarImages = [:]
        bots = []; rooms = []; shelvedRooms = []; archivedRooms = []; lastFocusDetached = nil; handledFocusDetachIDs = []; messageHistory = [:]; deliveries = [:]; messageSummaries = [:]; cursors = [:]; roomExecutions = [:]
        roomActivities = [:]; roomTasks = [:]; roomWorkStates = [:]; draftTaskIDs = [:]; draftTaskTitles = [:]; optimisticRoomWork = [:]; roomSuspendedRuns = [:]; roomMessageStates = [:]
        pendingMessages = []; drafts = [:]; draftAttachments = [:]; draftMentions = [:]; draftReplies = [:]; draftReferences = [:]
        selectedRoomID = nil; activeRoomID = nil; historyEpoch = nil; roomVersions = [:]; roomStopEpochs = [:]; taskSnapshots = [:]; lastSyncAt = nil; modelSummary = .null
        fieldSummary = SummonFieldSummary(); openIdeas = []; proactiveSettings = .null; fieldOverview = .null; summonDetail = .null
        roomMemoryRevisions = [:]; hostExperienceRevision = 0
    }

    func cachedSnapshot() -> LocalSnapshot {
        let trimmedHistory = messageHistory.mapValues { Array($0.suffix(100)) }
        let keptMessageIDs = Set(trimmedHistory.values.flatMap { $0.map(\.id) })
        let trimmedSummaries = messageSummaries.filter { keptMessageIDs.contains($0.key) }
        let cachedRooms = rooms.map { room in
            var cached = room
            cached.activities = nil
            cached.work_state = nil
            return cached
        }
        let cachedShelved = shelvedRooms.map { room in
            var cached = room
            cached.activities = nil
            cached.work_state = nil
            return cached
        }
        return LocalSnapshot(endpoint: settings.storageKey, nodeID: activeNodeID, historyEpoch: historyEpoch, bots: bots, rooms: cachedRooms,
            shelvedRooms: cachedShelved.isEmpty ? nil : cachedShelved,
            messageHistory: trimmedHistory, summaries: trimmedSummaries.isEmpty ? nil : trimmedSummaries, savedAt: lastSyncAt ?? Date())
    }

    func loadSnapshot(_ saved: LocalSnapshot) {
        historyEpoch = saved.historyEpoch
        let botIDs = Set(saved.bots.map(\.id)), roomIDs = Set(saved.rooms.map(\.id))
        bots = bots.filter { !botIDs.contains($0.id) } + saved.bots
        rooms = rooms.filter { !roomIDs.contains($0.id) } + saved.rooms
        if let savedShelved = saved.shelvedRooms {
            let shelvedIDs = Set(savedShelved.map(\.id))
            shelvedRooms = shelvedRooms.filter { !shelvedIDs.contains($0.id) } + savedShelved
        }
        messageHistory.merge(saved.messageHistory) { _, latest in latest }
        if let savedSummaries = saved.summaries { messageSummaries.merge(savedSummaries) { _, latest in latest } }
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
        let ids = Set(composer.pendingMessages.map(\.id))
        pendingMessages = pendingMessages.filter { !ids.contains($0.id) } + composer.pendingMessages.map { entry in
            guard entry.status == "sending" || entry.status == "queued" else { return entry }
            var value = entry; value.status = "failed"; value.error = "上次发送的保存状态待确认。"; return value
        }
        draftTaskIDs = composer.taskIDs ?? [:]
        draftTaskTitles = composer.taskTitles ?? [:]
        drafts.merge(composer.drafts) { _, latest in latest }
        draftAttachments.merge(composer.draftAttachments) { _, latest in latest }
        draftMentions.merge(composer.draftMentions ?? [:]) { _, latest in latest }
        draftReplies.merge(composer.draftReplies) { _, latest in latest }
        draftReferences.merge(composer.draftReferences ?? [:]) { _, latest in latest }
    }
}
