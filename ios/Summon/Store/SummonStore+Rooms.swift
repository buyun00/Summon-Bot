import Foundation

extension SummonStore {
    func bot(id: String) -> SummonBot? { bots.first { $0.id == id } }
    func room(id: String) -> SummonRoom? {
        rooms.first { $0.id == id }
            ?? shelvedRooms.first { $0.id == id }
            ?? archivedRooms.first { $0.id == id }
    }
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

    func createConversationalGroup(text rawText: String, attachedWorkspaceIDs: [String] = []) async throws -> SummonRoom {
        let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, protocolReady else { throw SummonAPIError.invalidResponse }
        let room = try await createRoom(name: "", members: [], mode: "group", attachedWorkspaceIDs: attachedWorkspaceIDs, skipWelcome: true, autoTitle: true)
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
        enqueueMessage(message, clientID: id)
        await deliver(id, queryFirst: false)
        return room
    }

    private func createRoom(name: String, members: [String], mode: String, attachedWorkspaceIDs: [String] = [], skipWelcome: Bool = false, autoTitle: Bool = false) async throws -> SummonRoom {
        var body: [String: SummonJSONValue] = [
            "members": .array(members.map(SummonJSONValue.string)),
            "mode": .string(mode)
        ]
        if !name.isEmpty { body["title"] = .string(name) }
        let cleanedAttached = attachedWorkspaceIDs.filter { !$0.isEmpty }
        if !cleanedAttached.isEmpty {
            body["attached_workspaces"] = .array(cleanedAttached.map(SummonJSONValue.string))
        }
        if skipWelcome { body["skip_welcome"] = .bool(true) }
        if autoTitle { body["auto_title"] = .bool(true) }
        let result = try await business(SummonRoom.self, "/api/rooms", "POST", .object(body), clientID: Self.newID())
        upsertRoom(result)
        return result
    }

    func updateRoom(_ room: SummonRoom, name: String, members: [String], initiativePolicy: String? = nil, roomPresentation: String? = nil, attachedWorkspaceIDs: [String]? = nil) async throws {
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
        if let attachedWorkspaceIDs {
            let currentIDs = (room.attached_workspaces ?? []).map(\.id)
            if attachedWorkspaceIDs != currentIDs {
                changes["attached_workspaces"] = .array(attachedWorkspaceIDs.map(SummonJSONValue.string))
            }
        }
        try await changeRoom(room, changes)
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

    func promoteRoom(_ room: SummonRoom) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        let updated = try await business(SummonRoom.self, Self.roomPath(room.id) + "/promote", "POST", .object(["revision": .number(Double(revision))]))
        upsertRoom(updated)
        await refresh(includeRemote: false)
    }

    func shelveRoom(_ room: SummonRoom) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        let updated = try await business(SummonRoom.self, Self.roomPath(room.id) + "/shelve", "POST", .object(["revision": .number(Double(revision))]))
        upsertRoom(updated)
        await refresh(includeRemote: false)
    }

    func unshelveRoom(_ room: SummonRoom) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        let updated = try await business(SummonRoom.self, Self.roomPath(room.id) + "/unshelve", "POST", .object(["revision": .number(Double(revision))]))
        upsertRoom(updated)
        await refresh(includeRemote: false)
    }

    func setRoomShelfPolicy(_ room: SummonRoom, policy: String) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        let updated = try await business(
            SummonRoom.self,
            Self.roomPath(room.id) + "/shelf-policy",
            "PATCH",
            .object(["shelf_policy": .string(policy), "revision": .number(Double(revision))])
        )
        upsertRoom(updated)
        await refresh(includeRemote: false)
    }

    func dismissPromoteSuggestion(_ room: SummonRoom) async throws {
        let updated = try await business(SummonRoom.self, Self.roomPath(room.id) + "/dismiss-promote", "POST", .object([:]))
        upsertRoom(updated)
    }

    func deleteGroup(_ room: SummonRoom) async throws {
        guard let revision = room.revision else { throw SummonAPIError.invalidResponse }
        _ = try await request(path: Self.roomPath(room.id), method: "DELETE", body: .object(["revision": .number(Double(revision))]))
        removeLocalRoom(room.id)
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

    private static func json<T: Encodable>(_ value: T) throws -> SummonJSONValue {
        try JSONDecoder().decode(SummonJSONValue.self, from: JSONEncoder().encode(value))
    }
}
