import Foundation
import Observation

@MainActor
@Observable
final class SummonDeliveryQueue {
    private(set) var pendingMessages: [SummonPendingMessage] = []
    private(set) var sendingRoomIDs: Set<String> = []

    func interrupt() {
        for index in pendingMessages.indices where pendingMessages[index].status == "sending" {
            pendingMessages[index].status = "failed"
            pendingMessages[index].error = "保存状态待确认。"
        }
        sendingRoomIDs.removeAll()
    }

    func resetPending() { pendingMessages = [] }
    func resetSending() { sendingRoomIDs.removeAll() }

    func enqueue(_ item: SummonPendingMessage) {
        pendingMessages.append(item)
    }

    func removeRejected(_ id: String) {
        pendingMessages.removeAll { $0.clientID == id }
    }

    func removePending(_ id: String) -> [SummonAttachment] {
        let removed = pendingMessages.filter { $0.clientID == id }.flatMap(\.attachments)
        pendingMessages.removeAll { $0.clientID == id }
        return removed
    }

    func acknowledge(_ snapshot: SummonRoomSnapshot, roomID id: String) -> [SummonAttachment] {
        let confirmed = Set(snapshot.messages.filter(\.isOwn).compactMap(\.clientId))
        let staged = pendingMessages.filter { $0.roomID == id && confirmed.contains($0.clientID) }.flatMap(\.attachments)
        pendingMessages.removeAll { $0.roomID == id && confirmed.contains($0.clientID) }
        return staged
    }

    func restorePending(_ composer: SummonStore.LocalComposer) {
        let ids = Set(composer.pendingMessages.map(\.id))
        pendingMessages = pendingMessages.filter { !ids.contains($0.id) } + composer.pendingMessages.map { entry in
            guard entry.status == "sending" || entry.status == "queued" else { return entry }
            var value = entry; value.status = "failed"; value.error = "上次发送的保存状态待确认。"; return value
        }
    }

    func beginDelivery(_ item: SummonPendingMessage) -> Bool {
        sendingRoomIDs.insert(item.roomID).inserted
    }

    func prepareDelivery(_ id: String, persistComposer: () -> Bool) -> Bool {
        updatePending(id) { $0.status = "sending"; $0.error = nil }
        guard persistComposer() else {
            updatePending(id) { $0.status = "failed"; $0.error = "本机发送记录无法保存。" }
            return false
        }
        return true
    }

    func endDelivery(_ item: SummonPendingMessage, id: String, protocolNotice: String?, persistComposer: () -> Bool) {
        sendingRoomIDs.remove(item.roomID)
        if pendingMessages.first(where: { $0.id == id })?.status == "sending" {
            updatePending(id) { $0.status = "failed"; $0.error = protocolNotice ?? "保存状态待确认。" }
            _ = persistComposer()
        }
    }

    func confirm(_ receipt: SummonReceipt, id: String) {
        updatePending(id) { $0.message = receipt.message; $0.status = "sent"; $0.error = nil }
    }

    func rejectDelivery(_ id: String, error: Error, submittingMessage: Bool,
                        persistComposer: () -> Bool, report: (String) -> Void, interrupt: (Error) -> Void) {
        if submittingMessage, case SummonAPIError.http(_, _, code: let code) = error, code == "plaintext_secret_blocked" {
            pendingMessages.removeAll { $0.clientID == id }
            report(error.localizedDescription)
            _ = persistComposer()
            return
        }
        var rejected = false
        if submittingMessage, case SummonAPIError.http(let status, _, _) = error { rejected = [400, 413, 415, 422].contains(status) }
        updatePending(id) { $0.status = rejected ? "rejected" : "failed"; $0.error = error.localizedDescription }
        _ = persistComposer()
        if (error as? SummonAPIError)?.interruptsProtocol == true { interrupt(error) }
    }

    private func updatePending(_ id: String, _ mutate: (inout SummonPendingMessage) -> Void) {
        if let index = pendingMessages.firstIndex(where: { $0.id == id }) { mutate(&pendingMessages[index]) }
    }
}
