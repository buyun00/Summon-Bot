import SwiftUI

struct WorkLiveExecItem: Identifiable {
    let id: String
    let actorName: String
    let summaryText: String
    let isWarn: Bool
    let isLive: Bool
    let isHeavy: Bool
    let startedAtMs: Double?
    let execRef: SummonReference?
}

struct WorkGoalModel: Identifiable {
    let task: SummonRoomTask
    let matchedCount: Int
    let displayExecs: [WorkLiveExecItem]
    var id: String { task.id }
}

typealias WorkDrawerData = (
    openPrompts: [SummonOpenPrompt],
    goals: [WorkGoalModel],
    looseExecs: [WorkLiveExecItem],
    fallbackLive: [ActiveBotItem],
    wakeups: [SummonRoomWorkWakeup],
    lockedTask: SummonRoomTask?,
    stalledTask: SummonRoomTask?
)

@MainActor
struct ChatWorkProjection {
    let store: SummonStore
    let roomTasks: [SummonRoomTask]
    let roomWorkState: SummonRoomWorkState?
    let roomExecutions: () -> [SummonJSONValue]
    let activeBotItems: () -> [ActiveBotItem]

    private static let liveExecutionStatuses: Set<String> = ["opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"]

    private static func executionEngineLabel(_ exec: SummonJSONValue) -> String {
        if exec["kind"].string == "conversation" { return "内部对话" }
        let engine = (exec["engine"].string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return engine.isEmpty ? "执行" : engine
    }

    private func makeLiveExecItem(_ ex: SummonJSONValue) -> WorkLiveExecItem {
        let exID = ex["execution_ref"]["id"].string ?? ex["id"].string ?? UUID().uuidString
        let botID = ex["execution_actor"]["id"].string ?? ex["bot_id"].string
        let eng = Self.executionEngineLabel(ex)
        let actorName = botID.map { store.name(for: $0) } ?? eng
        let status = ex["status"].stringValue
        let isWait = ["needs_input", "awaiting_input"].contains(status)
        let summaryText: String = {
            if isWait {
                if let r = ex["waiting_reason"].string, !r.isEmpty { return r }
                if let q = ex["pending_requests"].array?.first?["question"].string, !q.isEmpty { return q }
                return "等待输入"
            }
            if let ws = ex["work_summary"].string?.trimmingCharacters(in: .whitespacesAndNewlines), !ws.isEmpty { return ws }
            if let lp = ex["live_progress"].string?.trimmingCharacters(in: .whitespacesAndNewlines), !lp.isEmpty { return lp }
            return "\(eng) 运行中"
        }()
        let isHeavy = ex["is_heavy"].bool ?? true
        let startedAtMs = SummonDate.parse(ex["created_at"].string).map { $0.timeIntervalSince1970 * 1000 }
        return WorkLiveExecItem(
            id: exID,
            actorName: actorName,
            summaryText: summaryText,
            isWarn: isWait,
            isLive: !isWait,
            isHeavy: isHeavy,
            startedAtMs: !isWait ? startedAtMs : nil,
            execRef: SummonReference(ex["execution_ref"])
        )
    }

    func buildWorkDrawerData() -> WorkDrawerData {
        let tasks = roomTasks
        let openPrompts = roomWorkState?.open_prompts ?? []
        let rawLive = (roomWorkState?.live_executions ?? roomExecutions()).filter {
            Self.liveExecutionStatuses.contains($0["status"].stringValue)
                && $0["execution_ref"]["kind"].string == "session"
        }
        let sortedExecs = rawLive.sorted { lhs, rhs in
            let lTime = lhs["updated_at"].string ?? lhs["created_at"].string ?? ""
            let rTime = rhs["updated_at"].string ?? rhs["created_at"].string ?? ""
            return lTime > rTime
        }
        let wakeups = roomWorkState?.active_wakeups ?? []
        let lockedTask = tasks.first(where: { $0.isGateLocked })
        let stalledTask = lockedTask == nil ? tasks.first(where: { $0.isStalled }) : nil

        var boundSessionIDs = Set<String>()
        var goals: [WorkGoalModel] = []

        for task in tasks {
            let taskSessionSet = Set(task.session_ids ?? [])
            let matched = sortedExecs.filter { ex in
                if ex["task_id"].string == task.id { return true }
                if let rid = ex["execution_ref"]["id"].string, taskSessionSet.contains(rid) { return true }
                return false
            }
            for ex in matched {
                if let rid = ex["execution_ref"]["id"].string { boundSessionIDs.insert(rid) }
            }
            let items = matched.map { makeLiveExecItem($0) }
            let heavy = items.filter { $0.isHeavy }
            let displayExecs = !heavy.isEmpty ? heavy : Array(items.prefix(1))
            goals.append(WorkGoalModel(task: task, matchedCount: matched.count, displayExecs: displayExecs))
        }

        let unboundItems = sortedExecs.compactMap { ex -> WorkLiveExecItem? in
            guard let rid = ex["execution_ref"]["id"].string, !boundSessionIDs.contains(rid) else { return nil }
            return makeLiveExecItem(ex)
        }
        let heavyLoose = unboundItems.filter { $0.isHeavy }
        let looseExecs = !heavyLoose.isEmpty ? heavyLoose : unboundItems
        let fallbackLive = (goals.isEmpty && looseExecs.isEmpty) ? activeBotItems() : []

        return (openPrompts, goals, looseExecs, fallbackLive, wakeups, lockedTask, stalledTask)
    }
}
