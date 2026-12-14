import Foundation
import Observation
import UIKit
import UniformTypeIdentifiers

enum SummonMentionParser {
    struct Target: Equatable, Sendable {
        let id: String
        let name: String
        let colorHex: String
    }

    struct Match: Equatable, Sendable {
        let botID: String
        let name: String
        let colorHex: String
        let range: NSRange
    }

    struct ActiveQuery: Equatable, Sendable {
        let query: String
        let range: NSRange
    }

    private static func isASCIIWord(_ unit: unichar) -> Bool {
        (unit >= 48 && unit <= 57) || (unit >= 65 && unit <= 90) || (unit >= 97 && unit <= 122) || unit == 95
    }

    private static func isASCIIBeforeAt(_ unit: unichar) -> Bool {
        isASCIIWord(unit) || unit == 46 || unit == 45 // . or -
    }

    private static func isBoundaryAfter(name: String, nextUnit: unichar?) -> Bool {
        guard let nextUnit else { return true }
        if nextUnit == 32 || nextUnit == 9 || nextUnit == 10 || nextUnit == 13 || nextUnit == 0x3000 { return true }
        if let last = name.utf16.last, isASCIIWord(last), isASCIIWord(nextUnit) {
            return false
        }
        return true
    }

    static func findMatches(in text: String, targets: [Target]) -> [Match] {
        guard !text.isEmpty, !targets.isEmpty else { return [] }
        let sorted = targets.filter { !$0.name.isEmpty }.sorted { $0.name.utf16.count > $1.name.utf16.count }
        guard !sorted.isEmpty else { return [] }
        let ns = text as NSString
        let total = ns.length
        var results: [Match] = []
        var i = 0
        while i < total {
            let ch = ns.character(at: i)
            if ch == 0x0040 || ch == 0xFF20 {
                let validBefore = (i == 0) || !isASCIIBeforeAt(ns.character(at: i - 1))
                if validBefore {
                    var matchedTarget: Target?
                    var matchedLen = 0
                    for target in sorted {
                        let nameLen = (target.name as NSString).length
                        if i + 1 + nameLen <= total {
                            let candidateRange = NSRange(location: i + 1, length: nameLen)
                            if ns.substring(with: candidateRange) == target.name {
                                let nextUnit: unichar? = (i + 1 + nameLen < total) ? ns.character(at: i + 1 + nameLen) : nil
                                if isBoundaryAfter(name: target.name, nextUnit: nextUnit) {
                                    matchedTarget = target
                                    matchedLen = nameLen
                                    break
                                }
                            }
                        }
                    }
                    if let target = matchedTarget {
                        results.append(Match(
                            botID: target.id,
                            name: target.name,
                            colorHex: target.colorHex,
                            range: NSRange(location: i, length: 1 + matchedLen)
                        ))
                        i += 1 + matchedLen
                        continue
                    }
                }
            }
            i += 1
        }
        return results
    }

    static func extractMentionIDs(from text: String, targets: [Target]) -> [String] {
        var ids: [String] = []
        for match in findMatches(in: text, targets: targets) {
            if !ids.contains(match.botID) {
                ids.append(match.botID)
            }
        }
        return ids
    }

    static func detectQuery(in text: String, caretLocation: Int) -> ActiveQuery? {
        let ns = text as NSString
        let caret = min(max(0, caretLocation), ns.length)
        guard caret > 0 else { return nil }
        let lowerBound = max(0, caret - 25)
        var i = caret - 1
        while i >= lowerBound {
            let ch = ns.character(at: i)
            if ch == 32 || ch == 9 || ch == 10 || ch == 13 || ch == 0x3000 {
                return nil
            }
            if ch == 0x0040 || ch == 0xFF20 {
                if i > 0 && isASCIIBeforeAt(ns.character(at: i - 1)) {
                    return nil
                }
                let qRange = NSRange(location: i + 1, length: caret - i - 1)
                let query = ns.substring(with: qRange)
                return ActiveQuery(query: query, range: NSRange(location: i, length: caret - i))
            }
            i -= 1
        }
        return nil
    }
}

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
    private(set) var remoteNodeBots: [String: [SummonBot]] = [:]
    private(set) var bots: [SummonBot] = []
    private(set) var rooms: [SummonRoom] = []
    private(set) var archivedRooms: [SummonRoom] = []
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
    private var cursors: [String: String] = [:]

    @ObservationIgnored private var client: SummonAPIClient?
    @ObservationIgnored private var streamTask: Task<Void, Never>?
    @ObservationIgnored private var refreshTask: Task<Void, Never>?
    @ObservationIgnored private var activeRoomRefreshTask: Task<Void, Never>?
    @ObservationIgnored private var recoveryTask: Task<Void, Never>?
    @ObservationIgnored private var presenceTask: Task<Void, Never>?
    @ObservationIgnored private var composingRoomID: String?
    @ObservationIgnored private var composingLastSentAt: TimeInterval = 0
    @ObservationIgnored private var visibleResultBuffer: [String: (lastSeq: Int?, items: [String: SummonDeliveryMeta])] = [:]
    @ObservationIgnored private var visibleFlushTask: Task<Void, Never>?
    @ObservationIgnored private var sentVisibilityKeys: Set<String> = []
    @ObservationIgnored private var persistenceTask: Task<Void, Never>?
    @ObservationIgnored private var avatarFetchTasks: [String: Task<UIImage?, Never>] = [:]
    @ObservationIgnored private var roomReads: Set<String> = []
    @ObservationIgnored private var latestReadsWaiting: Set<String> = []
    @ObservationIgnored private var olderReads: Set<String> = []
    @ObservationIgnored private var roomVersions: [String: Int] = [:]
    @ObservationIgnored private var roomStopEpochs: [String: Int] = [:]
    @ObservationIgnored private var taskSnapshots: [String: (cursor: String, records: [SummonJSONValue], tasks: [SummonRoomTask])] = [:]
    @ObservationIgnored private var scheduledRoomID: String?
    @ObservationIgnored private var nodeGeneration = 0
    @ObservationIgnored private var otherComposers: [String: LocalComposer] = [:]
    @ObservationIgnored private var connectionGeneration = 0
    @ObservationIgnored private var pushGeneration: Int?
    @ObservationIgnored private var historyEpoch: String?
    private var activeRoomID: String?
    @ObservationIgnored private var includeRemoteOnRefresh = false
    @ObservationIgnored private var remoteRefreshTask: Task<Void, Never>?
    @ObservationIgnored private var remotePending: Set<String> = []
    @ObservationIgnored private var refreshAgain = false
    @ObservationIgnored private var foreground = false
    @ObservationIgnored private let defaults = UserDefaults.standard
    @ObservationIgnored private let settingsKey = "SummonNative.connection.v1"
    @ObservationIgnored private var storageDirectory: URL?

    var savedToken: String { SummonKeychain.token(for: settings.storageKey) }
    var userDisplayName: String {
        if let profile = userProfile {
            return profile.trimmedDisplayName ?? "用户"
        }
        let cached = settings.userName.trimmingCharacters(in: .whitespacesAndNewlines)
        return cached.isEmpty || cached == "本地账户" ? "用户" : cached
    }
    var editableDisplayName: String {
        if let profile = userProfile {
            return profile.trimmedDisplayName ?? ""
        }
        let cached = settings.userName.trimmingCharacters(in: .whitespacesAndNewlines)
        return cached == "本地账户" ? "" : cached
    }
    var userAvatarFallbackName: String {
        userProfile?.trimmedDisplayName
            ?? settings.hubUsername?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            ?? settings.userName
    }
    var hasOwnerIdentity: Bool {
        settings.hubUsername != nil || userProfile?.trimmedDisplayName != nil
    }
    var onlineNodes: [SummonHubNode] { hubNodes.filter(\.online) }
    var offlineNodes: [SummonHubNode] { hubNodes.filter { !$0.online } }
    var mixedGroupRooms: [(nodeID: String, nodeName: String, room: SummonRoom)] {
        var result: [(String, String, SummonRoom)] = []
        for node in onlineNodes {
            if let filter = filterNodeID, filter != node.id { continue }
            let list = node.id == activeNodeID ? rooms : (remoteNodeRooms[node.id] ?? [])
            for room in list where room.isGroup {
                result.append((node.id, node.name, room))
            }
        }
        return result
    }
    func nodeName(for id: String?) -> String? {
        guard let id else { return nil }
        return hubNodes.first { $0.id == id }?.name
    }
    func anyBot(id: String) -> SummonBot? {
        if let local = bots.first(where: { $0.id == id }) { return local }
        for list in remoteNodeBots.values {
            if let found = list.first(where: { $0.id == id }) { return found }
        }
        return nil
    }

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

    func start() async {
        guard client != nil, !foreground else { return }
        foreground = true
        let connection = connectionGeneration
        startStream()
        startRecovery()
        await refresh()
        guard foreground, connection == connectionGeneration else { return }
        startPresenceLoop()
    }

    func reconnect() async { await start() }

    func disconnect() {
        let outgoingClient = client
        let devID = presenceDeviceID()
        defaults.set(Date().timeIntervalSince1970, forKey: "SummonNative.presenceHiddenAt.v1")
        if let outgoingClient, protocolReady {
            Task.detached {
                _ = try? await outgoingClient.request(
                    SummonJSONValue.self,
                    path: "/api/presence/transition",
                    method: "POST",
                    body: .object([
                        "type": .string("hidden"),
                        "device_id": .string(devID),
                        "active_room_id": .null,
                    ])
                )
            }
        }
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

    func loginHub(baseURL: String, username: String, password: String) async throws {
        let url = try SummonAPIClient.normalizedURL(baseURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? SummonAPIClient.defaultHubURL : baseURL)
        let authClient = SummonAPIClient(baseURL: url, token: "")
        let result = try await authClient.hubLogin(username: username.trimmingCharacters(in: .whitespacesAndNewlines), password: password)
        try await finishHubAuth(url: url, result: result)
    }

    func registerHub(baseURL: String, inviteCode: String, username: String, password: String, displayName: String?) async throws {
        let url = try SummonAPIClient.normalizedURL(baseURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? SummonAPIClient.defaultHubURL : baseURL)
        let authClient = SummonAPIClient(baseURL: url, token: "")
        let result = try await authClient.hubRegister(
            inviteCode: inviteCode.trimmingCharacters(in: .whitespacesAndNewlines),
            username: username.trimmingCharacters(in: .whitespacesAndNewlines),
            password: password,
            displayName: displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        try await finishHubAuth(url: url, result: result)
    }

    private func finishHubAuth(url: URL, result: SummonHubAuthResponse) async throws {
        guard let token = result.token else { throw SummonAPIError.invalidResponse }
        let endpoint = url.absoluteString
        if endpoint == settings.baseURL, result.user.username == settings.hubUsername {
            try SummonKeychain.save(token: token, for: settings.storageKey)
            disconnect()
            client = SummonAPIClient(baseURL: url, token: token, nodeID: activeNodeID)
            await start()
            return
        }
        let next = SummonConnectionSettings(baseURL: endpoint,
            userName: result.user.displayName?.nilIfEmpty ?? result.user.username,
            hubUsername: result.user.username,
            localStorageID: endpoint == settings.baseURL ? settings.localStorageID : nil)
        try SummonKeychain.save(token: token, for: next.storageKey)
        SummonPush.shared.changeServer()
        disconnect()
        clearServerState()
        otherComposers.removeAll()
        hubNodes = []
        remoteNodeRooms = [:]
        remoteNodeBots = [:]
        activeNodeID = nil
        filterNodeID = nil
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
        SummonPush.shared.changeServer()
        disconnect()
        clearServerState()
        otherComposers.removeAll()
        hubNodes = []
        remoteNodeRooms = [:]
        remoteNodeBots = [:]
        activeNodeID = nil
        filterNodeID = nil
        if !settings.baseURL.isEmpty {
            try? SummonKeychain.save(token: "", for: settings.storageKey)
        }
        settings = SummonConnectionSettings(baseURL: "", userName: settings.userName, hubUsername: nil, activeNodeID: nil)
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
        client = nil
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
            bots = remoteNodeBots[id] ?? []
            if let composer = otherComposers.removeValue(forKey: id) { loadComposer(composer) }
        }
        protocolReady = false
        protocolNotice = nil
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
        persistNow()
    }

    func openPushRoom(_ id: String, nodeID: String?) async throws -> Bool {
        if let nodeID, nodeID != activeNodeID {
            guard onlineNodes.contains(where: { $0.id == nodeID }) else { return false }
            await switchNode(nodeID)
        }
        guard (nodeID == nil || nodeID == activeNodeID), protocolReady, let client else { return false }
        if room(id: id) != nil { return true }
        let connection = connectionGeneration, node = nodeGeneration
        let snapshot: SummonRoomSnapshot
        do { snapshot = try await client.request(SummonRoomSnapshot.self, path: Self.roomPath(id) + "?limit=1") }
        catch {
            guard connection == connectionGeneration, node == nodeGeneration else { return false }
            throw error
        }
        guard connection == connectionGeneration, node == nodeGeneration else { return false }
        if room(id: id) == nil { rooms.append(snapshot.room) }
        return true
    }

    private func applyUserProfile(_ profile: SummonUserProfile) {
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
    func fetchUserProfile() async throws -> SummonUserProfile {
        let profile = try await business(SummonUserProfile.self, "/api/user-profile", "GET", nil)
        applyUserProfile(profile)
        return profile
    }

    @discardableResult
    func updateUserDisplayName(_ name: String) async throws -> SummonUserProfile {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if let client {
            _ = try? await client.request(SummonJSONValue.self, path: "/hub/auth/profile", method: "PUT", body: .object(["displayName": .string(trimmed)]))
        }
        let profile = try await business(
            SummonUserProfile.self,
            "/api/user-profile",
            "PUT",
            .object(["displayName": .string(trimmed)])
        )
        applyUserProfile(profile)
        return profile
    }

    @discardableResult
    func uploadUserAvatar(dataUrl: String) async throws -> SummonUserProfile {
        do {
            if let client {
                _ = try? await client.request(SummonJSONValue.self, path: "/hub/auth/avatar", method: "PUT", body: .object(["dataUrl": .string(dataUrl)]))
            }
            let profile = try await business(
                SummonUserProfile.self,
                "/api/user-profile/avatar",
                "PUT",
                .object(["dataUrl": .string(dataUrl)])
            )
            applyUserProfile(profile)
            if let path = profile.normalizedAvatarPath {
                _ = await loadUserAvatarImage(for: path)
            }
            return profile
        } catch SummonAPIError.http(413, _, _) {
            throw SummonAPIError.http(413, "头像不能超过 1 MB，换一张试试")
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

    func avatarCacheKey(for path: String) -> String {
        "\(settings.baseURL)|\(activeNodeID ?? "")|\(path)"
    }

    func cachedUserAvatarImage(for path: String?) -> UIImage? {
        guard let path, !path.isEmpty else { return nil }
        return userAvatarImages[avatarCacheKey(for: path)]
    }

    func loadUserAvatarImage(for path: String?) async -> UIImage? {
        guard let path, !path.isEmpty, protocolReady, let client else { return nil }
        let key = avatarCacheKey(for: path)
        if let cached = userAvatarImages[key] { return cached }
        let connection = connectionGeneration
        let requestNodeID = activeNodeID
        let task: Task<UIImage?, Never>
        if let existing = avatarFetchTasks[key] {
            task = existing
        } else {
            let created = Task<UIImage?, Never> { [weak self] in
                let image: UIImage?
                do {
                    let bytes = try await client.data(path: path)
                    image = await Task.detached(priority: .userInitiated) {
                        UIImage(data: bytes)
                    }.value
                } catch {
                    image = nil
                }
                guard let self else { return image }
                if !Task.isCancelled {
                    if let image {
                        if self.userAvatarImages.count >= 8 { self.userAvatarImages.removeAll() }
                        self.userAvatarImages[key] = image
                    }
                    self.avatarFetchTasks.removeValue(forKey: key)
                }
                return image
            }
            avatarFetchTasks[key] = created
            task = created
        }
        let image = await task.value
        guard connection == connectionGeneration, requestNodeID == activeNodeID else { return nil }
        return image
    }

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
            hubNodes = nodes
            let online = nodes.filter(\.online)
            if pushGeneration != connection {
                pushGeneration = connection
                Task { await SummonPush.shared.connect(client) }
            }
            guard !online.isEmpty else {
                activateNode(nil, using: client)
                node = nodeGeneration
                rooms = []
                archivedRooms = []
                bots = []
                remoteNodeRooms = [:]
                remoteNodeBots = [:]
                protocolReady = false
                protocolNotice = "当前没有在线电脑。请在任意电脑启动 Summon Bot 并登录同一账号。"
                errorMessage = nil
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
            let newerRooms = (rooms + archivedRooms).filter { requestedVersions[$0.id] != roomVersions[$0.id] }
            bots = state.bots
            let previousRoomTasks = roomTasks
            rooms = state.rooms
            archivedRooms = state.archivedRooms ?? []
            for newer in newerRooms where room(id: newer.id) != nil { upsertRoom(newer) }
            for idx in rooms.indices {
                let rid = rooms[idx].id
                if let ws = rooms[idx].work_state {
                    let incoming = ws.stop_epoch ?? 0
                    let known = roomStopEpochs[rid] ?? 0
                    if incoming >= known {
                        if incoming > known { taskSnapshots[rid] = nil }
                        roomStopEpochs[rid] = incoming
                        roomWorkStates[rid] = ws
                        if let wsTasks = ws.tasks {
                            rooms[idx].tasks = wsTasks
                        } else if incoming == known, rid == activeRoomID, taskSnapshots[rid] != nil, let keptTasks = previousRoomTasks[rid] {
                            rooms[idx].tasks = keptTasks
                        }
                    } else if let kept = roomWorkStates[rid] {
                        rooms[idx].work_state = kept
                        rooms[idx].tasks = kept.tasks ?? previousRoomTasks[rid] ?? rooms[idx].tasks
                    }
                }
            }
            for idx in archivedRooms.indices {
                let rid = archivedRooms[idx].id
                if let ws = archivedRooms[idx].work_state {
                    let incoming = ws.stop_epoch ?? 0
                    let known = roomStopEpochs[rid] ?? 0
                    if incoming >= known {
                        if incoming > known { taskSnapshots[rid] = nil }
                        roomStopEpochs[rid] = incoming
                        roomWorkStates[rid] = ws
                        if let wsTasks = ws.tasks {
                            archivedRooms[idx].tasks = wsTasks
                        } else if incoming == known, rid == activeRoomID, taskSnapshots[rid] != nil, let keptTasks = previousRoomTasks[rid] {
                            archivedRooms[idx].tasks = keptTasks
                        }
                    } else if let kept = roomWorkStates[rid] {
                        archivedRooms[idx].work_state = kept
                        archivedRooms[idx].tasks = kept.tasks ?? previousRoomTasks[rid] ?? archivedRooms[idx].tasks
                    }
                }
            }
            roomTasks = Dictionary(uniqueKeysWithValues: (rooms + archivedRooms).compactMap { r in
                let list = roomWorkStates[r.id]?.tasks ?? r.tasks ?? []
                guard !list.isEmpty else { return nil }
                return (r.id, list)
            })
            if let model = state.modelSettings { modelSummary = model }
            if let summary = state.fieldSummary { fieldSummary = summary }
            openIdeas = state.openIdeas ?? []
            if let proactive = state.proactiveSettings { proactiveSettings = proactive }
            if let profile = state.userProfile {
                applyUserProfile(profile)
            } else if userProfile == nil {
                let fetched = try? await activeClient.request(SummonUserProfile.self, path: "/api/user-profile")
                guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
                if let fetched { applyUserProfile(fetched) }
            }
            if let aid = activeNodeID {
                remoteNodeRooms[aid] = state.rooms
                remoteNodeBots[aid] = state.bots
            }
            errorMessage = nil
            lastSyncAt = Date()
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

    private func acceptStartup(_ startup: SummonBootstrap) {
        protocolReady = startup.ready
        protocolNotice = startup.notice
        needsClientUpdate = startup.protocolVersion > SummonAPIClient.protocolVersion
    }

    private func startupError(_ error: Error) -> Error {
        if case SummonAPIError.http(404, _, nil) = error {
            return SummonAPIError.protocolUnavailable("正在等待服务支持当前协议。草稿和待确认的发送已保留。")
        }
        if case SummonAPIError.http(503, _, "updating") = error {
            return SummonAPIError.protocolUnavailable("服务正在更新。草稿和待确认的发送已保留。")
        }
        return error
    }

    private func handle(_ error: Error) {
        if case SummonAPIError.http(426, _, _) = error {
            protocolReady = false
            isConnected = false
            protocolNotice = "正在重新检查服务协议。"
            scheduleRefresh()
        } else if case SummonAPIError.http(503, _, "updating") = error {
            protocolNotice = "服务正在更新。草稿和待确认的发送已保留。"
        } else { errorMessage = error.localizedDescription }
    }

    func selectRoom(_ id: String) async {
        ensureRoomActive(id)
        await loadRoom(id)
    }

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

    private static let workingExecutionStatuses: Set<String> = [
        "opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"
    ]

    func workingBotIDsForRoom(_ id: String) -> Set<String> {
        guard room(id: id)?.isArchived == false else { return [] }
        var ids = Set<String>()
        for activity in activitiesForRoom(id) where activity.isWorking {
            if bot(id: activity.bot_id)?.isPaused != true {
                ids.insert(activity.bot_id)
            }
        }
        let execs = workStateForRoom(id)?.live_executions ?? activeExecutionsForRoom(id)
        for exec in execs where Self.workingExecutionStatuses.contains(exec["status"].stringValue) {
            if let botID = exec["execution_actor"]["id"].string ?? exec["bot_id"].string,
               !botID.isEmpty,
               bot(id: botID)?.isPaused != true {
                ids.insert(botID)
            }
        }
        if let opt = optimisticWorkForRoom(id), bot(id: opt.botID)?.isPaused != true {
            ids.insert(opt.botID)
        }
        return ids
    }

    func isBotWorking(_ botID: String, in roomID: String) -> Bool {
        guard room(id: roomID)?.isArchived == false else { return false }
        guard bot(id: botID)?.isPaused != true else { return false }
        if let opt = optimisticWorkForRoom(roomID), opt.botID == botID { return true }
        if activitiesForRoom(roomID).contains(where: { $0.bot_id == botID && $0.isWorking }) { return true }
        let execs = workStateForRoom(roomID)?.live_executions ?? activeExecutionsForRoom(roomID)
        return execs.contains(where: { exec in
            Self.workingExecutionStatuses.contains(exec["status"].stringValue)
                && (exec["execution_actor"]["id"].string ?? exec["bot_id"].string) == botID
        })
    }

    func isBotWorking(_ botID: String) -> Bool {
        guard let target = bot(id: botID), !target.isPaused else { return false }
        if target.activity == "working" { return true }
        for r in rooms where !r.isArchived {
            if isBotWorking(botID, in: r.id) { return true }
        }
        return false
    }

    func botMotion(for botID: String, in roomID: String? = nil) -> String {
        guard let target = bot(id: botID) else { return "idle" }
        if target.isPaused { return "asleep" }
        if let roomID {
            if isBotWorking(botID, in: roomID) { return "work" }
        } else if isBotWorking(botID) {
            return "work"
        }
        if target.activity == "error" { return "failed" }
        return "idle"
    }

    func messagesForRoom(_ id: String, includePending: Bool = true) -> [SummonMessage] {
        let remote = messageHistory[id] ?? []
        let confirmed = Set(remote.filter(\.isOwn).compactMap(\.clientId))
        return remote + pendingMessages.filter { $0.roomID == id && (includePending || $0.status == "sent") && !confirmed.contains($0.clientID) }.map(\.message)
    }

    func bot(id: String) -> SummonBot? { bots.first { $0.id == id } }
    func room(id: String) -> SummonRoom? { rooms.first { $0.id == id } ?? archivedRooms.first { $0.id == id } }
    func name(for message: SummonMessage) -> String {
        if message.isOwn { return userDisplayName }
        if let name = message.senderName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty { return name }
        return anyBot(id: message.senderId)?.name ?? name(for: message.senderId)
    }
    func name(for id: String) -> String {
        switch id {
        case "user": userDisplayName
        case "system", "platform": "Summon 平台"
        default: bot(id: id)?.name ?? id
        }
    }

    func label(_ ref: SummonReference) -> String {
        switch ref.kind {
        case "bot", "user": name(for: ref.id)
        case "room": room(id: ref.id)?.name ?? ref.id
        case "event": "消息 · \(ref.id)"
        case "file": "资料 · \(ref.id)"
        case "workspace_file": "工作区 · \((ref.filePath as NSString?)?.lastPathComponent ?? ref.filePath ?? ref.id)"
        case "session": "执行会话 · \(ref.id)"
        case "conversation": "内部对话 · \(ref.id)"
        default: ref.id
        }
    }

    func activitiesForRoom(_ id: String) -> [SummonRoomActivity] { room(id: id)?.activities ?? roomActivities[id] ?? [] }
    func workStateForRoom(_ id: String) -> SummonRoomWorkState? { roomWorkStates[id] ?? room(id: id)?.work_state }
    func tasksForRoom(_ id: String) -> [SummonRoomTask] {
        let list = workStateForRoom(id)?.tasks ?? roomTasks[id] ?? room(id: id)?.tasks ?? []
        return list.filter { $0.status != "cancelled" }
    }

    private func decodeWorkState(from value: SummonJSONValue) -> SummonRoomWorkState? {
        guard case .object = value, let data = try? JSONEncoder().encode(value) else { return nil }
        return try? JSONDecoder().decode(SummonRoomWorkState.self, from: data)
    }

    private func applyWorkState(_ workState: SummonRoomWorkState, for roomID: String) {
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
        if let idx = archivedRooms.firstIndex(where: { $0.id == roomID }) {
            archivedRooms[idx].work_state = workState
            if let tasks = workState.tasks { archivedRooms[idx].tasks = tasks }
        }
    }
    func fetchVault() async throws -> (protection: SummonVaultProtection?, items: [SummonVaultItem]) {
        struct Response: Decodable, Sendable {
            let protection: SummonVaultProtection?
            let items: [SummonVaultItem]
        }
        let res = try await business(Response.self, "/api/vault", "GET", nil)
        return (res.protection, res.items)
    }
    func fetchVaultItems() async throws -> [SummonVaultItem] {
        try await fetchVault().items
    }
    func revealVaultField(id: String, key: String) async throws -> String {
        struct Response: Decodable, Sendable { let value: String }
        let path = "/api/vault/\(SummonAPIClient.component(id))/reveal"
        return try await business(Response.self, path, "POST", .object(["key": .string(key)])).value
    }
    func saveVaultItem(id: String?, name: String, category: String, note: String, fields: [SummonVaultField], allowedHosts: [String]? = nil, baseUrl: String? = nil) async throws -> SummonVaultItem {
        struct Response: Decodable, Sendable { let item: SummonVaultItem }
        let fieldValues: [SummonJSONValue] = fields.map { f in
            var obj: [String: SummonJSONValue] = [
                "key": .string(f.key),
                "label": .string(f.displayLabel),
                "secret": .bool(f.isSecret),
            ]
            if f.keep_existing == true {
                obj["keep_existing"] = .bool(true)
            } else {
                obj["value"] = .string(f.value ?? "")
            }
            if let orig = f.original_key, !orig.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                obj["original_key"] = .string(orig.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            if let env = f.env_name, !env.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                obj["env_name"] = .string(env.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            return .object(obj)
        }
        var payload: [String: SummonJSONValue] = [
            "name": .string(name),
            "category": .string(category),
            "note": .string(note),
            "fields": .array(fieldValues),
        ]
        if let id, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["id"] = .string(id.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        if allowedHosts != nil || baseUrl != nil {
            let cleaned = (allowedHosts ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            let trimmedBase = (baseUrl ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            var policyObj: [String: SummonJSONValue] = [:]
            if !cleaned.isEmpty { policyObj["allowed_hosts"] = .array(cleaned.map(SummonJSONValue.string)) }
            if !trimmedBase.isEmpty { policyObj["base_url"] = .string(trimmedBase) }
            payload["http_policy"] = policyObj.isEmpty ? .null : .object(policyObj)
        }
        return try await business(Response.self, "/api/vault", "POST", .object(payload)).item
    }
    func deleteVaultItem(_ id: String) async throws {
        _ = try await request(path: "/api/vault/\(SummonAPIClient.component(id))", method: "DELETE", body: nil)
    }
    func resumeRoomTask(_ roomID: String, taskID: String, goalRevision: Int? = nil, revision: Int? = nil) async throws {
        var payload: [String: SummonJSONValue] = ["action": .string("resume")]
        if let goalRevision { payload["goal_revision"] = .number(Double(goalRevision)) }
        if let revision { payload["revision"] = .number(Double(revision)) }
        let res = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(payload))
        if let ws = decodeWorkState(from: res["work_state"]) { applyWorkState(ws, for: roomID) }
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func stopRoomTask(_ roomID: String, taskID: String, pauseWakeups: Bool = true) async throws {
        let res = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(["action": .string("cancel"), "pause_wakeups": .bool(pauseWakeups)]))
        if let ws = decodeWorkState(from: res["work_state"]) { applyWorkState(ws, for: roomID) }
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func approveRoomGate(_ roomID: String, taskID: String, gateID: String? = nil, goalRevision: Int? = nil, revision: Int? = nil, stageID: String? = nil) async throws {
        var payload: [String: SummonJSONValue] = ["action": .string("approve_gate")]
        if let gateID, !gateID.isEmpty { payload["gate_id"] = .string(gateID) }
        if let goalRevision { payload["goal_revision"] = .number(Double(goalRevision)) }
        if let revision { payload["revision"] = .number(Double(revision)) }
        if let stageID, !stageID.isEmpty { payload["stage_id"] = .string(stageID) }
        let res = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(payload))
        if let ws = decodeWorkState(from: res["work_state"]) { applyWorkState(ws, for: roomID) }
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func actOnMandate(_ mandateID: String, action: String, version: Int? = nil) async throws {
        var payload: [String: SummonJSONValue] = [:]
        if let version { payload["version"] = .number(Double(version)) }
        _ = try await request(path: "/api/mandates/\(SummonAPIClient.component(mandateID))/\(SummonAPIClient.component(action))", method: "POST", body: .object(payload))
        scheduleRefresh()
    }
    func pauseRoomWakeup(_ roomID: String, wakeup: SummonRoomWorkWakeup) async throws {
        _ = try await request(path: "/api/wakeups", method: "POST", body: .object([
            "bot": .string(wakeup.bot_id),
            "id": .string(wakeup.id),
            "revision": .number(Double(wakeup.revision ?? 1)),
            "enabled": .bool(false),
        ]))
        if var ws = roomWorkStates[roomID] {
            ws.active_wakeups = (ws.active_wakeups ?? []).filter { $0.id != wakeup.id }
            roomWorkStates[roomID] = ws
            if let idx = rooms.firstIndex(where: { $0.id == roomID }) { rooms[idx].work_state = ws }
        }
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func dismissTaskAlert(_ roomID: String, taskID: String) async throws {
        _ = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(["action": .string("dismiss_alert")]))
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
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
    func clearRoomTask(_ roomID: String, taskID: String) async throws {
        let wasWaiting = (roomTasks[roomID] ?? []).first(where: { $0.id == taskID })?.isWaiting == true
        _ = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(["action": .string("clear")]))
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
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func fetchRoomWebhooks(_ roomID: String) async throws -> [SummonRoomWebhook] {
        struct Response: Decodable, Sendable { let items: [SummonRoomWebhook] }
        return try await business(Response.self, Self.roomPath(roomID) + "/webhooks", "GET", nil).items
    }
    func createRoomWebhook(_ roomID: String, name: String, mode: String, botID: String?, pushApns: Bool, instructions: String) async throws -> SummonJSONValue {
        var payload: [String: SummonJSONValue] = [
            "name": .string(name),
            "mode": .string(mode),
            "push_apns": .bool(pushApns),
            "instructions": .string(instructions),
        ]
        if let botID, !botID.isEmpty { payload["bot_id"] = .string(botID) }
        return try await request(path: Self.roomPath(roomID) + "/webhooks", method: "POST", body: .object(payload))
    }
    func updateRoomWebhook(
        _ roomID: String,
        webhookID: String,
        name: String? = nil,
        mode: String? = nil,
        botID: String? = nil,
        includeBotID: Bool = false,
        pushApns: Bool? = nil,
        enabled: Bool? = nil,
        instructions: String? = nil,
        rotate: Bool = false
    ) async throws -> SummonJSONValue {
        var payload: [String: SummonJSONValue] = [:]
        if let name { payload["name"] = .string(name) }
        if let mode { payload["mode"] = .string(mode) }
        if includeBotID {
            payload["bot_id"] = (botID?.isEmpty == false) ? .string(botID!) : .null
        }
        if let pushApns { payload["push_apns"] = .bool(pushApns) }
        if let enabled { payload["enabled"] = .bool(enabled) }
        if let instructions { payload["instructions"] = .string(instructions) }
        if rotate { payload["rotate"] = .bool(true) }
        return try await request(path: Self.roomPath(roomID) + "/webhooks/\(SummonAPIClient.component(webhookID))", method: "PATCH", body: .object(payload))
    }
    func toggleRoomWebhook(_ roomID: String, webhookID: String, enabled: Bool) async throws {
        _ = try await updateRoomWebhook(roomID, webhookID: webhookID, enabled: enabled)
    }
    func testRoomWebhook(_ roomID: String, webhookID: String) async throws -> SummonJSONValue {
        try await request(path: Self.roomPath(roomID) + "/webhooks/\(SummonAPIClient.component(webhookID))/test", method: "POST", body: .object([:]))
    }
    func fetchRoomWebhookLogs(_ roomID: String, webhookID: String, limit: Int = 20) async throws -> [SummonWebhookLog] {
        struct Response: Decodable, Sendable { let items: [SummonWebhookLog] }
        return try await business(Response.self, Self.roomPath(roomID) + "/webhooks/\(SummonAPIClient.component(webhookID))/logs?limit=\(limit)", "GET", nil).items
    }
    func deleteRoomWebhook(_ roomID: String, webhookID: String) async throws {
        _ = try await request(path: Self.roomPath(roomID) + "/webhooks/\(SummonAPIClient.component(webhookID))", method: "DELETE")
    }
    func optimisticWorkForRoom(_ id: String) -> SummonOptimisticWork? {
        guard let work = optimisticRoomWork[id] else { return nil }
        if Date().timeIntervalSince(work.startedAt) > 12 { return nil }
        return work
    }
    func executionsForRoom(_ id: String) -> [SummonJSONValue] { roomExecutions[id] ?? [] }
    func activeExecutionsForRoom(_ id: String) -> [SummonJSONValue] {
        let live: Set<String> = ["opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"]
        return (roomExecutions[id] ?? []).filter { live.contains($0["status"].stringValue) }
    }
    func suspendedRunsForRoom(_ roomID: String) -> [SummonJSONValue] {
        roomSuspendedRuns[roomID] ?? []
    }
    func retrySuspendedRun(conversationID: String, runID: String?) async throws {
        var payload: [String: SummonJSONValue] = [
            "target": .object(["kind": .string("conversation"), "id": .string(conversationID)])
        ]
        if let runID, !runID.isEmpty { payload["run_id"] = .string(runID) }
        _ = try await request(path: "/api/executions/retry", method: "POST", body: .object(payload))
        scheduleRefresh()
    }
    func dismissSuspendedRun(roomID: String, botID: String?, runID: String?) async throws {
        var payload: [String: SummonJSONValue] = [:]
        if let runID, !runID.isEmpty { payload["run_id"] = .string(runID) }
        if let botID, !botID.isEmpty { payload["bot_id"] = .string(botID) }
        _ = try await request(path: Self.roomPath(roomID) + "/suspended/dismiss", method: "POST", body: .object(payload))
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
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
    func pendingMessage(for message: SummonMessage) -> SummonPendingMessage? {
        pendingMessages.first { $0.clientID == message.clientId && $0.roomID == message.roomId }
    }

    func canLoadOlder(_ id: String) -> Bool { cursors[id] != nil }

    private func resetRoomHistory(to epoch: String?) {
        historyEpoch = epoch
        messageHistory = [:]; deliveries = [:]; messageSummaries = [:]; cursors = [:]
        roomActivities = [:]; roomSuspendedRuns = [:]; roomMessageStates = [:]; roomExecutions = [:]; roomTasks = [:]; roomWorkStates = [:]
        roomVersions = [:]; roomStopEpochs = [:]; taskSnapshots = [:]
    }

    func loadRoom(_ id: String, older: Bool = false) async {
        guard protocolReady, let client else { return }
        if older {
            guard olderReads.insert(id).inserted else { return }
        } else if !roomReads.insert(id).inserted {
            latestReadsWaiting.insert(id)
            return
        }
        let connection = connectionGeneration, node = nodeGeneration, requestedEpoch = historyEpoch
        defer {
            if connection == connectionGeneration, node == nodeGeneration {
                if older { olderReads.remove(id) }
                else {
                    roomReads.remove(id)
                    if latestReadsWaiting.remove(id) != nil, activeRoomID == id { scheduleActiveRoomRefresh(id, delayMs: 0) }
                }
            }
        }
        let cursor = older ? cursors[id] : nil
        if older && cursor == nil { return }
        let previousTasks = taskSnapshots[id]
        let suffix = cursor.map { "?taskSync=1&cursor=\(SummonAPIClient.component($0))" }
            ?? ("?active=1&taskSync=1" + (previousTasks.map { "&sinceTask=" + SummonAPIClient.component($0.cursor) } ?? ""))
        do {
            let snapshot = try await client.request(SummonRoomSnapshot.self, path: Self.roomPath(id) + "/messages" + suffix)
            guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
            guard snapshot.room.id == id, room(id: id) != nil || activeRoomID == id else { return }
            if older && (cursor != cursors[id] || requestedEpoch != historyEpoch) { return }
            if snapshot.historyEpoch != historyEpoch {
                guard requestedEpoch == historyEpoch, !older else { return }
                resetRoomHistory(to: snapshot.historyEpoch)
                scheduleRefresh()
            }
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
            if !older {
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
                    do {
                        if let wsTasks = snapshot.work_state?.tasks {
                            nextTasks = wsTasks
                            if let full = snapshot.tasks, let cursor = snapshot.taskCursor {
                                taskSnapshots[id] = (cursor, full, nextTasks)
                            }
                        } else if let full = snapshot.tasks {
                            nextTasks = try JSONDecoder().decode([SummonRoomTask].self, from: JSONEncoder().encode(full))
                            taskSnapshots[id] = snapshot.taskCursor.map { ($0, full, nextTasks) }
                        } else if let previousTasks, let patches = snapshot.taskPatches, let cursor = snapshot.taskCursor {
                            if patches.isEmpty {
                                nextTasks = previousTasks.tasks
                                taskSnapshots[id] = (cursor, previousTasks.records, nextTasks)
                            } else {
                                let records = try patches.reduce(previousTasks.records) { try $1.apply(to: $0) }
                                nextTasks = try JSONDecoder().decode([SummonRoomTask].self, from: JSONEncoder().encode(records))
                                taskSnapshots[id] = (cursor, records, nextTasks)
                            }
                        }
                    } catch {
                        taskSnapshots[id] = nil
                        if previousTasks != nil { latestReadsWaiting.insert(id) }
                    }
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
            let confirmed = Set(snapshot.messages.filter(\.isOwn).compactMap(\.clientId))
            let staged = pendingMessages.filter { $0.roomID == id && confirmed.contains($0.clientID) }.flatMap(\.attachments)
            pendingMessages.removeAll { $0.roomID == id && confirmed.contains($0.clientID) }
            if !staged.isEmpty, persistComposer() { staged.forEach(discardStagedAttachment) }
            schedulePersistence()
            lastSyncAt = Date()
        } catch {
            if connection == connectionGeneration, node == nodeGeneration, id == activeRoomID, !Task.isCancelled { handle(error) }
        }
    }

    private func preferredWorkingBotID(in roomID: String, deliveries: [SummonDelivery], mentions: [String]) -> String? {
        for delivery in deliveries {
            if let bot = bot(id: delivery.bot_id), !bot.isPaused { return bot.id }
        }
        guard let room = room(id: roomID) else { return nil }
        for mention in mentions where room.members.contains(mention) {
            if let bot = bot(id: mention), !bot.isPaused { return bot.id }
        }
        if let leadID = room.lead_bot_id, let lead = bot(id: leadID), !lead.isPaused { return lead.id }
        let memberBots = room.members.compactMap { bot(id: $0) }.filter { !$0.isPaused }
        if let primary = memberBots.first(where: { !["eggbot", "tool-onboarding"].contains($0.role_id ?? "") }) {
            return primary.id
        }
        return memberBots.first?.id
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

    nonisolated private static func messageOrder(_ a: SummonMessage, _ b: SummonMessage) -> Bool {
        if a.createdAt == b.createdAt, let first = a.sequence, let second = b.sequence, first != second { return first < second }
        return (a.createdAt ?? "", a.id) < (b.createdAt ?? "", b.id)
    }

    func fetchBot(_ id: String) async throws -> SummonBot {
        try await business(SummonBot.self, "/api/bots/\(SummonAPIClient.component(id))", "GET", nil)
    }

    func createBot(name: String, avatar: SummonAvatar, instructions: String) async throws -> SummonBot {
        let result = try await business(SummonBot.self, "/api/bots", "POST", .object([
            "name": .string(name), "instructions": .string(instructions), "avatar": try Self.json(avatar)
        ]), clientID: Self.newID())
        upsertBot(result)
        return result
    }

    func updateBot(_ bot: SummonBot, changes: [String: SummonJSONValue]) async throws -> SummonBot {
        guard let revision = bot.revision else { throw SummonAPIError.invalidResponse }
        var body = changes
        body["revision"] = .number(Double(revision))
        let result = try await business(SummonBot.self, "/api/bots/\(SummonAPIClient.component(bot.id))", "PATCH",
                                        .object(body), clientID: Self.newID())
        upsertBot(result)
        return result
    }

    func setAvatar(_ avatar: SummonAvatar, bot: SummonBot) async throws -> SummonBot {
        let result = try await business(SummonBot.self, "/api/bots/\(SummonAPIClient.component(bot.id))", "PATCH",
                                        .object(["avatar": try Self.json(avatar)]), clientID: Self.newID())
        upsertBot(result)
        return result
    }

    func createConversationalGroup(text rawText: String, workspaceID: String? = nil) async throws -> SummonRoom {
        let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, protocolReady else { throw SummonAPIError.invalidResponse }
        let room = try await createRoom(name: "", members: [], mode: "group", workspaceID: workspaceID, skipWelcome: true, autoTitle: true)
        await refresh()
        let leadID: String? = {
            if let id = room.lead_bot_id, room.members.contains(id) {
                if let b = bot(id: id), b.isPaused { return nil }
                return id
            }
            return bots.first { $0.role_id == "group-lead" && !$0.isPaused && room.members.contains($0.id) }?.id
        }()
        let mentions = leadID.map { [$0] } ?? []
        let id = Self.newID()
        let message = SummonMessage(
            id: "local-\(id)",
            roomId: room.id,
            senderId: "user",
            content: text,
            mentions: mentions,
            clientId: id,
            createdAt: ISO8601DateFormatter().string(from: Date())
        )
        pendingMessages.append(SummonPendingMessage(clientID: id, message: message, status: "queued"))
        await deliver(id, queryFirst: false)
        return room
    }

    private func createRoom(name: String, members: [String], mode: String, workspaceID: String? = nil, skipWelcome: Bool = false, autoTitle: Bool = false) async throws -> SummonRoom {
        var body: [String: SummonJSONValue] = [
            "members": .array(members.map(SummonJSONValue.string)),
            "mode": .string(mode)
        ]
        if !name.isEmpty { body["title"] = .string(name) }
        if let workspaceID, !workspaceID.isEmpty { body["workspace"] = .string(workspaceID) }
        if skipWelcome { body["skip_welcome"] = .bool(true) }
        if autoTitle { body["auto_title"] = .bool(true) }
        let result = try await business(SummonRoom.self, "/api/rooms", "POST", .object(body), clientID: Self.newID())
        upsertRoom(result)
        return result
    }

    func updateRoom(_ room: SummonRoom, name: String, members: [String], initiativePolicy: String? = nil, roomPresentation: String? = nil) async throws {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        var changes: [String: SummonJSONValue] = [
            "add_members": .array(members.filter { !room.members.contains($0) }.map(SummonJSONValue.string)),
            "remove_members": .array(room.members.filter { $0 != "user" && !members.contains($0) }.map(SummonJSONValue.string))
        ]
        if !title.isEmpty, title != room.name { changes["title"] = .string(title) }
        if let initiativePolicy, initiativePolicy != room.resolvedInitiativePolicy {
            changes["initiative_policy"] = .string(initiativePolicy)
        }
        if let roomPresentation, roomPresentation != room.resolvedRoomPresentation {
            changes["room_presentation"] = .string(roomPresentation)
        }
        try await changeRoom(room, changes)
    }

    private func presenceDeviceID() -> String {
        let key = "SummonNative.presenceDeviceID.v1"
        if let existing = defaults.string(forKey: key), !existing.isEmpty { return existing }
        let created = "ios-\(Self.newID())"
        defaults.set(created, forKey: key)
        return created
    }

    private func startPresenceLoop() {
        presenceTask?.cancel()
        let connection = connectionGeneration
        let hiddenAt = defaults.double(forKey: "SummonNative.presenceHiddenAt.v1")
        let awaySec = hiddenAt > 0 ? Date().timeIntervalSince1970 - hiddenAt : 0
        if awaySec >= 15 * 60 {
            reportPresenceTransition("focus_return", roomID: activeRoomID)
        } else {
            reportPresenceTransition("heartbeat", roomID: activeRoomID)
        }
        presenceTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled, let self, self.foreground, connection == self.connectionGeneration else { return }
                self.reportPresenceTransition("heartbeat", roomID: self.activeRoomID)
            }
        }
    }

    private func recordRoomOpenedPresence(_ roomID: String) {
        if let prevComposing = composingRoomID, prevComposing != roomID {
            composingRoomID = nil
            reportPresenceTransition("heartbeat", roomID: prevComposing, composing: false)
        }
        let key = "SummonNative.roomOpenedAt.v1.\(roomID)"
        let now = Date().timeIntervalSince1970
        let prev = defaults.double(forKey: key)
        defaults.set(now, forKey: key)
        if prev > 0, now - prev >= 12 * 3600 {
            reportPresenceTransition("room_entered", roomID: roomID)
        } else {
            reportPresenceTransition("heartbeat", roomID: roomID)
        }
        // Only flush already-queued offline visibility items on room open; never fabricate displayed status from preloaded messages!
        reportVisibilitySnapshot(roomID: roomID, lastReadSeq: nil, visibleResults: [])
    }

    func reportPresenceTransition(_ type: String, roomID: String? = nil, composing: Bool? = nil) {
        guard let client, protocolReady else { return }
        let devID = presenceDeviceID()
        let activeID = type == "hidden" ? nil : (roomID ?? activeRoomID)
        var body: [String: SummonJSONValue] = [
            "type": .string(type),
            "device_id": .string(devID),
            "active_room_id": activeID.map(SummonJSONValue.string) ?? .null,
        ]
        if let targetRoom = roomID ?? activeID {
            body["room_id"] = .string(targetRoom)
        }
        if let composing {
            body["composing"] = .bool(composing)
        }
        Task {
            _ = try? await client.request(SummonJSONValue.self, path: "/api/presence/transition", method: "POST", body: .object(body))
        }
    }

    func reportComposing(roomID: String, active: Bool) {
        let now = Date().timeIntervalSince1970
        if active {
            if composingRoomID != roomID || now - composingLastSentAt >= 5 {
                composingRoomID = roomID
                composingLastSentAt = now
                reportPresenceTransition("heartbeat", roomID: roomID, composing: true)
            }
        } else if composingRoomID == roomID {
            composingRoomID = nil
            reportPresenceTransition("heartbeat", roomID: roomID, composing: false)
        }
    }

    func noteVisibleDeliveryResult(roomID: String, meta: SummonDeliveryMeta, sequence: Int? = nil) {
        let key = "\(meta.result_id):v\(meta.resolvedRevision)"
        guard !sentVisibilityKeys.contains("\(roomID):\(key)") else { return }
        var entry = visibleResultBuffer[roomID] ?? (lastSeq: nil, items: [:])
        entry.items[key] = meta
        if let sequence, sequence > (entry.lastSeq ?? 0) {
            entry.lastSeq = sequence
        }
        visibleResultBuffer[roomID] = entry
        visibleFlushTask?.cancel()
        visibleFlushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled, let self else { return }
            guard let buffered = self.visibleResultBuffer.removeValue(forKey: roomID) else { return }
            self.reportVisibilitySnapshot(roomID: roomID, lastReadSeq: buffered.lastSeq, visibleResults: Array(buffered.items.values))
        }
    }

    func reportVisibilitySnapshot(roomID: String, lastReadSeq: Int? = nil, visibleResults: [SummonDeliveryMeta] = []) {
        let devID = presenceDeviceID()
        let queueKey = "SummonNative.pendingVisibility.v1.\(roomID)"
        var mergedResults: [String: SummonDeliveryMeta] = [:]
        if let raw = defaults.data(forKey: queueKey),
           let saved = try? JSONDecoder().decode([SummonDeliveryMeta].self, from: raw) {
            for item in saved { mergedResults["\(item.result_id):v\(item.resolvedRevision)"] = item }
        }
        for item in visibleResults { mergedResults["\(item.result_id):v\(item.resolvedRevision)"] = item }
        let batch = Array(mergedResults.values)
        guard !batch.isEmpty || (lastReadSeq ?? 0) > 0 else { return }
        guard let client, protocolReady else {
            if let encoded = try? JSONEncoder().encode(batch) { defaults.set(encoded, forKey: queueKey) }
            return
        }
        // Server accepts up to 64 items per request; only clear the exact chunk actually sent on success!
        let chunk = Array(batch.prefix(64))
        let sentKeys = Set(chunk.map { "\($0.result_id):v\($0.resolvedRevision)" })
        var payload: [String: SummonJSONValue] = [
            "device_id": .string(devID),
            "room_id": .string(roomID),
            "visible_results": .array(chunk.map { item in
                .object([
                    "result_id": .string(item.result_id),
                    "result_revision": .number(Double(item.resolvedRevision)),
                    "room_id": .string(roomID),
                ])
            }),
        ]
        if let lastReadSeq, lastReadSeq > 0 {
            payload["last_read_seq"] = .number(Double(lastReadSeq))
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                _ = try await client.request(SummonJSONValue.self, path: "/api/delivery/visibility", method: "POST", body: .object(payload))
                for k in sentKeys { self.sentVisibilityKeys.insert("\(roomID):\(k)") }
                var latest: [String: SummonDeliveryMeta] = [:]
                if let raw = self.defaults.data(forKey: queueKey),
                   let saved = try? JSONDecoder().decode([SummonDeliveryMeta].self, from: raw) {
                    for item in saved { latest["\(item.result_id):v\(item.resolvedRevision)"] = item }
                }
                for item in batch where !sentKeys.contains("\(item.result_id):v\(item.resolvedRevision)") {
                    latest["\(item.result_id):v\(item.resolvedRevision)"] = item
                }
                for k in sentKeys { latest.removeValue(forKey: k) }
                let remaining = Array(latest.values)
                if remaining.isEmpty {
                    self.defaults.removeObject(forKey: queueKey)
                } else if let encoded = try? JSONEncoder().encode(remaining) {
                    self.defaults.set(encoded, forKey: queueKey)
                }
            } catch {
                if let encoded = try? JSONEncoder().encode(batch) { self.defaults.set(encoded, forKey: queueKey) }
            }
        }
    }

    func loadFieldOverview() async throws -> SummonJSONValue {
        let data = try await request(path: "/api/field/overview")
        fieldOverview = data
        if data["proactive_settings"].object != nil {
            proactiveSettings = data["proactive_settings"]
        }
        fieldSummary = SummonFieldSummary(
            active_tensions: data["tensions"].array?.count ?? 0,
            open_ideas: data["ideas"].array?.count ?? 0
        )
        return data
    }

    func dismissFieldTension(id: String, revision: Int?) async throws {
        var body: [String: SummonJSONValue] = ["reason": .string("用户已取消关注")]
        if let revision { body["revision"] = .number(Double(revision)) }
        _ = try await request(path: "/api/field/tensions/\(SummonAPIClient.component(id))/dismiss", method: "POST", body: .object(body))
        _ = try? await loadFieldOverview()
    }

    func actOnFieldIdea(id: String, action: String) async throws -> String? {
        let res = try await request(
            path: "/api/field/ideas/\(SummonAPIClient.component(id))/action",
            method: "POST",
            body: .object(["action": .string(action)])
        )
        openIdeas.removeAll { $0["id"].string == id }
        fieldSummary = SummonFieldSummary(
            active_tensions: fieldSummary.active_tensions,
            open_ideas: openIdeas.count
        )
        _ = try? await loadFieldOverview()
        scheduleRefresh()
        return res["dispatched_room_id"].string
    }

    func sendCrossRoomReply(roomID: String, text: String, replyTo: String? = nil, taskID: String? = nil, senderID: String? = nil) async throws {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        var body: [String: SummonJSONValue] = [
            "text": .string(clean),
            "clientId": .string(Self.newID()),
        ]
        if let replyTo, !replyTo.isEmpty {
            body["reply_to"] = .object(["kind": .string("event"), "id": .string(replyTo)])
        }
        if let taskID, !taskID.isEmpty {
            body["task_id"] = .string(taskID)
        }
        if let senderID, !senderID.isEmpty, senderID != "user", senderID != "system",
           room(id: roomID)?.members.contains(senderID) == true {
            body["mentions"] = .array([.string(senderID)])
        }
        _ = try await request(path: Self.roomPath(roomID) + "/messages", method: "POST", body: .object(body))
        if let idx = rooms.firstIndex(where: { $0.id == roomID }) {
            let remaining = (rooms[idx].pending_prompts ?? []).filter { p in
                if let replyTo, p.message_id == replyTo { return false }
                if let taskID, p.task_id == taskID { return false }
                return p.kind != "reply"
            }
            rooms[idx].pending_prompts = remaining.isEmpty ? nil : remaining
            rooms[idx].pending_prompt = remaining.first
        }
        scheduleRefresh()
    }

    func updateProactiveSettings(_ patch: [String: SummonJSONValue]) async throws {
        let saved = try await request(path: "/api/proactive-settings", method: "PUT", body: .object(patch))
        proactiveSettings = saved
        _ = try? await loadFieldOverview()
    }

    func loadSummonDetail() async throws -> SummonJSONValue {
        let data = try await request(path: "/api/summon/detail")
        summonDetail = data
        if data["proactive_settings"].object != nil {
            proactiveSettings = data["proactive_settings"]
        }
        return data
    }

    func actOnMessageCard(messageID: String, action: String) async throws -> String? {
        let res = try await request(
            path: "/api/messages/\(SummonAPIClient.component(messageID))/card-action",
            method: "POST",
            body: .object(["action": .string(action)])
        )
        if let activeID = activeRoomID {
            await loadRoom(activeID)
        }
        _ = try? await loadSummonDetail()
        return res["dispatched_room_id"].string
    }

    func removeSurfacePreference(_ rule: String) async throws {
        _ = try await request(
            path: "/api/summon/preferences/remove",
            method: "POST",
            body: .object(["rule": .string(rule)])
        )
        _ = try? await loadSummonDetail()
    }

    func leaveRoom(_ room: SummonRoom) async throws {
        try await changeRoom(room, ["remove_members": .array([.string("user")])])
        removeLocalRoom(room.id)
    }

    func archiveRoom(_ room: SummonRoom) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        _ = try await request(path: Self.roomPath(room.id) + "/archive", method: "POST", body: .object(["revision": .number(Double(revision))]))
        await refresh()
    }

    func restoreRoom(_ room: SummonRoom) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        _ = try await request(path: Self.roomPath(room.id) + "/restore", method: "POST", body: .object(["revision": .number(Double(revision))]))
        await refresh()
    }

    func deleteGroup(_ room: SummonRoom) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        _ = try await request(path: Self.roomPath(room.id), method: "DELETE", body: .object(["revision": .number(Double(revision))]))
        removeLocalRoom(room.id)
    }

    private func removeLocalRoom(_ id: String) {
        rooms.removeAll { $0.id == id }
        archivedRooms.removeAll { $0.id == id }
        if activeRoomID == id { activeRoomID = nil }
        if selectedRoomID == id { selectedRoomID = nil }
        schedulePersistence()
    }

    func setPin(_ ref: SummonReference, in room: SummonRoom, remove: Bool) async throws {
        try await changeRoom(room, [remove ? "pin_remove" : "pin_add": .array([ref.json])])
    }

    private func changeRoom(_ room: SummonRoom, _ changes: [String: SummonJSONValue]) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        var body = changes
        body["revision"] = .number(Double(revision))
        upsertRoom(try await business(SummonRoom.self, Self.roomPath(room.id), "PATCH", .object(body), clientID: Self.newID()))
    }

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

    func sendMessage(roomID: String) async {
        guard protocolReady, !sendingRoomIDs.contains(roomID) else { return }
        let text = draft(for: roomID)
        let attachments = draftAttachments[roomID] ?? []
        let refs = draftReferences[roomID] ?? []
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty || !refs.isEmpty else { return }
        guard attachments.count <= 8 else { errorMessage = SummonAPIError.tooManyAttachments.localizedDescription; return }
        let id = Self.newID()
        let roomTargets: [SummonMentionParser.Target] = (room(id: roomID)?.members.compactMap { bot(id: $0) } ?? [])
            .map { SummonMentionParser.Target(id: $0.id, name: $0.name, colorHex: $0.resolvedAvatar.color) }
        var resolvedMentions = SummonMentionParser.extractMentionIDs(from: text, targets: roomTargets)
        for legacyID in draftMentions[roomID] ?? [] where !resolvedMentions.contains(legacyID) {
            resolvedMentions.append(legacyID)
        }
        let message = SummonMessage(id: "local-\(id)", roomId: roomID, senderId: "user", content: text,
            attachments: attachments, references: refs, mentions: resolvedMentions,
            replyTo: draftReplies[roomID], taskId: draftTaskIDs[roomID], clientId: id, createdAt: ISO8601DateFormatter().string(from: Date()))
        pendingMessages.append(SummonPendingMessage(clientID: id, message: message, status: "queued"))
        drafts[roomID] = nil
        draftAttachments[roomID] = nil
        draftMentions[roomID] = nil
        draftReplies[roomID] = nil
        draftReferences[roomID] = nil
        draftTaskIDs[roomID] = nil
        draftTaskTitles[roomID] = nil
        await deliver(id, queryFirst: false)
    }

    func sendPromptResponse(roomID: String, message: SummonMessage, answers: [SummonJSONValue], summaryText: String,
                            skipped: Bool = false, secretDelivery: SummonJSONValue? = nil, originNodeID: String? = nil) async {
        guard secretDelivery != nil || (protocolReady && !sendingRoomIDs.contains(roomID)), skipped || !answers.isEmpty else { return }
        let owner = originNodeID ?? activeNodeID
        let originRooms = owner == activeNodeID ? rooms : (owner.flatMap { remoteNodeRooms[$0] } ?? [])
        let room = originRooms.first(where: { $0.id == roomID })
        let mentions = (message.senderId != "user" && message.senderId != "system" && room?.members.contains(message.senderId) == true)
            ? [message.senderId] : []
        var responseObj: [String: SummonJSONValue] = [
            "prompt_message_id": .string(message.id),
            "answers": .array(answers)
        ]
        if skipped { responseObj["skipped"] = .bool(true) }
        if let secretDelivery { responseObj["secret_delivery"] = secretDelivery }
        let promptResponse: SummonJSONValue = .object(responseObj)
        let id = Self.newID()
        let outgoing = SummonMessage(
            id: "local-\(id)", roomId: roomID, senderId: "user", content: summaryText,
            mentions: mentions, replyTo: message.id, clientId: id,
            createdAt: ISO8601DateFormatter().string(from: Date()),
            promptResponse: promptResponse
        )
        let canSend = owner == activeNodeID && protocolReady && !sendingRoomIDs.contains(roomID)
        let item = SummonPendingMessage(clientID: id, message: outgoing, status: canSend ? "queued" : "failed",
                                        error: canSend ? nil : "回执待发送，可重试。")
        if let owner, owner != activeNodeID {
            let empty = LocalComposer(endpoint: settings.storageKey, nodeID: owner, pendingMessages: [], drafts: [:],
                                      draftAttachments: [:], draftReplies: [:])
            otherComposers[owner, default: empty].pendingMessages.append(item)
            persistComposer()
            return
        }
        pendingMessages.append(item)
        persistComposer()
        await deliver(id, queryFirst: false)
        if let idx = rooms.firstIndex(where: { $0.id == roomID }) {
            let remaining = (rooms[idx].pending_prompts ?? []).filter { $0.message_id != message.id }
            rooms[idx].pending_prompts = remaining.isEmpty ? nil : remaining
            rooms[idx].pending_prompt = remaining.first
        }
        scheduleRefresh()
    }

    func submitSecretPrompt(_ message: SummonMessage, values: [String: String], selections: [String: [String]],
                            saveToVault: Bool, vaultName: String) async throws {
        let origin = try apiClient(), connection = connectionGeneration
        let originIsLocal = hubNodes.contains { $0.id == origin.nodeID && $0.isLocal == true }
        let key = [origin.nodeID, message.id]
        guard let prompt = message.prompt, submittingSecrets.insert(key).inserted else { return }
        defer { if connection == connectionGeneration { submittingSecrets.remove(key) } }
        let target = prompt["secret_target"]
        let kind = target["kind"].string ?? "vault"
        var fields: [String: String] = [:], metadata: [SummonJSONValue] = [], entries: [SummonJSONValue] = []
        var answers: [SummonJSONValue] = []
        var visibleValues: [String] = []
        for q in prompt["questions"].array ?? [] {
            let id = q["id"].stringValue
            let chosen = selections[id] ?? []
            let raw = values[id].flatMap { $0.isEmpty ? nil : $0 } ?? chosen.joined(separator: ",")
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            let key = q["field"].string ?? q["env_name"].string ?? id
            let sensitiveMeta = [key, id, q["env_name"].string ?? "", q["label"].string ?? ""].joined(separator: " ")
            let looksSensitive = sensitiveMeta.range(of: #"(?:api[\s_-]?key|secret|token|password|passwd|pwd|auth|cred|cookie|private[\s_-]?key|pem|cert|密钥|密码|令牌|口令)"#, options: [.regularExpression, .caseInsensitive]) != nil
            let secret = q["mode"].string == "secret" || q["secret"].bool == true || looksSensitive
            fields[key] = secret ? raw : trimmed
            let inviteCode = kind == "hub_register" && ["invite_code", "inviteCode"].contains(key)
            if !secret, !inviteCode { visibleValues.append(trimmed) }
            var field: [String: SummonJSONValue] = ["key": .string(key), "label": q["label"], "secret": .bool(secret)]
            if let env = q["env_name"].string {
                field["env_name"] = .string(env)
                entries.append(.object(["name": .string(env), "value": .string(raw)]))
            }
            metadata.append(.object(field))
            var answer: [String: SummonJSONValue] = ["question_id": .string(id), "label": q["label"]]
            if secret { answer["redacted"] = .bool(true) }
            else if !chosen.isEmpty { answer["selected_ids"] = .array(chosen.map(SummonJSONValue.string)) }
            else { answer["custom_text"] = .string("已提交") }
            answers.append(.object(answer))
        }
        var receipt: [String: SummonJSONValue] = ["target_kind": .string(kind)]
        var placeholders: [String] = []
        var auth: SummonHubAuthResponse?
        switch kind {
        case "hub_login":
            auth = try await origin.hubLogin(username: fields["username"] ?? "", password: fields["password"] ?? "",
                                             hubURL: fields["hub_url"] ?? target["hub_url"].string)
        case "hub_register":
            auth = try await origin.hubRegister(inviteCode: fields["invite_code"] ?? fields["inviteCode"] ?? "",
                username: fields["username"] ?? "", password: fields["password"] ?? "",
                displayName: fields["display_name"] ?? fields["displayName"], hubURL: fields["hub_url"] ?? target["hub_url"].string)
        case "hub_password":
            _ = try await origin.request(SummonJSONValue.self, path: "/hub/auth/password", method: "POST", body: .object([
                "currentPassword": .string(fields["current_password"] ?? fields["currentPassword"] ?? ""),
                "newPassword": .string(fields["new_password"] ?? fields["newPassword"] ?? "")]))
        default:
            var body: [String: SummonJSONValue] = [
                "target": target, "fields": .object(fields.mapValues(SummonJSONValue.string)),
                "field_meta": .array(metadata), "save_to_vault": .bool(saveToVault)]
            if !entries.isEmpty { body["entries"] = .array(entries) }
            if !vaultName.isEmpty { body["vault_name"] = .string(vaultName) }
            let result = try await origin.request(SummonJSONValue.self, path: "/api/secrets/deliver", method: "POST",
                                                  body: .object(body), clientID: Self.newID())
            placeholders = result["vault_item"]["placeholders"].array?.compactMap(\.string) ?? []
            for key in ["target_kind", "target_label", "configured_keys", "detail"] {
                if let value = result.object?[key] { receipt[key] = value }
            }
        }
        guard connection == connectionGeneration else { return }
        let owner = originIsLocal ? (auth?.localNodeId ?? origin.nodeID) : origin.nodeID
        if owner != origin.nodeID {
            await refresh(includeRemote: false)
            guard connection == connectionGeneration else { return }
        }
        let keys = receipt["configured_keys"]?.array?.compactMap(\.string) ?? []
        let extra = visibleValues.isEmpty ? keys.joined(separator: "、") : visibleValues.joined(separator: " · ")
        var summary = "已提交：" + (prompt["title"].string ?? receipt["target_label"]?.string ?? "隐私输入")
        if !extra.isEmpty { summary += "（\(extra)）" }
        if !placeholders.isEmpty { summary += " · 保险箱替代符：" + placeholders.joined(separator: "、") }
        await sendPromptResponse(roomID: message.roomId, message: message, answers: answers, summaryText: summary,
                                 secretDelivery: .object(receipt), originNodeID: owner)
        if let auth, auth.mode != "local", connection == connectionGeneration { try await finishHubAuth(url: origin.baseURL, result: auth) }
    }

    func submitPendingExecutionInput(target: SummonJSONValue, controlVersion: Int, requestId: String?, input: String) async throws {
        guard protocolReady else { throw SummonAPIError.invalidResponse }
        var body: [String: SummonJSONValue] = [
            "target": target,
            "kind": .string("reply"),
            "control_version": .number(Double(controlVersion)),
            "input": .string(input)
        ]
        if let requestId, !requestId.isEmpty { body["request_id"] = .string(requestId) }
        _ = try await request(
            path: "/api/executions/input",
            method: "POST",
            body: .object(body),
            clientID: Self.newID()
        )
        await refresh()
    }

    func retryMessage(clientID: String) async {
        await deliver(clientID, queryFirst: true)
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

    private func deliver(_ id: String, queryFirst: Bool) async {
        guard protocolReady, let client, let item = pendingMessages.first(where: { $0.id == id }),
              !["sent", "rejected"].contains(item.status), sendingRoomIDs.insert(item.roomID).inserted else { return }
        let connection = connectionGeneration, node = nodeGeneration
        defer {
            if connection == connectionGeneration, node == nodeGeneration {
                sendingRoomIDs.remove(item.roomID)
                if pendingMessages.first(where: { $0.id == id })?.status == "sending" {
                    updatePending(id) { $0.status = "failed"; $0.error = protocolNotice ?? "保存状态待确认。" }
                    persistComposer()
                }
            }
        }
        updatePending(id) { $0.status = "sending"; $0.error = nil }
        guard persistComposer() else {
            updatePending(id) { $0.status = "failed"; $0.error = "本机发送记录无法保存。" }
            return
        }
        var submittingMessage = false
        do {
            let path = Self.roomPath(item.roomID) + "/messages"
            var receipt: SummonReceipt?
            if queryFirst {
                do { receipt = try await client.request(SummonReceipt.self, path: path + "/receipt?clientId=\(SummonAPIClient.component(id))") }
                catch SummonAPIError.http(404, _, _) { }
            }
            if receipt == nil {
                let message = item.message
                var attachments: [SummonJSONValue] = []
                for attachment in item.attachments {
                    guard connection == connectionGeneration, node == nodeGeneration, protocolReady else { return }
                    let file = try await preparedAttachment(attachment, client: client)
                    attachments.append(SummonReference(kind: "file", id: file.id).json)
                }
                guard connection == connectionGeneration, node == nodeGeneration, protocolReady else { return }
                var body: [String: SummonJSONValue] = ["text": .string(message.content), "clientId": .string(id),
                    "attachments": .array(attachments), "references": .array(message.references.map(\.json)),
                    "mentions": .array(message.mentions.map(SummonJSONValue.string))]
                if let reply = message.replyTo { body["reply_to"] = SummonReference(kind: "event", id: reply).json }
                if let taskID = message.taskId, !taskID.isEmpty { body["task_id"] = .string(taskID) }
                if let promptResponse = message.promptResponse { body["prompt_response"] = promptResponse }
                submittingMessage = true
                receipt = try await client.request(SummonReceipt.self, path: path, method: "POST", body: .object(body), clientID: id)
            }
            guard connection == connectionGeneration, node == nodeGeneration else { return }
            guard let receipt, receipt.message.clientId == id, receipt.message.roomId == item.roomID,
                  receipt.message.isOwn, !receipt.message.id.isEmpty else { throw SummonAPIError.invalidReceipt }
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
            Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1600))
                guard let self, self.foreground, connection == self.connectionGeneration, node == self.nodeGeneration,
                      self.optimisticRoomWork[item.roomID]?.sentMessageID == receipt.message.id else { return }
                await self.loadRoom(item.roomID)
                try? await Task.sleep(for: .milliseconds(1800))
                guard self.foreground, connection == self.connectionGeneration, node == self.nodeGeneration,
                      self.optimisticRoomWork[item.roomID]?.sentMessageID == receipt.message.id else { return }
                await self.loadRoom(item.roomID)
            }
            scheduleRefresh()
        } catch {
            guard connection == connectionGeneration, node == nodeGeneration else { return }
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
    }

    func stageAttachment(fileURL: URL) async throws -> SummonAttachment {
        let accessing = fileURL.startAccessingSecurityScopedResource()
        defer { if accessing { fileURL.stopAccessingSecurityScopedResource() } }
        let result = try await Task.detached(priority: .userInitiated) {
            let attributes = try fileURL.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey])
            guard (attributes.fileSize ?? 0) <= 20 * 1024 * 1024 else { throw SummonAPIError.attachmentTooLarge }
            return (try Data(contentsOf: fileURL), attributes.contentType?.preferredMIMEType ?? "application/octet-stream")
        }.value
        return try stageAttachment(data: result.0, name: fileURL.lastPathComponent, mimeType: result.1)
    }

    func stageAttachment(data: Data, name: String, mimeType: String) throws -> SummonAttachment {
        guard data.count <= 20 * 1024 * 1024 else { throw SummonAPIError.attachmentTooLarge }
        let id = Self.newID()
        guard let url = stagingURL(id) else { throw SummonAPIError.missingAttachment }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return SummonAttachment(id: id, name: name, mimeType: mimeType, size: data.count, staged: true)
    }

    func discardStagedAttachment(_ attachment: SummonAttachment) {
        if attachment.staged == true, let url = stagingURL(attachment.id) { try? FileManager.default.removeItem(at: url) }
    }

    private func stagingURL(_ id: String) -> URL? {
        guard UUID(uuidString: id) != nil else { return nil }
        return storageDirectory?.appending(path: "attachments").appending(path: id)
    }

    private func preparedAttachment(_ attachment: SummonAttachment, client: SummonAPIClient) async throws -> SummonAttachment {
        guard attachment.staged == true else { return attachment }
        guard let url = stagingURL(attachment.id), FileManager.default.fileExists(atPath: url.path) else { throw SummonAPIError.missingAttachment }
        let data = try await Task.detached { try Data(contentsOf: url) }.value
        return try await client.upload(data: data, name: attachment.name,
            mimeType: attachment.mimeType ?? "application/octet-stream", clientID: attachment.id)
    }

    func stagedAttachmentURL(_ attachment: SummonAttachment) -> URL? {
        guard attachment.staged == true else { return nil }
        return stagingURL(attachment.id)
    }

    func attachmentFileURL(_ attachment: SummonAttachment) async throws -> URL {
        guard attachment.unavailable != true else { throw SummonAPIError.http(404, "附件不可用。") }
        return try await apiClient().download(path: attachment.downloadPath, name: attachment.name)
    }

    func attachmentPreviewData(_ attachment: SummonAttachment) async throws -> Data {
        if let path = attachment.resolvedPreviewPath {
            return try await imageData(path: path, thumb: true)
        }
        return try await apiClient().attachmentData(attachment)
    }

    func imageData(path: String, thumb: Bool = true) async throws -> Data {
        let target: String
        if thumb && !path.contains("thumb=") {
            target = path + (path.contains("?") ? "&" : "?") + "thumb=1"
        } else {
            target = path
        }
        return try await apiClient().data(path: target)
    }

    func downloadMedia(path: String, name: String) async throws -> URL {
        try await apiClient().download(path: path, name: name.isEmpty ? "image.png" : name)
    }

    func downloadFile(id: String, name: String, revision: Int? = nil) async throws -> URL {
        let query = revision.map { "?revision=\($0)" } ?? ""
        return try await apiClient().download(path: "/api/files/\(SummonAPIClient.component(id))/download\(query)", name: name)
    }

    func downloadWorkspaceFile(workspaceID: String, path filePath: String) async throws -> URL {
        let name = (filePath as NSString).lastPathComponent
        let endpoint = "/api/workspaces/\(SummonAPIClient.component(workspaceID))/file?path=\(SummonAPIClient.component(filePath))"
        return try await apiClient().download(path: endpoint, name: name.isEmpty ? "file" : name)
    }

    @discardableResult
    func refreshModelUsage(force: Bool = false) async throws -> SummonJSONValue {
        let result = try await request(path: "/api/model-settings/usage", method: "POST", body: .object(["force": .bool(force)]))
        modelSummary = result
        return result
    }

    func request(path: String, method: String = "GET", body: SummonJSONValue? = nil, clientID: String? = nil) async throws -> SummonJSONValue {
        try await business(SummonJSONValue.self, path, method, body, clientID: clientID)
    }

    func read(_ ref: SummonReference, cursor: String? = nil) async throws -> SummonJSONValue {
        if let path = ref.path {
            return try await request(path: path + (cursor.map { "?cursor=\(SummonAPIClient.component($0))" } ?? ""))
        }
        return try await request(path: "/api/platform/read", method: "POST", body: .object(["arguments": .object(["ref": ref.json])]))["result"]
    }

    func executionPage(_ path: String, cursor: String? = nil) async throws -> SummonJSONValue {
        let endpoint = path + (path.contains("?") ? "&" : "?") + "order=recent"
        return try await request(path: endpoint + (cursor.map { "&cursor=" + SummonAPIClient.component($0) } ?? ""))
    }

    func list(_ path: String) async throws -> [SummonJSONValue] {
        var cursor: String?
        var items: [SummonJSONValue] = []
        var visited = Set<String>()
        repeat {
            if let cursor, !visited.insert(cursor).inserted { break }
            let endpoint = path + (cursor.map { (path.contains("?") ? "&" : "?") + "cursor=" + SummonAPIClient.component($0) } ?? "")
            let page = try await request(path: endpoint)
            items += page["items"].array ?? []
            cursor = page["next_cursor"].string
        } while cursor != nil
        return items
    }

    private func apiClient() throws -> SummonAPIClient {
        guard let client else { throw SummonAPIError.noConnection }
        guard protocolReady else { throw SummonAPIError.protocolUnavailable(protocolNotice ?? "正在连接实例。") }
        return client
    }

    private func business<T: Decodable & Sendable>(_ type: T.Type, _ path: String, _ method: String,
        _ body: SummonJSONValue?, clientID: String? = nil) async throws -> T {
        let connection = connectionGeneration, node = nodeGeneration
        do {
            let result = try await apiClient().request(type, path: path, method: method, body: body, clientID: clientID)
            guard connection == connectionGeneration, node == nodeGeneration else { throw CancellationError() }
            return result
        } catch {
            if connection == connectionGeneration, node == nodeGeneration, (error as? SummonAPIError)?.interruptsProtocol == true {
                handle(error)
            }
            throw error
        }
    }

    private func startStream() {
        guard streamTask == nil, let client else { return }
        let connection = connectionGeneration
        streamTask = Task { [weak self] in
            var delay: UInt64 = 1
            while !Task.isCancelled, let self, self.foreground, connection == self.connectionGeneration {
                let started = ContinuousClock.now
                do {
                    try await SummonEventStream(client: client, path: "/hub/events").consume { [weak self] event in
                        await self?.receiveStream(event, connection: connection)
                    }
                } catch {
                    guard !Task.isCancelled, connection == self.connectionGeneration else { return }
                    self.isConnected = false
                    if case SummonAPIError.http(401, _, _) = error {
                        self.protocolNotice = "账号会话已失效，请在设置中重新登录。"
                        return
                    }
                    if (error as? SummonAPIError)?.interruptsProtocol == true { self.handle(error) }
                    if started.duration(to: ContinuousClock.now) >= .seconds(30) { delay = 1 }
                }
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                delay = min(delay * 2, 30)
            }
        }
    }

    private func receiveStream(_ event: SummonStreamEvent, connection: Int) {
        guard foreground, connection == connectionGeneration else { return }
        isConnected = true
        switch event {
        case .connected:
            if let id = activeRoomID { scheduleActiveRoomRefresh(id) }
            scheduleRefresh()
        case .change(let changedRoom, let eventType):
            if eventType == "room_memory" {
                roomMemoryRevisions[changedRoom ?? "", default: 0] += 1
                return
            }
            if eventType == "host_experience" {
                hostExperienceRevision += 1
                return
            }
            if let room = activeRoomID, changedRoom == nil || changedRoom == room { scheduleActiveRoomRefresh(room) }
            scheduleRefresh(delayMs: changedRoom == nil ? 180 : 1500)
        case .nodeChanged(let id, let changedRoom, let eventType):
            if id == activeNodeID {
                if eventType == "room_memory" {
                    roomMemoryRevisions[changedRoom ?? "", default: 0] += 1
                    return
                }
                if eventType == "host_experience" {
                    hostExperienceRevision += 1
                    return
                }
                if let room = activeRoomID, changedRoom == nil || changedRoom == room { scheduleActiveRoomRefresh(room) }
                scheduleRefresh(includeRemote: false, delayMs: changedRoom == nil ? 180 : 1500)
            }
            else { scheduleRemoteRefresh(id) }
        case .keepAlive: break
        }
    }

    private func scheduleActiveRoomRefresh(_ roomID: String, delayMs: Int = 120) {
        guard foreground, protocolReady, activeRoomID == roomID else { return }
        if activeRoomRefreshTask != nil && scheduledRoomID == roomID { return }
        activeRoomRefreshTask?.cancel()
        scheduledRoomID = roomID
        let connection = connectionGeneration, node = nodeGeneration
        activeRoomRefreshTask = Task { [weak self] in
            if delayMs > 0 {
                do { try await Task.sleep(for: .milliseconds(delayMs)) } catch { return }
            }
            guard let self, self.foreground, connection == self.connectionGeneration else { return }
            guard node == self.nodeGeneration else { return }
            self.activeRoomRefreshTask = nil
            guard self.activeRoomID == roomID else { return }
            await self.loadRoom(roomID)
        }
    }

    private func startRecovery() {
        guard recoveryTask == nil else { return }
        let connection = connectionGeneration
        recoveryTask = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                guard let self, self.foreground, connection == self.connectionGeneration else { return }
                if let id = self.activeRoomID, self.protocolReady { await self.loadRoom(id) }
            }
        }
    }

    private func scheduleRemoteRefresh(_ id: String) {
        guard foreground, id != activeNodeID, let client else { return }
        remotePending.insert(id)
        guard remoteRefreshTask == nil else { return }
        let connection = connectionGeneration
        remoteRefreshTask = Task {
            defer { if connection == connectionGeneration { remoteRefreshTask = nil } }
            while !Task.isCancelled, connection == connectionGeneration, !remotePending.isEmpty {
                do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
                let pending = remotePending
                remotePending.removeAll()
                for id in pending where onlineNodes.contains(where: { $0.id == id }) && id != activeNodeID {
                    let snapshot = try? await client.forNode(id).request(SummonState.self, path: "/api/state")
                    guard connection == connectionGeneration, !Task.isCancelled else { return }
                    if let snapshot, id != activeNodeID, onlineNodes.contains(where: { $0.id == id }) {
                        remoteNodeRooms[id] = snapshot.rooms
                        remoteNodeBots[id] = snapshot.bots
                    }
                }
            }
        }
    }

    private func scheduleRefresh(includeRemote: Bool = true, delayMs: Int = 180) {
        includeRemoteOnRefresh = includeRemoteOnRefresh || includeRemote
        guard foreground, refreshTask == nil else { return }
        let connection = connectionGeneration
        refreshTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(delayMs)) } catch { return }
            guard let self, connection == self.connectionGeneration else { return }
            self.refreshTask = nil
            let includeRemote = self.includeRemoteOnRefresh
            self.includeRemoteOnRefresh = false
            await self.refresh(includeRemote: includeRemote)
        }
    }

    private func clearServerState() {
        for task in avatarFetchTasks.values { task.cancel() }
        avatarFetchTasks.removeAll()
        userProfile = nil; userAvatarImages = [:]
        bots = []; rooms = []; archivedRooms = []; messageHistory = [:]; deliveries = [:]; messageSummaries = [:]; cursors = [:]; roomExecutions = [:]
        roomActivities = [:]; roomTasks = [:]; roomWorkStates = [:]; draftTaskIDs = [:]; draftTaskTitles = [:]; optimisticRoomWork = [:]; roomSuspendedRuns = [:]; roomMessageStates = [:]
        pendingMessages = []; drafts = [:]; draftAttachments = [:]; draftMentions = [:]; draftReplies = [:]; draftReferences = [:]
        selectedRoomID = nil; activeRoomID = nil; historyEpoch = nil; roomVersions = [:]; roomStopEpochs = [:]; taskSnapshots = [:]; lastSyncAt = nil; modelSummary = .null
        fieldSummary = SummonFieldSummary(); openIdeas = []; proactiveSettings = .null; fieldOverview = .null; summonDetail = .null
        roomMemoryRevisions = [:]; hostExperienceRevision = 0
    }

    private func upsertBot(_ bot: SummonBot) {
        if let index = bots.firstIndex(where: { $0.id == bot.id }) { bots[index] = bot }
        else { bots.append(bot) }
        schedulePersistence()
    }

    private func upsertRoom(_ room: SummonRoom) {
        if let index = rooms.firstIndex(where: { $0.id == room.id }) {
            if (room.revision ?? 0) >= (rooms[index].revision ?? 0) { rooms[index] = room }
        } else if let index = archivedRooms.firstIndex(where: { $0.id == room.id }) {
            if (room.revision ?? 0) >= (archivedRooms[index].revision ?? 0) { archivedRooms[index] = room }
        } else if room.isArchived { archivedRooms.append(room) }
        else { rooms.append(room) }
        schedulePersistence()
    }

    private func updatePending(_ id: String, _ mutate: (inout SummonPendingMessage) -> Void) {
        if let index = pendingMessages.firstIndex(where: { $0.id == id }) { mutate(&pendingMessages[index]) }
    }

    nonisolated static func newID() -> String { UUID().uuidString.lowercased() }
    private static func roomPath(_ id: String) -> String { "/api/rooms/\(SummonAPIClient.component(id))" }

    private static func json<T: Encodable>(_ value: T) throws -> SummonJSONValue {
        try JSONDecoder().decode(SummonJSONValue.self, from: JSONEncoder().encode(value))
    }

    private struct LocalSnapshot: Codable {
        var endpoint: String
        var nodeID: String?
        var historyEpoch: String?
        var bots: [SummonBot]
        var rooms: [SummonRoom]
        var messageHistory: [String: [SummonMessage]]
        var summaries: [String: [SummonMessageSummary]]?
        var savedAt: Date
    }

    private struct LocalComposer: Codable {
        var endpoint: String
        var nodeID: String?
        var nodes: [String: LocalComposer]?
        var taskIDs: [String: String]?
        var taskTitles: [String: String]?
        var pendingMessages: [SummonPendingMessage]
        var drafts: [String: String]
        var draftAttachments: [String: [SummonAttachment]]
        var draftMentions: [String: [String]]?
        var draftReplies: [String: String]
        var draftReferences: [String: [SummonReference]]?
    }

    private var snapshotURL: URL? {
        guard let directory = storageDirectory, !settings.baseURL.isEmpty else { return nil }
        let encoded = Data(settings.storageKey.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-")
        let pieces = stride(from: 0, to: encoded.count, by: 120).map { offset in
            let start = encoded.index(encoded.startIndex, offsetBy: offset)
            return String(encoded[start..<encoded.index(start, offsetBy: min(120, encoded.count - offset))])
        }
        let target = pieces.reduce(directory.appending(path: "instances")) { $0.appending(path: $1) }
        return target.appending(path: "snapshot.json")
    }

    private func restoreSnapshot() {
        guard let url = snapshotURL else { return }
        let decoder = JSONDecoder()
        func decode<Value: Decodable>(_ type: Value.Type, _ path: URL) -> Value? {
            guard let data = try? Data(contentsOf: path) else { return nil }
            return try? decoder.decode(type, from: data)
        }
        let composerURL = url.deletingLastPathComponent().appending(path: "composer.json")
        if let snapshot = decode(LocalSnapshot.self, url), snapshot.endpoint == settings.storageKey, snapshot.nodeID == nil || snapshot.nodeID == activeNodeID {
            loadSnapshot(snapshot)
        }
        if let composer = decode(LocalComposer.self, composerURL), composer.endpoint == settings.storageKey {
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
    }

    private func loadSnapshot(_ saved: LocalSnapshot) {
        historyEpoch = saved.historyEpoch
        let botIDs = Set(saved.bots.map(\.id)), roomIDs = Set(saved.rooms.map(\.id))
        bots = bots.filter { !botIDs.contains($0.id) } + saved.bots
        rooms = rooms.filter { !roomIDs.contains($0.id) } + saved.rooms
        messageHistory.merge(saved.messageHistory) { _, latest in latest }
        if let savedSummaries = saved.summaries { messageSummaries.merge(savedSummaries) { _, latest in latest } }
        lastSyncAt = saved.savedAt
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

    private func currentComposer() -> LocalComposer {
        LocalComposer(endpoint: settings.storageKey, nodeID: activeNodeID, taskIDs: draftTaskIDs, taskTitles: draftTaskTitles,
            pendingMessages: pendingMessages, drafts: drafts, draftAttachments: draftAttachments,
            draftMentions: draftMentions, draftReplies: draftReplies, draftReferences: draftReferences)
    }

    @discardableResult
    private func persistComposer() -> Bool {
        guard let folder = snapshotURL?.deletingLastPathComponent() else { return false }
        var composer = currentComposer()
        composer.nodes = otherComposers
        do {
            try saveLocal(composer, to: folder.appending(path: "composer.json"))
            return true
        } catch {
            errorMessage = "无法保存本机草稿和发送记录：\(error.localizedDescription)"
            return false
        }
    }

    private func schedulePersistence() {
        persistenceTask?.cancel()
        persistenceTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(220)) } catch { return }
            self?.persistNow()
        }
    }

    private func persistNow() {
        persistenceTask?.cancel()
        persistenceTask = nil
        guard let url = snapshotURL, persistComposer() else { return }
        let trimmedHistory = messageHistory.mapValues { Array($0.suffix(100)) }
        let keptMessageIDs = Set(trimmedHistory.values.flatMap { $0.map(\.id) })
        let trimmedSummaries = messageSummaries.filter { keptMessageIDs.contains($0.key) }
        let cachedRooms = rooms.map { room in
            var cached = room
            cached.activities = nil
            cached.work_state = nil
            return cached
        }
        let saved = LocalSnapshot(endpoint: settings.storageKey, nodeID: activeNodeID, historyEpoch: historyEpoch, bots: bots, rooms: cachedRooms,
            messageHistory: trimmedHistory, summaries: trimmedSummaries.isEmpty ? nil : trimmedSummaries, savedAt: lastSyncAt ?? Date())
        do {
            try saveLocal(saved, to: url)
        } catch {
            errorMessage = "无法更新本机聊天缓存：\(error.localizedDescription)"
        }
    }

    private func saveLocal(_ value: some Encodable, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(value).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
