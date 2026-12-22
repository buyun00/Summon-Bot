import SwiftUI
import UIKit
import PhotosUI
import UniformTypeIdentifiers

struct ChatView: View {
    @Environment(SummonStore.self) var store
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    let roomID: String
    var onJumpRoom: ((String) -> Void)? = nil
    @State var hubFilter = "all"
    @State private var attachments: [SummonAttachment] = []
    @State private var showFiles = false
    @State private var showPhotos = false
    @State private var selectedPhotos: [PhotosPickerItem] = []
    @State private var staging = false
    @State private var showReferences = false
    @State private var showDetails = false
    @State var showModels = false
    @State var activeExecutionRef: SummonReference?
    @State var executionsExpanded = false
    @State var expandedDoneStageTaskIDs: Set<String> = []
    @State private var showExecutionHistory = false
    @State var activityTickerIndex = 0
    @State private(set) var lastWorkingTickerItem: ActiveBotItem?
    @State var localError: String?
    @State var quoteScrollID: String?
    @State var nearBottom = true
    @State var userScrolling = false
    @State var scrollGesture = 0
    @State private(set) var sentRevision = 0
    @State var confirmStopRoom = false
    @State var confirmStopTask: SummonRoomTask?
    @State var showStopTaskConfirm = false
    @State var collapsedPromptDockKeys: Set<String> = []
    @State var composing = false
    @State private var activeMentionQuery: SummonMentionParser.ActiveQuery? = nil
    @State private var pendingMentionInsert: PendingMentionInsert? = nil
    @State private var composerTextOverflows = false

    struct PendingMentionInsert: Equatable {
        let id = UUID()
        let botName: String
        let replaceRange: NSRange
    }

    init(roomID: String, onJumpRoom: ((String) -> Void)? = nil) {
        self.roomID = roomID
        self.onJumpRoom = onJumpRoom
    }

    var chatData: ChatConversationData {
        ChatConversationData(store: store, roomID: roomID, hubFilter: hubFilter)
    }

    var room: SummonRoom? { store.room(id: roomID) }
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
    var title: String { room?.name ?? "聊天" }
    var isHub: Bool { room?.isHub == true }
    private var hubFilterTitle: String {
        switch hubFilter {
        case "question": return "待处理"
        case "idea": return "建议"
        case "relay": return "通知"
        case "reminder": return "提醒"
        default: return "全部"
        }
    }
    var roomWorkState: SummonRoomWorkState? { room?.isCompanion == true ? nil : store.workStateForRoom(roomID) }
    private var activeTask: SummonRoomTask? { chatData.roomTasks.first }

    private var composerAccent: Color {
        let bot = directBot ?? roomBots.first
        return Color(summonHex: bot?.resolvedAvatar.color ?? SummonAvatar().color)
    }
    private var hasMessageContent: Bool {
        !store.draft(for: roomID).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty || !references.isEmpty
    }

    private var hasWaitingTaskDismiss: Bool { false }

    var body: some View {
        conversation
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
        .onChange(of: store.lastFocusDetached) { _, detached in
            handleFocusDetach(detached)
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

    private func handleFocusDetach(_ detached: SummonJSONValue?) {
        guard isHub, let detached, let onJumpRoom else { return }
        guard let targetID = detached["target_room_id"].string, !targetID.isEmpty else { return }
        guard !store.handledFocusDetachIDs.contains(targetID) else { return }
        let triggerID = detached["trigger_message_id"].string
        let foldedIDs = Set(detached["folded_message_ids"].array?.compactMap(\.string) ?? [])
        guard (triggerID != nil && !(triggerID ?? "").isEmpty) || !foldedIDs.isEmpty else { return }
        let hasPendingHub = store.sendingRoomIDs.contains(roomID)
            || store.pendingMessages.contains(where: { $0.roomID == roomID })
        let draftEmpty = !hasPendingHub
            && store.draft(for: roomID).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && files.isEmpty && replyID == nil && references.isEmpty
        store.handledFocusDetachIDs.insert(targetID)
        guard draftEmpty else { return }
        let currentMsgs = store.messagesForRoom(roomID)
        let triggerMsg = triggerID.flatMap { tid in currentMsgs.first(where: { $0.id == tid }) }
        let signpostMsg = currentMsgs.first(where: { $0.card?["kind"].string == "focus_handoff" && $0.card?["target_room_id"].string == targetID })
        let triggerCreatedAt = detached["trigger_created_at"].string
            ?? signpostMsg?.card?["trigger_created_at"].string
            ?? triggerMsg?.createdAt
            ?? currentMsgs.last(where: { foldedIDs.contains($0.id) })?.createdAt
        let isRemainingOwn: (SummonMessage) -> Bool = { msg in
            msg.isOwn && (msg.foldedIntoRoomId ?? "").isEmpty && !foldedIDs.contains(msg.id) && msg.id != triggerID
        }
        let hasNewerOwn: Bool
        if let tid = triggerID, let idx = currentMsgs.firstIndex(where: { $0.id == tid }) {
            hasNewerOwn = currentMsgs.suffix(from: currentMsgs.index(after: idx)).contains(where: isRemainingOwn)
        } else if let ts = triggerCreatedAt, !ts.isEmpty {
            hasNewerOwn = currentMsgs.contains(where: { isRemainingOwn($0) && ($0.createdAt ?? "") > ts })
        } else if let sp = signpostMsg, let spIdx = currentMsgs.firstIndex(where: { $0.id == sp.id }) {
            hasNewerOwn = currentMsgs.suffix(from: currentMsgs.index(after: spIdx)).contains(where: isRemainingOwn)
        } else {
            hasNewerOwn = true
        }
        guard !hasNewerOwn else { return }
        Task {
            if store.room(id: targetID) == nil {
                await store.refresh(includeRemote: false)
            }
            let stillClean = !store.sendingRoomIDs.contains(roomID)
                && !store.pendingMessages.contains(where: { $0.roomID == roomID })
                && store.draft(for: roomID).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && (store.draftAttachments[roomID]?.isEmpty ?? true)
                && (store.draftReplies[roomID] == nil)
                && (store.draftReferences[roomID]?.isEmpty ?? true)
            if store.room(id: targetID) != nil && stillClean {
                store.lastFocusDetached = nil
                onJumpRoom(targetID)
            }
        }
    }

    private var conversation: some View {
        VStack(spacing: 0) {
            chatScrollTimeline.id(roomID)
            composer
        }
        .background(SummonTheme.background)
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            roomToolbar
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
    }

    @ToolbarContentBuilder
    private var roomToolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            Button { showDetails = true } label: {
                HStack(spacing: 7) {
                    if let bot = directBot {
                        MemberAvatar(bot: bot, size: 24, motion: workMotion(for: bot.id), animated: true)
                    } else if let room {
                        RoomAvatar(room: room, size: 24, showOutline: false, workingBotIDs: workingBotIDs, animated: !room.isArchived)
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        Text(title)
                            .summonFont(.subheadline, weight: .semibold)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if room?.isFocus == true && room?.isArchived != true {
                            Text("轻量关注")
                                .font(.system(size: 10))
                                .foregroundStyle(.tertiary)
                                .lineLimit(1)
                        }
                    }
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

    private static func isIdleWaitingTask(_ task: SummonRoomTask) -> Bool {
        task.status == "waiting" && !task.isGateLocked && (task.liveness?.live_session_count ?? 0) == 0
    }

    @ViewBuilder
    private var composer: some View {
        if let room, room.isArchived {
            archivedRoomNotice(room)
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
                workActivityHeader
                suspendedRunNotices
                pendingExecutionInputs
                stagedAttachments
                mentionPicker
                if let room, !room.members.contains("user") {
                    Label("正在查看 Bot 对话", systemImage: "eye").summonFont(.footnote).padding()
                } else {
                    messageEditor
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
            .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.82), value: chatData.activeBotItems)
        }
    }

    @ViewBuilder
    private func archivedRoomNotice(_ room: SummonRoom) -> some View {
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
    }

    @ViewBuilder
    private var stagedAttachments: some View {
        Group {
            if !files.isEmpty || !references.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(files) { item in
                            if item.isImage {
                                StagedImageThumbView(item: item) {
                                    store.setDraftAttachments(files.filter { $0.id != item.id }, for: roomID)
                                    store.attachmentStaging.discardStagedAttachment(item)
                                }
                            } else {
                                draftToken(item.name, icon: "doc") {
                                    store.setDraftAttachments(files.filter { $0.id != item.id }, for: roomID)
                                    store.attachmentStaging.discardStagedAttachment(item)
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
    }

    @ViewBuilder
    private var mentionPicker: some View {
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
    }

    @ViewBuilder
    private var messageEditor: some View {
        let anchoredTitle = store.draftTaskTitles[roomID]
        let quotedReply = replyID.flatMap { id in chatData.messages.first { $0.id == id } }
        let hasInlineContext = anchoredTitle != nil || replyID != nil
        let showDismissWait = chatData.isAwaitingReply && !hasWaitingTaskDismiss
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
            if let pendingReply = chatData.unansweredOpenReply { return "回复 \(pendingReply.sender_name ?? store.name(for: pendingReply.sender_id ?? ""))…" }
            if chatData.waitingUserTask != nil { return "输入回复以继续任务…" }
            return isHub ? "随手问点什么、搜动态，或说“几天后提醒我…”" : "发消息"
        }()
        VStack(alignment: .leading, spacing: 6) {
            draftContext(anchoredTitle: anchoredTitle, quotedReply: quotedReply)
            editorControls(expanded: composerExpanded, placeholder: composerPlaceholder,
                           canSend: canSend, showDismissWait: showDismissWait)
        }
        .padding(.horizontal, 7)
        .padding(.top, hasInlineContext ? 8 : 7)
        .padding(.bottom, 7)
        .glassEffect(.regular, in: .rect(cornerRadius: composerRadius))
        .overlay {
            if chatData.isAwaitingReply {
                AwaitingReplyGlowOverlay(cornerRadius: composerRadius, isDark: colorScheme == .dark, reduceMotion: reduceMotion)
            }
        }
        .animation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.86), value: composerExpanded)
        .padding(.horizontal, 14)
        .padding(.bottom, 8)
    }

    @ViewBuilder
    private func draftContext(anchoredTitle: String?, quotedReply: SummonMessage?) -> some View {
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
    }

    @ViewBuilder
    private func editorControls(expanded composerExpanded: Bool, placeholder composerPlaceholder: String,
                                canSend: Bool, showDismissWait: Bool) -> some View {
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
            attachmentMenu
            sendButton(canSend: canSend)
            if showDismissWait {
                dismissWaitButton
            }
        }
    }

    @ViewBuilder
    private var attachmentMenu: some View {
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
    }

    @ViewBuilder
    private func sendButton(canSend: Bool) -> some View {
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
    }

    @ViewBuilder
    private var dismissWaitButton: some View {
        Button {
            Task {
                do {
                    try await store.dismissAwaitingReply(roomID, messageID: chatData.unansweredOpenReply?.message_id)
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
                let file = try await store.attachmentStaging.stageAttachment(fileURL: url)
                if Task.isCancelled || settings.baseURL != store.settings.baseURL || settings.activeNodeID != store.activeNodeID { store.attachmentStaging.discardStagedAttachment(file); return }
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
                let file = try store.attachmentStaging.stageAttachment(data: uploadData, name: fileName, mimeType: mimeType)
                store.setDraftAttachments(files + [file], for: roomID)
            } catch {
                localError = error.localizedDescription
                break
            }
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
