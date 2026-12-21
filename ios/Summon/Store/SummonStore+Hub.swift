import Foundation

extension SummonStore {
    func loadSummonDetail() async throws -> SummonJSONValue {
        let data = try await request(path: "/api/summon/detail")
        applySummonDetail(data)
        return data
    }

    func actOnFieldIdea(id: String, action: String) async throws -> String? {
        let res = try await request(
            path: "/api/field/ideas/\(SummonAPIClient.component(id))/action",
            method: "POST",
            body: .object(["action": .string(action)])
        )
        removeActionedIdea(id: id)
        _ = try? await loadFieldOverview()
        scheduleRefresh()
        return res["dispatched_room_id"].string
    }

    func loadFieldOverview() async throws -> SummonJSONValue {
        let data = try await request(path: "/api/field/overview")
        applyFieldOverview(data)
        return data
    }

    func dismissFieldTension(id: String, revision: Int?) async throws {
        var body: [String: SummonJSONValue] = ["reason": .string("用户已取消关注")]
        if let revision { body["revision"] = .number(Double(revision)) }
        _ = try await request(path: "/api/field/tensions/\(SummonAPIClient.component(id))/dismiss", method: "POST", body: .object(body))
        _ = try? await loadFieldOverview()
    }

    func cancelFieldAction(id: String) async throws {
        _ = try await request(
            path: "/api/field/actions/\(SummonAPIClient.component(id))/cancel",
            method: "POST",
            body: .object(["reason": .string("cancelled_by_user")])
        )
        _ = try? await loadFieldOverview()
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
        clearRepliedPrompts(roomID: roomID, replyTo: replyTo, taskID: taskID)
        scheduleRefresh()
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
}
