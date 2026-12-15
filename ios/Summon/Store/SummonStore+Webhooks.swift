import Foundation

extension SummonStore {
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
}
