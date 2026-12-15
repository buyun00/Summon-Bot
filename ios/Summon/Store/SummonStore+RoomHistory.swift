import Foundation

extension SummonStore {
    func selectRoom(_ id: String) async {
        ensureRoomActive(id)
        await loadRoom(id)
    }

    func canLoadOlder(_ id: String) -> Bool { cursors[id] != nil }

    typealias TaskSnapshot = (cursor: String, records: [SummonJSONValue], tasks: [SummonRoomTask])

    func loadRoom(_ id: String, older: Bool = false) async {
        guard protocolReady, let client else { return }
        if older {
            guard olderReads.insert(id).inserted else { return }
        } else if !roomReads.insert(id).inserted {
            latestReadsWaiting.insert(id)
            return
        }
        let connection = connectionGeneration, node = nodeGeneration, requestedEpoch = historyEpoch
        defer {
            if connection == connectionGeneration, node == nodeGeneration {
                if older { olderReads.remove(id) }
                else {
                    roomReads.remove(id)
                    if latestReadsWaiting.remove(id) != nil, activeRoomID == id { scheduleActiveRoomRefresh(id, delayMs: 0) }
                }
            }
        }
        let cursor = older ? cursors[id] : nil
        if older && cursor == nil { return }
        let previousTasks = taskSnapshots[id]
        let suffix = cursor.map { "?taskSync=1&cursor=\(SummonAPIClient.component($0))" }
            ?? ("?active=1&taskSync=1" + (previousTasks.map { "&sinceTask=" + SummonAPIClient.component($0.cursor) } ?? ""))
        do {
            let snapshot = try await client.request(SummonRoomSnapshot.self, path: Self.roomPath(id) + "/messages" + suffix)
            guard connection == connectionGeneration, node == nodeGeneration, !Task.isCancelled else { return }
            guard snapshot.room.id == id, room(id: id) != nil || activeRoomID == id else { return }
            if older && (cursor != cursors[id] || requestedEpoch != historyEpoch) { return }
            if snapshot.historyEpoch != historyEpoch {
                guard requestedEpoch == historyEpoch, !older else { return }
                resetRoomHistory(to: snapshot.historyEpoch)
                scheduleRefresh()
            }
            let sortedMessages = mergeMessages(snapshot, for: id, older: older)
            if !older {
                applyCurrentRoom(snapshot, for: id, previousTasks: previousTasks, messages: sortedMessages)
            }
            acknowledgeMessages(in: snapshot, for: id)
        } catch {
            if connection == connectionGeneration, node == nodeGeneration, id == activeRoomID, !Task.isCancelled { handle(error) }
        }
    }

    func updateTaskSnapshot(_ snapshot: SummonRoomSnapshot, for id: String,
                            previousTasks: TaskSnapshot?, nextTasks: inout [SummonRoomTask]) {
        do {
            if let wsTasks = snapshot.work_state?.tasks {
                nextTasks = wsTasks
                if let full = snapshot.tasks, let cursor = snapshot.taskCursor {
                    taskSnapshots[id] = (cursor, full, nextTasks)
                }
            } else if let full = snapshot.tasks {
                nextTasks = try JSONDecoder().decode([SummonRoomTask].self, from: JSONEncoder().encode(full))
                taskSnapshots[id] = snapshot.taskCursor.map { ($0, full, nextTasks) }
            } else if let previousTasks, let patches = snapshot.taskPatches, let cursor = snapshot.taskCursor {
                if patches.isEmpty {
                    nextTasks = previousTasks.tasks
                    taskSnapshots[id] = (cursor, previousTasks.records, nextTasks)
                } else {
                    let records = try patches.reduce(previousTasks.records) { try $1.apply(to: $0) }
                    nextTasks = try JSONDecoder().decode([SummonRoomTask].self, from: JSONEncoder().encode(records))
                    taskSnapshots[id] = (cursor, records, nextTasks)
                }
            }
        } catch {
            taskSnapshots[id] = nil
            if previousTasks != nil { latestReadsWaiting.insert(id) }
        }
    }

    nonisolated static func messageOrder(_ a: SummonMessage, _ b: SummonMessage) -> Bool {
        if a.createdAt == b.createdAt, let first = a.sequence, let second = b.sequence, first != second { return first < second }
        return (a.createdAt ?? "", a.id) < (b.createdAt ?? "", b.id)
    }
}
