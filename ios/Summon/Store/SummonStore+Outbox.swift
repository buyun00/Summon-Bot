import Foundation

extension SummonStore {
    func pendingMessage(for message: SummonMessage) -> SummonPendingMessage? {
        pendingMessages.first { $0.clientID == message.clientId && $0.roomID == message.roomId }
    }

    func preferredWorkingBotID(in roomID: String, deliveries: [SummonDelivery], mentions: [String]) -> String? {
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
        enqueueMessage(message, clientID: id, clearingDraftIn: roomID)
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
        guard queuePromptReply(item, owner: owner) else { return }
        await deliver(id, queryFirst: false)
        confirmPromptResponse(messageID: message.id, roomID: roomID)
        scheduleRefresh()
    }

    func retryMessage(clientID: String) async {
        await deliver(clientID, queryFirst: true)
    }

    func deliver(_ id: String, queryFirst: Bool) async {
        guard protocolReady, let client, let item = pendingMessages.first(where: { $0.id == id }),
              !["sent", "rejected"].contains(item.status), deliveryQueue.beginDelivery(item) else { return }
        let connection = connectionGeneration, node = nodeGeneration
        defer {
            if connection == connectionGeneration, node == nodeGeneration {
                deliveryQueue.endDelivery(item, id: id, protocolNotice: protocolNotice, persistComposer: persistComposer)
            }
        }
        guard deliveryQueue.prepareDelivery(id, persistComposer: persistComposer) else { return }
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
                    let file = try await attachmentStaging.preparedAttachment(attachment, client: client)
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
            acceptReceipt(receipt, for: item, id: id)
            scheduleDeliveryChecks(item, receipt: receipt, connection: connection, node: node)
            scheduleRefresh()
        } catch {
            guard connection == connectionGeneration, node == nodeGeneration else { return }
            deliveryQueue.rejectDelivery(id, error: error, submittingMessage: submittingMessage,
                                         persistComposer: persistComposer, report: { errorMessage = $0 }, interrupt: handle)
        }
    }

    private func scheduleDeliveryChecks(_ item: SummonPendingMessage, receipt: SummonReceipt, connection: Int, node: Int) {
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
    }
}
