import SwiftUI
import UIKit
import PhotosUI
import UniformTypeIdentifiers
import QuickLook
import ImageIO

struct ChatView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    let roomID: String
    var onJumpRoom: ((String) -> Void)? = nil
    @State private var hubFilter = "all"
    @State private var attachments: [SummonAttachment] = []
    @State private var showFiles = false
    @State private var showPhotos = false
    @State private var selectedPhotos: [PhotosPickerItem] = []
    @State private var staging = false
    @State private var showReferences = false
    @State private var showDetails = false
    @State private var showModels = false
    @State private var activeExecutionRef: SummonReference?
    @State private var executionsExpanded = false
    @State private var expandedDoneStageTaskIDs: Set<String> = []
    @State private var showExecutionHistory = false
    @State private var activityTickerIndex = 0
    @State private var lastWorkingTickerItem: ActiveBotItem?
    @State private var localError: String?
    @State private var quoteScrollID: String?
    @State private var nearBottom = true
    @State private var userScrolling = false
    @State private var scrollGesture = 0
    @State private var sentRevision = 0
    @State private var confirmStopRoom = false
    @State private var confirmStopTask: SummonRoomTask?
    @State private var showStopTaskConfirm = false
    @State private var collapsedPromptDockKeys: Set<String> = []
    @State private var composing = false
    @State private var activeMentionQuery: SummonMentionParser.ActiveQuery? = nil
    @State private var pendingMentionInsert: PendingMentionInsert? = nil
    @State private var composerTextOverflows = false

    fileprivate struct PendingMentionInsert: Equatable {
        let id = UUID()
        let botName: String
        let replaceRange: NSRange
    }

    private struct ActiveBotItem: Identifiable, Equatable {
        let id: String
        let bot: SummonBot?
        let name: String
        let status: String
        let ref: SummonReference?
    }

    private var room: SummonRoom? { store.room(id: roomID) }
    private var draftText: Binding<String> {
        Binding(get: { store.draft(for: roomID) }, set: { store.setDraft($0, for: roomID) })
    }
    private var files: [SummonAttachment] { store.draftAttachments[roomID] ?? [] }
    private var mentions: [String] { store.draftMentions[roomID] ?? [] }
    private var references: [SummonReference] { store.draftReferences[roomID] ?? [] }
    private var replyID: String? { store.draftReplies[roomID] }
    private var directBot: SummonBot? {
        guard let room, !room.isGroup else { return nil }
        return room.members.compactMap { store.bot(id: $0) }.first
    }
    private var roomBots: [SummonBot] {
        room?.members.compactMap { store.bot(id: $0) } ?? []
    }
    private var roomMentionTargets: [SummonMentionParser.Target] {
        roomBots.map { SummonMentionParser.Target(id: $0.id, name: $0.name, colorHex: $0.resolvedAvatar.color) }
    }
    private var mentionCandidates: [SummonBot] {
        guard let activeMentionQuery else { return [] }
        let q = activeMentionQuery.query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return roomBots.filter { bot in
            if q.isEmpty { return true }
            return bot.name.lowercased().contains(q)
                || (bot.role_id?.lowercased().contains(q) == true)
                || bot.id.lowercased().contains(q)
        }
    }
    private var title: String { room?.name ?? "聊天" }
    private var isHub: Bool { room?.isHub == true }
    private var hubFilterTitle: String {
        switch hubFilter {
        case "question": return "待处理"
        case "idea": return "建议"
        case "relay": return "通知"
        case "reminder": return "提醒"
        default: return "全部"
        }
    }
    private var roomWorkState: SummonRoomWorkState? { room?.isCompanion == true ? nil : store.workStateForRoom(roomID) }
    private var roomTasks: [SummonRoomTask] { room?.isCompanion == true ? [] : store.tasksForRoom(roomID) }
    private var activeTask: SummonRoomTask? { roomTasks.first }
    private var roomExecutions: [SummonJSONValue] { store.executionsForRoom(roomID) }
    private static let liveExecutionStatuses: Set<String> = ["opening", "running", "submitted", "waiting", "queued", "needs_input", "awaiting_input"]
    private var workingBotIDs: Set<String>? {
        room?.isArchived == true ? [] : store.workingBotIDsForRoom(roomID)
    }

    private func workMotion(for botID: String) -> String? {
        store.botMotion(for: botID, in: roomID)
    }

    private static func formatLiveText(_ raw: String?) -> String {
        let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "正在处理中" }
        if trimmed.hasPrefix("正在") || trimmed.hasPrefix("等待") || trimmed.hasPrefix("准备") || trimmed.hasPrefix("已") {
            return trimmed
        }
        let firstScalar = trimmed.unicodeScalars.first
        let sep = (firstScalar.map { CharacterSet.alphanumerics.contains($0) && $0.isASCII } ?? false) ? " " : ""
        return "正在\(sep)\(trimmed)"
    }

    private var activeBotItems: [ActiveBotItem] {
        var seen = Set<String>()
        var result: [ActiveBotItem] = []
        for activity in store.activitiesForRoom(roomID) {
            let botID = activity.bot_id
            let bot = store.bot(id: botID)
            if bot?.isPaused == true { continue }
            guard seen.insert(botID).inserted else { continue }
            let name = bot?.name ?? store.name(for: botID)
            result.append(ActiveBotItem(
                id: botID,
                bot: bot,
                name: name,
                status: activity.text.isEmpty ? "正在处理中" : activity.text,
                ref: activity.execution_ref
            ))
        }
        for exec in store.activeExecutionsForRoom(roomID) {
            let botID = exec["execution_actor"]["id"].string ?? exec["bot_id"].string ?? ""
            let bot = botID.isEmpty ? nil : store.bot(id: botID)
            if bot?.isPaused == true { continue }
            let key = botID.isEmpty ? (exec["execution_ref"]["id"].string ?? exec.prettyPrinted) : botID
            guard seen.insert(key).inserted else { continue }
            let name = bot?.name ?? (botID.isEmpty ? "执行会话" : store.name(for: botID))
            let rawStatus = exec["status"].stringValue
            let status: String
            if ["needs_input", "awaiting_input"].contains(rawStatus) {
                let waiting = exec["waiting_summary"].string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                status = waiting.isEmpty ? "等待你的输入" : "等待输入：\(waiting)"
            } else {
                let live = exec["live_progress"].string ?? exec["work_summary"].string
                status = Self.formatLiveText(live)
            }
            result.append(ActiveBotItem(id: key, bot: bot, name: name, status: status, ref: SummonReference(exec["execution_ref"])))
        }
        if result.isEmpty, let optimistic = store.optimisticWorkForRoom(roomID) {
            let bot = store.bot(id: optimistic.botID)
            let name = bot?.name ?? store.name(for: optimistic.botID)
            let status = room?.auto_title_pending == true ? "等待 Bot 命名群聊" : "等待 Bot 响应"
            result.append(ActiveBotItem(id: optimistic.botID, bot: bot, name: name, status: status, ref: nil))
        }
        return result
    }

    private var nextTickerItem: ActiveBotItem? {
        guard roomTasks.isEmpty, roomWorkState == nil, workingBotIDs != nil else { return nil }
        let items = activeBotItems
        return items.isEmpty ? nil : items[activityTickerIndex % items.count]
    }

    private var completingTickerItem: ActiveBotItem? {
        guard !reduceMotion, roomTasks.isEmpty, roomWorkState == nil, let workingBotIDs, let item = lastWorkingTickerItem,
              !workingBotIDs.contains(item.id), let bot = item.bot,
              PaperLibrary.completionDuration(for: bot.resolvedAvatar.shape) != nil else { return nil }
        return item
    }

    private var nextWorkingTickerItem: ActiveBotItem? {
        guard let item = nextTickerItem, workingBotIDs?.contains(item.id) == true else { return nil }
        return item
    }
    private var pendingInputExecutions: [SummonJSONValue] {
        roomExecutions.filter { ["needs_input", "awaiting_input"].contains($0["status"].stringValue) }
    }
    private var composerAccent: Color {
        let bot = directBot ?? roomBots.first
        return Color(summonHex: bot?.resolvedAvatar.color ?? SummonAvatar().color)
    }
    private var hasMessageContent: Bool {
        !store.draft(for: roomID).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty || !references.isEmpty
    }
    private struct HubLiveQuestion: Identifiable {
        let id: String
        let room: SummonRoom
        let pending: SummonPendingPrompt
    }

    private func isLegacySupersededHubCard(_ msg: SummonMessage) -> Bool {
        guard let card = msg.card else { return false }
        let kind = card["kind"].string ?? ""
        if kind == "idea" { return true }
        if kind == "relay" {
            let badge = card["badge"].string ?? ""
            if badge == "待确认" || badge == "等你回复" { return true }
        }
        return false
    }

    private var hubLiveQuestions: [HubLiveQuestion] {
        guard isHub else { return [] }
        var out: [HubLiveQuestion] = []
        for r in store.rooms where !r.isArchived && !r.isHub {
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

    private var messages: [SummonMessage] { store.messagesForRoom(roomID) }
    private var visibleMessages: [SummonMessage] {
        messages.filter { msg in
            if msg.isInternalOnly { return false }
            if isHub && isLegacySupersededHubCard(msg) { return false }
            if isHub && hubFilter != "all" {
                if hubFilter == "question" || hubFilter == "idea" { return false }
                return msg.card?["kind"].string == hubFilter
            }
            return true
        }
    }
    private var answeredPromptIDs: Set<String> {
        var ids = Set<String>()
        for msg in store.messagesForRoom(roomID, includePending: false) {
            if msg.promptAnswer != nil { ids.insert(msg.id) }
            if let pid = msg.promptResponse?["prompt_message_id"].string, !pid.isEmpty { ids.insert(pid) }
        }
        return ids
    }
    private var unansweredStructuredPrompts: [SummonMessage] {
        guard room?.isArchived != true else { return [] }
        let answered = answeredPromptIDs
        let list = visibleMessages.reversed().filter { msg in
            guard !msg.isOwn && msg.senderId != "system" else { return false }
            guard let questions = msg.prompt?["questions"].array, !questions.isEmpty else { return false }
            return !answered.contains(msg.id)
        }
        return list.sorted { lhs, rhs in
            let lStrong = ["confirm", "permission", "secret"].contains(lhs.prompt?["kind"].string ?? "")
            let rStrong = ["confirm", "permission", "secret"].contains(rhs.prompt?["kind"].string ?? "")
            return lStrong && !rStrong
        }
    }
    private var unansweredOpenReply: SummonPendingPrompt? {
        guard room?.isArchived != true, let pending = room?.pending_prompt, pending.kind == "reply" else { return nil }
        return pending
    }
    private var waitingUserTask: SummonRoomTask? {
        guard room?.isArchived != true else { return nil }
        return roomTasks.first { task in
            guard task.isWaiting, !task.isGateLocked, task.effectiveRuntimeStatus == nil else { return false }
            let reason = task.waiting_reason ?? ""
            for keyword in ["用户", "拍板", "确认", "回复", "回答", "选择", "授权", "审批", "点头", "等你", "待你", "决定", "意见"] {
                if reason.contains(keyword) { return true }
            }
            return false
        }
    }
    private var isAwaitingReply: Bool {
        unansweredStructuredPrompts.isEmpty && pendingInputExecutions.isEmpty && (unansweredOpenReply != nil || waitingUserTask != nil)
    }
    private var hasWaitingTaskDismiss: Bool { false }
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

    private var chatScrollTimeline: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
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
        .alert("停止本群全部工作？", isPresented: $confirmStopRoom) {
            let hasWakeups = !(roomWorkState?.active_wakeups ?? []).isEmpty
            if hasWakeups {
                Button("停止并暂停定时提醒", role: .destructive) {
                    Task {
                        do {
                            try await store.stopRoom(roomID, pauseWakeups: true)
                            executionsExpanded = false
                            localError = nil
                        } catch { localError = error.localizedDescription }
                    }
                }
                Button("仅停止当前工作", role: .destructive) {
                    Task {
                        do {
                            try await store.stopRoom(roomID, pauseWakeups: false)
                            executionsExpanded = false
                            localError = nil
                        } catch { localError = error.localizedDescription }
                    }
                }
            } else {
                Button("停止全部", role: .destructive) {
                    Task {
                        do {
                            try await store.stopRoom(roomID, pauseWakeups: true)
                            executionsExpanded = false
                            localError = nil
                        } catch { localError = error.localizedDescription }
                    }
                }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("在途任务和工作进程会立即结束。")
        }
    }

    private struct TimelineGeometry: Equatable {
        let content: CGFloat
        let viewport: CGFloat
        let inset: CGFloat
        let atBottom: Bool
    }

    var body: some View {
        VStack(spacing: 0) {
            chatScrollTimeline.id(roomID)
            composer
        }
        .background(SummonTheme.background)
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button { showDetails = true } label: {
                    HStack(spacing: 7) {
                        if let bot = directBot {
                            MemberAvatar(bot: bot, size: 24, motion: workMotion(for: bot.id), animated: true)
                        } else if let room {
                            RoomAvatar(room: room, size: 24, showOutline: false, workingBotIDs: workingBotIDs, animated: !room.isArchived)
                        }
                        Text(title)
                            .summonFont(.subheadline, weight: .semibold)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 216)
                    .glassEffect(.regular, in: Capsule())
                }
                .buttonStyle(SummonPressStyle(compact: true))
                .accessibilityLabel("\(title)，会话设置")
            }
            if isHub {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button { hubFilter = "all" } label: { Label("全部", systemImage: hubFilter == "all" ? "checkmark" : "tray") }
                        Button { hubFilter = "question" } label: { Label("待处理", systemImage: hubFilter == "question" ? "checkmark" : "questionmark.bubble") }
                        Button { hubFilter = "idea" } label: { Label("建议", systemImage: hubFilter == "idea" ? "checkmark" : "lightbulb") }
                        Button { hubFilter = "relay" } label: { Label("通知", systemImage: hubFilter == "relay" ? "checkmark" : "bell") }
                        Button { hubFilter = "reminder" } label: { Label("提醒", systemImage: hubFilter == "reminder" ? "checkmark" : "clock") }
                    } label: {
                        HStack(spacing: 4) {
                            Text(hubFilterTitle).summonFont(.subheadline, weight: .medium)
                            Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
                        }
                        .foregroundStyle(.primary)
                    }
                }
            }
        }
        .task(id: roomID) {
            nearBottom = true; userScrolling = false
            await store.selectRoom(roomID)
        }
        .onAppear { store.ensureRoomActive(roomID) }
        .onDisappear { store.deactivateRoom(roomID) }
        .onChange(of: nextWorkingTickerItem, initial: true) { _, item in
            if completingTickerItem == nil { lastWorkingTickerItem = item }
        }
        .onChange(of: reduceMotion) { _, _ in lastWorkingTickerItem = nextWorkingTickerItem }
        .task(id: completingTickerItem?.id) {
            guard let bot = completingTickerItem?.bot,
                  let duration = PaperLibrary.completionDuration(for: bot.resolvedAvatar.shape) else { return }
            do { try await Task.sleep(for: .seconds(duration)) } catch { return }
            lastWorkingTickerItem = nextWorkingTickerItem
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): Task { await stageFiles(urls) }
            case .failure(let error): localError = error.localizedDescription
            }
        }
        .photosPicker(
            isPresented: $showPhotos,
            selection: $selectedPhotos,
            maxSelectionCount: max(1, 8 - files.count),
            matching: .images
        )
        .onChange(of: selectedPhotos) { _, items in
            guard !items.isEmpty else { return }
            let picked = items
            selectedPhotos = []
            Task { await stagePhotos(picked) }
        }
        .summonSheet(isPresented: $showDetails) { NavigationStack { RoomDetailsView(roomID: roomID) } }
        .summonSheet(isPresented: $showModels) { ModelSettingsView() }
        .summonSheet(isPresented: $showExecutionHistory) {
            NavigationStack { SummonObjectList(section: .executions, space: SummonReference(kind: "room", id: roomID)) }
        }
        .summonSheet(item: $activeExecutionRef) { ref in
            NavigationStack {
                SummonExecutionView(ref: ref)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("关闭") { activeExecutionRef = nil }
                        }
                    }
            }
        }
        .summonSheet(isPresented: $showReferences) {
            SummonReferencePicker(roomID: roomID) { ref in
                if !references.contains(ref) { store.setDraftReferences(references + [ref], for: roomID) }
            }
        }
        .onChange(of: roomWorkState?.summary?.isVisible) { _, visible in
            if visible == false { executionsExpanded = false }
        }
        .alert(
            confirmStopTask.map { Self.isIdleWaitingTask($0) ? "关闭此项任务？" : "取消此项任务？" } ?? "取消此项任务？",
            isPresented: $showStopTaskConfirm
        ) {
            let isIdle = confirmStopTask.map { Self.isIdleWaitingTask($0) } ?? false
            Button(isIdle ? "关闭" : "取消此项", role: .destructive) {
                let target = confirmStopTask
                confirmStopTask = nil
                if let target {
                    Task {
                        do { try await store.stopRoomTask(roomID, taskID: target.id); localError = nil }
                        catch { localError = error.localizedDescription }
                    }
                }
            }
            Button("返回", role: .cancel) { confirmStopTask = nil }
        } message: {
            if let task = confirmStopTask {
                if Self.isIdleWaitingTask(task) {
                    Text("将从任务面板移除搁置任务「\(task.title)」，不影响群内其他对话。")
                } else {
                    Text("将取消「\(task.title)」并立即结束关联的工作进程。")
                }
            }
        }
    }

    private static func isIdleWaitingTask(_ task: SummonRoomTask) -> Bool {
        task.status == "waiting" && !task.isGateLocked && (task.liveness?.live_session_count ?? 0) == 0
    }

    private struct WorkLiveExecItem: Identifiable {
        let id: String
        let actorName: String
        let summaryText: String
        let isWarn: Bool
        let isLive: Bool
        let isHeavy: Bool
        let startedAtMs: Double?
        let execRef: SummonReference?
    }

    private struct WorkGoalModel: Identifiable {
        let task: SummonRoomTask
        let matchedCount: Int
        let displayExecs: [WorkLiveExecItem]
        var id: String { task.id }
    }

    private static func executionEngineLabel(_ exec: SummonJSONValue) -> String {
        if exec["kind"].string == "conversation" { return "内部对话" }
        let engine = (exec["engine"].string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return engine.isEmpty ? "执行" : engine
    }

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
            if task.status == "completed" { return "\(task.steps.count)/\(task.steps.count) 阶段" }
            let activeIdx = task.progress?.current_step_index ?? min(task.steps.count, task.doneCount + 1)
            return "阶段 \(activeIdx)/\(task.steps.count)"
        }
        if let total = task.progress?.total, total > 1 {
            if task.status == "completed" { return "\(total)/\(total) 阶段" }
            let activeIdx = task.progress?.current_step_index ?? min(total, (task.progress?.done ?? 0) + 1)
            return "阶段 \(activeIdx)/\(total)"
        }
        return ""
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

    @ViewBuilder
    private func workOverflowMenu(singleGoal: SummonRoomTask?, singleGoalIdle: Bool, hasMoreThanOne: Bool, isGateLocked: Bool) -> some View {
        Menu {
            if let singleGoal, singleGoalIdle || hasMoreThanOne {
                Button(singleGoalIdle ? (hasMoreThanOne ? "关闭此项" : "关闭任务") : "取消当前项", role: .destructive) {
                    confirmStopTask = singleGoal
                    showStopTaskConfirm = true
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
        let rowContent = HStack(spacing: 6) {
            WorkStatusDot(isWarn: exec.isWarn, isLive: exec.isLive, reduceMotion: reduceMotion)
            Text("\(exec.actorName) · \(exec.summaryText)")
                .summonFont(.caption)
                .foregroundStyle(exec.isWarn ? SummonTheme.warn : .secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            if exec.isLive, let startedAt = exec.startedAtMs, startedAt > 0 {
                WorkElapsedClockText(startedAtMs: startedAt)
            }
            if exec.execRef != nil {
                Text("日志 ›")
                    .summonFont(.caption2)
                    .foregroundStyle(.tertiary)
            }
        }
        .padding(.vertical, 3)
        .padding(.leading, indented ? 12 : 2)
        .contentShape(Rectangle())

        if let ref = exec.execRef {
            Button { activeExecutionRef = ref } label: { rowContent }
                .buttonStyle(.plain)
        } else {
            rowContent
        }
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
                        confirmStopTask = task
                        showStopTaskConfirm = true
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
                Text("✓ 已完成交付")
                    .summonFont(.caption)
                    .foregroundStyle(SummonTheme.ok)
                    .padding(.leading, 13)
            } else if steps.count > 1 {
                let doneStages = steps.filter { $0.status == "done" || $0.status == "skipped" }
                let activeStage = steps.first { $0.status == "in_progress" }
                    ?? steps.first { $0.status == "waiting" || $0.status == "blocked" }
                    ?? steps.first { $0.status == "pending" }
                let pendingStages = steps.filter { step in
                    step.id != activeStage?.id && step.status != "done" && step.status != "skipped"
                }
                let doneExpanded = expandedDoneStageTaskIDs.contains(task.id)

                VStack(alignment: .leading, spacing: 5) {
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
                                        if doneExpanded { expandedDoneStageTaskIDs.remove(task.id) }
                                        else { expandedDoneStageTaskIDs.insert(task.id) }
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

                    if let activeStage {
                        let ownerLabel: String = {
                            guard let oid = activeStage.owner, !oid.isEmpty, oid != "user" else { return "" }
                            return store.name(for: oid)
                        }()
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text("●")
                                    .font(.system(size: 8))
                                    .foregroundStyle(isGoalWarn ? SummonTheme.warn : SummonTheme.ok)
                                Text(activeStage.title)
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
                                if let hint = activeStage.gate_hint, !hint.isEmpty {
                                    Text(hint)
                                        .summonFont(.caption2)
                                        .foregroundStyle(SummonTheme.warn)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1)
                                        .background(SummonTheme.warn.opacity(0.12), in: Capsule())
                                }
                            }
                            workActiveStageInnerView(task: task, displayExecs: model.displayExecs, livenessState: livenessState)
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 7)
                        .background(SummonTheme.background.opacity(0.55), in: RoundedRectangle(cornerRadius: 10))
                        .overlay {
                            RoundedRectangle(cornerRadius: 10)
                                .stroke(isGoalWarn ? SummonTheme.warn.opacity(0.32) : SummonTheme.bubbleStroke, lineWidth: 0.7)
                        }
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
                }
                .padding(.leading, 12)
            } else {
                workActiveStageInnerView(task: task, displayExecs: model.displayExecs, livenessState: livenessState)
                    .padding(.leading, 12)
            }
        }
        .padding(.vertical, 3)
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

    private func buildWorkDrawerData() -> (
        openPrompts: [SummonOpenPrompt],
        goals: [WorkGoalModel],
        looseExecs: [WorkLiveExecItem],
        fallbackLive: [ActiveBotItem],
        wakeups: [SummonRoomWorkWakeup],
        lockedTask: SummonRoomTask?,
        stalledTask: SummonRoomTask?
    ) {
        let tasks = roomTasks
        let openPrompts = roomWorkState?.open_prompts ?? []
        let rawLive = (roomWorkState?.live_executions ?? roomExecutions).filter {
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
        let fallbackLive = (goals.isEmpty && looseExecs.isEmpty) ? activeBotItems : []

        return (openPrompts, goals, looseExecs, fallbackLive, wakeups, lockedTask, stalledTask)
    }

    @ViewBuilder
    private var workPanelDrawer: some View {
        let data = buildWorkDrawerData()
        if !data.goals.isEmpty || !data.looseExecs.isEmpty || !data.fallbackLive.isEmpty || !data.openPrompts.isEmpty || !data.wakeups.isEmpty {
            let multiGoal = data.goals.count > 1
            let hasMoreThanOne = multiGoal || (data.goals.count + data.looseExecs.count) > 1 || !data.wakeups.isEmpty
            let singleGoal = data.goals.count == 1 ? data.goals[0].task : nil
            let singleGoalIdle = singleGoal.map { $0.status == "waiting" && !$0.isGateLocked && data.goals[0].matchedCount == 0 } ?? false

            VStack(alignment: .leading, spacing: 8) {
                if let prompt = data.openPrompts.first {
                    Button {
                        let targetID = visibleMessages.first(where: { $0.id == prompt.message_id })?.stableListID ?? prompt.message_id
                        executionsExpanded = false
                        quoteScrollID = targetID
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

                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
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
                }
                .frame(maxHeight: 280)

                if !data.wakeups.isEmpty {
                    Divider()
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(data.wakeups) { w in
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
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
            .padding(.horizontal, 14)
            .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 8)))
        }
    }

    @ViewBuilder
    private func workStatusBand(_ summary: SummonRoomWorkSummary) -> some View {
        let isWarn = summary.isWarn
        let isLive = summary.isLive
        let railPct: Double? = summary.rail_pct.map { max(4, min(100, $0)) / 100.0 }
        Button {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                executionsExpanded.toggle()
            }
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    WorkStatusDot(isWarn: isWarn, isLive: isLive, reduceMotion: reduceMotion)
                    Text(summary.title ?? "")
                        .summonFont(.caption, weight: .semibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if let progress = summary.progress, !progress.isEmpty {
                        Text(progress)
                            .summonFont(.caption2, weight: .medium)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                    }
                    if let detail = summary.detail, !detail.isEmpty {
                        Text("·")
                            .summonFont(.caption)
                            .foregroundStyle(.tertiary)
                        Text(detail)
                            .summonFont(.caption)
                            .foregroundStyle(isWarn ? SummonTheme.warn : .secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if isLive, let startedAt = summary.started_at, startedAt > 0 {
                        WorkElapsedClockText(startedAtMs: startedAt)
                    }
                    Image(systemName: executionsExpanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
                if let railPct {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(SummonTheme.bubbleStroke)
                            Capsule()
                                .fill(isWarn ? SummonTheme.warn : SummonTheme.ok)
                                .frame(width: max(8, geo.size.width * railPct))
                        }
                    }
                    .frame(height: 2)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay {
            RoundedRectangle(cornerRadius: 14).stroke(isWarn ? SummonTheme.warn.opacity(0.4) : SummonTheme.bubbleStroke, lineWidth: 0.7)
        }
        .padding(.horizontal, 14)
        .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
    }

    @ViewBuilder
    private var pendingPromptDock: some View {
        if let msg = unansweredStructuredPrompts.first, let prompt = msg.prompt {
            let kind = prompt["kind"].string ?? "question"
            let dockKey = msg.id
            let collapsed = collapsedPromptDockKeys.contains(dockKey)
            let badgeText = kind == "secret" ? "隐私输入" : kind == "permission" ? "权限确认" : kind == "confirm" ? "待你确认" : "待你选择"
            let firstQuestionLabel: String? = prompt["questions"].array?.first.flatMap { $0["label"].string }
            let titleText = prompt["title"].string ?? firstQuestionLabel ?? badgeText
            let extra = unansweredStructuredPrompts.count + (unansweredOpenReply != nil ? 1 : 0) - 1
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Circle().fill(Color.orange).frame(width: 8, height: 8)
                    Text(badgeText)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.orange, in: Capsule())
                    Text(titleText)
                        .summonFont(.footnote, weight: .semibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if extra > 0 {
                        Text("+\(extra)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.orange)
                    }
                    Spacer(minLength: 4)
                    Button(collapsed ? "展开" : "收起") {
                        if collapsed { collapsedPromptDockKeys.remove(dockKey) }
                        else { collapsedPromptDockKeys.insert(dockKey) }
                    }
                    .summonFont(.caption, weight: .semibold)
                    .foregroundStyle(Color.orange)
                    .buttonStyle(.plain)
                }
                if !collapsed {
                    ScrollView {
                        MessagePromptCardView(message: msg, roomID: roomID, prompt: prompt).id(msg.id)
                    }
                    .frame(maxHeight: 240)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 15))
            .overlay { RoundedRectangle(cornerRadius: 15).stroke(Color.orange.opacity(0.45), lineWidth: 1.2) }
            .padding(.horizontal, 14)
        }
    }

    @ViewBuilder
    private var composer: some View {
        if let room, room.isArchived {
            HStack(spacing: 12) {
                Label("该群聊已归档", systemImage: "archivebox")
                    .summonFont(.footnote)
                    .foregroundStyle(.secondary)
                Spacer()
                Button("移出归档") {
                    Task {
                        do { try await store.restoreRoom(room); localError = nil }
                        catch { localError = error.localizedDescription }
                    }
                }
                .summonFont(.footnote, weight: .medium)
                .buttonStyle(.glass)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
        } else {
        VStack(alignment: .leading, spacing: 8) {
            Group {
                if let error = localError { InlineError(message: error).padding(.horizontal, 20) }
                if let notice = store.protocolNotice {
                    SummonProtocolNotice(notice: notice, needsUpdate: store.needsClientUpdate)
                }
                pendingPromptDock
                if executionsExpanded {
                    workPanelDrawer
                }
            }
            if let summary = roomWorkState?.summary, summary.isVisible {
                workStatusBand(summary)
            } else if let current = completingTickerItem ?? nextTickerItem {
                let items = activeBotItems
                let safeIndex = items.isEmpty ? 0 : (activityTickerIndex % items.count)
                HStack(spacing: 8) {
                    Button {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                            executionsExpanded.toggle()
                        }
                    } label: {
                        HStack(spacing: 8) {
                            BotWorkingIndicator(
                                bot: current.bot,
                                name: current.name,
                                status: completingTickerItem == nil ? current.status : "",
                                motion: workMotion(for: current.id)
                            )
                            .id(current.id)
                            .transition(.asymmetric(
                                insertion: .move(edge: .bottom).combined(with: .opacity),
                                removal: .move(edge: .top).combined(with: .opacity)
                            ))
                            if completingTickerItem == nil && items.count > 1 {
                                Text("\(safeIndex + 1)/\(items.count)")
                                    .summonFont(.caption2, weight: .medium)
                                    .foregroundStyle(.secondary)
                                    .monospacedDigit()
                            }
                            Image(systemName: executionsExpanded ? "chevron.up" : "chevron.down")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.secondary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: safeIndex)
                .task(id: items.map(\.id)) {
                    if activityTickerIndex >= items.count { activityTickerIndex = 0 }
                    guard items.count > 1 else { return }
                    while !Task.isCancelled {
                        do { try await Task.sleep(for: .milliseconds(3200)) } catch { break }
                        guard !Task.isCancelled else { break }
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) {
                            activityTickerIndex = (activityTickerIndex + 1) % max(1, items.count)
                        }
                    }
                }
                .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
            }
            let roomSuspended = store.suspendedRunsForRoom(roomID)
            if !roomSuspended.isEmpty {
                let latestByBot: [SummonJSONValue] = {
                    var seen: [String: SummonJSONValue] = [:]
                    var order: [String] = []
                    for run in roomSuspended {
                        let key = run["bot_id"].stringValue
                        if seen[key] == nil { order.append(key) }
                        seen[key] = run
                    }
                    return order.compactMap { seen[$0] }
                }()
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(latestByBot.indices, id: \.self) { index in
                        let run = latestByBot[index]
                        let botName = store.name(for: run["bot_id"].stringValue)
                        let errCode = run["error"]["code"].stringValue
                        let isAuth = errCode == "auth_expired"
                        let isQuota = errCode == "quota_exhausted"
                        let isModelConfig = errCode == "connection_unconfigured" || errCode == "connection_forbidden" || errCode == "model_binding_changed"
                        let summary: String = switch errCode {
                        case "auth_expired": "模型登录已失效"
                        case "quota_exhausted": "模型额度已用尽"
                        case "connection_unconfigured", "connection_forbidden", "model_binding_changed": "模型配置不可用"
                        case "context_limit": "上下文超出上限"
                        case "room_summary_incomplete", "session_summary_incomplete": "历史记忆整理失败"
                        case "model_transport_interrupted": "模型连接中断"
                        case "model_response_incomplete": "模型响应未完成"
                        default: "暂时无法回复"
                        }
                        HStack(spacing: 8) {
                            Text("\(botName) · \(summary)").summonFont(.caption).foregroundStyle(SummonTheme.warn)
                            Spacer()
                            if isAuth {
                                Button("重新登录") { showModels = true }.summonFont(.caption, weight: .medium).foregroundStyle(SummonTheme.warn)
                            } else if isQuota || isModelConfig {
                                Button("更换模型") { showModels = true }.summonFont(.caption, weight: .medium).foregroundStyle(SummonTheme.warn)
                            } else if let convID = run["conversation_id"].string {
                                Button("重试") {
                                    Task {
                                        do { try await store.retrySuspendedRun(conversationID: convID, runID: run["run_id"].string); localError = nil }
                                        catch { localError = error.localizedDescription }
                                    }
                                }.summonFont(.caption, weight: .medium).foregroundStyle(SummonTheme.warn)
                            }
                            Button("忽略") {
                                Task {
                                    do { try await store.dismissSuspendedRun(roomID: roomID, botID: run["bot_id"].string, runID: run["run_id"].string); localError = nil }
                                    catch { localError = error.localizedDescription }
                                }
                            }.summonFont(.caption, weight: .medium).foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(SummonTheme.warn.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
                    }
                }
                .padding(.horizontal, 14)
            }
            if !pendingInputExecutions.isEmpty {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(pendingInputExecutions, id: \.executionPromptIdentity) { pendingExec in
                            let pendingRequests = pendingExec["pending_requests"].array ?? []
                            if !pendingRequests.isEmpty {
                                ForEach(pendingRequests, id: \.pendingRequestID) { request in
                                    ExecutionPendingPromptCard(exec: pendingExec, request: request) { localError = $0 }
                                        .padding(.horizontal, 14)
                                        .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
                                }
                            } else if let ref = SummonReference(pendingExec["execution_ref"]) {
                                Button { activeExecutionRef = ref } label: {
                                    HStack(spacing: 10) {
                                        Image(systemName: "questionmark.circle.fill")
                                            .foregroundStyle(SummonTheme.warn)
                                        Text("有待处理的确认或输入请求")
                                            .summonFont(.caption, weight: .medium)
                                            .foregroundStyle(.primary)
                                        Spacer()
                                        Text("去回复")
                                            .summonFont(.caption, weight: .semibold)
                                            .foregroundStyle(SummonTheme.warn)
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 9)
                                    .glassEffect(.regular, in: .rect(cornerRadius: 16))
                                }
                                .buttonStyle(.plain)
                                .padding(.horizontal, 14)
                                .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
                            }
                        }
                    }
                }
                .frame(maxHeight: 240)
                .scrollBounceBehavior(.basedOnSize)
            }
            Group {
                if !files.isEmpty || !references.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            ForEach(files) { item in
                                if item.isImage {
                                    StagedImageThumbView(item: item) {
                                        store.setDraftAttachments(files.filter { $0.id != item.id }, for: roomID)
                                        store.discardStagedAttachment(item)
                                    }
                                } else {
                                    draftToken(item.name, icon: "doc") {
                                        store.setDraftAttachments(files.filter { $0.id != item.id }, for: roomID)
                                        store.discardStagedAttachment(item)
                                    }
                                }
                            }
                            ForEach(references, id: \.self) { ref in
                                draftToken(store.label(ref), icon: "link") {
                                    store.setDraftReferences(references.filter { $0 != ref }, for: roomID)
                                }
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 6)
                    }
                }
            }
            if let mentionQuery = activeMentionQuery, !mentionCandidates.isEmpty {
                ScrollView {
                    VStack(spacing: 2) {
                        ForEach(mentionCandidates) { bot in
                            Button {
                                pendingMentionInsert = PendingMentionInsert(botName: bot.name, replaceRange: mentionQuery.range)
                                activeMentionQuery = nil
                            } label: {
                                HStack(spacing: 10) {
                                    MemberAvatar(bot: bot, size: 28, animated: false)
                                    Text(bot.name)
                                        .summonFont(.subheadline, weight: .semibold)
                                        .foregroundStyle(Color(summonHex: bot.resolvedAvatar.color))
                                        .lineLimit(1)
                                    Spacer(minLength: 4)
                                    if let roleText = bot.role_id, !roleText.isEmpty, roleText != "custom" {
                                        Text(roleText == "eggbot" ? "群助手" : roleText)
                                            .summonFont(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(6)
                }
                .frame(maxHeight: 210)
                .scrollBounceBehavior(.basedOnSize)
                .glassEffect(.regular, in: .rect(cornerRadius: 18))
                .padding(.horizontal, 14)
                .padding(.bottom, 6)
                .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
            }
            if let room, !room.members.contains("user") {
                Label("正在查看 Bot 对话", systemImage: "eye").summonFont(.footnote).padding()
            } else {
                let anchoredTitle = store.draftTaskTitles[roomID]
                let quotedReply = replyID.flatMap { id in messages.first { $0.id == id } }
                let hasInlineContext = anchoredTitle != nil || replyID != nil
                let showDismissWait = isAwaitingReply && !hasWaitingTaskDismiss
                let composerExpanded = hasInlineContext || showDismissWait || composerTextOverflows
                let composerRadius: CGFloat = 24
                let canSend = !staging && store.protocolReady && !store.sendingRoomIDs.contains(roomID) && hasMessageContent
                let composerPlaceholder: String = {
                    if let quotedReply {
                        if let card = quotedReply.card {
                            let label = card["source_room_name"].string ?? card["title"].string ?? "该动态"
                            return "回复 \(label)…"
                        }
                        return "回复 \(store.name(for: quotedReply))…"
                    }
                    if let pendingReply = unansweredOpenReply { return "回复 \(pendingReply.sender_name ?? store.name(for: pendingReply.sender_id ?? ""))…" }
                    if waitingUserTask != nil { return "输入回复以继续任务…" }
                    return isHub ? "随手问点什么、搜动态，或说“几天后提醒我…”" : "发消息"
                }()
                VStack(alignment: .leading, spacing: 6) {
                    if let anchoredTitle {
                        HStack(spacing: 6) {
                            Text("任务")
                                .summonFont(.caption2, weight: .semibold)
                                .foregroundStyle(SummonTheme.ok)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(SummonTheme.ok.opacity(0.14), in: Capsule())
                            Text("针对「\(anchoredTitle)」补充/纠偏")
                                .summonFont(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            Button {
                                store.setDraftTask(nil, for: roomID)
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("取消关联任务")
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(SummonTheme.surface.opacity(0.65), in: RoundedRectangle(cornerRadius: 11))
                        .overlay { RoundedRectangle(cornerRadius: 11).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                        .padding(.horizontal, 3)
                    }
                    if replyID != nil {
                        HStack(spacing: 6) {
                            if let quotedReply {
                                Button { quoteScrollID = quotedReply.stableListID } label: {
                                    Text("\(store.name(for: quotedReply))：\(quotedReply.previewText)")
                                        .summonFont(.caption).foregroundStyle(.secondary).lineLimit(1)
                                }
                                .buttonStyle(.plain)
                            } else {
                                Text("回复消息")
                                    .summonFont(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 4)
                            Button {
                                store.setDraftReply(nil, for: roomID)
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("取消回复")
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(SummonTheme.surface.opacity(0.65), in: RoundedRectangle(cornerRadius: 11))
                        .overlay { RoundedRectangle(cornerRadius: 11).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                        .padding(.horizontal, 3)
                    }
                    ComposerShellLayout(expanded: composerExpanded) {
                        InlineMentionTextView(
                            text: draftText,
                            isFocused: $composing,
                            isExpanded: composerExpanded,
                            placeholder: composerPlaceholder,
                            mentionTargets: roomMentionTargets,
                            onMentionQueryChange: { query in activeMentionQuery = query },
                            onOverflowChange: { overflows in
                                if composerTextOverflows != overflows {
                                    composerTextOverflows = overflows
                                }
                            },
                            pendingInsert: pendingMentionInsert,
                            onPendingInsertHandled: { pendingMentionInsert = nil }
                        )

                        Menu {
                            Button("图片", systemImage: "photo") { showPhotos = true }.disabled(staging || files.count >= 8)
                            Button("文件", systemImage: "folder") { showFiles = true }.disabled(staging || files.count >= 8)
                        } label: {
                            ZStack {
                                Circle()
                                    .fill(Color.primary.opacity(colorScheme == .dark ? 0.11 : 0.065))
                                if staging {
                                    ProgressView().scaleEffect(0.75)
                                } else {
                                    Image(systemName: "plus")
                                        .font(.system(size: 16, weight: .medium))
                                        .foregroundStyle(.primary.opacity(0.78))
                                }
                            }
                            .frame(width: 34, height: 34)
                            .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("添加图片或文件")

                        Button { send() } label: {
                            ZStack {
                                Circle()
                                    .fill(canSend ? composerAccent : Color.primary.opacity(colorScheme == .dark ? 0.11 : 0.065))
                                Image(systemName: "arrow.up")
                                    .font(.system(size: 16, weight: .semibold))
                                    .foregroundStyle(canSend ? Color.white : Color.secondary.opacity(0.65))
                            }
                            .frame(width: 34, height: 34)
                            .contentShape(Circle())
                        }
                        .buttonStyle(SummonPressStyle(compact: true))
                        .disabled(!canSend)
                        .accessibilityLabel("发送消息")

                        if showDismissWait {
                            Button {
                                Task {
                                    do {
                                        try await store.dismissAwaitingReply(roomID, messageID: unansweredOpenReply?.message_id)
                                        localError = nil
                                    } catch { localError = error.localizedDescription }
                                }
                            } label: {
                                HStack(spacing: 3) {
                                    Text("不回复")
                                        .summonFont(.caption2, weight: .medium)
                                    Image(systemName: "xmark")
                                        .font(.system(size: 10, weight: .semibold))
                                }
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 6)
                                .background(SummonTheme.surface.opacity(0.72), in: Capsule())
                                .overlay { Capsule().stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                            }
                            .buttonStyle(.plain)
                            .disabled(store.dismissingRoomIDs.contains(roomID))
                            .accessibilityLabel("关闭等待回复")
                        }
                    }
                }
                .padding(.horizontal, 7)
                .padding(.top, hasInlineContext ? 8 : 7)
                .padding(.bottom, 7)
                .glassEffect(.regular, in: .rect(cornerRadius: composerRadius))
                .overlay {
                    if isAwaitingReply {
                        AwaitingReplyGlowOverlay(cornerRadius: composerRadius, isDark: colorScheme == .dark, reduceMotion: reduceMotion)
                    }
                }
                .animation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.86), value: composerExpanded)
                .padding(.horizontal, 14)
                .padding(.bottom, 8)
            }
        }
        .padding(.top, 18)
        .background(alignment: .bottom) {
            LinearGradient(
                stops: [
                    .init(color: SummonTheme.background.opacity(0.0), location: 0.0),
                    .init(color: SummonTheme.background.opacity(0.65), location: 0.24),
                    .init(color: SummonTheme.background.opacity(0.92), location: 0.52),
                    .init(color: SummonTheme.background.opacity(0.98), location: 1.0)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        }
        .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.82), value: activeBotItems)
        }
    }

    private func draftToken(_ title: String, icon: String, remove: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Label(title, systemImage: icon).lineLimit(1)
            Button("移除 \(title)", systemImage: "xmark.circle.fill", action: remove).labelStyle(.iconOnly)
        }
        .summonFont(.caption).padding(10).background(SummonTheme.surface, in: Capsule())
    }

    private func send() {
        guard store.protocolReady, room?.members.contains("user") == true,
              !store.sendingRoomIDs.contains(roomID), !staging, hasMessageContent else { return }
        activeMentionQuery = nil
        pendingMentionInsert = nil
        composerTextOverflows = false
        nearBottom = true; userScrolling = false; sentRevision += 1
        localError = nil
        Task { await store.sendMessage(roomID: roomID) }
    }

    private func stageFiles(_ urls: [URL]) async {
        guard !staging else { return }
        staging = true; localError = nil
        let settings = store.settings
        defer { staging = false }
        for url in urls {
            guard files.count < 8 else { localError = "每条消息最多添加 8 个附件。"; break }
            do {
                let file = try await store.stageAttachment(fileURL: url)
                if Task.isCancelled || settings.baseURL != store.settings.baseURL || settings.activeNodeID != store.activeNodeID { store.discardStagedAttachment(file); return }
                store.setDraftAttachments(files + [file], for: roomID)
            } catch { localError = error.localizedDescription; break }
        }
    }

    private func stagePhotos(_ items: [PhotosPickerItem]) async {
        guard !staging, !items.isEmpty else { return }
        staging = true; localError = nil
        let settings = store.settings
        defer { staging = false }
        for item in items {
            guard files.count < 8 else { localError = "每条消息最多添加 8 个附件。"; break }
            do {
                guard let rawData = try await item.loadTransferable(type: Data.self) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                guard !Task.isCancelled, settings.baseURL == store.settings.baseURL, settings.activeNodeID == store.activeNodeID else { return }
                let type = item.supportedContentTypes.first ?? .jpeg
                let isSupportedRaster = type.conforms(to: .jpeg) || type.conforms(to: .png) || type.conforms(to: .gif) || type.conforms(to: .webP)
                let uploadData: Data
                let fileName: String
                let mimeType: String
                if isSupportedRaster {
                    uploadData = rawData
                    fileName = "照片.\(type.preferredFilenameExtension ?? "jpg")"
                    mimeType = type.preferredMIMEType ?? "image/jpeg"
                } else if let img = UIImage(data: rawData), let jpeg = img.jpegData(compressionQuality: 0.88) {
                    uploadData = jpeg
                    fileName = "照片.jpg"
                    mimeType = "image/jpeg"
                } else {
                    uploadData = rawData
                    fileName = "照片.\(type.preferredFilenameExtension ?? "jpg")"
                    mimeType = type.preferredMIMEType ?? "image/jpeg"
                }
                let file = try store.stageAttachment(data: uploadData, name: fileName, mimeType: mimeType)
                store.setDraftAttachments(files + [file], for: roomID)
            } catch {
                localError = error.localizedDescription
                break
            }
        }
    }
}

private struct ComposerShellLayout: Layout {
    let expanded: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard subviews.count >= 3 else { return .zero }
        let width = proposal.width ?? 320
        let input = subviews[0]
        let leading = subviews[1]
        let send = subviews[2]
        let dismiss = subviews.count > 3 ? subviews[3] : nil

        let leadingSize = leading.sizeThatFits(.unspecified)
        let sendSize = send.sizeThatFits(.unspecified)
        let dismissSize = dismiss?.sizeThatFits(.unspecified) ?? .zero

        if expanded {
            let inputWidth = max(40, width - 16)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            let row2Height = max(leadingSize.height, max(sendSize.height, dismissSize.height))
            return CGSize(width: width, height: 3 + inputSize.height + 6 + row2Height)
        } else {
            let gap: CGFloat = 8
            let inputWidth = max(40, width - leadingSize.width - sendSize.width - gap * 2)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            let height = max(leadingSize.height, max(sendSize.height, inputSize.height))
            return CGSize(width: width, height: height)
        }
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count >= 3 else { return }
        let input = subviews[0]
        let leading = subviews[1]
        let send = subviews[2]
        let dismiss = subviews.count > 3 ? subviews[3] : nil

        let leadingSize = leading.sizeThatFits(.unspecified)
        let sendSize = send.sizeThatFits(.unspecified)
        let dismissSize = dismiss?.sizeThatFits(.unspecified) ?? .zero

        if expanded {
            let inputWidth = max(40, bounds.width - 16)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            input.place(
                at: CGPoint(x: bounds.minX + 8, y: bounds.minY + 3),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: inputWidth, height: inputSize.height)
            )
            let row2Y = bounds.minY + 3 + inputSize.height + 6
            let row2Height = max(leadingSize.height, max(sendSize.height, dismissSize.height))
            leading.place(
                at: CGPoint(x: bounds.minX, y: row2Y + (row2Height - leadingSize.height) / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(leadingSize)
            )
            send.place(
                at: CGPoint(x: bounds.maxX - sendSize.width, y: row2Y + (row2Height - sendSize.height) / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(sendSize)
            )
            if let dismiss, dismissSize.width > 0 {
                dismiss.place(
                    at: CGPoint(x: bounds.maxX - sendSize.width - 8 - dismissSize.width, y: row2Y + (row2Height - dismissSize.height) / 2),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(dismissSize)
                )
            }
        } else {
            let gap: CGFloat = 8
            let inputWidth = max(40, bounds.width - leadingSize.width - sendSize.width - gap * 2)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            leading.place(
                at: CGPoint(x: bounds.minX, y: bounds.midY - leadingSize.height / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(leadingSize)
            )
            input.place(
                at: CGPoint(x: bounds.minX + leadingSize.width + gap, y: bounds.midY - inputSize.height / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: inputWidth, height: inputSize.height)
            )
            send.place(
                at: CGPoint(x: bounds.maxX - sendSize.width, y: bounds.midY - sendSize.height / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(sendSize)
            )
            if let dismiss {
                dismiss.place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .topLeading, proposal: ProposedViewSize(width: 0, height: 0))
            }
        }
    }
}

private struct InlineMentionTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
    let isExpanded: Bool
    let placeholder: String
    let mentionTargets: [SummonMentionParser.Target]
    let onMentionQueryChange: @MainActor (SummonMentionParser.ActiveQuery?) -> Void
    let onOverflowChange: @MainActor (Bool) -> Void
    let pendingInsert: ChatView.PendingMentionInsert?
    let onPendingInsertHandled: @MainActor () -> Void

    final class MentionUITextView: UITextView {
        let placeholderLabel = UILabel()

        override init(frame: CGRect, textContainer: NSTextContainer?) {
            super.init(frame: frame, textContainer: textContainer)
            placeholderLabel.numberOfLines = 1
            placeholderLabel.lineBreakMode = .byTruncatingTail
            placeholderLabel.textColor = .tertiaryLabel
            placeholderLabel.isUserInteractionEnabled = false
            addSubview(placeholderLabel)
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            let inset = textContainerInset
            let width = max(0, bounds.width - inset.left - inset.right)
            let height = (font?.lineHeight ?? 21) + 2
            placeholderLabel.frame = CGRect(x: inset.left, y: inset.top, width: width, height: height)
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> MentionUITextView {
        let tv = MentionUITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = .clear
        tv.isScrollEnabled = false
        tv.showsVerticalScrollIndicator = false
        tv.textContainerInset = UIEdgeInsets(top: 4, left: 0, bottom: 4, right: 0)
        tv.textContainer.lineFragmentPadding = 0
        tv.adjustsFontForContentSizeCategory = true
        let baseFont = UIFont.preferredFont(forTextStyle: .body)
        tv.font = baseFont
        tv.textColor = .label
        tv.placeholderLabel.font = baseFont
        tv.placeholderLabel.text = placeholder
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.text = text
        tv.placeholderLabel.isHidden = !text.isEmpty
        context.coordinator.applyMentionStyling(to: tv)
        return tv
    }

    func updateUIView(_ uiView: MentionUITextView, context: Context) {
        context.coordinator.parent = self
        if uiView.placeholderLabel.text != placeholder {
            uiView.placeholderLabel.text = placeholder
        }
        let baseFont = UIFont.preferredFont(forTextStyle: .body)
        if uiView.font != baseFont {
            uiView.font = baseFont
            uiView.placeholderLabel.font = baseFont
        }
        if let pending = pendingInsert, context.coordinator.lastHandledInsertID != pending.id {
            context.coordinator.lastHandledInsertID = pending.id
            let current = (uiView.text ?? "") as NSString
            let loc = min(max(0, pending.replaceRange.location), current.length)
            var len = min(max(0, pending.replaceRange.length), current.length - loc)
            if loc + len < current.length, current.character(at: loc + len) == 32 {
                len += 1
            }
            let insertion = "@\(pending.botName) "
            let updated = current.replacingCharacters(in: NSRange(location: loc, length: len), with: insertion)
            let nextCaret = loc + (insertion as NSString).length
            uiView.text = updated
            uiView.selectedRange = NSRange(location: nextCaret, length: 0)
            uiView.placeholderLabel.isHidden = !updated.isEmpty
            context.coordinator.applyMentionStyling(to: uiView, force: true)
            context.coordinator.checkOverflow(in: uiView)
            let coordinator = context.coordinator
            let syncText = updated
            Task { @MainActor in
                coordinator.parent.text = syncText
                coordinator.parent.onMentionQueryChange(nil)
                coordinator.parent.onPendingInsertHandled()
            }
        } else if uiView.markedTextRange == nil {
            if uiView.text != text {
                uiView.text = text
                uiView.placeholderLabel.isHidden = !text.isEmpty
                context.coordinator.applyMentionStyling(to: uiView, force: true)
                context.coordinator.checkOverflow(in: uiView)
                if text.isEmpty {
                    let coordinator = context.coordinator
                    Task { @MainActor in coordinator.parent.onMentionQueryChange(nil) }
                }
            } else {
                uiView.placeholderLabel.isHidden = !text.isEmpty
                context.coordinator.applyMentionStyling(to: uiView, force: false)
            }
        }
        if context.coordinator.lastDesiredFocus != isFocused {
            context.coordinator.lastDesiredFocus = isFocused
            if isFocused, !uiView.isFirstResponder, uiView.window != nil {
                uiView.becomeFirstResponder()
            } else if !isFocused, uiView.isFirstResponder {
                uiView.resignFirstResponder()
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: MentionUITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? 280
        let compactWidth = isExpanded ? max(80, width - 68) : width
        context.coordinator.checkOverflow(in: uiView, compactWidth: compactWidth)
        let fitting = uiView.sizeThatFits(CGSize(width: max(width, 40), height: .greatestFiniteMagnitude))
        let lineHeight = uiView.font?.lineHeight ?? 21
        let minHeight = ceil(lineHeight + 8)
        let maxHeight = ceil(lineHeight * 6 + 10)
        let clamped = min(max(fitting.height, minHeight), maxHeight)
        let shouldScroll = fitting.height > maxHeight + 1
        if uiView.isScrollEnabled != shouldScroll {
            uiView.isScrollEnabled = shouldScroll
            uiView.showsVerticalScrollIndicator = shouldScroll
        }
        return CGSize(width: width, height: clamped)
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: InlineMentionTextView
        var lastHandledInsertID: UUID?
        var lastDesiredFocus = false
        private var lastCompactWidth: CGFloat = 0
        private var lastReportedOverflow = false
        private var lastStyledText = ""
        private var lastStyledTargets: [SummonMentionParser.Target] = []

        init(parent: InlineMentionTextView) {
            self.parent = parent
        }

        private func reportOverflow(_ overflows: Bool) {
            guard overflows != lastReportedOverflow else { return }
            lastReportedOverflow = overflows
            let coordinator = self
            Task { @MainActor in
                coordinator.parent.onOverflowChange(overflows)
            }
        }

        func checkOverflow(in textView: UITextView, compactWidth: CGFloat? = nil) {
            if let compactWidth, compactWidth > 40 {
                lastCompactWidth = compactWidth
            }
            let raw = textView.text ?? ""
            if raw.isEmpty {
                reportOverflow(false)
                return
            }
            if raw.contains("\n") {
                reportOverflow(true)
                return
            }
            let measureW = lastCompactWidth - 4
            guard measureW > 40 else { return }
            let size = textView.sizeThatFits(CGSize(width: measureW, height: .greatestFiniteMagnitude))
            let lineHeight = textView.font?.lineHeight ?? 21
            let insetH = textView.textContainerInset.top + textView.textContainerInset.bottom
            reportOverflow(size.height > (lineHeight * 1.45 + insetH))
        }

        func applyMentionStyling(to textView: UITextView, force: Bool = false) {
            guard textView.markedTextRange == nil else { return }
            let raw = textView.text ?? ""
            if !force && raw == lastStyledText && parent.mentionTargets == lastStyledTargets {
                return
            }
            lastStyledText = raw
            lastStyledTargets = parent.mentionTargets
            let baseFont = UIFont.preferredFont(forTextStyle: .body)
            let mentionFont = UIFont.systemFont(ofSize: baseFont.pointSize, weight: .semibold)
            let selected = textView.selectedRange
            let fullRange = NSRange(location: 0, length: textView.textStorage.length)
            textView.textStorage.beginEditing()
            textView.textStorage.addAttributes([.font: baseFont, .foregroundColor: UIColor.label], range: fullRange)
            for match in SummonMentionParser.findMatches(in: raw, targets: parent.mentionTargets) {
                if NSMaxRange(match.range) <= textView.textStorage.length {
                    let color = UIColor(Color(summonHex: match.colorHex))
                    textView.textStorage.addAttributes([.font: mentionFont, .foregroundColor: color], range: match.range)
                }
            }
            textView.textStorage.endEditing()
            textView.typingAttributes = [.font: baseFont, .foregroundColor: UIColor.label]
            if selected.location <= textView.textStorage.length {
                let clampedLen = min(selected.length, textView.textStorage.length - selected.location)
                let nextSel = NSRange(location: selected.location, length: clampedLen)
                if textView.selectedRange != nextSel {
                    textView.selectedRange = nextSel
                }
            }
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            if text.isEmpty, range.length == 1, textView.markedTextRange == nil {
                let raw = textView.text ?? ""
                let matches = SummonMentionParser.findMatches(in: raw, targets: parent.mentionTargets)
                if let hit = matches.first(where: { NSMaxRange($0.range) == NSMaxRange(range) }) {
                    let ns = raw as NSString
                    let updated = ns.replacingCharacters(in: hit.range, with: "")
                    textView.text = updated
                    textView.selectedRange = NSRange(location: hit.range.location, length: 0)
                    textViewDidChange(textView)
                    return false
                }
            }
            return true
        }

        func textViewDidChange(_ textView: UITextView) {
            let raw = textView.text ?? ""
            if let mentionTV = textView as? MentionUITextView {
                mentionTV.placeholderLabel.isHidden = !raw.isEmpty
            }
            if parent.text != raw {
                parent.text = raw
            }
            if textView.markedTextRange == nil {
                applyMentionStyling(to: textView, force: true)
                let query = SummonMentionParser.detectQuery(in: raw, caretLocation: textView.selectedRange.location)
                parent.onMentionQueryChange(query)
            }
            checkOverflow(in: textView)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard textView.markedTextRange == nil else { return }
            let raw = textView.text ?? ""
            let query = SummonMentionParser.detectQuery(in: raw, caretLocation: textView.selectedRange.location)
            Task { @MainActor in
                self.parent.onMentionQueryChange(query)
            }
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            lastDesiredFocus = true
            if !parent.isFocused {
                Task { @MainActor in self.parent.isFocused = true }
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            lastDesiredFocus = false
            Task { @MainActor in
                if self.parent.isFocused { self.parent.isFocused = false }
                self.parent.onMentionQueryChange(nil)
            }
        }
    }
}

private struct WorkStatusDot: View {
    let isWarn: Bool
    let isLive: Bool
    let reduceMotion: Bool
    @State private var pulse = false

    var body: some View {
        let color = isWarn ? SummonTheme.warn : SummonTheme.ok
        ZStack {
            if isLive && !reduceMotion {
                Circle()
                    .fill(color.opacity(pulse ? 0.0 : 0.35))
                    .frame(width: pulse ? 13 : 7, height: pulse ? 13 : 7)
                    .animation(.easeOut(duration: 1.4).repeatForever(autoreverses: false), value: pulse)
            }
            Circle()
                .fill(color)
                .frame(width: 7, height: 7)
        }
        .frame(width: 10, height: 10)
        .onAppear {
            if isLive && !reduceMotion { pulse = true }
        }
        .onChange(of: isLive) { _, live in
            pulse = live && !reduceMotion
        }
    }
}

private struct WorkElapsedClockText: View {
    let startedAtMs: Double

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let sec = max(0, Int((context.date.timeIntervalSince1970 * 1000 - startedAtMs) / 1000))
            let text: String = sec >= 3600
                ? String(format: "%d:%02d:%02d", sec / 3600, (sec % 3600) / 60, sec % 60)
                : String(format: "%d:%02d", sec / 60, sec % 60)
            Text(text)
                .summonFont(.caption2, weight: .medium)
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
    }
}

private struct HubCardRow: View {
    @Environment(SummonStore.self) private var store
    let message: SummonMessage
    let card: SummonJSONValue
    let roomID: String
    let onReply: () -> Void
    var onJumpRoom: ((String) -> Void)? = nil
    var onError: ((String) -> Void)? = nil
    @State private var busy = false
    @State private var foldExpanded = false

    private var kind: String { card["kind"].string ?? "relay" }
    private var status: String { card["status"].string ?? "open" }
    private var isActed: Bool { status != "open" }
    private var isUrgent: Bool { card["urgent"].bool == true }
    private var sourceRoom: SummonRoom? {
        guard let id = card["source_room_id"].string, !id.isEmpty, id != roomID else { return nil }
        return store.room(id: id)
    }
    private var hubRoom: SummonRoom? { store.room(id: roomID) }
    private var sourceLabel: String {
        if kind == "reminder" {
            if let leadID = hubRoom?.lead_bot_id, let bot = store.bot(id: leadID) { return bot.name }
            return "Summon"
        }
        return card["source_room_name"].string ?? card["title"].string ?? "动态"
    }
    private var bodyText: String {
        let s = (card["summary"].string ?? message.content).trimmingCharacters(in: .whitespacesAndNewlines)
        return s.isEmpty ? message.previewText : s
    }
    private var foldedItems: [SummonJSONValue] {
        let list = card["items"].array ?? []
        return list.count > 1 ? list : []
    }
    private var bubbleShape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 6, bottomTrailingRadius: 20, topTrailingRadius: 20)
    }

    private func runAction(_ action: String) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                _ = try await store.actOnMessageCard(messageID: message.id, action: action)
            } catch {
                onError?(error.localizedDescription)
            }
        }
    }

    @ViewBuilder
    private var avatarView: some View {
        if kind == "reminder", let leadID = hubRoom?.lead_bot_id, let bot = store.bot(id: leadID) {
            MemberAvatar(bot: bot, size: 28)
        } else if let sourceRoom {
            RoomAvatar(room: sourceRoom, size: 28, showOutline: false)
        } else if let botID = card["source_bot_id"].string, let bot = store.bot(id: botID) {
            MemberAvatar(bot: bot, size: 28)
        } else if let hubRoom {
            RoomAvatar(room: hubRoom, size: 28, showOutline: false)
        } else {
            Image(systemName: "bell.circle").foregroundStyle(.secondary).frame(width: 28, height: 28)
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            avatarView
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(sourceLabel)
                        .summonFont(.caption, weight: .medium)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if kind == "reminder" {
                        Text("提醒")
                            .font(.system(size: 10.5, weight: .semibold))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color(red: 0.71, green: 0.49, blue: 0.18).opacity(0.15), in: Capsule())
                            .foregroundStyle(Color(red: 0.71, green: 0.49, blue: 0.18))
                    } else if isUrgent {
                        Text(card["badge"].string ?? "告警")
                            .font(.system(size: 10.5, weight: .semibold))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color(red: 0.85, green: 0.42, blue: 0.22).opacity(0.16), in: Capsule())
                            .foregroundStyle(Color(red: 0.85, green: 0.42, blue: 0.22))
                    }
                    let timeText = SummonFormat.time(message.createdAt)
                    if !timeText.isEmpty {
                        Text(timeText)
                            .summonFont(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                    Spacer(minLength: 4)
                    Menu {
                        Button("引用回复", systemImage: "arrowshape.turn.up.left") { onReply() }
                        if kind == "relay" && !isActed {
                            Button("少推这类", systemImage: "bell.slash") { runAction("less_like_this") }
                        }
                        if let targetID = sourceRoom?.id {
                            Button("去原群", systemImage: "arrow.up.right.square") { onJumpRoom?(targetID) }
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.tertiary)
                            .frame(width: 24, height: 20)
                            .contentShape(Rectangle())
                    }
                }

                VStack(alignment: .leading, spacing: 8) {
                    if kind == "relay", let cardTitle = card["title"].string, !cardTitle.isEmpty, cardTitle != sourceLabel {
                        Text(cardTitle)
                            .summonFont(.subheadline, weight: .semibold)
                            .foregroundStyle(.primary)
                    }
                    MessageContentView(text: bodyText, isOwn: false).equatable()
                    if !foldedItems.isEmpty {
                        DisclosureGroup("已合并近 20 分钟内 \(foldedItems.count) 条同类动态", isExpanded: $foldExpanded) {
                            VStack(alignment: .leading, spacing: 4) {
                                ForEach(Array(foldedItems.enumerated()), id: \.offset) { _, it in
                                    HStack(alignment: .top, spacing: 6) {
                                        Text(SummonFormat.time(it["at"].string))
                                            .summonFont(.caption2).foregroundStyle(.tertiary)
                                        Text(it["summary"].string ?? "")
                                            .summonFont(.caption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            .padding(.top, 4)
                        }
                        .summonFont(.caption)
                        .tint(.secondary)
                    }
                    if kind == "relay", let sourceRoom {
                        HStack {
                            Spacer()
                            Button { onJumpRoom?(sourceRoom.id) } label: {
                                Text("去「\(sourceRoom.name)」↗")
                                    .summonFont(.caption, weight: .medium)
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    } else if kind == "reminder" {
                        if !isActed {
                            HStack(spacing: 8) {
                                Spacer()
                                Button("1 小时后") { runAction("snooze_reminder") }
                                    .summonFont(.caption, weight: .medium)
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                    .disabled(busy)
                                Button("知道了") { runAction("ack") }
                                    .summonFont(.caption, weight: .medium)
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                    .disabled(busy)
                            }
                        } else if let label = card["status_label"].string, !label.isEmpty {
                            HStack {
                                Spacer()
                                Text(label).summonFont(.caption2).foregroundStyle(.tertiary)
                            }
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .background(SummonTheme.botBubble, in: bubbleShape)
                .overlay {
                    bubbleShape.stroke(isUrgent ? Color(red: 0.85, green: 0.42, blue: 0.22).opacity(0.42) : SummonTheme.bubbleStroke, lineWidth: 0.7)
                }
                .contextMenu {
                    Button("引用回复", systemImage: "arrowshape.turn.up.left") { onReply() }
                    if kind == "relay" && !isActed {
                        Button("少推这类", systemImage: "bell.slash") { runAction("less_like_this") }
                    }
                    if let targetID = sourceRoom?.id {
                        Button("去原群", systemImage: "arrow.up.right.square") { onJumpRoom?(targetID) }
                    }
                }
            }
            Spacer(minLength: 24)
        }
    }
}

private struct HubQuestionBubbleRow: View {
    @Environment(SummonStore.self) private var store
    let sourceRoom: SummonRoom
    let pending: SummonPendingPrompt
    var onJumpRoom: ((String) -> Void)? = nil
    var onError: ((String) -> Void)? = nil
    @State private var replying = false
    @State private var replyText = ""
    @State private var busy = false
    @State private var feedbackText: String? = nil

    private var senderBot: SummonBot? {
        let id = pending.sender_id ?? sourceRoom.lead_bot_id ?? ""
        return store.bot(id: id)
    }
    private var senderName: String {
        pending.sender_name ?? senderBot?.name ?? sourceRoom.name
    }
    private var bubbleShape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 6, bottomTrailingRadius: 20, topTrailingRadius: 20)
    }

    private func sendReply() {
        let clean = replyText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, !clean.isEmpty else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await store.sendCrossRoomReply(
                    roomID: sourceRoom.id,
                    text: clean,
                    replyTo: pending.kind == "reply" ? pending.message_id : nil,
                    taskID: pending.task_id,
                    senderID: pending.sender_id
                )
                replyText = ""
                replying = false
                feedbackText = "已回复至「\(sourceRoom.name)」"
            } catch {
                onError?(error.localizedDescription)
            }
        }
    }

    private func dismissWaiting() {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await store.dismissAwaitingReply(
                    sourceRoom.id,
                    taskID: pending.task_id,
                    messageID: pending.kind == "reply" ? pending.message_id : nil
                )
                feedbackText = "已关闭等待 · 「\(sourceRoom.name)」"
            } catch {
                onError?(error.localizedDescription)
            }
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if let senderBot {
                MemberAvatar(bot: senderBot, size: 28)
            } else {
                RoomAvatar(room: sourceRoom, size: 28, showOutline: false)
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(senderName)
                        .summonFont(.caption, weight: .medium)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Button { onJumpRoom?(sourceRoom.id) } label: {
                        Text("来自「\(sourceRoom.name)」↗")
                            .summonFont(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                    let timeText = SummonFormat.time(pending.created_at)
                    if !timeText.isEmpty {
                        Text(timeText).summonFont(.caption2).foregroundStyle(.tertiary)
                    }
                }

                VStack(alignment: .leading, spacing: 8) {
                    if let feedbackText {
                        Label(feedbackText, systemImage: "checkmark.circle.fill")
                            .summonFont(.footnote, weight: .medium)
                            .foregroundStyle(SummonTheme.ok)
                    } else if let prompt = pending.prompt, let questions = prompt["questions"].array, !questions.isEmpty {
                        let virtualMsg = SummonMessage(
                            id: pending.message_id,
                            roomId: sourceRoom.id,
                            senderId: pending.sender_id ?? sourceRoom.lead_bot_id ?? "system",
                            content: pending.content ?? pending.preview ?? "",
                            createdAt: pending.created_at,
                            prompt: prompt
                        )
                        if let ctx = pending.content, !ctx.isEmpty, ctx != prompt["title"].string {
                            MessageContentView(text: ctx, isOwn: false).equatable()
                        }
                        MessagePromptCardView(message: virtualMsg, roomID: sourceRoom.id, prompt: prompt)
                    } else {
                        let text = (pending.content ?? pending.preview ?? pending.title ?? "等待你的回复")
                        MessageContentView(text: text, isOwn: false).equatable()
                        if replying {
                            HStack(spacing: 8) {
                                TextField("直接回复到「\(sourceRoom.name)」…", text: $replyText)
                                    .textFieldStyle(.roundedBorder)
                                    .summonFont(.footnote)
                                    .onSubmit { sendReply() }
                                Button("发送") { sendReply() }
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                    .disabled(busy || replyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            }
                        } else {
                            HStack(spacing: 8) {
                                Spacer()
                                Button("不用等") { dismissWaiting() }
                                    .summonFont(.caption, weight: .medium)
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                    .disabled(busy)
                                Button("回复到原群") { replying = true }
                                    .summonFont(.caption, weight: .medium)
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                    .disabled(busy)
                            }
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .background(feedbackText != nil ? SummonTheme.ok.opacity(0.08) : SummonTheme.botBubble, in: bubbleShape)
                .overlay {
                    bubbleShape.stroke(feedbackText != nil ? SummonTheme.ok.opacity(0.28) : SummonTheme.bubbleStroke, lineWidth: 0.7)
                }
            }
            Spacer(minLength: 24)
        }
    }
}

private struct HubIdeaBubbleRow: View {
    @Environment(SummonStore.self) private var store
    let idea: SummonJSONValue
    var onJumpRoom: ((String) -> Void)? = nil
    var onError: ((String) -> Void)? = nil
    @State private var busy = false
    @State private var feedbackText: String? = nil

    private var ideaID: String { idea["id"].stringValue }
    private var senderBot: SummonBot? {
        if let id = idea["source_bot_id"].string, let bot = store.bot(id: id) { return bot }
        return store.bots.first { $0.role_id == "eggbot" }
    }
    private var senderName: String { idea["source_bot_name"].string ?? senderBot?.name ?? "EggBot" }
    private var sourceRoomID: String? {
        guard let id = idea["room_id"].string, !id.isEmpty, store.room(id: id) != nil else { return nil }
        return id
    }
    private var sourceRoomName: String? {
        idea["source_room_name"].string ?? sourceRoomID.flatMap { store.room(id: $0)?.name }
    }
    private var bubbleShape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 6, bottomTrailingRadius: 20, topTrailingRadius: 20)
    }

    private func runAction(_ action: String) {
        guard !busy, !ideaID.isEmpty else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                _ = try await store.actOnFieldIdea(id: ideaID, action: action)
                feedbackText = action == "adopt" ? "已采纳建议" : action == "snooze" ? "已延后 24 小时" : "已忽略"
            } catch {
                onError?(error.localizedDescription)
            }
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if let senderBot {
                MemberAvatar(bot: senderBot, size: 28)
            } else {
                Image(systemName: "lightbulb.circle").foregroundStyle(SummonTheme.ok).frame(width: 28, height: 28)
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Text(senderName)
                        .summonFont(.caption, weight: .medium)
                        .foregroundStyle(.secondary)
                    Text("建议")
                        .font(.system(size: 10.5, weight: .semibold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(SummonTheme.ok.opacity(0.14), in: Capsule())
                        .foregroundStyle(SummonTheme.ok)
                    if let sourceRoomName {
                        if let sourceRoomID {
                            Button { onJumpRoom?(sourceRoomID) } label: {
                                Text("关联「\(sourceRoomName)」↗")
                                    .summonFont(.caption2).foregroundStyle(.tertiary)
                            }
                            .buttonStyle(.plain)
                        } else {
                            Text("关联「\(sourceRoomName)」").summonFont(.caption2).foregroundStyle(.tertiary)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 8) {
                    if let feedbackText {
                        Label(feedbackText, systemImage: "checkmark.circle.fill")
                            .summonFont(.footnote, weight: .medium)
                            .foregroundStyle(SummonTheme.ok)
                    } else {
                        if let title = idea["title"].string, !title.isEmpty {
                            Text(title).summonFont(.subheadline, weight: .semibold).foregroundStyle(.primary)
                        }
                        if let summary = idea["summary"].string, !summary.isEmpty {
                            MessageContentView(text: summary, isOwn: false).equatable()
                        }
                        if let actionHint = idea["suggested_action"].string, !actionHint.isEmpty {
                            Text("建议：\(actionHint)").summonFont(.caption).foregroundStyle(.secondary)
                        }
                        HStack(spacing: 8) {
                            Spacer()
                            Button("不用了") { runAction("dismiss") }
                                .summonFont(.caption).foregroundStyle(.secondary)
                                .disabled(busy)
                            Button("稍后") { runAction("snooze") }
                                .summonFont(.caption, weight: .medium)
                                .buttonStyle(.bordered).controlSize(.small)
                                .disabled(busy)
                            Button("采纳") { runAction("adopt") }
                                .summonFont(.caption, weight: .medium)
                                .buttonStyle(.borderedProminent).controlSize(.small)
                                .disabled(busy)
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .background(SummonTheme.botBubble, in: bubbleShape)
                .overlay {
                    bubbleShape.stroke(SummonTheme.bubbleStroke, lineWidth: 0.7)
                }
            }
            Spacer(minLength: 24)
        }
    }
}

private struct MessageRow: View {
    @Environment(SummonStore.self) private var store
    let message: SummonMessage
    let roomID: String
    let previousID: String?
    let grouped: Bool
    var attachedHandoffs: [SummonTaskHandoff] = []
    var isLatestAvatarForSender: Bool = false
    let onReply: () -> Void

    private var bot: SummonBot? { store.bots.first { $0.id == message.senderId } }
    private var pending: SummonPendingMessage? { store.pendingMessage(for: message) }
    @State private var reference: SummonReference?
    @State private var failure: String?
    @State private var showDetails = false
    @State private var showHandoffs = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if message.isOwn { Spacer(minLength: 40) }
            if !message.isOwn {
                if grouped {
                    Color.clear.frame(width: 28, height: 1)
                } else if let bot {
                    MemberAvatar(
                        bot: bot,
                        size: 28,
                        motion: store.botMotion(for: bot.id, in: roomID),
                        animated: isLatestAvatarForSender
                    )
                } else {
                    Image(systemName: "bolt.circle").foregroundStyle(.secondary).frame(width: 28, height: 28)
                }
            }
            VStack(alignment: message.isOwn ? .trailing : .leading, spacing: 6) {
                if !message.isOwn && !grouped {
                    Text(store.name(for: message))
                        .summonFont(.caption, weight: .medium)
                        .foregroundStyle(.secondary)
                }
                if let replyID = message.replyTo, replyID != previousID {
                    if let quoted = store.messagesForRoom(roomID).first(where: { $0.id == replyID }) {
                        HStack(spacing: 8) {
                            Capsule()
                                .fill(SummonTheme.ok)
                                .frame(width: 2.5)
                            Text("\(store.name(for: quoted))：\(quoted.previewText)")
                                .summonFont(.caption)
                                .lineLimit(3)
                                .foregroundStyle(.secondary)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(SummonTheme.quoteBackground, in: RoundedRectangle(cornerRadius: 12))
                    } else {
                        Button("查看引用的消息") { reference = SummonReference(kind: "event", id: replyID) }.summonFont(.caption)
                    }
                }
                let allMentionTargets: [SummonMentionParser.Target] = store.bots.map {
                    SummonMentionParser.Target(id: $0.id, name: $0.name, colorHex: $0.resolvedAvatar.color)
                }
                let inlineMentionIDs = Set(SummonMentionParser.extractMentionIDs(from: message.content, targets: allMentionTargets))
                let topMentions = message.mentions.filter { !inlineMentionIDs.contains($0) }
                if !topMentions.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(topMentions, id: \.self) { id in
                            Text("@" + store.name(for: id))
                                .summonFont(.caption2, weight: .medium)
                                .foregroundStyle(SummonTheme.ok)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(SummonTheme.ok.opacity(0.14), in: Capsule())
                        }
                    }
                }
                let hasBubbleContent = !message.content.isEmpty || message.trimmedDetails != nil
                if hasBubbleContent {
                    let bubbleShape = UnevenRoundedRectangle(
                        topLeadingRadius: 20,
                        bottomLeadingRadius: message.isOwn ? 20 : 6,
                        bottomTrailingRadius: message.isOwn ? 6 : 20,
                        topTrailingRadius: 20
                    )
                    VStack(alignment: .leading, spacing: 8) {
                        if !message.content.isEmpty {
                            MessageContentView(text: message.content, isOwn: message.isOwn, mentionTargets: allMentionTargets)
                                .equatable()
                        }
                        if let detailText = message.trimmedDetails {
                            if !message.content.isEmpty {
                                Divider().opacity(0.45)
                            }
                            Button { showDetails.toggle() } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: showDetails ? "chevron.down" : "chevron.right")
                                        .font(.system(size: 10, weight: .semibold))
                                    Text(showDetails ? "收起技术明细" : "展开技术明细")
                                        .summonFont(.caption2)
                                }
                                .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                            if showDetails {
                                MessageContentView(text: detailText, isOwn: false)
                                    .equatable()
                                    .opacity(0.88)
                            }
                        }
                        if let acks = message.acks, !acks.isEmpty {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 6) {
                                    ForEach(acks) { ack in
                                        HStack(spacing: 4) {
                                            Image(systemName: "checkmark")
                                                .font(.system(size: 9, weight: .bold))
                                                .foregroundStyle(SummonTheme.ok)
                                            Text(ack.label ?? "收到")
                                                .summonFont(.caption2, weight: .semibold)
                                                .foregroundStyle(SummonTheme.ok)
                                            Text(store.name(for: ack.botId))
                                                .summonFont(.caption2)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 3)
                                        .background(SummonTheme.surface.opacity(0.85), in: Capsule())
                                        .overlay { Capsule().stroke(SummonTheme.bubbleStroke, lineWidth: 0.6) }
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .background(message.isOwn ? SummonTheme.userBubble : SummonTheme.botBubble, in: bubbleShape)
                    .overlay {
                        if !message.isOwn {
                            bubbleShape.stroke(SummonTheme.bubbleStroke, lineWidth: 0.7)
                        }
                    }
                }
                if !attachedHandoffs.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Button { showHandoffs.toggle() } label: {
                            HStack(spacing: 4) {
                                Image(systemName: showHandoffs ? "chevron.down" : "chevron.right")
                                    .font(.system(size: 10, weight: .semibold))
                                Text("协作过程（\(attachedHandoffs.count) 条内部交接）")
                                    .summonFont(.caption2)
                            }
                            .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                        if showHandoffs {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(attachedHandoffs) { item in
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(item.sender_name ?? store.name(for: item.sender_id))
                                            .summonFont(.caption2, weight: .semibold)
                                            .foregroundStyle(.secondary)
                                        Text(item.details)
                                            .summonFont(.caption)
                                            .foregroundStyle(.primary)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                    .padding(8)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 8))
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(SummonTheme.surface.opacity(0.7), in: RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).stroke(SummonTheme.bubbleStroke, lineWidth: 0.6) }
                }
                if !message.isOwn, let prompt = message.prompt, !(prompt["questions"].array ?? []).isEmpty {
                    MessagePromptCardView(message: message, roomID: roomID, prompt: prompt)
                }
                Group {
                    let mediaItems = ChatMediaItem.extract(from: message)
                    let fileAttachments = message.attachments.filter { !$0.isImage || $0.resolvedPreviewPath == nil }
                    let nonImageRefs = message.references.filter { ref in
                        !(ref.kind == "workspace_file" && ref.filePath.map(SummonAttachment.isImageFileName) == true && ref.path != nil)
                    }
                    if !mediaItems.isEmpty {
                        ChatMediaGalleryView(items: mediaItems)
                    }
                    ForEach(fileAttachments) { attachment in AttachmentRow(attachment: attachment) }
                    ForEach(nonImageRefs, id: \.self) { ref in
                        Button { reference = ref } label: {
                            Label(store.label(ref), systemImage: "link")
                                .summonFont(.caption)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(SummonTheme.surface, in: Capsule())
                                .overlay { Capsule().stroke(SummonTheme.bubbleStroke, lineWidth: 0.6) }
                        }
                        .buttonStyle(.plain)
                    }
                    if !hasBubbleContent, let acks = message.acks, !acks.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(acks) { ack in
                                    HStack(spacing: 4) {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 9, weight: .bold))
                                            .foregroundStyle(SummonTheme.ok)
                                        Text(ack.label ?? "收到")
                                            .summonFont(.caption2, weight: .semibold)
                                            .foregroundStyle(SummonTheme.ok)
                                        Text(store.name(for: ack.botId))
                                            .summonFont(.caption2)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(SummonTheme.surface.opacity(0.85), in: Capsule())
                                    .overlay { Capsule().stroke(SummonTheme.bubbleStroke, lineWidth: 0.6) }
                                }
                            }
                        }
                    }
                }
                if let pending, pending.status != "sent" {
                    if pending.status == "sending" || pending.status == "queued" {
                        SendingProgressBar()
                    } else {
                        VStack(alignment: .trailing, spacing: 6) {
                            Text(pending.error ?? "保存状态待确认").summonFont(.caption2).foregroundStyle(SummonTheme.warn)
                            if pending.status == "rejected" {
                                Button("转回草稿") {
                                    do { try store.restoreRejectedMessage(pending) }
                                    catch { failure = error.localizedDescription }
                                }.summonFont(.caption).buttonStyle(.glass)
                            } else {
                                Button("查询并重试") { Task { await store.retryMessage(clientID: pending.clientID) } }
                                    .summonFont(.caption).buttonStyle(.glass).disabled(!store.protocolReady || store.sendingRoomIDs.contains(roomID))
                            }
                        }
                    }
                }
                if let failure { InlineError(message: failure) }
            }
            if !message.isOwn { Spacer(minLength: 20) }
        }
        .contextMenu {
            if let room = store.room(id: roomID), !room.isArchived, pending == nil || pending?.status == "sent" {
                Button("回复", systemImage: "arrowshape.turn.up.left", action: onReply)
                if store.protocolReady {
                    let ref = SummonReference(kind: "event", id: message.id)
                    let pinned = room.pins?.contains(ref) == true
                    Button(pinned ? "取消置顶" : "置顶", systemImage: "pin") {
                        Task {
                            do { try await store.setPin(ref, in: room, remove: pinned); failure = nil }
                            catch { failure = error.localizedDescription }
                        }
                    }
                }
            }
            if !message.content.isEmpty {
                Button("复制", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.content }
                ShareLink(item: message.content)
            }
        }
        .summonSheet(item: $reference) { ref in NavigationStack { SummonReferenceView(ref: ref) } }
    }
}

private enum MessageSegment: Identifiable {
    case text(id: Int, value: String)
    case code(id: Int, language: String, code: String)

    var id: Int {
        switch self {
        case .text(let id, _): id
        case .code(let id, _, _): id
        }
    }

    static func parse(_ source: String) -> [MessageSegment] {
        let lines = source.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var segments: [MessageSegment] = []
        var textLines: [String] = []
        var codeLines: [String] = []
        var inCode = false
        var language = ""
        var nextID = 0

        func flushText() {
            let joined = textLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                segments.append(.text(id: nextID, value: joined))
                nextID += 1
            }
            textLines.removeAll()
        }

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                if inCode {
                    segments.append(.code(id: nextID, language: language, code: codeLines.joined(separator: "\n")))
                    nextID += 1
                    codeLines.removeAll()
                    language = ""
                    inCode = false
                } else {
                    flushText()
                    language = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                    inCode = true
                }
            } else if inCode {
                codeLines.append(line)
            } else {
                textLines.append(line)
            }
        }
        if inCode {
            segments.append(.code(id: nextID, language: language, code: codeLines.joined(separator: "\n")))
        } else {
            flushText()
        }
        return segments.isEmpty ? [.text(id: 0, value: source)] : segments
    }
}

@MainActor
private enum MessageContentCache {
    private static var segmentCache: [String: [MessageSegment]] = [:]
    private static var markdownCache: [String: AttributedString] = [:]

    static func segments(for text: String) -> [MessageSegment] {
        if let cached = segmentCache[text] { return cached }
        let parsed = MessageSegment.parse(text)
        if segmentCache.count > 240 { segmentCache.removeAll(keepingCapacity: true) }
        segmentCache[text] = parsed
        return parsed
    }

    static func markdown(for value: String) -> AttributedString? {
        if let cached = markdownCache[value] { return cached }
        guard let parsed = try? AttributedString(
            markdown: value,
            options: AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) else { return nil }
        if markdownCache.count > 240 { markdownCache.removeAll(keepingCapacity: true) }
        markdownCache[value] = parsed
        return parsed
    }
}

private struct SendingProgressBar: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let trackWidth: CGFloat = 76
    private let indicatorWidth: CGFloat = 28

    var body: some View {
        ZStack(alignment: .leading) {
            Capsule()
                .fill(Color.secondary.opacity(0.18))
            if reduceMotion {
                Capsule()
                    .fill(Color.secondary.opacity(0.65))
                    .frame(width: trackWidth * 0.45)
            } else {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                    let raw = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.15) / 1.15
                    let eased = raw < 0.5 ? 2 * raw * raw : 1 - pow(-2 * raw + 2, 2) / 2
                    let travel = trackWidth + indicatorWidth
                    Capsule()
                        .fill(Color.secondary.opacity(0.72))
                        .frame(width: indicatorWidth)
                        .offset(x: -indicatorWidth + travel * CGFloat(eased))
                }
            }
        }
        .frame(width: trackWidth, height: 3)
        .clipShape(Capsule())
        .padding(.top, 2)
        .accessibilityLabel("正在发送")
    }
}

private struct MessageContentView: View, Equatable {
    let text: String
    let isOwn: Bool
    var mentionTargets: [SummonMentionParser.Target] = []

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.text == rhs.text && lhs.isOwn == rhs.isOwn && lhs.mentionTargets == rhs.mentionTargets
    }

    var body: some View {
        let segments = MessageContentCache.segments(for: text)
        VStack(alignment: .leading, spacing: 10) {
            ForEach(segments) { segment in
                switch segment {
                case .text(_, let value):
                    markdownText(value)
                        .foregroundStyle(isOwn ? SummonTheme.userBubbleText : Color.primary)
                        .textSelection(.enabled)
                case .code(_, let language, let code):
                    CodeBlockCard(language: language, code: code)
                }
            }
        }
    }

    @ViewBuilder
    private func markdownText(_ value: String) -> some View {
        let base = MessageContentCache.markdown(for: value) ?? AttributedString(value)
        if !mentionTargets.isEmpty && (value.contains("@") || value.contains("＠")) {
            Text(highlightMentions(in: base))
        } else {
            Text(base)
        }
    }

    private func highlightMentions(in source: AttributedString) -> AttributedString {
        var result = source
        let plain = String(result.characters)
        let matches = SummonMentionParser.findMatches(in: plain, targets: mentionTargets)
        guard !matches.isEmpty else { return result }
        for match in matches {
            guard let stringRange = Range(match.range, in: plain) else { continue }
            let startOffset = plain.distance(from: plain.startIndex, to: stringRange.lowerBound)
            let charCount = plain.distance(from: stringRange.lowerBound, to: stringRange.upperBound)
            let lower = result.index(result.startIndex, offsetByCharacters: startOffset)
            let upper = result.index(lower, offsetByCharacters: charCount)
            let attrRange = lower..<upper
            if isOwn {
                result[attrRange].foregroundColor = Color.white
                result[attrRange].backgroundColor = Color.white.opacity(0.18)
            } else {
                result[attrRange].foregroundColor = Color(summonHex: match.colorHex)
            }
            result[attrRange].inlinePresentationIntent = .stronglyEmphasized
        }
        return result
    }
}

private struct CodeBlockCard: View {
    let language: String
    let code: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "代码" : language.uppercased())
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                    Task {
                        try? await Task.sleep(for: .milliseconds(1400))
                        copied = false
                    }
                } label: {
                    Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(copied ? SummonTheme.ok : .secondary)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .overlay(alignment: .bottom) {
                Rectangle().fill(SummonTheme.hairline).frame(height: 0.6)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(size: 13, design: .monospaced))
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)
                    .padding(12)
            }
        }
        .background(SummonTheme.codeBackground, in: RoundedRectangle(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
    }
}

final class SummonImageCache: @unchecked Sendable {
    static let shared = SummonImageCache()
    private let cache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 120
        c.totalCostLimit = 48 * 1024 * 1024
        return c
    }()

    func image(for key: String) -> UIImage? {
        cache.object(forKey: key as NSString)
    }

    func store(_ image: UIImage, for key: String) {
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        cache.setObject(image, forKey: key as NSString, cost: max(1, cost))
    }

    nonisolated static func downsample(data: Data, maxPixelSize: Int = 640) -> UIImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options) else {
            return UIImage(data: data)
        }
        let thumbOptions = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ] as CFDictionary
        if let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions) {
            return UIImage(cgImage: cgImage)
        }
        return UIImage(data: data)
    }
}

struct ChatMediaItem: Identifiable, Hashable {
    let id: String
    let name: String
    let thumbPath: String
    let fullPath: String
    let downloadPath: String

    static func extract(from message: SummonMessage) -> [ChatMediaItem] {
        var result: [ChatMediaItem] = []
        for att in message.attachments {
            guard att.isImage, let preview = att.resolvedPreviewPath else { continue }
            let thumb = preview + (preview.contains("?") ? "&" : "?") + "thumb=1"
            result.append(ChatMediaItem(
                id: "att:\(att.id)",
                name: att.name,
                thumbPath: thumb,
                fullPath: preview,
                downloadPath: att.downloadPath
            ))
        }
        for ref in message.references {
            guard ref.kind == "workspace_file",
                  let fp = ref.filePath,
                  SummonAttachment.isImageFileName(fp),
                  let basePath = ref.path else { continue }
            let preview = basePath + (basePath.contains("?") ? "&" : "?") + "preview=1"
            let thumb = preview + "&thumb=1"
            let name = (fp as NSString).lastPathComponent
            result.append(ChatMediaItem(
                id: "ws:\(ref.workspaceId ?? ""):\(fp)",
                name: name.isEmpty ? fp : name,
                thumbPath: thumb,
                fullPath: preview,
                downloadPath: basePath
            ))
        }
        return result
    }
}

private struct StagedImageThumbView: View {
    @Environment(SummonStore.self) private var store
    let item: SummonAttachment
    let onRemove: () -> Void
    @State private var thumb: UIImage?

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Group {
                if let thumb {
                    Image(uiImage: thumb)
                        .resizable()
                        .scaledToFill()
                } else {
                    ZStack {
                        SummonTheme.surface
                        Image(systemName: "photo")
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .frame(width: 60, height: 60)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }

            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 20, height: 20)
                    .background(Color.black.opacity(0.75), in: Circle())
                    .overlay { Circle().stroke(SummonTheme.background, lineWidth: 1.5) }
            }
            .buttonStyle(.plain)
            .offset(x: 5, y: -5)
            .accessibilityLabel("移除图片 \(item.name)")
        }
        .padding(.top, 5)
        .padding(.trailing, 5)
        .task(id: item.id) {
            guard let url = store.stagedAttachmentURL(item) else { return }
            let key = "staged:\(item.id)"
            if let cached = SummonImageCache.shared.image(for: key) {
                thumb = cached
                return
            }
            let decoded: UIImage? = await Task.detached(priority: .userInitiated) {
                guard let data = try? Data(contentsOf: url) else { return nil }
                return SummonImageCache.downsample(data: data, maxPixelSize: 180)
            }.value
            if let decoded {
                SummonImageCache.shared.store(decoded, for: key)
                thumb = decoded
            }
        }
    }
}

private struct CachedThumbImageView: View {
    @Environment(SummonStore.self) private var store
    let item: ChatMediaItem
    let maxPixelSize: Int
    let loadThumb: Bool
    @State private var image: UIImage?
    @State private var failed = false

    private var cacheKey: String {
        "\(store.activeNodeID ?? "local"):\(loadThumb ? item.thumbPath : item.fullPath):\(maxPixelSize)"
    }

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
            } else if failed {
                VStack(spacing: 6) {
                    Image(systemName: "photo")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                    Text(item.name)
                        .summonFont(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .padding(12)
            } else {
                ProgressView()
                    .controlSize(.small)
            }
        }
        .task(id: "\(cacheKey):\(store.protocolReady)") {
            if let cached = SummonImageCache.shared.image(for: cacheKey) {
                image = cached
                return
            }
            guard store.protocolReady else { return }
            failed = false
            do {
                let data = try await store.imageData(path: loadThumb ? item.thumbPath : item.fullPath, thumb: loadThumb)
                guard !Task.isCancelled else { return }
                let px = maxPixelSize
                let decoded = await Task.detached(priority: .userInitiated) {
                    SummonImageCache.downsample(data: data, maxPixelSize: px)
                }.value
                guard !Task.isCancelled else { return }
                if let decoded {
                    SummonImageCache.shared.store(decoded, for: cacheKey)
                    image = decoded
                } else {
                    failed = true
                }
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }
}

private struct ChatMediaGalleryView: View {
    let items: [ChatMediaItem]
    @State private var currentIndex = 0
    @State private var lightboxIndex: Int?

    var body: some View {
        Group {
            if items.count == 1, let first = items.first {
                Button { lightboxIndex = 0 } label: {
                    CachedThumbImageView(item: first, maxPixelSize: 640, loadThumb: true)
                        .frame(maxWidth: 268, minHeight: 110, maxHeight: 240)
                        .background(SummonTheme.surface.opacity(0.65))
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                        .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                }
                .buttonStyle(.plain)
            } else if items.count > 1 {
                ZStack {
                    TabView(selection: $currentIndex) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                            Button { lightboxIndex = idx } label: {
                                CachedThumbImageView(item: item, maxPixelSize: 640, loadThumb: true)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                            }
                            .buttonStyle(.plain)
                            .tag(idx)
                        }
                    }
                    .tabViewStyle(.page(indexDisplayMode: .never))
                    .frame(width: 268, height: 220)
                    .background(SummonTheme.surface.opacity(0.65))
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }

                    VStack {
                        HStack {
                            Spacer()
                            Text("\(currentIndex + 1) / \(items.count)")
                                .font(.system(size: 11, weight: .semibold).monospacedDigit())
                                .foregroundStyle(.white)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Color.black.opacity(0.56), in: Capsule())
                        }
                        Spacer()
                        if items.count <= 8 {
                            HStack(spacing: 5) {
                                ForEach(0..<items.count, id: \.self) { idx in
                                    Circle()
                                        .fill(idx == currentIndex ? Color.white : Color.white.opacity(0.45))
                                        .frame(width: idx == currentIndex ? 6 : 5, height: idx == currentIndex ? 6 : 5)
                                }
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color.black.opacity(0.4), in: Capsule())
                        }
                    }
                    .padding(8)
                    .frame(width: 268, height: 220)
                    .allowsHitTesting(false)
                }
            }
        }
        .sheet(isPresented: Binding(get: { lightboxIndex != nil }, set: { if !$0 { lightboxIndex = nil } })) {
            ChatImageLightboxSheet(items: items, initialIndex: lightboxIndex ?? 0)
        }
    }
}

private struct ChatImageLightboxSheet: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let items: [ChatMediaItem]
    @State private var index: Int
    @State private var savedURL: URL?
    @State private var saving = false
    @State private var saveError: String?

    init(items: [ChatMediaItem], initialIndex: Int) {
        self.items = items
        _index = State(initialValue: max(0, min(items.count - 1, initialIndex)))
    }

    private var current: ChatMediaItem { items[max(0, min(items.count - 1, index))] }

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                TabView(selection: $index) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                        CachedThumbImageView(item: item, maxPixelSize: 2048, loadThumb: false)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .padding(8)
                            .tag(idx)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: items.count > 1 ? .automatic : .never))
            }
            .navigationTitle(items.count > 1 ? "\(index + 1) / \(items.count) · \(current.name)" : current.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if let savedURL {
                        ShareLink(item: savedURL) {
                            Image(systemName: "square.and.arrow.up")
                        }
                    } else {
                        Button {
                            Task {
                                saving = true; saveError = nil
                                defer { saving = false }
                                do { savedURL = try await store.downloadMedia(path: current.downloadPath, name: current.name) }
                                catch { saveError = error.localizedDescription }
                            }
                        } label: {
                            if saving { ProgressView().controlSize(.small) }
                            else { Image(systemName: "arrow.down.circle") }
                        }
                        .disabled(saving || !store.protocolReady)
                    }
                }
            }
            .onChange(of: index) { _, _ in savedURL = nil; saveError = nil }
            .overlay(alignment: .bottom) {
                if let saveError {
                    Text(saveError)
                        .summonFont(.caption)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Color.red.opacity(0.85), in: Capsule())
                        .padding(.bottom, 24)
                }
            }
        }
    }
}

struct AttachmentRow: View {
    @Environment(SummonStore.self) private var store
    let attachment: SummonAttachment
    @State private var fileURL: URL?
    @State private var previewURL: URL?
    @State private var errorMessage: String?
    @State private var downloading = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                Task {
                    downloading = true
                    defer { downloading = false }
                    do { let url = try await store.attachmentFileURL(attachment); fileURL = url; previewURL = url }
                    catch { errorMessage = error.localizedDescription }
                }
            } label: {
                HStack(spacing: 10) {
                    if downloading { ProgressView() }
                    else { Image(systemName: attachment.mimeType?.hasPrefix("image/") == true ? "photo" : "doc") }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(attachment.name).summonFont(.subheadline).lineLimit(2)
                        Text(attachment.formattedSize).summonFont(.caption2).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "arrow.down.circle").foregroundStyle(.secondary)
                }.padding(12).background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
            }.buttonStyle(.plain).disabled(downloading || attachment.staged == true || attachment.unavailable == true || !store.protocolReady)
            if attachment.unavailable == true { Text("附件不可用").summonFont(.caption2) }
            if let fileURL { ShareLink(item: fileURL) { Label("分享文件", systemImage: "square.and.arrow.up") }.summonFont(.caption) }
            if let errorMessage { InlineError(message: errorMessage) }
        }
        .quickLookPreview($previewURL)
    }
}

private struct MessagePromptCardView: View {
    @Environment(SummonStore.self) private var store
    let message: SummonMessage
    let roomID: String
    let prompt: SummonJSONValue

    @State private var deliveryError: String?
    @State private var saveToVault = true
    @State private var vaultName: String
    @State private var selectedByQuestion: [String: [String]] = [:]
    @State private var customByQuestion: [String: String] = [:]
    @State private var localSubmitting = false

    init(message: SummonMessage, roomID: String, prompt: SummonJSONValue) {
        self.message = message
        self.roomID = roomID
        self.prompt = prompt
        let target = prompt["secret_target"]
        _vaultName = State(initialValue: target["vault_name"].string ?? target["label"].string ?? prompt["title"].string ?? "")
    }

    private var submitting: Bool { localSubmitting || store.submittingSecrets.contains([store.activeNodeID, message.id]) }

    private var kind: String { prompt["kind"].string ?? "question" }
    private var questions: [SummonJSONValue] { prompt["questions"].array ?? [] }

    private var isClosed: Bool {
        message.promptAnswer?["closed"].bool == true
    }

    private var closedReason: String {
        message.promptAnswer?["reason"].string ?? "已随对话推进"
    }

    private var isSkipped: Bool {
        if message.promptAnswer?["skipped"].bool == true { return true }
        return store.messagesForRoom(roomID, includePending: false).first(where: { $0.promptResponse?["prompt_message_id"].string == message.id })?
            .promptResponse?["skipped"].bool == true
    }

    private var answeredItems: [SummonJSONValue]? {
        if isClosed || isSkipped { return [] }
        if let items = message.promptAnswer?["answers"].array, !items.isEmpty { return items }
        if let reply = store.messagesForRoom(roomID, includePending: false).first(where: { $0.promptResponse?["prompt_message_id"].string == message.id }),
           let items = reply.promptResponse?["answers"].array, !items.isEmpty {
            return items
        }
        return nil
    }

    private var isReady: Bool {
        guard !questions.isEmpty else { return false }
        return questions.allSatisfy { q in
            if q["required"].bool == false { return true }
            let qid = q["id"].stringValue
            let mode = q["mode"].string ?? "single"
            let hasSelected = !(selectedByQuestion[qid] ?? []).isEmpty
            let hasCustom = !(customByQuestion[qid] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            return mode == "text" ? hasCustom : (hasSelected || hasCustom)
        }
    }

    private var isInstantSingle: Bool {
        guard kind != "secret", questions.count == 1, let q = questions.first else { return false }
        let mode = q["mode"].string ?? "single"
        return mode == "single" && !(q["options"].array ?? []).isEmpty
    }

    private var instantHasCustomText: Bool {
        guard isInstantSingle, let q = questions.first else { return false }
        let qid = q["id"].stringValue
        return !(customByQuestion[qid] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                if answeredItems != nil {
                    if isClosed {
                        Text("已翻篇")
                            .summonFont(.caption2, weight: .semibold)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                        Text(closedReason)
                            .summonFont(.caption2)
                            .foregroundStyle(.tertiary)
                    } else if isSkipped {
                        Text("已跳过")
                            .summonFont(.caption2, weight: .semibold)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .background(Color.secondary.opacity(0.14), in: Capsule())
                    } else {
                        let label = switch kind {
                        case "secret": "已安全提交"
                        case "permission": "已确认权限"
                        case "confirm": "已确认"
                        default: "已提交选择"
                        }
                        Label(label, systemImage: "checkmark.circle.fill")
                            .summonFont(.caption2, weight: .semibold)
                            .foregroundStyle(SummonTheme.ok)
                    }
                } else {
                    Text(kind == "secret" ? "隐私输入" : kind == "permission" ? "权限确认" : kind == "confirm" ? "操作确认" : "待你选择")
                        .summonFont(.caption2, weight: .semibold)
                        .foregroundStyle(kind == "permission" ? SummonTheme.warn : .secondary)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background((kind == "permission" ? SummonTheme.warn : Color.secondary).opacity(0.14), in: Capsule())
                }
                if !isClosed, let title = prompt["title"].string, !title.isEmpty {
                    Text(title).summonFont(.caption, weight: .semibold).foregroundStyle(.primary)
                }
            }

            if let answeredItems {
                if isClosed {
                    EmptyView()
                } else if isSkipped {
                    Text("已跳过本次选择，由 Bot 自行处理").summonFont(.caption).foregroundStyle(.secondary)
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(answeredItems.enumerated()), id: \.offset) { _, ans in
                            let labels = (ans["selected_labels"].array ?? []).compactMap(\.string)
                            let custom = ans["custom_text"].string ?? ""
                            let summary = (labels + (custom.isEmpty ? [] : [custom])).joined(separator: " · ")
                            HStack(alignment: .top, spacing: 6) {
                                Text(ans["label"].string ?? ans["question_id"].stringValue)
                                    .summonFont(.caption).foregroundStyle(.secondary)
                                Text(ans["redacted"].bool == true ? "已提交" : (summary.isEmpty ? "—" : summary))
                                    .summonFont(.caption, weight: .medium).foregroundStyle(.primary)
                            }
                        }
                    }
                }
            } else {
                ForEach(Array(questions.enumerated()), id: \.offset) { idx, q in
                    let qid = q["id"].stringValue
                    let mode = q["mode"].string ?? "single"
                    let allowCustom = q["allow_custom"].bool ?? (mode != "text" && kind != "permission")
                    let options = q["options"].array ?? []
                    VStack(alignment: .leading, spacing: 7) {
                        HStack {
                            Text((questions.count > 1 ? "\(idx + 1). " : "") + q["label"].stringValue)
                                .summonFont(.footnote, weight: .semibold).foregroundStyle(.primary)
                            Spacer(minLength: 4)
                            Text((mode == "secret" ? "隐私输入" : mode == "multi" ? "多选" : mode == "text" ? "填写" : "单选") + (q["required"].bool == false ? " · 选填" : ""))
                                .summonFont(.caption2).foregroundStyle(.tertiary)
                        }
                        if mode != "text" {
                            ForEach(Array(options.enumerated()), id: \.offset) { _, opt in
                                let oid = opt["id"].stringValue
                                let selected = (selectedByQuestion[qid] ?? []).contains(oid)
                                let tone = opt["tone"].string ?? "default"
                                let accentColor: Color = tone == "primary" ? SummonTheme.ok : tone == "danger" ? .red : .primary
                                Button {
                                    if isInstantSingle {
                                        selectedByQuestion[qid] = [oid]
                                        customByQuestion[qid] = ""
                                        Task { await submit(overrideSelected: [qid: [oid]], overrideCustom: [qid: ""]) }
                                    } else {
                                        toggleOption(qid: qid, oid: oid, mode: mode)
                                    }
                                } label: {
                                    HStack(alignment: .top, spacing: 9) {
                                        Image(systemName: mode == "multi"
                                              ? (selected ? "checkmark.square.fill" : "square")
                                              : (selected ? "largecircle.fill.circle" : "circle"))
                                            .font(.system(size: 16))
                                            .foregroundStyle(selected ? accentColor : .secondary)
                                        VStack(alignment: .leading, spacing: 2) {
                                            HStack(spacing: 6) {
                                                Text(opt["label"].stringValue)
                                                    .summonFont(.footnote, weight: selected ? .semibold : .regular)
                                                    .foregroundStyle(.primary)
                                                if submitting && selected && isInstantSingle {
                                                    Text("提交中…")
                                                        .summonFont(.caption2, weight: .semibold)
                                                        .foregroundStyle(SummonTheme.ok)
                                                        .padding(.horizontal, 6).padding(.vertical, 1)
                                                        .background(SummonTheme.ok.opacity(0.14), in: Capsule())
                                                } else if opt["recommended"].bool == true {
                                                    Text("推荐")
                                                        .summonFont(.caption2, weight: .semibold)
                                                        .foregroundStyle(SummonTheme.ok)
                                                        .padding(.horizontal, 6).padding(.vertical, 1)
                                                        .background(SummonTheme.ok.opacity(0.14), in: Capsule())
                                                }
                                            }
                                            if let desc = opt["description"].string, !desc.isEmpty {
                                                Text(desc).summonFont(.caption2).foregroundStyle(.secondary)
                                            }
                                        }
                                        Spacer(minLength: 0)
                                    }
                                    .padding(.horizontal, 10).padding(.vertical, 8)
                                    .background(selected ? accentColor.opacity(0.10) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                                    .overlay {
                                        RoundedRectangle(cornerRadius: 10)
                                            .stroke(selected ? accentColor.opacity(0.6) : SummonTheme.bubbleStroke, lineWidth: selected ? 1.2 : 0.7)
                                    }
                                }
                                .buttonStyle(.plain)
                                .disabled(submitting || (isInstantSingle && !store.protocolReady))
                            }
                        }
                        if mode == "secret" || q["secret"].bool == true {
                            SecureField(q["custom_placeholder"].string ?? q["label"].stringValue, text: Binding(
                                get: { customByQuestion[qid] ?? "" }, set: { customByQuestion[qid] = $0 }))
                                .textFieldStyle(.roundedBorder).textInputAutocapitalization(.never).autocorrectionDisabled()
                                .disabled(submitting).privacySensitive()
                        } else if mode == "text" || allowCustom {
                            let placeholder = q["custom_placeholder"].string
                                ?? (mode == "text" ? "请输入回答…" : mode == "multi" ? "补充说明或自填其他选项（选填）" : "或自定义填写其他想法…")
                            TextField(placeholder, text: Binding(
                                get: { customByQuestion[qid] ?? "" },
                                set: { newVal in
                                    customByQuestion[qid] = newVal
                                    if mode == "single" && !newVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                        selectedByQuestion[qid] = []
                                    }
                                }
                            ))
                            .summonFont(.footnote)
                            .padding(.horizontal, 10).padding(.vertical, 8)
                            .background(SummonTheme.background, in: RoundedRectangle(cornerRadius: 10))
                            .overlay { RoundedRectangle(cornerRadius: 10).stroke(SummonTheme.bubbleStroke, lineWidth: 0.8) }
                            .submitLabel(.send)
                            .onSubmit { if isReady { Task { await submit() } } }
                            .disabled(submitting)
                        }
                    }
                }
                if kind == "secret" {
                    let target = prompt["secret_target"]["kind"].string ?? "vault"
                    if !["hub_login", "hub_register", "hub_password", "model_api_key"].contains(target) {
                        Toggle("保存到凭据保险箱", isOn: $saveToVault).disabled(target == "vault" || target == "env" || submitting)
                        if saveToVault { TextField("保险箱条目名称", text: $vaultName).textFieldStyle(.roundedBorder) }
                    }
                    if let deliveryError { InlineError(message: deliveryError) }
                }
                HStack(spacing: 8) {
                    Spacer()
                    Button("跳过") {
                        Task { await skip() }
                    }
                    .summonFont(.footnote, weight: .medium)
                    .buttonStyle(.bordered)
                    .disabled(submitting || !store.protocolReady)
                    if !isInstantSingle || instantHasCustomText {
                        Button {
                            Task { await submit() }
                        } label: {
                            Text(submitting ? "提交中…" : (prompt["submit_label"].string ?? (kind == "permission" ? "确认授权" : kind == "confirm" ? "确认" : "提交选择")))
                                .summonFont(.footnote, weight: .semibold)
                                .padding(.horizontal, 14).padding(.vertical, 7)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(submitting || !store.protocolReady || !isReady)
                    }
                }
            }
        }
        .padding(12)
        .background(answeredItems != nil ? SummonTheme.ok.opacity(0.07) : SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay {
            RoundedRectangle(cornerRadius: 16)
                .stroke(answeredItems != nil ? SummonTheme.ok.opacity(0.28) : (kind == "permission" ? SummonTheme.warn.opacity(0.42) : SummonTheme.bubbleStroke), lineWidth: 0.9)
        }
        .onAppear {
            if kind == "secret", answeredItems == nil {
                for q in questions where customByQuestion[q["id"].stringValue] == nil {
                    guard q["mode"].string != "secret", q["secret"].bool != true else { continue }
                    customByQuestion[q["id"].stringValue] = q["default_value"].string
                }
            }
        }
        .onChange(of: answeredItems != nil) { _, answered in
            if answered, kind == "secret" { customByQuestion.removeAll() }
        }
        .onDisappear { if kind == "secret" { customByQuestion.removeAll() } }
    }

    private func toggleOption(qid: String, oid: String, mode: String) {
        var current = selectedByQuestion[qid] ?? []
        if mode == "multi" {
            if let index = current.firstIndex(of: oid) { current.remove(at: index) }
            else { current.append(oid) }
        } else {
            current = current == [oid] ? [] : [oid]
            if !current.isEmpty { customByQuestion[qid] = "" }
        }
        selectedByQuestion[qid] = current
    }

    private func submit(overrideSelected: [String: [String]]? = nil, overrideCustom: [String: String]? = nil) async {
        guard (overrideSelected != nil || isReady), !submitting, store.protocolReady else { return }
        let activeSelected = overrideSelected ?? selectedByQuestion
        let activeCustom = overrideCustom ?? customByQuestion
        localSubmitting = true
        defer { localSubmitting = false }
        if kind == "secret" {
            let values = activeCustom
            customByQuestion.removeAll()
            let target = prompt["secret_target"]["kind"].string ?? "vault"
            do {
                try await store.submitSecretPrompt(message, values: values, selections: activeSelected,
                    saveToVault: saveToVault && target != "model_api_key", vaultName: vaultName)
                deliveryError = nil
            } catch { deliveryError = error.localizedDescription }
            return
        }
        var answers: [SummonJSONValue] = []
        var lines: [String] = []
        for q in questions {
            let qid = q["id"].stringValue
            let label = q["label"].stringValue
            let options = q["options"].array ?? []
            let optMap = Dictionary(uniqueKeysWithValues: options.map { ($0["id"].stringValue, $0["label"].stringValue) })
            let selectedIds = (activeSelected[qid] ?? []).filter { optMap[$0] != nil }
            let selectedLabels = selectedIds.compactMap { optMap[$0] }
            let customText = (activeCustom[qid] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if selectedIds.isEmpty && customText.isEmpty { continue }
            var item: [String: SummonJSONValue] = [
                "question_id": .string(qid),
                "label": .string(label),
                "selected_ids": .array(selectedIds.map(SummonJSONValue.string)),
                "selected_labels": .array(selectedLabels.map(SummonJSONValue.string))
            ]
            if q["mode"].string == "secret" || q["secret"].bool == true {
                item["redacted"] = .bool(true)
                answers.append(.object(item)); lines.append(label + "：已填写")
                continue
            }
            if !customText.isEmpty { item["custom_text"] = .string(customText) }
            answers.append(.object(item))
            var parts = selectedLabels
            if !customText.isEmpty { parts.append(selectedLabels.isEmpty ? customText : "补充：\(customText)") }
            lines.append(questions.count == 1 ? "已选择：\(parts.joined(separator: "、"))" : "\(label)：\(parts.joined(separator: "、"))")
        }
        guard !answers.isEmpty else { return }
        await store.sendPromptResponse(roomID: roomID, message: message, answers: answers, summaryText: lines.joined(separator: "\n"))
    }

    private func skip() async {
        guard !submitting else { return }
        localSubmitting = true
        defer { localSubmitting = false }
        customByQuestion.removeAll()
        let text = kind == "permission" ? "已跳过权限确认" : "已跳过选择，由你自行处理"
        await store.sendPromptResponse(roomID: roomID, message: message, answers: [], summaryText: text, skipped: true)
    }
}

private extension SummonJSONValue {
    var executionPromptIdentity: [String] {
        [self["execution_ref"]["kind"].stringValue, self["execution_ref"]["id"].stringValue, String(self["control_version"].int ?? 0)]
    }
    var pendingRequestID: String { self["request_id"].string ?? self["id"].stringValue }
}

private struct ExecutionPendingPromptCard: View {
    @Environment(SummonStore.self) private var store
    let exec: SummonJSONValue
    let request: SummonJSONValue
    let onError: (String) -> Void

    @State private var selectedChoice = ""
    @State private var freeText = ""
    @State private var busy = false

    private var isApproval: Bool { request["kind"].string == "approval" }
    private var choices: [SummonJSONValue] { request["choices"].array ?? [] }
    private var currentValue: String { choices.isEmpty ? freeText.trimmingCharacters(in: .whitespacesAndNewlines) : selectedChoice }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 8) {
                Text(isApproval ? "执行权限审批" : "执行会话提问")
                    .summonFont(.caption2, weight: .semibold)
                    .foregroundStyle(isApproval ? SummonTheme.warn : .secondary)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background((isApproval ? SummonTheme.warn : Color.secondary).opacity(0.14), in: Capsule())
                let actorID = exec["execution_actor"]["id"].string ?? exec["bot_id"].string ?? ""
                Text(store.name(for: actorID) + (exec["engine"].string.map { " · \($0)" } ?? ""))
                    .summonFont(.caption, weight: .semibold).lineLimit(1)
            }
            if let q = request["question"].string, !q.isEmpty {
                Text(q).summonFont(.footnote).fixedSize(horizontal: false, vertical: true)
            }
            if !choices.isEmpty {
                HStack(spacing: 8) {
                    ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                        let cid = choice["id"].stringValue
                        let label = choice["label"].string ?? cid
                        let selected = selectedChoice == cid
                        let accent: Color = cid == "accept" ? SummonTheme.ok : ["deny", "decline", "cancel"].contains(cid) ? .red : .primary
                        Button {
                            selectedChoice = cid
                            Task { await submitValue(cid) }
                        } label: {
                            Text(busy && selected ? "\(label) · 提交中…" : label)
                                .summonFont(.footnote, weight: selected ? .semibold : .regular)
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(selected ? accent.opacity(0.14) : Color.clear, in: Capsule())
                                .overlay { Capsule().stroke(selected ? accent : SummonTheme.bubbleStroke, lineWidth: selected ? 1.2 : 0.7) }
                        }
                        .buttonStyle(.plain)
                        .disabled(busy || !store.protocolReady)
                    }
                }
            } else {
                TextField("输入回答…", text: $freeText)
                    .summonFont(.footnote)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .background(SummonTheme.background, in: RoundedRectangle(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).stroke(SummonTheme.bubbleStroke, lineWidth: 0.8) }
                    .submitLabel(.send)
                    .onSubmit { if !currentValue.isEmpty { Task { await submit() } } }
                    .disabled(busy)
            }
            let skipId = choices.first(where: { ["cancel", "decline", "deny"].contains($0["id"].stringValue) })?["id"].string
            if choices.isEmpty || skipId != nil {
                HStack(spacing: 8) {
                    Spacer()
                    if let skipId {
                        Button("跳过") {
                            Task { await submitValue(skipId) }
                        }
                        .summonFont(.footnote, weight: .medium)
                        .buttonStyle(.bordered)
                        .disabled(busy || !store.protocolReady)
                    }
                    if choices.isEmpty {
                        Button {
                            Task { await submit() }
                        } label: {
                            Text(busy ? "提交中…" : isApproval ? "确认审批" : "提交回答")
                                .summonFont(.footnote, weight: .semibold)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || !store.protocolReady || currentValue.isEmpty)
                    }
                }
            }
        }
        .padding(12)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.warn.opacity(0.4), lineWidth: 0.9) }
    }

    private func submit() async {
        await submitValue(currentValue)
    }

    private func submitValue(_ value: String) async {
        guard !busy, !value.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.submitPendingExecutionInput(
                target: exec["execution_ref"],
                controlVersion: exec["control_version"].int ?? 1,
                requestId: request["request_id"].string ?? request["id"].string,
                input: value
            )
            selectedChoice = ""
            freeText = ""
        } catch {
            onError(error.localizedDescription)
        }
    }
}

private struct AwaitingReplyGlowOverlay: View {
    let cornerRadius: CGFloat
    let isDark: Bool
    let reduceMotion: Bool

    private var colors: [Color] {
        if isDark {
            return [
                Color(summonHex: "#CFA065"),
                Color(summonHex: "#C97B68"),
                Color(summonHex: "#A288BF"),
                Color(summonHex: "#6E9FC0"),
                Color(summonHex: "#6FA17D"),
                Color(summonHex: "#CFA065"),
            ]
        } else {
            return [
                Color(summonHex: "#C48B52"),
                Color(summonHex: "#BD7160"),
                Color(summonHex: "#A87D91"),
                Color(summonHex: "#658AA0"),
                Color(summonHex: "#6E9170"),
                Color(summonHex: "#C48B52"),
            ]
        }
    }

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let progress = reduceMotion
                ? 0.375
                : (context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 7.5) / 7.5)
            let gradient = AngularGradient(
                gradient: Gradient(colors: colors),
                center: .center,
                angle: .degrees(progress * 360.0)
            )
            ZStack {
                RoundedRectangle(cornerRadius: cornerRadius)
                    .stroke(gradient, lineWidth: 3)
                    .blur(radius: 6)
                    .opacity(isDark ? 0.34 : 0.26)
                RoundedRectangle(cornerRadius: cornerRadius)
                    .stroke(gradient, lineWidth: 1.8)
            }
            .allowsHitTesting(false)
        }
    }
}
