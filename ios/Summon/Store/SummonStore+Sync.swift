import Foundation

extension SummonStore {
    func start() async {
        guard client != nil, !foreground else { return }
        foreground = true
        let connection = connectionGeneration
        startStream()
        startRecovery()
        await refresh()
        guard foreground, connection == connectionGeneration else { return }
        startPresenceLoop()
    }

    func reconnect() async { await start() }

    func startupError(_ error: Error) -> Error {
        if case SummonAPIError.http(404, _, nil) = error {
            return SummonAPIError.protocolUnavailable("正在等待服务支持当前协议。草稿和待确认的发送已保留。")
        }
        if case SummonAPIError.http(503, _, "updating") = error {
            return SummonAPIError.protocolUnavailable("服务正在更新。草稿和待确认的发送已保留。")
        }
        return error
    }

    private func startStream() {
        guard streamTask == nil, let client else { return }
        let connection = connectionGeneration
        streamTask = Task { [weak self] in
            var delay: UInt64 = 1
            while !Task.isCancelled, let self, self.foreground, connection == self.connectionGeneration {
                let started = ContinuousClock.now
                do {
                    try await SummonEventStream(client: client, path: "/hub/events").consume { [weak self] event in
                        await self?.receiveStream(event, connection: connection)
                    }
                } catch {
                    guard !Task.isCancelled, connection == self.connectionGeneration else { return }
                    guard self.handleStreamFailure(error) else { return }
                    if started.duration(to: ContinuousClock.now) >= .seconds(30) { delay = 1 }
                }
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                delay = min(delay * 2, 30)
            }
        }
    }

    func scheduleActiveRoomRefresh(_ roomID: String, delayMs: Int = 120) {
        guard foreground, protocolReady, activeRoomID == roomID else { return }
        if activeRoomRefreshTask != nil && scheduledRoomID == roomID { return }
        activeRoomRefreshTask?.cancel()
        scheduledRoomID = roomID
        let connection = connectionGeneration, node = nodeGeneration
        activeRoomRefreshTask = Task { [weak self] in
            if delayMs > 0 {
                do { try await Task.sleep(for: .milliseconds(delayMs)) } catch { return }
            }
            guard let self, self.foreground, connection == self.connectionGeneration else { return }
            guard node == self.nodeGeneration else { return }
            self.activeRoomRefreshTask = nil
            guard self.activeRoomID == roomID else { return }
            await self.loadRoom(roomID)
        }
    }

    private func startRecovery() {
        guard recoveryTask == nil else { return }
        let connection = connectionGeneration
        recoveryTask = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                guard let self, self.foreground, connection == self.connectionGeneration else { return }
                if let id = self.activeRoomID, self.protocolReady { await self.loadRoom(id) }
            }
        }
    }

    func scheduleRemoteRefresh(_ id: String) {
        guard foreground, id != activeNodeID, let client else { return }
        remotePending.insert(id)
        guard remoteRefreshTask == nil else { return }
        let connection = connectionGeneration
        remoteRefreshTask = Task {
            defer { if connection == connectionGeneration { remoteRefreshTask = nil } }
            while !Task.isCancelled, connection == connectionGeneration, !remotePending.isEmpty {
                do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
                let pending = remotePending
                remotePending.removeAll()
                for id in pending where onlineNodes.contains(where: { $0.id == id }) && id != activeNodeID {
                    let snapshot = try? await client.forNode(id).request(SummonState.self, path: "/api/state")
                    guard connection == connectionGeneration, !Task.isCancelled else { return }
                    if let snapshot, id != activeNodeID, onlineNodes.contains(where: { $0.id == id }) {
                        cacheRemoteState(snapshot, for: id)
                    }
                }
            }
        }
    }

    func scheduleRefresh(includeRemote: Bool = true, delayMs: Int = 180) {
        includeRemoteOnRefresh = includeRemoteOnRefresh || includeRemote
        guard foreground, refreshTask == nil else { return }
        let connection = connectionGeneration
        refreshTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(delayMs)) } catch { return }
            guard let self, connection == self.connectionGeneration else { return }
            self.refreshTask = nil
            let includeRemote = self.includeRemoteOnRefresh
            self.includeRemoteOnRefresh = false
            await self.refresh(includeRemote: includeRemote)
        }
    }
}
