import Foundation

extension SummonStore {
    func recordHiddenPresence() {
        let outgoingClient = client
        let devID = presenceDeviceID()
        defaults.set(Date().timeIntervalSince1970, forKey: "SummonNative.presenceHiddenAt.v1")
        if let outgoingClient, protocolReady {
            Task.detached {
                _ = try? await outgoingClient.request(
                    SummonJSONValue.self,
                    path: "/api/presence/transition",
                    method: "POST",
                    body: .object([
                        "type": .string("hidden"),
                        "device_id": .string(devID),
                        "active_room_id": .null,
                    ])
                )
            }
        }
    }

    private func presenceDeviceID() -> String {
        let key = "SummonNative.presenceDeviceID.v1"
        if let existing = defaults.string(forKey: key), !existing.isEmpty { return existing }
        let created = "ios-\(Self.newID())"
        defaults.set(created, forKey: key)
        return created
    }

    func startPresenceLoop() {
        presenceTask?.cancel()
        let connection = connectionGeneration
        let hiddenAt = defaults.double(forKey: "SummonNative.presenceHiddenAt.v1")
        let awaySec = hiddenAt > 0 ? Date().timeIntervalSince1970 - hiddenAt : 0
        if awaySec >= 15 * 60 {
            reportPresenceTransition("focus_return", roomID: activeRoomID)
        } else {
            reportPresenceTransition("heartbeat", roomID: activeRoomID)
        }
        presenceTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled, let self, self.foreground, connection == self.connectionGeneration else { return }
                self.reportPresenceTransition("heartbeat", roomID: self.activeRoomID)
            }
        }
    }

    func recordRoomOpenedPresence(_ roomID: String) {
        if let prevComposing = composingRoomID, prevComposing != roomID {
            composingRoomID = nil
            reportPresenceTransition("heartbeat", roomID: prevComposing, composing: false)
        }
        let key = "SummonNative.roomOpenedAt.v1.\(roomID)"
        let now = Date().timeIntervalSince1970
        let prev = defaults.double(forKey: key)
        defaults.set(now, forKey: key)
        if prev > 0, now - prev >= 12 * 3600 {
            reportPresenceTransition("room_entered", roomID: roomID)
        } else {
            reportPresenceTransition("heartbeat", roomID: roomID)
        }
        // Only flush already-queued offline visibility items on room open; never fabricate displayed status from preloaded messages!
        reportVisibilitySnapshot(roomID: roomID, lastReadSeq: nil, visibleResults: [])
    }

    func reportPresenceTransition(_ type: String, roomID: String? = nil, composing: Bool? = nil) {
        guard let client, protocolReady else { return }
        let devID = presenceDeviceID()
        let activeID = type == "hidden" ? nil : (roomID ?? activeRoomID)
        var body: [String: SummonJSONValue] = [
            "type": .string(type),
            "device_id": .string(devID),
            "active_room_id": activeID.map(SummonJSONValue.string) ?? .null,
        ]
        if let targetRoom = roomID ?? activeID {
            body["room_id"] = .string(targetRoom)
        }
        if let composing {
            body["composing"] = .bool(composing)
        }
        Task {
            _ = try? await client.request(SummonJSONValue.self, path: "/api/presence/transition", method: "POST", body: .object(body))
        }
    }

    func reportComposing(roomID: String, active: Bool) {
        let now = Date().timeIntervalSince1970
        if active {
            if composingRoomID != roomID || now - composingLastSentAt >= 5 {
                composingRoomID = roomID
                composingLastSentAt = now
                reportPresenceTransition("heartbeat", roomID: roomID, composing: true)
            }
        } else if composingRoomID == roomID {
            composingRoomID = nil
            reportPresenceTransition("heartbeat", roomID: roomID, composing: false)
        }
    }

    func noteVisibleDeliveryResult(roomID: String, meta: SummonDeliveryMeta, sequence: Int? = nil) {
        let key = "\(meta.result_id):v\(meta.resolvedRevision)"
        guard !sentVisibilityKeys.contains("\(roomID):\(key)") else { return }
        var entry = visibleResultBuffer[roomID] ?? (lastSeq: nil, items: [:])
        entry.items[key] = meta
        if let sequence, sequence > (entry.lastSeq ?? 0) {
            entry.lastSeq = sequence
        }
        visibleResultBuffer[roomID] = entry
        visibleFlushTask?.cancel()
        visibleFlushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled, let self else { return }
            guard let buffered = self.visibleResultBuffer.removeValue(forKey: roomID) else { return }
            self.reportVisibilitySnapshot(roomID: roomID, lastReadSeq: buffered.lastSeq, visibleResults: Array(buffered.items.values))
        }
    }

    func reportVisibilitySnapshot(roomID: String, lastReadSeq: Int? = nil, visibleResults: [SummonDeliveryMeta] = []) {
        let devID = presenceDeviceID()
        let queueKey = "SummonNative.pendingVisibility.v1.\(roomID)"
        var mergedResults: [String: SummonDeliveryMeta] = [:]
        if let raw = defaults.data(forKey: queueKey),
           let saved = try? JSONDecoder().decode([SummonDeliveryMeta].self, from: raw) {
            for item in saved { mergedResults["\(item.result_id):v\(item.resolvedRevision)"] = item }
        }
        for item in visibleResults { mergedResults["\(item.result_id):v\(item.resolvedRevision)"] = item }
        let batch = Array(mergedResults.values)
        guard !batch.isEmpty || (lastReadSeq ?? 0) > 0 else { return }
        guard let client, protocolReady else {
            if let encoded = try? JSONEncoder().encode(batch) { defaults.set(encoded, forKey: queueKey) }
            return
        }
        // Server accepts up to 64 items per request; only clear the exact chunk actually sent on success!
        let chunk = Array(batch.prefix(64))
        let sentKeys = Set(chunk.map { "\($0.result_id):v\($0.resolvedRevision)" })
        var payload: [String: SummonJSONValue] = [
            "device_id": .string(devID),
            "room_id": .string(roomID),
            "visible_results": .array(chunk.map { item in
                .object([
                    "result_id": .string(item.result_id),
                    "result_revision": .number(Double(item.resolvedRevision)),
                    "room_id": .string(roomID),
                ])
            }),
        ]
        if let lastReadSeq, lastReadSeq > 0 {
            payload["last_read_seq"] = .number(Double(lastReadSeq))
        }
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                _ = try await client.request(SummonJSONValue.self, path: "/api/delivery/visibility", method: "POST", body: .object(payload))
                for k in sentKeys { self.sentVisibilityKeys.insert("\(roomID):\(k)") }
                var latest: [String: SummonDeliveryMeta] = [:]
                if let raw = self.defaults.data(forKey: queueKey),
                   let saved = try? JSONDecoder().decode([SummonDeliveryMeta].self, from: raw) {
                    for item in saved { latest["\(item.result_id):v\(item.resolvedRevision)"] = item }
                }
                for item in batch where !sentKeys.contains("\(item.result_id):v\(item.resolvedRevision)") {
                    latest["\(item.result_id):v\(item.resolvedRevision)"] = item
                }
                for k in sentKeys { latest.removeValue(forKey: k) }
                let remaining = Array(latest.values)
                if remaining.isEmpty {
                    self.defaults.removeObject(forKey: queueKey)
                } else if let encoded = try? JSONEncoder().encode(remaining) {
                    self.defaults.set(encoded, forKey: queueKey)
                }
            } catch {
                if let encoded = try? JSONEncoder().encode(batch) { self.defaults.set(encoded, forKey: queueKey) }
            }
        }
    }
}
