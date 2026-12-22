import Foundation

extension SummonStore {
    var attachmentStaging: SummonAttachmentStaging {
        SummonAttachmentStaging(storageDirectory: storageDirectory)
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
