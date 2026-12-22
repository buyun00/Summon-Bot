import Foundation
import UniformTypeIdentifiers

@MainActor
struct SummonAttachmentStaging {
    let storageDirectory: URL?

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
        let id = UUID().uuidString.lowercased()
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
}
