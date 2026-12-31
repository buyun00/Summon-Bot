import Foundation

import UIKit

extension SummonStore {
    var savedToken: String { SummonKeychain.token(for: settings.storageKey) }
    var userDisplayName: String {
        let i18n = SummonI18n.active
        if let profile = userProfile {
            return profile.trimmedDisplayName ?? i18n.t("account.default_user")
        }
        let cached = settings.userName.trimmingCharacters(in: .whitespacesAndNewlines)
        return cached.isEmpty || cached == "本地账户" ? i18n.t("account.default_user") : cached
    }
    var editableDisplayName: String {
        if let profile = userProfile {
            return profile.trimmedDisplayName ?? ""
        }
        let cached = settings.userName.trimmingCharacters(in: .whitespacesAndNewlines)
        return cached == "本地账户" ? "" : cached
    }
    var userAvatarFallbackName: String {
        if let display = userProfile?.trimmedDisplayName { return display }
        if let hub = settings.hubUsername?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty { return hub }
        let cached = settings.userName.trimmingCharacters(in: .whitespacesAndNewlines)
        return cached.isEmpty || cached == "本地账户" ? SummonI18n.active.t("account.default_user") : cached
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

    func loginHub(baseURL: String, username: String, password: String) async throws {
        let url = try await SummonAPIClient.selectedHub(baseURL)
        let authClient = SummonAPIClient(baseURL: url, token: "")
        let result = try await authClient.hubLogin(username: username.trimmingCharacters(in: .whitespacesAndNewlines), password: password)
        try await finishHubAuth(url: url, result: result)
    }

    func registerHub(baseURL: String, inviteCode: String, username: String, password: String, displayName: String?) async throws {
        let url = try await SummonAPIClient.selectedHub(baseURL, invite: inviteCode)
        let authClient = SummonAPIClient(baseURL: url, token: "")
        let result = try await authClient.hubRegister(
            inviteCode: inviteCode.trimmingCharacters(in: .whitespacesAndNewlines),
            username: username.trimmingCharacters(in: .whitespacesAndNewlines),
            password: password,
            displayName: displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        try await finishHubAuth(url: url, result: result)
    }

    func connectionSettings(endpoint: String, user: SummonHubUser) -> SummonConnectionSettings {
        SummonConnectionSettings(baseURL: endpoint,
            userName: user.displayName?.nilIfEmpty ?? user.username,
            hubUsername: user.username,
            localStorageID: endpoint == settings.baseURL ? settings.localStorageID : nil)
    }

    func openPushRoom(_ id: String, nodeID: String?) async throws -> Bool {
        let connection = connectionGeneration
        if let nodeID, nodeID != activeNodeID {
            guard onlineNodes.contains(where: { $0.id == nodeID }) else { return false }
            await switchNode(nodeID)
        }
        guard connection == connectionGeneration, (nodeID == nil || nodeID == activeNodeID),
              protocolReady, let client else { return false }
        if room(id: id) != nil { return true }
        let node = nodeGeneration, epoch = historyEpoch
        let snapshot: SummonRoomSnapshot
        do { snapshot = try await client.request(SummonRoomSnapshot.self, path: Self.roomPath(id) + "?limit=1") }
        catch {
            guard connection == connectionGeneration, node == nodeGeneration else { return false }
            throw error
        }
        guard connection == connectionGeneration, node == nodeGeneration else { return false }
        guard epoch == historyEpoch, snapshot.historyEpoch == epoch, snapshot.room.id == id else { return false }
        if let source = activeNodeID, nodeReads[source]?.verified != true {
            bindReads(nodeID: source, epoch: snapshot.historyEpoch)
        }
        acceptPushRoom(mergingReads(snapshot.room, messages: snapshot.messages), requestedID: id)
        return true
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
            throw SummonAPIError.http(413, SummonI18n.active.t("mobile.error.avatar_too_large"))
        }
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
                    self.finishAvatarFetch(image, for: key)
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
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
