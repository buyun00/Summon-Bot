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
    private func mentionBadges(_ allMentionTargets: [SummonMentionParser.Target]) -> some View {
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
