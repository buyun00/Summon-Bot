import Foundation

extension SummonStore {
    private static let workingExecutionStatuses: Set<String> = [
        "opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"
    ]

    func workingBotIDsForRoom(_ id: String) -> Set<String> {
        guard room(id: id)?.isArchived == false else { return [] }
        var ids = Set<String>()
        for activity in activitiesForRoom(id) where activity.isWorking {
            if bot(id: activity.bot_id)?.isPaused != true {
                ids.insert(activity.bot_id)
            }
        }
        let execs = workStateForRoom(id)?.live_executions ?? activeExecutionsForRoom(id)
        for exec in execs where Self.workingExecutionStatuses.contains(exec["status"].stringValue) {
            if let botID = exec["execution_actor"]["id"].string ?? exec["bot_id"].string,
               !botID.isEmpty,
               bot(id: botID)?.isPaused != true {
                ids.insert(botID)
            }
        }
        if let opt = optimisticWorkForRoom(id), bot(id: opt.botID)?.isPaused != true {
            ids.insert(opt.botID)
        }
        return ids
    }

    func isBotWorking(_ botID: String, in roomID: String) -> Bool {
        guard room(id: roomID)?.isArchived == false else { return false }
        guard bot(id: botID)?.isPaused != true else { return false }
        if let opt = optimisticWorkForRoom(roomID), opt.botID == botID { return true }
        if activitiesForRoom(roomID).contains(where: { $0.bot_id == botID && $0.isWorking }) { return true }
        let execs = workStateForRoom(roomID)?.live_executions ?? activeExecutionsForRoom(roomID)
        return execs.contains(where: { exec in
            Self.workingExecutionStatuses.contains(exec["status"].stringValue)
                && (exec["execution_actor"]["id"].string ?? exec["bot_id"].string) == botID
        })
    }

    func isBotWorking(_ botID: String) -> Bool {
        guard let target = bot(id: botID), !target.isPaused else { return false }
        if target.activity == "working" { return true }
        for r in rooms where !r.isArchived {
            if isBotWorking(botID, in: r.id) { return true }
        }
        return false
    }

    func botMotion(for botID: String, in roomID: String? = nil) -> String {
        guard let target = bot(id: botID) else { return "idle" }
        if target.isPaused { return "asleep" }
        if let roomID {
            if isBotWorking(botID, in: roomID) { return "work" }
        } else if isBotWorking(botID) {
            return "work"
        }
        if target.activity == "error" { return "failed" }
        return "idle"
    }

    func activitiesForRoom(_ id: String) -> [SummonRoomActivity] { room(id: id)?.activities ?? roomActivities[id] ?? [] }
    func workStateForRoom(_ id: String) -> SummonRoomWorkState? { roomWorkStates[id] ?? room(id: id)?.work_state }
    func tasksForRoom(_ id: String) -> [SummonRoomTask] {
        let list = workStateForRoom(id)?.tasks ?? roomTasks[id] ?? room(id: id)?.tasks ?? []
        return list.filter { $0.status != "cancelled" }
    }

    func decodeWorkState(from value: SummonJSONValue) -> SummonRoomWorkState? {
        guard case .object = value, let data = try? JSONEncoder().encode(value) else { return nil }
        return try? JSONDecoder().decode(SummonRoomWorkState.self, from: data)
    }

    func resumeRoomTask(_ roomID: String, taskID: String, goalRevision: Int? = nil, revision: Int? = nil) async throws {
        var payload: [String: SummonJSONValue] = ["action": .string("resume")]
        if let goalRevision { payload["goal_revision"] = .number(Double(goalRevision)) }
        if let revision { payload["revision"] = .number(Double(revision)) }
        let res = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(payload))
        if let ws = decodeWorkState(from: res["work_state"]) { applyWorkState(ws, for: roomID) }
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func stopRoomTask(_ roomID: String, taskID: String, pauseWakeups: Bool = true) async throws {
        let res = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(["action": .string("cancel"), "pause_wakeups": .bool(pauseWakeups)]))
        if let ws = decodeWorkState(from: res["work_state"]) { applyWorkState(ws, for: roomID) }
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func approveRoomGate(_ roomID: String, taskID: String, gateID: String? = nil, goalRevision: Int? = nil, revision: Int? = nil, stageID: String? = nil) async throws {
        var payload: [String: SummonJSONValue] = ["action": .string("approve_gate")]
        if let gateID, !gateID.isEmpty { payload["gate_id"] = .string(gateID) }
        if let goalRevision { payload["goal_revision"] = .number(Double(goalRevision)) }
        if let revision { payload["revision"] = .number(Double(revision)) }
        if let stageID, !stageID.isEmpty { payload["stage_id"] = .string(stageID) }
        let res = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(payload))
        if let ws = decodeWorkState(from: res["work_state"]) { applyWorkState(ws, for: roomID) }
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }
    func actOnMandate(_ mandateID: String, action: String, version: Int? = nil) async throws {
        var payload: [String: SummonJSONValue] = [:]
        if let version { payload["version"] = .number(Double(version)) }
        _ = try await request(path: "/api/mandates/\(SummonAPIClient.component(mandateID))/\(SummonAPIClient.component(action))", method: "POST", body: .object(payload))
        scheduleRefresh()
    }

    func pauseRoomWakeup(_ roomID: String, wakeup: SummonRoomWorkWakeup) async throws {
        _ = try await request(path: "/api/wakeups", method: "POST", body: .object([
            "bot": .string(wakeup.bot_id),
            "id": .string(wakeup.id),
            "revision": .number(Double(wakeup.revision ?? 1)),
            "enabled": .bool(false),
        ]))
        removeWakeup(wakeup, from: roomID)
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }

    func dismissTaskAlert(_ roomID: String, taskID: String) async throws {
        _ = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(["action": .string("dismiss_alert")]))
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }

    func clearRoomTask(_ roomID: String, taskID: String) async throws {
        let wasWaiting = (roomTasks[roomID] ?? []).first(where: { $0.id == taskID })?.isWaiting == true
        _ = try await request(path: Self.roomPath(roomID) + "/tasks/\(SummonAPIClient.component(taskID))", method: "POST", body: .object(["action": .string("clear")]))
        removeClearedTask(taskID, from: roomID, wasWaiting: wasWaiting)
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }

    func optimisticWorkForRoom(_ id: String) -> SummonOptimisticWork? {
        guard let work = optimisticRoomWork[id] else { return nil }
        if Date().timeIntervalSince(work.startedAt) > 12 { return nil }
        return work
    }
    func executionsForRoom(_ id: String) -> [SummonJSONValue] { roomExecutions[id] ?? [] }
    func activeExecutionsForRoom(_ id: String) -> [SummonJSONValue] {
        let live: Set<String> = ["opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"]
        return (roomExecutions[id] ?? []).filter { live.contains($0["status"].stringValue) }
    }
    func suspendedRunsForRoom(_ roomID: String) -> [SummonJSONValue] {
        roomSuspendedRuns[roomID] ?? []
    }
    func retrySuspendedRun(conversationID: String, runID: String?) async throws {
        var payload: [String: SummonJSONValue] = [
            "target": .object(["kind": .string("conversation"), "id": .string(conversationID)])
        ]
        if let runID, !runID.isEmpty { payload["run_id"] = .string(runID) }
        _ = try await request(path: "/api/executions/retry", method: "POST", body: .object(payload))
        scheduleRefresh()
    }
    func dismissSuspendedRun(roomID: String, botID: String?, runID: String?) async throws {
        var payload: [String: SummonJSONValue] = [:]
        if let runID, !runID.isEmpty { payload["run_id"] = .string(runID) }
        if let botID, !botID.isEmpty { payload["bot_id"] = .string(botID) }
        _ = try await request(path: Self.roomPath(roomID) + "/suspended/dismiss", method: "POST", body: .object(payload))
        scheduleActiveRoomRefresh(roomID, delayMs: 80)
        scheduleRefresh()
    }

    func submitPendingExecutionInput(target: SummonJSONValue, controlVersion: Int, requestId: String?, input: String) async throws {
        guard protocolReady else { throw SummonAPIError.invalidResponse }
        var body: [String: SummonJSONValue] = [
            "target": target,
            "kind": .string("reply"),
            "control_version": .number(Double(controlVersion)),
            "input": .string(input)
        ]
        if let requestId, !requestId.isEmpty { body["request_id"] = .string(requestId) }
        _ = try await request(
            path: "/api/executions/input",
            method: "POST",
            body: .object(body),
            clientID: Self.newID()
        )
        await refresh()
    }
}
