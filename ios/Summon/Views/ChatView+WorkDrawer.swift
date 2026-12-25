import SwiftUI

extension ChatView {
    var workPanelDrawer: some View {
        let data = ChatWorkProjection(
            store: store, roomTasks: chatData.roomTasks, roomWorkState: roomWorkState,
            roomExecutions: { self.chatData.roomExecutions }, activeBotItems: { self.chatData.activeBotItems }
        ).buildWorkDrawerData()
        return ChatWorkDrawer(
            store: store, roomID: roomID, reduceMotion: reduceMotion, data: data,
            localError: $localError, expandedDoneStageTaskIDs: $expandedDoneStageTaskIDs,
            confirmStopRoom: $confirmStopRoom,
            onStop: { task in
                confirmStopTask = task
                showStopTaskConfirm = true
            },
            onPrompt: { prompt in
                let targetID = chatData.visibleMessages.first(where: { $0.id == prompt.message_id })?.stableListID ?? prompt.message_id
                executionsExpanded = false
                quoteScrollID = targetID
            }
        ).content
    }
}

@MainActor
private struct ChatWorkDrawer {
    let store: SummonStore
    let roomID: String
    let reduceMotion: Bool
    let data: WorkDrawerData
    @Binding var localError: String?
    @Binding var expandedDoneStageTaskIDs: Set<String>
    @Binding var confirmStopRoom: Bool
    let onStop: (SummonRoomTask) -> Void
    let onPrompt: (SummonOpenPrompt) -> Void

    private static func formatCompactNextDue(_ ms: Double?) -> String {
        guard let ms, ms > 0 else { return "" }
        let diffSec = max(0, (ms - Date().timeIntervalSince1970 * 1000) / 1000)
        if diffSec < 60 { return "即将执行" }
        let min = Int((diffSec / 60).rounded())
        if min < 60 { return "\(min)m 后" }
        let h = min / 60
        let rem = min % 60
        return rem > 0 ? "\(h)h \(rem)m 后" : "\(h)h 后"
    }

    private static func formatGoalProgress(_ task: SummonRoomTask) -> String {
        if let total = task.gate?.total, total > 0 {
            return "\(min(total, task.gate?.current ?? 0))/\(total)"
        }
        if task.steps.count > 1 {
            if task.status == "completed" {
                let doneOnly = task.steps.filter { $0.status == "done" }.count
                let skippedOnly = task.steps.filter { $0.status == "skipped" }.count
                if doneOnly == task.steps.count { return "\(task.steps.count)/\(task.steps.count) 阶段" }
                return skippedOnly > 0
                    ? "已结案 · 完成 \(doneOnly)/\(task.steps.count)（跳过 \(skippedOnly)）"
                    : "已结案 · 完成 \(doneOnly)/\(task.steps.count)"
            }
            let activeIdx = task.progress?.current_step_index ?? min(task.steps.count, task.doneCount + 1)
            return "阶段 \(activeIdx)/\(task.steps.count)"
        }
        if let total = task.progress?.total, total > 1 {
            if task.status == "completed" {
                let done = task.progress?.done ?? total
                return done >= total ? "\(total)/\(total) 阶段" : "已结案 · 完成 \(done)/\(total)"
            }
            let activeIdx = task.progress?.current_step_index ?? min(total, (task.progress?.done ?? 0) + 1)
            return "阶段 \(activeIdx)/\(total)"
        }
        return ""
    }

    @ViewBuilder
    var content: some View {
        if !data.goals.isEmpty || !data.looseExecs.isEmpty || !data.fallbackLive.isEmpty || !data.openPrompts.isEmpty || !data.wakeups.isEmpty {
            let multiGoal = data.goals.count > 1
            let hasMoreThanOne = multiGoal || (data.goals.count + data.looseExecs.count) > 1 || !data.wakeups.isEmpty
            let singleGoal = data.goals.count == 1 ? data.goals[0].task : nil
            let singleGoalIdle = singleGoal.map { $0.status == "waiting" && !$0.isGateLocked && data.goals[0].matchedCount == 0 } ?? false

            VStack(alignment: .leading, spacing: 8) {
                if let prompt = data.openPrompts.first {
                    workPromptButton(prompt)
                }

                let drawerBody = VStack(alignment: .leading, spacing: 8) {
                    workGoalSections(data, multiGoal: multiGoal, singleGoal: singleGoal,
                                     singleGoalIdle: singleGoalIdle, hasMoreThanOne: hasMoreThanOne)
                    otherExecutions(data, hasMoreThanOne: hasMoreThanOne)
                }

                ViewThatFits(in: .vertical) {
                    drawerBody
                    ScrollView {
                        drawerBody
                    }
                    .frame(height: 280)
                }
                .frame(maxHeight: 280)
                scheduledWakeups(data.wakeups)
                workTaskActions(data)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
            .padding(.horizontal, 14)
            .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 8)))
        }
    }

    @ViewBuilder
    private func workPromptButton(_ prompt: SummonOpenPrompt) -> some View {
        Button {
            onPrompt(prompt)
        } label: {
            HStack(spacing: 6) {
                WorkStatusDot(isWarn: true, isLive: false, reduceMotion: reduceMotion)
                Text("待你确认 · \(prompt.title?.isEmpty == false ? prompt.title! : (prompt.preview?.isEmpty == false ? prompt.preview! : "点击查看"))")
                    .summonFont(.caption, weight: .medium)
                    .foregroundStyle(SummonTheme.warn)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text("查看 ›")
                    .summonFont(.caption2, weight: .medium)
                    .foregroundStyle(SummonTheme.warn.opacity(0.85))
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(SummonTheme.warn.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
            .overlay {
                RoundedRectangle(cornerRadius: 10).stroke(SummonTheme.warn.opacity(0.28), lineWidth: 0.7)
            }
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func workGoalSections(_ data: WorkDrawerData, multiGoal: Bool, singleGoal: SummonRoomTask?,
                                  singleGoalIdle: Bool, hasMoreThanOne: Bool) -> some View {
        ForEach(Array(data.goals.enumerated()), id: \.element.id) { idx, model in
            if idx > 0 { Divider().opacity(0.5) }
            workGoalSectionView(
                model,
                isMultiGoal: multiGoal,
                showTopMenu: idx == 0,
                singleGoal: singleGoal,
                singleGoalIdle: singleGoalIdle,
                hasMoreThanOne: hasMoreThanOne,
                isGateLocked: data.lockedTask != nil
            )
        }
    }

    @ViewBuilder
    private func otherExecutions(_ data: WorkDrawerData, hasMoreThanOne: Bool) -> some View {
        if !data.looseExecs.isEmpty {
            if !data.goals.isEmpty { Divider().opacity(0.5) }
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(data.goals.isEmpty ? "正在执行" : "其他活进程")
                        .summonFont(.caption, weight: .semibold)
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 4)
                    if data.goals.isEmpty {
                        workOverflowMenu(
                            singleGoal: nil,
                            singleGoalIdle: false,
                            hasMoreThanOne: hasMoreThanOne,
                            isGateLocked: data.lockedTask != nil
                        )
                    }
                }
                ForEach(data.looseExecs) { ex in
                    workLiveExecRowView(ex, indented: false)
                }
            }
        }

        if !data.fallbackLive.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(data.fallbackLive.enumerated()), id: \.element.id) { idx, item in
                    HStack(spacing: 6) {
                        WorkStatusDot(isWarn: false, isLive: true, reduceMotion: reduceMotion)
                        Text("\(item.name) · \(item.status)")
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        if idx == 0 && data.goals.isEmpty && data.looseExecs.isEmpty {
                            workOverflowMenu(
                                singleGoal: nil,
                                singleGoalIdle: false,
                                hasMoreThanOne: hasMoreThanOne,
                                isGateLocked: false
                            )
                        }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
    }

    @ViewBuilder
    private func scheduledWakeups(_ wakeups: [SummonRoomWorkWakeup]) -> some View {
        if !wakeups.isEmpty {
            Divider()
            VStack(alignment: .leading, spacing: 6) {
                ForEach(wakeups) { w in
                    let label = (w.note?.isEmpty == false ? w.note! : "\(w.bot_name ?? "") 定时提醒")
                    let due = Self.formatCompactNextDue(w.next_due)
                    HStack(spacing: 8) {
                        Text(due.isEmpty ? "⏰ \(label)" : "⏰ \(label) · \(due)")
                            .summonFont(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Button("关闭") {
                            Task {
                                do { try await store.pauseRoomWakeup(roomID, wakeup: w); localError = nil }
                                catch { localError = error.localizedDescription }
                            }
                        }
                        .summonFont(.caption2, weight: .medium)
                        .foregroundStyle(.secondary)
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func workTaskActions(_ data: WorkDrawerData) -> some View {
        if let locked = data.lockedTask {
            Button {
                Task {
                    do {
                        try await store.approveRoomGate(
                            roomID,
                            taskID: locked.id,
                            gateID: locked.gate?.gate_id,
                            goalRevision: locked.goal_revision,
                            revision: locked.revision,
                            stageID: locked.gate?.stage_id
                        )
                        localError = nil
                    }
                    catch { localError = error.localizedDescription }
                }
            } label: {
                Text("继续下一阶段")
                    .summonFont(.caption, weight: .semibold)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .background(SummonTheme.ok, in: RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
        } else if let stalled = data.stalledTask {
            Button {
                Task {
                    do {
                        try await store.resumeRoomTask(
                            roomID,
                            taskID: stalled.id,
                            goalRevision: stalled.goal_revision,
                            revision: stalled.revision
                        )
                        localError = nil
                    }
                    catch { localError = error.localizedDescription }
                }
            } label: {
                Text("继续")
                    .summonFont(.caption, weight: .semibold)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .background(SummonTheme.ok, in: RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private func workOverflowMenu(singleGoal: SummonRoomTask?, singleGoalIdle: Bool, hasMoreThanOne: Bool, isGateLocked: Bool) -> some View {
        Menu {
            if let singleGoal, singleGoalIdle || hasMoreThanOne {
                Button(singleGoalIdle ? (hasMoreThanOne ? "关闭此项" : "关闭任务") : "取消当前项", role: .destructive) {
                    onStop(singleGoal)
                }
            }
            Button(
                isGateLocked ? "结束任务" : (singleGoalIdle ? (hasMoreThanOne ? "停止全部" : "停止本群") : (hasMoreThanOne ? "停止全部" : "停止任务")),
                role: .destructive
            ) {
                confirmStopRoom = true
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.secondary)
                .frame(width: 26, height: 24)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("更多操作")
    }

    @ViewBuilder
    private func workLiveExecRowView(_ exec: WorkLiveExecItem, indented: Bool) -> some View {
        HStack(spacing: 6) {
            WorkStatusDot(isWarn: exec.isWarn, isLive: exec.isLive, reduceMotion: reduceMotion)
            Text("\(exec.actorName) · \(exec.summaryText)")
                .summonFont(.caption)
                .foregroundStyle(exec.isWarn ? SummonTheme.warn : .secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            if exec.isLive, let startedAt = exec.startedAtMs, startedAt > 0 {
                WorkElapsedClockText(startedAtMs: startedAt)
            }
        }
        .padding(.vertical, 3)
        .padding(.leading, indented ? 12 : 2)
    }

    @ViewBuilder
    private func workGoalSectionView(
        _ model: WorkGoalModel,
        isMultiGoal: Bool,
        showTopMenu: Bool,
        singleGoal: SummonRoomTask?,
        singleGoalIdle: Bool,
        hasMoreThanOne: Bool,
        isGateLocked: Bool
    ) -> some View {
        let task = model.task
        let steps = task.steps
        let livenessState = task.liveness?.state ?? (!model.displayExecs.isEmpty ? "working" : (task.status == "waiting" ? "waiting" : "idle"))
        let isGoalLive = livenessState == "working" && !task.isGateLocked && task.status != "completed"
        let isGoalWarn = task.status != "completed" && !isGoalLive
        let progText = Self.formatGoalProgress(task)
        let isIdleWaiting = task.status == "waiting" && !task.isGateLocked && model.matchedCount == 0

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                WorkStatusDot(isWarn: isGoalWarn, isLive: isGoalLive, reduceMotion: reduceMotion)
                Text(task.title)
                    .summonFont(.footnote, weight: .semibold)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                if !progText.isEmpty {
                    Text(progText)
                        .summonFont(.caption2, weight: .medium)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                Spacer(minLength: 4)
                if isMultiGoal {
                    Button(isIdleWaiting ? "关闭" : "取消") {
                        onStop(task)
                    }
                    .summonFont(.caption2, weight: .medium)
                    .foregroundStyle(.secondary)
                    .buttonStyle(.plain)
                }
                if showTopMenu {
                    workOverflowMenu(
                        singleGoal: singleGoal,
                        singleGoalIdle: singleGoalIdle,
                        hasMoreThanOne: hasMoreThanOne,
                        isGateLocked: isGateLocked
                    )
                }
            }

            if task.status == "completed" {
                let hasIncomplete = steps.contains { $0.status != "done" }
                Text(hasIncomplete && !steps.isEmpty ? "✓ 已结案（保留未完成/跳过阶段真实状态）" : "✓ 已完成交付")
                    .summonFont(.caption)
                    .foregroundStyle(SummonTheme.ok)
                    .padding(.leading, 13)
                if hasIncomplete && !steps.isEmpty {
                    workStages(model, isGoalWarn: false, livenessState: livenessState)
                }
            } else if steps.count > 1 {
                workStages(model, isGoalWarn: isGoalWarn, livenessState: livenessState)
            } else {
                workActiveStageInnerView(task: task, displayExecs: model.displayExecs, livenessState: livenessState)
                    .padding(.leading, 12)
            }
        }
        .padding(.vertical, 3)
    }

    @ViewBuilder
    private func workStages(_ model: WorkGoalModel, isGoalWarn: Bool, livenessState: String) -> some View {
        let task = model.task
        let steps = task.steps
        let doneStages = steps.filter { $0.status == "done" }
        let skippedStages = steps.filter { $0.status == "skipped" }
        let inProgressStages = steps.filter { $0.status == "in_progress" }
        let blockedOrWaitingStages = steps.filter { $0.status == "waiting" || $0.status == "blocked" }
        let activeStages = inProgressStages + blockedOrWaitingStages
        let pendingStages = steps.filter { $0.status == "pending" }
        let doneExpanded = expandedDoneStageTaskIDs.contains(task.id)

        VStack(alignment: .leading, spacing: 5) {
            if !activeStages.isEmpty {
                currentStages(activeStages, model: model, isGoalWarn: isGoalWarn, livenessState: livenessState)
            } else {
                workActiveStageInnerView(task: task, displayExecs: model.displayExecs, livenessState: livenessState)
            }

            if !pendingStages.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(pendingStages) { st in
                        HStack(spacing: 5) {
                            Text("○")
                                .foregroundStyle(.tertiary)
                            Text(st.title)
                                .foregroundStyle(Color.secondary.opacity(0.85))
                                .lineLimit(1)
                            if let hint = st.gate_hint, !hint.isEmpty {
                                Text(hint)
                                    .summonFont(.caption2)
                                    .foregroundStyle(SummonTheme.warn)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1)
                                    .background(SummonTheme.warn.opacity(0.12), in: Capsule())
                            }
                        }
                        .summonFont(.caption)
                    }
                }
                .padding(.top, 1)
            }

            if !skippedStages.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(skippedStages) { st in
                        HStack(spacing: 5) {
                            Text("⊘")
                                .foregroundStyle(.tertiary)
                            Text("\(st.title)（已跳过）")
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        .summonFont(.caption)
                    }
                }
                .padding(.top, 1)
            }

            completedStages(doneStages, for: task.id, expanded: doneExpanded)
        }
        .padding(.leading, 12)
    }

    @ViewBuilder
    private func completedStages(_ doneStages: [SummonTaskStep], for taskID: String, expanded doneExpanded: Bool) -> some View {
        if !doneStages.isEmpty {
            if doneStages.count == 1 && !doneExpanded {
                HStack(spacing: 5) {
                    Text("✓").foregroundStyle(SummonTheme.ok)
                    Text(doneStages[0].title).foregroundStyle(.secondary).lineLimit(1)
                }
                .summonFont(.caption)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.16)) {
                            if doneExpanded { expandedDoneStageTaskIDs.remove(taskID) }
                            else { expandedDoneStageTaskIDs.insert(taskID) }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Text("✓").foregroundStyle(SummonTheme.ok)
                            Text("已完成 \(doneStages.count) 个阶段")
                                .foregroundStyle(.secondary)
                            Text(doneExpanded ? "▾" : "▸")
                                .foregroundStyle(.tertiary)
                            Spacer(minLength: 4)
                        }
                        .summonFont(.caption)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if doneExpanded {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(doneStages) { st in
                                HStack(spacing: 5) {
                                    Text("✓").foregroundStyle(SummonTheme.ok.opacity(0.85))
                                    Text(st.title).foregroundStyle(.secondary).lineLimit(1)
                                }
                                .summonFont(.caption2)
                            }
                        }
                        .padding(.leading, 12)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func currentStages(_ activeStages: [SummonTaskStep], model: WorkGoalModel,
                               isGoalWarn: Bool, livenessState: String) -> some View {
        let hasAnyWarn = isGoalWarn || activeStages.contains { $0.status == "waiting" || $0.status == "blocked" }
        VStack(alignment: .leading, spacing: 4) {
            ForEach(activeStages) { stage in
                let ownerLabel: String = {
                    guard let oid = stage.owner, !oid.isEmpty, oid != "user" else { return "" }
                    return store.name(for: oid)
                }()
                let stageWarn = stage.status != "in_progress" || isGoalWarn
                HStack(spacing: 6) {
                    Text("●")
                        .font(.system(size: 8))
                        .foregroundStyle(stageWarn ? SummonTheme.warn : SummonTheme.ok)
                    Text(stage.title)
                        .summonFont(.caption, weight: .semibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if !ownerLabel.isEmpty {
                        Text(ownerLabel)
                            .summonFont(.caption2)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if let hint = stage.gate_hint, !hint.isEmpty {
                        Text(hint)
                            .summonFont(.caption2)
                            .foregroundStyle(SummonTheme.warn)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(SummonTheme.warn.opacity(0.12), in: Capsule())
                    }
                }
            }
            workActiveStageInnerView(task: model.task, displayExecs: model.displayExecs, livenessState: livenessState)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 7)
        .background(SummonTheme.background.opacity(0.55), in: RoundedRectangle(cornerRadius: 10))
        .overlay {
            RoundedRectangle(cornerRadius: 10)
                .stroke(hasAnyWarn ? SummonTheme.warn.opacity(0.32) : SummonTheme.bubbleStroke, lineWidth: 0.7)
        }
    }

    @ViewBuilder
    private func workActiveStageInnerView(task: SummonRoomTask, displayExecs: [WorkLiveExecItem], livenessState: String) -> some View {
        if !displayExecs.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(displayExecs) { ex in
                    workLiveExecRowView(ex, indented: true)
                }
            }
        } else if task.isGateLocked {
            Text("● \(task.gate?.reason?.isEmpty == false ? task.gate!.reason! : "已完成当前阶段，等你确认")")
                .summonFont(.caption)
                .foregroundStyle(SummonTheme.warn)
                .lineLimit(2)
                .padding(.leading, 12)
        } else if task.isStalled || livenessState == "stalled" || livenessState == "quiet" {
            let mins = max(1, Int((task.liveness?.silent_ms ?? 120_000) / 60_000))
            Text("无运行进程 · \(mins) 分钟没动静")
                .summonFont(.caption)
                .foregroundStyle(SummonTheme.warn)
                .padding(.leading, 12)
        } else if task.status == "waiting" {
            Text(task.waiting_reason?.isEmpty == false ? task.waiting_reason! : "等待中")
                .summonFont(.caption)
                .foregroundStyle(SummonTheme.warn)
                .lineLimit(2)
                .padding(.leading, 12)
        } else if let summary = task.live_summary, !summary.isEmpty {
            Text(summary)
                .summonFont(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .padding(.leading, 12)
        }
    }
}
