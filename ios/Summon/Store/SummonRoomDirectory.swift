import Foundation

extension Array where Element == SummonRoom {
    mutating func upsertRoomRecord(_ room: SummonRoom) {
        if let index = firstIndex(where: { $0.id == room.id }) {
            self[index] = room
        } else {
            append(room)
        }
    }

    mutating func retainPrompts(in roomID: String, matching keep: (SummonPendingPrompt) -> Bool) {
        guard let idx = firstIndex(where: { $0.id == roomID }) else { return }
        let remaining = (self[idx].pending_prompts ?? []).filter(keep)
        self[idx].pending_prompts = remaining.isEmpty ? nil : remaining
        self[idx].pending_prompt = remaining.first
    }
}
