import Foundation
import Observation

// One per store. The room directory and work state stay on SummonStore.
@MainActor
@Observable
final class SummonMessageHistory {
    private var messageHistory: [String: [SummonMessage]] = [:]
    private var deliveries: [String: [SummonDelivery]] = [:]
    private var messageSummaries: [String: [SummonMessageSummary]] = [:]
    private(set) var cursors: [String: String] = [:]
    private(set) var roomMessageStates: [String: [String: SummonJSONValue]] = [:]

    func reset() {
        messageHistory = [:]
        deliveries = [:]
        messageSummaries = [:]
        cursors = [:]
        roomMessageStates = [:]
    }

    func confirmedMessages(in roomID: String) -> [SummonMessage] {
        messageHistory[roomID] ?? []
    }

    func mergeMessages(_ snapshot: SummonRoomSnapshot, for id: String, older: Bool) -> [SummonMessage] {
        let cached = messageHistory[id] ?? []
        let pageIDs = Set(snapshot.messages.map(\.id))
        let retainCache = older || cached.contains { pageIDs.contains($0.id) }
        var byID: [String: SummonMessage] = [:]
        if retainCache { for message in cached { byID[message.id] = message } }
        for message in snapshot.messages { byID[message.id] = message }
        let sortedMessages = byID.values.sorted(by: Self.messageOrder)
        messageHistory[id] = sortedMessages
        let oldest = sortedMessages.first?.id
        if older || oldest == snapshot.messages.first?.id { cursors[id] = snapshot.cursor }
        deliveries.merge(snapshot.deliveries ?? [:]) { _, new in new }
        messageSummaries.merge(snapshot.summaries ?? [:]) { _, new in new }
        if let states = snapshot.messageStates {
            var merged = retainCache ? (roomMessageStates[id] ?? [:]) : [:]
            merged.merge(states) { _, new in new }
            roomMessageStates[id] = merged
        } else if !retainCache && !older {
            roomMessageStates[id] = [:]
        }
        return sortedMessages
    }

    nonisolated static func messageOrder(_ a: SummonMessage, _ b: SummonMessage) -> Bool {
        if a.createdAt == b.createdAt, let first = a.sequence, let second = b.sequence, first != second { return first < second }
        return (a.createdAt ?? "", a.id) < (b.createdAt ?? "", b.id)
    }

    func clearAwaitingReplies(in roomID: String) {
        if var history = messageHistory[roomID] {
            for idx in history.indices where !history[idx].isOwn && history[idx].prompt == nil && history[idx].awaitingReply == true {
                history[idx].awaitingReply = false
            }
            messageHistory[roomID] = history
        }
    }

    func recordDelivery(_ receipt: SummonReceipt) {
        deliveries[receipt.message.id] = receipt.deliveries
    }

    func makeSnapshot(endpoint: String, activeNodeID: String?, historyEpoch: String?, bots: [SummonBot],
                      rooms: [SummonRoom], shelvedRooms: [SummonRoom], lastSyncAt: Date?) -> SummonStore.LocalSnapshot {
        let trimmedHistory = messageHistory.mapValues { Array($0.suffix(100)) }
        let keptMessageIDs = Set(trimmedHistory.values.flatMap { $0.map(\.id) })
        let trimmedSummaries = messageSummaries.filter { keptMessageIDs.contains($0.key) }
        let cachedRooms = rooms.map { room in
            var cached = room
            cached.activities = nil
            cached.work_state = nil
            return cached
        }
        let cachedShelved = shelvedRooms.map { room in
            var cached = room
            cached.activities = nil
            cached.work_state = nil
            return cached
        }
        return SummonStore.LocalSnapshot(endpoint: endpoint, nodeID: activeNodeID, historyEpoch: historyEpoch, bots: bots, rooms: cachedRooms,
            shelvedRooms: cachedShelved.isEmpty ? nil : cachedShelved,
            messageHistory: trimmedHistory, summaries: trimmedSummaries.isEmpty ? nil : trimmedSummaries, savedAt: lastSyncAt ?? Date())
    }

    func restore(_ saved: SummonStore.LocalSnapshot) {
        messageHistory.merge(saved.messageHistory) { _, latest in latest }
        if let savedSummaries = saved.summaries { messageSummaries.merge(savedSummaries) { _, latest in latest } }
    }
}
