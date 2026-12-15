import Foundation
import UniformTypeIdentifiers

extension SummonStore {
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

    func preparedAttachment(_ attachment: SummonAttachment, client: SummonAPIClient) async throws -> SummonAttachment {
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

    func apiClient() throws -> SummonAPIClient {
        guard let client else { throw SummonAPIError.noConnection }
        guard protocolReady else { throw SummonAPIError.protocolUnavailable(protocolNotice ?? "正在连接实例。") }
        return client
    }

    func business<T: Decodable & Sendable>(_ type: T.Type, _ path: String, _ method: String,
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

    nonisolated static func newID() -> String { UUID().uuidString.lowercased() }
    static func roomPath(_ id: String) -> String { "/api/rooms/\(SummonAPIClient.component(id))" }
}
