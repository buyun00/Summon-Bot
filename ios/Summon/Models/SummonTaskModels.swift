import Foundation

struct SummonTaskHandoff: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var sender_id: String
    var sender_name: String?
    var details: String
    var mentions: [String]?
    var created_at: String?
}

struct SummonTaskStep: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var title: String
    var owner: String?
    var status: String
    var note: String?
    var gate_hint: String? = nil
    var updated_at: String?
}

struct SummonTaskProgress: Codable, Equatable, Sendable {
    var done: Int?
    var total: Int?
    var current_step_id: String?
    var current_step_index: Int?
    var current_step_title: String?
    var current_step_owner: String?
    var current_step_status: String?
}

struct SummonTaskMilestone: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var text: String
    var kind: String?
    var at: String?
}

struct SummonTaskAlert: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var severity: String?
    var kind: String?
    var summary: String
    var suggested_action: String?
    var at: String?
    var resolved: Bool?
}

struct SummonTaskGate: Codable, Equatable, Sendable {
    var gate_id: String? = nil
    var gate_revision: Int? = nil
    var stage_id: String? = nil
    var total: Int?
    var current: Int?
    var label: String?
    var reason: String?
    var locked: Bool?

    var isLocked: Bool { locked == true }
}

struct SummonTaskLiveness: Codable, Equatable, Sendable {
    var state: String?
    var has_live_work: Bool?
    var live_session_count: Int?
    var silent_ms: Double?
    var activity_text: String?
}

struct SummonOpenPrompt: Codable, Identifiable, Equatable, Sendable {
    var message_id: String
    var kind: String?
    var title: String?
    var preview: String?
    var task_id: String?
    var sender_id: String?
    var sender_name: String?

    var id: String { message_id }
}

struct SummonRoomWorkWakeup: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var bot_id: String
    var bot_name: String?
    var task_id: String?
    var note: String?
    var interval_ms: Double?
    var next_due: Double?
    var revision: Int?
}

struct SummonRoomWorkSummary: Codable, Equatable, Sendable {
    var visible: Bool?
    var tone: String?
    var live: Bool?
    var title: String?
    var progress: String?
    var detail: String?
    var started_at: Double?
    var silent_ms: Double?
    var rail_pct: Double?

    var isVisible: Bool { visible == true }
    var isLive: Bool { live == true }
    var isWarn: Bool { tone == "warn" }
}

struct SummonRoomWorkState: Codable, Equatable, Sendable {
    var stop_epoch: Int?
    var tasks: [SummonRoomTask]?
    var live_executions: [SummonJSONValue]?
    var active_wakeups: [SummonRoomWorkWakeup]?
    var open_prompts: [SummonOpenPrompt]?
    var summary: SummonRoomWorkSummary?
}

struct SummonRoomTask: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var room_id: String
    var title: String
    var intent: String?
    var done_criteria: String?
    var status: String
    var runtime_status: String?
    var runtime_reason: String?
    var owner_bot_id: String?
    var live_summary: String?
    var live_summary_scope: String? = nil
    var progress: SummonTaskProgress? = nil
    var gate: SummonTaskGate? = nil
    var liveness: SummonTaskLiveness? = nil
    var session_ids: [String]? = nil
    var milestones: [SummonTaskMilestone]?
    var handoffs: [SummonTaskHandoff]?
    var alert: SummonTaskAlert?
    var waiting_reason: String?
    var awaiting_user: Bool? = nil
    var has_prompt: Bool? = nil
    var steps: [SummonTaskStep]
    var stalled: Bool?
    var stall_reason: String?
    var goal_revision: Int? = nil
    var revision: Int?
    var created_at: String?
    var updated_at: String?

    var isStalled: Bool { stalled == true }
    var isWaiting: Bool { status == "waiting" || status == "awaiting_user" }
    var isAwaitingUser: Bool { awaiting_user == true || status == "awaiting_user" || has_prompt == true || steps.contains(where: { $0.status == "awaiting_user" }) }
    var isGateLocked: Bool { gate?.isLocked == true }
    var effectiveRuntimeStatus: String? {
        if let rt = runtime_status, !rt.isEmpty { return rt }
        return nil
    }
    var hasUnresolvedAlert: Bool { alert != nil && alert?.resolved != true }
    var doneCount: Int { steps.filter { $0.status == "done" || $0.status == "skipped" }.count }
    var totalCount: Int { steps.count }
    var currentStep: SummonTaskStep? {
        steps.first { $0.status == "in_progress" }
            ?? steps.first { $0.status == "waiting" || $0.status == "blocked" }
            ?? steps.first { $0.status == "pending" }
            ?? steps.last
    }
    var currentStepIndex: Int {
        guard let active = currentStep, let idx = steps.firstIndex(where: { $0.id == active.id }) else {
            return totalCount
        }
        return idx + 1
    }
}
