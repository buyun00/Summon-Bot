import SwiftUI
import UIKit

struct MessageRow: View {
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
    @State private var expandMentions = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if message.isOwn { Spacer(minLength: 40) }
            senderAvatar
            VStack(alignment: message.isOwn ? .trailing : .leading, spacing: 6) {
                if !message.isOwn && !grouped {
                    Text(store.name(for: message))
                        .summonFont(.caption, weight: .medium)
                        .foregroundStyle(.secondary)
                }
                quotedMessage
                let allMentionTargets: [SummonMentionParser.Target] = store.bots.map {
                    SummonMentionParser.Target(id: $0.id, name: $0.name, colorHex: $0.resolvedAvatar.color)
                }
                mentionBadges(allMentionTargets)
                let hasBubbleContent = !message.content.isEmpty || message.trimmedDetails != nil
                if hasBubbleContent {
                    messageBubble(allMentionTargets)
                }
                handoffDetails
                if !message.isOwn, let prompt = message.prompt, !(prompt["questions"].array ?? []).isEmpty {
                    MessagePromptCardView(message: message, roomID: roomID, prompt: prompt)
                }
                messageAttachments(hasBubbleContent: hasBubbleContent)
                deliveryStatus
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

    @ViewBuilder
    private var senderAvatar: some View {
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
    }

    @ViewBuilder
    private var quotedMessage: some View {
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
    }

    @ViewBuilder
    private func mentionMiniAvatar(for id: String) -> some View {
        Group {
            if id == "user" {
                OwnerAvatarView(name: store.name(for: "user"), signedIn: true, size: 16)
            } else if let bot = store.bot(id: id) {
                MemberAvatar(bot: bot, size: 16, animated: false)
            } else {
                Circle()
                    .fill(SummonTheme.ok.opacity(0.22))
                    .overlay {
                        Text(String(store.name(for: id).prefix(1)))
                            .font(.system(size: 8, weight: .bold))
                            .foregroundStyle(SummonTheme.ok)
                    }
                    .frame(width: 16, height: 16)
            }
        }
        .frame(width: 16, height: 16)
        .clipShape(Circle())
        .overlay { Circle().stroke(SummonTheme.surface, lineWidth: 1.2) }
    }

    @ViewBuilder
    private func mentionPill(for id: String) -> some View {
        HStack(spacing: 4) {
            mentionMiniAvatar(for: id)
            Text("@" + store.name(for: id))
                .summonFont(.caption2, weight: .medium)
                .foregroundStyle(SummonTheme.ok)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .padding(.leading, 4)
        .padding(.trailing, 8)
        .padding(.vertical, 3)
        .background(SummonTheme.ok.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
    }

    private func deduplicatedTopMentions(_ allMentionTargets: [SummonMentionParser.Target]) -> [String] {
        let inlineMentionIDs = Set(SummonMentionParser.extractMentionIDs(from: message.content, targets: allMentionTargets))
        var seen = Set<String>()
        return message.mentions.filter { !inlineMentionIDs.contains($0) && seen.insert($0).inserted }
    }

    @ViewBuilder
    private func mentionBadges(_ allMentionTargets: [SummonMentionParser.Target]) -> some View {
        let topMentions = deduplicatedTopMentions(allMentionTargets)
        if !topMentions.isEmpty {
            let roomMembers = store.room(id: roomID)?.members ?? []
            let otherMembers = roomMembers.filter { $0 != message.senderId && $0 != "system" && $0 != "platform" }
            let isAllMembers = otherMembers.count >= 3 && otherMembers.allSatisfy { topMentions.contains($0) }

            if topMentions.count == 1 && !isAllMembers {
                mentionPill(for: topMentions[0])
            } else if !expandMentions {
                let firstName = store.name(for: topMentions[0])
                let label = isAllMembers ? "@全体成员（\(topMentions.count) 人）" : "@\(firstName) 等 \(topMentions.count) 人"
                Button {
                    withAnimation(.easeInOut(duration: 0.18)) { expandMentions = true }
                } label: {
                    HStack(spacing: 6) {
                        HStack(spacing: -5) {
                            ForEach(Array(topMentions.prefix(3).enumerated()), id: \.offset) { _, id in
                                mentionMiniAvatar(for: id)
                            }
                        }
                        Text(label)
                            .summonFont(.caption2, weight: .medium)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(.secondary.opacity(0.75))
                    }
                    .padding(.leading, 5)
                    .padding(.trailing, 9)
                    .padding(.vertical, 4)
                    .background(SummonTheme.surface.opacity(0.85), in: Capsule())
                    .overlay { Capsule().stroke(SummonTheme.bubbleStroke, lineWidth: 0.6) }
                }
                .buttonStyle(.plain)
            } else {
                MentionFlowLayout(
                    horizontalSpacing: 6,
                    verticalSpacing: 5,
                    alignment: message.isOwn ? .trailing : .leading
                ) {
                    ForEach(topMentions, id: \.self) { id in
                        mentionPill(for: id)
                    }
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) { expandMentions = false }
                    } label: {
                        HStack(spacing: 3) {
                            Text("收起")
                                .summonFont(.caption2, weight: .medium)
                            Image(systemName: "chevron.up")
                                .font(.system(size: 8.5, weight: .semibold))
                        }
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(SummonTheme.surface.opacity(0.85), in: RoundedRectangle(cornerRadius: 8))
                        .overlay { RoundedRectangle(cornerRadius: 8).stroke(SummonTheme.bubbleStroke, lineWidth: 0.6) }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    @ViewBuilder
    private func messageBubble(_ allMentionTargets: [SummonMentionParser.Target]) -> some View {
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
                acknowledgments(acks)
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

    @ViewBuilder
    private func acknowledgments(_ acks: [SummonMessageAck]) -> some View {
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

    @ViewBuilder
    private var handoffDetails: some View {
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
                                MessageContentView(text: item.details, isOwn: false)
                                    .equatable()
                                    .summonFont(.caption)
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
    }

    @ViewBuilder
    private func messageAttachments(hasBubbleContent: Bool) -> some View {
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
                acknowledgments(acks)
        }
    }
    }

    @ViewBuilder
    private var deliveryStatus: some View {
        if let pending, pending.status != "sent" {
            if pending.status == "sending" || pending.status == "queued" {
                SendingProgressBar()
            } else {
                VStack(alignment: .trailing, spacing: 6) {
                    Text(pending.error ?? "保存状态待确认").summonFont(.caption2).foregroundStyle(SummonTheme.warn)
                    HStack(spacing: 8) {
                        if pending.status == "rejected" {
                            Button("转回草稿") {
                                do { try store.restoreRejectedMessage(pending) }
                                catch { failure = error.localizedDescription }
                            }.summonFont(.caption).buttonStyle(.glass)
                        } else {
                            Button("查询并重试") { Task { await store.retryMessage(clientID: pending.clientID) } }
                                .summonFont(.caption).buttonStyle(.glass).disabled(!store.protocolReady || store.sendingRoomIDs.contains(roomID))
                        }
                        Button("取消") {
                            store.discardPendingMessage(pending)
                        }
                        .summonFont(.caption)
                        .buttonStyle(.glass)
                        .foregroundStyle(.secondary)
                    }
                }
            }
        }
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

private struct MentionFlowLayout: Layout {
    var horizontalSpacing: CGFloat = 6
    var verticalSpacing: CGFloat = 5
    var alignment: HorizontalAlignment = .leading

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        let rows = computeRows(maxWidth: maxWidth, subviews: subviews)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.reduce(CGFloat(0)) { $0 + $1.height } + CGFloat(max(0, rows.count - 1)) * verticalSpacing
        return CGSize(width: min(width, maxWidth), height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let rows = computeRows(maxWidth: bounds.width, subviews: subviews)
        var y = bounds.minY
        for row in rows {
            var x: CGFloat
            switch alignment {
            case .trailing:
                x = bounds.maxX - row.width
            case .center:
                x = bounds.minX + (bounds.width - row.width) / 2
            default:
                x = bounds.minX
            }
            for item in row.items {
                let subview = subviews[item.index]
                let itemProposal = ProposedViewSize(width: item.size.width, height: item.size.height)
                subview.place(at: CGPoint(x: x, y: y + (row.height - item.size.height) / 2), proposal: itemProposal)
                x += item.size.width + horizontalSpacing
            }
            y += row.height + verticalSpacing
        }
    }

    private struct RowItem {
        let index: Int
        let size: CGSize
    }

    private struct Row {
        var items: [RowItem] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func computeRows(maxWidth: CGFloat, subviews: Subviews) -> [Row] {
        let childProposal = ProposedViewSize(width: maxWidth.isFinite ? maxWidth : nil, height: nil)
        var rows: [Row] = []
        var current = Row()
        for index in subviews.indices {
            let rawSize = subviews[index].sizeThatFits(childProposal)
            let size = CGSize(
                width: maxWidth.isFinite ? min(rawSize.width, maxWidth) : rawSize.width,
                height: rawSize.height
            )
            let nextWidth = current.items.isEmpty ? size.width : current.width + horizontalSpacing + size.width
            if !current.items.isEmpty && nextWidth > maxWidth {
                rows.append(current)
                current = Row(items: [RowItem(index: index, size: size)], width: size.width, height: size.height)
            } else {
                current.items.append(RowItem(index: index, size: size))
                current.width = nextWidth
                current.height = max(current.height, size.height)
            }
        }
        if !current.items.isEmpty { rows.append(current) }
        return rows
    }
}
