import Foundation

enum SummonAPIError: LocalizedError, Sendable {
    case invalidURL
    case noConnection
    case http(Int, String, code: String? = nil)
    case protocolUnavailable(String)
    case invalidResponse
    case invalidReceipt
    case attachmentTooLarge
    case tooManyAttachments
    case emptyMessage
    case missingAttachment

    var errorDescription: String? {
        let i18n = SummonI18n.active
        switch self {
        case .invalidURL: return i18n.t("mobile.error.invalid_url")
        case .noConnection: return i18n.t("mobile.error.no_connection")
        case .http(let status, let message, _): return message.isEmpty ? i18n.t("mobile.error.http_status", ["status": String(status)]) : message
        case .protocolUnavailable(let message): return message
        case .invalidResponse: return i18n.t("mobile.error.invalid_response")
        case .invalidReceipt: return i18n.t("mobile.error.invalid_receipt")
        case .attachmentTooLarge: return i18n.t("mobile.error.attachment_too_large")
        case .tooManyAttachments: return i18n.t("mobile.error.too_many_attachments")
        case .emptyMessage: return i18n.t("mobile.error.empty_message")
        case .missingAttachment: return i18n.t("mobile.error.missing_staged_attachment")
        }
    }

    var interruptsProtocol: Bool {
        switch self {
        case .http(426, _, _), .http(503, _, "updating"): return true
        default: return false
        }
    }
}

struct SummonRawResponse: Sendable {
    let data: Data
    let contentType: String?
    let revision: Int64?
}

/// Native API calls use the same JSON routes as the existing web client.
/// A Web URL uses its existing gateway proxy; a direct gateway URL requires its controller token.
final class SummonConnectionProbe: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct SummonAPIClient: Sendable {
    static let protocolVersion = 3
    static let discoveryHub = "https://summon.jiayan.ink"
    static let mainlandHub = "https://cn.summon.jiayan.ink"
    static let globalHub = "https://global.summon.jiayan.ink"
    static let defaultHubURL: String = {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "SummonHubURL") as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return raw.isEmpty || raw.hasPrefix("$(") ? discoveryHub : raw
    }()
    let baseURL: URL
    let nodeID: String?
    private let token: String
    private let session: URLSession

    init(baseURL: URL, token: String, nodeID: String? = nil) {
        self.baseURL = baseURL
        self.token = token
        self.nodeID = nodeID
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 120
        configuration.timeoutIntervalForResource = 180
        configuration.waitsForConnectivity = true
        self.session = URLSession(configuration: configuration, delegate: SummonConnectionProbe(), delegateQueue: nil)
    }

    func forNode(_ id: String?) -> SummonAPIClient {
        SummonAPIClient(baseURL: baseURL, token: token, nodeID: id)
    }

    func hubLogin(username: String, password: String, hubURL: String? = nil) async throws -> SummonHubAuthResponse {
        var fields: [String: SummonJSONValue] = [
            "username": .string(username),
            "password": .string(password),
            "clientType": .string("ios"),
            "deviceLabel": .string("iPhone"),
        ]
        if let hubURL { fields["hubUrl"] = .string(hubURL) }
        return try await request(SummonHubAuthResponse.self, path: "/hub/auth/login", method: "POST", body: .object(fields))
    }

    func hubRegister(inviteCode: String, username: String, password: String, displayName: String?, hubURL: String? = nil) async throws -> SummonHubAuthResponse {
        var obj: [String: SummonJSONValue] = [
            "inviteCode": .string(inviteCode),
            "username": .string(username),
            "password": .string(password),
            "clientType": .string("ios"),
            "deviceLabel": .string("iPhone"),
        ]
        if let hubURL { obj["hubUrl"] = .string(hubURL) }
        if let displayName, !displayName.isEmpty { obj["displayName"] = .string(displayName) }
        return try await request(SummonHubAuthResponse.self, path: "/hub/auth/register", method: "POST", body: .object(obj))
    }

    func hubNodes() async throws -> [SummonHubNode] {
        try await request(SummonHubNodesResponse.self, path: "/hub/nodes").nodes
    }

    func hubLogout() async {
        _ = try? await request(SummonJSONValue.self, path: "/hub/auth/logout", method: "POST", body: .object([:]))
    }

    static func selectedHub(_ value: String, invite: String = "") async throws -> URL {
        let raw = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = try normalizedURL(raw.isEmpty ? defaultHubURL : raw)
        guard url.absoluteString == discoveryHub else { return url }
        let code = invite.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if code.hasPrefix("SUMMON-GLOBAL-") { return try normalizedURL(globalHub) }
        if code.hasPrefix("SUMMON-") { return try normalizedURL(mainlandHub) }
        let probe = SummonAPIClient(baseURL: url, token: "")
        var request = try probe.makeRequest(path: "/hub/region")
        request.timeoutInterval = 8
        let (data, response) = try await probe.session.data(for: request)
        try probe.validate(response: response, data: data)
        switch try JSONDecoder().decode([String: String].self, from: data)["region"] {
        case "cn": return try normalizedURL(mainlandHub)
        case "global": return try normalizedURL(globalHub)
        default: throw SummonAPIError.invalidResponse
        }
    }

    static func normalizedURL(_ value: String) throws -> URL {
        let cleaned = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var components = URLComponents(string: cleaned),
              ["https", "http"].contains(components.scheme?.lowercased() ?? ""),
              components.host?.isEmpty == false,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil else { throw SummonAPIError.invalidURL }
        while components.path.hasSuffix("/") { components.path.removeLast() }
        guard let url = components.url else { throw SummonAPIError.invalidURL }
        return url
    }

    static func component(_ value: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    func bootstrap(probe: Bool = false) async throws -> SummonBootstrap {
        let request = try makeRequest(path: "/api/bootstrap")
        let requester: URLSession
        if probe {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 10
            configuration.timeoutIntervalForResource = 12
            requester = URLSession(configuration: configuration, delegate: SummonConnectionProbe(), delegateQueue: nil)
        } else {
            requester = session
        }
        defer { if probe { requester.finishTasksAndInvalidate() } }
        let (data, response) = try await requester.data(for: request)
        try validate(response: response, data: data)
        guard let result = try? JSONDecoder().decode(SummonBootstrap.self, from: data) else { throw SummonAPIError.invalidResponse }
        return result
    }

    func makeRequest(path: String, method: String = "GET", body: SummonJSONValue? = nil, clientID: String? = nil) throws -> URLRequest {
        guard (path.hasPrefix("/api/") || path.hasPrefix("/hub/") || path.hasPrefix("/nodes/")), !path.contains("\\") else {
            throw SummonAPIError.invalidURL
        }
        let resolvedPath: String
        if path.hasPrefix("/api/"), let nodeID, !nodeID.isEmpty {
            resolvedPath = "/nodes/\(Self.component(nodeID))\(path)"
        } else {
            resolvedPath = path
        }
        guard let components = URLComponents(string: baseURL.absoluteString + resolvedPath),
              let url = components.url else { throw SummonAPIError.invalidURL }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if !path.hasPrefix("/hub/") && path != "/api/bootstrap" {
            request.setValue(String(Self.protocolVersion), forHTTPHeaderField: "X-Summon-Protocol")
        }
        if let clientID { request.setValue(clientID, forHTTPHeaderField: "X-Summon-Client-Id") }
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        return request
    }

    func request<T: Decodable & Sendable>(_ type: T.Type, path: String,
                                         method: String = "GET", body: SummonJSONValue? = nil, clientID: String? = nil) async throws -> T {
        let request = try makeRequest(path: path, method: method, body: body ?? (["GET", "HEAD"].contains(method) ? nil : .object([:])), clientID: clientID)
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
        do { return try JSONDecoder().decode(type, from: data) }
        catch { throw SummonAPIError.invalidResponse }
    }

    func upload(data: Data, name: String, mimeType: String, clientID: String) async throws -> SummonAttachment {
        guard data.count <= 20 * 1024 * 1024 else { throw SummonAPIError.attachmentTooLarge }
        return try await request(SummonAttachment.self, path: "/api/attachments", method: "POST", body: .object([
            "name": .string(name), "mimeType": .string(mimeType), "data": .string(data.base64EncodedString())
        ]), clientID: clientID)
    }

    func attachmentRequest(_ attachment: SummonAttachment, preview: Bool = false) throws -> URLRequest {
        try makeRequest(path: "/api/attachments/\(Self.component(attachment.id))\(preview ? "/preview" : "")")
    }

    func download(path: String, name: String) async throws -> URL {
        let request = try makeRequest(path: path)
        let (temporaryURL, response) = try await session.download(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let data = try? Data(contentsOf: temporaryURL)
            try validate(response: response, data: data ?? Data())
            throw SummonAPIError.invalidResponse
        }
        let fm = FileManager.default
        let root = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appending(path: "SummonDownloads").appending(path: UUID().uuidString)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let safeName = name.components(separatedBy: CharacterSet(charactersIn: "/\\").union(.controlCharacters)).joined(separator: "_")
        let fallbackFileName = SummonI18n.active.t("mobile.chat.attachment_default_name")
        let fileURL = root.appending(path: safeName.isEmpty || [".", ".."].contains(safeName) ? fallbackFileName : safeName)
        try fm.moveItem(at: temporaryURL, to: fileURL)
        try? fm.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: fileURL.path)
        return fileURL
    }

    func attachmentData(_ attachment: SummonAttachment, preview: Bool = true) async throws -> Data {
        let request = try attachmentRequest(attachment, preview: preview)
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
        return data
    }

    func data(path: String) async throws -> Data {
        var request = try makeRequest(path: path)
        request.setValue("image/*, */*", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
        return data
    }

    func rawData(path: String) async throws -> SummonRawResponse {
        var request = try makeRequest(path: path)
        request.setValue("*/*", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
        let http = response as? HTTPURLResponse
        let contentType = http?.value(forHTTPHeaderField: "Content-Type")
        let revision = http?.value(forHTTPHeaderField: "X-Summon-Revision")
            .flatMap { Int64($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return SummonRawResponse(data: data, contentType: contentType, revision: revision)
    }

    private func validate(response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw SummonAPIError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else {
            throw Self.responseError(http, data: data)
        }
    }

    static func responseError(_ response: HTTPURLResponse, data: Data) -> SummonAPIError {
        let status = response.statusCode
        if (300..<400).contains(status) {
            return .http(status, SummonI18n.active.t("mobile.error.redirect_not_allowed"))
        }
        let error = try? JSONDecoder().decode(SummonJSONValue.self, from: data)
        let detail = error?["error"].stringValue ?? ""
        let code = error?["code"].string
        let i18n = SummonI18n.active
        let message = switch status {
        case 401 where code == "unauthorized": i18n.t("error.unauthorized")
        case 403: i18n.t("error.forbidden")
        case 404: i18n.t("error.not_found")
        default: detail.isEmpty ? "" : i18n.t("error.generic_with_detail", ["detail": detail])
        }
        return .http(status, message, code: code)
    }
}
