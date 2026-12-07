import SwiftUI
import PhotosUI
import UniformTypeIdentifiers
import QuickLook

struct ChatView: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    let roomID: String
    var onJumpRoom: ((String) -> Void)? = nil
    @State private var hubFilter = "all"
    @State private var attachments: [SummonAttachment] = []
    @State private var showFiles = false
    @State private var photo: PhotosPickerItem?
    @State private var staging = false
    @State private var showReferences = false
    @State private var showDetails = false
    @State private var showModels = false
    @State private var activeExecutionRef: SummonReference?
    @State private var executionsExpanded = false
    @State private var drawerShowsExecutions = false
    @State private var showExecutionHistory = false
    @State private var recentExecutions: [SummonJSONValue] = []
    @State private var selectedTaskID: String?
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
    @FocusState private var composing: Bool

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
    private var roomTasks: [SummonRoomTask] { room?.isCompanion == true ? [] : store.tasksForRoom(roomID) }
    private var activeTask: SummonRoomTask? {
        if let selectedTaskID, let match = roomTasks.first(where: { $0.id == selectedTaskID }) { return match }
        return roomTasks.first
    }
    private var roomExecutions: [SummonJSONValue] { store.executionsForRoom(roomID) }
    private static let liveExecutionStatuses: Set<String> = ["opening", "running", "submitted", "waiting", "queued", "cooling_down", "needs_input", "awaiting_input"]
    private var workingBotIDs: Set<String>? {
        store.isRoomOpen(roomID) ? store.workingBotIDsForRoom(roomID) : nil
    }

    private func workMotion(for botID: String) -> String? {
        workingBotIDs.map { $0.contains(botID) ? "work" : "idle" }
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
        guard roomTasks.isEmpty, workingBotIDs != nil else { return nil }
        let items = activeBotItems
        return items.isEmpty ? nil : items[activityTickerIndex % items.count]
    }

    private var completingTickerItem: ActiveBotItem? {
        guard !reduceMotion, roomTasks.isEmpty, let workingBotIDs, let item = lastWorkingTickerItem,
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
            guard task.isWaiting, (task.user_replied_at ?? "").isEmpty, task.effectiveRuntimeStatus == nil else { return false }
            if task.status == "awaiting_user" || task.has_prompt == true { return true }
            if task.steps.contains(where: { $0.status == "awaiting_user" }) { return true }
            let combined = "\(task.status_label ?? "") \(task.waiting_reason ?? "")"
            for keyword in ["用户", "拍板", "确认", "回复", "回答", "选择", "授权", "审批", "点头", "等你", "待你", "决定", "意见"] {
                if combined.contains(keyword) { return true }
            }
            return false
        }
    }
    private var isAwaitingReply: Bool {
        unansweredStructuredPrompts.isEmpty && pendingInputExecutions.isEmpty && (unansweredOpenReply != nil || waitingUserTask != nil)
    }
    private var hasWaitingTaskDismiss: Bool {
        guard let task = activeTask else { return false }
        return task.isWaiting && (task.user_replied_at ?? "").isEmpty && task.effectiveRuntimeStatus == nil && task.has_prompt != true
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
                             handoffMap: [String: [SummonTaskHandoff]], lastBotByTask: [String: String]) -> some View {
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
                MessageRow(message: message, roomID: roomID, previousID: previous?.id, grouped: grouped, attachedHandoffs: attachedHandoffs) {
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
        let indexed = Array(displayed.enumerated())
        return ForEach(indexed, id: \.element.stableListID) { item in
            let previous: SummonMessage? = item.offset > 0 ? displayed[item.offset - 1] : nil
            return timelineRow(item.element, previous: previous, isFirst: item.offset == 0,
                               handoffMap: handoffMap, lastBotByTask: lastBotByTask)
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
        .alert("确认停止本群工作", isPresented: $confirmStopRoom) {
            Button("确认停止", role: .destructive) {
                Task {
                    do { try await store.stopRoom(roomID); localError = nil }
                    catch { localError = error.localizedDescription }
                }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("将立即打断本群所有在途 Bot 对话、运行中的工作会话，并将当前活跃任务标记为已停止。")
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
                            MemberAvatar(bot: bot, size: 24, motion: workMotion(for: bot.id))
                        } else if let room {
                            RoomAvatar(room: room, size: 24, showOutline: false, workingBotIDs: workingBotIDs)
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
                            Text(hubFilterTitle).summonFont(.caption, weight: .medium)
                            Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold))
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .glassEffect(.regular, in: Capsule())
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
        .onChange(of: photo) { _, item in
            guard let item else { return }
            Task { await stagePhoto(item) }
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
        .alert("确认停止任务", isPresented: $showStopTaskConfirm) {
            Button("确认停止", role: .destructive) {
                let target = confirmStopTask
                confirmStopTask = nil
                if let target {
                    Task {
                        do { try await store.stopRoomTask(roomID, taskID: target.id); localError = nil }
                        catch { localError = error.localizedDescription }
                    }
                }
            }
            Button("取消", role: .cancel) { confirmStopTask = nil }
        } message: {
            if let task = confirmStopTask {
                Text("将停止「\(task.title)」及其关联的运行中工作会话，停止后可随时点击「继续」恢复。")
            }
        }
    }

    private var sortedRoomExecutions: [SummonJSONValue] {
        roomExecutions.sorted { lhs, rhs in
            let lLive = Self.liveExecutionStatuses.contains(lhs["status"].stringValue)
            let rLive = Self.liveExecutionStatuses.contains(rhs["status"].stringValue)
            if lLive != rLive { return lLive }
            let lTime = lhs["updated_at"].string ?? lhs["created_at"].string ?? ""
            let rTime = rhs["updated_at"].string ?? rhs["created_at"].string ?? ""
            return lTime > rTime
        }
    }

    @ViewBuilder
    private func taskStepMarker(_ step: SummonTaskStep, index: Int) -> some View {
        switch step.status {
        case "done":
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(SummonTheme.ok)
                .frame(width: 18, height: 18)
        case "in_progress":
            Circle()
                .fill(SummonTheme.tint)
                .frame(width: 9, height: 9)
                .frame(width: 18, height: 18)
        case "waiting", "awaiting_user":
            Image(systemName: "clock.badge.questionmark")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(SummonTheme.warn)
                .frame(width: 18, height: 18)
        case "blocked":
            Image(systemName: "exclamationmark.circle.fill")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(SummonTheme.warn)
                .frame(width: 18, height: 18)
        case "skipped":
            Image(systemName: "minus.circle")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: 18, height: 18)
        default:
            Text("\(index + 1)")
                .summonFont(.caption2, weight: .semibold)
                .foregroundStyle(.secondary)
                .frame(width: 18, height: 18)
                .background(Circle().stroke(SummonTheme.bubbleStroke, lineWidth: 1))
        }
    }

    private func taskBadgeInfo(_ task: SummonRoomTask) -> (text: String, color: Color) {
        if task.status == "completed" { return ("已完成", SummonTheme.ok) }
        if task.status == "stopped" { return ("已停止", .secondary) }
        if task.isWaiting {
            let label = task.status_label?.trimmingCharacters(in: .whitespacesAndNewlines)
            return ((label?.isEmpty == false ? label! : "等待中"), SummonTheme.warn)
        }
        if task.isStalled { return ("已暂停", SummonTheme.warn) }
        if task.effectiveRuntimeStatus == "cooling_down" { return ("冷却中", SummonTheme.warn) }
        let label = task.status_label?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (label?.isEmpty == false ? label! : "进行中", SummonTheme.ok)
    }

    @ViewBuilder
    private func taskPlanDrawer(_ task: SummonRoomTask, liveExecs: [SummonJSONValue]) -> some View {
        let badge = taskBadgeInfo(task)
        let canStop = ["active", "waiting"].contains(task.status)
        let canResume = task.isStalled || task.status == "stopped" || task.isWaiting
        let canClear = ["completed", "stopped", "waiting", "awaiting_user"].contains(task.status) || task.isStalled
        VStack(alignment: .leading, spacing: 8) {
            if roomTasks.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(roomTasks.enumerated()), id: \.element.id) { idx, item in
                            Button {
                                selectedTaskID = item.id
                            } label: {
                                HStack(spacing: 4) {
                                    Circle()
                                        .fill(item.hasUnresolvedAlert || item.isWaiting || item.effectiveRuntimeStatus != nil || item.isStalled ? SummonTheme.warn : SummonTheme.ok)
                                        .frame(width: 6, height: 6)
                                    Text("\(idx + 1). \(item.title)")
                                        .summonFont(.caption2, weight: item.id == task.id ? .semibold : .regular)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(item.id == task.id ? SummonTheme.tint.opacity(0.14) : Color.clear, in: Capsule())
                                .overlay { Capsule().stroke(item.id == task.id ? SummonTheme.tint.opacity(0.4) : SummonTheme.bubbleStroke, lineWidth: 0.7) }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            HStack(spacing: 6) {
                Text(badge.text)
                    .summonFont(.caption2, weight: .semibold)
                    .foregroundStyle(badge.color)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(badge.color.opacity(0.14), in: Capsule())
                Text(task.title)
                    .summonFont(.caption, weight: .semibold)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text("\(task.doneCount)/\(task.totalCount) 步")
                    .summonFont(.caption2, weight: .medium)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                Spacer(minLength: 4)
                Button("明细") {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { drawerShowsExecutions = true }
                }
                .summonFont(.caption2, weight: .medium)
                .foregroundStyle(.secondary)
                .buttonStyle(.plain)
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { executionsExpanded = false }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("收起任务")
            }
            if let criteria = task.done_criteria, !criteria.isEmpty {
                Text("验收：\(criteria)")
                    .summonFont(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            if task.hasUnresolvedAlert, let alert = task.alert {
                HStack(alignment: .top, spacing: 6) {
                    Text("观察提示：\(alert.summary)")
                        .summonFont(.caption2, weight: .medium)
                        .foregroundStyle(SummonTheme.warn)
                    Spacer(minLength: 4)
                    Button("忽略") {
                        Task { try? await store.dismissTaskAlert(roomID, taskID: task.id) }
                    }
                    .summonFont(.caption2, weight: .semibold)
                    .foregroundStyle(SummonTheme.warn)
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(SummonTheme.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }
            if let rt = task.effectiveRuntimeStatus {
                Text(task.runtime_reason?.isEmpty == false ? task.runtime_reason! : (rt == "cooling_down" ? "引擎配额冷却中，到点自动续跑" : "等待同工作区前序写任务完成"))
                    .summonFont(.caption2, weight: .medium)
                    .foregroundStyle(SummonTheme.warn)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(SummonTheme.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }
            if task.isWaiting {
                let waitTitle = task.status_label?.isEmpty == false ? task.status_label! : "等待中"
                let waitDetail = task.waiting_reason?.isEmpty == false ? "\(waitTitle)：\(task.waiting_reason!)" : waitTitle
                Text(waitDetail)
                    .summonFont(.caption2, weight: .medium)
                    .foregroundStyle(SummonTheme.warn)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(SummonTheme.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }
            if task.isStalled, let reason = task.stall_reason, !reason.isEmpty {
                Text(reason)
                    .summonFont(.caption2, weight: .medium)
                    .foregroundStyle(SummonTheme.warn)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(SummonTheme.warn.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }
            if let summary = task.live_summary, !summary.isEmpty {
                HStack(alignment: .top, spacing: 6) {
                    Text("进展")
                        .summonFont(.caption2, weight: .semibold)
                        .foregroundStyle(SummonTheme.ok)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(SummonTheme.ok.opacity(0.14), in: Capsule())
                    Text(summary)
                        .summonFont(.caption2)
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let milestones = task.milestones, !milestones.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(milestones.suffix(4).reversed())) { item in
                        HStack(spacing: 5) {
                            Circle().fill(item.kind == "alert" ? SummonTheme.warn : SummonTheme.ok).frame(width: 4, height: 4)
                            Text(item.text).summonFont(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(task.steps.enumerated()), id: \.element.id) { idx, step in
                        let ownerID = step.owner ?? task.owner_bot_id
                        let ownerLabel: String = {
                            guard let ownerID, !ownerID.isEmpty else { return "" }
                            return ownerID == "user" ? store.userDisplayName : store.name(for: ownerID)
                        }()
                        let ownerBot = ownerID.flatMap { $0 == "user" ? nil : store.bot(id: $0) }
                        let matchedLive: ActiveBotItem? = step.status == "in_progress"
                            ? (activeBotItems.first { $0.id == ownerID } ?? (task.currentStep?.id == step.id ? activeBotItems.first : nil))
                            : nil
                        let matchedExec: SummonJSONValue? = {
                            guard step.status == "in_progress" else { return nil }
                            if let refID = matchedLive?.ref?.id, matchedLive?.ref?.kind == "session" {
                                return liveExecs.first { $0["execution_ref"]["id"].string == refID }
                            }
                            if let ownerID {
                                return liveExecs.first { ($0["execution_actor"]["id"].string ?? $0["bot_id"].string) == ownerID }
                            }
                            return nil
                        }()
                        let liveRef = matchedExec.flatMap { SummonReference($0["execution_ref"]) } ?? matchedLive?.ref
                        let liveHint: String = {
                            if let matchedExec {
                                let engine = matchedExec["kind"].string == "conversation" ? "内部对话" : (matchedExec["engine"].string ?? "执行")
                                let text = matchedExec["live_progress"].string ?? matchedExec["work_summary"].string ?? "执行中"
                                return "\(engine) · \(text)"
                            }
                            return matchedLive?.status ?? ""
                        }()
                        HStack(alignment: .top, spacing: 8) {
                            taskStepMarker(step, index: idx)
                                .padding(.top, 1)
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(step.title)
                                        .summonFont(.footnote, weight: step.status == "in_progress" ? .semibold : .regular)
                                        .foregroundStyle(step.status == "done" || step.status == "skipped" ? .secondary : .primary)
                                        .fixedSize(horizontal: false, vertical: true)
                                    Spacer(minLength: 4)
                                    if !ownerLabel.isEmpty {
                                        HStack(spacing: 3) {
                                            if let ownerBot { MemberAvatar(bot: ownerBot, size: 14, motion: "idle") }
                                            Text(ownerLabel)
                                                .summonFont(.caption2)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                    }
                                }
                                if let note = step.note, !note.isEmpty {
                                    Text(note)
                                        .summonFont(.caption2)
                                        .foregroundStyle(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                if !liveHint.isEmpty {
                                    if let liveRef {
                                        Button { activeExecutionRef = liveRef } label: {
                                            HStack(spacing: 4) {
                                                Circle().fill(SummonTheme.ok).frame(width: 5, height: 5)
                                                Text(liveHint)
                                                    .summonFont(.caption2, weight: .medium)
                                                    .foregroundStyle(SummonTheme.tint)
                                                    .lineLimit(1)
                                            }
                                        }
                                        .buttonStyle(.plain)
                                    } else {
                                        HStack(spacing: 4) {
                                            Circle().fill(SummonTheme.ok).frame(width: 5, height: 5)
                                            Text(liveHint)
                                                .summonFont(.caption2)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxHeight: 220)
            if let handoffs = task.handoffs, !handoffs.isEmpty {
                TaskHandoffsDisclosure(handoffs: handoffs)
            }
            HStack(spacing: 12) {
                Button("针对此任务补充/纠偏") {
                    store.setDraftTask(task, for: roomID)
                    executionsExpanded = false
                    composing = true
                }
                .summonFont(.caption, weight: .semibold)
                .foregroundStyle(SummonTheme.tint)
                .buttonStyle(.plain)
                if canResume {
                    Button("继续") {
                        Task {
                            do { try await store.resumeRoomTask(roomID, taskID: task.id); localError = nil }
                            catch { localError = error.localizedDescription }
                        }
                    }
                    .summonFont(.caption, weight: .semibold)
                    .foregroundStyle(SummonTheme.ok)
                    .buttonStyle(.plain)
                }
                if canClear {
                    Button("清除") {
                        Task {
                            do {
                                try await store.clearRoomTask(roomID, taskID: task.id)
                                if roomTasks.count <= 1 { executionsExpanded = false }
                                localError = nil
                            } catch { localError = error.localizedDescription }
                        }
                    }
                    .summonFont(.caption, weight: .medium)
                    .foregroundStyle(.secondary)
                    .buttonStyle(.plain)
                }
                Spacer()
                if canStop {
                    Button("停止任务…") {
                        confirmStopTask = task
                        showStopTaskConfirm = true
                    }
                    .summonFont(.caption, weight: .medium)
                    .foregroundStyle(SummonTheme.warn)
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 2)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        .padding(.horizontal, 14)
        .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 8)))
    }

    @ViewBuilder
    private func taskSummaryCard(_ task: SummonRoomTask, index: Int, total: Int) -> some View {
        let active = task.currentStep
        let items = activeBotItems
        let ownerBotID: String? = {
            if let owner = active?.owner, owner != "user", store.bot(id: owner) != nil { return owner }
            if let lead = task.owner_bot_id, store.bot(id: lead) != nil { return lead }
            return items.first?.bot?.id
        }()
        let ownerBot = ownerBotID.flatMap { store.bot(id: $0) }
        let labelText: String = {
            if task.status == "completed" { return "已完成" }
            if task.status == "stopped" { return "已停止" }
            if task.isWaiting {
                let custom = task.status_label?.trimmingCharacters(in: .whitespacesAndNewlines)
                return custom?.isEmpty == false ? custom! : "等待中"
            }
            if task.effectiveRuntimeStatus == "cooling_down" { return "冷却中" }
            if task.isStalled { return "已暂停" }
            let custom = task.status_label?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let custom, !custom.isEmpty { return custom }
            return total > 1 ? "\(index + 1)/\(total)" : "第 \(task.currentStepIndex)/\(task.totalCount) 步"
        }()
        let stepText: String = {
            if task.status == "completed" || task.status == "stopped" { return task.title }
            if task.isWaiting {
                if let reason = task.waiting_reason, !reason.isEmpty { return "\(task.title) · \(reason)" }
                return task.title
            }
            if task.effectiveRuntimeStatus == "cooling_down" { return "\(task.title) · 配额冷却中，到点自动续跑" }
            if let summary = task.live_summary, !summary.isEmpty { return "\(task.title) · \(summary)" }
            let base = active?.title ?? task.title
            if task.isStalled { return "\(base)（点击查看或继续）" }
            return base
        }()
        let progressRatio: Double = {
            if task.status == "completed" { return 1.0 }
            guard task.totalCount > 0 else { return 0.1 }
            return max(0.08, Double(task.doneCount) / Double(task.totalCount))
        }()
        let isWarn = task.hasUnresolvedAlert || task.isWaiting || task.effectiveRuntimeStatus != nil || task.isStalled
        let canDismissWaiting = task.isWaiting && (task.user_replied_at ?? "").isEmpty && task.effectiveRuntimeStatus == nil && task.has_prompt != true
        let showGlow = isAwaitingReply && canDismissWaiting
        HStack(spacing: 4) {
            Button {
                selectedTaskID = task.id
                withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                    if !executionsExpanded { drawerShowsExecutions = false }
                    executionsExpanded.toggle()
                }
            } label: {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        if let ownerBot {
                            let motion = workMotion(for: ownerBot.id)
                            let live = task.status == "active" && !task.isStalled
                            MemberAvatar(bot: ownerBot, size: 20, motion: live || motion == "idle" ? motion : nil)
                        }
                        if task.hasUnresolvedAlert {
                            Image(systemName: "exclamationmark.circle.fill")
                                .font(.system(size: 12))
                                .foregroundStyle(SummonTheme.warn)
                        }
                        Text(labelText)
                            .summonFont(.caption, weight: .semibold)
                            .foregroundStyle(isWarn ? SummonTheme.warn : (task.status == "completed" ? SummonTheme.ok : .primary))
                            .lineLimit(1)
                        Text("·")
                            .summonFont(.caption)
                            .foregroundStyle(.tertiary)
                        Text(stepText)
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Text("\(task.doneCount)/\(task.totalCount) 步")
                            .summonFont(.caption2, weight: .medium)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                        Image(systemName: executionsExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(SummonTheme.bubbleStroke)
                            Capsule()
                                .fill(isWarn ? SummonTheme.warn : SummonTheme.ok)
                                .frame(width: max(8, geo.size.width * progressRatio))
                        }
                    }
                    .frame(height: 2.5)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if canDismissWaiting {
                Button {
                    Task {
                        do {
                            try await store.dismissAwaitingReply(roomID, taskID: task.id)
                            localError = nil
                        } catch { localError = error.localizedDescription }
                    }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(store.dismissingRoomIDs.contains(roomID))
                .accessibilityLabel("关闭等待回复")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay {
            if showGlow {
                AwaitingReplyGlowOverlay(cornerRadius: 14, isDark: colorScheme == .dark, reduceMotion: reduceMotion)
            } else {
                RoundedRectangle(cornerRadius: 14).stroke(isWarn ? SummonTheme.warn.opacity(0.45) : SummonTheme.bubbleStroke, lineWidth: 0.7)
            }
        }
        .padding(.horizontal, 14)
    }

    @ViewBuilder
    private var taskSummaryDeck: some View {
        let tasks = roomTasks
        if tasks.count == 1, let only = tasks.first {
            taskSummaryCard(only, index: 0, total: 1)
                .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
        } else if tasks.count > 1 {
            let selectionBinding = Binding<String>(
                get: { activeTask?.id ?? tasks[0].id },
                set: { selectedTaskID = $0 }
            )
            VStack(spacing: 4) {
                TabView(selection: selectionBinding) {
                    ForEach(Array(tasks.enumerated()), id: \.element.id) { idx, task in
                        taskSummaryCard(task, index: idx, total: tasks.count)
                            .tag(task.id)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .frame(height: 48)
                HStack(spacing: 5) {
                    ForEach(tasks) { t in
                        Circle()
                            .fill(t.id == selectionBinding.wrappedValue ? SummonTheme.tint : SummonTheme.bubbleStroke)
                            .frame(width: t.id == selectionBinding.wrappedValue ? 6 : 4.5, height: t.id == selectionBinding.wrappedValue ? 6 : 4.5)
                    }
                }
            }
            .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
        }
    }

    @ViewBuilder
    private var executionDrawer: some View {
        let sorted = sortedRoomExecutions
        let liveExecs = sorted.filter { Self.liveExecutionStatuses.contains($0["status"].stringValue) }
        let recentFinished = Array(recentExecutions.filter { !Self.liveExecutionStatuses.contains($0["status"].stringValue) }.prefix(3))
        let visibleExecs = liveExecs + recentFinished
        let activeExecBotIDs = Set(liveExecs.compactMap { $0["execution_actor"]["id"].string ?? $0["bot_id"].string })
        let syntheticLive = activeBotItems.filter { !activeExecBotIDs.contains($0.id) }
        let activeCount = liveExecs.count + syntheticLive.count
        let totalCount = visibleExecs.count + syntheticLive.count
        if let task = activeTask, !drawerShowsExecutions {
            taskPlanDrawer(task, liveExecs: liveExecs)
        } else {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Label(activeCount > 0 ? "进行中（\(activeCount)）" : "最近执行", systemImage: "terminal")
                    .summonFont(.caption, weight: .semibold)
                    .foregroundStyle(.secondary)
                Spacer()
                Button("全部记录") { showExecutionHistory = true }.font(.caption2)
                if activeTask != nil {
                    Button("返回任务") {
                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { drawerShowsExecutions = false }
                    }
                    .summonFont(.caption2, weight: .medium)
                    .foregroundStyle(SummonTheme.tint)
                    .buttonStyle(.plain)
                }
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { executionsExpanded = false }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("收起执行过程")
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(syntheticLive) { item in
                        HStack(spacing: 10) {
                            if let bot = item.bot {
                                MemberAvatar(bot: bot, size: 22, motion: workMotion(for: bot.id))
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(item.name)
                                        .summonFont(.footnote, weight: .medium)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Text("进行中")
                                        .summonFont(.caption2, weight: .medium)
                                        .foregroundStyle(SummonTheme.ok)
                                }
                                Text(item.status)
                                    .summonFont(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                        }
                        .padding(.vertical, 4)
                    }
                    ForEach(Array(visibleExecs.enumerated()), id: \.offset) { _, exec in
                        if let ref = SummonReference(exec["execution_ref"]) {
                            let status = exec["status"].stringValue
                            let isLive = Self.liveExecutionStatuses.contains(status)
                            let actorID = exec["execution_actor"]["id"].string ?? exec["bot_id"].string
                            let actorName = actorID.map { store.name(for: $0) } ?? "执行会话"
                            let engineName = exec["kind"].string == "conversation" ? "内部对话" : (exec["engine"].string ?? "执行")
                            let progress = exec["live_progress"].string ?? exec["work_summary"].string ?? exec["waiting_summary"].string ?? ""
                            Button { activeExecutionRef = ref } label: {
                                HStack(spacing: 10) {
                                    if let actorID, let bot = store.bot(id: actorID) {
                                        let motion = workMotion(for: bot.id)
                                        MemberAvatar(bot: bot, size: 22, motion: isLive || motion == "idle" ? motion : nil)
                                    }
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text("\(actorName) · \(engineName)")
                                                .summonFont(.footnote, weight: .medium)
                                                .foregroundStyle(.primary)
                                                .lineLimit(1)
                                            Text(isLive ? "进行中" : SummonFormat.status(status))
                                                .summonFont(.caption2, weight: .medium)
                                                .foregroundStyle(isLive || status == "completed" ? SummonTheme.ok : (status == "needs_input" || status == "awaiting_input") ? SummonTheme.warn : .secondary)
                                        }
                                        if !progress.isEmpty {
                                            Text(progress)
                                                .summonFont(.caption)
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                        }
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 11, weight: .medium))
                                        .foregroundStyle(.tertiary)
                                }
                                .padding(.vertical, 5)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    if totalCount == 0 {
                        Text("当前暂无执行记录")
                            .summonFont(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .frame(maxHeight: 200)
            if totalCount > 0 {
                Divider()
                HStack {
                    Spacer()
                    Button("停止本群全部在途工作…") {
                        confirmStopRoom = true
                    }
                    .summonFont(.caption, weight: .medium)
                    .foregroundStyle(SummonTheme.warn)
                    .buttonStyle(.plain)
                }
                .padding(.top, 2)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
        .padding(.horizontal, 14)
        .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 8)))
        .task(id: roomID) {
            recentExecutions = []
            do {
                let page = try await store.executionPage("/api/executions?room=" + SummonAPIClient.component(roomID))
                if !Task.isCancelled { recentExecutions = page["items"].array ?? [] }
            } catch { if !Task.isCancelled { localError = error.localizedDescription } }
        }
        }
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
                    executionDrawer
                }
            }
            if !roomTasks.isEmpty {
                taskSummaryDeck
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
                if !files.isEmpty || !references.isEmpty || !mentions.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack {
                            ForEach(files) { item in
                                draftToken(item.name, icon: "doc") {
                                    store.setDraftAttachments(files.filter { $0.id != item.id }, for: roomID)
                                    store.discardStagedAttachment(item)
                                }
                            }
                            ForEach(references, id: \.self) { ref in
                                draftToken(store.label(ref), icon: "link") {
                                    store.setDraftReferences(references.filter { $0 != ref }, for: roomID)
                                }
                            }
                            ForEach(mentions, id: \.self) { id in
                                draftToken(store.name(for: id), icon: "at") {
                                    store.setDraftMentions(mentions.filter { $0 != id }, for: roomID)
                                }
                            }
                        }.padding(.horizontal, 18)
                    }
                }
            }
            if let room, !room.members.contains("user") {
                Label("正在查看 Bot 对话", systemImage: "eye").summonFont(.footnote).padding()
            } else {
                let anchoredTitle = store.draftTaskTitles[roomID]
                let quotedReply = replyID.flatMap { id in messages.first { $0.id == id } }
                let hasInlineContext = anchoredTitle != nil || replyID != nil
                let composerRadius: CGFloat = hasInlineContext ? 22 : 25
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
                GlassEffectContainer(spacing: 12) {
                    HStack(alignment: .bottom, spacing: 10) {
                        Menu {
                            Button("选择文件", systemImage: "folder") { showFiles = true }.disabled(staging || files.count >= 8)
                            PhotosPicker(selection: $photo, matching: .images) {
                                Label("照片图库", systemImage: "photo")
                            }.disabled(staging || files.count >= 8)
                            Button("引用资料", systemImage: "link") { showReferences = true }.disabled(!store.protocolReady)
                        } label: {
                            if staging { ProgressView().frame(width: 24, height: 30) }
                            else { Image(systemName: "plus").summonFont(.title2).frame(width: 24, height: 30) }
                        }
                        .buttonStyle(.glass).buttonBorderShape(.circle)
                        .accessibilityLabel("添加附件或引用")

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
                            }
                            HStack(alignment: .bottom, spacing: 8) {
                                TextField(composerPlaceholder, text: draftText, axis: .vertical)
                                    .lineLimit(1...6).focused($composing).padding(.vertical, 8)
                                if isAwaitingReply && !hasWaitingTaskDismiss {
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
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 5)
                                        .background(SummonTheme.surface.opacity(0.72), in: Capsule())
                                        .overlay { Capsule().stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                                    }
                                    .buttonStyle(.plain)
                                    .padding(.vertical, 5)
                                    .disabled(store.dismissingRoomIDs.contains(roomID))
                                    .accessibilityLabel("关闭等待回复")
                                }
                                if let room {
                                    Menu {
                                        ForEach(room.members.compactMap { store.bot(id: $0) }) { bot in
                                            Button {
                                                let next = mentions.contains(bot.id) ? mentions.filter { $0 != bot.id } : mentions + [bot.id]
                                                store.setDraftMentions(next, for: roomID)
                                            } label: {
                                                Label(bot.name, systemImage: mentions.contains(bot.id) ? "checkmark" : "at")
                                            }
                                        }
                                    } label: {
                                        Image(systemName: "at").foregroundStyle(mentions.isEmpty ? Color.secondary : Color.primary)
                                            .padding(.vertical, 10)
                                    }.accessibilityLabel("@ 成员")
                                }
                            }
                        }
                        .padding(.horizontal, hasInlineContext ? 12 : 16)
                        .padding(.top, hasInlineContext ? 8 : 3)
                        .padding(.bottom, 3)
                        .glassEffect(.regular, in: .rect(cornerRadius: composerRadius))
                        .overlay {
                            if isAwaitingReply {
                                AwaitingReplyGlowOverlay(cornerRadius: composerRadius, isDark: colorScheme == .dark, reduceMotion: reduceMotion)
                            }
                        }

                        Button { send() } label: {
                            Image(systemName: "arrow.up").summonFont(.title3, weight: .semibold)
                        }
                        .buttonStyle(ComposerActionButtonStyle(accent: composerAccent))
                        .disabled(staging || !store.protocolReady || store.sendingRoomIDs.contains(roomID) || !hasMessageContent)
                        .accessibilityLabel("发送消息")
                    }
                }.padding(.horizontal, 14).padding(.bottom, 8)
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

    private func stagePhoto(_ item: PhotosPickerItem) async {
        guard !staging, files.count < 8 else { return }
        staging = true; localError = nil
        let settings = store.settings
        defer { staging = false; photo = nil }
        do {
            guard let data = try await item.loadTransferable(type: Data.self) else { throw CocoaError(.fileReadCorruptFile) }
            guard !Task.isCancelled, settings.baseURL == store.settings.baseURL, settings.activeNodeID == store.activeNodeID else { return }
            let type = item.supportedContentTypes.first ?? .image
            let file = try store.stageAttachment(data: data, name: "照片.\(type.preferredFilenameExtension ?? "jpg")",
                                                  mimeType: type.preferredMIMEType ?? "application/octet-stream")
            store.setDraftAttachments(files + [file], for: roomID)
        } catch { localError = error.localizedDescription }
    }
}

private struct ComposerActionButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let accent: Color

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(.white)
            .frame(width: 44, height: 44)
            .background(accent, in: Circle())
            .contentShape(Circle())
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.9 : 1)
            .animation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.66), value: configuration.isPressed)
    }
}

private struct TaskHandoffsDisclosure: View {
    @Environment(SummonStore.self) private var store
    let handoffs: [SummonTaskHandoff]
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 4) {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                    Text("团队交接记录（\(handoffs.count) 条）")
                        .summonFont(.caption2)
                }
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            if expanded {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(handoffs) { item in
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
                .frame(maxHeight: 160)
            }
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
                    MemberAvatar(bot: bot, size: 28)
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
                if !message.mentions.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(message.mentions, id: \.self) { id in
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
                            MessageContentView(text: message.content, isOwn: message.isOwn)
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
                    ForEach(message.attachments) { attachment in AttachmentRow(attachment: attachment) }
                    ForEach(message.references, id: \.self) { ref in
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

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.text == rhs.text && lhs.isOwn == rhs.isOwn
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
        if let attributed = MessageContentCache.markdown(for: value) {
            Text(attributed)
        } else {
            Text(value)
        }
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

struct AttachmentRow: View {
    @Environment(SummonStore.self) private var store
    let attachment: SummonAttachment
    @State private var fileURL: URL?
    @State private var previewURL: URL?
    @State private var errorMessage: String?
    @State private var downloading = false
    @State private var previewImage: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let previewImage {
                Image(uiImage: previewImage).resizable().scaledToFit()
                    .frame(maxHeight: 260).clipShape(RoundedRectangle(cornerRadius: 14))
            }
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
        .task(id: "\(attachment.id):\(store.protocolReady)") {
            guard attachment.previewUrl != nil, store.protocolReady else { return }
            do { previewImage = UIImage(data: try await store.attachmentPreviewData(attachment)) }
            catch { /* The original file remains available using the download button. */ }
        }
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
                                    toggleOption(qid: qid, oid: oid, mode: mode)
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
                                                if opt["recommended"].bool == true {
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
                                .disabled(submitting)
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
                        Toggle("保存到凭据保险箱", isOn: $saveToVault).disabled(target == "vault" || submitting)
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

    private func submit() async {
        guard isReady, !submitting else { return }
        localSubmitting = true
        defer { localSubmitting = false }
        if kind == "secret" {
            let values = customByQuestion
            customByQuestion.removeAll()
            let target = prompt["secret_target"]["kind"].string ?? "vault"
            do {
                try await store.submitSecretPrompt(message, values: values, selections: selectedByQuestion,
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
            let selectedIds = (selectedByQuestion[qid] ?? []).filter { optMap[$0] != nil }
            let selectedLabels = selectedIds.compactMap { optMap[$0] }
            let customText = (customByQuestion[qid] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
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
                        } label: {
                            Text(label)
                                .summonFont(.footnote, weight: selected ? .semibold : .regular)
                                .padding(.horizontal, 12).padding(.vertical, 7)
                                .background(selected ? accent.opacity(0.14) : Color.clear, in: Capsule())
                                .overlay { Capsule().stroke(selected ? accent : SummonTheme.bubbleStroke, lineWidth: selected ? 1.2 : 0.7) }
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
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
            HStack(spacing: 8) {
                Spacer()
                if let skipId = choices.first(where: { ["cancel", "decline", "deny"].contains($0["id"].stringValue) })?["id"].string {
                    Button("跳过") {
                        Task { await submitValue(skipId) }
                    }
                    .summonFont(.footnote, weight: .medium)
                    .buttonStyle(.bordered)
                    .disabled(busy || !store.protocolReady)
                }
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
