import Foundation

extension SummonStore {
    struct LocalSnapshot: Codable {
        var endpoint: String
        var nodeID: String?
        var historyEpoch: String?
        var bots: [SummonBot]
        var rooms: [SummonRoom]
        var shelvedRooms: [SummonRoom]? = nil
        var messageHistory: [String: [SummonMessage]]
        var summaries: [String: [SummonMessageSummary]]?
        var savedAt: Date
    }

    struct LocalComposer: Codable {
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

    func restoreSnapshot() {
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
            restoreNodeComposers(composer)
        }
    }

    func currentComposer() -> LocalComposer {
        LocalComposer(endpoint: settings.storageKey, nodeID: activeNodeID, taskIDs: draftTaskIDs, taskTitles: draftTaskTitles,
            pendingMessages: pendingMessages, drafts: drafts, draftAttachments: draftAttachments,
            draftMentions: draftMentions, draftReplies: draftReplies, draftReferences: draftReferences)
    }

    @discardableResult
    func persistComposer() -> Bool {
        guard let folder = snapshotURL?.deletingLastPathComponent() else { return false }
        let composer = composerForPersistence()
        do {
            try saveLocal(composer, to: folder.appending(path: "composer.json"))
            return true
        } catch {
            errorMessage = "无法保存本机草稿和发送记录：\(error.localizedDescription)"
            return false
        }
    }

    func schedulePersistence() {
        persistenceTask?.cancel()
        persistenceTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(220)) } catch { return }
            self?.persistNow()
        }
    }

    func persistNow() {
        persistenceTask?.cancel()
        persistenceTask = nil
        guard let url = snapshotURL, persistComposer() else { return }
        let saved = cachedSnapshot()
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
