import SwiftUI

extension ChatView {
    private struct HubLiveQuestion: Identifiable {
        let id: String
        let room: SummonRoom
        let pending: SummonPendingPrompt
    }

    private func isLegacySupersededHubCard(_ msg: SummonMessage) -> Bool {
        guard let card = msg.card else { return false }
        if card["superseded"].bool == true { return true }
        let kind = card["kind"].string ?? ""
        if kind == "idea" { return true }
        return false
    }

    private var hubLiveQuestions: [HubLiveQuestion] {
        guard isHub else { return [] }
        var out: [HubLiveQuestion] = []
        for r in (store.rooms + store.shelvedRooms) where !r.isArchived && !r.isHub {
            let list = r.pending_prompts ?? (r.pending_prompt.map { [$0] } ?? [])
            for p in list {
                out.append(HubLiveQuestion(id: "q:\(r.id):\(p.message_id)", room: r, pending: p))
            }
        }
        return out
    }

    private var hubLiveIdeas: [SummonJSONValue] {
        guard isHub else { return [] }
        return store.openIdeas
    }

    private var showHubLiveQuestions: Bool {
        isHub && (hubFilter == "all" || hubFilter == "question") && !hubLiveQuestions.isEmpty
    }

    private var showHubLiveIdeas: Bool {
        isHub && (hubFilter == "all" || hubFilter == "idea") && !hubLiveIdeas.isEmpty
    }

    var messages: [SummonMessage] { store.messagesForRoom(roomID) }
    var visibleMessages: [SummonMessage] {
        let foldedBySignpost: Set<String> = isHub
            ? Set(messages.flatMap { msg in
                msg.card?["kind"].string == "focus_handoff"
                    ? (msg.card?["folded_message_ids"].array?.compactMap(\.string) ?? [])
                    : []
            })
            : []
        return messages.filter { msg in
            if msg.isInternalOnly { return false }
            if !(msg.foldedIntoRoomId ?? "").isEmpty || foldedBySignpost.contains(msg.id) { return false }
            if isHub && isLegacySupersededHubCard(msg) { return false }
            if isHub && hubFilter != "all" {
                if hubFilter == "question" || hubFilter == "idea" { return false }
                return msg.card?["kind"].string == hubFilter
            }
            return true
        }
    }

    private var handoffsByTask: [String: [SummonTaskHandoff]] {
        var map: [String: [SummonTaskHandoff]] = [:]
        for task in roomTasks {
            if let list = task.handoffs, !list.isEmpty {
                map[task.id] = list
            }
        }
        for item in messages where item.isInternalOnly {
            guard let tid = item.taskId, !tid.isEmpty, let det = item.trimmedDetails else { continue }
            var list = map[tid] ?? []
            if !list.contains(where: { $0.id == item.id }) {
                list.append(SummonTaskHandoff(id: item.id, sender_id: item.senderId, sender_name: nil, details: det, mentions: item.mentions, created_at: item.createdAt))
                map[tid] = list
            }
        }
        return map
    }
    private var lastBotMsgIdByTask: [String: String] {
        var map: [String: String] = [:]
        for item in visibleMessages where !item.isOwn {
            if let tid = item.taskId, !tid.isEmpty {
                map[tid] = item.id
            }
        }
        return map
    }

    private func timelineRow(_ message: SummonMessage, previous: SummonMessage?, isFirst: Bool,
                             handoffMap: [String: [SummonTaskHandoff]], lastBotByTask: [String: String],
                             isLatestAvatarForSender: Bool = false) -> some View {
        let gapSeconds: TimeInterval?
        if let date = SummonDate.parse(message.createdAt), let prior = SummonDate.parse(previous?.createdAt) {
            gapSeconds = date.timeIntervalSince(prior)
        } else {
            gapSeconds = nil
        }
        let showTimeDivider = isFirst || (gapSeconds.map { $0 >= 300 } ?? false)
        let grouped = !showTimeDivider && message.card == nil && previous?.card == nil && previous?.senderId == message.senderId
            && (gapSeconds.map { (0...120).contains($0) } ?? true)
        let attachedHandoffs: [SummonTaskHandoff]
        if let tid = message.taskId, !tid.isEmpty, lastBotByTask[tid] == message.id {
            attachedHandoffs = handoffMap[tid] ?? []
        } else {
            attachedHandoffs = []
        }
        return VStack(spacing: 0) {
            if showTimeDivider {
                let label = SummonFormat.dividerTime(message.createdAt)
                if !label.isEmpty {
                    Text(label)
                        .summonFont(.caption2)
                        .foregroundStyle(.tertiary)
                        .frame(maxWidth: .infinity)
                        .padding(.top, isFirst ? 4 : 18)
                        .padding(.bottom, 12)
                }
            }
            if let card = message.card {
                HubCardRow(
                    message: message,
                    card: card,
                    roomID: roomID,
                    onReply: {
                        store.setDraftReply(message.id, for: roomID)
                        composing = true
                    },
                    onJumpRoom: onJumpRoom,
                    onError: { localError = $0 }
                )
                .padding(.top, showTimeDivider ? 0 : 12)
            } else {
                MessageRow(
                    message: message,
                    roomID: roomID,
                    previousID: previous?.id,
                    grouped: grouped,
                    attachedHandoffs: attachedHandoffs,
                    isLatestAvatarForSender: isLatestAvatarForSender
                ) {
                    store.setDraftReply(message.id, for: roomID)
                    composing = true
                }
                .padding(.top, showTimeDivider ? 0 : (grouped ? 6 : 16))
            }
        }
        .id(message.stableListID)
    }

    private var timelineRows: some View {
        let displayed = visibleMessages
        let handoffMap = handoffsByTask
        let lastBotByTask = lastBotMsgIdByTask
        var lastAvatarBySender: [String: String] = [:]
        for (idx, msg) in displayed.enumerated() where !msg.isOwn && msg.card == nil {
            let prev: SummonMessage? = idx > 0 ? displayed[idx - 1] : nil
            let gap: TimeInterval? = {
                if let d = SummonDate.parse(msg.createdAt), let p = SummonDate.parse(prev?.createdAt) {
                    return d.timeIntervalSince(p)
                }
                return nil
            }()
            let showDivider = idx == 0 || (gap.map { $0 >= 300 } ?? false)
            let isGrouped = !showDivider && prev?.card == nil && prev?.senderId == msg.senderId
                && (gap.map { (0...120).contains($0) } ?? true)
            if !isGrouped {
                lastAvatarBySender[msg.senderId] = msg.id
            }
        }
        let indexed = Array(displayed.enumerated())
        return ForEach(indexed, id: \.element.stableListID) { item in
            let previous: SummonMessage? = item.offset > 0 ? displayed[item.offset - 1] : nil
            let isLatest = lastAvatarBySender[item.element.senderId] == item.element.id
            return timelineRow(item.element, previous: previous, isFirst: item.offset == 0,
                               handoffMap: handoffMap, lastBotByTask: lastBotByTask,
                               isLatestAvatarForSender: isLatest)
                .onScrollVisibilityChange(threshold: 0.3) { isVisible in
                    if isVisible, let meta = item.element.effectiveDeliveryMeta {
                        store.noteVisibleDeliveryResult(roomID: roomID, meta: meta, sequence: item.element.sequence)
                    }
                }
        }
    }

    private struct TimelineGeometry: Equatable {
        let content: CGFloat
        let viewport: CGFloat
        let inset: CGFloat
        let atBottom: Bool
    }

    var chatScrollTimeline: some View {
        ScrollViewReader { proxy in
            timelineViewport(proxy)
        }
        .alert("停止本群全部工作？", isPresented: $confirmStopRoom) {
            stopRoomActions
        } message: {
            Text("在途任务和工作进程会立即结束。")
        }
    }

    @ViewBuilder
    private func timelineViewport(_ proxy: ScrollViewProxy) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                timelineContent(proxy)
            }
            .padding(.horizontal, 18).padding(.top, 18)
        }
        .scrollDismissesKeyboard(.interactively)
        .scrollEdgeEffectStyle(.soft, for: .all)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(nearBottom && !userScrolling ? .bottom : nil, for: .sizeChanges)
        .onScrollPhaseChange { _, phase in
            switch phase {
            case .tracking, .interacting, .decelerating:
                if !userScrolling { scrollGesture += 1 }
                userScrolling = true
            default: userScrolling = false
            }
        }
        .onScrollGeometryChange(for: TimelineGeometry.self) { geometry in
            TimelineGeometry(content: geometry.contentSize.height, viewport: geometry.containerSize.height,
                             inset: geometry.contentInsets.bottom,
                             atBottom: geometry.contentSize.height - geometry.visibleRect.maxY < 20)
        } action: { previous, current in
            if userScrolling { nearBottom = current.atBottom }
            else if nearBottom && (previous.content != current.content || previous.viewport != current.viewport || previous.inset != current.inset) {
                proxy.scrollTo("conversation-bottom", anchor: .bottom)
            }
        }
        .onChange(of: quoteScrollID) { _, id in
            guard let id else { return }
            nearBottom = false
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { proxy.scrollTo(id, anchor: .center) }
            quoteScrollID = nil
        }
        .onChange(of: sentRevision) { _, _ in
            nearBottom = true
            proxy.scrollTo("conversation-bottom", anchor: .bottom)
        }
        .onChange(of: visibleMessages.last?.stableListID) { _, _ in
            guard nearBottom && !userScrolling else { return }
            proxy.scrollTo("conversation-bottom", anchor: .bottom)
        }
        .overlay(alignment: .top) {
            topFade
        }
        .overlay(alignment: .bottom) {
            if !nearBottom && !visibleMessages.isEmpty {
                Button { nearBottom = true; withAnimation { proxy.scrollTo("conversation-bottom", anchor: .bottom) } } label: {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 14, weight: .semibold))
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .padding(.bottom, 2)
                .transition(.scale(scale: 0.85).combined(with: .opacity))
                .accessibilityLabel("回到最新消息")
            }
        }
    }

    @ViewBuilder
    private func timelineContent(_ proxy: ScrollViewProxy) -> some View {
        if visibleMessages.isEmpty && !showHubLiveQuestions && !showHubLiveIdeas && !store.isLoading {
            if isHub && hubFilter != "all" {
                VStack(spacing: 12) {
                    Text("当前没有该类型记录").summonFont(.subheadline).foregroundStyle(.secondary)
                    Button("查看全部") { hubFilter = "all" }.buttonStyle(.bordered)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 70)
            } else {
                ContentUnavailableView(
                    isHub ? "Summon" : "开始聊天",
                    systemImage: "bubble.left.and.text.bubble.right",
                    description: Text(isHub ? "随手问点什么、搜动态，或说“几天后提醒我…”" : "发一条消息给 \(title)。")
                )
                .padding(.top, 70)
            }
        }
        if store.canLoadOlder(roomID) {
            Button("加载更早消息") {
                let first = visibleMessages.first?.stableListID, gesture = scrollGesture
                nearBottom = false
                Task { @MainActor in
                    await store.loadRoom(roomID, older: true)
                    if let first, first != visibleMessages.first?.stableListID, gesture == scrollGesture, !nearBottom {
                        proxy.scrollTo(first, anchor: .top)
                    }
                }
            }
                .buttonStyle(.bordered).disabled(!store.protocolReady)
                .padding(.bottom, 12)
        }
        timelineRows
        if showHubLiveQuestions {
            ForEach(hubLiveQuestions) { item in
                HubQuestionBubbleRow(
                    sourceRoom: item.room,
                    pending: item.pending,
                    onJumpRoom: onJumpRoom,
                    onError: { localError = $0 }
                )
                .padding(.top, 14)
            }
        }
        if showHubLiveIdeas {
            ForEach(Array(hubLiveIdeas.enumerated()), id: \.offset) { _, idea in
                HubIdeaBubbleRow(
                    idea: idea,
                    onJumpRoom: onJumpRoom,
                    onError: { localError = $0 }
                )
                .padding(.top, 14)
            }
        }
        Color.clear.frame(height: 12).id("conversation-bottom").accessibilityHidden(true)
    }

    @ViewBuilder
    private var topFade: some View {
        LinearGradient(
            stops: [
                .init(color: SummonTheme.background.opacity(0.95), location: 0.0),
                .init(color: SummonTheme.background.opacity(0.76), location: 0.48),
                .init(color: SummonTheme.background.opacity(0.26), location: 0.80),
                .init(color: SummonTheme.background.opacity(0.0), location: 1.0)
            ],
            startPoint: .top,
            endPoint: .bottom
        )
        .frame(height: 118)
        .ignoresSafeArea(edges: .top)
        .allowsHitTesting(false)
    }

    @ViewBuilder
    private var stopRoomActions: some View {
        let hasWakeups = !(roomWorkState?.active_wakeups ?? []).isEmpty
        if hasWakeups {
            Button("停止并暂停定时提醒", role: .destructive) {
                stopRoom(pauseWakeups: true)
            }
            Button("仅停止当前工作", role: .destructive) {
                stopRoom(pauseWakeups: false)
            }
        } else {
            Button("停止全部", role: .destructive) {
                stopRoom(pauseWakeups: true)
            }
        }
        Button("取消", role: .cancel) {}
    }

    private func stopRoom(pauseWakeups: Bool) {
        Task {
            do {
                try await store.stopRoom(roomID, pauseWakeups: pauseWakeups)
                executionsExpanded = false
                localError = nil
            } catch { localError = error.localizedDescription }
        }
    }
}
